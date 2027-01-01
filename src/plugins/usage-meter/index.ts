import { STALE_TAB_BLOCKED_ERROR_NAME } from '../../core/bridge';
import { StorageMutationAbort } from '../../core/storage';
import { isEditableEventTarget } from '../../core/ui/dom';
import type {
  HookStatsSnapshot,
  NetRpcCompleteEvent,
  PluginContext,
  PowerpackPlugin,
  QuotaLimitHitEvent,
  QuotaLimitKind,
} from '../../core/types';
import {
  canonicalizeMeterStateAliases,
  computeAnalytics,
  computeModelQuotaState,
  newBucket,
  recomputeLearnedCapsFromLockouts,
  upsertSameDayLockout,
} from './analytics';
import { UsageMeterDashboard, type MutateStateOptions } from './dashboard';
import { exportDailyCsv } from './exporter';
import { UsageMeterHud, type DashboardTab } from './hud';
import {
  estimateRequestInputTokens,
  extractLastTurnFromDriveSaveBody,
  extractModelFromRequest,
  extractModelFromResponse,
  extractResetCountdownFromText,
  extractUsageAndContentFromResponse,
  isDailyQuotaErrorText,
  isRateQuotaErrorText,
  parseCountTokensResponse,
  safeParseStreamingJson,
} from './parsers';
import {
  computeCosts,
  createEmptyMeterState,
  normalizeMeterState,
  normalizeModel,
  parseAndValidateMeterState,
} from './pricing';
import { USAGE_METER_CSS } from './styles';
import { fmtM, getPacificParts, getResetCountdown, uid, weekdayLabelFromDayStr } from './timezone';
import {
  resolveChatMetadataFromSources,
  type HandoffHistoryLike,
  type LineageStoreLike,
  type PinnedChatLike,
  type TurnChatMetadata,
} from './turn-inspector';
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
const RECONCILE_WINDOW_MS = 5 * 60 * 1000;
const USER_CANCEL_WINDOW_MS = 15_000;
const ROUTE_HYDRATION_RETRY_MS = [150, 500, 1200] as const;

function normalizeAlertSig(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/resets?\s+in\s+[^).]+/gi, 'resets in <t>');
}

const NON_PROMPT_CHAT_IDS = new Set([
  'unknown',
  'new_chat',
  'library',
  'history',
  'shared',
  'gallery',
  'templates',
  'create',
  'import',
]);

function isPersistentChatId(chatId: string): boolean {
  return Boolean(chatId && chatId !== 'new_chat' && !chatId.startsWith('session:'));
}

function extractPersistentPromptId(
  candidate?: string | null,
  fallbackLocationPromptId?: string | null
): string | undefined {
  const clean = (raw?: string | null): string | undefined => {
    if (!raw || typeof raw !== 'string') return undefined;
    const stripped = raw.trim().replace(/^prompts\//i, '');
    if (
      !stripped ||
      stripped.startsWith('session:') ||
      NON_PROMPT_CHAT_IDS.has(stripped.toLowerCase())
    ) {
      return undefined;
    }
    return stripped;
  };
  return clean(candidate) ?? clean(fallbackLocationPromptId);
}

function findChunkErrorString(node: unknown, depth = 0): string | null {
  if (depth > 4 || node == null) return null;
  if (typeof node === 'string') {
    if (
      node.length <= 500 &&
      (isDailyQuotaErrorText(node) || isRateQuotaErrorText(node))
    ) {
      return node;
    }
    return null;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findChunkErrorString(item, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function reclassifyRecentEmptyTurnAsRateLimited(
  st: UsageMeterState,
  chatId: string,
  model: string,
  now: number,
  note: string
): number {
  const normModel = normalizeModel(model);
  let attemptedIn = 0;
  for (let i = st.turns.length - 1; i >= 0; i--) {
    const t = st.turns[i];
    if (t.chatId !== chatId) continue;
    if (Math.abs(now - (t.ts || 0)) > 20_000) continue;
    const tm = normalizeModel(t.model);
    if (normModel !== 'unknown' && tm !== 'unknown' && tm !== normModel) continue;
    if (t.outTok === 0 && t.thinkTok === 0 && t.status === 'ok') {
      t.status = 'rate_limited';
      t.note = note;
      if (normModel !== 'unknown' && tm === 'unknown') {
        t.model = normModel;
      }
      attemptedIn = Math.max(attemptedIn, t.inTok || 0);
      break;
    }
  }
  return attemptedIn;
}

function reconcileUnknownDomFallbackTurns(
  st: UsageMeterState,
  chatId: string,
  knownModel: string,
  refTs: number
): number {
  const normalized = normalizeModel(knownModel);
  if (!chatId || normalized === 'unknown') return 0;
  let updated = 0;
  for (const t of st.turns) {
    if (
      t.chatId === chatId &&
      t.source === 'dom_fallback' &&
      normalizeModel(t.model) === 'unknown' &&
      Math.abs(refTs - (t.ts || 0)) <= RECONCILE_WINDOW_MS
    ) {
      t.model = normalized;
      updated++;
    }
  }
  return updated;
}

class UsageMeterController {
  private ctx: PluginContext<UsageMeterPluginSettings> | null = null;
  private pluginSettings: UsageMeterPluginSettings = { showHud: true };
  private appState: UsageMeterState = createEmptyMeterState();
  private hud: UsageMeterHud | null = null;
  private dashboard: UsageMeterDashboard | null = null;

  private initLoadPromise: Promise<void> | null = null;
  private stateHydrated = false;
  private hydrationFailed = false;
  private storageCorrupted = false;
  private corruptedBackupSaved = false;
  private invalidatedNoticeShown = false;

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
  private tabModelChatId = '';
  private currentChatId = '';
  private locationChatIdAtLastRouteEvent = '';
  private lastRouteUrl = '';
  private stalePreRouteModel: string | null = null;
  private stalePreRouteUntil = 0;
  private routeRetryTimerIds: number[] = [];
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
  private readonly emittedTurnTelemetryIds = new Set<string>();
  private staleLockoutSignatures = new WeakMap<Element, string>();
  private activeGenerationAttempt: {
    model: string;
    chatId: string;
    startedAt: number;
    succeeded: boolean;
    networkLockoutHandled: boolean;
    domDailyLockoutHandled: boolean;
    domRateLockoutHandled: boolean;
  } | null = null;
  private lastArmedAt = 0;
  private readonly recentLimitByChat: Record<
    string,
    { model: string; kind: QuotaLimitKind; ts: number; message: string; resetText?: string }
  > = {};
  private lastQuotaEventEmitted = { key: '', kind: '' as string, resetText: '', ts: 0 };
  private lastGenSignature = { key: '', ts: 0 };
  private lastUserCancel: { ts: number; chatId: string } | null = null;
  private stopWatcherDispose: (() => void) | null = null;
  private consecutiveDomFallbacks = 0;
  private consecutiveUnknownModels = 0;

  private domFallbackState = {
    chatId: '',
    baselineTokens: null as number | null,
    userTriggeredAt: 0,
    pendingTimerId: -1,
    lastDomModel: '',
  };

  private refreshTimerId = -1;
  private domCheckTimerId = -1;
  private domLockoutTimerId = -1;
  private lastPlanScanAt = 0;

  async init(ctx: PluginContext<UsageMeterPluginSettings>): Promise<void> {
    this.ctx = ctx;
    this.stateHydrated = false;
    this.hydrationFailed = false;
    this.storageCorrupted = false;
    this.corruptedBackupSaved = false;
    this.invalidatedNoticeShown = false;
    this.consecutiveDomFallbacks = 0;
    this.consecutiveUnknownModels = 0;

    let needsAliasCleanupPersist = false;
    const loadTask = (async () => {
      this.pluginSettings = await ctx.storage.getSettings();
      const read = await ctx.storage.getDataWithStatus<unknown>(STATE_DATA_KEY);
      if (read.status === 'invalidated') {
        this.hydrationFailed = true;
        this.notifyContextInvalidatedOnce();
        return;
      }
      if (read.status === 'error') {
        this.hydrationFailed = true;
        ctx.logger.error(
          'Failed to read stored usage-meter state; keeping writes paused to avoid overwriting existing data.',
          read.error
        );
        return;
      }
      if (!read.found) {
        this.appState = createEmptyMeterState();
        this.stateHydrated = true;
        return;
      }
      const parsed = parseAndValidateMeterState(read.value);
      if (!parsed.ok) {
        this.storageCorrupted = true;
        await this.backupCorruptedRaw(read.value, parsed.reason);
        return;
      }
      needsAliasCleanupPersist = canonicalizeMeterStateAliases(parsed.state);
      this.appState = parsed.state;
      this.stateHydrated = true;
    })();

    this.initLoadPromise = loadTask;
    await loadTask;
    if (this.initLoadPromise === loadTask) {
      this.initLoadPromise = null;
    }

    if (needsAliasCleanupPersist && this.stateHydrated) {
      await this.mutateState((st) => {
        canonicalizeMeterStateAliases(st);
      });
    }

    this.locationChatIdAtLastRouteEvent = ctx.adapter.selectors.getCurrentChatId();
    this.currentChatId = this.locationChatIdAtLastRouteEvent;
    this.tabModelChatId = this.currentChatId;
    this.lastRouteUrl = location.href;

    // Enable MAIN-world network hooks (and mirror to __aispp_main_flags synchronously)
    ctx.bridge.setFlag('usageMeterNet', true);
    ctx.bridge.requestStats();

    // Cross-tab sync: update shared usage totals, turns, and lockouts without overwriting tabModel
    ctx.storage.onDataChange<unknown>(STATE_DATA_KEY, (next) => {
      if (next === undefined || next === null) return;
      const parsed = parseAndValidateMeterState(next);
      if (!parsed.ok) {
        ctx.logger.error(
          `Ignored malformed usage-meter storage update (${parsed.reason}); preserving in-memory state.`
        );
        return;
      }
      this.appState = parsed.state;
      this.stateHydrated = true;
      this.hydrationFailed = false;
      this.storageCorrupted = false;
      if (this.dashboard?.isOpen()) {
        this.renderUiNow();
      } else {
        this.scheduleUiRefresh();
      }
    });

    // Bridge network events from MAIN world
    ctx.bus.on('net:rpc-complete', (ev) => {
      if (
        ev.resText.includes(STALE_TAB_BLOCKED_ERROR_NAME) ||
        ev.resText.includes('Stale Tab Guard')
      ) {
        return;
      }
      this.handleRpcComplete(ev);
    });

    // Clear armed attempt / DOM fallback trigger if the stale-tab firewall blocked the send
    ctx.bus.on('aispp:stale-net-blocked', (ev) => {
      if (this.activeGenerationAttempt && this.activeGenerationAttempt.chatId === ev.chatId) {
        this.activeGenerationAttempt = null;
      }
      if (this.domFallbackState.chatId === ev.chatId) {
        this.domFallbackState.userTriggeredAt = 0;
      }
    });

    // Dual cancel signals: adapter Stop-button click + MAIN-world network AbortError
    this.stopWatcherDispose?.();
    this.stopWatcherDispose = ctx.adapter.selectors.watchStopGeneration(() => {
      this.markUserCancel(this.getActiveChatId());
    });
    ctx.bus.on('net:aborted', (ev) => {
      this.markUserCancel(ev.chatId || this.getActiveChatId());
    });

    ctx.bus.on('net:drive-save', (ev) => {
      this.handleDriveSave(ev.reqBodyText);
    });

    ctx.bus.on('route:change', (ev) => {
      this.handleRouteChange(ev.url, ev.prevUrl);
    });

    // config:model-changed may originate from another tab's savedConfig sync,
    // so only re-read THIS tab's DOM/URL model instead of trusting the event payload.
    ctx.bus.on('config:model-changed', () => {
      if (this.syncTabModelFromDom()) {
        this.scheduleUiRefresh();
      }
    });

    ctx.bus.on('aistudio:generation-attempt', (ev) => {
      this.armGenerationAttempt(ev.modelId, ev.chatId);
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
      if (
        ev.message.includes(STALE_TAB_BLOCKED_ERROR_NAME) ||
        ev.message.includes('Stale Tab Guard')
      ) {
        return;
      }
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
      mutateState: (fn, opts) => this.mutateState(fn, opts),
      recordManualLockout: (model) => {
        void this.recordLockoutEvent({
          model,
          triggerSource: 'manual',
          autoConfirm: true,
          forceSave: true,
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
      resolveTurnChatMetadata: (promptId) => this.resolveTurnChatMetadata(promptId),
      openLineageMap: (promptId, rootId) => {
        ctx.bus.emit('lineage:open-map', { promptId, rootId });
      },
    });
    ctx.ui.mountDialog('dashboard', this.dashboard.getDialog());

    this.hud = new UsageMeterHud({
      getState: () => this.appState,
      getDomModel: () => this.readDomModelOnly(),
      getTabModel: () => this.getTabModelForCurrentRoute(),
      openDashboard: (tab) => this.openDashboard(tab),
      mutateState: (fn) => this.mutateState(fn),
      timers: ctx.timers,
    });
    if (this.pluginSettings.showHud) {
      ctx.ui.mountFloatingPanel('hud', this.hud.getElement());
    }

    ctx.bus.on('ui:reset-positions', () => {
      if (this.appState.settings.hudPos !== null) {
        void this.mutateState((st) => {
          st.settings.hudPos = null;
        });
      } else {
        this.hud?.applySavedPosition();
      }
    });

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

    // Tick countdown & plan/model refresh every 30s (paused in hidden background tabs)
    ctx.timers.setInterval(() => {
      if (document.hidden) return;
      this.syncPlanFromDom(false);
      this.syncTabModelFromDom();
      this.hud?.render();
      if (this.dashboard?.isOpen() && this.dashboard.getActiveTab() === 'live') {
        this.dashboard.render();
      }
    }, 30_000);

    // Immediately refresh HUD/countdown when returning to a visible tab
    ctx.timers.addEventListener(document, 'visibilitychange', () => {
      if (document.hidden || !this.ctx) return;
      this.syncPlanFromDom(false);
      this.syncTabModelFromDom();
      this.hud?.render();
      if (this.dashboard?.isOpen() && this.dashboard.getActiveTab() === 'live') {
        this.dashboard.render();
      }
    });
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

  private markUserCancel(chatId: string): void {
    this.lastUserCancel = { ts: Date.now(), chatId: chatId || '' };
  }

  /** Consumes the short-lived user-cancel window if it applies to this chat. */
  private consumeUserCancel(chatId: string, now = Date.now()): boolean {
    const c = this.lastUserCancel;
    if (!c) return false;
    if (now - c.ts > USER_CANCEL_WINDOW_MS) {
      this.lastUserCancel = null;
      return false;
    }
    const isKnown = (id: string): boolean => Boolean(id) && id !== 'unknown' && !id.startsWith('session:');
    if (isKnown(c.chatId) && isKnown(chatId) && c.chatId !== chatId) return false;
    this.lastUserCancel = null;
    return true;
  }

  dispose(): void {
    this.stopWatcherDispose?.();
    this.stopWatcherDispose = null;
    this.lastUserCancel = null;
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
      if (this.domLockoutTimerId !== -1) {
        this.ctx.timers.clearTimeout(this.domLockoutTimerId);
        this.domLockoutTimerId = -1;
      }
      if (this.domFallbackState.pendingTimerId !== -1) {
        this.ctx.timers.clearTimeout(this.domFallbackState.pendingTimerId);
        this.domFallbackState.pendingTimerId = -1;
      }
      this.clearRouteRetryTimers();
      this.dashboard?.close();
      this.ctx.ui.unmountFloatingPanel('hud');
      this.ctx.ui.unmountDialog('dashboard');
      this.ctx.ui.removeStyleSheet('usage-meter');
    }
    this.staleLockoutSignatures = new WeakMap<Element, string>();
    this.activeGenerationAttempt = null;
    this.lastArmedAt = 0;
    for (const k of Object.keys(this.recentLimitByChat)) {
      delete this.recentLimitByChat[k];
    }
    this.lastQuotaEventEmitted = { key: '', kind: '', resetText: '', ts: 0 };
    this.tabModel = 'unknown';
    this.tabModelChatId = '';
    this.currentChatId = '';
    this.locationChatIdAtLastRouteEvent = '';
    this.lastRouteUrl = '';
    this.stalePreRouteModel = null;
    this.stalePreRouteUntil = 0;
    this.routeRetryTimerIds = [];
    this.lastCountTokensSnapshot = null;
    for (const k of Object.keys(this.lastLockoutNoticeByModel)) {
      delete this.lastLockoutNoticeByModel[k];
    }
    for (const k of Object.keys(this.lastActiveTurnIdByChat)) {
      delete this.lastActiveTurnIdByChat[k];
    }
    this.lastGenSignature = { key: '', ts: 0 };
    this.seenUpdatePromptTurns.clear();
    this.emittedTurnTelemetryIds.clear();
    this.lastPlanScanAt = 0;
    this.domFallbackState = {
      chatId: '',
      baselineTokens: null,
      userTriggeredAt: 0,
      pendingTimerId: -1,
      lastDomModel: '',
    };
    this.hud?.dispose();
    this.hud = null;
    this.dashboard = null;
    this.ctx = null;
    this.initLoadPromise = null;
    this.stateHydrated = false;
    this.hydrationFailed = false;
    this.storageCorrupted = false;
    this.corruptedBackupSaved = false;
    this.invalidatedNoticeShown = false;
    this.consecutiveDomFallbacks = 0;
    this.consecutiveUnknownModels = 0;
    this.appState = createEmptyMeterState();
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

  private getActiveChatId(urlOverride?: string): string {
    if (urlOverride) {
      const fromUrl = this.ctx?.adapter.selectors.getCurrentChatId(urlOverride);
      if (fromUrl) return fromUrl;
    }
    const fromLocation = this.ctx?.adapter.selectors.getCurrentChatId();
    if (this.currentChatId && fromLocation === this.locationChatIdAtLastRouteEvent) {
      return this.currentChatId;
    }
    return fromLocation || this.currentChatId || 'session:new';
  }

  private getTabModelForCurrentRoute(): string {
    const curChat = this.getActiveChatId();
    if (this.tabModel !== 'unknown' && this.tabModelChatId === curChat) {
      return this.tabModel;
    }
    if (isPersistentChatId(curChat)) {
      const hist = this.getLastKnownModelForChatToday(curChat);
      if (hist !== 'unknown') return hist;
    }
    return 'unknown';
  }

  private isStalePreRouteModel(model: string): boolean {
    return (
      this.stalePreRouteModel !== null &&
      Date.now() < this.stalePreRouteUntil &&
      normalizeModel(model) === this.stalePreRouteModel
    );
  }

  private readDomModelOnly(): string {
    const raw = normalizeModel(this.ctx?.adapter.selectors.readModelForMeter('unknown'));
    if (raw !== 'unknown' && this.isStalePreRouteModel(raw)) {
      return 'unknown';
    }
    return raw;
  }

  private readModelFromDom(): string {
    const domModel = this.readDomModelOnly();
    if (domModel !== 'unknown') return domModel;
    return this.getTabModelForCurrentRoute();
  }

  private getLastKnownModelForChatToday(chatId: string): string {
    if (!chatId) return 'unknown';
    const today = getResetCountdown(this.appState.settings.timezoneMode).todayStr;
    let bestTs = -1;
    let bestModel = 'unknown';
    for (const t of this.appState.turns) {
      if (t.chatId !== chatId) continue;
      const day = t.pstDay || getPacificParts(t.ts, this.appState.settings.timezoneMode).dayStr;
      if (day !== today) continue;
      const m = normalizeModel(t.model);
      if (m === 'unknown') continue;
      const ts = t.ts || 0;
      if (ts >= bestTs) {
        bestTs = ts;
        bestModel = m;
      }
    }
    return bestModel;
  }

  private resolveModelForChat(opts: {
    chatId: string;
    payloadModel?: string | null;
    urlOverride?: string;
    preModel?: string | null;
  }): string {
    // (a) Structured model field from RPC request/response payload
    const payloadM = normalizeModel(opts.payloadModel);
    if (payloadM !== 'unknown') return payloadM;

    // (b) Fresh live DOM model RIGHT NOW
    const domM = this.readDomModelOnly();
    if (domM !== 'unknown') return domM;

    // (c) Current tab's tabModel ONLY if observed on this exact chatId/route
    const tabM = normalizeModel(this.tabModel);
    if (tabM !== 'unknown' && this.tabModelChatId && this.tabModelChatId === opts.chatId) {
      return tabM;
    }

    // (d) URL ?model= query param (if present for this route)
    const routeUrl =
      opts.urlOverride ||
      (this.lastRouteUrl &&
      this.ctx?.adapter.selectors.getCurrentChatId(this.lastRouteUrl) === opts.chatId
        ? this.lastRouteUrl
        : undefined);
    const urlM = normalizeModel(
      routeUrl
        ? this.ctx?.adapter.selectors.getUrlModel(routeUrl)
        : this.ctx?.adapter.selectors.getUrlModel()
    );
    if (urlM !== 'unknown') return urlM;

    // (e) Last known non-'unknown' model recorded for this exact chatId today
    const histM = this.getLastKnownModelForChatToday(opts.chatId);
    if (histM !== 'unknown') return histM;

    // Optional fallback to non-stale preModel from same route if still available
    const preM = normalizeModel(opts.preModel);
    if (preM !== 'unknown' && !this.isStalePreRouteModel(preM)) {
      return preM;
    }

    // (f) 'unknown' only if all above are unavailable
    return 'unknown';
  }

  private hasReconcilableUnknownTurns(chatId: string, refTs: number): boolean {
    if (!chatId) return false;
    return this.appState.turns.some(
      (t) =>
        t.chatId === chatId &&
        t.source === 'dom_fallback' &&
        normalizeModel(t.model) === 'unknown' &&
        Math.abs(refTs - (t.ts || 0)) <= RECONCILE_WINDOW_MS
    );
  }

  private hasRecentDomFallbackTurns(chatId: string, refTs: number): boolean {
    if (!chatId) return false;
    return this.appState.turns.some(
      (t) =>
        t.chatId === chatId &&
        t.source === 'dom_fallback' &&
        Math.abs(refTs - (t.ts || 0)) <= RECONCILE_WINDOW_MS
    );
  }

  private clearRouteRetryTimers(): void {
    if (!this.ctx) {
      this.routeRetryTimerIds = [];
      return;
    }
    for (const id of this.routeRetryTimerIds) {
      this.ctx.timers.clearTimeout(id);
    }
    this.routeRetryTimerIds = [];
  }

  private scheduleRouteHydrationRetries(routeChatId: string): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.clearRouteRetryTimers();
    for (const delay of ROUTE_HYDRATION_RETRY_MS) {
      const id = ctx.timers.setTimeout(() => {
        this.routeRetryTimerIds = this.routeRetryTimerIds.filter((tid) => tid !== id);
        if (!this.ctx || this.getActiveChatId() !== routeChatId) return;
        if (delay >= 500) {
          this.stalePreRouteModel = null;
          this.stalePreRouteUntil = 0;
        }
        this.syncPlanFromDom(false);
        if (this.syncTabModelFromDom()) {
          this.scheduleUiRefresh();
        } else {
          this.hud?.render();
        }
      }, delay);
      this.routeRetryTimerIds.push(id);
    }
  }

  private handleRouteChange(nextUrl: string, prevUrl?: string): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const nextChatId = ctx.adapter.selectors.getCurrentChatId(nextUrl);
    const prevChatId =
      this.currentChatId ||
      (prevUrl
        ? ctx.adapter.selectors.getCurrentChatId(prevUrl)
        : ctx.adapter.selectors.getCurrentChatId());
    const routeChanged = nextChatId !== prevChatId;

    this.lastRouteUrl = nextUrl;
    this.locationChatIdAtLastRouteEvent = ctx.adapter.selectors.getCurrentChatId();

    if (routeChanged) {
      const leavingModel =
        this.tabModel !== 'unknown'
          ? this.tabModel
          : normalizeModel(ctx.adapter.selectors.readModelForMeter('unknown'));
      this.currentChatId = nextChatId;
      this.tabModel = 'unknown';
      this.tabModelChatId = nextChatId;
      this.domFallbackState.lastDomModel = '';
      this.domFallbackState.chatId = nextChatId;
      this.domFallbackState.baselineTokens = null;
      if (this.domFallbackState.pendingTimerId !== -1) {
        ctx.timers.clearTimeout(this.domFallbackState.pendingTimerId);
        this.domFallbackState.pendingTimerId = -1;
      }
      this.activeGenerationAttempt = null;
      this.markCurrentLockoutBannersStale();

      if (leavingModel !== 'unknown') {
        this.stalePreRouteModel = leavingModel;
        this.stalePreRouteUntil = Date.now() + 500;
      } else {
        this.stalePreRouteModel = null;
        this.stalePreRouteUntil = 0;
      }
    }

    const domModel = this.readDomModelOnly();
    const urlModel = normalizeModel(ctx.adapter.selectors.getUrlModel(nextUrl));
    if (domModel !== 'unknown') {
      this.handleLocalModelChange(domModel, nextChatId);
    } else if (urlModel !== 'unknown') {
      this.handleLocalModelChange(urlModel, nextChatId);
    }

    if (routeChanged || domModel === 'unknown') {
      this.scheduleRouteHydrationRetries(nextChatId);
    }

    this.hud?.render();
    this.scheduleUiRefresh();
  }

  private markCurrentLockoutBannersStale(reset = false): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (reset) {
      this.staleLockoutSignatures = new WeakMap<Element, string>();
    }
    for (const sig of ctx.adapter.selectors.findLockoutAlertSignals()) {
      this.staleLockoutSignatures.set(sig.element, normalizeAlertSig(sig.text));
    }
  }

  private armGenerationAttempt(modelOverride?: string, chatIdOverride?: string): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = Date.now();
    const curChat = chatIdOverride || this.getActiveChatId();
    const overrideNorm = normalizeModel(modelOverride);
    const resolvedModel =
      overrideNorm !== 'unknown'
        ? overrideNorm
        : this.resolveModelForChat({ chatId: curChat });

    // Avoid double-arming within 100ms when programmatic submit also triggers synthetic click/keydown
    if (
      this.activeGenerationAttempt &&
      this.activeGenerationAttempt.chatId === curChat &&
      now - this.lastArmedAt < 100
    ) {
      if (resolvedModel !== 'unknown' && this.activeGenerationAttempt.model === 'unknown') {
        this.activeGenerationAttempt.model = resolvedModel;
      }
      return;
    }
    this.lastArmedAt = now;

    const { selectors } = ctx.adapter;
    if (this.domFallbackState.chatId !== curChat) {
      this.domFallbackState.chatId = curChat;
      this.domFallbackState.baselineTokens = selectors.readTokenCountFromDom();
    } else if (this.domFallbackState.baselineTokens === null) {
      this.domFallbackState.baselineTokens = selectors.readTokenCountFromDom();
    }

    if (resolvedModel !== 'unknown') {
      this.handleLocalModelChange(resolvedModel, curChat);
    }

    // Snapshot ONLY currently-mounted lockout signals as stale before the new attempt starts.
    // Reused Angular containers that were cleared between turns are dropped so fresh errors trigger cleanly.
    this.markCurrentLockoutBannersStale(true);

    this.domFallbackState.userTriggeredAt = now;
    this.activeGenerationAttempt = {
      model: resolvedModel,
      chatId: curChat,
      startedAt: now,
      succeeded: false,
      networkLockoutHandled: false,
      domDailyLockoutHandled: false,
      domRateLockoutHandled: false,
    };
  }

  private emitQuotaLimitHit(opts: {
    modelId: string;
    kind: QuotaLimitKind;
    message: string;
    resetText?: string;
    source: 'network' | 'dom';
    chatId?: string;
  }): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = Date.now();
    const modelId = normalizeModel(opts.modelId);
    const chatId = opts.chatId || this.getActiveChatId();
    const key = `${chatId}::${modelId}`;

    // Keep recent limit cache for update_prompt reconciliation
    const prevRecent = this.recentLimitByChat[chatId];
    if (
      !prevRecent ||
      now - prevRecent.ts > 20_000 ||
      opts.kind === 'daily' ||
      (!prevRecent.resetText && opts.resetText)
    ) {
      this.recentLimitByChat[chatId] = {
        model: modelId,
        kind: opts.kind,
        ts: now,
        message: opts.message,
        resetText: opts.resetText,
      };
    }

    // Deduplicate identical burst emissions while allowing upgrades (rate -> daily, or adding resetText)
    const isDuplicate =
      this.lastQuotaEventEmitted.key === key &&
      now - this.lastQuotaEventEmitted.ts < 2500 &&
      (this.lastQuotaEventEmitted.kind === opts.kind ||
        this.lastQuotaEventEmitted.kind === 'daily') &&
      (!opts.resetText || Boolean(this.lastQuotaEventEmitted.resetText));
    if (isDuplicate) return;

    this.lastQuotaEventEmitted = {
      key,
      kind: opts.kind,
      resetText: opts.resetText || '',
      ts: now,
    };

    const payload: QuotaLimitHitEvent = {
      modelId,
      kind: opts.kind,
      message: opts.message,
      resetText: opts.resetText,
      source: opts.source,
      chatId,
      ts: now,
    };
    ctx.bus.emit('quota:limit-hit', payload);
  }

  private handleLocalModelChange(nextModel: string, chatIdOverride?: string): boolean {
    const normalized = normalizeModel(nextModel);
    if (!normalized || normalized === 'unknown') return false;
    const chatId = chatIdOverride || this.getActiveChatId();
    const prevModel = this.tabModel;
    const prevChatId = this.tabModelChatId;
    if (
      normalized === prevModel &&
      prevChatId === chatId &&
      this.domFallbackState.lastDomModel === normalized
    ) {
      return false;
    }
    if (prevModel !== 'unknown' && normalized !== prevModel) {
      this.markCurrentLockoutBannersStale();
      this.activeGenerationAttempt = null;
    }
    if (this.stalePreRouteModel && normalized !== this.stalePreRouteModel) {
      this.stalePreRouteModel = null;
      this.stalePreRouteUntil = 0;
    }
    this.domFallbackState.lastDomModel = normalized;
    this.tabModel = normalized;
    this.tabModelChatId = chatId;
    return true;
  }

  private syncTabModelFromDom(urlOverride?: string): boolean {
    const ctx = this.ctx;
    if (!ctx) return false;
    const activeChatId = this.getActiveChatId(urlOverride);
    const domModel = this.readDomModelOnly();
    const routeUrl =
      urlOverride ||
      (this.lastRouteUrl &&
      ctx.adapter.selectors.getCurrentChatId(this.lastRouteUrl) === activeChatId
        ? this.lastRouteUrl
        : undefined);
    const urlModel = normalizeModel(
      routeUrl ? ctx.adapter.selectors.getUrlModel(routeUrl) : ctx.adapter.selectors.getUrlModel()
    );
    const detected =
      domModel !== 'unknown'
        ? domModel
        : urlModel !== 'unknown'
          ? urlModel
          : isPersistentChatId(activeChatId)
            ? this.getLastKnownModelForChatToday(activeChatId)
            : 'unknown';
    if (detected === 'unknown') return false;
    return this.handleLocalModelChange(detected, activeChatId);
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

  private notifyContextInvalidatedOnce(): void {
    if (this.invalidatedNoticeShown || !this.ctx) return;
    this.invalidatedNoticeShown = true;
    this.ctx.ui.toast(
      'Extension was reloaded — refresh this AI Studio tab to resume saving usage data.',
      { level: 'warn', durationMs: 12_000 }
    );
  }

  private async backupCorruptedRaw(raw: unknown, reason: string): Promise<string | null> {
    if (!this.ctx || this.corruptedBackupSaved) return null;
    this.corruptedBackupSaved = true;
    const backupSubKey = `state_backup_${Date.now()}`;
    const fullKey = `aispp:data:usage-meter:${backupSubKey}`;
    try {
      await this.ctx.storage.setData(backupSubKey, raw);
      this.ctx.health.reportAnomaly({
        id: 'usage-meter:storage-corrupted',
        source: 'usage-meter',
        category: 'core',
        severity: 'warn',
        message: `Usage Meter state validation failed (${reason}); raw backup preserved`,
        details: `Backup key: ${fullKey}`,
      });
      this.ctx.logger.error(
        `Usage Meter state validation failed (${reason}). Preserved raw payload under "${fullKey}" and paused writes so existing data is not overwritten.`
      );
      this.ctx.ui.toast(
        `Usage Meter data could not be parsed (${reason}). Raw backup saved safely without overwriting.`,
        { level: 'error', durationMs: 12_000 }
      );
      return fullKey;
    } catch (err) {
      this.ctx.logger.error(
        `Usage Meter state validation failed (${reason}) and raw backup write failed; writes remain paused.`,
        err
      );
      return null;
    }
  }

  private renderUiNow(): void {
    if (!this.ctx) return;
    if (this.refreshTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.refreshTimerId);
      this.refreshTimerId = -1;
    }
    if (this.pluginSettings.showHud) {
      this.hud?.render();
    }
    if (this.dashboard?.isOpen()) {
      this.dashboard.render();
    }
  }

  private async mutateStateDetailed(
    mutatorFn: (st: UsageMeterState) => void,
    opts?: MutateStateOptions
  ): Promise<{
    state: UsageMeterState;
    persisted: boolean;
    reason?: 'invalidated' | 'corrupted' | 'unhydrated' | 'error' | 'aborted';
  }> {
    if (this.initLoadPromise) {
      await this.initLoadPromise;
    }
    if (!this.ctx) {
      if (!this.stateHydrated && !opts?.allowOverwriteCorrupted) {
        return { state: this.appState, persisted: false, reason: 'unhydrated' };
      }
      mutatorFn(this.appState);
      return { state: this.appState, persisted: false };
    }
    if (!this.ctx.storage.isAvailable()) {
      this.notifyContextInvalidatedOnce();
      return { state: this.appState, persisted: false, reason: 'invalidated' };
    }
    if (!opts?.allowOverwriteCorrupted) {
      if (this.storageCorrupted) {
        return { state: this.appState, persisted: false, reason: 'corrupted' };
      }
      if (this.hydrationFailed || !this.stateHydrated) {
        return { state: this.appState, persisted: false, reason: 'unhydrated' };
      }
    }

    let abortedDueToCorruption = false;
    try {
      const updated = await this.ctx.storage.mutateData<unknown>(
        STATE_DATA_KEY,
        createEmptyMeterState(),
        (latestRaw) => {
          if (!opts?.allowOverwriteCorrupted) {
            const parsed = parseAndValidateMeterState(latestRaw);
            if (!parsed.ok) {
              abortedDueToCorruption = true;
              this.storageCorrupted = true;
              void this.backupCorruptedRaw(latestRaw, parsed.reason);
              throw new StorageMutationAbort(parsed.reason);
            }
            const normalized = parsed.state;
            mutatorFn(normalized);
            return normalized;
          }
          const normalized = normalizeMeterState(latestRaw);
          mutatorFn(normalized);
          return normalized;
        }
      );

      if (!this.ctx || !this.ctx.storage.isAvailable()) {
        this.notifyContextInvalidatedOnce();
        return { state: this.appState, persisted: false, reason: 'invalidated' };
      }

      this.appState = normalizeMeterState(updated);
      if (opts?.allowOverwriteCorrupted) {
        this.storageCorrupted = false;
        this.hydrationFailed = false;
        this.stateHydrated = true;
        this.corruptedBackupSaved = false;
      }
      if (opts?.immediateRender || this.dashboard?.isOpen()) {
        this.renderUiNow();
      } else {
        this.scheduleUiRefresh();
      }
      return { state: this.appState, persisted: true };
    } catch (err) {
      if (err instanceof StorageMutationAbort) {
        return {
          state: this.appState,
          persisted: false,
          reason: abortedDueToCorruption ? 'corrupted' : 'aborted',
        };
      }
      this.ctx?.logger.error(
        'Failed to persist usage-meter state; preserving in-memory and stored data.',
        err
      );
      return { state: this.appState, persisted: false, reason: 'error' };
    }
  }

  private async mutateState(
    mutatorFn: (st: UsageMeterState) => void,
    opts?: MutateStateOptions
  ): Promise<UsageMeterState> {
    const res = await this.mutateStateDetailed(mutatorFn, opts);
    return res.state;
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
    if (!ctx || !this.stateHydrated || this.hydrationFailed || this.storageCorrupted) return null;
    if (!ctx.storage.isAvailable()) return null;
    const now = Date.now();
    // Avoid re-walking nav/account DOM every 350ms when plan was already scanned recently
    if (!force && this.appState.settings.detectedPlan && now - this.lastPlanScanAt < 10_000) {
      return this.appState.settings.detectedPlan;
    }
    this.lastPlanScanAt = now;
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

  private emitTurnTelemetry(record: TurnRecord): void {
    const ctx = this.ctx;
    if (!ctx || !record.promptId) return;
    if (this.emittedTurnTelemetryIds.has(record.id)) return;
    this.emittedTurnTelemetryIds.add(record.id);
    if (this.emittedTurnTelemetryIds.size > 200) {
      const keep = Array.from(this.emittedTurnTelemetryIds).slice(-100);
      this.emittedTurnTelemetryIds.clear();
      for (const k of keep) this.emittedTurnTelemetryIds.add(k);
    }

    const inputTokens = Math.max(0, Math.round(record.inTok || 0));
    const outputTokens = Math.max(0, Math.round(record.outTok || 0));
    const thinkingTokens = Math.max(0, Math.round(record.thinkTok || 0));
    const totalTokens = inputTokens + outputTokens + thinkingTokens;
    const costs = computeCosts(
      record.model,
      inputTokens,
      outputTokens,
      thinkingTokens,
      this.appState.settings.customPricing
    );

    ctx.bus.emit('usage:turn-recorded', {
      promptId: record.promptId,
      model: record.model,
      inputTokens,
      outputTokens,
      thinkingTokens,
      totalTokens,
      status: record.status,
      timestamp: record.ts,
      estimatedCostUsd: costs.costUncached,
      turnId: record.id,
    });
  }

  private async resolveTurnChatMetadata(promptId: string | null): Promise<TurnChatMetadata> {
    const ctx = this.ctx;
    if (!ctx || !promptId) {
      return { promptId: null, title: null, inLineage: false };
    }

    const [lineageData, handoffHistory, pinnedChats, learnedRoutes] = await Promise.all([
      ctx.storage.readExternalData<LineageStoreLike | null>('handoff-workflow', 'lineage', null),
      ctx.storage.readExternalData<HandoffHistoryLike[]>('handoff-workflow', 'history', []),
      ctx.storage.readExternalData<PinnedChatLike[]>('real-links', 'pins', []),
      ctx.storage.readExternalData<Record<string, string>>('real-links', 'routes', {}),
    ]);

    return resolveChatMetadataFromSources(promptId, {
      currentPagePromptId: ctx.adapter.selectors.getPromptIdFromLocation?.() ?? null,
      currentPageTitle: ctx.adapter.selectors.getCurrentChatTitle(),
      lineageData,
      handoffHistory,
      pinnedChats,
      learnedRoutes,
    });
  }

  private recordTurn(turnData: Partial<TurnRecord>): TurnRecord {
    const now = turnData.ts || Date.now();
    const chatId = turnData.chatId || this.getActiveChatId() || 'unknown';
    const promptId = extractPersistentPromptId(
      turnData.promptId ?? chatId,
      this.ctx?.adapter.selectors.getPromptIdFromLocation?.()
    );
    const model = this.resolveModelForChat({
      chatId,
      payloadModel: turnData.model,
    });
    if (model !== 'unknown' && chatId === this.getActiveChatId()) {
      this.handleLocalModelChange(model, chatId);
    }
    const pst = getPacificParts(now, this.appState.settings.timezoneMode);
    const id = turnData.id || uid('turn');

    const record: TurnRecord = {
      id,
      ts: now,
      pstDay: turnData.pstDay || pst.dayStr,
      isWeekend: turnData.isWeekend !== undefined ? turnData.isWeekend : pst.isWeekend,
      model,
      chatId,
      ...(promptId ? { promptId } : {}),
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
      if (record.model !== 'unknown') {
        reconcileUnknownDomFallbackTurns(st, record.chatId, record.model, now);
      }
    });

    this.lastActiveTurnIdByChat[record.chatId] = {
      id: record.id,
      ts: now,
      source: record.source,
    };
    this.trackCaptureHealth(record.source, record.model);
    this.emitTurnTelemetry(record);
    return record;
  }

  private clearNetworkDrift(): void {
    this.consecutiveDomFallbacks = 0;
    this.ctx?.health.clearAnomaly('usage-meter:network-drift');
  }

  private clearDriftOnNetworkCapture(
    source: 'update_prompt' | 'count_tokens' | 'drive_sync',
    model: string
  ): void {
    if (normalizeModel(model) !== 'unknown') {
      this.trackCaptureHealth(source, model);
    } else {
      this.clearNetworkDrift();
    }
  }

  private trackCaptureHealth(source: string, model: string): void {
    const ctx = this.ctx;
    if (!ctx) return;

    if (source === 'dom_fallback') {
      this.consecutiveDomFallbacks++;
      if (this.consecutiveDomFallbacks >= 3) {
        ctx.health.reportAnomaly({
          id: 'usage-meter:network-drift',
          source: 'usage-meter',
          category: 'network',
          severity: 'warn',
          message:
            'Network capture missed 3+ consecutive turns — AI Studio API format may have changed',
          details: `Consecutive unreconciled DOM fallback turns: ${this.consecutiveDomFallbacks}`,
        });
      }
    } else if (
      source === 'usage_metadata' ||
      source === 'update_prompt' ||
      source === 'count_tokens' ||
      source === 'ui_counter' ||
      source === 'estimate' ||
      source === 'drive_sync'
    ) {
      this.clearNetworkDrift();
    }

    if (normalizeModel(model) === 'unknown') {
      this.consecutiveUnknownModels++;
      if (this.consecutiveUnknownModels >= 2) {
        ctx.health.reportAnomaly({
          id: 'usage-meter:unknown-model-drift',
          source: 'usage-meter',
          category: 'network',
          severity: 'warn',
          message:
            'Model attribution resolved to "unknown" for 2+ consecutive turns — AI Studio payload or DOM selector may have changed',
          details: `Consecutive unknown model turns: ${this.consecutiveUnknownModels}`,
        });
      }
    } else {
      this.consecutiveUnknownModels = 0;
      ctx.health.clearAnomaly('usage-meter:unknown-model-drift');
    }
  }

  private async recordLockoutEvent(opts: {
    model?: string;
    triggerSource: string;
    attemptedInTok?: number;
    autoConfirm?: boolean;
    forceSave?: boolean;
    reasonText?: string;
    chatId?: string;
  }): Promise<LockoutRecord | null> {
    const ctx = this.ctx;
    if (!ctx) return null;

    const domModel = this.readDomModelOnly();
    const m = normalizeModel(
      opts.model || (domModel !== 'unknown' ? domModel : this.getTabModelForCurrentRoute())
    );
    if (!m || m === 'unknown') return null;

    const now = Date.now();
    const chatId = opts.chatId || this.getActiveChatId();
    const todayStr = getResetCountdown(this.appState.settings.timezoneMode).todayStr;
    const debounceKey = `${m}::${todayStr}`;
    const currentAnalytics = computeAnalytics(this.appState);
    const currentRawTok = currentAnalytics.todayByModel[m]?.rawTok ?? 0;
    const existingSameDay = this.appState.lockouts.find(
      (lo) => !lo.ignored && lo.pstDay === todayStr && normalizeModel(lo.model) === m
    );
    const usageIncreasedSinceLockout = Boolean(
      existingSameDay && currentRawTok > existingSameDay.rawTok
    );
    const wasResumed = computeModelQuotaState(this.appState, m).status === 'resumed';
    const bypassDebounce = Boolean(
      opts.forceSave ||
        opts.triggerSource === 'manual' ||
        usageIncreasedSinceLockout ||
        wasResumed
    );
    if (
      !bypassDebounce &&
      this.lastLockoutNoticeByModel[debounceKey] &&
      now - this.lastLockoutNoticeByModel[debounceKey] < 10 * 60 * 1000
    ) {
      return null;
    }
    this.lastLockoutNoticeByModel[debounceKey] = now;

    let createdLockout: LockoutRecord | null = null;
    let replacedLockouts: LockoutRecord[] = [];
    let promptRawTok = 0;
    let promptAttemptedIn = Math.round(opts.attemptedInTok || 0);
    let shouldPromptConfirm = false;

    const res = await this.mutateStateDetailed(
      (st) => {
        // Reclassify any immediately preceding 0-out/0-think update_prompt turn so it does NOT inflate raw usage
        let reclaimedAttemptedIn = 0;
        if (opts.triggerSource !== 'manual') {
          reclaimedAttemptedIn = reclassifyRecentEmptyTurnAsRateLimited(
            st,
            chatId,
            m,
            now,
            'quota'
          );
        }

        const analytics = computeAnalytics(st);
        const bucket = analytics.todayByModel[m] || newBucket();
        const pst = getPacificParts(now, st.settings.timezoneMode);
        const plan = st.settings.plan.toUpperCase();
        const attemptedInTok = Math.round(opts.attemptedInTok || reclaimedAttemptedIn || 0);

        promptRawTok = bucket.rawTok;
        promptAttemptedIn = attemptedInTok;

        const shouldAutoSave = Boolean(
          opts.forceSave ||
            opts.triggerSource === 'manual' ||
            (opts.autoConfirm && st.settings.autoSaveLockout)
        );
        if (!shouldAutoSave) {
          shouldPromptConfirm = true;
          if (reclaimedAttemptedIn === 0) {
            throw new StorageMutationAbort('confirm_prompt_only');
          }
          return;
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
          attemptedInTok,
          triggerSource: opts.triggerSource,
          reasonText: (opts.reasonText || '').slice(0, 140),
          ignored: false,
        };

        const { replaced } = upsertSameDayLockout(st, lockout);
        replacedLockouts = replaced;
        const replacedHadPositive = replaced.some((lo) => lo.rawTok > 0);
        // Never pollute learned token caps with a 0-token lockout sample
        if (lockout.rawTok > 0 || replacedHadPositive) {
          recomputeLearnedCapsFromLockouts(st);
        }
        createdLockout = lockout;
      },
      { immediateRender: true }
    );

    if (shouldPromptConfirm) {
      if (!res.persisted && res.reason !== 'aborted') {
        delete this.lastLockoutNoticeByModel[debounceKey];
        return null;
      }
      ctx.ui.toast(
        `⚠️ Rate limit on ${m} (${fmtM(promptRawTok)} raw today). Save as daily cap?`,
        {
          level: 'warn',
          durationMs: 18_000,
          actions: [
            {
              label: 'Save Daily Cap',
              onClick: () => {
                void this.recordLockoutEvent({
                  model: m,
                  triggerSource: `${opts.triggerSource}_confirmed`,
                  attemptedInTok: promptAttemptedIn,
                  autoConfirm: true,
                  forceSave: true,
                  reasonText: opts.reasonText,
                  chatId,
                });
              },
            },
            { label: 'Just RPM', onClick: () => {} },
          ],
        }
      );
      return null;
    }

    if (!res.persisted || !createdLockout) {
      delete this.lastLockoutNoticeByModel[debounceKey];
      return null;
    }

    const savedLockout: LockoutRecord = createdLockout;
    const prevSameDay = replacedLockouts;
    const dayTag = savedLockout.isWeekend ? 'Weekend' : 'Weekday';
    const actionVerb = prevSameDay.length > 0 ? 'updated' : 'saved';
    const msg =
      savedLockout.rawTok > 0
        ? `🔒 Daily limit ${actionVerb} for ${m} (${savedLockout.plan} ${dayTag}): ${fmtM(savedLockout.rawTok)} raw / ${fmtM(savedLockout.w5Tok)} 5x`
        : `🔒 Daily lockout noted for ${m} (${savedLockout.plan} ${dayTag}) — 0 tokens tracked today (learned cap unchanged)`;

    ctx.ui.toast(msg, {
      level: 'error',
      durationMs: 12_000,
      actions: [
        {
          label: 'Undo',
          onClick: async () => {
            const undoRes = await this.mutateStateDetailed(
              (st) => {
                const idx = st.lockouts.findIndex((x) => x.id === savedLockout.id);
                if (idx >= 0) {
                  if (prevSameDay.length > 0) {
                    st.lockouts.splice(idx, 1, ...prevSameDay);
                  } else {
                    st.lockouts.splice(idx, 1);
                  }
                }
                if (savedLockout.rawTok > 0 || prevSameDay.some((lo) => lo.rawTok > 0)) {
                  recomputeLearnedCapsFromLockouts(st);
                }
              },
              { immediateRender: true }
            );
            if (undoRes.persisted) {
              ctx.ui.toast(
                prevSameDay.length > 0
                  ? `Restored previous lockout record for ${m}`
                  : `Removed lockout record for ${m}`,
                { level: 'info', durationMs: 3000 }
              );
            }
          },
        },
      ],
    });

    return savedLockout;
  }

  private handleDriveSave(bodyText: string): void {
    const parsed = extractLastTurnFromDriveSaveBody(bodyText);
    if (!parsed || !this.ctx) return;

    const chatId = this.ctx.adapter.selectors.getCurrentChatId();
    const recent = this.lastActiveTurnIdByChat[chatId];
    const maxWindowMs = recent?.source === 'dom_fallback' ? 120_000 : 30_000;
    if (!recent || Date.now() - recent.ts > maxWindowMs) return;
    if (recent.source === 'usage_metadata') return;

    if (recent.source === 'dom_fallback' || this.consecutiveDomFallbacks > 0) {
      this.clearNetworkDrift();
    }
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
    const { kind, url, reqBodyText, status, resText, preDomTokens, preModel, chatId, transport } = ev;

    const targetChatId = chatId || this.getActiveChatId();

    if (kind === 'count_tokens') {
      this.hookStats.matchedCount++;
      const toks = parseCountTokensResponse(resText);
      if (status < 400 && toks && toks > 0) {
        const model = this.resolveModelForChat({
          chatId: targetChatId,
          payloadModel: extractModelFromRequest(url, reqBodyText) || extractModelFromResponse(resText),
          preModel,
        });
        this.lastCountTokensSnapshot = {
          model,
          tokens: toks,
          ts: Date.now(),
          chatId: targetChatId,
        };
        this.clearDriftOnNetworkCapture('count_tokens', model);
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
    const payloadModel =
      extractModelFromRequest(url, reqBodyText) || extractModelFromResponse(resText);
    const model = this.resolveModelForChat({
      chatId: targetChatId,
      payloadModel,
      preModel,
    });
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

    const parsedOutTok = parsed.outTok ?? Math.ceil(parsed.estOutChars / 4);
    const hasExplicitQuotaRpcError =
      status === 429 ||
      Boolean(parsed.errorMessage && (parsed.dailyLimitHit || parsed.rateLimitHit));
    const isQuotaRpcFailure =
      hasExplicitQuotaRpcError ||
      (parsedOutTok === 0 && (parsed.dailyLimitHit || parsed.rateLimitHit));

    this.pushDebug({
      kind: `GenerateContent (${transport})`,
      model,
      http: status,
      inTok: parsed.inTok ?? bestFallbackIn,
      outTok: parsedOutTok,
      thinkTok: parsed.thinkTok ?? Math.ceil(parsed.estThinkChars / 4),
      source: parsed.source || fallbackSource,
      dailyLimit: isQuotaRpcFailure && parsed.dailyLimitHit,
      rateLimit: isQuotaRpcFailure,
      safety: parsed.safetyBlocked,
    });

    if (isQuotaRpcFailure) {
      const limitKind: QuotaLimitKind = parsed.dailyLimitHit ? 'daily' : 'rate';
      const limitMsg =
        parsed.errorMessage ||
        (parsed.dailyLimitHit ? 'Daily quota limit reached' : `Rate limit exceeded (HTTP ${status || 429})`);
      const resetText = parsed.resetText || extractResetCountdownFromText(limitMsg);

      if (
        this.activeGenerationAttempt &&
        (this.activeGenerationAttempt.chatId === targetChatId ||
          this.doesAttemptMatch(targetChatId, model))
      ) {
        this.activeGenerationAttempt.networkLockoutHandled = true;
      }
      this.lastUserCancel = null; // quota lockout is never masked by a cancel
      this.markCurrentLockoutBannersStale();
      this.emitQuotaLimitHit({
        modelId: model,
        kind: limitKind,
        message: limitMsg,
        resetText,
        source: 'network',
        chatId: targetChatId,
      });
      void this.recordLockoutEvent({
        model,
        triggerSource: parsed.dailyLimitHit ? 'rpc_daily_limit' : `http_${status || '429'}`,
        attemptedInTok: parsed.inTok || bestFallbackIn,
        autoConfirm: parsed.dailyLimitHit,
        reasonText: limitMsg,
        chatId: targetChatId,
      });
      return;
    }

    if (status >= 500) {
      this.lastUserCancel = null;
      this.recordTurn({
        model,
        chatId,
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
    if (outTok > 0) {
      delete this.recentLimitByChat[targetChatId];
      if (chatId) delete this.recentLimitByChat[chatId];
    }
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

    const upgradedTurn = upgradeId
      ? this.appState.turns.find((t) => t.id === upgradeId)
      : undefined;
    const wasCanceled = this.consumeUserCancel(chatId, now) || upgradedTurn?.status === 'canceled';
    const turnStatus: TurnRecord['status'] = parsed.safetyBlocked
      ? 'safety_block'
      : wasCanceled
        ? 'canceled'
        : isSafety
          ? 'safety_block'
          : 'ok';

    this.recordTurn({
      id: upgradeId,
      model,
      chatId,
      inTok,
      outTok,
      thinkTok,
      status: turnStatus,
      source,
    });
  }

  private handleUpdatePromptComplete(resText: string, transport: string, status: number): void {
    if (!this.ctx || !resText || status >= 400) return;
    const roots = safeParseStreamingJson(resText);
    const root = roots[0];
    if (!Array.isArray(root)) return;

    const rawPromptId = typeof root[0] === 'string' ? root[0] : '';
    const chatId = rawPromptId.replace(/^prompts\//i, '') || this.getActiveChatId();
    const rpcModelRaw =
      Array.isArray(root[3]) && typeof root[3][2] === 'string' ? normalizeModel(root[3][2]) : '';
    const rpcModel =
      rpcModelRaw && rpcModelRaw !== 'unknown'
        ? rpcModelRaw
        : extractModelFromResponse(resText) || '';
    const now = Date.now();
    const resolvedModel = this.resolveModelForChat({
      chatId,
      payloadModel: rpcModel && rpcModel !== 'unknown' ? rpcModel : null,
    });
    if (rpcModel && rpcModel !== 'unknown' && chatId === this.getActiveChatId()) {
      this.handleLocalModelChange(rpcModel, chatId);
      if (
        this.activeGenerationAttempt &&
        this.activeGenerationAttempt.chatId === chatId &&
        normalizeModel(this.activeGenerationAttempt.model) === 'unknown'
      ) {
        this.activeGenerationAttempt.model = rpcModel;
      }
    }
    const chunks: unknown[] =
      Array.isArray(root[13]) && Array.isArray(root[13][0]) ? (root[13][0] as unknown[]) : [];
    if (chunks.length === 0) {
      if (resolvedModel !== 'unknown' && this.hasReconcilableUnknownTurns(chatId, now)) {
        this.clearNetworkDrift();
        void this.mutateState((st) => {
          reconcileUnknownDomFallbackTurns(st, chatId, resolvedModel, now);
        });
      }
      return;
    }

    let runningCtx = 0;
    let pendingUser = false;
    let lastIn = 0;
    let lastOut = 0;
    let lastThink = 0;
    let lastModelTsMs = 0;
    let lastModelIdx = -1;
    let lastModelChunkError: string | null = null;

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
          lastModelChunkError = null;
          pendingUser = false;
        }
        const chunkErr = findChunkErrorString(ch.slice(1));
        if (chunkErr) {
          lastModelChunkError = chunkErr;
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

    const hasRealOutput = lastOut > 0;
    const isEmptyFailedOutput = lastOut === 0 && lastThink === 0;
    if (isEmptyFailedOutput) {
      // Check DOM lockout signals synchronously in case the modal/toast/banner is already rendered
      this.checkDomLockoutFallback();
    } else if (hasRealOutput) {
      delete this.recentLimitByChat[chatId];
      if (this.activeGenerationAttempt && this.doesAttemptMatch(chatId, resolvedModel)) {
        this.activeGenerationAttempt.succeeded = true;
      }
    } else if (
      !lastModelChunkError &&
      this.activeGenerationAttempt &&
      this.doesAttemptMatch(chatId, resolvedModel)
    ) {
      this.activeGenerationAttempt.succeeded = true;
    }

    const recentLimit = this.recentLimitByChat[chatId];
    const hasActiveLimit = Boolean(
      lastModelChunkError ||
        (recentLimit && now - recentLimit.ts < 25_000) ||
        (this.activeGenerationAttempt &&
          this.activeGenerationAttempt.chatId === chatId &&
          (this.activeGenerationAttempt.networkLockoutHandled ||
            this.activeGenerationAttempt.domDailyLockoutHandled ||
            this.activeGenerationAttempt.domRateLockoutHandled))
    );

    if (!hasRealOutput && lastModelChunkError && resolvedModel !== 'unknown') {
      const chunkKind: QuotaLimitKind = isDailyQuotaErrorText(lastModelChunkError) ? 'daily' : 'rate';
      const chunkReset = extractResetCountdownFromText(lastModelChunkError);
      this.emitQuotaLimitHit({
        modelId: resolvedModel,
        kind: chunkKind,
        message: lastModelChunkError,
        resetText: chunkReset,
        source: 'network',
        chatId,
      });
      if (chunkKind === 'daily') {
        void this.recordLockoutEvent({
          model: resolvedModel,
          triggerSource: 'update_prompt_error',
          attemptedInTok: lastIn,
          autoConfirm: true,
          reasonText: lastModelChunkError,
          chatId,
        });
      }
    }

    const turnStatus: TurnRecord['status'] =
      !hasRealOutput && ((isEmptyFailedOutput && hasActiveLimit) || Boolean(lastModelChunkError))
        ? 'rate_limited'
        : 'ok';
    const turnNote = turnStatus === 'rate_limited' ? 'quota' : '';

    this.pushDebug({
      kind: `UpdatePrompt (${transport})`,
      model: resolvedModel,
      http: status,
      inTok: lastIn,
      outTok: lastOut,
      thinkTok: lastThink,
      source: turnStatus === 'rate_limited' ? 'update_prompt (limit)' : 'update_prompt',
    });

    if (lastModelIdx < 0 || (lastIn === 0 && lastOut === 0)) {
      if (resolvedModel !== 'unknown' && this.hasReconcilableUnknownTurns(chatId, now)) {
        this.clearNetworkDrift();
        void this.mutateState((st) => {
          reconcileUnknownDomFallbackTurns(st, chatId, resolvedModel, now);
        });
      }
      return;
    }

    const turnKey = `${chatId}::${lastModelIdx}::${Math.round(lastModelTsMs / 1000)}`;
    const recent = this.lastActiveTurnIdByChat[chatId];

    const resolvedPromptId = extractPersistentPromptId(
      chatId,
      this.ctx.adapter.selectors.getPromptIdFromLocation?.()
    );

    const recentWindowMs = recent?.source === 'dom_fallback' ? 120_000 : 45_000;
    if (recent && now - recent.ts < recentWindowMs) {
      this.recordSeenUpdatePromptTurn(turnKey);
      this.clearDriftOnNetworkCapture('update_prompt', resolvedModel);
      let newlyAttributedTurn: TurnRecord | null = null;
      void this.mutateState((st) => {
        const t = st.turns.find((x) => x.id === recent.id);
        if (t) {
          if (resolvedPromptId && !t.promptId) {
            t.promptId = resolvedPromptId;
          }
          if (
            resolvedModel !== 'unknown' &&
            (normalizeModel(t.model) === 'unknown' || !t.model.includes('-'))
          ) {
            t.model = resolvedModel;
          }
          if (t.source !== 'usage_metadata') {
            t.inTok = lastIn;
            t.outTok = lastOut;
            t.thinkTok = Math.max(t.thinkTok || 0, lastThink);
            t.source = 'update_prompt';
            if (turnStatus === 'rate_limited') {
              t.status = 'rate_limited';
              t.note = turnNote;
            } else if (hasRealOutput && t.status === 'rate_limited') {
              t.status = this.consumeUserCancel(chatId, now) ? 'canceled' : 'ok';
              if (t.note === 'quota' || t.note === 'limit') {
                t.note = '';
              }
            } else if (
              (t.status === 'ok' || t.status === 'safety_block') &&
              this.consumeUserCancel(chatId, now)
            ) {
              t.status = 'canceled';
            }
            recent.source = 'update_prompt';
          }
          if (t.promptId && !this.emittedTurnTelemetryIds.has(t.id)) {
            newlyAttributedTurn = { ...t };
          }
        }
        if (resolvedModel !== 'unknown') {
          reconcileUnknownDomFallbackTurns(st, chatId, resolvedModel, now);
        }
      }).then(() => {
        if (newlyAttributedTurn) {
          this.emitTurnTelemetry(newlyAttributedTurn);
        }
      });
      return;
    }

    const isFresh = lastModelTsMs > 0 ? Math.abs(now - lastModelTsMs) < 120_000 : false;
    const hasRecentDomFallback = this.hasRecentDomFallbackTurns(chatId, now);
    if (!isFresh || this.seenUpdatePromptTurns.has(turnKey)) {
      if (isFresh || hasRecentDomFallback) {
        this.clearDriftOnNetworkCapture('update_prompt', resolvedModel);
      }
      if (resolvedModel !== 'unknown' && this.hasReconcilableUnknownTurns(chatId, now)) {
        void this.mutateState((st) => {
          reconcileUnknownDomFallbackTurns(st, chatId, resolvedModel, now);
        });
      }
      return;
    }

    const existingTurn = this.appState.turns.find(
      (t) =>
        t.chatId === chatId &&
        (Math.abs((t.ts || 0) - lastModelTsMs) < 20_000 ||
          (t.source === 'dom_fallback' &&
            Math.abs((t.ts || 0) - lastModelTsMs) < 120_000))
    );
    this.recordSeenUpdatePromptTurn(turnKey);
    if (existingTurn) {
      this.clearDriftOnNetworkCapture('update_prompt', resolvedModel);
      if (existingTurn.source === 'dom_fallback') {
        void this.mutateState((st) => {
          const t = st.turns.find((x) => x.id === existingTurn.id);
          if (t && t.source === 'dom_fallback') {
            if (resolvedPromptId && !t.promptId) {
              t.promptId = resolvedPromptId;
            }
            if (resolvedModel !== 'unknown' && normalizeModel(t.model) === 'unknown') {
              t.model = resolvedModel;
            }
            t.inTok = lastIn;
            t.outTok = lastOut;
            t.thinkTok = Math.max(t.thinkTok || 0, lastThink);
            t.source = 'update_prompt';
            if (turnStatus === 'rate_limited') {
              t.status = 'rate_limited';
              t.note = turnNote;
            } else if (hasRealOutput && t.status === 'rate_limited') {
              t.status = this.consumeUserCancel(chatId, now) ? 'canceled' : 'ok';
              if (t.note === 'quota' || t.note === 'limit') {
                t.note = '';
              }
            }
          }
          if (resolvedModel !== 'unknown') {
            reconcileUnknownDomFallbackTurns(st, chatId, resolvedModel, now);
          }
        });
      } else if (resolvedModel !== 'unknown' && this.hasReconcilableUnknownTurns(chatId, now)) {
        void this.mutateState((st) => {
          reconcileUnknownDomFallbackTurns(st, chatId, resolvedModel, now);
        });
      }
      return;
    }

    this.recordTurn({
      ts: lastModelTsMs || now,
      model: resolvedModel,
      chatId,
      inTok: lastIn,
      outTok: lastOut,
      thinkTok: lastThink,
      status:
        turnStatus === 'ok' && this.consumeUserCancel(chatId, now) ? 'canceled' : turnStatus,
      source: 'update_prompt',
      note: turnNote,
    });
  }

  private recordSeenUpdatePromptTurn(turnKey: string): void {
    this.seenUpdatePromptTurns.add(turnKey);
    // Prevent unbounded Set growth across long-lived AI Studio sessions
    if (this.seenUpdatePromptTurns.size > 200) {
      const keep = Array.from(this.seenUpdatePromptTurns).slice(-100);
      this.seenUpdatePromptTurns.clear();
    this.emittedTurnTelemetryIds.clear();
      for (const k of keep) this.seenUpdatePromptTurns.add(k);
    }
  }

  private checkDomLockoutFallback(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const signals = ctx.adapter.selectors.findLockoutAlertSignals();
    if (signals.length === 0) return;

    const curChat = this.getActiveChatId();
    const curModel = normalizeModel(this.resolveModelForChat({ chatId: curChat }));
    const attempt = this.activeGenerationAttempt;
    const now = Date.now();
    const attemptModel = attempt ? normalizeModel(attempt.model) : 'unknown';

    // Attribute strictly to the attempt's model (never a newly switched model).
    // If attempt started before model hydrated ('unknown'), bind it to the resolved chat model.
    const targetModel = attemptModel !== 'unknown' ? attemptModel : curModel;
    const modelMatchesAttempt = Boolean(
      attempt &&
        (attemptModel === 'unknown' ||
          curModel === 'unknown' ||
          attemptModel === curModel)
    );

    const hasEligibleAttempt = Boolean(
      attempt &&
        !attempt.succeeded &&
        !attempt.networkLockoutHandled &&
        attempt.chatId === curChat &&
        modelMatchesAttempt &&
        now - attempt.startedAt < 120_000
    );

    for (const sig of signals) {
      const normalizedSig = normalizeAlertSig(sig.text);
      const prevSig = this.staleLockoutSignatures.get(sig.element);
      if (prevSig === normalizedSig) continue;

      // Record every seen element + normalized text signature so stale banners are never re-attributed.
      this.staleLockoutSignatures.set(sig.element, normalizedSig);

      if (!hasEligibleAttempt || !attempt) continue;

      if (attemptModel === 'unknown' && targetModel !== 'unknown') {
        attempt.model = targetModel;
      }

      const txt = sig.text.slice(0, 180);
      if (!txt) continue;

      if (sig.kind === 'daily') {
        if (attempt.domDailyLockoutHandled) continue;
        attempt.domDailyLockoutHandled = true;
        this.emitQuotaLimitHit({
          modelId: targetModel,
          kind: 'daily',
          message: txt,
          resetText: sig.resetText,
          source: 'dom',
          chatId: curChat,
        });
        if (targetModel !== 'unknown') {
          void this.recordLockoutEvent({
            model: targetModel,
            triggerSource: 'dom_lockout_modal',
            autoConfirm: true,
            reasonText: txt,
            chatId: curChat,
          });
        }
        continue;
      }

      if (sig.kind === 'rate' && !attempt.domDailyLockoutHandled && !attempt.domRateLockoutHandled) {
        attempt.domRateLockoutHandled = true;
        this.emitQuotaLimitHit({
          modelId: targetModel,
          kind: 'rate',
          message: txt,
          resetText: sig.resetText,
          source: 'dom',
          chatId: curChat,
        });
        // Reclassify any immediately preceding 0-out/0-think update_prompt turn so it doesn't count as ok
        const reclaimed = reclassifyRecentEmptyTurnAsRateLimited(
          this.appState,
          curChat,
          targetModel,
          now,
          'limit'
        );
        if (reclaimed > 0) {
          void this.mutateState((st) => {
            reclassifyRecentEmptyTurnAsRateLimited(st, curChat, targetModel, now, 'limit');
          });
        }
      }
    }
  }

  private startDomObservers(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const { selectors } = ctx.adapter;

    ctx.timers.addEventListener(
      document,
      'aispp:submit-attempt',
      (e) => {
        const rawDetail = (e as CustomEvent<string | { modelId?: string }>).detail;
        let modelId: string | undefined;
        if (typeof rawDetail === 'string') {
          try {
            const parsed = JSON.parse(rawDetail) as { modelId?: unknown };
            modelId = typeof parsed?.modelId === 'string' ? parsed.modelId : undefined;
          } catch {
            modelId = undefined;
          }
        } else if (rawDetail && typeof rawDetail === 'object') {
          modelId = typeof rawDetail.modelId === 'string' ? rawDetail.modelId : undefined;
        }
        this.armGenerationAttempt(modelId);
      },
      true
    );

    ctx.timers.addEventListener(
      document,
      'keydown',
      (e) => {
        if (ctx.ui.isOwnNode(e.target)) return;
        if (isEditableEventTarget(e) && !selectors.isPromptTextarea(e.target)) return;
        if (
          e.key === 'Enter' &&
          (e.ctrlKey || e.metaKey || (!e.shiftKey && selectors.isPromptTextarea(e.target)))
        ) {
          this.armGenerationAttempt();
        }
      },
      true
    );

    ctx.timers.addEventListener(
      document,
      'click',
      (e) => {
        if (selectors.isSubmitTriggerClick(e.target)) {
          this.armGenerationAttempt();
        }
      },
      true
    );

    const checkDomTokenFallback = () => {
      const curChat = this.getActiveChatId();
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
          if (!this.ctx || this.getActiveChatId() !== curChat) return;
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

          const curModel = this.resolveModelForChat({ chatId: curChat });
          if (this.doesAttemptMatch(curChat, curModel) && this.activeGenerationAttempt) {
            this.activeGenerationAttempt.succeeded = true;
          }
          this.recordTurn({
            model: curModel,
            chatId: curChat,
            inTok: estIn,
            outTok: estOut,
            thinkTok: 0,
            status: this.consumeUserCancel(curChat) ? 'canceled' : 'ok',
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

    ctx.timers.observeMutations(
      document.documentElement,
      { childList: true, subtree: true, characterData: true },
      (mutations) => {
        let hasNonStreaming = false;
        let hasLockoutSurface = false;

        for (const m of mutations) {
          if (ctx.ui.isOwnNode(m.target)) continue;
          if (selectors.isStreamingContentMutation(m)) continue;
          hasNonStreaming = true;
          if (selectors.isLockoutRelatedMutation(m)) {
            hasLockoutSurface = true;
            break;
          }
        }

        if (!hasNonStreaming) return;

        // Fast debounce for transient snackbar/toast & modal lockout detection
        const attempt = this.activeGenerationAttempt;
        const hasPendingAttempt = Boolean(
          attempt &&
            !attempt.succeeded &&
            !attempt.networkLockoutHandled &&
            Date.now() - attempt.startedAt < 120_000
        );
        if ((hasLockoutSurface || hasPendingAttempt) && this.domLockoutTimerId === -1) {
          this.domLockoutTimerId = ctx.timers.setTimeout(() => {
            this.domLockoutTimerId = -1;
            const curModel = this.readDomModelOnly();
            if (
              curModel !== 'unknown' &&
              (curModel !== this.domFallbackState.lastDomModel || this.tabModel === 'unknown')
            ) {
              this.handleLocalModelChange(curModel);
              this.scheduleUiRefresh();
            }
            this.checkDomLockoutFallback();
          }, 120);
        }

        if (this.domCheckTimerId !== -1) return;
        this.domCheckTimerId = ctx.timers.setTimeout(() => {
          this.domCheckTimerId = -1;
          this.syncPlanFromDom(false);

          const curModel = this.readDomModelOnly();
          if (
            curModel !== 'unknown' &&
            (curModel !== this.domFallbackState.lastDomModel || this.tabModel === 'unknown')
          ) {
            this.handleLocalModelChange(curModel);
            this.scheduleUiRefresh();
          }

          if (hasLockoutSurface || hasPendingAttempt) {
            this.checkDomLockoutFallback();
          }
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
