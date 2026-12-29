import { clearChildren, h } from '../../core/ui/dom';
import type { LineageStore } from '../handoff-workflow/lineage';
import {
  buildPromptHref,
  findMatchingPinForChat,
  getPinDisplayLabel,
  isPinActiveForChat,
  resolvePinTarget,
  type PinnedChat,
} from './pins';

export const REAL_LINKS_PINS_CSS = `
dialog.aispp-pins-dialog {
  width: min(560px, 94vw);
  max-height: min(84dvh, 680px);
  background: var(--aispp-bg);
  border: 1px solid var(--aispp-border);
  border-radius: 14px;
  box-shadow: 0 22px 58px rgba(0, 0, 0, 0.72);
  display: none;
  flex-direction: column;
  overflow: hidden;
}

dialog.aispp-pins-dialog[open] {
  display: flex;
}

.aispp-pins-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
}

.aispp-pins-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
}

.aispp-pins-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.aispp-pins-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 12px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.aispp-pins-empty {
  padding: 24px 16px;
  text-align: center;
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
  border-radius: 11px;
  font-size: 12.5px;
  color: var(--aispp-muted);
  line-height: 1.5;
}

.aispp-pins-card {
  background: var(--aispp-surface);
  border: 1px solid #303238;
  border-radius: 11px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.aispp-pins-card.is-current {
  border-color: rgba(138, 180, 248, 0.55);
}

.aispp-pins-row-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.aispp-pins-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.aispp-pins-name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.aispp-pins-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--aispp-text);
  word-break: break-word;
}

.aispp-pins-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: rgba(138, 180, 248, 0.16);
  border: 1px solid rgba(138, 180, 248, 0.42);
  color: var(--aispp-accent);
}

.aispp-pins-badge.is-fixed {
  background: rgba(154, 160, 166, 0.14);
  border-color: rgba(154, 160, 166, 0.38);
  color: var(--aispp-muted);
}

.aispp-pins-sub {
  font-size: 11px;
  color: var(--aispp-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-pins-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.aispp-pins-btn-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.aispp-pins-link-btn {
  text-decoration: none;
}

.aispp-pins-follow-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--aispp-muted);
  cursor: pointer;
  user-select: none;
}

.aispp-pins-rename-form {
  display: flex;
  align-items: center;
  gap: 6px;
}

.aispp-pins-rename-input {
  flex: 1;
  min-width: 0;
}

.aispp-pins-foot {
  flex-shrink: 0;
  padding: 9px 16px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
  font-size: 11px;
  color: var(--aispp-muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
`;

export interface PinsManagerCallbacks {
  getPins: () => PinnedChat[];
  getLineageStore: () => LineageStore | null;
  getCurrentChatId: () => string | null;
  onTogglePinCurrent: () => Promise<void>;
  onRenamePin: (id: string, customLabel: string) => Promise<void>;
  onToggleFollowLineage: (id: string, nextValue: boolean) => Promise<void>;
  onUnpin: (id: string) => Promise<void>;
  onRefreshLineage?: () => Promise<void>;
}

export class PinsManagerDialog {
  private readonly cb: PinsManagerCallbacks;
  private readonly dialogEl: HTMLDialogElement;
  private readonly bodyEl: HTMLDivElement;
  private readonly pinCurrentBtn: HTMLButtonElement;
  private readonly countEl: HTMLSpanElement;
  private editingPinId: string | null = null;
  private editingDraft = '';

  constructor(cb: PinsManagerCallbacks) {
    this.cb = cb;

    this.pinCurrentBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-btn-primary',
        onClick: () => {
          void this.cb.onTogglePinCurrent();
        },
      },
      '📌 Pin Current Chat'
    );

    const closeBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-icon-btn',
        'aria-label': 'Close Pinned Chats',
        onClick: () => this.close(),
      },
      '✕'
    );

    const head = h(
      'div',
      { className: 'aispp-pins-head' },
      h(
        'h2',
        { className: 'aispp-pins-title' },
        h('span', { 'aria-hidden': 'true' }, '📌'),
        h('span', {}, 'Pinned Chats')
      ),
      h('div', { className: 'aispp-pins-head-actions' }, this.pinCurrentBtn, closeBtn)
    );

    this.bodyEl = h('div', { className: 'aispp-pins-body' });
    this.countEl = h('span', {}, '0 pinned');

    const foot = h(
      'div',
      { className: 'aispp-pins-foot' },
      h('span', {}, 'Tip: Press Alt+K and type a pin name to jump instantly.'),
      this.countEl
    );

    this.dialogEl = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-pins-dialog',
        'aria-label': 'Pinned Chats',
        closedby: 'any',
      },
      head,
      this.bodyEl,
      foot
    );

    this.dialogEl.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
    });

    // Light-dismiss fallback for browsers without closedby="any"
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = this.dialogEl.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      this.dialogEl.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e);
      });
      this.dialogEl.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e)) {
          this.close();
        }
      });
    }
  }

  getDialog(): HTMLDialogElement {
    return this.dialogEl;
  }

  isOpen(): boolean {
    return this.dialogEl.open;
  }

  async open(): Promise<void> {
    this.editingPinId = null;
    this.editingDraft = '';
    if (this.cb.onRefreshLineage) {
      await this.cb.onRefreshLineage();
    }
    this.render();
    if (!this.dialogEl.open) {
      if (typeof this.dialogEl.showModal === 'function') {
        this.dialogEl.showModal();
      } else {
        this.dialogEl.setAttribute('open', '');
      }
    }
  }

  close(): void {
    this.editingPinId = null;
    this.editingDraft = '';
    if (this.dialogEl.open) {
      if (typeof this.dialogEl.close === 'function') {
        this.dialogEl.close();
      } else {
        this.dialogEl.removeAttribute('open');
      }
    }
  }

  render(): void {
    const pins = this.cb.getPins();
    const lineageStore = this.cb.getLineageStore();
    const currentChatId = this.cb.getCurrentChatId();

    const matchedCurrentPin = findMatchingPinForChat(pins, currentChatId, lineageStore);
    const currentlyPinned = matchedCurrentPin !== null;
    const pinnedViaLineage = Boolean(matchedCurrentPin && matchedCurrentPin.id !== currentChatId);
    this.pinCurrentBtn.disabled = !currentChatId;
    this.pinCurrentBtn.textContent = !currentlyPinned
      ? '📌 Pin Current Chat'
      : pinnedViaLineage
        ? 'Unpin Current (Lineage)'
        : 'Unpin Current Chat';
    this.pinCurrentBtn.title = currentChatId
      ? !currentlyPinned
        ? 'Pin current chat'
        : pinnedViaLineage
          ? 'Current chat belongs to an already-pinned lineage — click to unpin'
          : 'Remove current chat from pinned list'
      : 'Open a saved chat to pin it';

    this.countEl.textContent = `${pins.length} pinned`;
    clearChildren(this.bodyEl);

    if (pins.length === 0) {
      this.bodyEl.appendChild(
        h(
          'div',
          { className: 'aispp-pins-empty' },
          'No pinned chats yet. Open any saved AI Studio chat and click "Pin Current Chat" (or run "Pin Current Chat" from Alt+K) to keep your active projects one keystroke away.'
        )
      );
      return;
    }

    for (const pin of pins) {
      const resolved = resolvePinTarget(pin, lineageStore);
      const displayLabel = getPinDisplayLabel(pin, resolved);
      const isCurrent = isPinActiveForChat(pin, resolved, currentChatId);

      const isEditing = this.editingPinId === pin.id;

      const card = h('div', {
        className: `aispp-pins-card${isCurrent ? ' is-current' : ''}`,
      });

      if (isEditing) {
        const renameInput = h('input', {
          type: 'text',
          className: 'aispp-input aispp-pins-rename-input',
          value: this.editingDraft,
          placeholder: pin.title || pin.id,
          'aria-label': 'Custom pin label',
          onInput: (e: Event) => {
            this.editingDraft = (e.target as HTMLInputElement).value;
          },
          onKeydown: (e: KeyboardEvent) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              const labelToSave = this.editingDraft;
              this.editingPinId = null;
              void this.cb.onRenamePin(pin.id, labelToSave);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              this.editingPinId = null;
              this.render();
            }
          },
        });

        const saveBtn = h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-sm aispp-btn-primary',
            onClick: () => {
              const labelToSave = this.editingDraft;
              this.editingPinId = null;
              void this.cb.onRenamePin(pin.id, labelToSave);
            },
          },
          'Save'
        );

        const cancelBtn = h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-sm',
            onClick: () => {
              this.editingPinId = null;
              this.render();
            },
          },
          'Cancel'
        );

        card.appendChild(
          h('div', { className: 'aispp-pins-rename-form' }, renameInput, saveBtn, cancelBtn)
        );
        this.bodyEl.appendChild(card);
        continue;
      }

      const badges: HTMLElement[] = [];
      if (resolved.inLineage) {
        if (pin.followLineage !== false) {
          badges.push(
            h(
              'span',
              {
                className: 'aispp-pins-badge',
                title: `Auto-following latest chat in this lineage (${resolved.targetTitle})`,
              },
              `Tracking latest · #${resolved.targetStepNumber} of ${resolved.chainLength}`
            )
          );
        } else {
          badges.push(
            h(
              'span',
              {
                className: 'aispp-pins-badge is-fixed',
                title: `Pinned specifically to chat #${resolved.pinStepNumber} of ${resolved.chainLength}`,
              },
              `Fixed to #${resolved.pinStepNumber} of ${resolved.chainLength}`
            )
          );
        }
      }

      let subText = '';
      if (resolved.inLineage && pin.followLineage !== false) {
        if (pin.customLabel) {
          subText = resolved.movedToChild
            ? `Latest: ${resolved.targetTitle} · Original: #${resolved.pinStepNumber} (${pin.title})`
            : `Latest: ${resolved.targetTitle}`;
        } else if (resolved.movedToChild) {
          subText = `Originally pinned: #${resolved.pinStepNumber} (${pin.title})`;
        }
      } else if (resolved.inLineage && pin.followLineage === false) {
        if (resolved.latestPromptId !== pin.id) {
          subText = `Latest in chain: ${resolved.latestTitle}`;
        } else if (pin.customLabel) {
          subText = pin.title;
        }
      } else if (pin.customLabel) {
        subText = pin.title;
      }

      const topRow = h(
        'div',
        { className: 'aispp-pins-row-top' },
        h(
          'div',
          { className: 'aispp-pins-info' },
          h(
            'div',
            { className: 'aispp-pins-name-row' },
            h('span', { className: 'aispp-pins-name' }, displayLabel),
            ...badges
          ),
          subText ? h('div', { className: 'aispp-pins-sub', title: subText }, subText) : null
        )
      );

      const openLatestLink = h(
        'a',
        {
          href: buildPromptHref(resolved.targetId),
          className: 'aispp-btn aispp-btn-sm aispp-btn-primary aispp-pins-link-btn',
          onClick: (e: MouseEvent) => {
            if (e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
              this.close();
              if (currentChatId === resolved.targetId) {
                e.preventDefault();
              }
            }
          },
        },
        resolved.movedToChild ? 'Open Latest' : 'Open'
      );

      const openOriginalLink = resolved.movedToChild
        ? h(
            'a',
            {
              href: buildPromptHref(resolved.originalId),
              className: 'aispp-btn aispp-btn-sm aispp-pins-link-btn',
              onClick: (e: MouseEvent) => {
                if (e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
                  this.close();
                  if (currentChatId === resolved.originalId) {
                    e.preventDefault();
                  }
                }
              },
            },
            'Open Original'
          )
        : null;

      const renameBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm',
          onClick: () => {
            this.editingPinId = pin.id;
            this.editingDraft = pin.customLabel ?? pin.title;
            this.render();
          },
        },
        'Rename'
      );

      const unpinBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm aispp-btn-danger',
          onClick: () => {
            void this.cb.onUnpin(pin.id);
          },
        },
        'Unpin'
      );

      const followToggle = h('input', {
        type: 'checkbox',
        role: 'switch',
        className: 'aispp-switch',
        checked: pin.followLineage,
        'aria-checked': String(pin.followLineage),
        'aria-label': `Follow lineage for ${displayLabel}`,
        onChange: (e: Event) => {
          const next = (e.target as HTMLInputElement).checked;
          void this.cb.onToggleFollowLineage(pin.id, next);
        },
      });

      const followLabel = h(
        'label',
        {
          className: 'aispp-pins-follow-label',
          title: 'Automatically jump to the latest continuation when this chat is handed off',
        },
        followToggle,
        h('span', {}, 'Follow lineage')
      );

      const actionsRow = h(
        'div',
        { className: 'aispp-pins-actions' },
        h(
          'div',
          { className: 'aispp-pins-btn-group' },
          openLatestLink,
          openOriginalLink,
          renameBtn,
          unpinBtn
        ),
        followLabel
      );

      card.append(topRow, actionsRow);
      this.bodyEl.appendChild(card);
    }
  }
}
