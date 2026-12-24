import { OVERLAY_LINK_CLASS } from '../../adapters/aistudio/selectors';
import type { PluginContext, PowerpackPlugin } from '../../core/types';
import type { SavedRunConfig } from '../config-save';

export interface RealLinksSettings extends Record<string, unknown> {
  includeSavedModelOnPlayground: boolean;
}

const DEFAULT_ROUTES: Record<string, string> = {
  playground: '/prompts/new_chat',
  images: '/generate-image',
  video: '/generate-video',
  audio: '/generate-speech',
  decisions: '/decisions',
  history: '/library',
  'new app': '/apps',
  'my apps': '/apps',
  gallery: '/apps?source=showcase',
  dashboard: '/usage',
  documentation: '/docs',
  'api keys': '/api-keys',
};

const IGNORED_LABELS = new Set([
  'explore',
  'build',
  'manage',
  'collapse',
  'expand',
  'menu',
  'search',
  'notifications',
]);

const ROUTES_DATA_KEY = 'routes';

class RealLinksController {
  private ctx: PluginContext<RealLinksSettings> | null = null;
  private settings: RealLinksSettings = { includeSavedModelOnPlayground: true };
  private learnedRoutes: Record<string, string> = {};
  private savedModel: string | null = null;
  private lastClickedSidebarItem: { label: string; ts: number } | null = null;
  private scanTimerId = -1;
  private learnAbort: AbortController | null = null;
  private readonly modifiedHosts = new Map<HTMLElement, string>();

  async init(ctx: PluginContext<RealLinksSettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();
    this.learnedRoutes = await ctx.storage.getData<Record<string, string>>(ROUTES_DATA_KEY, {});
    this.learnAbort = ctx.timers.createAbortController();

    const configData = await ctx.storage.readExternalData<SavedRunConfig | null>(
      'config-save',
      'savedConfig',
      null
    );
    this.savedModel = configData?.model ?? null;

    ctx.bus.on('config:model-changed', ({ model }) => {
      this.savedModel = model;
      this.scheduleScan();
    });

    ctx.bus.on('route:change', () => {
      void this.onUrlChanged();
    });

    ctx.storage.onDataChange<Record<string, string>>(ROUTES_DATA_KEY, (next) => {
      this.learnedRoutes = next && typeof next === 'object' ? next : {};
      this.scheduleScan();
    });

    const startObserving = () => {
      if (!this.ctx || !document.body) return;
      this.ctx.timers.observeMutations(
        document.body,
        { childList: true, subtree: true },
        () => this.scheduleScan()
      );
      this.scanSidebar();
      this.ctx.timers.setTimeout(() => this.scanSidebar(), 800);
      this.ctx.timers.setTimeout(() => this.scanSidebar(), 2000);
    };

    if (document.readyState === 'loading') {
      ctx.timers.addEventListener(document, 'DOMContentLoaded', startObserving, { once: true });
    } else {
      startObserving();
    }
  }

  onSettingsChange(next: RealLinksSettings): void {
    this.settings = next;
    this.scheduleScan();
  }

  dispose(): void {
    if (this.ctx && this.scanTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.scanTimerId);
      this.scanTimerId = -1;
    }
    this.learnAbort?.abort();
    this.learnAbort = null;

    // Remove all injected overlay <a> tags and restore host inline positioning
    document.querySelectorAll(`a.${OVERLAY_LINK_CLASS}`).forEach((a) => a.remove());
    document.querySelectorAll<HTMLElement>('[data-ais-learn-bound]').forEach((el) => {
      delete el.dataset.aisLearnBound;
    });
    for (const [host, prevPos] of this.modifiedHosts.entries()) {
      host.style.position = prevPos;
    }
    this.modifiedHosts.clear();
    this.lastClickedSidebarItem = null;
    this.ctx = null;
  }

  async getLearnedCount(ctxOverride?: PluginContext<RealLinksSettings>): Promise<number> {
    const ctx = ctxOverride ?? this.ctx;
    if (!ctx) return Object.keys(this.learnedRoutes).length;
    const routes = await ctx.storage.getData<Record<string, string>>(ROUTES_DATA_KEY, {});
    return Object.keys(routes).length;
  }

  async resetLearnedRoutes(ctxOverride?: PluginContext<RealLinksSettings>): Promise<void> {
    const ctx = ctxOverride ?? this.ctx;
    if (!ctx) return;
    this.learnedRoutes = {};
    await ctx.storage.setData(ROUTES_DATA_KEY, {});
    document.querySelectorAll(`a.${OVERLAY_LINK_CLASS}`).forEach((a) => a.remove());
    this.scanSidebar();
    ctx.ui.toast('Learned sidebar routes reset to defaults', { level: 'info', durationMs: 2400 });
  }

  private resolveHrefForLabel(label: string): string | null {
    if (label === 'playground') {
      const base = this.learnedRoutes[label] || DEFAULT_ROUTES[label] || '/prompts/new_chat';
      if (this.settings.includeSavedModelOnPlayground && this.savedModel) {
        try {
          const url = new URL(base, location.origin);
          url.searchParams.set('model', this.savedModel);
          return url.pathname + url.search;
        } catch {
          return `/prompts/new_chat?model=${encodeURIComponent(this.savedModel)}`;
        }
      }
      return base;
    }
    return this.learnedRoutes[label] || DEFAULT_ROUTES[label] || null;
  }

  private patchNavItem(el: HTMLElement, label: string, href: string): void {
    const ctx = this.ctx;
    if (!ctx || !href || ctx.adapter.selectors.isAlreadyNativeLink(el)) return;

    let overlay = el.querySelector<HTMLAnchorElement>(`:scope > a.${OVERLAY_LINK_CLASS}`);
    if (overlay) {
      if (overlay.getAttribute('href') !== href) {
        overlay.setAttribute('href', href);
      }
      return;
    }

    const computedPos = getComputedStyle(el).position;
    if (computedPos === 'static') {
      if (!this.modifiedHosts.has(el)) {
        this.modifiedHosts.set(el, el.style.position);
      }
      el.style.position = 'relative';
    }

    overlay = document.createElement('a');
    overlay.className = OVERLAY_LINK_CLASS;
    overlay.href = href;
    overlay.dataset.aisLabel = label;
    overlay.setAttribute('aria-label', el.getAttribute('aria-label') || label);
    overlay.tabIndex = -1;

    Object.assign(overlay.style, {
      position: 'absolute',
      inset: '0',
      display: 'block',
      zIndex: '5',
      background: 'transparent',
      textDecoration: 'none',
      cursor: 'pointer',
      pointerEvents: 'auto',
      borderRadius: 'inherit',
    });

    // Middle-click / right-click / modifier-click -> native browser link action
    overlay.addEventListener('mousedown', (e) => {
      if (e.button === 1 || e.button === 2 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
        e.stopPropagation();
      }
    });

    overlay.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.stopPropagation();
      }
    });

    overlay.addEventListener('click', (e) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
        e.stopPropagation();
        return;
      }
      // Normal left-click: prevent hard reload and allow Angular SPA handler to run
      e.preventDefault();
      this.lastClickedSidebarItem = { label, ts: Date.now() };
    });

    el.appendChild(overlay);
  }

  private scanSidebar(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const { selectors } = ctx.adapter;

    const sidebar = selectors.findLeftSidebar();
    if (!sidebar) return;

    const candidates = selectors.getSidebarItemCandidates(sidebar);
    const seen = new Set<HTMLElement>();

    // Batch DOM writes inside requestAnimationFrame
    requestAnimationFrame(() => {
      if (!this.ctx) return;
      for (const el of candidates) {
        if (seen.has(el)) continue;
        if (el.classList.contains(OVERLAY_LINK_CLASS)) continue;
        if (selectors.isAlreadyNativeLink(el)) continue;

        const rect = el.getBoundingClientRect();
        if (rect.height < 24 || rect.height > 64 || rect.width < 32) continue;

        const label = selectors.getCleanSidebarLabel(el);
        if (!label || IGNORED_LABELS.has(label) || label.length > 40) continue;

        const childInteractive = el.querySelector('button, [role="button"], a[href]');
        if (childInteractive && childInteractive !== el) continue;

        seen.add(el);

        const attrRoute = selectors.getAngularRouterLink(el);
        let href = this.resolveHrefForLabel(label);
        if (!href && attrRoute && attrRoute.startsWith('/')) {
          href = attrRoute;
        }

        if (href) {
          this.patchNavItem(el, label, href);
        } else if (!el.dataset.aisLearnBound && this.learnAbort) {
          el.dataset.aisLearnBound = '1';
          el.addEventListener(
            'click',
            () => {
              this.lastClickedSidebarItem = { label, ts: Date.now() };
            },
            { capture: true, signal: this.learnAbort.signal }
          );
        }
      }
    });
  }

  private scheduleScan(): void {
    if (!this.ctx) return;
    if (this.scanTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.scanTimerId);
    }
    this.scanTimerId = this.ctx.timers.setTimeout(() => {
      this.scanTimerId = -1;
      this.scanSidebar();
    }, 250);
  }

  private async onUrlChanged(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    if (this.lastClickedSidebarItem && Date.now() - this.lastClickedSidebarItem.ts < 2500) {
      const { label } = this.lastClickedSidebarItem;
      this.lastClickedSidebarItem = null;

      let learnedPath = location.pathname + location.search;
      if (label === 'playground') {
        learnedPath = '/prompts/new_chat';
      }

      if (this.learnedRoutes[label] !== learnedPath) {
        this.learnedRoutes = { ...this.learnedRoutes, [label]: learnedPath };
        await ctx.storage.setData(ROUTES_DATA_KEY, this.learnedRoutes);
      }
      this.scheduleScan();
    } else {
      this.scheduleScan();
    }
  }
}

const controller = new RealLinksController();

export const plugin: PowerpackPlugin<RealLinksSettings> = {
  id: 'real-links',
  name: 'Real Sidebar Links',
  description: 'Turns sidebar buttons into native <a> overlays for middle-click, Ctrl+click, and right-click.',
  icon: '🔗',
  order: 30,
  dataPortability: 'portable',
  defaultEnabled: true,
  defaultSettings: {
    includeSavedModelOnPlayground: true,
  },
  settingsSchema: [
    {
      type: 'info',
      key: 'learnedRoutesCount',
      label: 'Self-learned routes',
      getValue: async (ctx) => `${await controller.getLearnedCount(ctx)} learned`,
    },
    {
      type: 'boolean',
      key: 'includeSavedModelOnPlayground',
      label: 'Attach saved model to Playground link',
      description: 'Appends ?model=<saved> from Config Save when opening Playground in a new tab.',
    },
    {
      type: 'action',
      key: 'resetRoutes',
      label: 'Reset learned sidebar URL mappings',
      buttonLabel: 'Reset Routes',
      variant: 'danger',
      onClick: async (ctx) => {
        await controller.resetLearnedRoutes(ctx);
      },
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
