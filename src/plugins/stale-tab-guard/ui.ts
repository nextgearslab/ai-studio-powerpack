import type { DisposableTracker, ShadowUiHost } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import { formatStaleSummary, type StaleEvaluation } from './state';

export const STALE_TAB_GUARD_CSS = `
.aispp-stg-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483638;
  background: rgba(11, 12, 16, 0.8);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  overscroll-behavior: contain;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.aispp-stg-card {
  width: min(520px, 94vw);
  background: #1b1c22;
  color: var(--aispp-text, #e8eaed);
  border: 1.5px solid rgba(242, 139, 130, 0.72);
  border-top: 4px solid #ea4335;
  border-radius: 16px;
  padding: 22px 24px 20px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.78), 0 0 0 1px rgba(253, 214, 99, 0.14);
  display: flex;
  flex-direction: column;
  gap: 14px;
  font-family: var(--aispp-font, system-ui, sans-serif);
  transition: transform 0.14s ease, box-shadow 0.14s ease, border-color 0.14s ease;
}

.aispp-stg-card.is-flashing {
  border-color: #fdd663;
  box-shadow: 0 0 0 4px rgba(234, 67, 53, 0.45), 0 24px 64px rgba(0, 0, 0, 0.82);
  transform: scale(1.012);
}

.aispp-stg-title {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.3;
  color: #fce8e6;
  display: flex;
  align-items: center;
  gap: 8px;
}

.aispp-stg-proof {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(253, 214, 99, 0.1);
  border: 1px solid rgba(253, 214, 99, 0.35);
  color: #fef3c7;
  font-size: 13px;
  line-height: 1.45;
  font-weight: 500;
}

.aispp-stg-warning {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: #f8c4bf;
}

.aispp-stg-blocked-badge {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  background: rgba(234, 67, 53, 0.2);
  border: 1px solid rgba(242, 139, 130, 0.55);
  color: #fce8e6;
  font-size: 12px;
  font-weight: 600;
}

.aispp-stg-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 2px;
}

.aispp-stg-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 9px;
  padding: 9px 14px;
  font-family: var(--aispp-font, system-ui, sans-serif);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  border: 1px solid #484c56;
  background: #2b2d35;
  color: #e8eaed;
  transition: background 0.14s ease, border-color 0.14s ease, transform 0.1s ease;
}

.aispp-stg-btn:hover {
  background: #373a45;
  border-color: #6b7280;
}

.aispp-stg-btn:focus-visible {
  outline: 2px solid var(--aispp-accent, #8ab4f8);
  outline-offset: 2px;
}

.aispp-stg-btn-primary {
  background: #1a73e8;
  border-color: #1a73e8;
  color: #ffffff;
}

.aispp-stg-btn-primary:hover {
  background: #2b7de9;
  border-color: #2b7de9;
}

.aispp-stg-btn-danger {
  background: #c5221f;
  border-color: #ea4335;
  color: #ffffff;
}

.aispp-stg-btn-danger:hover {
  background: #d93025;
}

.aispp-stg-btn-ghost {
  background: transparent;
  border-color: rgba(255, 255, 255, 0.16);
  color: #bdc1c6;
  font-size: 12px;
  padding: 6px 10px;
}

.aispp-stg-btn-ghost:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #ffffff;
}

.aispp-stg-escape {
  margin-top: 4px;
  padding-top: 12px;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.aispp-stg-confirm-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(197, 34, 31, 0.18);
  border: 1px solid rgba(242, 139, 130, 0.55);
}

.aispp-stg-confirm-text {
  font-size: 12.5px;
  font-weight: 600;
  color: #fce8e6;
}

.aispp-stg-confirm-btns {
  display: flex;
  align-items: center;
  gap: 6px;
}

/* Collapsed Peek Read-Only Top Banner */
.aispp-stg-banner {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 2147483638;
  background: linear-gradient(90deg, #7f1d1d, #991b1b, #7f1d1d);
  border-bottom: 1.5px solid #f28b82;
  color: #ffffff;
  padding: 8px 16px;
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.55);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-family: var(--aispp-font, system-ui, sans-serif);
  transition: background 0.14s ease, box-shadow 0.14s ease;
}

.aispp-stg-banner.is-flashing {
  background: linear-gradient(90deg, #b91c1c, #dc2626, #b91c1c);
  box-shadow: 0 0 0 3px rgba(253, 214, 99, 0.7), 0 8px 28px rgba(0, 0, 0, 0.65);
}

.aispp-stg-banner-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 13px;
  font-weight: 700;
}

.aispp-stg-banner-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.aispp-stg-banner .aispp-stg-btn {
  padding: 5px 10px;
  font-size: 12px;
}

/* Live Duplicate-Tab Caution Strip (Non-Blocking) */
.aispp-stg-dup-strip {
  position: fixed;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483632;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(34, 29, 18, 0.94);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid rgba(253, 214, 99, 0.55);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
  color: #fef3c7;
  font-family: var(--aispp-font, system-ui, sans-serif);
  font-size: 12px;
  font-weight: 500;
  max-width: min(92vw, 540px);
}

.aispp-stg-dup-close {
  background: transparent;
  border: none;
  color: #fdd663;
  cursor: pointer;
  font-size: 15px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 6px;
}

.aispp-stg-dup-close:hover {
  background: rgba(253, 214, 99, 0.16);
  color: #ffffff;
}

.aispp-stg-dup-close:focus-visible {
  outline: 2px solid var(--aispp-accent, #8ab4f8);
  outline-offset: 2px;
}
`;

export interface StaleLockRenderState {
  evaluation: StaleEvaluation;
  currentDomTurnCount: number;
  blockedNetCount: number;
  unsentPromptText: string;
  myTabId?: string;
}

export interface StaleTabGuardUiHandlers {
  onReload: () => void;
  onConfirmUnlock: () => void;
  onDismissDuplicate: () => void;
}

type LockViewMode = 'hidden' | 'shield' | 'peek';

export class StaleTabGuardUi {
  private readonly ui: ShadowUiHost;
  private readonly timers: DisposableTracker;
  private readonly handlers: StaleTabGuardUiHandlers;

  private mode: LockViewMode = 'hidden';
  private unlockConfirmArmed = false;
  private copyFeedbackActive = false;
  private copyResetTimerId = -1;
  private flashTimerId = -1;

  private lastState: StaleLockRenderState | null = null;
  private shieldEl: HTMLDivElement | null = null;
  private shieldCardEl: HTMLDivElement | null = null;
  private peekBannerEl: HTMLDivElement | null = null;
  private dupStripEl: HTMLDivElement | null = null;

  constructor(opts: {
    ui: ShadowUiHost;
    timers: DisposableTracker;
    handlers: StaleTabGuardUiHandlers;
  }) {
    this.ui = opts.ui;
    this.timers = opts.timers;
    this.handlers = opts.handlers;
    this.ui.addStyleSheet('stale-tab-guard', STALE_TAB_GUARD_CSS);
  }

  getMode(): LockViewMode {
    return this.mode;
  }

  showLock(state: StaleLockRenderState, opts: { preservePeek?: boolean } = {}): void {
    this.lastState = state;
    this.hideDuplicateStrip();

    const nextMode: LockViewMode =
      opts.preservePeek && this.mode === 'peek' ? 'peek' : 'shield';
    if (nextMode !== this.mode) {
      this.unlockConfirmArmed = false;
    }
    this.mode = nextMode;
    this.renderLockView();
  }

  updateBlockedCount(blockedNetCount: number, unsentPromptText?: string): void {
    if (!this.lastState || this.mode === 'hidden') return;
    this.lastState = {
      ...this.lastState,
      blockedNetCount,
      ...(unsentPromptText !== undefined ? { unsentPromptText } : {}),
    };
    this.renderLockView();
    this.flashBlocked();
  }

  hideLock(): void {
    this.mode = 'hidden';
    this.unlockConfirmArmed = false;
    this.copyFeedbackActive = false;
    this.lastState = null;
    if (this.copyResetTimerId !== -1) {
      this.timers.clearTimeout(this.copyResetTimerId);
      this.copyResetTimerId = -1;
    }
    if (this.flashTimerId !== -1) {
      this.timers.clearTimeout(this.flashTimerId);
      this.flashTimerId = -1;
    }
    if (this.shieldEl) {
      this.ui.unmountFloatingPanel('shield');
      this.shieldEl = null;
      this.shieldCardEl = null;
    }
    if (this.peekBannerEl) {
      this.ui.unmountFloatingPanel('peek-banner');
      this.peekBannerEl = null;
    }
  }

  showDuplicateStrip(): void {
    if (this.mode !== 'hidden') {
      this.hideDuplicateStrip();
      return;
    }
    if (this.dupStripEl) return;

    const strip = h(
      'div',
      {
        className: 'aispp-stg-dup-strip',
        role: 'status',
        'aria-live': 'polite',
        dataset: { aisppStg: 'dup-strip' },
      },
      h('span', {}, '⚠️ Open in another tab too — edits there will lock this tab'),
      h(
        'button',
        {
          type: 'button',
          className: 'aispp-stg-dup-close',
          title: 'Dismiss warning',
          'aria-label': 'Dismiss duplicate tab warning',
          onClick: () => {
            this.hideDuplicateStrip();
            this.handlers.onDismissDuplicate();
          },
        },
        '×'
      )
    );

    this.dupStripEl = strip;
    this.ui.mountFloatingPanel('dup-strip', strip);
  }

  hideDuplicateStrip(): void {
    if (!this.dupStripEl) return;
    this.ui.unmountFloatingPanel('dup-strip');
    this.dupStripEl = null;
  }

  flashBlocked(): void {
    const target = this.mode === 'shield' ? this.shieldCardEl : this.peekBannerEl;
    if (!target) return;

    target.classList.remove('is-flashing');
    // Trigger reflow-free flash via next frame or direct re-add
    target.classList.add('is-flashing');

    if (this.flashTimerId !== -1) {
      this.timers.clearTimeout(this.flashTimerId);
    }
    this.flashTimerId = this.timers.setTimeout(() => {
      this.flashTimerId = -1;
      target.classList.remove('is-flashing');
    }, 450);
  }

  dispose(): void {
    this.hideLock();
    this.hideDuplicateStrip();
    this.ui.removeStyleSheet('stale-tab-guard');
  }

  private renderLockView(): void {
    if (!this.lastState || this.mode === 'hidden') return;

    if (this.mode === 'shield') {
      if (this.peekBannerEl) {
        this.ui.unmountFloatingPanel('peek-banner');
        this.peekBannerEl = null;
      }
      this.renderShieldOverlay(this.lastState);
    } else if (this.mode === 'peek') {
      if (this.shieldEl) {
        this.ui.unmountFloatingPanel('shield');
        this.shieldEl = null;
        this.shieldCardEl = null;
      }
      this.renderPeekBanner(this.lastState);
    }
  }

  private renderShieldOverlay(state: StaleLockRenderState): void {
    const summaryText = formatStaleSummary(
      state.evaluation,
      state.currentDomTurnCount,
      Date.now(),
      state.myTabId
    );
    const hasUnsent = state.unsentPromptText.trim().length > 0;

    const actionsChildren = [
      h(
        'button',
        {
          type: 'button',
          className: 'aispp-stg-btn aispp-stg-btn-primary',
          dataset: { aisppStgAction: 'reload' },
          onClick: () => this.handlers.onReload(),
        },
        '🔄 Reload Latest Version'
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'aispp-stg-btn',
          dataset: { aisppStgAction: 'peek' },
          onClick: () => {
            this.mode = 'peek';
            this.unlockConfirmArmed = false;
            this.renderLockView();
          },
        },
        '👁 Peek Read-Only (Keep Locked)'
      ),
      hasUnsent
        ? h(
            'button',
            {
              type: 'button',
              className: 'aispp-stg-btn',
              dataset: { aisppStgAction: 'copy-unsent' },
              onClick: () => {
                void this.copyUnsentText(state.unsentPromptText);
              },
            },
            this.copyFeedbackActive ? '✅ Copied!' : '📋 Copy Unsent Text'
          )
        : null,
    ];

    const escapeHatch = this.unlockConfirmArmed
      ? h(
          'div',
          { className: 'aispp-stg-confirm-row', dataset: { aisppStg: 'unlock-confirm' } },
          h(
            'span',
            { className: 'aispp-stg-confirm-text' },
            'Are you sure? This can overwrite newer history.'
          ),
          h(
            'div',
            { className: 'aispp-stg-confirm-btns' },
            h(
              'button',
              {
                type: 'button',
                className: 'aispp-stg-btn aispp-stg-btn-danger',
                dataset: { aisppStgAction: 'confirm-unlock' },
                onClick: () => {
                  this.handlers.onConfirmUnlock();
                },
              },
              'Confirm Unlock'
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'aispp-stg-btn',
                dataset: { aisppStgAction: 'cancel-unlock' },
                onClick: () => {
                  this.unlockConfirmArmed = false;
                  this.renderLockView();
                },
              },
              'Cancel'
            )
          )
        )
      : h(
          'div',
          {},
          h(
            'button',
            {
              type: 'button',
              className: 'aispp-stg-btn aispp-stg-btn-ghost',
              dataset: { aisppStgAction: 'unlock-anyway' },
              onClick: () => {
                this.unlockConfirmArmed = true;
                this.renderLockView();
              },
            },
            'Unlock Anyway'
          )
        );

    const card = h(
      'div',
      {
        className: 'aispp-stg-card',
        role: 'alertdialog',
        'aria-modal': 'true',
        'aria-labelledby': 'aispp-stg-title',
        'aria-describedby': 'aispp-stg-desc',
        dataset: { aisppStg: 'shield-card' },
      },
      h(
        'h2',
        { id: 'aispp-stg-title', className: 'aispp-stg-title' },
        '🛑 Stale Tab Locked — Overwrite Prevented'
      ),
      h('p', { id: 'aispp-stg-desc', className: 'aispp-stg-proof' }, summaryText),
      h(
        'p',
        { className: 'aispp-stg-warning' },
        'Sending or saving from this tab would permanently erase your newer chat history on Google Drive.'
      ),
      state.blockedNetCount > 0
        ? h(
            'div',
            { className: 'aispp-stg-blocked-badge', dataset: { aisppStg: 'blocked-badge' } },
            `🛡️ Blocked ${state.blockedNetCount} background overwrite request(s)`
          )
        : null,
      h('div', { className: 'aispp-stg-actions' }, actionsChildren),
      h('div', { className: 'aispp-stg-escape' }, escapeHatch)
    );

    if (!this.shieldEl) {
      this.shieldEl = h(
        'div',
        {
          className: 'aispp-stg-overlay',
          dataset: { aisppStg: 'shield-overlay' },
        },
        card
      );
      this.shieldCardEl = card;
      this.ui.mountFloatingPanel('shield', this.shieldEl);
    } else {
      clearChildren(this.shieldEl);
      this.shieldEl.appendChild(card);
      this.shieldCardEl = card;
    }
  }

  private renderPeekBanner(state: StaleLockRenderState): void {
    const content = [
      h(
        'div',
        { className: 'aispp-stg-banner-left' },
        h('span', {}, '🛑 STALE TAB — Read-Only Mode (Sending & Autosave Blocked)'),
        state.blockedNetCount > 0
          ? h(
              'span',
              { className: 'aispp-stg-blocked-badge', dataset: { aisppStg: 'blocked-badge' } },
              `🛡️ Blocked ${state.blockedNetCount} overwrite attempt(s)`
            )
          : null
      ),
      h(
        'div',
        { className: 'aispp-stg-banner-actions' },
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-stg-btn aispp-stg-btn-primary',
            dataset: { aisppStgAction: 'reload' },
            onClick: () => this.handlers.onReload(),
          },
          '🔄 Reload Latest'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-stg-btn',
            dataset: { aisppStgAction: 'show-shield' },
            onClick: () => {
              this.mode = 'shield';
              this.renderLockView();
            },
          },
          'Show Shield'
        )
      ),
    ];

    if (!this.peekBannerEl) {
      this.peekBannerEl = h(
        'div',
        {
          className: 'aispp-stg-banner',
          role: 'alert',
          dataset: { aisppStg: 'peek-banner' },
        },
        content
      );
      this.ui.mountFloatingPanel('peek-banner', this.peekBannerEl);
    } else {
      clearChildren(this.peekBannerEl);
      for (const node of content) {
        this.peekBannerEl.appendChild(node);
      }
    }
  }

  private async copyUnsentText(text: string): Promise<void> {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      }
      this.copyFeedbackActive = true;
      this.renderLockView();
      if (this.copyResetTimerId !== -1) {
        this.timers.clearTimeout(this.copyResetTimerId);
      }
      this.copyResetTimerId = this.timers.setTimeout(() => {
        this.copyResetTimerId = -1;
        this.copyFeedbackActive = false;
        if (this.mode === 'shield') {
          this.renderLockView();
        }
      }, 2200);
    } catch {
      this.ui.toast('Could not copy unsent prompt text to clipboard.', {
        level: 'warn',
        durationMs: 3000,
      });
    }
  }
}
