import type { PluginContext, PowerpackPlugin } from '../../core/types';

export interface NoIdleFxSettings extends Record<string, unknown> {
  spoofReducedMotion: boolean;
  keepAlive: boolean;
  domShield: boolean;
}

const KILL_CLASS = 'ais-kill-idle-fx';
const STYLE_ATTR = 'data-aispp-no-idle-fx';

const KILL_SWITCH_CSS = `
.${KILL_CLASS} {
  display: none !important;
  visibility: hidden !important;
  opacity: 0 !important;
  pointer-events: none !important;
  animation: none !important;
}

[class*="frost" i],
[class*="diorama" i],
[class*="ice-overlay" i],
[class*="ice-rink" i],
[class*="snow-overlay" i],
[class*="winter-egg" i],
[class*="idle-anim" i],
[class*="idle-overlay" i],
[class*="screensaver" i] {
  display: none !important;
  visibility: hidden !important;
  opacity: 0 !important;
  pointer-events: none !important;
}
`;

class NoIdleFxController {
  private ctx: PluginContext<NoIdleFxSettings> | null = null;
  private settings: NoIdleFxSettings = {
    spoofReducedMotion: true,
    keepAlive: true,
    domShield: true,
  };
  private styleEl: HTMLStyleElement | null = null;
  private scrubTimerId = -1;
  private observer: MutationObserver | null = null;

  async init(ctx: PluginContext<NoIdleFxSettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();

    // Layer 1 & Layer 3 in MAIN world (also mirrored to __aispp_main_flags synchronously)
    ctx.bridge.setFlags({
      noIdleMatchMedia: this.settings.spoofReducedMotion,
      noIdleKeepAlive: this.settings.keepAlive,
    });

    // Layer 2: CSS kill-switch
    this.injectKillCss();

    // Layer 4: Prompt Box Overlay Shield
    const startShield = () => {
      if (!this.ctx || !this.settings.domShield) return;
      this.startDomShield();
    };

    if (document.readyState === 'loading') {
      ctx.timers.addEventListener(document, 'DOMContentLoaded', startShield, { once: true });
    } else {
      startShield();
    }
  }

  onSettingsChange(next: NoIdleFxSettings): void {
    this.settings = next;
    if (!this.ctx) return;

    this.ctx.bridge.setFlags({
      noIdleMatchMedia: next.spoofReducedMotion,
      noIdleKeepAlive: next.keepAlive,
    });

    if (next.domShield) {
      this.injectKillCss();
      this.startDomShield();
    } else {
      this.stopDomShield();
      this.restoreScrubbedElements();
    }
  }

  dispose(): void {
    if (this.ctx) {
      this.ctx.bridge.setFlags({
        noIdleMatchMedia: false,
        noIdleKeepAlive: false,
      });
    }
    this.stopDomShield();
    this.removeKillCss();
    this.restoreScrubbedElements();
    this.ctx = null;
  }

  scanNow(ctxOverride?: PluginContext<NoIdleFxSettings>): number {
    const ctx = ctxOverride ?? this.ctx;
    if (!ctx) return 0;
    const count = ctx.adapter.actions.scrubPromptBoxOverlays(KILL_CLASS);
    ctx.ui.toast(
      count > 0 ? `Hid ${count} idle overlay element(s)` : 'No idle frost overlays detected',
      { level: 'info', durationMs: 2200 }
    );
    return count;
  }

  private injectKillCss(): void {
    if (this.styleEl && document.contains(this.styleEl)) return;
    const existing = document.querySelector<HTMLStyleElement>(`style[${STYLE_ATTR}="1"]`);
    if (existing) {
      this.styleEl = existing;
      return;
    }

    const attach = () => {
      if (!this.ctx) return;
      const target = document.head || document.documentElement;
      if (!target) return;
      const style = document.createElement('style');
      style.setAttribute(STYLE_ATTR, '1');
      style.textContent = KILL_SWITCH_CSS;
      target.appendChild(style);
      this.styleEl = style;
    };

    if (document.head || document.documentElement) {
      attach();
    } else {
      this.ctx?.timers.addEventListener(document, 'DOMContentLoaded', attach, { once: true });
    }
  }

  private removeKillCss(): void {
    this.styleEl?.remove();
    this.styleEl = null;
    document.querySelectorAll(`style[${STYLE_ATTR}="1"]`).forEach((el) => el.remove());
  }

  private startDomShield(): void {
    const ctx = this.ctx;
    if (!ctx || !document.body || this.observer) return;

    const scheduleScrub = () => {
      if (!this.ctx || !this.settings.domShield || document.hidden) return;
      if (this.scrubTimerId !== -1) {
        this.ctx.timers.clearTimeout(this.scrubTimerId);
      }
      this.scrubTimerId = this.ctx.timers.setTimeout(() => {
        this.scrubTimerId = -1;
        if (document.hidden) return;
        this.ctx?.adapter.actions.scrubPromptBoxOverlays(KILL_CLASS);
      }, 220);
    };

    this.observer = ctx.timers.observeMutations(
      document.body,
      { childList: true, subtree: true },
      (mutations) => {
        if (!this.ctx || !this.settings.domShield || document.hidden) return;
        for (const m of mutations) {
          if (this.ctx.ui.isOwnNode(m.target)) continue;
          if (this.ctx.adapter.selectors.isPromptBoxRelatedMutation(m)) {
            scheduleScrub();
            return;
          }
        }
      }
    );

    ctx.adapter.actions.scrubPromptBoxOverlays(KILL_CLASS);
    ctx.timers.setTimeout(() => {
      this.ctx?.adapter.actions.scrubPromptBoxOverlays(KILL_CLASS);
    }, 1500);
  }

  private stopDomShield(): void {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.ctx && this.scrubTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.scrubTimerId);
      this.scrubTimerId = -1;
    }
  }

  private restoreScrubbedElements(): void {
    document.querySelectorAll(`.${KILL_CLASS}`).forEach((el) => {
      el.classList.remove(KILL_CLASS);
    });
  }
}

const controller = new NoIdleFxController();

export const plugin: PowerpackPlugin<NoIdleFxSettings> = {
  id: 'no-idle-fx',
  name: 'No Idle FX',
  description: 'Disables Google AI Studio seasonal frost, diorama, and idle prompt-box animations.',
  icon: '❄️',
  order: 40,
  defaultEnabled: true,
  defaultSettings: {
    spoofReducedMotion: true,
    keepAlive: true,
    domShield: true,
  },
  settingsSchema: [
    {
      type: 'boolean',
      key: 'spoofReducedMotion',
      label: 'Spoof prefers-reduced-motion',
      description: 'Prevents decorative idle easter-egg animations from starting.',
    },
    {
      type: 'boolean',
      key: 'keepAlive',
      label: 'Silent inactivity keep-alive',
      description: 'Dispatches non-bubbling pointer events every 20s while tab is visible.',
    },
    {
      type: 'boolean',
      key: 'domShield',
      label: 'Prompt-box overlay shield',
      description: 'Hides full-box frost canvases and non-interactive decorative overlays.',
    },
    {
      type: 'action',
      key: 'scanNow',
      label: 'Scan prompt box right now',
      buttonLabel: 'Scan & Hide Now',
      onClick: (ctx) => {
        controller.scanNow(ctx);
      },
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
