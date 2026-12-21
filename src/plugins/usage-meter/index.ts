import type {
  HookStatsSnapshot,
  NetRpcCompleteEvent,
  PluginContext,
  PowerpackPlugin,
} from '../../core/types';
import {
  computeAnalytics,
  newBucket,
  recomputeLearnedCapsFromLockouts,
} from './analytics';
import { UsageMeterDashboard } from './dashboard';
import { exportDailyCsv } from './exporter';
import { UsageMeterHud, type DashboardTab } from './hud';
import {
  estimateRequestInputTokens,
  extractLastTurnFromDriveSaveBody,
  extractModelFromRequest,
  extractUsageAndContentFromResponse,
  parseCountTokensResponse,
  safeParseStreamingJson,
} from './parsers';
import { createEmptyMeterState, normalizeMeterState, normalizeModel } from './pricing';
import { USAGE_METER_CSS } from './styles';
import { fmtM, getPacificParts, getResetCountdown, uid, weekdayLabelFromDayStr } from './timezone';
import type {
  DebugWireEntry,
  LockoutRecord,
  MeterHookStats,
  PlanTier,
  TurnRecord,
  UsageMeterState,
} from './types';

export interface UsageMeterPluginSettings extends Record<string, unknown> {
  showHud: boolean;
}

const STATE_DATA_KEY = 'state';

class UsageMeterController {
  private ctx: PluginContext<UsageMeterPluginSettings> | null = null;
  private pluginSettings: UsageMeterPluginSettings = { showHud: true };
  private appState: UsageMeterState = createEmptyMeterState();
  private hud: UsageMeterHud | null = null;
  private dashboard: UsageMeterDashboard | null = null;

  private readonly debugLog: DebugWireEntry[] = [];
  private hookStats: MeterHookStats = {
    fetchCalls: 0,
    xhrCalls: 0,
    responseStreams: 0,
    responseMethods: 0,
    matchedGen: 0,
    matchedCount: 0,
    matchedUpdate: 0,
    domFallbacks: 0,
    errors: 0,
  };

  private tabModel = 'unknown';
  private lastCountTokensSnapshot: {
    model: string;
    tokens: number;
    ts: number;
    chatId: string;
  } | null = null;
  private readonly lastLockoutNoticeByModel: Record<string, number> = {};
  private readonly lastActiveTurnIdByChat: Record<
    string,
    { id: string; ts: number; source: string }
  > = {};
  private readonly seenUpdatePromptTurns = new Set<string>();
  private staleLockoutElements = new WeakSet<Element>();
  private activeGenerationAttempt: {
    model: string;
    chatId: string;
    startedAt: number;
    succeeded: boolean;
    networkLockoutHandled: boolean;
  } | null = null;
  private lastGenSignature = { key: '', ts: 0 };

  private domFallbackState = {
    chatId: '',
    baselineTokens: null as number | null,
    userTriggeredAt: 0,
    pendingTimerId: -1,
    lastDomModel: '',
  };

  private refreshTimerId = -1;
  private domCheckTimerId = -1;

  async init(ctx: PluginContext<UsageMeterPluginSettings>): Promise<void> {
    this.ctx = ctx;
    this.pluginSettings = await ctx.storage.getSettings();
    const stored = await ctx.storage.getData<UsageMeterState | null>(STATE_DATA_KEY, null);
    this.appState = normalizeMeterState(stored);

    // Enable MAIN-world network hooks (and mirror to __aispp_main_flags synchronously)
    ctx.bridge.setFlag('usageMeterNet', true);
    ctx.bridge.requestStats();

    // Cross-tab sync: update shared usage totals, turns, and lockouts without overwriting tabModel
    ctx.storage.onDataChange<UsageMeterState>(STATE_DATA_KEY, (next) => {
      if (!next) return;
      this.appState = normalizeMeterState(next);
      this.scheduleUiRefresh();
    });

    // Bridge network events from MAIN world
    ctx.bus.on('net:rpc-complete', (ev) => {
      this.handleRpcComplete(ev);
    });

    ctx.bus.on('net:drive-save', (ev) => {
      this.handleDriveSave(ev.reqBodyText);
    });

    ctx.bus.on('route:change', (ev) => {
      const urlModel = normalizeModel(ctx.adapter.selectors.getUrlModel(ev.url));
      if (urlModel !== 'unknown') {
        if (this.handleLocalModelChange(urlModel)) {
          this.scheduleUiRefresh();
        }
      } else if (this.syncTabModelFromDom(ev.url)) {
        this.scheduleUiRefresh();
      }
    });

    // config:model-changed may originate from another tab's savedConfig sync,
    // so only re-read THIS tab's DOM/URL model instead of trusting the event payload.
    ctx.bus.on('config:model-changed', () => {
      if (this.syncTabModelFromDom()) {
        this.scheduleUiRefresh();
      }
    });

    const handleTabFocus = () => {
      if (document.hidden) return;
      this.syncPlanFromDom(false);
      this.syncTabModelFromDom();
      this.hud?.render();
    };
    ctx.timers.addEventListener(document, 'visibilitychange', handleTabFocus);
    ctx.timers.addEventListener(window, 'focus', handleTabFocus);

    ctx.bus.on('net:hook-error', (ev) => {
      this.hookStats.errors++;
      this.pushDebug({
        kind: `ERR (${ev.transport})`,
        model: this.readModelFromDom(),
        http: 0,
        inTok: 0,
        outTok: 0,
        thinkTok: 0,
        source: ev.message.slice(0, 80),
      });
    });

    ctx.bus.on('net:stats', (snap: HookStatsSnapshot) => {
      this.hookStats = {
        ...this.hookStats,
        fetchCalls: snap.fetchCalls,
        xhrCalls: snap.xhrCalls,
        responseStreams: snap.responseStreams,
        responseMethods: snap.responseMethods,
        matchedGen: snap.matchedGen,
        matchedCount: snap.matchedCount,
        matchedUpdate: snap.matchedUpdate,
        errors: snap.errors,
      };
      if (this.dashboard?.isOpen() && this.dashboard.getActiveTab() === 'tools') {
        this.scheduleUiRefresh();
      }
    });

    // Mount Shadow DOM stylesheet, HUD, and Dashboard Dialog
    ctx.ui.addStyleSheet('usage-meter', USAGE_METER_CSS);

    this.dashboard = new UsageMeterDashboard({
      getState: () => this.appState,
      getDebugLog: () => this.debugLog,
      getHookStats: () => this.hookStats,
      mutateState: (fn) => this.mutateState(fn),
      recordManualLockout: (model) => {
        this.recordLockoutEvent({
          model,
          triggerSource: 'manual',
          autoConfirm: true,
          reasonText: 'Manual limit snapshot',
        });
      },
      syncPlanFromDom: (force) => this.syncPlanFromDom(force),
      getDomDiagnostics: () => ({
        plan: ctx.adapter.selectors.detectPlanFromDom(),
        model: this.readModelFromDom(),
        tokens: ctx.adapter.selectors.readTokenCountFromDom(),
        chatId: ctx.adapter.selectors.getCurrentChatId(),
      }),
      requestMainStats: () => ctx.bridge.requestStats(),
      toast: (msg, opts) => ctx.ui.toast(msg, opts),
    });
    ctx.ui.mountDialog('dashboard', this.dashboard.getDialog());

    this.hud = new UsageMeterHud({
      getState: () => this.appState,
      getDomModel: () => this.readDomModelOnly(),
      getTabModel: () => this.tabModel,
      openDashboard: (tab) => this.openDashboard(tab),
      mutateState: (fn) => this.mutateState(fn),
    });
    if (this.pluginSettings.showHud) {
      ctx.ui.mountFloatingPanel('hud', this.hud.getElement());
    }

    const startDom = () => {
      if (!this.ctx) return;
      this.syncPlanFromDom(false);
      this.syncTabModelFromDom();
      this.markCurrentLockoutBannersStale();
      this.hud?.render();
      this.startDomObservers();
      this.ctx.timers.setTimeout(() => {
        this.syncPlanFromDom(false);
        this.syncTabModelFromDom();
        this.hud?.render();
      }, 1200);
      this.ctx.timers.setTimeout(() => {
        this.syncPlanFromDom(false);
        this.syncTabModelFromDom();
        this.hud?.render();
      }, 4000);
    };

    if (document.readyState === 'loading') {
      ctx.timers.addEventListener(document, 'DOMContentLoaded', startDom, { once: true });
    } else {
      startDom();
    }

    // Tick countdown & plan/model refresh every 30s
    ctx.timers.setInterval(() => {
      this.syncPlanFromDom(false);
      this.syncTabModelFromDom();
      this.hud?.render();
      if (this.dashboard?.isOpen() && this.dashboard.getActiveTab() === 'live') {
        this.dashboard.render();
      }
    }, 30_000);
  }

  onSettingsChange(next: UsageMeterPluginSettings): void {
    this.pluginSettings = next;
    if (!this.ctx || !this.hud) return;
    if (next.showHud) {
      this.ctx.ui.mountFloatingPanel('hud', this.hud.getElement());
      this.hud.render();
    } else {
      this.ctx.ui.unmountFloatingPanel('hud');
    }
  }

  dispose(): void {
    if (this.ctx) {
      this.ctx.bridge.setFlag('usageMeterNet', false);
      if (this.refreshTimerId !== -1) {
        this.ctx.timers.clearTimeout(this.refreshTimerId);
        this.refreshTimerId = -1;
      }
      if (this.domCheckTimerId !== -1) {
        this.ctx.timers.clearTimeout(this.domCheckTimerId);
        this.domCheckTimerId = -1;
      }
      if (this.domFallbackState.pendingTimerId !== -1) {
        this.ctx.timers.clearTimeout(this.domFallbackState.pendingTimerId);
        this.domFallbackState.pendingTimerId = -1;
      }
      this.dashboard?.close();
      this.ctx.ui.unmountFloatingPanel('hud');
      this.ctx.ui.unmountDialog('dashboard');
      this.ctx.ui.removeStyleSheet('usage-meter');
    }
    this.staleLockoutElements = new WeakSet<Element>();
    this.activeGenerationAttempt = null;
    this.tabModel = 'unknown';
    this.lastCountTokensSnapshot = null;
    for (const k of Object.keys(this.lastLockoutNoticeByModel)) {
      delete this.lastLockoutNoticeByModel[k];
    }
    this.seenUpdatePromptTurns.clear();
    this.domFallbackState = {
      chatId: '',
      baselineTokens: null,
      userTriggeredAt: 0,
      pendingTimerId: -1,
      lastDomModel: '',
    };
    this.hud = null;
    this.dashboard = null;
    this.ctx = null;
  }

  openDashboard(tab: DashboardTab = 'live'): void {
    this.dashboard?.open(tab);
  }

  exportDailyCsvNow(): void {
    exportDailyCsv(this.appState);
  }

  getSummaryInfo(): string {
    const an = computeAnalytics(this.appState);
    return `${fmtM(an.todayCombined.rawTok)} today (${an.todayCombined.turns} turns • ${this.appState.settings.plan})`;
  }

  private readDomModelOnly(): string {
    return normalizeModel(this.ctx?.adapter.selectors.readModelForMeter('unknown'));
  }

  private readModelFromDom(): string {
    const domModel = this.readDomModelOnly();
    return domModel !== 'unknown' ? domModel : this.tabModel;
  }

  private markCurrentLockoutBannersStale(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    for (const el of ctx.adapter.selectors.findLockoutAlertElements()) {
      this.staleLockoutElements.add(el);
    }
  }

  private handleLocalModelChange(nextModel: string): boolean {
    const normalized = normalizeModel(nextModel);
    if (!normalized || normalized === 'unknown') return false;
    const prevModel = this.tabModel;
    if (normalized === prevModel && this.domFallbackState.lastDomModel === normalized) {
      return false;
    }
    if (prevModel !== 'unknown' && normalized !== prevModel) {
      this.markCurrentLockoutBannersStale();
      this.activeGenerationAttempt = null;
    }
    this.domFallbackState.lastDomModel = normalized;
    this.tabModel = normalized;
    return true;
  }

  private syncTabModelFromDom(urlOverride?: string): boolean {
    const ctx = this.ctx;
    if (!ctx) return false;
    const domModel = this.readDomModelOnly();
    const urlModel = normalizeModel(
      urlOverride ? ctx.adapter.selectors.getUrlModel(urlOverride) : ctx.adapter.selectors.getUrlModel()
    );
    const detected = domModel !== 'unknown' ? domModel : urlModel;
    if (detected === 'unknown') return false;
    return this.handleLocalModelChange(detected);
  }

  private doesAttemptMatch(chatId: string, model: string): boolean {
    const attempt = this.activeGenerationAttempt;
    if (!attempt) return false;
    if (attempt.chatId !== chatId) return false;
    const attemptModel = normalizeModel(attempt.model);
    const targetModel = normalizeModel(model);
    if (attemptModel === 'unknown' || targetModel === 'unknown') return true;
    return attemptModel === targetModel;
  }

  private pushDebug(entry: Omit<DebugWireEntry, 'time'>): void {
    this.debugLog.unshift({ time: new Date().toLocaleTimeString(), ...entry });
    if (this.debugLog.length > 40) this.debugLog.length = 40;
    if (this.dashboard?.isOpen() && this.dashboard.getActiveTab() === 'tools') {
      this.scheduleUiRefresh();
    }
  }

  private async mutateState(mutatorFn: (st: UsageMeterState) => void): Promise<UsageMeterState> {
    if (!this.ctx) {
      mutatorFn(this.appState);
      return this.appState;
    }
    const updated = await this.ctx.storage.mutateData<UsageMeterState>(
      STATE_DATA_KEY,
      createEmptyMeterState(),
      (latestRaw) => {
        const normalized = normalizeMeterState(latestRaw);
        mutatorFn(normalized);
        return normalized;
      }
    );
    this.appState = normalizeMeterState(updated);
    this.scheduleUiRefresh();
    return this.appState;
  }

  private scheduleUiRefresh(): void {
    if (!this.ctx) return;
    if (this.refreshTimerId !== -1) return;
    this.refreshTimerId = this.ctx.timers.setTimeout(() => {
      this.refreshTimerId = -1;
      if (this.pluginSettings.showHud) {
        this.hud?.render();
      }
      if (this.dashboard?.isOpen()) {
        this.dashboard.render();
      }
    }, 100);
  }

  private syncPlanFromDom(force = false): PlanTier | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    const detected = ctx.adapter.selectors.detectPlanFromDom();
    if (!detected) return null;
    const cur = this.appState.settings;
    const shouldApply = force || cur.planSource !== 'manual';
    if (
      cur.detectedPlan !== detected ||
      (shouldApply && (cur.plan !== detected || cur.planSource !== 'auto'))
    ) {
      void this.mutateState((st) => {
        st.settings.detectedPlan = detected;
        if (force || st.settings.planSource !== 'manual') {
          st.settings.plan = detected;
          st.settings.planSource = 'auto';
        }
      });
    }
    return detected;
  }

  private recordTurn(turnData: Partial<TurnRecord>): TurnRecord {
    const now = turnData.ts || Date.now();
    const model = normalizeModel(turnData.model || this.readModelFromDom());
    if (model !== 'unknown') {
      this.tabModel = model;
      this.domFallbackState.lastDomModel = model;
    }
    const pst = getPacificParts(now, this.appState.settings.timezoneMode);
    const id = turnData.id || uid('turn');

    const record: TurnRecord = {
      id,
      ts: now,
      pstDay: turnData.pstDay || pst.dayStr,
      isWeekend: turnData.isWeekend !== undefined ? turnData.isWeekend : pst.isWeekend,
      model,
      chatId: turnData.chatId || this.ctx?.adapter.selectors.getCurrentChatId() || 'unknown',
      chatTitle: turnData.chatTitle || this.ctx?.adapter.selectors.getCurrentChatTitle() || 'unknown',
      inTok: Math.max(0, Math.round(turnData.inTok || 0)),
      outTok: Math.max(0, Math.round(turnData.outTok || 0)),
      thinkTok: Math.max(0, Math.round(turnData.thinkTok || 0)),
      status: turnData.status || 'ok',
      source: turnData.source || 'estimate',
      note: turnData.note || '',
    };

    void this.mutateState((st) => {
      const idx = st.turns.findIndex((x) => x.id === record.id);
      if (idx >= 0) st.turns[idx] = record;
      else st.turns.push(record);
    });

    this.lastActiveTurnIdByChat[record.chatId] = {
      id: record.id,
      ts: now,
      source: record.source,
    };
    return record;
  }

  private recordLockoutEvent(opts: {
    model?: string;
    triggerSource: string;
    attemptedInTok?: number;
    autoConfirm?: boolean;
    reasonText?: string;
  }): LockoutRecord | null {
    const ctx = this.ctx;
    if (!ctx) return null;

    const domModel = this.readDomModelOnly();
    const m = normalizeModel(
      opts.model || (domModel !== 'unknown' ? domModel : this.tabModel)
    );
    if (!m || m === 'unknown') return null;

    const now = Date.now();
    const todayStr = getResetCountdown(this.appState.settings.timezoneMode).todayStr;
    const debounceKey = `${m}::${todayStr}`;
    if (
      opts.triggerSource !== 'manual' &&
      this.lastLockoutNoticeByModel[debounceKey] &&
      now - this.lastLockoutNoticeByModel[debounceKey] < 10 * 60 * 1000
    ) {
      return null;
    }
    this.lastLockoutNoticeByModel[debounceKey] = now;

    const analytics = computeAnalytics(this.appState);
    const bucket = analytics.todayByModel[m] || newBucket();
    const pst = getPacificParts(now, this.appState.settings.timezoneMode);
    const plan = this.appState.settings.plan.toUpperCase();

    if (!opts.autoConfirm || !this.appState.settings.autoSaveLockout) {
      ctx.ui.toast(
        `⚠️ Rate limit on ${m} (${fmtM(bucket.rawTok)} raw today). Save as daily cap?`,
        {
          level: 'warn',
          durationMs: 18_000,
          actions: [
            {
              label: 'Save Daily Cap',
              onClick: () => {
                this.recordLockoutEvent({
                  model: m,
                  triggerSource: `${opts.triggerSource}_confirmed`,
                  attemptedInTok: opts.attemptedInTok,
                  autoConfirm: true,
                  reasonText: opts.reasonText,
                });
              },
            },
            { label: 'Just RPM', onClick: () => {} },
          ],
        }
      );
      return null;
    }

    const lockout: LockoutRecord = {
      id: uid('lo'),
      ts: now,
      pstDay: pst.dayStr,
      dayOfWeek: weekdayLabelFromDayStr(pst.dayStr).name,
      isWeekend: pst.isWeekend,
      plan,
      model: m,
      chats: bucket.chats.size,
      turns: bucket.turns,
      safetyBlocks: bucket.safetyBlocks,
      crashes: bucket.crashes,
      inTok: bucket.inTok,
      outTok: bucket.outTok,
      thinkTok: bucket.thinkTok,
      rawTok: bucket.rawTok,
      w5Tok: bucket.w5Tok,
      attemptedInTok: Math.round(opts.attemptedInTok || 0),
      triggerSource: opts.triggerSource,
      reasonText: (opts.reasonText || '').slice(0, 140),
      ignored: false,
    };

    void this.mutateState((st) => {
      st.lockouts.push(lockout);
      recomputeLearnedCapsFromLockouts(st);
    });

    const dayTag = lockout.isWeekend ? 'Weekend' : 'Weekday';
    const msg =
      lockout.rawTok > 0
        ? `🔒 Daily limit saved for ${m} (${plan} ${dayTag}): ${fmtM(lockout.rawTok)} raw / ${fmtM(lockout.w5Tok)} 5x`
        : `🔒 Daily lockout logged for ${m} (${plan} ${dayTag}) — 0 tracked tokens today`;

    ctx.ui.toast(msg, {
      level: 'error',
      durationMs: 12_000,
      actions: [
        {
          label: 'Undo',
          onClick: () => {
            void this.mutateState((st) => {
              st.lockouts = st.lockouts.filter((x) => x.id !== lockout.id);
              recomputeLearnedCapsFromLockouts(st);
            });
            ctx.ui.toast(`Removed lockout record for ${m}`, { level: 'info', durationMs: 3000 });
          },
        },
      ],
    });

    return lockout;
  }

  private handleDriveSave(bodyText: string): void {
    const parsed = extractLastTurnFromDriveSaveBody(bodyText);
    if (!parsed || !this.ctx) return;

    const chatId = this.ctx.adapter.selectors.getCurrentChatId();
    const recent = this.lastActiveTurnIdByChat[chatId];
    if (!recent || Date.now() - recent.ts > 30_000) return;
    if (recent.source === 'usage_metadata') return;

    void this.mutateState((st) => {
      const t = st.turns.find((x) => x.id === recent.id);
      if (t && t.source !== 'usage_metadata') {
        t.inTok = parsed.inTok;
        t.outTok = parsed.outTok;
        t.thinkTok = parsed.thinkTok;
        t.source = 'drive_sync';
      }
    });
    recent.source = 'drive_sync';
  }

  private handleRpcComplete(ev: NetRpcCompleteEvent): void {
    if (!this.ctx) return;
    const { kind, url, reqBodyText, status, resText, preDomTokens, preModel, chatId, chatTitle, transport } = ev;

    if (kind === 'count_tokens') {
      this.hookStats.matchedCount++;
      const toks = parseCountTokensResponse(resText);
      if (toks && toks > 0) {
        const model = extractModelFromRequest(url, reqBodyText) || this.readModelFromDom();
        this.lastCountTokensSnapshot = {
          model,
          tokens: toks,
          ts: Date.now(),
          chatId: chatId || this.ctx.adapter.selectors.getCurrentChatId(),
        };
        this.pushDebug({
          kind: `CountTokens (${transport})`,
          model,
          http: status,
          inTok: toks,
        });
      }
      return;
    }

    if (kind === 'update_prompt') {
      this.hookStats.matchedUpdate++;
      this.handleUpdatePromptComplete(resText, transport, status);
      return;
    }

    // GenerateContent
    this.hookStats.matchedGen++;
    const model =
      extractModelFromRequest(url, reqBodyText) || preModel || this.readModelFromDom();
    const estReqIn = estimateRequestInputTokens(reqBodyText);

    let bestFallbackIn = estReqIn;
    let fallbackSource = 'estimate';
    const recentCountTok =
      this.lastCountTokensSnapshot &&
      Date.now() - this.lastCountTokensSnapshot.ts < 90_000 &&
      this.lastCountTokensSnapshot.chatId === chatId &&
      this.lastCountTokensSnapshot.tokens > 0
        ? this.lastCountTokensSnapshot.tokens
        : 0;

    if (preDomTokens != null && preDomTokens > 0) {
      bestFallbackIn =
        preDomTokens + (recentCountTok > 0 && recentCountTok < preDomTokens ? recentCountTok : 0);
      fallbackSource = 'ui_counter';
    } else if (recentCountTok > 0 && recentCountTok >= estReqIn) {
      bestFallbackIn = recentCountTok;
      fallbackSource = 'count_tokens';
    }

    const parsed = extractUsageAndContentFromResponse(resText);

    this.pushDebug({
      kind: `GenerateContent (${transport})`,
      model,
      http: status,
      inTok: parsed.inTok ?? bestFallbackIn,
      outTok: parsed.outTok ?? Math.ceil(parsed.estOutChars / 4),
      thinkTok: parsed.thinkTok ?? Math.ceil(parsed.estThinkChars / 4),
      source: parsed.source || fallbackSource,
      dailyLimit: parsed.dailyLimitHit,
      rateLimit: parsed.rateLimitHit || status === 429,
      safety: parsed.safetyBlocked,
    });

    if (status === 429 || parsed.dailyLimitHit || parsed.rateLimitHit) {
      if (
        this.activeGenerationAttempt &&
        (this.activeGenerationAttempt.chatId === chatId ||
          this.doesAttemptMatch(chatId, model))
      ) {
        this.activeGenerationAttempt.networkLockoutHandled = true;
      }
      this.markCurrentLockoutBannersStale();
      this.recordLockoutEvent({
        model,
        triggerSource: parsed.dailyLimitHit ? 'rpc_daily_limit' : `http_${status || '429'}`,
        attemptedInTok: parsed.inTok || bestFallbackIn,
        autoConfirm: parsed.dailyLimitHit,
        reasonText: parsed.errorMessage || `HTTP ${status}`,
      });
      return;
    }

    if (status >= 500) {
      this.recordTurn({
        model,
        chatId,
        chatTitle,
        inTok: parsed.inTok || bestFallbackIn,
        outTok: parsed.outTok || Math.ceil(parsed.estOutChars / 4),
        thinkTok: parsed.thinkTok || Math.ceil(parsed.estThinkChars / 4),
        status: 'crash_5xx',
        source: parsed.source || fallbackSource,
        note: `HTTP ${status}`,
      });
      return;
    }

    if (status >= 400) return;

    if (this.doesAttemptMatch(chatId, model) && this.activeGenerationAttempt) {
      this.activeGenerationAttempt.succeeded = true;
    }

    const inTok = parsed.inTok !== null ? parsed.inTok : bestFallbackIn;
    const outTok = parsed.outTok !== null ? parsed.outTok : Math.ceil(parsed.estOutChars / 4);
    const thinkTok =
      parsed.thinkTok !== null ? parsed.thinkTok : Math.ceil(parsed.estThinkChars / 4);
    const source = parsed.source || fallbackSource;
    const isSafety =
      parsed.safetyBlocked ||
      (outTok === 0 && thinkTok === 0 && parsed.estOutChars === 0 && inTok > 0);

    const now = Date.now();
    const sig = `${chatId}|${model}|${inTok}|${outTok}|${thinkTok}`;
    if (this.lastGenSignature.key === sig && now - this.lastGenSignature.ts < 2000) return;
    this.lastGenSignature = { key: sig, ts: now };

    const recent = this.lastActiveTurnIdByChat[chatId];
    const upgradeId =
      recent &&
      now - recent.ts < 15_000 &&
      (recent.source === 'dom_fallback' || recent.source === 'update_prompt') &&
      source === 'usage_metadata'
        ? recent.id
        : undefined;

    this.recordTurn({
      id: upgradeId,
      model,
      chatId,
      chatTitle,
      inTok,
      outTok,
      thinkTok,
      status: isSafety ? 'safety_block' : 'ok',
      source,
    });
  }

  private handleUpdatePromptComplete(resText: string, transport: string, status: number): void {
    if (!this.ctx || !resText || status >= 400) return;
    const roots = safeParseStreamingJson(resText);
    const root = roots[0];
    if (!Array.isArray(root)) return;

    const rawPromptId = typeof root[0] === 'string' ? root[0] : '';
    const chatId =
      rawPromptId.replace(/^prompts\//i, '') || this.ctx.adapter.selectors.getCurrentChatId();
    const rpcModel =
      Array.isArray(root[3]) && typeof root[3][2] === 'string' ? normalizeModel(root[3][2]) : '';
    if (rpcModel && rpcModel !== 'unknown') {
      this.tabModel = rpcModel;
      this.domFallbackState.lastDomModel = rpcModel;
    }
    const chatTitle =
      Array.isArray(root[4]) && typeof root[4][0] === 'string' && root[4][0].trim()
        ? root[4][0].trim().slice(0, 60)
        : this.ctx.adapter.selectors.getCurrentChatTitle();
    const chunks: unknown[] =
      Array.isArray(root[13]) && Array.isArray(root[13][0]) ? (root[13][0] as unknown[]) : [];
    if (chunks.length === 0) return;

    let runningCtx = 0;
    let pendingUser = false;
    let lastIn = 0;
    let lastOut = 0;
    let lastThink = 0;
    let lastModelTsMs = 0;
    let lastModelIdx = -1;

    chunks.forEach((ch, idx) => {
      if (!Array.isArray(ch)) return;
      const role = ch[8];
      const textStr = typeof ch[0] === 'string' ? ch[0] : '';
      const toks =
        typeof ch[18] === 'number' && Number.isFinite(ch[18])
          ? ch[18]
          : Math.floor(textStr.length / 4);
      const isThought = ch[19] === true || ch[19] === 1;
      const tsSec = Array.isArray(ch[32]) && ch[32][0] ? Number(ch[32][0]) : 0;
      const tsMs = tsSec > 1_000_000_000 ? tsSec * 1000 : 0;

      if (role === 'user') {
        runningCtx += toks;
        pendingUser = true;
      } else if (role === 'model') {
        if (pendingUser) {
          lastIn = runningCtx;
          lastOut = 0;
          lastThink = 0;
          pendingUser = false;
        }
        if (isThought) lastThink += toks;
        else {
          lastOut += toks;
          runningCtx += toks;
        }
        if (tsMs) lastModelTsMs = tsMs;
        lastModelIdx = idx;
      }
    });

    this.pushDebug({
      kind: `UpdatePrompt (${transport})`,
      model: rpcModel || this.readModelFromDom(),
      http: status,
      inTok: lastIn,
      outTok: lastOut,
      thinkTok: lastThink,
      source: 'update_prompt',
    });

    if (lastModelIdx < 0 || (lastIn === 0 && lastOut === 0)) return;

    const now = Date.now();
    const turnKey = `${chatId}::${lastModelIdx}::${Math.round(lastModelTsMs / 1000)}`;
    const recent = this.lastActiveTurnIdByChat[chatId];

    if (recent && now - recent.ts < 45_000) {
      this.seenUpdatePromptTurns.add(turnKey);
      void this.mutateState((st) => {
        const t = st.turns.find((x) => x.id === recent.id);
        if (!t) return;
        if (chatTitle && (!t.chatTitle || t.chatTitle === chatId)) t.chatTitle = chatTitle;
        if (rpcModel && rpcModel !== 'unknown' && (t.model === 'unknown' || !t.model.includes('-'))) {
          t.model = rpcModel;
        }
        if (t.source !== 'usage_metadata') {
          t.inTok = lastIn;
          t.outTok = lastOut;
          t.thinkTok = Math.max(t.thinkTok || 0, lastThink);
          t.source = 'update_prompt';
          recent.source = 'update_prompt';
        }
      });
      return;
    }

    const isFresh = lastModelTsMs > 0 ? Math.abs(now - lastModelTsMs) < 120_000 : false;
    if (!isFresh || this.seenUpdatePromptTurns.has(turnKey)) return;

    const alreadyInState = this.appState.turns.some(
      (t) => t.chatId === chatId && Math.abs((t.ts || 0) - lastModelTsMs) < 20_000
    );
    this.seenUpdatePromptTurns.add(turnKey);
    if (alreadyInState) return;

    this.recordTurn({
      ts: lastModelTsMs || now,
      model: rpcModel || this.readModelFromDom(),
      chatId,
      chatTitle,
      inTok: lastIn,
      outTok: lastOut,
      thinkTok: lastThink,
      status: 'ok',
      source: 'update_prompt',
    });
  }

  private startDomObservers(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const { selectors } = ctx.adapter;

    const markUserSendTrigger = () => {
      const curChat = selectors.getCurrentChatId();
      if (this.domFallbackState.chatId !== curChat) {
        this.domFallbackState.chatId = curChat;
        this.domFallbackState.baselineTokens = selectors.readTokenCountFromDom();
      } else if (this.domFallbackState.baselineTokens === null) {
        this.domFallbackState.baselineTokens = selectors.readTokenCountFromDom();
      }
      const now = Date.now();
      const curModel = normalizeModel(this.readModelFromDom());
      if (
        curModel !== 'unknown' &&
        this.domFallbackState.lastDomModel &&
        this.domFallbackState.lastDomModel !== 'unknown' &&
        curModel !== this.domFallbackState.lastDomModel
      ) {
        this.markCurrentLockoutBannersStale();
        this.domFallbackState.lastDomModel = curModel;
      } else if (
        curModel !== 'unknown' &&
        (!this.domFallbackState.lastDomModel || this.domFallbackState.lastDomModel === 'unknown')
      ) {
        this.domFallbackState.lastDomModel = curModel;
      }
      this.domFallbackState.userTriggeredAt = now;
      this.activeGenerationAttempt = {
        model: curModel,
        chatId: curChat,
        startedAt: now,
        succeeded: false,
        networkLockoutHandled: false,
      };
    };

    ctx.timers.addEventListener(
      document,
      'keydown',
      (e) => {
        if (
          e.key === 'Enter' &&
          (e.ctrlKey || e.metaKey || (!e.shiftKey && selectors.isPromptTextarea(e.target)))
        ) {
          markUserSendTrigger();
        }
      },
      true
    );

    ctx.timers.addEventListener(
      document,
      'click',
      (e) => {
        if (selectors.isSubmitTriggerClick(e.target)) {
          markUserSendTrigger();
        }
      },
      true
    );

    const checkDomTokenFallback = () => {
      const curChat = selectors.getCurrentChatId();
      const curTok = selectors.readTokenCountFromDom();

      if (curChat !== this.domFallbackState.chatId) {
        this.domFallbackState.chatId = curChat;
        this.domFallbackState.baselineTokens = curTok;
        if (this.domFallbackState.pendingTimerId !== -1) {
          ctx.timers.clearTimeout(this.domFallbackState.pendingTimerId);
          this.domFallbackState.pendingTimerId = -1;
        }
        return;
      }

      if (curTok === null) return;
      if (this.domFallbackState.baselineTokens === null) {
        this.domFallbackState.baselineTokens = curTok;
        return;
      }

      if (
        curTok > this.domFallbackState.baselineTokens &&
        Date.now() - this.domFallbackState.userTriggeredAt < 120_000
      ) {
        const snapBaseline = this.domFallbackState.baselineTokens;
        if (this.domFallbackState.pendingTimerId !== -1) {
          ctx.timers.clearTimeout(this.domFallbackState.pendingTimerId);
        }
        this.domFallbackState.pendingTimerId = ctx.timers.setTimeout(() => {
          this.domFallbackState.pendingTimerId = -1;
          if (!this.ctx || selectors.getCurrentChatId() !== curChat) return;
          const finalTok = selectors.readTokenCountFromDom();
          if (finalTok === null || finalTok <= snapBaseline) return;

          const recent = this.lastActiveTurnIdByChat[curChat];
          if (recent && recent.ts >= this.domFallbackState.userTriggeredAt - 2000) {
            this.domFallbackState.baselineTokens = finalTok;
            return;
          }

          this.hookStats.domFallbacks++;
          const delta = finalTok - snapBaseline;
          const estIn = Math.max(snapBaseline, Math.round(snapBaseline + delta * 0.35));
          const estOut = Math.max(1, finalTok - estIn);
          this.domFallbackState.baselineTokens = finalTok;

          const curModel = this.readModelFromDom();
          if (this.doesAttemptMatch(curChat, curModel) && this.activeGenerationAttempt) {
            this.activeGenerationAttempt.succeeded = true;
          }
          this.recordTurn({
            model: curModel,
            chatId: curChat,
            chatTitle: selectors.getCurrentChatTitle(),
            inTok: estIn,
            outTok: estOut,
            thinkTok: 0,
            status: 'ok',
            source: 'dom_fallback',
            note: `UI ${snapBaseline}→${finalTok} tok`,
          });
          this.pushDebug({
            kind: 'DOM Fallback',
            model: curModel,
            http: 200,
            inTok: estIn,
            outTok: estOut,
            thinkTok: 0,
            source: `dom_fallback (${snapBaseline}->${finalTok})`,
          });
        }, 4000);
      } else if (
        curTok !== this.domFallbackState.baselineTokens &&
        Date.now() - this.domFallbackState.userTriggeredAt >= 120_000
      ) {
        this.domFallbackState.baselineTokens = curTok;
      }
    };

    const checkDomLockoutFallback = () => {
      const alertElements = selectors.findLockoutAlertElements();
      if (alertElements.length === 0) return;

      const curChat = selectors.getCurrentChatId();
      const curModel = normalizeModel(this.readModelFromDom());
      const attempt = this.activeGenerationAttempt;
      const now = Date.now();
      const hasEligibleAttempt = Boolean(
        attempt &&
          !attempt.succeeded &&
          !attempt.networkLockoutHandled &&
          attempt.chatId === curChat &&
          curModel !== 'unknown' &&
          normalizeModel(attempt.model) === curModel &&
          now - attempt.startedAt < 120_000
      );

      for (const el of alertElements) {
        if (this.staleLockoutElements.has(el)) continue;

        // Track every seen banner so a stale element is never re-attributed after switching models.
        this.staleLockoutElements.add(el);

        if (!hasEligibleAttempt) continue;

        const txt = (el.textContent || '').trim().slice(0, 140);
        if (!txt) continue;

        this.recordLockoutEvent({
          model: curModel,
          triggerSource: 'dom_lockout_modal',
          autoConfirm: true,
          reasonText: txt,
        });
        break;
      }
    };

    ctx.timers.observeMutations(
      document.documentElement,
      { childList: true, subtree: true },
      () => {
        if (this.domCheckTimerId !== -1) return;
        this.domCheckTimerId = ctx.timers.setTimeout(() => {
          this.domCheckTimerId = -1;
          this.syncPlanFromDom(false);

          const curModel = this.readDomModelOnly();
          if (curModel !== 'unknown' && curModel !== this.domFallbackState.lastDomModel) {
            this.handleLocalModelChange(curModel);
            this.scheduleUiRefresh();
          }

          checkDomLockoutFallback();
          checkDomTokenFallback();
        }, 350);
      }
    );
  }
}

const controller = new UsageMeterController();

export const plugin: PowerpackPlugin<UsageMeterPluginSettings> = {
  id: 'usage-meter',
  name: 'Usage Meter',
  description: 'Live per-turn token tracker, Midnight Pacific reset meter, learned weekday/weekend daily caps, and lockout log.',
  icon: '📊',
  order: 50,
  defaultEnabled: true,
  defaultSettings: {
    showHud: true,
  },
  settingsSchema: [
    {
      type: 'info',
      key: 'todayUsageSummary',
      label: 'Today summary',
      getValue: () => controller.getSummaryInfo(),
    },
    {
      type: 'boolean',
      key: 'showHud',
      label: 'Show floating HUD pill',
      description: 'Displays the compact draggable usage bar in the bottom-right corner.',
    },
    {
      type: 'action',
      key: 'openDashboard',
      label: 'Full 5-tab analytics, lockouts & settings',
      buttonLabel: 'Open Dashboard',
      variant: 'primary',
      onClick: (ctx) => {
        ctx.ui.closeSettingsDrawer();
        controller.openDashboard('live');
      },
    },
    {
      type: 'action',
      key: 'openCaps',
      label: 'Learned weekday/weekend caps & lockouts',
      buttonLabel: 'Caps & Lockouts',
      onClick: (ctx) => {
        ctx.ui.closeSettingsDrawer();
        controller.openDashboard('caps');
      },
    },
    {
      type: 'action',
      key: 'exportCsv',
      label: 'Download daily usage CSV',
      buttonLabel: 'Export Daily CSV',
      onClick: () => {
        controller.exportDailyCsvNow();
      },
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
