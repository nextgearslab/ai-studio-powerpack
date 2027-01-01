import type { StorageManager } from '../storage';
import {
  STORAGE_KEYS,
  type CommandPaletteSearchProvider,
  type PillBadgeOptions,
  type QuickActionDef,
  type QuickMenuPrefs,
  type ShadowUiHost,
  type ToastOptions,
  type ToolbarButtonDef,
} from '../types';
import { attachShadowKeyboardIsolation, h } from './dom';
import {
  DEFAULT_VIEWPORT_MARGIN,
  DRAG_THRESHOLD_PX,
  applyClampedEdgePosition,
  applyDefaultEdgePosition,
  getViewportSize,
  hasMeasuredLayout,
  listenViewportResize,
  measureBoxSize,
  observeElementResize,
  parseStoredPosition,
  registerFloatingWidget,
  resolveFloatingWidgetDragEnd,
  resolveFloatingWidgets,
  type EdgePosition,
} from './position';
import { renderQuickMenuPopover } from './quick-menu';
import { normalizeQuickMenuPrefs, resetQuickMenuPrefs } from './quick-menu-logic';
import { CORE_SHADOW_CSS } from './styles';

const HOST_ID = 'aispp-shadow-host';
const LAUNCHER_WIDGET_ID = 'powerpack-launcher';
const LAUNCHER_WIDGET_PRIORITY = 20;
const LAUNCHER_FALLBACK_SIZE = { width: 130, height: 38 } as const;
const DEFAULT_LAUNCHER_POS: EdgePosition = {
  anchorX: 'right',
  offsetX: 16,
  anchorY: 'bottom',
  offsetY: 16,
};

export class ShadowHostManager implements ShadowUiHost {
  private readonly storage: StorageManager;
  private hostEl: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private toastWrap: HTMLDivElement | null = null;
  private toolbarEl: HTMLDivElement | null = null;
  private pillBadgesSlot: HTMLDivElement | null = null;
  private toolbarSlot: HTMLDivElement | null = null;
  private quickActionsBtn: HTMLButtonElement | null = null;
  private quickMenuEl: HTMLDivElement | null = null;
  private quickMenuOpen = false;
  private quickMenuCustomizeMode = false;
  private quickMenuPrefs: QuickMenuPrefs = resetQuickMenuPrefs();
  private quickMenuDismissBound = false;
  private floatingLayer: HTMLDivElement | null = null;
  private dialogLayer: HTMLDivElement | null = null;

  private readonly coreSheet: CSSStyleSheet | null = null;
  private readonly extraSheets = new Map<string, CSSStyleSheet>();
  private readonly floatingPanels = new Map<string, HTMLElement>();
  private readonly toolbarButtons = new Map<string, { def: ToolbarButtonDef; el: HTMLButtonElement }>();
  private readonly pillBadges = new Map<string, { opts: PillBadgeOptions; el: HTMLButtonElement }>();
  private readonly quickActions = new Map<string, QuickActionDef>();
  private readonly searchProviders = new Map<string, CommandPaletteSearchProvider>();
  private readonly dialogs = new Map<string, HTMLDialogElement>();
  private onOpenSettingsCb: ((pluginId?: string) => void) | null = null;
  private onCloseSettingsCb: (() => void) | null = null;
  private onOpenCommandPaletteCb: (() => void) | null = null;
  private launcherPos: EdgePosition | null = null;
  private unbindResize: (() => void) | null = null;
  private unbindToolbarResize: (() => void) | null = null;
  private unregisterCollisionWidget: (() => void) | null = null;
  private pendingPosRafId: number | null = null;
  private isDraggingLauncher = false;

  constructor(storage: StorageManager) {
    this.storage = storage;
    if (typeof CSSStyleSheet !== 'undefined' && 'replaceSync' in CSSStyleSheet.prototype) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CORE_SHADOW_CSS);
      this.coreSheet = sheet;
    }
  }

  setSettingsDrawerHandlers(handlers: {
    open: (pluginId?: string) => void;
    close: () => void;
  }): void {
    this.onOpenSettingsCb = handlers.open;
    this.onCloseSettingsCb = handlers.close;
  }

  setCommandPaletteHandler(handler: (() => void) | null): void {
    this.onOpenCommandPaletteCb = handler;
    this.syncQuickActionsUi();
  }

  getQuickActions(): QuickActionDef[] {
    return Array.from(this.quickActions.values());
  }

  registerSearchProvider(provider: CommandPaletteSearchProvider): void {
    this.searchProviders.set(provider.id, provider);
  }

  unregisterSearchProvider(id: string): void {
    this.searchProviders.delete(id);
  }

  getSearchProviders(): CommandPaletteSearchProvider[] {
    return Array.from(this.searchProviders.values());
  }

  async mount(): Promise<void> {
    const [rawPos, rawMenuPrefs] = await Promise.all([
      this.storage.get<unknown>(STORAGE_KEYS.LAUNCHER_POS, null),
      this.storage.get<unknown>(STORAGE_KEYS.QUICK_MENU_PREFS, null),
    ]);
    this.launcherPos = parseStoredPosition(rawPos, LAUNCHER_FALLBACK_SIZE, getViewportSize());
    this.quickMenuPrefs = normalizeQuickMenuPrefs(rawMenuPrefs);
    this.ensureMounted();

    // Sync launcher position across tabs
    this.storage.onKeyChange<unknown>(STORAGE_KEYS.LAUNCHER_POS, (next) => {
      const boxSize = this.toolbarEl
        ? measureBoxSize(this.toolbarEl, LAUNCHER_FALLBACK_SIZE)
        : LAUNCHER_FALLBACK_SIZE;
      this.launcherPos = parseStoredPosition(next, boxSize, getViewportSize());
      this.applyLauncherPosition();
      if (this.quickMenuOpen) this.positionQuickMenu();
    });

    // Sync quick-menu customization prefs across tabs
    this.storage.onKeyChange<unknown>(STORAGE_KEYS.QUICK_MENU_PREFS, (next) => {
      this.quickMenuPrefs = normalizeQuickMenuPrefs(next);
      this.renderQuickMenu();
      if (this.quickMenuOpen) this.positionQuickMenu();
    });

    if (!this.unbindResize) {
      this.unbindResize = listenViewportResize(() => {
        // Render-time clamping only: NEVER mutate or persist launcherPos on resize/zoom.
        this.applyLauncherPosition();
        if (this.quickMenuOpen) this.positionQuickMenu();
      });
    }
  }

  ensureMounted(): void {
    const parent = document.body || document.documentElement;
    if (!parent) return;

    if (this.hostEl && document.contains(this.hostEl)) return;

    const existing = document.getElementById(HOST_ID);
    if (existing && existing !== this.hostEl) {
      existing.remove();
    }

    if (!this.hostEl) {
      this.hostEl = document.createElement('div');
      this.hostEl.id = HOST_ID;
      this.hostEl.dataset.aisppRoot = '1';
      this.shadow = this.hostEl.attachShadow({ mode: 'open' });
      attachShadowKeyboardIsolation(this.shadow);
      this.syncStyleSheets();

      this.toastWrap = h('div', { className: 'aispp-toast-wrap', 'aria-live': 'polite' });
      this.floatingLayer = h('div', { className: 'aispp-floating-layer' });
      this.dialogLayer = h('div', { className: 'aispp-dialog-layer' });
      this.pillBadgesSlot = h('div', { className: 'aispp-pill-badges' });
      this.toolbarSlot = h('div', { className: 'aispp-toolbar-slot' });

      const dragHandle = h('span', {
        className: 'aispp-toolbar-drag',
        title: 'Drag to reposition toolbar',
        'aria-hidden': 'true',
      }, '⋮⋮');

      const launcherBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-launcher-btn',
          title: 'Open AI Studio Powerpack Settings',
          'aria-label': 'Open AI Studio Powerpack Settings',
          onClick: () => this.openSettingsDrawer(),
        },
        h('span', { 'aria-hidden': 'true' }, '⚡'),
        h('span', {}, 'Powerpack')
      );

      this.quickActionsBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-quick-btn',
          title: 'Quick actions',
          'aria-label': 'Powerpack quick actions',
          'aria-haspopup': 'menu',
          'aria-expanded': 'false',
          hidden: !this.hasQuickMenuItems(),
          onClick: (e: Event) => {
            e.stopPropagation();
            this.toggleQuickMenu();
          },
          onKeydown: (e: KeyboardEvent) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              this.openQuickMenu(e.key === 'ArrowUp' ? 'last' : 'first');
            }
          },
        },
        '⋮'
      );

      this.quickMenuEl = h('div', {
        className: 'aispp-quick-menu',
        role: 'menu',
        'aria-label': 'Powerpack quick actions',
        hidden: true,
        onKeydown: (e: KeyboardEvent) => this.handleQuickMenuKeydown(e),
      });

      this.toolbarEl = h(
        'div',
        { className: 'aispp-toolbar', role: 'toolbar', 'aria-label': 'AI Studio Powerpack' },
        dragHandle,
        launcherBtn,
        this.pillBadgesSlot,
        this.quickActionsBtn,
        this.toolbarSlot
      );

      this.attachLauncherDrag(this.toolbarEl, dragHandle);
      this.bindQuickMenuDismiss();
      this.renderQuickMenu();

      this.shadow.append(
        this.toastWrap,
        this.toolbarEl,
        this.quickMenuEl,
        this.floatingLayer,
        this.dialogLayer
      );

      // Re-attach any already-registered items
      for (const panel of this.floatingPanels.values()) {
        this.floatingLayer.appendChild(panel);
      }
      for (const { el } of this.pillBadges.values()) {
        this.pillBadgesSlot.appendChild(el);
      }
      for (const { el } of this.toolbarButtons.values()) {
        this.toolbarSlot.appendChild(el);
      }
      for (const dlg of this.dialogs.values()) {
        this.dialogLayer.appendChild(dlg);
      }

      this.unbindToolbarResize?.();
      this.unbindToolbarResize = observeElementResize(this.toolbarEl, () => {
        if (!this.isDraggingLauncher) {
          this.applyLauncherPosition();
          if (this.quickMenuOpen) this.positionQuickMenu();
        }
      });
    }

    parent.appendChild(this.hostEl);
    if (this.toolbarEl && !this.unregisterCollisionWidget) {
      this.unregisterCollisionWidget = registerFloatingWidget({
        id: LAUNCHER_WIDGET_ID,
        element: this.toolbarEl,
        priority: LAUNCHER_WIDGET_PRIORITY,
        fallbackSize: LAUNCHER_FALLBACK_SIZE,
        getDesiredPosition: () => this.launcherPos ?? DEFAULT_LAUNCHER_POS,
        isActive: () => !this.isDraggingLauncher,
        applyDesired: () => this.applyLauncherOwnPosition(),
        onReposition: () => {
          if (this.quickMenuOpen) this.positionQuickMenu();
        },
      });
    }
    this.applyLauncherPosition();
  }

  toast(message: string, opts: ToastOptions = {}): void {
    this.ensureMounted();
    if (!this.toastWrap) return;

    const level = opts.level ?? 'info';
    const durationMs = opts.durationMs ?? 3200;
    const actions = opts.actions ?? [];

    const cls =
      level === 'error'
        ? 'aispp-toast aispp-toast-error'
        : level === 'warn'
          ? 'aispp-toast aispp-toast-warn'
          : 'aispp-toast';

    const toastEl = h('div', { className: cls, role: 'status' }, h('div', {}, message));

    if (actions.length > 0) {
      const row = h(
        'div',
        { className: 'aispp-toast-actions' },
        actions.map((act) =>
          h(
            'button',
            {
              type: 'button',
              className: 'aispp-btn aispp-btn-sm',
              onClick: () => {
                Promise.resolve(act.onClick()).catch((err) => {
                  console.error('[AI Studio Powerpack] Toast action failed:', err);
                });
                toastEl.remove();
              },
            },
            act.label
          )
        )
      );
      toastEl.appendChild(row);
    }

    this.toastWrap.appendChild(toastEl);

    if (durationMs > 0) {
      window.setTimeout(() => {
        toastEl.style.opacity = '0';
        window.setTimeout(() => toastEl.remove(), 220);
      }, durationMs);
    }
  }

  mountFloatingPanel(id: string, element: HTMLElement): void {
    this.ensureMounted();
    this.unmountFloatingPanel(id);
    this.floatingPanels.set(id, element);
    this.floatingLayer?.appendChild(element);
    resolveFloatingWidgets();
  }

  unmountFloatingPanel(id: string): void {
    const existing = this.floatingPanels.get(id);
    if (existing) {
      existing.remove();
      this.floatingPanels.delete(id);
      resolveFloatingWidgets();
    }
  }

  registerToolbarButton(def: ToolbarButtonDef): void {
    this.ensureMounted();
    this.unregisterToolbarButton(def.id);
    const btn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        title: def.title ?? def.label,
        onClick: () => {
          Promise.resolve(def.onClick()).catch((err) => {
            console.error(`[AI Studio Powerpack] Toolbar button "${def.id}" failed:`, err);
          });
        },
      },
      def.icon ? h('span', { 'aria-hidden': 'true' }, def.icon) : null,
      h('span', {}, def.label)
    );
    this.toolbarButtons.set(def.id, { def, el: btn });
    this.toolbarSlot?.appendChild(btn);
  }

  unregisterToolbarButton(id: string): void {
    const existing = this.toolbarButtons.get(id);
    if (existing) {
      existing.el.remove();
      this.toolbarButtons.delete(id);
    }
  }

  registerQuickAction(def: QuickActionDef): void {
    this.ensureMounted();
    this.quickActions.set(def.id, def);
    this.syncQuickActionsUi();
  }

  unregisterQuickAction(id: string): void {
    if (!this.quickActions.delete(id)) return;
    if (!this.hasQuickMenuItems() && this.quickMenuOpen) {
      this.closeQuickMenu(false);
    }
    this.syncQuickActionsUi();
  }

  setPillBadge(id: string, badge: PillBadgeOptions | null): void {
    if (!badge || !badge.text.trim()) {
      const existing = this.pillBadges.get(id);
      if (existing) {
        existing.el.remove();
        this.pillBadges.delete(id);
        this.applyLauncherPosition();
      }
      return;
    }

    this.ensureMounted();
    const toneClass =
      badge.tone === 'error'
        ? 'aispp-pill-badge--error'
        : badge.tone === 'warn'
          ? 'aispp-pill-badge--warn'
          : badge.tone === 'accent'
            ? 'aispp-pill-badge--accent'
            : 'aispp-pill-badge--neutral';
    const existing = this.pillBadges.get(id);

    if (existing) {
      existing.opts = badge;
      existing.el.textContent = badge.text;
      existing.el.title = badge.title ?? badge.text;
      existing.el.setAttribute('aria-label', badge.title ?? badge.text);
      existing.el.className = `aispp-pill-badge ${toneClass}`;
      this.applyLauncherPosition();
      return;
    }

    const el = h(
      'button',
      {
        type: 'button',
        className: `aispp-pill-badge ${toneClass}`,
        title: badge.title ?? badge.text,
        'aria-label': badge.title ?? badge.text,
        onClick: (e: Event) => {
          e.stopPropagation();
          if (this.quickMenuOpen) {
            this.closeQuickMenu(false);
          }
          const current = this.pillBadges.get(id);
          if (!current) return;
          Promise.resolve(current.opts.onClick(el)).catch((err) => {
            console.error(`[AI Studio Powerpack] Pill badge "${id}" failed:`, err);
          });
        },
      },
      badge.text
    );

    this.pillBadges.set(id, { opts: badge, el });
    this.pillBadgesSlot?.appendChild(el);
    this.applyLauncherPosition();
  }

  mountDialog(id: string, dialogEl: HTMLDialogElement): void {
    this.ensureMounted();
    this.unmountDialog(id);
    this.dialogs.set(id, dialogEl);
    this.dialogLayer?.appendChild(dialogEl);
  }

  unmountDialog(id: string): void {
    const existing = this.dialogs.get(id);
    if (existing) {
      if (existing.open) {
        try {
          existing.close();
        } catch {}
      }
      existing.remove();
      this.dialogs.delete(id);
    }
  }

  addStyleSheet(id: string, css: string): void {
    if (typeof CSSStyleSheet !== 'undefined' && 'replaceSync' in CSSStyleSheet.prototype) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      this.extraSheets.set(id, sheet);
      this.syncStyleSheets();
    } else if (this.shadow) {
      const escapedId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(id)
          : id.replace(/["\\]/g, '\\$&');
      const existing = this.shadow.querySelector(`style[data-aispp-sheet="${escapedId}"]`);
      if (existing) existing.remove();
      const style = document.createElement('style');
      style.dataset.aisppSheet = id;
      style.textContent = css;
      this.shadow.prepend(style);
    }
  }

  removeStyleSheet(id: string): void {
    if (this.extraSheets.delete(id)) {
      this.syncStyleSheets();
    } else if (this.shadow) {
      const escapedId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(id)
          : id.replace(/["\\]/g, '\\$&');
      const existing = this.shadow.querySelector(`style[data-aispp-sheet="${escapedId}"]`);
      existing?.remove();
    }
  }

  openSettingsDrawer(pluginId?: string): void {
    this.ensureMounted();
    this.onOpenSettingsCb?.(pluginId);
  }

  closeSettingsDrawer(): void {
    this.onCloseSettingsCb?.();
  }

  async resetLauncherPosition(): Promise<void> {
    this.launcherPos = null;
    await this.storage.remove(STORAGE_KEYS.LAUNCHER_POS);
    this.applyLauncherPosition();
  }

  isOwnNode(node: EventTarget | null): boolean {
    if (!node || !this.hostEl) return false;
    if (node === this.hostEl) return true;
    if (node instanceof Node) {
      if (this.hostEl.contains(node)) return true;
      const root = node.getRootNode();
      if (root === this.shadow) return true;
    }
    return false;
  }

  private syncStyleSheets(): void {
    if (!this.shadow) return;
    if (this.coreSheet && 'adoptedStyleSheets' in this.shadow) {
      this.shadow.adoptedStyleSheets = [this.coreSheet, ...this.extraSheets.values()];
    } else {
      const existing = this.shadow.querySelector('style[data-aispp-core="1"]');
      if (!existing) {
        const style = document.createElement('style');
        style.dataset.aisppCore = '1';
        style.textContent = CORE_SHADOW_CSS;
        this.shadow.prepend(style);
      }
    }
  }

  private applyLauncherOwnPosition(): void {
    if (!this.toolbarEl) return;
    if (!this.launcherPos) {
      applyDefaultEdgePosition(this.toolbarEl, DEFAULT_LAUNCHER_POS, {
        fallbackSize: LAUNCHER_FALLBACK_SIZE,
        margin: DEFAULT_VIEWPORT_MARGIN,
      });
    } else {
      applyClampedEdgePosition(this.toolbarEl, this.launcherPos, {
        fallbackSize: LAUNCHER_FALLBACK_SIZE,
        margin: DEFAULT_VIEWPORT_MARGIN,
      });
    }
  }

  private applyLauncherPosition(): void {
    if (!this.toolbarEl) return;
    this.applyLauncherOwnPosition();
    resolveFloatingWidgets();

    if (!hasMeasuredLayout(this.toolbarEl)) {
      this.schedulePostLayoutClamp();
    }
  }

  private schedulePostLayoutClamp(): void {
    if (this.pendingPosRafId !== null) return;
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
    this.pendingPosRafId = window.requestAnimationFrame(() => {
      this.pendingPosRafId = null;
      if (!this.toolbarEl || this.isDraggingLauncher) return;
      if (hasMeasuredLayout(this.toolbarEl)) {
        this.applyLauncherPosition();
        if (this.quickMenuOpen) this.positionQuickMenu();
      }
    });
  }

  private attachLauncherDrag(toolbar: HTMLDivElement, handle: HTMLElement): void {
    let pointerActive = false;
    let hasDragged = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;
    let pointerId = -1;

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      pointerActive = true;
      hasDragged = false;
      pointerId = e.pointerId;
      const rect = toolbar.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      e.preventDefault();
    });

    handle.addEventListener('pointermove', (e) => {
      if (!pointerActive || e.pointerId !== pointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      if (!hasDragged) {
        if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
        hasDragged = true;
        this.isDraggingLauncher = true;
        if (this.quickMenuOpen) this.closeQuickMenu(false);
        toolbar.style.right = 'auto';
        toolbar.style.bottom = 'auto';
        toolbar.style.left = `${Math.round(origLeft)}px`;
        toolbar.style.top = `${Math.round(origTop)}px`;
        try {
          handle.setPointerCapture(pointerId);
        } catch {}
      }

      const viewport = getViewportSize();
      const size = measureBoxSize(toolbar, LAUNCHER_FALLBACK_SIZE);
      const maxLeft = Math.max(DEFAULT_VIEWPORT_MARGIN, viewport.width - size.width - DEFAULT_VIEWPORT_MARGIN);
      const maxTop = Math.max(DEFAULT_VIEWPORT_MARGIN, viewport.height - size.height - DEFAULT_VIEWPORT_MARGIN);
      const nx = Math.max(DEFAULT_VIEWPORT_MARGIN, Math.min(maxLeft, origLeft + dx));
      const ny = Math.max(DEFAULT_VIEWPORT_MARGIN, Math.min(maxTop, origTop + dy));
      toolbar.style.left = `${Math.round(nx)}px`;
      toolbar.style.top = `${Math.round(ny)}px`;
    });

    const finishDrag = (e: PointerEvent, canceled: boolean) => {
      if (!pointerActive || e.pointerId !== pointerId) return;
      const didDrag = hasDragged;
      pointerActive = false;
      hasDragged = false;
      this.isDraggingLauncher = false;
      if (didDrag) {
        try {
          handle.releasePointerCapture(pointerId);
        } catch {}
      }
      pointerId = -1;

      // Plain click without dragging beyond threshold: NEVER overwrite launcherPos.
      if (!didDrag) return;

      if (canceled) {
        this.applyLauncherPosition();
        return;
      }

      const rect = toolbar.getBoundingClientRect();
      const size = measureBoxSize(toolbar, {
        width: rect.width >= 16 ? Math.round(rect.width) : LAUNCHER_FALLBACK_SIZE.width,
        height: rect.height >= 16 ? Math.round(rect.height) : LAUNCHER_FALLBACK_SIZE.height,
      });
      const { edgePos } = resolveFloatingWidgetDragEnd(
        LAUNCHER_WIDGET_ID,
        { left: rect.left, top: rect.top },
        size
      );
      this.launcherPos = edgePos;
      this.applyLauncherPosition();
      void this.storage.set(STORAGE_KEYS.LAUNCHER_POS, this.launcherPos);
    };

    handle.addEventListener('pointerup', (e) => finishDrag(e, false));
    handle.addEventListener('pointercancel', (e) => finishDrag(e, true));
  }

  private hasQuickMenuItems(): boolean {
    if (this.onOpenCommandPaletteCb) return true;
    for (const def of this.quickActions.values()) {
      if (!def.paletteOnly) return true;
    }
    return false;
  }

  private syncQuickActionsUi(): void {
    if (this.quickActionsBtn) {
      this.quickActionsBtn.hidden = !this.hasQuickMenuItems();
    }
    this.renderQuickMenu();
    if (this.quickMenuOpen) {
      this.positionQuickMenu();
    }
  }

  private renderQuickMenu(): void {
    if (!this.quickMenuEl) return;
    renderQuickMenuPopover({
      container: this.quickMenuEl,
      actions: Array.from(this.quickActions.values()),
      prefs: this.quickMenuPrefs,
      customizeMode: this.quickMenuCustomizeMode,
      onOpenCommandPalette: this.onOpenCommandPaletteCb,
      onRunAction: (def) => {
        this.closeQuickMenu(false);
        Promise.resolve(def.onClick()).catch((err) => {
          console.error(`[AI Studio Powerpack] Quick action "${def.id}" failed:`, err);
        });
      },
      onToggleCustomizeMode: (nextMode) => {
        this.quickMenuCustomizeMode = nextMode;
        this.renderQuickMenu();
        if (this.quickMenuOpen) {
          this.positionQuickMenu();
        }
      },
      onUpdatePrefs: (nextPrefs) => {
        this.quickMenuPrefs = normalizeQuickMenuPrefs(nextPrefs);
        void this.storage.set(STORAGE_KEYS.QUICK_MENU_PREFS, this.quickMenuPrefs);
        this.renderQuickMenu();
        if (this.quickMenuOpen) {
          this.positionQuickMenu();
        }
      },
    });
  }

  private bindQuickMenuDismiss(): void {
    if (this.quickMenuDismissBound) return;
    this.quickMenuDismissBound = true;

    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.quickMenuOpen) return;
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
        if (
          (this.quickMenuEl && path.includes(this.quickMenuEl)) ||
          (this.quickActionsBtn && path.includes(this.quickActionsBtn))
        ) {
          return;
        }
        this.closeQuickMenu(false);
      },
      true
    );

    document.addEventListener('keydown', (e) => {
      if (!this.quickMenuOpen) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closeQuickMenu(true);
      }
    });
  }

  private toggleQuickMenu(): void {
    if (this.quickMenuOpen) {
      this.closeQuickMenu(true);
    } else {
      this.openQuickMenu('first');
    }
  }

  private openQuickMenu(focusTarget: 'first' | 'last'): void {
    if (!this.quickMenuEl || !this.quickActionsBtn || !this.hasQuickMenuItems()) return;
    this.quickMenuCustomizeMode = false;
    this.renderQuickMenu();
    this.quickMenuOpen = true;
    this.quickMenuEl.hidden = false;
    this.quickActionsBtn.setAttribute('aria-expanded', 'true');
    this.positionQuickMenu();

    const items = Array.from(
      this.quickMenuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    );
    if (items.length > 0) {
      const target = focusTarget === 'last' ? items[items.length - 1] : items[0];
      target.focus();
    }
  }

  private closeQuickMenu(restoreFocus: boolean): void {
    if (!this.quickMenuEl || !this.quickActionsBtn) return;
    this.quickMenuOpen = false;
    this.quickMenuCustomizeMode = false;
    this.quickMenuEl.hidden = true;
    this.quickActionsBtn.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      this.quickActionsBtn.focus();
    }
  }

  private positionQuickMenu(): void {
    if (!this.quickMenuEl || !this.quickActionsBtn) return;
    if (!this.quickActionsBtn.isConnected || this.quickActionsBtn.hidden) {
      this.closeQuickMenu(false);
      return;
    }
    const anchor = this.quickActionsBtn.getBoundingClientRect();
    const menuRect = this.quickMenuEl.getBoundingClientRect();
    const viewport = getViewportSize();
    const menuW = menuRect.width || 210;
    const menuH = menuRect.height || 48;
    const pad = 8;

    let left = anchor.right - menuW;
    left = Math.max(pad, Math.min(viewport.width - menuW - pad, left));

    const spaceAbove = anchor.top - pad;
    const top =
      spaceAbove >= menuH + 6
        ? anchor.top - menuH - 6
        : Math.min(viewport.height - menuH - pad, anchor.bottom + 6);

    this.quickMenuEl.style.left = `${Math.round(left)}px`;
    this.quickMenuEl.style.top = `${Math.round(Math.max(pad, top))}px`;
  }

  private handleQuickMenuKeydown(e: KeyboardEvent): void {
    if (!this.quickMenuEl) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.closeQuickMenu(true);
      return;
    }
    if (this.quickMenuCustomizeMode) return;
    const items = Array.from(
      this.quickMenuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    );
    if (items.length === 0) return;

    const active = this.shadow?.activeElement as HTMLButtonElement | null;
    const curIdx = active ? items.indexOf(active) : -1;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(curIdx + 1) % items.length].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(curIdx - 1 + items.length) % items.length].focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0].focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1].focus();
    } else if (e.key === 'Tab') {
      this.closeQuickMenu(false);
    }
  }
}
