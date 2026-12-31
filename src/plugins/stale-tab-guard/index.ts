import type { PluginContext, PowerpackPlugin } from '../../core/types';
import {
  DEFAULT_MAX_REVISION_ENTRIES,
  consumeReloadBypass,
  createTabId,
  evaluateStaleStatus,
  getOrCreateSessionTabId,
  rebaselineRevision,
  recordMutation,
  regenerateSessionTabId,
  writeReloadBypass,
  type LocalBaseline,
  type RevisionMap,
  type StaleEvaluation,
} from './state';
import { StaleTabGuardUi } from './ui';

export interface StaleTabGuardSettings extends Record<string, unknown> {
  blockBackgroundWrites: boolean;
  warnDuplicateTabs: boolean;
}

interface PresenceMessage {
  type: 'hello' | 'here' | 'bye';
  tabId: string;
  instanceId?: string;
  chatId: string | null;
}

const REVISIONS_KEY = 'revisions';
const PRESENCE_CHANNEL = 'aispp-stale-tab-guard';
const SETTLE_GRACE_MS = 2500;
const DOM_OBSERVE_DEBOUNCE_MS = 300;

function normalizeRevisionMap(raw: unknown): RevisionMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw as RevisionMap;
}

export interface StaleTabGuardControllerOptions {
  reloadPage?: () => void;
}

export class StaleTabGuardController {
  private ctx: PluginContext<StaleTabGuardSettings> | null = null;
  private settings: StaleTabGuardSettings = {
    blockBackgroundWrites: true,
    warnDuplicateTabs: true,
  };
  private guardUi: StaleTabGuardUi | null = null;
  private presenceChannel: BroadcastChannel | null = null;
  private readonly reloadPage: () => void;

  private myTabId = '';
  private instanceId = '';
  private currentChatId: string | null = null;
  private routeEnteredAt = 0;
  private routeGeneration = 0;
  private localBaseline: LocalBaseline | null = null;
  private lastObservedTurnCount = 0;
  private revisionsCache: RevisionMap = {};

  private isFreshRouteLoad = false;
  private reloadBypassForChatId: string | null = null;
  private reloadBypassBaselineRevision = -1;
  private freshLoadSettleTimerId = -1;
  private rebaselineInFlight = false;

  private isLocked = false;
  private blockedNetCount = 0;
  private lastEvaluation: StaleEvaluation | null = null;
  private unlockedByUserForChatId: string | null = null;
  private unlockedAtRevision = -1;
  private lastSentFirewallKey = '';

  private readonly peerTabsByChat = new Map<string, Set<string>>();
  private duplicateDismissedForChatId: string | null = null;
  private domCheckTimerId = -1;

  constructor(opts: StaleTabGuardControllerOptions = {}) {
    this.reloadPage = opts.reloadPage ?? (() => window.location.reload());
  }

  async init(ctx: PluginContext<StaleTabGuardSettings>): Promise<void> {
    this.ctx = ctx;
    this.myTabId = getOrCreateSessionTabId();
    this.instanceId = createTabId();
    this.settings = await ctx.storage.getSettings();
    this.revisionsCache = normalizeRevisionMap(
      await ctx.storage.getData<RevisionMap>(REVISIONS_KEY, {})
    );

    this.guardUi = new StaleTabGuardUi({
      ui: ctx.ui,
      timers: ctx.timers,
      handlers: {
        onReload: () => {
          this.handleReloadLatest();
        },
        onConfirmUnlock: () => {
          this.handleUserConfirmedUnlock();
        },
        onDismissDuplicate: () => {
          this.duplicateDismissedForChatId = this.currentChatId;
        },
      },
    });

    this.initPresenceChannel();
    this.bindLifecycleListeners(ctx);
    this.bindInputBlockers(ctx);
    this.bindMutationObservers(ctx);

    const initialChatId = ctx.adapter.selectors.getPromptIdFromLocation();
    await this.enterRoute(initialChatId);
  }

  onSettingsChange(next: StaleTabGuardSettings): void {
    this.settings = next;
    this.syncFirewallLock();
    this.syncDuplicateStrip();
  }

  dispose(): void {
    if (this.currentChatId) {
      this.postPresence({
        type: 'bye',
        tabId: this.myTabId,
        instanceId: this.instanceId,
        chatId: this.currentChatId,
      });
    }
    if (this.presenceChannel) {
      try {
        this.presenceChannel.close();
      } catch {
        // ignore close errors
      }
      this.presenceChannel = null;
    }

    if (this.ctx && this.domCheckTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.domCheckTimerId);
      this.domCheckTimerId = -1;
    }
    if (this.ctx && this.freshLoadSettleTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.freshLoadSettleTimerId);
      this.freshLoadSettleTimerId = -1;
    }

    this.setFirewallLockRaw(null, false);
    this.guardUi?.dispose();
    this.guardUi = null;

    this.peerTabsByChat.clear();
    this.currentChatId = null;
    this.localBaseline = null;
    this.lastObservedTurnCount = 0;
    this.revisionsCache = {};
    this.isFreshRouteLoad = false;
    this.reloadBypassForChatId = null;
    this.reloadBypassBaselineRevision = -1;
    this.rebaselineInFlight = false;
    this.instanceId = '';
    this.isLocked = false;
    this.blockedNetCount = 0;
    this.lastEvaluation = null;
    this.unlockedByUserForChatId = null;
    this.unlockedAtRevision = -1;
    this.duplicateDismissedForChatId = null;
    this.lastSentFirewallKey = '';
    this.ctx = null;
  }

  private bindLifecycleListeners(ctx: PluginContext<StaleTabGuardSettings>): void {
    // SPA route navigation resets lock & establishes a clean baseline for the new chat
    ctx.bus.on('route:change', (ev) => {
      const nextChatId = ctx.adapter.selectors.getPromptIdFromLocation(ev.url);
      if (nextChatId !== this.currentChatId) {
        void this.enterRoute(nextChatId);
      }
    });

    // Cross-tab revision updates trigger immediate stale evaluation
    ctx.storage.onDataChange<RevisionMap>(REVISIONS_KEY, (next) => {
      this.revisionsCache = normalizeRevisionMap(next);
      void this.evaluateWithRevisions(this.revisionsCache);
    });

    // Outbound write blocked by MAIN-world firewall
    ctx.bus.on('aispp:stale-net-blocked', (ev) => {
      if (!this.isLocked) return;
      if (this.currentChatId && ev.chatId !== this.currentChatId) return;
      this.blockedNetCount++;
      this.guardUi?.updateBlockedCount(
        this.blockedNetCount,
        ctx.adapter.selectors.getUnsentPromptText()
      );
    });

    // Network mutations in THIS tab
    ctx.bus.on('net:rpc-complete', (ev) => {
      if (!this.currentChatId || this.isLocked) return;
      if (ev.status >= 400) return;

      const evChatId = ev.chatId || ctx.adapter.selectors.getPromptIdFromLocation() || '';
      if (evChatId !== this.currentChatId) return;

      if (ev.kind === 'generate') {
        void this.commitLocalMutation();
      } else if (
        ev.kind === 'update_prompt' &&
        Date.now() - this.routeEnteredAt >= SETTLE_GRACE_MS
      ) {
        void this.commitLocalMutation();
      }
    });

    // bfcache restore: NEVER reset localBaseline; re-evaluate immediately against storage
    ctx.timers.addEventListener(window, 'pageshow', (e) => {
      if (e.persisted) {
        this.isFreshRouteLoad = false;
        void this.reevaluateFromStorage();
        if (this.currentChatId) {
          this.postPresence({
            type: 'hello',
            tabId: this.myTabId,
            instanceId: this.instanceId,
            chatId: this.currentChatId,
          });
        }
      }
    });

    ctx.timers.addEventListener(document, 'visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void this.reevaluateFromStorage();
        if (this.currentChatId) {
          this.postPresence({
            type: 'hello',
            tabId: this.myTabId,
            instanceId: this.instanceId,
            chatId: this.currentChatId,
          });
        }
      }
    });

    ctx.timers.addEventListener(window, 'focus', () => {
      void this.reevaluateFromStorage();
      if (this.currentChatId) {
        this.postPresence({
          type: 'hello',
          tabId: this.myTabId,
          instanceId: this.instanceId,
          chatId: this.currentChatId,
        });
      }
    });

    const sendBye = () => {
      if (this.currentChatId) {
        this.postPresence({
          type: 'bye',
          tabId: this.myTabId,
          instanceId: this.instanceId,
          chatId: this.currentChatId,
        });
      }
    };
    ctx.timers.addEventListener(window, 'beforeunload', sendBye);
    ctx.timers.addEventListener(window, 'pagehide', sendBye);
  }

  private bindInputBlockers(ctx: PluginContext<StaleTabGuardSettings>): void {
    // Capture-phase Ctrl/Cmd+Enter submit blocker
    ctx.timers.addEventListener(
      window,
      'keydown',
      (e) => {
        if (!this.isLocked) return;
        if (ctx.ui.isOwnNode(e.target)) return;
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.guardUi?.flashBlocked();
        }
      },
      true
    );

    // Capture-phase click & pointerdown blockers for mutating AI Studio controls
    const blockMutatingEvent = (e: Event) => {
      if (!this.isLocked) return;
      if (ctx.ui.isOwnNode(e.target)) return;
      if (ctx.adapter.selectors.isMutatingChatControl(e.target)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.guardUi?.flashBlocked();
      }
    };

    ctx.timers.addEventListener(document, 'pointerdown', blockMutatingEvent, true);
    ctx.timers.addEventListener(document, 'click', blockMutatingEvent, true);
  }

  private bindMutationObservers(ctx: PluginContext<StaleTabGuardSettings>): void {
    const target = document.documentElement;
    if (!target) return;

    ctx.timers.observeMutations(
      target,
      { childList: true, subtree: true },
      (mutations) => {
        if (!this.currentChatId) return;
        let hasRelevant = false;
        for (const m of mutations) {
          if (ctx.ui.isOwnNode(m.target)) continue;
          if (ctx.adapter.selectors.isStreamingContentMutation(m)) continue;
          let hasElChange = false;
          for (const n of Array.from(m.addedNodes)) {
            if (n.nodeType === Node.ELEMENT_NODE && !ctx.ui.isOwnNode(n)) {
              hasElChange = true;
              break;
            }
          }
          if (!hasElChange) {
            for (const n of Array.from(m.removedNodes)) {
              if (n.nodeType === Node.ELEMENT_NODE && !ctx.ui.isOwnNode(n)) {
                hasElChange = true;
                break;
              }
            }
          }
          if (hasElChange) {
            hasRelevant = true;
            break;
          }
        }
        if (!hasRelevant) return;
        if (this.domCheckTimerId !== -1) return;
        this.domCheckTimerId = ctx.timers.setTimeout(() => {
          this.domCheckTimerId = -1;
          this.inspectDomTurnCount();
        }, DOM_OBSERVE_DEBOUNCE_MS);
      }
    );
  }

  private inspectDomTurnCount(): void {
    const ctx = this.ctx;
    if (!ctx || !this.currentChatId) return;

    const domTurns = ctx.adapter.selectors.getChatTurnCount();
    const withinGrace = Date.now() - this.routeEnteredAt < SETTLE_GRACE_MS;

    if (withinGrace) {
      if (domTurns > this.lastObservedTurnCount) {
        this.lastObservedTurnCount = domTurns;
      }
      if (this.localBaseline && domTurns > this.localBaseline.turnCount) {
        this.localBaseline.turnCount = domTurns;
      }
      // Once turns finish hydrating, re-evaluate (or re-baseline if reload bypass / old watermark)
      if (domTurns > 0) {
        void this.evaluateWithRevisions(this.revisionsCache);
      }
      return;
    }

    if (!this.isLocked && domTurns > 0 && domTurns !== this.lastObservedTurnCount) {
      this.lastObservedTurnCount = domTurns;
      void this.commitLocalMutation();
    }
  }

  private async enterRoute(nextChatId: string | null): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    const prevChatId = this.currentChatId;
    if (prevChatId && prevChatId !== nextChatId) {
      this.postPresence({
        type: 'bye',
        tabId: this.myTabId,
        instanceId: this.instanceId,
        chatId: prevChatId,
      });
    }

    if (this.freshLoadSettleTimerId !== -1) {
      ctx.timers.clearTimeout(this.freshLoadSettleTimerId);
      this.freshLoadSettleTimerId = -1;
    }

    const gen = ++this.routeGeneration;
    this.currentChatId = nextChatId;
    this.routeEnteredAt = Date.now();
    this.isFreshRouteLoad = Boolean(nextChatId);
    this.reloadBypassForChatId = null;
    this.reloadBypassBaselineRevision = -1;
    this.rebaselineInFlight = false;
    this.isLocked = false;
    this.blockedNetCount = 0;
    this.lastEvaluation = null;
    this.unlockedByUserForChatId = null;
    this.unlockedAtRevision = -1;
    this.duplicateDismissedForChatId = null;
    this.localBaseline = null;
    this.lastObservedTurnCount = 0;

    this.guardUi?.hideLock();
    this.guardUi?.hideDuplicateStrip();
    this.setFirewallLockRaw(null, false);

    if (!nextChatId) return;

    this.postPresence({
      type: 'hello',
      tabId: this.myTabId,
      instanceId: this.instanceId,
      chatId: nextChatId,
    });

    const freshMap = normalizeRevisionMap(
      await ctx.storage.getData<RevisionMap>(REVISIONS_KEY, {})
    );
    if (!this.ctx || gen !== this.routeGeneration || this.currentChatId !== nextChatId) {
      return;
    }

    this.revisionsCache = freshMap;
    const stored = freshMap[nextChatId];
    const domTurns = ctx.adapter.selectors.getChatTurnCount();
    this.localBaseline = {
      revision: stored?.revision ?? 0,
      turnCount: domTurns,
    };
    this.lastObservedTurnCount = domTurns;

    const hasReloadBypass = consumeReloadBypass(nextChatId);
    if (hasReloadBypass) {
      this.reloadBypassForChatId = nextChatId;
      this.reloadBypassBaselineRevision = stored?.revision ?? 0;
      this.setFirewallLockRaw(null, false);

      if (domTurns > 0) {
        await this.rebaselineCurrentChat(domTurns);
        if (!this.ctx || gen !== this.routeGeneration || this.currentChatId !== nextChatId) {
          return;
        }
        this.reloadBypassForChatId = null;
        this.reloadBypassBaselineRevision = -1;
        this.isFreshRouteLoad = false;
      } else {
        this.scheduleFreshLoadSettle(nextChatId, gen);
      }
    } else if (domTurns > 0) {
      await this.evaluateWithRevisions(this.revisionsCache);
      if (!this.ctx || gen !== this.routeGeneration || this.currentChatId !== nextChatId) {
        return;
      }
      this.isFreshRouteLoad = false;
    } else {
      this.scheduleFreshLoadSettle(nextChatId, gen);
    }

    this.syncDuplicateStrip();
  }

  private scheduleFreshLoadSettle(chatId: string, gen: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.freshLoadSettleTimerId !== -1) {
      ctx.timers.clearTimeout(this.freshLoadSettleTimerId);
    }
    this.freshLoadSettleTimerId = ctx.timers.setTimeout(() => {
      this.freshLoadSettleTimerId = -1;
      if (!this.ctx || gen !== this.routeGeneration || this.currentChatId !== chatId) return;
      const domTurns = this.ctx.adapter.selectors.getChatTurnCount();
      if (this.reloadBypassForChatId === chatId) {
        const currentStored = this.revisionsCache[chatId];
        if (
          !this.isLocked &&
          (!currentStored ||
            currentStored.lastWriterTabId === this.myTabId ||
            currentStored.revision <= this.reloadBypassBaselineRevision)
        ) {
          void this.rebaselineCurrentChat(domTurns).finally(() => {
            if (gen === this.routeGeneration && this.currentChatId === chatId) {
              this.reloadBypassForChatId = null;
              this.reloadBypassBaselineRevision = -1;
              this.isFreshRouteLoad = false;
            }
          });
          return;
        }
        this.reloadBypassForChatId = null;
        this.reloadBypassBaselineRevision = -1;
        this.isFreshRouteLoad = false;
        return;
      }
      void this.evaluateWithRevisions(this.revisionsCache).finally(() => {
        if (gen === this.routeGeneration && this.currentChatId === chatId) {
          this.isFreshRouteLoad = false;
        }
      });
    }, SETTLE_GRACE_MS);
  }

  private async reevaluateFromStorage(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !this.currentChatId) return;
    const chatId = this.currentChatId;
    const gen = this.routeGeneration;

    const freshMap = normalizeRevisionMap(
      await ctx.storage.getData<RevisionMap>(REVISIONS_KEY, {})
    );
    if (!this.ctx || gen !== this.routeGeneration || this.currentChatId !== chatId) return;

    this.revisionsCache = freshMap;
    await this.evaluateWithRevisions(freshMap);
  }

  private async evaluateWithRevisions(map: RevisionMap): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !this.currentChatId) return;

    const chatId = this.currentChatId;
    const stored = map[chatId];
    const domTurns = ctx.adapter.selectors.getChatTurnCount();

    if (
      this.reloadBypassForChatId === chatId &&
      (!stored || stored.revision <= this.reloadBypassBaselineRevision)
    ) {
      if (domTurns > 0) {
        await this.rebaselineCurrentChat(domTurns);
      }
      return;
    }

    const hasActivePeerTab = (this.peerTabsByChat.get(chatId)?.size ?? 0) > 0;
    const evalResult = evaluateStaleStatus({
      stored,
      localBaseline: this.localBaseline,
      currentDomTurnCount: domTurns,
      myTabId: this.myTabId,
      isFreshLoad: this.isFreshRouteLoad,
      hasActivePeerTab,
    });

    if (!evalResult.isStale) {
      if (
        this.isLocked &&
        this.isFreshRouteLoad &&
        this.lastEvaluation?.reason === 'more-turns-remotely'
      ) {
        this.isLocked = false;
        this.lastEvaluation = null;
        this.guardUi?.hideLock();
        this.syncFirewallLock();
        this.syncDuplicateStrip();
      }
      if (evalResult.shouldRebaseline && domTurns > 0) {
        await this.rebaselineCurrentChat(domTurns);
      }
      return;
    }

    // Respect explicit 2-step user unlock for this specific revision,
    // but re-lock if another tab writes an even newer revision later.
    if (
      this.unlockedByUserForChatId === chatId &&
      stored &&
      stored.revision <= this.unlockedAtRevision
    ) {
      return;
    }

    const wasAlreadyLocked = this.isLocked;
    this.isLocked = true;
    this.lastEvaluation = evalResult;
    this.syncFirewallLock();

    this.guardUi?.showLock(
      {
        evaluation: evalResult,
        currentDomTurnCount: domTurns,
        blockedNetCount: this.blockedNetCount,
        unsentPromptText: ctx.adapter.selectors.getUnsentPromptText(),
        myTabId: this.myTabId,
      },
      { preservePeek: wasAlreadyLocked }
    );
  }

  private async commitLocalMutation(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !this.currentChatId || this.isLocked) return;

    const chatId = this.currentChatId;
    const gen = this.routeGeneration;
    const domTurns = ctx.adapter.selectors.getChatTurnCount();
    const tokenCount = ctx.adapter.selectors.getHeaderTokenCount();
    const title = ctx.adapter.selectors.getCurrentChatTitle();

    try {
      let writtenRecordRevision = 0;
      let writtenTurnCount = domTurns;

      const updatedMap = await ctx.storage.mutateData<RevisionMap>(
        REVISIONS_KEY,
        {},
        (currentRaw) => {
          const current = normalizeRevisionMap(currentRaw);
          const { map, record } = recordMutation(
            current,
            {
              chatId,
              tabId: this.myTabId,
              turnCount: domTurns,
              tokenCount,
              title,
            },
            DEFAULT_MAX_REVISION_ENTRIES
          );
          writtenRecordRevision = record.revision;
          writtenTurnCount = record.turnCount;
          return map;
        }
      );

      if (!this.ctx || gen !== this.routeGeneration || this.currentChatId !== chatId) {
        return;
      }

      this.revisionsCache = normalizeRevisionMap(updatedMap);
      this.localBaseline = {
        revision: writtenRecordRevision,
        turnCount: writtenTurnCount,
      };
      this.lastObservedTurnCount = writtenTurnCount;
    } catch (err) {
      ctx.logger.warn('Failed to record chat revision:', err);
    }
  }

  private async rebaselineCurrentChat(turnCount: number): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !this.currentChatId || this.rebaselineInFlight) return;

    const chatId = this.currentChatId;
    const gen = this.routeGeneration;
    const normalizedTurns = Math.max(0, Math.floor(Number(turnCount) || 0));
    const tokenCount = ctx.adapter.selectors.getHeaderTokenCount();
    const title = ctx.adapter.selectors.getCurrentChatTitle();

    this.rebaselineInFlight = true;
    try {
      let writtenRecordRevision = 0;
      let writtenTurnCount = normalizedTurns;

      const updatedMap = await ctx.storage.mutateData<RevisionMap>(
        REVISIONS_KEY,
        {},
        (currentRaw) => {
          const current = normalizeRevisionMap(currentRaw);
          const { map, record } = rebaselineRevision(
            current,
            {
              chatId,
              tabId: this.myTabId,
              turnCount: normalizedTurns,
              tokenCount,
              title,
            },
            DEFAULT_MAX_REVISION_ENTRIES
          );
          writtenRecordRevision = record.revision;
          writtenTurnCount = record.turnCount;
          return map;
        }
      );

      if (!this.ctx || gen !== this.routeGeneration || this.currentChatId !== chatId) {
        return;
      }

      this.revisionsCache = normalizeRevisionMap(updatedMap);
      this.localBaseline = {
        revision: writtenRecordRevision,
        turnCount: writtenTurnCount,
      };
      this.lastObservedTurnCount = writtenTurnCount;
      if (this.unlockedByUserForChatId === chatId) {
        this.unlockedAtRevision = Math.max(this.unlockedAtRevision, writtenRecordRevision);
      }
    } catch (err) {
      ctx.logger.warn('Failed to re-baseline chat revision:', err);
    } finally {
      this.rebaselineInFlight = false;
    }
  }

  private handleReloadLatest(): void {
    if (this.currentChatId) {
      writeReloadBypass(this.currentChatId);
    }
    this.setFirewallLockRaw(null, false);
    this.reloadPage();
  }

  private handleUserConfirmedUnlock(): void {
    const chatId = this.currentChatId;
    const storedRev = this.lastEvaluation?.stored?.revision ?? 0;
    const domTurns = this.ctx?.adapter.selectors.getChatTurnCount() ?? 0;

    this.isLocked = false;
    this.isFreshRouteLoad = false;
    this.unlockedByUserForChatId = chatId;
    this.unlockedAtRevision = storedRev;
    this.blockedNetCount = 0;

    this.guardUi?.hideLock();
    this.syncFirewallLock();
    this.syncDuplicateStrip();

    this.ctx?.ui.toast(
      'Stale Tab Guard unlocked for this tab. Be careful not to overwrite newer chat history.',
      { level: 'warn', durationMs: 5000 }
    );

    if (chatId) {
      void this.rebaselineCurrentChat(domTurns);
    }
  }

  private syncFirewallLock(): void {
    const shouldBlock = Boolean(
      this.isLocked && this.currentChatId && this.settings.blockBackgroundWrites
    );
    this.setFirewallLockRaw(shouldBlock ? this.currentChatId : null, shouldBlock);
  }

  private setFirewallLockRaw(chatId: string | null, locked: boolean): void {
    const key = `${locked ? '1' : '0'}:${chatId ?? ''}`;
    if (key === this.lastSentFirewallKey) return;
    this.lastSentFirewallKey = key;

    if (this.ctx?.bridge.setStaleLock) {
      this.ctx.bridge.setStaleLock(chatId, locked);
      return;
    }
    try {
      window.postMessage(
        {
          source: 'aispp-content',
          type: 'aispp:stale-lock',
          chatId,
          locked,
        },
        window.location.origin
      );
    } catch {
      // ignore postMessage errors in restricted test contexts
    }
  }

  private initPresenceChannel(): void {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      const ch = new BroadcastChannel(PRESENCE_CHANNEL);
      ch.addEventListener('message', (event: MessageEvent) => {
        const msg = event.data as Partial<PresenceMessage> | null;
        if (!msg || typeof msg !== 'object' || typeof msg.tabId !== 'string') return;
        if (msg.tabId === this.myTabId) {
          // Detect cloned sessionStorage tabId (e.g. browser Duplicate Tab)
          if (
            typeof msg.instanceId === 'string' &&
            msg.instanceId.length > 0 &&
            msg.instanceId !== this.instanceId &&
            (msg.type === 'hello' || msg.type === 'here')
          ) {
            this.myTabId = regenerateSessionTabId();
            if (this.currentChatId) {
              this.postPresence({
                type: 'hello',
                tabId: this.myTabId,
                instanceId: this.instanceId,
                chatId: this.currentChatId,
              });
            }
          } else {
            return;
          }
        }

        if (msg.type === 'bye') {
          this.removePeerTab(msg.tabId);
          this.syncDuplicateStrip();
          return;
        }

        if (msg.type === 'hello' || msg.type === 'here') {
          this.removePeerTab(msg.tabId);
          if (typeof msg.chatId === 'string' && msg.chatId) {
            let set = this.peerTabsByChat.get(msg.chatId);
            if (!set) {
              set = new Set();
              this.peerTabsByChat.set(msg.chatId, set);
            }
            set.add(msg.tabId);

            if (msg.type === 'hello' && msg.chatId === this.currentChatId) {
              this.postPresence({
                type: 'here',
                tabId: this.myTabId,
                instanceId: this.instanceId,
                chatId: this.currentChatId,
              });
            }
          }
          this.syncDuplicateStrip();
        }
      });
      this.presenceChannel = ch;
    } catch {
      this.presenceChannel = null;
    }
  }

  private removePeerTab(tabId: string): void {
    for (const [chatId, set] of this.peerTabsByChat.entries()) {
      set.delete(tabId);
      if (set.size === 0) {
        this.peerTabsByChat.delete(chatId);
      }
    }
  }

  private postPresence(msg: PresenceMessage): void {
    if (!this.presenceChannel) return;
    try {
      this.presenceChannel.postMessage(msg);
    } catch {
      // ignore closed channel errors
    }
  }

  private syncDuplicateStrip(): void {
    if (!this.guardUi) return;
    if (
      this.isLocked ||
      !this.settings.warnDuplicateTabs ||
      !this.currentChatId ||
      this.duplicateDismissedForChatId === this.currentChatId
    ) {
      this.guardUi.hideDuplicateStrip();
      return;
    }

    const peers = this.peerTabsByChat.get(this.currentChatId);
    if (peers && peers.size > 0) {
      this.guardUi.showDuplicateStrip();
    } else {
      this.guardUi.hideDuplicateStrip();
    }
  }
}

const controller = new StaleTabGuardController();

export const plugin: PowerpackPlugin<StaleTabGuardSettings> = {
  id: 'stale-tab-guard',
  name: 'Stale Tab Guard',
  description:
    'Locks stale AI Studio tabs if the same chat was updated in another tab, preventing accidental Drive history overwrites.',
  icon: '🛡️',
  order: 15,
  dataPortability: 'account',
  defaultEnabled: true,
  defaultSettings: {
    blockBackgroundWrites: true,
    warnDuplicateTabs: true,
  },
  settingsSchema: [
    {
      type: 'boolean',
      key: 'blockBackgroundWrites',
      label: 'Block background autosave/network writes when locked',
      description:
        'Intercepts outbound GenerateContent and UpdatePrompt requests in this tab while stale-locked.',
    },
    {
      type: 'boolean',
      key: 'warnDuplicateTabs',
      label: 'Warn when the same chat is open in two tabs',
      description:
        'Displays a non-blocking caution strip whenever another live tab has the same chat open.',
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
