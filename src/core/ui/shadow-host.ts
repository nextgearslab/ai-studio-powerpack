import type { StorageManager } from '../storage';
import {
  STORAGE_KEYS,
  type ShadowUiHost,
  type ToastOptions,
  type ToolbarButtonDef,
} from '../types';
import { h } from './dom';
import { CORE_SHADOW_CSS } from './styles';

interface LauncherPosition {
  left: number;
  top: number;
}

const HOST_ID = 'aispp-shadow-host';

export class ShadowHostManager implements ShadowUiHost {
  private readonly storage: StorageManager;
  private hostEl: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private toastWrap: HTMLDivElement | null = null;
  private toolbarEl: HTMLDivElement | null = null;
  private toolbarSlot: HTMLDivElement | null = null;
  private floatingLayer: HTMLDivElement | null = null;
  private dialogLayer: HTMLDivElement | null = null;

  private readonly coreSheet: CSSStyleSheet | null = null;
  private readonly extraSheets = new Map<string, CSSStyleSheet>();
  private readonly floatingPanels = new Map<string, HTMLElement>();
  private readonly toolbarButtons = new Map<string, { def: ToolbarButtonDef; el: HTMLButtonElement }>();
  private readonly dialogs = new Map<string, HTMLDialogElement>();
  private onOpenSettingsCb: ((pluginId?: string) => void) | null = null;
  private onCloseSettingsCb: (() => void) | null = null;
  private launcherPos: LauncherPosition | null = null;
  private resizeListenerBound = false;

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

  async mount(): Promise<void> {
    this.launcherPos = await this.storage.get<LauncherPosition | null>(
      STORAGE_KEYS.LAUNCHER_POS,
      null
    );
    this.ensureMounted();

    // Sync launcher position across tabs
    this.storage.onKeyChange<LauncherPosition | null>(STORAGE_KEYS.LAUNCHER_POS, (next) => {
      this.launcherPos = next ?? null;
      this.applyLauncherPosition();
    });

    if (!this.resizeListenerBound) {
      this.resizeListenerBound = true;
      window.addEventListener('resize', () => this.applyLauncherPosition());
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
      this.syncStyleSheets();

      this.toastWrap = h('div', { className: 'aispp-toast-wrap', 'aria-live': 'polite' });
      this.floatingLayer = h('div', { className: 'aispp-floating-layer' });
      this.dialogLayer = h('div', { className: 'aispp-dialog-layer' });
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

      this.toolbarEl = h(
        'div',
        { className: 'aispp-toolbar', role: 'toolbar', 'aria-label': 'AI Studio Powerpack' },
        dragHandle,
        launcherBtn,
        this.toolbarSlot
      );

      this.attachLauncherDrag(this.toolbarEl, dragHandle);
      this.applyLauncherPosition();

      this.shadow.append(this.toastWrap, this.toolbarEl, this.floatingLayer, this.dialogLayer);

      // Re-attach any already-registered items
      for (const panel of this.floatingPanels.values()) {
        this.floatingLayer.appendChild(panel);
      }
      for (const { el } of this.toolbarButtons.values()) {
        this.toolbarSlot.appendChild(el);
      }
      for (const dlg of this.dialogs.values()) {
        this.dialogLayer.appendChild(dlg);
      }
    }

    parent.appendChild(this.hostEl);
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
  }

  unmountFloatingPanel(id: string): void {
    const existing = this.floatingPanels.get(id);
    if (existing) {
      existing.remove();
      this.floatingPanels.delete(id);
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
      const existing = this.shadow.querySelector(`style[data-aispp-sheet="${CSS.escape(id)}"]`);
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
      const existing = this.shadow.querySelector(`style[data-aispp-sheet="${CSS.escape(id)}"]`);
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

  private applyLauncherPosition(): void {
    if (!this.toolbarEl) return;
    if (!this.launcherPos) {
      this.toolbarEl.style.left = '';
      this.toolbarEl.style.top = '';
      this.toolbarEl.style.right = '336px';
      this.toolbarEl.style.bottom = '16px';
      return;
    }

    const width = this.toolbarEl.offsetWidth || 130;
    const height = this.toolbarEl.offsetHeight || 38;
    const maxLeft = Math.max(8, window.innerWidth - width - 8);
    const maxTop = Math.max(8, window.innerHeight - height - 8);
    const clampedLeft = Math.max(8, Math.min(maxLeft, this.launcherPos.left));
    const clampedTop = Math.max(8, Math.min(maxTop, this.launcherPos.top));

    this.toolbarEl.style.right = 'auto';
    this.toolbarEl.style.bottom = 'auto';
    this.toolbarEl.style.left = `${clampedLeft}px`;
    this.toolbarEl.style.top = `${clampedTop}px`;
  }

  private attachLauncherDrag(toolbar: HTMLDivElement, handle: HTMLElement): void {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;
    let pointerId = -1;

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      pointerId = e.pointerId;
      const rect = toolbar.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      toolbar.style.right = 'auto';
      toolbar.style.bottom = 'auto';
      toolbar.style.left = `${origLeft}px`;
      toolbar.style.top = `${origTop}px`;
      try {
        handle.setPointerCapture(pointerId);
      } catch {}
      e.preventDefault();
    });

    handle.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const maxLeft = Math.max(8, window.innerWidth - toolbar.offsetWidth - 8);
      const maxTop = Math.max(8, window.innerHeight - toolbar.offsetHeight - 8);
      const nx = Math.max(8, Math.min(maxLeft, origLeft + (e.clientX - startX)));
      const ny = Math.max(8, Math.min(maxTop, origTop + (e.clientY - startY)));
      toolbar.style.left = `${Math.round(nx)}px`;
      toolbar.style.top = `${Math.round(ny)}px`;
    });

    const finishDrag = () => {
      if (!dragging) return;
      dragging = false;
      try {
        handle.releasePointerCapture(pointerId);
      } catch {}
      const rect = toolbar.getBoundingClientRect();
      this.launcherPos = { left: Math.round(rect.left), top: Math.round(rect.top) };
      void this.storage.set(STORAGE_KEYS.LAUNCHER_POS, this.launcherPos);
    };

    handle.addEventListener('pointerup', finishDrag);
    handle.addEventListener('pointercancel', finishDrag);
  }
}
