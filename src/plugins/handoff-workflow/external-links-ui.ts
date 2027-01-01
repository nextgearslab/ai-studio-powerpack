import type { AnchorRectLike, DisposableTracker } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import { getViewportSize, listenViewportResize } from '../../core/ui/position';
import {
  MAX_ACCOUNT_LABEL_LENGTH,
  MAX_EXTERNAL_NOTE_LENGTH,
  getExternalLink,
  getQuickLabelChips,
  normalizeAccountLabel,
  validateExternalUrl,
  type ExternalContinuation,
  type ExternalDirection,
  type ExternalLinksStore,
} from './external-links';
import { computeTagPopoverPosition } from './tag-ui';

export const EXTERNAL_LINK_DIALOG_ID = 'external-link-modal';
export const LIBRARY_EXTERNAL_POPOVER_ID = 'library-external-link-popover';

const BANNER_MOUNT_RETRY_DELAYS_MS = [120, 400, 900, 1800] as const;

const IN_CHAT_BANNER_SHADOW_CSS = `
:host {
  all: initial;
  display: block;
  width: 100%;
  box-sizing: border-box;
  font-family: 'Google Sans', Roboto, system-ui, -apple-system, sans-serif;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.aispp-ext-banner {
  color-scheme: dark;
  --eb-bg: rgba(45, 34, 15, 0.94);
  --eb-border: rgba(253, 214, 99, 0.42);
  --eb-accent: #fdd663;
  --eb-pill-bg: rgba(253, 214, 99, 0.16);
  --eb-pill-border: rgba(253, 214, 99, 0.5);
  --eb-text: #fef3c7;
  --eb-muted: rgba(254, 243, 199, 0.72);
  --eb-btn-bg: rgba(255, 255, 255, 0.08);
  --eb-btn-border: rgba(255, 255, 255, 0.18);
  --eb-btn-hover: rgba(255, 255, 255, 0.16);
  --eb-link-bg: rgba(253, 214, 99, 0.18);
  --eb-link-hover: rgba(253, 214, 99, 0.3);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  min-height: 38px;
  padding: 5px 14px;
  background: var(--eb-bg);
  border-bottom: 1px solid var(--eb-border);
  color: var(--eb-text);
  font-size: 12px;
  line-height: 1.3;
}

.aispp-ext-banner.is-continued-from {
  --eb-bg: rgba(14, 34, 48, 0.94);
  --eb-border: rgba(56, 189, 248, 0.42);
  --eb-accent: #7dd3fc;
  --eb-pill-bg: rgba(56, 189, 248, 0.16);
  --eb-pill-border: rgba(56, 189, 248, 0.5);
  --eb-text: #e0f2fe;
  --eb-muted: rgba(224, 242, 254, 0.72);
  --eb-link-bg: rgba(56, 189, 248, 0.18);
  --eb-link-hover: rgba(56, 189, 248, 0.3);
}

.aispp-ext-banner[data-theme="light"] {
  color-scheme: light;
  --eb-bg: #fef7e0;
  --eb-border: rgba(249, 171, 0, 0.48);
  --eb-accent: #b06000;
  --eb-pill-bg: rgba(249, 171, 0, 0.16);
  --eb-pill-border: rgba(249, 171, 0, 0.48);
  --eb-text: #3c2a00;
  --eb-muted: #7a5800;
  --eb-btn-bg: rgba(60, 64, 67, 0.06);
  --eb-btn-border: rgba(60, 64, 67, 0.22);
  --eb-btn-hover: rgba(60, 64, 67, 0.13);
  --eb-link-bg: rgba(249, 171, 0, 0.2);
  --eb-link-hover: rgba(249, 171, 0, 0.32);
}

.aispp-ext-banner[data-theme="light"].is-continued-from {
  --eb-bg: #e6f4fa;
  --eb-border: rgba(8, 145, 178, 0.4);
  --eb-accent: #0e7490;
  --eb-pill-bg: rgba(8, 145, 178, 0.12);
  --eb-pill-border: rgba(8, 145, 178, 0.4);
  --eb-text: #0c3b4a;
  --eb-muted: #2c6578;
  --eb-link-bg: rgba(8, 145, 178, 0.14);
  --eb-link-hover: rgba(8, 145, 178, 0.24);
}

.aispp-ext-banner-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}

.aispp-ext-banner-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--eb-pill-bg);
  border: 1px solid var(--eb-pill-border);
  color: var(--eb-accent);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.aispp-ext-banner-checkpoint {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid var(--eb-btn-border);
  color: var(--eb-muted);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  flex-shrink: 0;
}

.aispp-ext-banner-note {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--eb-text);
  font-size: 12px;
  opacity: 0.92;
}

.aispp-ext-banner-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.aispp-ext-banner-hint {
  font-size: 11px;
  color: var(--eb-muted);
  white-space: nowrap;
}

@media (max-width: 980px) {
  .aispp-ext-banner-hint {
    display: none;
  }
}

.aispp-ext-banner-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--eb-pill-border);
  background: var(--eb-link-bg);
  color: var(--eb-accent);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.aispp-ext-banner-link:hover {
  background: var(--eb-link-hover);
  text-decoration: underline;
}

.aispp-ext-banner-link:focus-visible,
.aispp-ext-banner-btn:focus-visible,
.aispp-ext-banner-dismiss:focus-visible {
  outline: 2px solid var(--eb-accent);
  outline-offset: 2px;
}

.aispp-ext-banner-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 26px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--eb-btn-border);
  background: var(--eb-btn-bg);
  color: var(--eb-text);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.aispp-ext-banner-btn:hover {
  background: var(--eb-btn-hover);
}

.aispp-ext-banner-btn.is-accent {
  border-color: var(--eb-pill-border);
  background: var(--eb-pill-bg);
  color: var(--eb-accent);
  font-weight: 600;
}

.aispp-ext-banner-btn.is-accent:hover {
  background: var(--eb-link-hover);
}

.aispp-ext-banner-btn.is-copied {
  color: #81c995;
  border-color: rgba(129, 201, 149, 0.5);
}

.aispp-ext-banner[data-theme="light"] .aispp-ext-banner-btn.is-copied {
  color: #137333;
  border-color: rgba(19, 115, 51, 0.45);
}

.aispp-ext-banner-dismiss {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--eb-muted);
  font-family: inherit;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}

.aispp-ext-banner-dismiss:hover {
  background: var(--eb-btn-hover);
  color: var(--eb-text);
}
`;

const IN_CHAT_COMPOSER_SHIELD_SHADOW_CSS = `
:host {
  all: initial;
  position: absolute;
  inset: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  pointer-events: auto;
  font-family: 'Google Sans', Roboto, system-ui, -apple-system, sans-serif;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.aispp-ext-shield {
  color-scheme: dark;
  --es-bg: rgba(42, 30, 11, 0.94);
  --es-border: rgba(253, 214, 99, 0.62);
  --es-accent: #fdd663;
  --es-pill-bg: rgba(253, 214, 99, 0.16);
  --es-pill-border: rgba(253, 214, 99, 0.5);
  --es-text: #fef3c7;
  --es-muted: rgba(254, 243, 199, 0.78);
  --es-btn-bg: rgba(255, 255, 255, 0.08);
  --es-btn-border: rgba(255, 255, 255, 0.2);
  --es-btn-hover: rgba(255, 255, 255, 0.16);
  --es-link-bg: rgba(253, 214, 99, 0.22);
  --es-link-hover: rgba(253, 214, 99, 0.34);
  width: 100%;
  height: 100%;
  min-height: 64px;
  padding: 12px 16px;
  border-radius: var(--aispp-shield-radius, 18px);
  background: var(--es-bg);
  backdrop-filter: blur(8px);
  border: 1.5px solid var(--es-border);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.38);
  color: var(--es-text);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  flex-wrap: wrap;
}

.aispp-ext-shield[data-theme="light"] {
  color-scheme: light;
  --es-bg: rgba(254, 247, 224, 0.96);
  --es-border: rgba(249, 171, 0, 0.65);
  --es-accent: #9a5200;
  --es-pill-bg: rgba(249, 171, 0, 0.16);
  --es-pill-border: rgba(249, 171, 0, 0.5);
  --es-text: #3c2a00;
  --es-muted: #7a5800;
  --es-btn-bg: rgba(60, 64, 67, 0.06);
  --es-btn-border: rgba(60, 64, 67, 0.24);
  --es-btn-hover: rgba(60, 64, 67, 0.13);
  --es-link-bg: rgba(249, 171, 0, 0.22);
  --es-link-hover: rgba(249, 171, 0, 0.34);
  box-shadow: 0 8px 24px rgba(154, 82, 0, 0.14);
}

.aispp-ext-shield-info {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
  flex: 1 1 200px;
}

.aispp-ext-shield-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--es-accent);
  line-height: 1.3;
}

.aispp-ext-shield-meta {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--es-pill-bg);
  border: 1px solid var(--es-pill-border);
  color: var(--es-text);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}

.aispp-ext-shield-actions {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  flex-shrink: 0;
}

.aispp-ext-shield-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid var(--es-pill-border);
  background: var(--es-link-bg);
  color: var(--es-accent);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.aispp-ext-shield-link:hover {
  background: var(--es-link-hover);
  text-decoration: underline;
}

.aispp-ext-shield-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--es-btn-border);
  background: var(--es-btn-bg);
  color: var(--es-text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.aispp-ext-shield-btn:hover {
  background: var(--es-btn-hover);
}

.aispp-ext-shield-btn.is-copied {
  color: #81c995;
  border-color: rgba(129, 201, 149, 0.55);
}

.aispp-ext-shield[data-theme="light"] .aispp-ext-shield-btn.is-copied {
  color: #137333;
  border-color: rgba(19, 115, 51, 0.45);
}

.aispp-ext-shield-btn.is-unlock {
  color: var(--es-muted);
}

.aispp-ext-shield-btn.is-unlock:hover {
  color: var(--es-text);
}

.aispp-ext-shield-link:focus-visible,
.aispp-ext-shield-btn:focus-visible {
  outline: 2px solid var(--es-accent);
  outline-offset: 2px;
}
`;

const IN_CHAT_TURN_DIVIDER_SHADOW_CSS = `
:host {
  all: initial;
  display: block;
  width: 100%;
  box-sizing: border-box;
  font-family: 'Google Sans', Roboto, system-ui, -apple-system, sans-serif;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.aispp-ext-turn-divider {
  color-scheme: dark;
  --ed-line: rgba(253, 214, 99, 0.34);
  --ed-bg: rgba(45, 34, 15, 0.72);
  --ed-border: rgba(253, 214, 99, 0.44);
  --ed-text: #fdd663;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  max-width: 960px;
  margin: 14px auto;
  padding: 0 16px;
  user-select: none;
}

.aispp-ext-turn-divider[data-theme="light"] {
  color-scheme: light;
  --ed-line: rgba(249, 171, 0, 0.42);
  --ed-bg: rgba(254, 247, 224, 0.92);
  --ed-border: rgba(249, 171, 0, 0.52);
  --ed-text: #9a5200;
}

.aispp-ext-turn-divider-line {
  flex: 1 1 auto;
  height: 1px;
  background: var(--ed-line);
}

.aispp-ext-turn-divider-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 11px;
  border-radius: 999px;
  background: var(--ed-bg);
  border: 1px solid var(--ed-border);
  color: var(--ed-text);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
}
`;

export function formatExternalDirectionLabel(
  direction: ExternalDirection,
  accountLabel: string
): string {
  return direction === 'continued_from'
    ? `↙ Continued from ${accountLabel}`
    : `↗ Moved to ${accountLabel}`;
}

export function formatExternalCompactBadge(
  direction: ExternalDirection,
  accountLabel: string
): string {
  return direction === 'continued_from'
    ? `↙ From ${accountLabel}`
    : `↗ Moved to ${accountLabel}`;
}

export interface ExternalLinkModalCallbacks {
  getStore: () => ExternalLinksStore;
  getCurrentChatInfo: () => { promptId: string | null; title: string };
  getCurrentTurnCount?: () => number;
  onSave: (entry: {
    promptId: string;
    targetUrl: string;
    accountLabel: string;
    direction: ExternalDirection;
    note?: string;
    movedAtTurnCount?: number;
  }) => Promise<{ ok: boolean; error?: string }>;
  onRemove: (promptId: string) => Promise<void>;
  onRemoveCustomLabel?: (label: string) => Promise<void> | void;
  mountDialog: (id: string, dlg: HTMLDialogElement) => void;
  unmountDialog: (id: string) => void;
}

/**
 * Centered `<dialog>` modal editor for marking a chat as moved to / continued from another account.
 */
export class ExternalLinkModal {
  private readonly cb: ExternalLinkModalCallbacks;
  private dialogEl: HTMLDialogElement | null = null;
  private titleEl: HTMLHeadingElement | null = null;
  private subEl: HTMLDivElement | null = null;
  private bodyEl: HTMLDivElement | null = null;
  private footEl: HTMLDivElement | null = null;
  private refreshChipsFn: (() => void) | null = null;

  private activePromptId: string | null = null;
  private isActiveChat = false;
  private liveTurnCount = 0;
  private direction: ExternalDirection = 'moved_out';
  private accountLabel = '';
  private targetUrl = '';
  private note = '';
  private movedAtTurnCount: number | undefined = undefined;
  private hasExisting = false;
  private saving = false;

  constructor(cb: ExternalLinkModalCallbacks) {
    this.cb = cb;
  }

  isOpen(): boolean {
    return Boolean(this.dialogEl?.open);
  }

  refreshChips(): void {
    if (!this.isOpen()) return;
    this.refreshChipsFn?.();
  }

  open(target?: { promptId?: string | null; title?: string }): void {
    this.ensureDialog();
    if (!this.dialogEl) return;

    const fallback = this.cb.getCurrentChatInfo();
    const promptId = target !== undefined ? (target.promptId ?? null) : fallback.promptId;
    const title = target?.title ?? (promptId === fallback.promptId ? fallback.title : promptId ?? '');

    this.activePromptId = promptId;
    this.isActiveChat = Boolean(promptId && promptId === fallback.promptId);
    const rawTurns = this.isActiveChat ? (this.cb.getCurrentTurnCount?.() ?? 0) : 0;
    this.liveTurnCount = Number.isFinite(rawTurns) && rawTurns > 0 ? Math.floor(rawTurns) : 0;
    this.saving = false;

    const existing = promptId ? getExternalLink(this.cb.getStore(), promptId) : null;
    this.hasExisting = Boolean(existing);
    this.direction = existing?.direction ?? 'moved_out';
    this.accountLabel = existing?.accountLabel ?? '';
    this.targetUrl = existing?.targetUrl ?? '';
    this.note = existing?.note ?? '';
    this.movedAtTurnCount =
      existing?.direction === 'moved_out' ? existing.movedAtTurnCount : undefined;

    if (this.titleEl) {
      this.titleEl.textContent = existing
        ? '↗ Edit External Continuation Link'
        : '↗ Mark Chat as Moved / External';
    }
    if (this.subEl) {
      const subText = promptId ? title || promptId : '';
      this.subEl.textContent = subText;
      this.subEl.hidden = !subText;
    }

    this.renderForm();

    if (!this.dialogEl.open) {
      if (typeof this.dialogEl.showModal === 'function') {
        this.dialogEl.showModal();
      } else {
        this.dialogEl.setAttribute('open', '');
      }
    }

    const focusTarget = this.dialogEl.querySelector<HTMLInputElement>(
      this.accountLabel ? '.aispp-ext-url-input' : '.aispp-ext-label-input'
    );
    focusTarget?.focus();
  }

  close(): void {
    if (this.dialogEl?.open) {
      if (typeof this.dialogEl.close === 'function') {
        this.dialogEl.close();
      } else {
        this.dialogEl.removeAttribute('open');
      }
    }
  }

  dispose(): void {
    this.close();
    this.cb.unmountDialog(EXTERNAL_LINK_DIALOG_ID);
    this.dialogEl = null;
    this.titleEl = null;
    this.subEl = null;
    this.bodyEl = null;
    this.footEl = null;
    this.refreshChipsFn = null;
    this.activePromptId = null;
    this.saving = false;
  }

  private ensureDialog(): void {
    if (this.dialogEl) return;

    this.titleEl = h('h3', { className: 'aispp-ext-dialog-title' }, '↗ Mark Chat as Moved / External');
    this.subEl = h('div', { className: 'aispp-ext-dialog-sub', hidden: true });
    this.bodyEl = h('div', { className: 'aispp-ext-dialog-body' });
    this.footEl = h('div', { className: 'aispp-ext-dialog-foot' });

    const closeBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-icon-btn',
        title: 'Close',
        'aria-label': 'Close external link dialog',
        onClick: () => this.close(),
      },
      '✕'
    );

    const dialog = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-ext-dialog',
        'aria-label': 'External cross-account chat continuation link',
        closedby: 'any',
      },
      h(
        'div',
        { className: 'aispp-ext-dialog-head' },
        h('div', { className: 'aispp-ext-dialog-head-text' }, this.titleEl, this.subEl),
        closeBtn
      ),
      this.bodyEl,
      this.footEl
    );

    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
    });

    // Light-dismiss fallback for Chrome < 134 without closedby support
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e)) {
          this.close();
        }
      });
    }

    this.dialogEl = dialog;
    this.cb.mountDialog(EXTERNAL_LINK_DIALOG_ID, dialog);
  }

  private renderForm(): void {
    const body = this.bodyEl;
    const foot = this.footEl;
    if (!body || !foot) return;

    clearChildren(body);
    clearChildren(foot);
    this.refreshChipsFn = null;

    const promptId = this.activePromptId;
    if (!promptId) {
      body.appendChild(
        h(
          'div',
          { className: 'aispp-ext-dialog-notice' },
          'This chat does not have a saved ID yet. Send a message (or open a saved chat) before adding an external continuation link.'
        )
      );
      foot.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-primary',
            onClick: () => this.close(),
          },
          'Close'
        )
      );
      return;
    }

    const urlErrorEl = h('div', {
      className: 'aispp-ext-field-error',
      role: 'alert',
      hidden: true,
    });
    const formErrorEl = h('div', {
      className: 'aispp-ext-form-error',
      role: 'alert',
      hidden: true,
    });

    const movedBtn = h(
      'button',
      {
        type: 'button',
        className: `aispp-ext-dir-btn is-moved-out${this.direction === 'moved_out' ? ' is-active' : ''}`,
        'aria-pressed': String(this.direction === 'moved_out'),
        onClick: () => {
          this.direction = 'moved_out';
          syncDirButtons();
        },
      },
      '↗ Moved to another account'
    );
    const continuedBtn = h(
      'button',
      {
        type: 'button',
        className: `aispp-ext-dir-btn is-continued-from${this.direction === 'continued_from' ? ' is-active' : ''}`,
        'aria-pressed': String(this.direction === 'continued_from'),
        onClick: () => {
          this.direction = 'continued_from';
          syncDirButtons();
        },
      },
      '↙ Continued from another account'
    );

    const checkpointRow = h('div', {
      className: 'aispp-ext-checkpoint-row',
      hidden: true,
    });

    const syncCheckpointRow = () => {
      clearChildren(checkpointRow);
      if (this.direction !== 'moved_out') {
        checkpointRow.hidden = true;
        return;
      }

      if (this.movedAtTurnCount && this.movedAtTurnCount > 0) {
        checkpointRow.hidden = false;
        checkpointRow.appendChild(
          h(
            'span',
            { className: 'aispp-ext-checkpoint-text' },
            `Marked moved at turn #${this.movedAtTurnCount}`
          )
        );
        if (this.isActiveChat && this.liveTurnCount > this.movedAtTurnCount) {
          checkpointRow.appendChild(
            h(
              'button',
              {
                type: 'button',
                className: 'aispp-btn aispp-btn-sm aispp-ext-checkpoint-btn',
                dataset: { action: 'update-checkpoint' },
                onClick: () => {
                  this.movedAtTurnCount = this.liveTurnCount;
                  syncCheckpointRow();
                },
              },
              `Update to current (#${this.liveTurnCount})`
            )
          );
        }
        return;
      }

      if (this.isActiveChat && this.liveTurnCount > 0) {
        checkpointRow.hidden = false;
        checkpointRow.appendChild(
          h(
            'span',
            { className: 'aispp-ext-checkpoint-text' },
            `Turn checkpoint will be set at turn #${this.liveTurnCount}`
          )
        );
        return;
      }

      if (this.hasExisting) {
        checkpointRow.hidden = false;
        checkpointRow.appendChild(
          h('span', { className: 'aispp-ext-checkpoint-text' }, 'No turn checkpoint set')
        );
        return;
      }

      checkpointRow.hidden = true;
    };

    const syncDirButtons = () => {
      movedBtn.classList.toggle('is-active', this.direction === 'moved_out');
      movedBtn.setAttribute('aria-pressed', String(this.direction === 'moved_out'));
      continuedBtn.classList.toggle('is-active', this.direction === 'continued_from');
      continuedBtn.setAttribute('aria-pressed', String(this.direction === 'continued_from'));
      syncCheckpointRow();
    };
    syncCheckpointRow();

    const quickChipsRow = h('div', {
      className: 'aispp-ext-quick-chips',
      role: 'group',
      'aria-label': 'Quick account labels',
    });

    const syncQuickChipsActive = () => {
      const normalized = normalizeAccountLabel(this.accountLabel).toLowerCase();
      quickChipsRow
        .querySelectorAll<HTMLElement>('.aispp-ext-quick-chip-item')
        .forEach((itemEl) => {
          const chipVal = (itemEl.dataset.label || '').toLowerCase();
          const active = normalized.length > 0 && chipVal === normalized;
          itemEl.classList.toggle('is-active', active);
          const selectBtn = itemEl.matches('button')
            ? itemEl
            : itemEl.querySelector<HTMLButtonElement>('.aispp-ext-quick-chip');
          selectBtn?.setAttribute('aria-pressed', String(active));
        });
    };

    const renderQuickChips = () => {
      clearChildren(quickChipsRow);
      const chips = getQuickLabelChips(this.cb.getStore());
      for (const chip of chips) {
        if (chip.removable) {
          const selectBtn = h(
            'button',
            {
              type: 'button',
              className: 'aispp-ext-quick-chip is-custom-main',
              dataset: { label: chip.label },
              'aria-pressed': 'false',
              onClick: () => {
                this.accountLabel = chip.label;
                labelInput.value = chip.label;
                formErrorEl.hidden = true;
                syncQuickChipsActive();
                urlInput.focus();
              },
            },
            chip.label
          );
          const removeBtn = h(
            'button',
            {
              type: 'button',
              className: 'aispp-ext-quick-chip-remove',
              title: `Remove "${chip.label}"`,
              'aria-label': 'Remove saved label',
              onClick: (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                void Promise.resolve(this.cb.onRemoveCustomLabel?.(chip.label)).then(() => {
                  renderQuickChips();
                });
              },
            },
            '×'
          );
          quickChipsRow.appendChild(
            h(
              'span',
              {
                className: 'aispp-ext-quick-chip-item aispp-ext-quick-chip-wrap is-custom',
                dataset: { label: chip.label, removable: 'true' },
              },
              selectBtn,
              removeBtn
            )
          );
        } else {
          quickChipsRow.appendChild(
            h(
              'button',
              {
                type: 'button',
                className: 'aispp-ext-quick-chip-item aispp-ext-quick-chip',
                dataset: { label: chip.label, removable: 'false' },
                'aria-pressed': 'false',
                onClick: () => {
                  this.accountLabel = chip.label;
                  labelInput.value = chip.label;
                  formErrorEl.hidden = true;
                  syncQuickChipsActive();
                  urlInput.focus();
                },
              },
              chip.label
            )
          );
        }
      }
      syncQuickChipsActive();
    };

    const labelInput = h('input', {
      type: 'text',
      className: 'aispp-input aispp-ext-label-input',
      value: this.accountLabel,
      maxLength: MAX_ACCOUNT_LABEL_LENGTH,
      placeholder: 'e.g. Free, Pro, Alt, Work',
      'aria-label': 'Account or profile label',
      onInput: (e: Event) => {
        this.accountLabel = (e.target as HTMLInputElement).value;
        formErrorEl.hidden = true;
        syncQuickChipsActive();
      },
      onKeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void submitForm();
        }
      },
    });

    this.refreshChipsFn = renderQuickChips;
    renderQuickChips();

    const updateLiveUrlValidation = (showWhenEmpty: boolean): boolean => {
      const raw = this.targetUrl;
      if (!raw.trim() && !showWhenEmpty) {
        urlErrorEl.hidden = true;
        urlErrorEl.textContent = '';
        return false;
      }
      const res = validateExternalUrl(raw);
      if (!res.ok) {
        urlErrorEl.textContent = res.error;
        urlErrorEl.hidden = false;
        return false;
      }
      urlErrorEl.textContent = '';
      urlErrorEl.hidden = true;
      return true;
    };

    const urlInput = h('input', {
      type: 'url',
      className: 'aispp-input aispp-ext-url-input',
      value: this.targetUrl,
      placeholder: 'https://aistudio.google.com/prompts/...',
      'aria-label': 'Target chat URL',
      spellcheck: 'false',
      onInput: (e: Event) => {
        this.targetUrl = (e.target as HTMLInputElement).value;
        formErrorEl.hidden = true;
        updateLiveUrlValidation(false);
      },
      onBlur: () => {
        if (this.targetUrl.trim().length > 0) {
          updateLiveUrlValidation(true);
        }
      },
      onKeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void submitForm();
        }
      },
    });

    const noteInput = h('input', {
      type: 'text',
      className: 'aispp-input aispp-ext-note-input',
      value: this.note,
      maxLength: MAX_EXTERNAL_NOTE_LENGTH,
      placeholder: 'Hit Pro RPD, continuing on Free',
      'aria-label': 'Optional note',
      onInput: (e: Event) => {
        this.note = (e.target as HTMLInputElement).value;
        formErrorEl.hidden = true;
      },
      onKeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          void submitForm();
        }
      },
    });

    const saveBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-primary',
        onClick: () => {
          void submitForm();
        },
      },
      'Save'
    );

    const submitForm = async () => {
      if (this.saving) return;

      const cleanLabel = normalizeAccountLabel(this.accountLabel);
      if (!cleanLabel) {
        formErrorEl.textContent = 'Enter an account or profile label (e.g. Free, Pro, Alt).';
        formErrorEl.hidden = false;
        labelInput.focus();
        return;
      }

      const urlRes = validateExternalUrl(this.targetUrl);
      if (!urlRes.ok) {
        urlErrorEl.textContent = urlRes.error;
        urlErrorEl.hidden = false;
        urlInput.focus();
        return;
      }

      this.saving = true;
      saveBtn.disabled = true;
      try {
        const resolvedCheckpoint =
          this.direction === 'moved_out'
            ? this.movedAtTurnCount ??
              (this.isActiveChat && this.liveTurnCount > 0 ? this.liveTurnCount : undefined)
            : undefined;
        const res = await this.cb.onSave({
          promptId,
          targetUrl: urlRes.url,
          accountLabel: cleanLabel,
          direction: this.direction,
          note: this.note,
          ...(resolvedCheckpoint ? { movedAtTurnCount: resolvedCheckpoint } : {}),
        });
        if (!res.ok) {
          formErrorEl.textContent = res.error ?? 'Could not save external link.';
          formErrorEl.hidden = false;
          return;
        }
        this.close();
      } finally {
        this.saving = false;
        saveBtn.disabled = false;
      }
    };

    body.append(
      h(
        'div',
        { className: 'aispp-ext-field' },
        h('span', { className: 'aispp-ext-field-label' }, 'Direction'),
        h('div', { className: 'aispp-ext-dir-group', role: 'group', 'aria-label': 'Continuation direction' }, movedBtn, continuedBtn)
      ),
      checkpointRow,
      h(
        'div',
        { className: 'aispp-ext-field' },
        h('label', { className: 'aispp-ext-field-label' }, 'Account / Profile label'),
        labelInput,
        quickChipsRow
      ),
      h(
        'div',
        { className: 'aispp-ext-field' },
        h('label', { className: 'aispp-ext-field-label' }, 'Target chat URL'),
        urlInput,
        urlErrorEl
      ),
      h(
        'div',
        { className: 'aispp-ext-field' },
        h('label', { className: 'aispp-ext-field-label' }, 'Note (optional)'),
        noteInput
      ),
      h(
        'div',
        { className: 'aispp-ext-tip' },
        "Tip: Right-click the saved link and choose 'Open link as [Profile]' to jump straight into your other Chrome profile."
      ),
      formErrorEl
    );

    const leftFoot = h('div', { className: 'aispp-ext-foot-left' });
    if (this.hasExisting) {
      leftFoot.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-danger',
            onClick: () => {
              if (this.saving) return;
              this.saving = true;
              void this.cb.onRemove(promptId).finally(() => {
                this.saving = false;
                this.close();
              });
            },
          },
          'Remove'
        )
      );
    }

    const rightFoot = h(
      'div',
      { className: 'aispp-ext-foot-right' },
      h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn',
          onClick: () => this.close(),
        },
        'Cancel'
      ),
      saveBtn
    );

    foot.append(leftFoot, rightFoot);
  }
}

export interface InChatBannerCallbacks {
  getStore: () => ExternalLinksStore;
  getCurrentPromptId: () => string | null;
  getCurrentTurnCount?: () => number;
  isComposerUnlocked?: (promptId: string) => boolean;
  onRelockComposer?: (promptId: string) => void;
  onUpdateCheckpoint?: (promptId: string, turnCount: number) => Promise<void> | void;
  isLightTheme: () => boolean;
  mountBannerHost: (hostEl: HTMLElement) => boolean;
  unmountBannerHost: () => void;
  onCopyUrl: (url: string) => Promise<boolean>;
  onEdit: (promptId: string) => void;
  timers: DisposableTracker;
}

/**
 * Slim, non-blocking top-of-chat banner rendered in its own Shadow DOM host.
 * Contains a real native `<a href target="_blank" rel="noopener noreferrer">` so Chrome's
 * right-click `Open link as [Profile]` works natively.
 */
export class ExternalLinkInChatBanner {
  private readonly cb: InChatBannerCallbacks;
  private hostEl: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private dismissedPromptIds = new Set<string>();
  private retryTimerIds: number[] = [];
  private copiedTimerId = -1;
  private lastRenderedSig = '';
  private disposed = false;

  constructor(cb: InChatBannerCallbacks) {
    this.cb = cb;
  }

  /** Clears session dismissal for a promptId (e.g. after the user actively saves an edit). */
  clearDismissal(promptId: string): void {
    this.dismissedPromptIds.delete(promptId);
  }

  sync(scheduleRetries = true): void {
    if (this.disposed) return;
    this.clearRetries();

    const promptId = this.cb.getCurrentPromptId();
    const entry = promptId ? getExternalLink(this.cb.getStore(), promptId) : null;

    if (!promptId || !entry || this.dismissedPromptIds.has(promptId)) {
      this.unmount();
      return;
    }

    this.ensureHost();
    if (!this.hostEl || !this.shadow) return;

    const isLight = this.cb.isLightTheme();
    const rawTurns = this.cb.getCurrentTurnCount?.() ?? 0;
    const currentTurnCount =
      Number.isFinite(rawTurns) && rawTurns > 0 ? Math.floor(rawTurns) : 0;
    const composerUnlocked =
      entry.direction === 'moved_out' && Boolean(this.cb.isComposerUnlocked?.(entry.promptId));
    const sig = `${entry.promptId}|${entry.direction}|${entry.accountLabel}|${entry.targetUrl}|${entry.note ?? ''}|${entry.movedAtTurnCount ?? 0}|${currentTurnCount}|${composerUnlocked ? 1 : 0}|${isLight ? 1 : 0}`;
    if (this.lastRenderedSig !== sig) {
      this.renderBanner(entry, isLight, currentTurnCount, composerUnlocked);
      this.lastRenderedSig = sig;
    }

    const mounted = this.cb.mountBannerHost(this.hostEl);
    if (!mounted && scheduleRetries) {
      this.scheduleMountRetries();
    }
  }

  unmount(): void {
    this.clearRetries();
    if (this.copiedTimerId !== -1) {
      this.cb.timers.clearTimeout(this.copiedTimerId);
      this.copiedTimerId = -1;
    }
    this.cb.unmountBannerHost();
    if (this.hostEl) {
      this.hostEl.remove();
    }
    this.lastRenderedSig = '';
  }

  dispose(): void {
    this.disposed = true;
    this.unmount();
    this.hostEl = null;
    this.shadow = null;
    this.dismissedPromptIds.clear();
  }

  /** Exposed for unit tests to inspect Shadow DOM banner markup cleanly. */
  getShadowRoot(): ShadowRoot | null {
    return this.shadow;
  }

  private ensureHost(): void {
    if (this.hostEl && this.shadow) return;
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = IN_CHAT_BANNER_SHADOW_CSS;
    shadow.appendChild(style);
    this.hostEl = host;
    this.shadow = shadow;
  }

  private renderBanner(
    entry: ExternalContinuation,
    isLight: boolean,
    currentTurnCount: number,
    composerUnlocked: boolean
  ): void {
    if (!this.shadow) return;

    const safeUrlRes = validateExternalUrl(entry.targetUrl);
    if (!safeUrlRes.ok) return;
    const safeTargetUrl = safeUrlRes.url;

    // Remove previous banner node(s), preserving the <style> element
    for (const child of Array.from(this.shadow.children)) {
      if (child.tagName !== 'STYLE') {
        child.remove();
      }
    }

    const isContinued = entry.direction === 'continued_from';
    const badgeText = formatExternalDirectionLabel(entry.direction, entry.accountLabel);

    const copyBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-ext-banner-btn',
        title: `Copy ${safeTargetUrl}`,
        onClick: () => {
          void this.cb.onCopyUrl(safeTargetUrl).then((ok) => {
            if (!ok || this.disposed) return;
            copyBtn.textContent = 'Copied ✓';
            copyBtn.classList.add('is-copied');
            if (this.copiedTimerId !== -1) {
              this.cb.timers.clearTimeout(this.copiedTimerId);
            }
            this.copiedTimerId = this.cb.timers.setTimeout(() => {
              this.copiedTimerId = -1;
              copyBtn.textContent = 'Copy URL';
              copyBtn.classList.remove('is-copied');
            }, 1800);
          });
        },
      },
      'Copy URL'
    );

    const linkEl = h(
      'a',
      {
        href: safeTargetUrl,
        target: '_blank',
        rel: 'noopener noreferrer',
        className: 'aispp-ext-banner-link',
        title: 'Right-click → Open link as [Profile]',
      },
      'Open link ↗'
    );

    const canUpdateCheckpoint =
      !isContinued &&
      Boolean(this.cb.onUpdateCheckpoint) &&
      currentTurnCount > 0 &&
      (entry.movedAtTurnCount === undefined || currentTurnCount > entry.movedAtTurnCount);

    const checkpointBtn = canUpdateCheckpoint
      ? h(
          'button',
          {
            type: 'button',
            className: 'aispp-ext-banner-btn is-accent',
            dataset: { action: 'update-checkpoint' },
            title: entry.movedAtTurnCount
              ? `Update move checkpoint from turn #${entry.movedAtTurnCount} to #${currentTurnCount}`
              : `Set move checkpoint at turn #${currentTurnCount}`,
            onClick: () => {
              void this.cb.onUpdateCheckpoint?.(entry.promptId, currentTurnCount);
            },
          },
          entry.movedAtTurnCount
            ? `Update checkpoint (#${currentTurnCount})`
            : `Set checkpoint (#${currentTurnCount})`
        )
      : null;

    const relockBtn =
      !isContinued && composerUnlocked && this.cb.onRelockComposer
        ? h(
            'button',
            {
              type: 'button',
              className: 'aispp-ext-banner-btn is-accent',
              dataset: { action: 'relock-composer' },
              title: 'Re-lock prompt composer shield',
              onClick: () => {
                this.cb.onRelockComposer?.(entry.promptId);
              },
            },
            '🔒 Re-lock'
          )
        : null;

    const editBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-ext-banner-btn',
        title: 'Edit external continuation link',
        onClick: () => {
          this.cb.onEdit(entry.promptId);
        },
      },
      'Edit'
    );

    const dismissBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-ext-banner-dismiss',
        title: 'Dismiss banner for this tab session',
        'aria-label': 'Dismiss external link banner',
        onClick: () => {
          this.dismissedPromptIds.add(entry.promptId);
          this.unmount();
        },
      },
      '×'
    );

    const bannerEl = h(
      'div',
      {
        className: `aispp-ext-banner${isContinued ? ' is-continued-from' : ' is-moved-out'}`,
        role: 'region',
        'aria-label': 'External cross-account chat continuation',
        dataset: {
          theme: isLight ? 'light' : 'dark',
          direction: entry.direction,
          promptId: entry.promptId,
        },
      },
      h(
        'div',
        { className: 'aispp-ext-banner-left' },
        h('span', { className: 'aispp-ext-banner-badge' }, badgeText),
        !isContinued && entry.movedAtTurnCount
          ? h(
              'span',
              {
                className: 'aispp-ext-banner-checkpoint',
                title: `Marked moved at turn #${entry.movedAtTurnCount}`,
              },
              `Turn #${entry.movedAtTurnCount}`
            )
          : null,
        entry.note
          ? h(
              'span',
              { className: 'aispp-ext-banner-note', title: entry.note },
              entry.note
            )
          : null
      ),
      h(
        'div',
        { className: 'aispp-ext-banner-right' },
        h(
          'span',
          { className: 'aispp-ext-banner-hint', 'aria-hidden': 'true' },
          'Right-click link → Open as profile'
        ),
        checkpointBtn,
        relockBtn,
        linkEl,
        copyBtn,
        editBtn,
        dismissBtn
      )
    );

    this.shadow.appendChild(bannerEl);
  }

  private scheduleMountRetries(): void {
    this.clearRetries();
    for (const delay of BANNER_MOUNT_RETRY_DELAYS_MS) {
      const id = this.cb.timers.setTimeout(() => {
        if (this.disposed) return;
        const promptId = this.cb.getCurrentPromptId();
        const entry = promptId ? getExternalLink(this.cb.getStore(), promptId) : null;
        if (!promptId || !entry || this.dismissedPromptIds.has(promptId)) {
          this.unmount();
          return;
        }
        if (this.hostEl && !this.hostEl.isConnected) {
          this.cb.mountBannerHost(this.hostEl);
        }
      }, delay);
      this.retryTimerIds.push(id);
    }
  }

  private clearRetries(): void {
    for (const id of this.retryTimerIds) {
      this.cb.timers.clearTimeout(id);
    }
    this.retryTimerIds = [];
  }
}

export interface ComposerShieldCallbacks {
  getStore: () => ExternalLinksStore;
  getCurrentPromptId: () => string | null;
  isLightTheme: () => boolean;
  mountShieldHost: (hostEl: HTMLElement) => boolean;
  unmountShieldHost: () => void;
  onCopyUrl: (url: string) => Promise<boolean>;
  onUnlock?: (promptId: string) => void;
  timers: DisposableTracker;
}

/**
 * High-visibility blocking amber overlay shield mounted directly over AI Studio's prompt
 * composer on `moved_out` chats (never on `continued_from` chats). Dismissible per tab
 * session via `× Unlock composer` so the user can intentionally type if desired.
 */
export class ExternalLinkComposerShield {
  private readonly cb: ComposerShieldCallbacks;
  private hostEl: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private dismissedPromptIds = new Set<string>();
  private retryTimerIds: number[] = [];
  private copiedTimerId = -1;
  private lastRenderedSig = '';
  private disposed = false;

  constructor(cb: ComposerShieldCallbacks) {
    this.cb = cb;
  }

  isDismissed(promptId: string): boolean {
    return this.dismissedPromptIds.has(promptId);
  }

  clearDismissal(promptId: string): void {
    this.dismissedPromptIds.delete(promptId);
  }

  sync(scheduleRetries = true): void {
    if (this.disposed) return;
    this.clearRetries();

    const promptId = this.cb.getCurrentPromptId();
    const entry = promptId ? getExternalLink(this.cb.getStore(), promptId) : null;

    if (
      !promptId ||
      !entry ||
      entry.direction !== 'moved_out' ||
      this.dismissedPromptIds.has(promptId)
    ) {
      this.unmount();
      return;
    }

    this.ensureHost();
    if (!this.hostEl || !this.shadow) return;

    const isLight = this.cb.isLightTheme();
    const sig = `${entry.promptId}|${entry.accountLabel}|${entry.targetUrl}|${entry.movedAtTurnCount ?? 0}|${isLight ? 1 : 0}`;
    if (this.lastRenderedSig !== sig) {
      this.renderShield(entry, isLight);
      this.lastRenderedSig = sig;
    }

    const mounted = this.cb.mountShieldHost(this.hostEl);
    if (!mounted && scheduleRetries) {
      this.scheduleMountRetries();
    }
  }

  unmount(): void {
    this.clearRetries();
    if (this.copiedTimerId !== -1) {
      this.cb.timers.clearTimeout(this.copiedTimerId);
      this.copiedTimerId = -1;
    }
    this.cb.unmountShieldHost();
    if (this.hostEl) {
      this.hostEl.remove();
    }
    this.lastRenderedSig = '';
  }

  dispose(): void {
    this.disposed = true;
    this.unmount();
    this.hostEl = null;
    this.shadow = null;
    this.dismissedPromptIds.clear();
  }

  getShadowRoot(): ShadowRoot | null {
    return this.shadow;
  }

  private ensureHost(): void {
    if (this.hostEl && this.shadow) return;
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = IN_CHAT_COMPOSER_SHIELD_SHADOW_CSS;
    shadow.appendChild(style);
    this.hostEl = host;
    this.shadow = shadow;
  }

  private renderShield(entry: ExternalContinuation, isLight: boolean): void {
    if (!this.shadow) return;

    const safeUrlRes = validateExternalUrl(entry.targetUrl);
    if (!safeUrlRes.ok) return;
    const safeTargetUrl = safeUrlRes.url;

    for (const child of Array.from(this.shadow.children)) {
      if (child.tagName !== 'STYLE') {
        child.remove();
      }
    }

    const linkEl = h(
      'a',
      {
        href: safeTargetUrl,
        target: '_blank',
        rel: 'noopener noreferrer',
        className: 'aispp-ext-shield-link',
        title: 'Right-click → Open link as [Profile]',
      },
      'Open link ↗'
    );

    const copyBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-ext-shield-btn',
        dataset: { action: 'copy-url' },
        title: `Copy ${safeTargetUrl}`,
        onClick: () => {
          void this.cb.onCopyUrl(safeTargetUrl).then((ok) => {
            if (!ok || this.disposed) return;
            copyBtn.textContent = 'Copied ✓';
            copyBtn.classList.add('is-copied');
            if (this.copiedTimerId !== -1) {
              this.cb.timers.clearTimeout(this.copiedTimerId);
            }
            this.copiedTimerId = this.cb.timers.setTimeout(() => {
              this.copiedTimerId = -1;
              copyBtn.textContent = 'Copy URL';
              copyBtn.classList.remove('is-copied');
            }, 1800);
          });
        },
      },
      'Copy URL'
    );

    const unlockBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-ext-shield-btn is-unlock',
        dataset: { action: 'unlock-composer' },
        title: 'Unlock composer for this tab session so you can keep typing here',
        'aria-label': 'Unlock prompt composer for this tab session',
        onClick: () => {
          this.dismissedPromptIds.add(entry.promptId);
          this.unmount();
          this.cb.onUnlock?.(entry.promptId);
        },
      },
      '× Unlock composer'
    );

    const shieldEl = h(
      'div',
      {
        className: 'aispp-ext-shield',
        role: 'alert',
        'aria-label': `Chat moved to ${entry.accountLabel}`,
        dataset: {
          theme: isLight ? 'light' : 'dark',
          promptId: entry.promptId,
        },
      },
      h(
        'div',
        { className: 'aispp-ext-shield-info' },
        h('span', { className: 'aispp-ext-shield-title' }, `↗ Chat moved to ${entry.accountLabel}`),
        entry.movedAtTurnCount
          ? h(
              'span',
              { className: 'aispp-ext-shield-meta' },
              `Marked at turn #${entry.movedAtTurnCount}`
            )
          : null
      ),
      h('div', { className: 'aispp-ext-shield-actions' }, linkEl, copyBtn, unlockBtn)
    );

    this.shadow.appendChild(shieldEl);
  }

  private scheduleMountRetries(): void {
    this.clearRetries();
    for (const delay of BANNER_MOUNT_RETRY_DELAYS_MS) {
      const id = this.cb.timers.setTimeout(() => {
        if (this.disposed) return;
        const promptId = this.cb.getCurrentPromptId();
        const entry = promptId ? getExternalLink(this.cb.getStore(), promptId) : null;
        if (
          !promptId ||
          !entry ||
          entry.direction !== 'moved_out' ||
          this.dismissedPromptIds.has(promptId)
        ) {
          this.unmount();
          return;
        }
        if (this.hostEl && !this.hostEl.isConnected) {
          this.cb.mountShieldHost(this.hostEl);
        }
      }, delay);
      this.retryTimerIds.push(id);
    }
  }

  private clearRetries(): void {
    for (const id of this.retryTimerIds) {
      this.cb.timers.clearTimeout(id);
    }
    this.retryTimerIds = [];
  }
}

export interface TurnDividerCallbacks {
  getStore: () => ExternalLinksStore;
  getCurrentPromptId: () => string | null;
  isLightTheme: () => boolean;
  mountDividerHost: (afterTurnNumber: number, hostEl: HTMLElement) => boolean;
  unmountDividerHost: () => void;
  timers: DisposableTracker;
}

/**
 * Subtle, non-intrusive inline horizontal divider rendered directly after turn
 * `#movedAtTurnCount` in the chat stream whenever a `moved_out` chat has a checkpoint.
 */
export class ExternalLinkTurnDivider {
  private readonly cb: TurnDividerCallbacks;
  private hostEl: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private retryTimerIds: number[] = [];
  private lastRenderedSig = '';
  private disposed = false;

  constructor(cb: TurnDividerCallbacks) {
    this.cb = cb;
  }

  sync(scheduleRetries = true): void {
    if (this.disposed) return;
    this.clearRetries();

    const promptId = this.cb.getCurrentPromptId();
    const entry = promptId ? getExternalLink(this.cb.getStore(), promptId) : null;
    const checkpoint =
      entry && entry.direction === 'moved_out' ? entry.movedAtTurnCount : undefined;

    if (!promptId || !entry || !checkpoint || checkpoint < 1) {
      this.unmount();
      return;
    }

    this.ensureHost();
    if (!this.hostEl || !this.shadow) return;

    const isLight = this.cb.isLightTheme();
    const sig = `${entry.promptId}|${entry.accountLabel}|${checkpoint}|${isLight ? 1 : 0}`;
    if (this.lastRenderedSig !== sig) {
      this.renderDivider(entry.accountLabel, checkpoint, isLight);
      this.lastRenderedSig = sig;
    }

    const mounted = this.cb.mountDividerHost(checkpoint, this.hostEl);
    if (!mounted && scheduleRetries) {
      this.scheduleMountRetries();
    }
  }

  unmount(): void {
    this.clearRetries();
    this.cb.unmountDividerHost();
    if (this.hostEl) {
      this.hostEl.remove();
    }
    this.lastRenderedSig = '';
  }

  dispose(): void {
    this.disposed = true;
    this.unmount();
    this.hostEl = null;
    this.shadow = null;
  }

  getShadowRoot(): ShadowRoot | null {
    return this.shadow;
  }

  private ensureHost(): void {
    if (this.hostEl && this.shadow) return;
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = IN_CHAT_TURN_DIVIDER_SHADOW_CSS;
    shadow.appendChild(style);
    this.hostEl = host;
    this.shadow = shadow;
  }

  private renderDivider(
    accountLabel: string,
    movedAtTurnCount: number,
    isLight: boolean
  ): void {
    if (!this.shadow) return;

    for (const child of Array.from(this.shadow.children)) {
      if (child.tagName !== 'STYLE') {
        child.remove();
      }
    }

    const text = `↗ Moved to ${accountLabel} (turn #${movedAtTurnCount})`;
    const dividerEl = h(
      'div',
      {
        className: 'aispp-ext-turn-divider',
        role: 'separator',
        'aria-label': text,
        dataset: {
          theme: isLight ? 'light' : 'dark',
          turnCheckpoint: String(movedAtTurnCount),
        },
      },
      h('span', { className: 'aispp-ext-turn-divider-line', 'aria-hidden': 'true' }),
      h('span', { className: 'aispp-ext-turn-divider-pill' }, text),
      h('span', { className: 'aispp-ext-turn-divider-line', 'aria-hidden': 'true' })
    );

    this.shadow.appendChild(dividerEl);
  }

  private scheduleMountRetries(): void {
    this.clearRetries();
    for (const delay of BANNER_MOUNT_RETRY_DELAYS_MS) {
      const id = this.cb.timers.setTimeout(() => {
        if (this.disposed) return;
        const promptId = this.cb.getCurrentPromptId();
        const entry = promptId ? getExternalLink(this.cb.getStore(), promptId) : null;
        const checkpoint =
          entry && entry.direction === 'moved_out' ? entry.movedAtTurnCount : undefined;
        if (!promptId || !entry || !checkpoint || checkpoint < 1) {
          this.unmount();
          return;
        }
        if (this.hostEl) {
          this.cb.mountDividerHost(checkpoint, this.hostEl);
        }
      }, delay);
      this.retryTimerIds.push(id);
    }
  }

  private clearRetries(): void {
    for (const id of this.retryTimerIds) {
      this.cb.timers.clearTimeout(id);
    }
    this.retryTimerIds = [];
  }
}

export interface LibraryExternalLinkPopoverCallbacks {
  getStore: () => ExternalLinksStore;
  onCopyUrl: (url: string) => Promise<boolean>;
  onEdit: (promptId: string, title?: string) => void;
  mountFloatingPanel: (id: string, el: HTMLElement) => void;
  unmountFloatingPanel: (id: string) => void;
  timers: DisposableTracker;
}

/**
 * Lightweight viewport-clamped popover shown when clicking an external continuation chip
 * in a `/library` row metadata line.
 */
export class LibraryExternalLinkPopover {
  private readonly cb: LibraryExternalLinkPopoverCallbacks;
  private popoverEl: HTMLDivElement | null = null;
  private anchorEl: HTMLElement | null = null;
  private anchorRect: AnchorRectLike | null = null;
  private activePromptId: string | null = null;
  private activeTitle = '';
  private unbindDismiss: Array<() => void> = [];
  private copiedTimerId = -1;

  constructor(cb: LibraryExternalLinkPopoverCallbacks) {
    this.cb = cb;
  }

  isOpen(): boolean {
    return this.popoverEl !== null;
  }

  toggle(anchorEl: HTMLElement, promptId: string, title?: string): boolean {
    if (this.popoverEl && this.activePromptId === promptId) {
      this.close();
      return false;
    }
    this.close();

    const entry = getExternalLink(this.cb.getStore(), promptId);
    if (!entry) return false;

    this.anchorEl = anchorEl;
    this.anchorRect = anchorEl.getBoundingClientRect();
    this.activePromptId = promptId;
    this.activeTitle = title ?? '';

    this.renderAndMount(entry);
    this.bindDismissListeners();
    return true;
  }

  refresh(): void {
    if (!this.popoverEl || !this.activePromptId) return;
    if (this.anchorEl && !this.anchorEl.isConnected) {
      this.close();
      return;
    }
    const entry = getExternalLink(this.cb.getStore(), this.activePromptId);
    if (!entry) {
      this.close();
      return;
    }
    this.renderAndMount(entry);
  }

  close(): void {
    for (const unbind of this.unbindDismiss) unbind();
    this.unbindDismiss = [];
    if (this.copiedTimerId !== -1) {
      this.cb.timers.clearTimeout(this.copiedTimerId);
      this.copiedTimerId = -1;
    }
    if (this.popoverEl) {
      this.cb.unmountFloatingPanel(LIBRARY_EXTERNAL_POPOVER_ID);
      this.popoverEl = null;
    }
    this.anchorEl = null;
    this.anchorRect = null;
    this.activePromptId = null;
    this.activeTitle = '';
  }

  private renderAndMount(entry: ExternalContinuation): void {
    const safeUrlRes = validateExternalUrl(entry.targetUrl);
    if (!safeUrlRes.ok) {
      this.close();
      return;
    }
    const safeTargetUrl = safeUrlRes.url;
    const isContinued = entry.direction === 'continued_from';
    const badgeText = formatExternalDirectionLabel(entry.direction, entry.accountLabel);

    const copyBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        onClick: () => {
          void this.cb.onCopyUrl(safeTargetUrl).then((ok) => {
            if (!ok || !this.popoverEl) return;
            copyBtn.textContent = 'Copied ✓';
            copyBtn.classList.add('is-copied');
            if (this.copiedTimerId !== -1) {
              this.cb.timers.clearTimeout(this.copiedTimerId);
            }
            this.copiedTimerId = this.cb.timers.setTimeout(() => {
              this.copiedTimerId = -1;
              copyBtn.textContent = 'Copy URL';
              copyBtn.classList.remove('is-copied');
            }, 1800);
          });
        },
      },
      'Copy URL'
    );

    const editBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        onClick: () => {
          const pid = entry.promptId;
          const title = this.activeTitle;
          this.close();
          this.cb.onEdit(pid, title);
        },
      },
      'Edit…'
    );

    const pop = h(
      'div',
      {
        className: `aispp-ext-popover${isContinued ? ' is-continued-from' : ' is-moved-out'}`,
        role: 'dialog',
        'aria-label': 'External chat continuation link',
        dataset: { externalPopoverPromptId: entry.promptId },
      },
      h(
        'div',
        { className: 'aispp-ext-pop-head' },
        h(
          'span',
          {
            className: `aispp-ext-pop-badge${isContinued ? ' is-continued-from' : ' is-moved-out'}`,
          },
          badgeText
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-icon-btn aispp-ext-pop-close',
            title: 'Close',
            'aria-label': 'Close popover',
            onClick: () => this.close(),
          },
          '✕'
        )
      ),
      entry.note
        ? h('div', { className: 'aispp-ext-pop-note' }, entry.note)
        : null,
      h(
        'div',
        { className: 'aispp-ext-pop-link-row' },
        h(
          'a',
          {
            href: safeTargetUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            className: `aispp-ext-pop-link${isContinued ? ' is-continued-from' : ' is-moved-out'}`,
            title: 'Right-click → Open link as [Profile]',
          },
          'Open chat link ↗'
        ),
        h(
          'span',
          { className: 'aispp-ext-pop-url', title: safeTargetUrl },
          safeTargetUrl
        )
      ),
      h(
        'div',
        { className: 'aispp-ext-pop-hint' },
        'Right-click → Open as profile'
      ),
      h('div', { className: 'aispp-ext-pop-actions' }, copyBtn, editBtn)
    );

    this.popoverEl = pop;
    this.cb.mountFloatingPanel(LIBRARY_EXTERNAL_POPOVER_ID, pop);
    this.reposition();
  }

  private reposition(): void {
    if (!this.popoverEl) return;
    const rect =
      this.anchorEl && this.anchorEl.isConnected && typeof this.anchorEl.getBoundingClientRect === 'function'
        ? this.anchorEl.getBoundingClientRect()
        : this.anchorRect;
    if (!rect) return;
    const viewport = getViewportSize();
    const measuredW = this.popoverEl.offsetWidth || 310;
    const measuredH = this.popoverEl.offsetHeight || 170;
    const pos = computeTagPopoverPosition(
      rect,
      { width: measuredW, height: measuredH },
      viewport,
      'left'
    );
    this.popoverEl.style.left = `${pos.left}px`;
    this.popoverEl.style.top = `${pos.top}px`;
  }

  private bindDismissListeners(): void {
    const onPointerDown = (e: Event): void => {
      if (!this.popoverEl) return;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      const target = e.target as Node | null;
      if (path.includes(this.popoverEl) || (target && this.popoverEl.contains(target))) return;
      if (this.anchorEl && (path.includes(this.anchorEl) || (target && this.anchorEl.contains(target)))) {
        return;
      }
      this.close();
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    };

    const onScroll = (): void => {
      this.reposition();
    };

    const unbindResize = listenViewportResize(() => this.reposition(), this.cb.timers);
    this.unbindDismiss = [
      this.cb.timers.addEventListener(document, 'pointerdown', onPointerDown, true),
      this.cb.timers.addEventListener(window, 'keydown', onKeyDown, true),
      this.cb.timers.addEventListener(window, 'scroll', onScroll, true),
      unbindResize,
    ];
  }
}
