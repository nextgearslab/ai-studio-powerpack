import { clearChildren, h } from '../../core/ui/dom';
import type { LineageStore } from '../handoff-workflow/lineage';
import {
  PIN_SORT_MODE_LABELS,
  buildPromptHref,
  findMatchingPinForChat,
  getPinDisplayLabel,
  isPinActiveForChat,
  normalizePinAutoSortMode,
  resolvePinTarget,
  type PinAutoSortMode,
  type PinnedChat,
} from './pins';

const SVG_NS = 'http://www.w3.org/2000/svg';

const SORT_OPTIONS: ReadonlyArray<{ value: PinAutoSortMode; label: string }> = [
  { value: 'manual', label: 'Manual order' },
  { value: 'recent', label: 'Auto: Recently active' },
  { value: 'title-asc', label: 'Auto: Name (A → Z)' },
  { value: 'title-desc', label: 'Auto: Name (Z → A)' },
  { value: 'chain-size', label: 'Auto: Largest lineage' },
];

function createDragGripSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 20');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', 'aispp-pins-grip-svg');

  const coords: ReadonlyArray<[number, number]> = [
    [3.5, 4],
    [8.5, 4],
    [3.5, 10],
    [8.5, 10],
    [3.5, 16],
    [8.5, 16],
  ];
  for (const [cx, cy] of coords) {
    const circle = document.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('cx', String(cx));
    circle.setAttribute('cy', String(cy));
    circle.setAttribute('r', '1.4');
    svg.appendChild(circle);
  }
  return svg;
}

function isInteractiveDragOrigin(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('a, button, input, label, select, textarea'));
}

export const REAL_LINKS_PINS_CSS = `
dialog.aispp-pins-dialog {
  width: min(580px, 94vw);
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
  flex-wrap: wrap;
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
  flex-wrap: wrap;
}

.aispp-pins-sort-select {
  height: 28px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid var(--aispp-border);
  background: var(--aispp-surface-2, #282a30);
  color: var(--aispp-text);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.aispp-pins-sort-select:hover:not(:disabled) {
  border-color: rgba(138, 180, 248, 0.55);
}

.aispp-pins-sort-select.is-auto-active {
  background: rgba(138, 180, 248, 0.14);
  border-color: rgba(138, 180, 248, 0.52);
  color: var(--aispp-accent, #8ab4f8);
}

.aispp-pins-sort-select:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 2px;
}

.aispp-pins-sort-select[hidden] {
  display: none;
}

.aispp-pins-sort-select option {
  background: #202126;
  color: var(--aispp-text);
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
  position: relative;
  background: var(--aispp-surface);
  border: 1px solid #303238;
  border-radius: 11px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition: border-color 0.12s ease, opacity 0.12s ease, background 0.12s ease;
}

.aispp-pins-card.is-current {
  border-color: rgba(138, 180, 248, 0.55);
}

.aispp-pins-card.is-dragging {
  opacity: 0.45;
  border-color: rgba(138, 180, 248, 0.65);
  cursor: grabbing;
}

.aispp-pins-card.is-drop-before::before,
.aispp-pins-card.is-drop-after::after {
  content: '';
  position: absolute;
  left: 6px;
  right: 6px;
  height: 3px;
  border-radius: 999px;
  background: var(--aispp-accent, #8ab4f8);
  box-shadow: 0 0 8px rgba(138, 180, 248, 0.72);
  pointer-events: none;
  z-index: 2;
}

.aispp-pins-card.is-drop-before::before {
  top: -6px;
}

.aispp-pins-card.is-drop-after::after {
  bottom: -6px;
}

.aispp-pins-row-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.aispp-pins-grip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 18px;
  height: 22px;
  margin-top: 1px;
  margin-left: -3px;
  border-radius: 5px;
  color: rgba(227, 227, 227, 0.36);
  cursor: grab;
  user-select: none;
  transition: color 0.12s ease, background 0.12s ease;
}

.aispp-pins-card:hover .aispp-pins-grip {
  color: rgba(227, 227, 227, 0.68);
}

.aispp-pins-grip:hover {
  color: #ffffff;
  background: rgba(255, 255, 255, 0.08);
}

.aispp-pins-grip:active {
  cursor: grabbing;
}

.aispp-pins-grip.is-disabled {
  opacity: 0.28;
  cursor: default;
}

.aispp-pins-grip-svg {
  display: block;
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

.aispp-pins-move-group {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.aispp-pins-move-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 6px;
  border: 1px solid var(--aispp-border-soft);
  background: rgba(255, 255, 255, 0.04);
  color: var(--aispp-muted);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.aispp-pins-move-btn:hover:not(:disabled) {
  background: rgba(138, 180, 248, 0.16);
  border-color: rgba(138, 180, 248, 0.48);
  color: var(--aispp-text);
}

.aispp-pins-move-btn:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 2px;
}

.aispp-pins-move-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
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
  getSortMode?: () => PinAutoSortMode;
  onTogglePinCurrent: () => Promise<void>;
  onRenamePin: (id: string, customLabel: string) => Promise<void>;
  onToggleFollowLineage: (id: string, nextValue: boolean) => Promise<void>;
  onUnpin: (id: string) => Promise<void>;
  onMovePin?: (id: string, delta: -1 | 1) => Promise<void>;
  onReorderPin?: (
    sourceId: string,
    targetId: string,
    position: 'before' | 'after'
  ) => Promise<void>;
  onSetSortMode?: (mode: PinAutoSortMode) => Promise<void>;
  onRefreshLineage?: () => Promise<void>;
}

export class PinsManagerDialog {
  private readonly cb: PinsManagerCallbacks;
  private readonly dialogEl: HTMLDialogElement;
  private readonly bodyEl: HTMLDivElement;
  private readonly sortSelectEl: HTMLSelectElement;
  private readonly pinCurrentBtn: HTMLButtonElement;
  private readonly footTipEl: HTMLSpanElement;
  private readonly countEl: HTMLSpanElement;
  private editingPinId: string | null = null;
  private editingDraft = '';
  private draggingPinId: string | null = null;
  private dropTarget: { pinId: string; position: 'before' | 'after' } | null = null;
  private pendingMoveFocus: { pinId: string; direction: 'up' | 'down' } | null = null;

  constructor(cb: PinsManagerCallbacks) {
    this.cb = cb;

    this.sortSelectEl = h(
      'select',
      {
        className: 'aispp-pins-sort-select',
        'aria-label': 'Pinned chats sort mode',
        title: 'Choose Manual order or Auto-sort (new pins and activity stay sorted automatically)',
        onChange: () => {
          const mode = normalizePinAutoSortMode(this.sortSelectEl.value);
          void this.cb.onSetSortMode?.(mode);
        },
      },
      ...SORT_OPTIONS.map((opt) => h('option', { value: opt.value }, opt.label))
    );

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
      h(
        'div',
        { className: 'aispp-pins-head-actions' },
        this.sortSelectEl,
        this.pinCurrentBtn,
        closeBtn
      )
    );

    this.bodyEl = h('div', { className: 'aispp-pins-body' });
    this.footTipEl = h(
      'span',
      {},
      'Drag cards or use ↑/↓ to reorder · Alt+K jumps in saved order.'
    );
    this.countEl = h('span', {}, '0 pinned');

    const foot = h('div', { className: 'aispp-pins-foot' }, this.footTipEl, this.countEl);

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
    this.clearDragState();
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
    this.pendingMoveFocus = null;
    this.clearDragState();
    if (this.dialogEl.open) {
      if (typeof this.dialogEl.close === 'function') {
        this.dialogEl.close();
      } else {
        this.dialogEl.removeAttribute('open');
      }
    }
  }

  private clearDropIndicators(): void {
    this.bodyEl
      .querySelectorAll<HTMLElement>('.aispp-pins-card.is-drop-before, .aispp-pins-card.is-drop-after')
      .forEach((el) => {
        el.classList.remove('is-drop-before', 'is-drop-after');
      });
  }

  private clearDragState(): void {
    this.draggingPinId = null;
    this.dropTarget = null;
    this.bodyEl
      .querySelectorAll<HTMLElement>(
        '.aispp-pins-card.is-dragging, .aispp-pins-card.is-drop-before, .aispp-pins-card.is-drop-after'
      )
      .forEach((el) => {
        el.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after');
      });
  }

  render(): void {
    const prevScrollTop = this.bodyEl.scrollTop;
    const pins = this.cb.getPins();
    const lineageStore = this.cb.getLineageStore();
    const currentChatId = this.cb.getCurrentChatId();

    const canReorder = pins.length >= 2;
    const sortMode = normalizePinAutoSortMode(this.cb.getSortMode?.());
    const isAutoSort = sortMode !== 'manual';
    this.sortSelectEl.hidden = false;
    this.sortSelectEl.disabled = false;
    this.sortSelectEl.value = sortMode;
    this.sortSelectEl.classList.toggle('is-auto-active', isAutoSort);
    this.footTipEl.textContent = isAutoSort
      ? `Auto-sorting by ${PIN_SORT_MODE_LABELS[sortMode]} · Drag or ↑/↓ switches to Manual.`
      : 'Drag cards or use ↑/↓ to reorder · Alt+K jumps in saved order.';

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
    this.clearDragState();
    clearChildren(this.bodyEl);

    if (pins.length === 0) {
      this.pendingMoveFocus = null;
      this.bodyEl.appendChild(
        h(
          'div',
          { className: 'aispp-pins-empty' },
          'No pinned chats yet. Open any saved AI Studio chat and click "Pin Current Chat" (or run "Pin Current Chat" from Alt+K) to keep your active projects one keystroke away.'
        )
      );
      return;
    }

    let focusButtonToRestore: HTMLButtonElement | null = null;

    for (let index = 0; index < pins.length; index++) {
      const pin = pins[index];
      const resolved = resolvePinTarget(pin, lineageStore);
      const displayLabel = getPinDisplayLabel(pin, resolved);
      const isCurrent = isPinActiveForChat(pin, resolved, currentChatId);

      const isEditing = this.editingPinId === pin.id;

      const card = h('div', {
        className: `aispp-pins-card${isCurrent ? ' is-current' : ''}`,
        dataset: { pinId: pin.id },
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

      // Wire HTML5 drag-and-drop safely for Chrome + Firefox inside Shadow DOM <dialog>
      if (canReorder) {
        card.draggable = true;
        let blockedDragStart = false;

        card.addEventListener('pointerdown', (e) => {
          blockedDragStart = isInteractiveDragOrigin(e.target);
        });
        card.addEventListener('mousedown', (e) => {
          blockedDragStart = isInteractiveDragOrigin(e.target);
        });

        card.addEventListener('dragstart', (e: DragEvent) => {
          if (blockedDragStart || isInteractiveDragOrigin(e.target)) {
            e.preventDefault();
            return;
          }
          this.draggingPinId = pin.id;
          this.dropTarget = null;
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            try {
              e.dataTransfer.setData('text/plain', pin.id);
            } catch {
              // ignore in restricted environments
            }
          }
          card.classList.add('is-dragging');
        });

        card.addEventListener('dragover', (e: DragEvent) => {
          const sourceId = this.draggingPinId;
          if (!sourceId) return;
          e.preventDefault();
          if (e.dataTransfer) {
            e.dataTransfer.dropEffect = 'move';
          }
          if (sourceId === pin.id) {
            this.clearDropIndicators();
            this.dropTarget = null;
            return;
          }
          const rect = card.getBoundingClientRect();
          const midY = rect.top + rect.height / 2;
          const pos: 'before' | 'after' = e.clientY < midY ? 'before' : 'after';

          this.clearDropIndicators();
          card.classList.add(pos === 'before' ? 'is-drop-before' : 'is-drop-after');
          this.dropTarget = { pinId: pin.id, position: pos };
        });

        card.addEventListener('dragleave', (e: DragEvent) => {
          if (!card.contains(e.relatedTarget as Node | null)) {
            card.classList.remove('is-drop-before', 'is-drop-after');
            if (this.dropTarget?.pinId === pin.id) {
              this.dropTarget = null;
            }
          }
        });

        card.addEventListener('drop', (e: DragEvent) => {
          e.preventDefault();
          e.stopPropagation();
          let transferredId = '';
          try {
            transferredId = e.dataTransfer?.getData('text/plain') || '';
          } catch {
            transferredId = '';
          }
          const sourceId = this.draggingPinId || transferredId;
          const rect = card.getBoundingClientRect();
          const fallbackPos: 'before' | 'after' =
            e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
          const pos =
            this.dropTarget?.pinId === pin.id ? this.dropTarget.position : fallbackPos;

          this.clearDragState();
          if (sourceId && sourceId !== pin.id) {
            void this.cb.onReorderPin?.(sourceId, pin.id, pos);
          }
        });

        card.addEventListener('dragend', () => {
          blockedDragStart = false;
          this.clearDragState();
        });
      }

      const gripEl = h(
        'span',
        {
          className: `aispp-pins-grip${canReorder ? '' : ' is-disabled'}`,
          title: canReorder ? 'Drag to reorder' : 'Pin another chat to reorder',
          'aria-hidden': 'true',
        },
        createDragGripSvg()
      );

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

      const isFirst = index === 0;
      const isLast = index === pins.length - 1;

      const moveUpBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-pins-move-btn',
          'aria-label': 'Move up',
          title: 'Move up',
          disabled: isFirst,
          onClick: () => {
            this.pendingMoveFocus = { pinId: pin.id, direction: 'up' };
            void this.cb.onMovePin?.(pin.id, -1);
          },
        },
        '↑'
      );

      const moveDownBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-pins-move-btn',
          'aria-label': 'Move down',
          title: 'Move down',
          disabled: isLast,
          onClick: () => {
            this.pendingMoveFocus = { pinId: pin.id, direction: 'down' };
            void this.cb.onMovePin?.(pin.id, 1);
          },
        },
        '↓'
      );

      if (this.pendingMoveFocus?.pinId === pin.id) {
        if (this.pendingMoveFocus.direction === 'up') {
          focusButtonToRestore = !isFirst ? moveUpBtn : !isLast ? moveDownBtn : null;
        } else {
          focusButtonToRestore = !isLast ? moveDownBtn : !isFirst ? moveUpBtn : null;
        }
      }

      const moveGroup = h('div', { className: 'aispp-pins-move-group' }, moveUpBtn, moveDownBtn);

      const topRow = h(
        'div',
        { className: 'aispp-pins-row-top' },
        gripEl,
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
        ),
        moveGroup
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

    this.bodyEl.scrollTop = prevScrollTop;
    if (focusButtonToRestore && this.dialogEl.open) {
      this.pendingMoveFocus = null;
      try {
        focusButtonToRestore.focus();
      } catch {
        // ignore in restricted environments
      }
    } else if (this.pendingMoveFocus) {
      this.pendingMoveFocus = null;
    }
  }
}
