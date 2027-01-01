import {
  WIDE_CHAT_ATTR,
  WIDE_CHAT_CODE_SELECTORS,
  WIDE_CHAT_PROSE_SELECTORS,
  ZEN_HIDE_ATTR,
} from '../../adapters/aistudio/layout';
import type { PluginContext, PowerpackPlugin } from '../../core/types';
import { isEditableEventTarget } from '../../core/ui/dom';

export interface WideChatSettings extends Record<string, unknown> {
  chatWidthPercent: number;
  widenPromptBox: boolean;
  textScalePercent: number;
}

export const WIDE_CHAT_STYLE_ID = 'aispp-wide-chat-style';
const ZEN_QUICK_ACTION_ID = 'toggle-zen-mode';
const ZEN_BADGE_ID = 'zen-mode';
export const MIN_CHAT_WIDTH_PERCENT = 60;
export const MAX_CHAT_WIDTH_PERCENT = 98;
export const MIN_TEXT_SCALE_PERCENT = 90;
export const MAX_TEXT_SCALE_PERCENT = 125;

export const DEFAULT_WIDE_CHAT_SETTINGS: WideChatSettings = {
  chatWidthPercent: 90,
  widenPromptBox: true,
  textScalePercent: 100,
};

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function buildWideChatCss(settings: WideChatSettings, zenMode = false): string {
  const widthPct = clampInt(
    settings.chatWidthPercent,
    MIN_CHAT_WIDTH_PERCENT,
    MAX_CHAT_WIDTH_PERCENT,
    DEFAULT_WIDE_CHAT_SETTINGS.chatWidthPercent
  );
  const textScalePct = clampInt(
    settings.textScalePercent,
    MIN_TEXT_SCALE_PERCENT,
    MAX_TEXT_SCALE_PERCENT,
    DEFAULT_WIDE_CHAT_SETTINGS.textScalePercent
  );
  const textScaleFactor = (textScalePct / 100).toFixed(2).replace(/\.00$/, '');
  const turnSel = `[${WIDE_CHAT_ATTR}="turn"]`;
  const promptSel = `[${WIDE_CHAT_ATTR}="prompt"]`;
  const codeSelectors = WIDE_CHAT_CODE_SELECTORS.map((s) => `${turnSel} ${s}`).join(',\n');

  const blocks: string[] = [
    `:root {
  --aispp-wide-pct: ${widthPct};
  --aispp-wide-text-scale: ${textScaleFactor};
}`,
    `${turnSel} {
  width: min(calc(var(--aispp-wide-pct) * 1%), 100%) !important;
  max-width: min(calc(var(--aispp-wide-pct) * 1%), 1800px) !important;
  box-sizing: border-box !important;
}

${turnSel} ${turnSel} {
  width: 100% !important;
  max-width: 100% !important;
}

${codeSelectors} {
  max-width: 100% !important;
  overflow-x: auto !important;
  box-sizing: border-box !important;
}`,
  ];

  if (settings.widenPromptBox) {
    blocks.push(
      `${promptSel} {
  width: min(calc(var(--aispp-wide-pct) * 1%), 100%) !important;
  max-width: min(calc(var(--aispp-wide-pct) * 1%), 1800px) !important;
  box-sizing: border-box !important;
}

${promptSel} ${promptSel},
${turnSel} ${promptSel} {
  width: 100% !important;
  max-width: 100% !important;
}`
    );
  }

  if (textScalePct !== 100) {
    const proseTargets = WIDE_CHAT_PROSE_SELECTORS.map((s) => `${turnSel} ${s}`).join(',\n');
    const nestedResets: string[] = [];
    for (const outer of WIDE_CHAT_PROSE_SELECTORS) {
      for (const inner of WIDE_CHAT_PROSE_SELECTORS) {
        if (outer !== inner) {
          nestedResets.push(`${turnSel} ${outer} ${inner}`);
        }
      }
    }
    blocks.push(
      `${proseTargets} {
  font-size: calc(1rem * var(--aispp-wide-text-scale)) !important;
}

${nestedResets.join(',\n')} {
  font-size: inherit !important;
}`
    );
  }

  if (zenMode) {
    blocks.push(
      `[${ZEN_HIDE_ATTR}="true"] {
  display: none !important;
}`
    );
  }

  return `${blocks.join('\n\n')}\n`;
}

export function isAltZEvent(e: KeyboardEvent): boolean {
  if (e.repeat) return false;
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  if (typeof e.getModifierState === 'function' && e.getModifierState('AltGraph')) return false;
  return e.key.toLowerCase() === 'z' || e.code === 'KeyZ';
}

class WideChatController {
  private ctx: PluginContext<WideChatSettings> | null = null;
  private settings: WideChatSettings = { ...DEFAULT_WIDE_CHAT_SETTINGS };
  private zenMode = false;
  private styleEl: HTMLStyleElement | null = null;
  private observer: MutationObserver | null = null;
  private scanTimerId = -1;
  private routeTimerId = -1;
  private dirtyWhileHidden = false;
  private cleanupTags: (() => void) | null = null;

  async init(ctx: PluginContext<WideChatSettings>): Promise<void> {
    this.ctx = ctx;
    this.dirtyWhileHidden = false;
    this.zenMode = false;
    this.settings = await ctx.storage.getSettings();

    this.applyStyle();

    ctx.ui.registerQuickAction({
      id: ZEN_QUICK_ACTION_ID,
      label: 'Toggle Zen Mode',
      icon: '🧘',
      shortcut: 'Alt+Z',
      group: 'view',
      onClick: () => {
        this.toggleZenMode();
      },
    });

    ctx.timers.addEventListener(
      window,
      'keydown',
      (e: KeyboardEvent) => {
        if (!isAltZEvent(e)) return;
        if (ctx.ui.isOwnNode(e.target) && isEditableEventTarget(e)) return;
        e.preventDefault();
        e.stopPropagation();
        this.toggleZenMode();
      },
      true
    );

    ctx.bus.on('route:change', () => {
      this.scanNow();
      this.scheduleRouteFollowUp();
    });

    ctx.timers.addEventListener(document, 'visibilitychange', () => {
      if (!document.hidden && this.dirtyWhileHidden) {
        this.dirtyWhileHidden = false;
        this.scheduleScan();
      }
    });

    ctx.health.registerCheck({
      id: 'plugin:wide-chat-targets',
      name: 'Wide Chat Layout Targets',
      category: 'plugin',
      applies: () =>
        Boolean(ctx.adapter.selectors.getPromptIdFromLocation()) &&
        ctx.adapter.selectors.getChatTurnCount(document) > 0,
      run: () => {
        let count = document.querySelectorAll(`[${WIDE_CHAT_ATTR}]`).length;
        if (count === 0) {
          this.scanNow();
          count = document.querySelectorAll(`[${WIDE_CHAT_ATTR}]`).length;
        }
        if (count > 0) {
          return {
            status: 'ok',
            details: `Matched ${count} constrained layout container(s)`,
          };
        }
        return {
          status: 'warn',
          details:
            '0 containers matched data-aispp-wide-chat — AI Studio may have changed its chat wrapper layout',
        };
      },
    });

    const startDiscovery = () => {
      if (!this.ctx) return;
      this.scanNow();
      this.startObserver();
      this.scheduleRouteFollowUp();
    };

    if (document.readyState === 'loading') {
      ctx.timers.addEventListener(document, 'DOMContentLoaded', startDiscovery, { once: true });
    } else {
      startDiscovery();
    }
  }

  onSettingsChange(next: WideChatSettings): void {
    this.settings = { ...next };
    if (!this.ctx) return;
    this.applyStyle();
    this.scanNow();
  }

  dispose(): void {
    if (this.ctx) {
      if (this.scanTimerId !== -1) {
        this.ctx.timers.clearTimeout(this.scanTimerId);
        this.scanTimerId = -1;
      }
      if (this.routeTimerId !== -1) {
        this.ctx.timers.clearTimeout(this.routeTimerId);
        this.routeTimerId = -1;
      }
    }
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    this.dirtyWhileHidden = false;
    this.zenMode = false;
    this.ctx?.ui.setPillBadge(ZEN_BADGE_ID, null);
    this.ctx?.ui.unregisterQuickAction(ZEN_QUICK_ACTION_ID);
    this.ctx?.adapter.actions.clearZenModeTargets(document);
    this.removeStyle();
    if (this.cleanupTags) {
      this.cleanupTags();
      this.cleanupTags = null;
    } else {
      this.ctx?.adapter.actions.clearWideChatContainers();
    }
    this.ctx = null;
  }

  toggleZenMode(): void {
    this.setZenMode(!this.zenMode);
  }

  setZenMode(enabled: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;

    this.zenMode = enabled;
    this.applyStyle();

    if (enabled) {
      ctx.adapter.actions.applyZenModeTargets(document);
      this.scanNow();
      ctx.ui.setPillBadge(ZEN_BADGE_ID, {
        text: 'Zen · Alt+Z',
        title: 'Exit Zen Mode (Alt+Z)',
        tone: 'neutral',
        onClick: () => this.setZenMode(false),
      });
    } else {
      ctx.adapter.actions.clearZenModeTargets(document);
      ctx.ui.setPillBadge(ZEN_BADGE_ID, null);
      this.scanNow();
    }
  }

  private applyStyle(): void {
    const css = buildWideChatCss(this.settings, this.zenMode);
    if (this.styleEl && document.contains(this.styleEl)) {
      this.styleEl.textContent = css;
      return;
    }

    const existing = document.getElementById(WIDE_CHAT_STYLE_ID);
    if (existing instanceof HTMLStyleElement) {
      existing.textContent = css;
      this.styleEl = existing;
      return;
    }

    const attach = () => {
      if (!this.ctx) return;
      const target = document.head || document.documentElement;
      if (!target) return;
      const style = document.createElement('style');
      style.id = WIDE_CHAT_STYLE_ID;
      style.textContent = buildWideChatCss(this.settings, this.zenMode);
      target.appendChild(style);
      this.styleEl = style;
    };

    if (document.head || document.documentElement) {
      attach();
    } else {
      this.ctx?.timers.addEventListener(document, 'DOMContentLoaded', attach, { once: true });
    }
  }

  private removeStyle(): void {
    this.styleEl?.remove();
    this.styleEl = null;
    document.getElementById(WIDE_CHAT_STYLE_ID)?.remove();
  }

  private scanNow(): void {
    if (!this.ctx) return;
    if (this.zenMode) {
      this.ctx.adapter.actions.applyZenModeTargets(document);
    }
    this.cleanupTags = this.ctx.adapter.actions.tagWideChatContainers(document);
  }

  private scheduleScan(): void {
    if (!this.ctx) return;
    if (document.hidden) {
      this.dirtyWhileHidden = true;
      return;
    }
    if (this.scanTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.scanTimerId);
    }
    this.scanTimerId = this.ctx.timers.setTimeout(() => {
      this.scanTimerId = -1;
      if (document.hidden) {
        this.dirtyWhileHidden = true;
        return;
      }
      this.scanNow();
    }, 180);
  }

  private scheduleRouteFollowUp(): void {
    if (!this.ctx) return;
    if (this.routeTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.routeTimerId);
    }
    this.routeTimerId = this.ctx.timers.setTimeout(() => {
      this.routeTimerId = -1;
      this.scanNow();
    }, 450);
  }

  private startObserver(): void {
    const ctx = this.ctx;
    if (!ctx || !document.body || this.observer) return;

    this.observer = ctx.timers.observeMutations(
      document.body,
      { childList: true, subtree: true },
      (mutations) => {
        for (const m of mutations) {
          if (m.type !== 'childList' || m.addedNodes.length === 0) continue;
          if (ctx.ui.isOwnNode(m.target)) continue;
          // Ignore pure text/comment additions and streamed markdown tokens inside existing turns
          let hasAddedEl = false;
          for (const n of Array.from(m.addedNodes)) {
            if (n.nodeType === Node.ELEMENT_NODE && !ctx.ui.isOwnNode(n)) {
              hasAddedEl = true;
              break;
            }
          }
          if (!hasAddedEl) continue;
          if (ctx.adapter.selectors.isStreamingContentMutation(m)) continue;
          this.scheduleScan();
          return;
        }
      }
    );
  }
}

const controller = new WideChatController();

export const plugin: PowerpackPlugin<WideChatSettings> = {
  id: 'wide-chat',
  name: 'Wide Chat',
  description:
    "Expands AI Studio's chat column and prompt box width so long outputs and code use your screen without zooming.",
  icon: '↔️',
  order: 45,
  dataPortability: 'portable',
  defaultEnabled: true,
  defaultSettings: { ...DEFAULT_WIDE_CHAT_SETTINGS },
  settingsSchema: [
    {
      type: 'number',
      key: 'chatWidthPercent',
      label: 'Chat Column Width (%)',
      description: 'Percentage of the center chat pane to fill without touching sidebars.',
      min: MIN_CHAT_WIDTH_PERCENT,
      max: MAX_CHAT_WIDTH_PERCENT,
      step: 2,
      unit: '%',
      control: 'range',
    },
    {
      type: 'boolean',
      key: 'widenPromptBox',
      label: 'Match Prompt Box Width',
      description: 'Also expand the bottom prompt composer to match the chat column.',
    },
    {
      type: 'number',
      key: 'textScalePercent',
      label: 'Chat Text Scale (%)',
      description: 'Optional font-size scaling for chat replies only (100% keeps default size).',
      min: MIN_TEXT_SCALE_PERCENT,
      max: MAX_TEXT_SCALE_PERCENT,
      step: 5,
      unit: '%',
      control: 'range',
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
