import type { PluginContext, PowerpackPlugin } from '../../core/types';
import { disposeAudioContext, playNotificationChime } from './audio';
import {
  DEFAULT_REPLY_NOTIFY_SETTINGS,
  ReplyNotifyStateMachine,
  formatTabTitle,
  stripAlertPrefix,
  type ReplyAlertKind,
  type ReplyNotifySettings,
} from './logic';

const QUICK_ACTION_TEST_ID = 'test-reply-chime';
const FINISH_SETTLE_MS = 500;
const POLL_INTERVAL_MS = 500;
const MUTATION_THROTTLE_MS = 120;
const POST_FINISH_TITLE_RECHECK_DELAYS_MS = [800, 2500] as const;
const ROUTE_TITLE_SETTLE_DELAYS_MS = [400, 1500] as const;

function isTabInBackground(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.hidden) return true;
  if (typeof document.hasFocus === 'function' && !document.hasFocus()) {
    return true;
  }
  return false;
}

class ReplyNotifyController {
  private ctx: PluginContext<ReplyNotifySettings> | null = null;
  private settings: ReplyNotifySettings = { ...DEFAULT_REPLY_NOTIFY_SETTINGS };
  private readonly machine = new ReplyNotifyStateMachine();

  private wasGenerating = false;
  private armedBySignal = false;
  private sawErrorInRun = false;
  private userCanceledRun = false;
  private baselineLockoutCount = 0;

  private lastRawTitle = '';
  private lastAppliedTitle: string | null = null;
  private titleObserver: MutationObserver | null = null;
  private headTitleWaitObserver: MutationObserver | null = null;

  private settleTimerId = -1;
  private mutationCheckTimerId = -1;
  private titleRecheckTimerIds: number[] = [];
  private stopWatcherDispose: (() => void) | null = null;

  async init(ctx: PluginContext<ReplyNotifySettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = { ...DEFAULT_REPLY_NOTIFY_SETTINGS, ...(await ctx.storage.getSettings()) };
    this.machine.reset();
    this.wasGenerating = false;
    this.armedBySignal = false;
    this.sawErrorInRun = false;
    this.userCanceledRun = false;
    this.baselineLockoutCount = ctx.adapter.selectors.findLockoutAlertSignals().length;
    this.lastRawTitle = typeof document !== 'undefined' ? stripAlertPrefix(document.title || '') : '';
    this.lastAppliedTitle = null;

    ctx.ui.registerQuickAction({
      id: QUICK_ACTION_TEST_ID,
      label: 'Test Reply Chime',
      icon: '🔔',
      group: 'view',
      onClick: () => {
        const played = playNotificationChime('done', this.settings.volume);
        if (played) {
          ctx.ui.toast(`Reply chime played (${this.settings.volume}% volume)`, {
            level: 'info',
            durationMs: 2200,
          });
        } else {
          ctx.ui.toast('Could not play chime — browser audio context is unavailable or muted.', {
            level: 'warn',
            durationMs: 2800,
          });
        }
      },
    });

    // Attach lightweight <title> observer (never observes document.body for title syncing)
    this.attachTitleObserver();
    if (document.readyState !== 'loading' || document.querySelector('title')) {
      this.syncTabTitle();
    }

    // Generation start signals (programmatic submit, rerun, or user Run click)
    ctx.bus.on('aistudio:generation-attempt', () => {
      this.beginRun();
    });

    ctx.timers.addEventListener(
      document,
      'click',
      (e: MouseEvent) => {
        if (ctx.adapter.selectors.isSubmitTriggerClick(e.target)) {
          this.beginRun();
        }
      },
      true
    );

    // User cancellation signals (Stop button or network AbortError)
    this.stopWatcherDispose = ctx.adapter.selectors.watchStopGeneration(() => {
      this.handleUserCancel();
    });

    ctx.bus.on('net:aborted', () => {
      this.handleUserCancel();
    });

    // Quota / rate-limit error signal
    ctx.bus.on('quota:limit-hit', () => {
      this.sawErrorInRun = true;
      if (this.wasGenerating || this.armedBySignal) {
        this.clearSettleTimer();
        this.finalizeRun('error');
      }
    });

    // Network GenerateContent completion signal
    ctx.bus.on('net:rpc-complete', (ev) => {
      if (ev.kind !== 'generate') return;
      if (ev.status >= 400 || ev.status === 0) {
        this.sawErrorInRun = true;
      }
      if (!this.wasGenerating && !this.armedBySignal) {
        // Caught a generate completion that started before DOM polling saw it
        this.beginRun();
      }
      if (!ctx.adapter.selectors.isGenerating()) {
        this.scheduleFinishSettle();
      }
    });

    // Refresh title immediately when active model changes in 'title-model' mode
    ctx.bus.on('config:model-changed', () => {
      if (this.settings.cleanTabTitles && this.settings.tabTitleFormat === 'title-model') {
        this.syncTabTitle();
      }
    });

    // Reset transient run tracking and re-sync tab title on route changes
    ctx.bus.on('route:change', () => {
      this.clearSettleTimer();
      this.clearTitleRecheckTimers();
      this.wasGenerating = false;
      this.armedBySignal = false;
      this.sawErrorInRun = false;
      this.userCanceledRun = false;
      this.machine.clearRun();
      this.baselineLockoutCount = ctx.adapter.selectors.findLockoutAlertSignals().length;
      if (!isTabInBackground()) {
        this.machine.clearTitleAlert();
      }
      this.syncTabTitle();
      this.scheduleTitleRechecks(ROUTE_TITLE_SETTLE_DELAYS_MS);
    });

    // Clear ready alert and restore clean title the instant the user returns to the tab
    ctx.timers.addEventListener(document, 'visibilitychange', () => {
      if (!document.hidden) {
        this.clearReadyAlertAndSync();
      }
    });

    ctx.timers.addEventListener(window, 'focus', () => {
      this.clearReadyAlertAndSync();
    });

    const startWatching = () => {
      if (!this.ctx) return;
      this.attachTitleObserver();
      this.baselineLockoutCount = this.ctx.adapter.selectors.findLockoutAlertSignals().length;
      this.checkGeneratingState();
      this.syncTabTitle();

      if (document.body) {
        this.ctx.timers.observeMutations(
          document.body,
          { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-label', 'disabled'] },
          (mutations) => {
            if (!this.ctx) return;
            for (const m of mutations) {
              if (this.ctx.ui.isOwnNode(m.target)) continue;
              // Fast-path ignore streamed markdown/prose/thought/code mutations
              if (this.ctx.adapter.selectors.isStreamingContentMutation(m)) continue;
              this.scheduleMutationCheck();
              return;
            }
          }
        );
      }

      this.ctx.timers.setInterval(() => {
        this.checkGeneratingState();
      }, POLL_INTERVAL_MS);
    };

    if (document.readyState === 'loading') {
      ctx.timers.addEventListener(document, 'DOMContentLoaded', startWatching, { once: true });
    } else {
      startWatching();
    }
  }

  onSettingsChange(next: ReplyNotifySettings): void {
    this.settings = { ...DEFAULT_REPLY_NOTIFY_SETTINGS, ...next };
    if (!this.settings.flashTabTitle) {
      this.machine.clearTitleAlert();
    }
    this.syncTabTitle();
  }

  dispose(): void {
    this.clearSettleTimer();
    this.clearTitleRecheckTimers();
    if (this.ctx && this.mutationCheckTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.mutationCheckTimerId);
      this.mutationCheckTimerId = -1;
    }
    this.disconnectTitleObservers();
    this.stopWatcherDispose?.();
    this.stopWatcherDispose = null;
    this.restoreRawTitleOnDispose();
    this.ctx?.ui.unregisterQuickAction(QUICK_ACTION_TEST_ID);
    this.machine.reset();
    this.wasGenerating = false;
    this.armedBySignal = false;
    this.sawErrorInRun = false;
    this.userCanceledRun = false;
    this.lastRawTitle = '';
    this.lastAppliedTitle = null;
    disposeAudioContext();
    this.ctx = null;
  }

  private attachTitleObserver(): void {
    if (!this.ctx || typeof document === 'undefined' || this.titleObserver) return;

    const titleEl = document.querySelector('title');
    if (titleEl) {
      this.headTitleWaitObserver?.disconnect();
      this.headTitleWaitObserver = null;

      this.titleObserver = this.ctx.timers.observeMutations(
        titleEl,
        { childList: true, characterData: true, subtree: true },
        () => {
          this.handleTitleMutation();
        }
      );
      return;
    }

    // <title> has not mounted yet (early document_start): watch <head> shallowly until it appears
    if (!this.headTitleWaitObserver) {
      const waitTarget = document.head ?? document.documentElement;
      if (!waitTarget) return;
      this.headTitleWaitObserver = this.ctx.timers.observeMutations(
        waitTarget,
        { childList: true },
        () => {
          const found = document.querySelector('title');
          if (!found) return;
          this.headTitleWaitObserver?.disconnect();
          this.headTitleWaitObserver = null;
          this.attachTitleObserver();
          this.handleTitleMutation();
        }
      );
    }
  }

  private disconnectTitleObservers(): void {
    this.titleObserver?.disconnect();
    this.titleObserver = null;
    this.headTitleWaitObserver?.disconnect();
    this.headTitleWaitObserver = null;
  }

  private handleTitleMutation(): void {
    if (!this.ctx || typeof document === 'undefined') return;
    const current = document.title;
    // Re-entrancy guard: ignore mutations triggered by our own document.title writes
    if (this.lastAppliedTitle !== null && current === this.lastAppliedTitle) {
      return;
    }
    this.lastRawTitle = stripAlertPrefix(current);
    this.syncTabTitle();
  }

  private readActiveModelId(): string | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    const domModel = ctx.adapter.selectors.readModelForMeter('unknown');
    if (domModel && domModel !== 'unknown') {
      return domModel;
    }
    return ctx.adapter.selectors.getUrlModel();
  }

  private isGeneratingForTitle(): boolean {
    return this.wasGenerating || this.armedBySignal;
  }

  private syncTabTitle(): void {
    const ctx = this.ctx;
    if (!ctx || typeof document === 'undefined') return;

    const domChatTitle = this.settings.cleanTabTitles
      ? ctx.adapter.selectors.readChatTitleFromDom()
      : null;
    const modelId =
      this.settings.cleanTabTitles && this.settings.tabTitleFormat === 'title-model'
        ? this.readActiveModelId()
        : null;

    const nextTitle = formatTabTitle({
      cleanTabTitles: this.settings.cleanTabTitles,
      format: this.settings.tabTitleFormat,
      rawTitle: this.lastRawTitle,
      domChatTitle,
      pathname: typeof location !== 'undefined' ? location.pathname : '/',
      modelId,
      isGenerating: this.isGeneratingForTitle(),
      showGeneratingIcon: this.settings.showGeneratingTitleIcon,
      hasReadyAlert: this.machine.hasActiveTitleAlert(),
      alertKind: this.machine.getActiveAlertKind() ?? 'done',
    });

    this.applyDocumentTitle(nextTitle);
  }

  private applyDocumentTitle(nextTitle: string): void {
    if (typeof document === 'undefined') return;
    if (document.title === nextTitle) {
      this.lastAppliedTitle = nextTitle;
      return;
    }
    this.lastAppliedTitle = nextTitle;
    document.title = nextTitle;
  }

  private restoreRawTitleOnDispose(): void {
    if (typeof document === 'undefined') return;
    if (
      this.lastAppliedTitle !== null &&
      document.title === this.lastAppliedTitle &&
      this.lastRawTitle
    ) {
      document.title = this.lastRawTitle;
      return;
    }
    const stripped = stripAlertPrefix(document.title);
    if (stripped !== document.title) {
      document.title = stripped || this.lastRawTitle;
    }
  }

  private scheduleTitleRechecks(delaysMs: readonly number[]): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.clearTitleRecheckTimers();
    for (const delay of delaysMs) {
      const id = ctx.timers.setTimeout(() => {
        this.titleRecheckTimerIds = this.titleRecheckTimerIds.filter((t) => t !== id);
        this.syncTabTitle();
      }, delay);
      this.titleRecheckTimerIds.push(id);
    }
  }

  private clearTitleRecheckTimers(): void {
    if (this.ctx) {
      for (const id of this.titleRecheckTimerIds) {
        this.ctx.timers.clearTimeout(id);
      }
    }
    this.titleRecheckTimerIds = [];
  }

  private handleUserCancel(): void {
    this.userCanceledRun = true;
    this.wasGenerating = false;
    this.armedBySignal = false;
    this.clearSettleTimer();
    this.machine.clearRun();
    this.syncTabTitle();
  }

  private beginRun(): void {
    if (!this.ctx) return;
    this.clearSettleTimer();
    this.clearTitleRecheckTimers();
    if (!this.wasGenerating && !this.armedBySignal) {
      this.sawErrorInRun = false;
      this.userCanceledRun = false;
      this.baselineLockoutCount = this.ctx.adapter.selectors.findLockoutAlertSignals().length;
    }
    this.armedBySignal = true;
    this.machine.clearTitleAlert();
    this.machine.onGenerationStart(Date.now());
    this.syncTabTitle();
  }

  private scheduleMutationCheck(): void {
    if (!this.ctx || this.mutationCheckTimerId !== -1) return;
    this.mutationCheckTimerId = this.ctx.timers.setTimeout(() => {
      this.mutationCheckTimerId = -1;
      this.checkGeneratingState();
    }, MUTATION_THROTTLE_MS);
  }

  private checkGeneratingState(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const generating = ctx.adapter.selectors.isGenerating();

    if (generating) {
      this.clearSettleTimer();
      if (!this.wasGenerating) {
        this.wasGenerating = true;
        if (!this.armedBySignal) {
          this.sawErrorInRun = false;
          this.userCanceledRun = false;
          this.baselineLockoutCount = ctx.adapter.selectors.findLockoutAlertSignals().length;
        }
        this.machine.clearTitleAlert();
        this.machine.onGenerationStart(Date.now());
        this.syncTabTitle();
      }
      return;
    }

    // Transition true -> false: wait FINISH_SETTLE_MS to confirm generation really ended
    if (this.wasGenerating) {
      this.wasGenerating = false;
      this.scheduleFinishSettle();
    }
  }

  private scheduleFinishSettle(): void {
    if (!this.ctx) return;
    this.clearSettleTimer();
    this.settleTimerId = this.ctx.timers.setTimeout(() => {
      this.settleTimerId = -1;
      if (!this.ctx) return;
      if (this.ctx.adapter.selectors.isGenerating()) {
        this.wasGenerating = true;
        this.syncTabTitle();
        return;
      }
      this.finalizeRun(this.detectCompletionKind());
    }, FINISH_SETTLE_MS);
  }

  private clearSettleTimer(): void {
    if (this.ctx && this.settleTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.settleTimerId);
      this.settleTimerId = -1;
    }
  }

  private detectCompletionKind(): ReplyAlertKind {
    if (this.sawErrorInRun) return 'error';
    const ctx = this.ctx;
    if (!ctx) return 'done';

    const lockouts = ctx.adapter.selectors.findLockoutAlertSignals();
    if (lockouts.length > this.baselineLockoutCount) {
      return 'error';
    }

    const turns = ctx.adapter.selectors.findModelTurns();
    if (turns.length > 0) {
      const latestTurn = turns[turns.length - 1];
      if (ctx.adapter.selectors.inspectTurnError(latestTurn)?.isError) {
        return 'error';
      }
    }

    return 'done';
  }

  private finalizeRun(kind: ReplyAlertKind): void {
    this.wasGenerating = false;
    this.armedBySignal = false;

    if (this.userCanceledRun) {
      this.userCanceledRun = false;
      this.sawErrorInRun = false;
      this.machine.clearRun();
      this.syncTabTitle();
      return;
    }

    const outcome = this.machine.onGenerationComplete({
      now: Date.now(),
      kind,
      isBackground: isTabInBackground(),
      currentTitle: document.title,
      settings: this.settings,
    });

    this.sawErrorInRun = false;

    if (outcome.shouldAlert && outcome.playSound) {
      playNotificationChime(outcome.kind, this.settings.volume);
    }

    // Always re-sync title so ⏳ clears immediately and ✅ / ⚠️ applies if alerted
    this.syncTabTitle();
    // Re-check shortly after finish in case AI Studio auto-titles a new chat right after reply 1
    this.scheduleTitleRechecks(POST_FINISH_TITLE_RECHECK_DELAYS_MS);
  }

  private clearReadyAlertAndSync(): void {
    if (!this.machine.hasActiveTitleAlert()) return;
    this.machine.clearTitleAlert();
    this.syncTabTitle();
  }
}

const controller = new ReplyNotifyController();

export const plugin: PowerpackPlugin<ReplyNotifySettings> = {
  id: 'reply-notify',
  name: 'Reply Notify',
  description:
    'Smart clean tab titles (chat name first with live ⏳/✅ status) and a subtle chime when Gemini finishes a reply.',
  icon: '🔔',
  order: 65,
  dataPortability: 'portable',
  defaultEnabled: true,
  defaultSettings: { ...DEFAULT_REPLY_NOTIFY_SETTINGS },
  settingsSchema: [
    {
      type: 'boolean',
      key: 'cleanTabTitles',
      label: 'Smart tab titles (hide "Google AI Studio")',
      description:
        'Show the actual chat or page title first so browser tabs and taskbar previews stay readable.',
    },
    {
      type: 'select',
      key: 'tabTitleFormat',
      label: 'Tab title format',
      options: [
        { value: 'title-only', label: 'Title only (Project Alpha)' },
        { value: 'title-suffix', label: 'Title + suffix (Project Alpha · AI Studio)' },
        { value: 'title-model', label: 'Title + model (Project Alpha (helium))' },
      ],
    },
    {
      type: 'boolean',
      key: 'showGeneratingTitleIcon',
      label: 'Show ⏳ icon while generating',
    },
    {
      type: 'boolean',
      key: 'onlyWhenBackground',
      label: 'Only alert when tab is in background',
    },
    {
      type: 'boolean',
      key: 'playSound',
      label: 'Play Web Audio chime',
    },
    {
      type: 'number',
      key: 'volume',
      label: 'Chime Volume (%)',
      min: 5,
      max: 100,
      step: 5,
      unit: '%',
      control: 'range',
    },
    {
      type: 'boolean',
      key: 'flashTabTitle',
      label: 'Show ✅ Ready prefix in tab title',
    },
    {
      type: 'number',
      key: 'minGenerationSeconds',
      label: 'Ignore quick replies under (sec)',
      min: 0,
      max: 30,
      step: 1,
      unit: 's',
      control: 'range',
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
