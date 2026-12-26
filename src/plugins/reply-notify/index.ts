import type { PluginContext, PowerpackPlugin } from '../../core/types';
import { disposeAudioContext, playNotificationChime } from './audio';
import {
  DEFAULT_REPLY_NOTIFY_SETTINGS,
  ReplyNotifyStateMachine,
  type ReplyAlertKind,
  type ReplyNotifySettings,
} from './logic';

const QUICK_ACTION_TEST_ID = 'test-reply-chime';
const FINISH_SETTLE_MS = 500;
const POLL_INTERVAL_MS = 500;
const MUTATION_THROTTLE_MS = 120;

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

  private settleTimerId = -1;
  private mutationCheckTimerId = -1;
  private stopWatcherDispose: (() => void) | null = null;

  async init(ctx: PluginContext<ReplyNotifySettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();
    this.machine.reset();
    this.wasGenerating = false;
    this.armedBySignal = false;
    this.sawErrorInRun = false;
    this.userCanceledRun = false;
    this.baselineLockoutCount = ctx.adapter.selectors.findLockoutAlertSignals().length;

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
      this.userCanceledRun = true;
      this.clearSettleTimer();
    });

    ctx.bus.on('net:aborted', () => {
      this.userCanceledRun = true;
      this.clearSettleTimer();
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

    // Reset transient run tracking on route changes
    ctx.bus.on('route:change', () => {
      this.clearSettleTimer();
      this.wasGenerating = false;
      this.armedBySignal = false;
      this.sawErrorInRun = false;
      this.userCanceledRun = false;
      this.machine.clearRun();
      this.baselineLockoutCount = ctx.adapter.selectors.findLockoutAlertSignals().length;
      if (!isTabInBackground()) {
        this.restoreTabTitleIfNeeded();
      }
    });

    // Restore tab title the instant the user returns to the tab
    ctx.timers.addEventListener(document, 'visibilitychange', () => {
      if (!document.hidden) {
        this.restoreTabTitleIfNeeded();
      }
    });

    ctx.timers.addEventListener(window, 'focus', () => {
      this.restoreTabTitleIfNeeded();
    });

    const startWatching = () => {
      if (!this.ctx) return;
      this.baselineLockoutCount = this.ctx.adapter.selectors.findLockoutAlertSignals().length;
      this.checkGeneratingState();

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
    this.settings = { ...next };
    if (!next.flashTabTitle) {
      this.restoreTabTitleIfNeeded();
    }
  }

  dispose(): void {
    this.clearSettleTimer();
    if (this.ctx && this.mutationCheckTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.mutationCheckTimerId);
      this.mutationCheckTimerId = -1;
    }
    this.stopWatcherDispose?.();
    this.stopWatcherDispose = null;
    this.restoreTabTitleIfNeeded();
    this.ctx?.ui.unregisterQuickAction(QUICK_ACTION_TEST_ID);
    this.machine.reset();
    this.wasGenerating = false;
    this.armedBySignal = false;
    this.sawErrorInRun = false;
    this.userCanceledRun = false;
    disposeAudioContext();
    this.ctx = null;
  }

  private beginRun(): void {
    if (!this.ctx) return;
    this.clearSettleTimer();
    if (!this.wasGenerating && !this.armedBySignal) {
      this.sawErrorInRun = false;
      this.userCanceledRun = false;
      this.baselineLockoutCount = this.ctx.adapter.selectors.findLockoutAlertSignals().length;
    }
    this.armedBySignal = true;
    this.machine.onGenerationStart(Date.now());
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
        this.machine.onGenerationStart(Date.now());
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

    if (!outcome.shouldAlert) return;

    if (outcome.playSound) {
      playNotificationChime(outcome.kind, this.settings.volume);
    }

    if (outcome.nextTitle !== null) {
      document.title = outcome.nextTitle;
    }
  }

  private restoreTabTitleIfNeeded(): void {
    if (!this.machine.hasActiveTitleAlert()) return;
    const restored = this.machine.restoreTitle(document.title);
    if (restored !== null) {
      document.title = restored;
    }
  }
}

const controller = new ReplyNotifyController();

export const plugin: PowerpackPlugin<ReplyNotifySettings> = {
  id: 'reply-notify',
  name: 'Reply Notify',
  description:
    'Plays a subtle chime and updates the tab title when Gemini finishes a reply while this tab is in the background.',
  icon: '🔔',
  order: 65,
  dataPortability: 'portable',
  defaultEnabled: true,
  defaultSettings: { ...DEFAULT_REPLY_NOTIFY_SETTINGS },
  settingsSchema: [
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
