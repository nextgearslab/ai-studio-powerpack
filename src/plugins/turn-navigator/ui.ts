import type { TranscriptTurn } from '../../adapters/aistudio/types';
import { clearChildren, h } from '../../core/ui/dom';
import type { ExportOptions } from './exporter';

export const TURN_NAVIGATOR_CSS = `
dialog.aispp-tn-dialog {
  margin: 0 0 0 auto;
  height: 100dvh;
  max-height: 100dvh;
  width: min(460px, 95vw);
  background: var(--aispp-bg);
  border-left: 1px solid var(--aispp-border);
  box-shadow: -14px 0 42px rgba(0, 0, 0, 0.62);
  display: none;
  flex-direction: column;
  overflow: hidden;
}

dialog.aispp-tn-dialog[open] {
  display: flex;
}

.aispp-tn-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
}

.aispp-tn-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.aispp-tn-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  white-space: nowrap;
}

.aispp-tn-count {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: #2b2d33;
  color: var(--aispp-muted);
  white-space: nowrap;
}

.aispp-tn-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.aispp-tn-export-toggle.is-open {
  background: rgba(138, 180, 248, 0.16);
  border-color: var(--aispp-accent);
  color: var(--aispp-accent);
}

.aispp-tn-search-row {
  flex-shrink: 0;
  padding: 10px 14px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1a1b1f;
  display: flex;
  align-items: center;
  gap: 8px;
}

.aispp-tn-search-input {
  width: 100%;
  padding: 7px 10px;
  font-size: 12.5px;
}

.aispp-tn-export-panel {
  flex-shrink: 0;
  padding: 11px 14px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1c1e24;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.aispp-tn-export-panel[hidden] {
  display: none;
}

.aispp-tn-export-checks {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.aispp-tn-check-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--aispp-text);
  cursor: pointer;
  user-select: none;
}

.aispp-tn-check-label input {
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--aispp-accent-strong);
  cursor: pointer;
}

.aispp-tn-export-btns {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.aispp-tn-progress {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  background: rgba(138, 180, 248, 0.12);
  border: 1px solid rgba(138, 180, 248, 0.32);
  font-size: 11.5px;
  color: var(--aispp-accent);
}

.aispp-tn-progress[hidden] {
  display: none;
}

.aispp-tn-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 10px 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.aispp-tn-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--aispp-surface);
  border: 1px solid #303238;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.aispp-tn-card:hover {
  background: var(--aispp-surface-2);
  border-color: #4b4f59;
}

.aispp-tn-card.is-active {
  background: rgba(138, 180, 248, 0.13);
  border-color: rgba(138, 180, 248, 0.6);
}

.aispp-tn-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.aispp-tn-card-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}

.aispp-tn-idx {
  font-family: var(--aispp-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--aispp-muted);
}

.aispp-tn-role {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
}

.aispp-tn-role--user {
  background: rgba(138, 180, 248, 0.16);
  color: var(--aispp-accent);
}

.aispp-tn-role--model {
  background: rgba(129, 201, 149, 0.16);
  color: var(--aispp-green);
}

.aispp-tn-code-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 6px;
  font-family: var(--aispp-mono);
  font-size: 10px;
  background: rgba(255, 255, 255, 0.06);
  color: var(--aispp-muted);
}

.aispp-tn-time {
  font-size: 10.5px;
  color: var(--aispp-muted);
  font-family: var(--aispp-mono);
}

.aispp-tn-card-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.aispp-tn-preview {
  font-size: 12px;
  line-height: 1.42;
  color: var(--aispp-text);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.aispp-tn-virtual-tag {
  font-size: 11.5px;
  font-style: italic;
  color: var(--aispp-muted);
}

.aispp-tn-empty {
  padding: 28px 14px;
  text-align: center;
  font-size: 12.5px;
  color: var(--aispp-muted);
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
  border-radius: 10px;
}

.aispp-tn-foot {
  flex-shrink: 0;
  padding: 9px 14px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--aispp-muted);
}

.aispp-tn-foot-hints {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
`;

export interface TurnNavigatorUiOptions {
  readTurns: () => TranscriptTurn[];
  jumpToTurn: (index: number) => boolean;
  copyTurnText: (turn: TranscriptTurn) => Promise<void>;
  runExport: (
    mode: 'download' | 'copy',
    opts: Pick<ExportOptions, 'includeThoughts' | 'includeTimestamps'>,
    onProgress: (loaded: number, total: number) => void,
    signal: AbortSignal
  ) => Promise<void>;
  getExportDefaults: () => Pick<ExportOptions, 'includeThoughts' | 'includeTimestamps'>;
  onExportOptionChange: (
    partial: Partial<Pick<ExportOptions, 'includeThoughts' | 'includeTimestamps'>>
  ) => void;
  isOwnNode: (node: EventTarget | null) => boolean;
}

function makePreviewSnippet(text: string): string {
  const flat = text
    .replace(/```[a-z0-9_+-]*\n?/gi, '[code] ')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= 180) return flat;
  return `${flat.slice(0, 177)}…`;
}

export class TurnNavigatorDialog {
  private readonly opts: TurnNavigatorUiOptions;
  private readonly dialogEl: HTMLDialogElement;
  private readonly countBadgeEl: HTMLSpanElement;
  private readonly exportToggleBtn: HTMLButtonElement;
  private readonly searchInputEl: HTMLInputElement;
  private readonly exportPanelEl: HTMLDivElement;
  private readonly includeThoughtsEl: HTMLInputElement;
  private readonly includeTimestampsEl: HTMLInputElement;
  private readonly downloadBtn: HTMLButtonElement;
  private readonly copyMdBtn: HTMLButtonElement;
  private readonly progressRowEl: HTMLDivElement;
  private readonly progressTextEl: HTMLSpanElement;
  private readonly listEl: HTMLDivElement;

  private allTurns: TranscriptTurn[] = [];
  private searchHaystacks: string[] = [];
  private filteredTurns: TranscriptTurn[] = [];
  private activeIndex = 0;
  private exportExpanded = false;
  private exporting = false;
  private exportAbort: AbortController | null = null;
  private previousFocusEl: HTMLElement | null = null;

  constructor(opts: TurnNavigatorUiOptions) {
    this.opts = opts;

    this.countBadgeEl = h('span', { className: 'aispp-tn-count' }, '0 turns');

    this.exportToggleBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-tn-export-toggle',
        'aria-expanded': 'false',
        onClick: () => this.setExportExpanded(!this.exportExpanded),
      },
      '📄 Export .md'
    );

    const closeBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-icon-btn',
        title: 'Close (Esc)',
        'aria-label': 'Close Turn Navigator',
        onClick: () => this.close({ restoreFocus: true }),
      },
      '×'
    );

    const head = h(
      'div',
      { className: 'aispp-tn-head' },
      h(
        'div',
        { className: 'aispp-tn-head-left' },
        h('h2', { className: 'aispp-tn-title' }, '🧭 Turn Navigator'),
        this.countBadgeEl
      ),
      h('div', { className: 'aispp-tn-head-actions' }, this.exportToggleBtn, closeBtn)
    );

    this.searchInputEl = h('input', {
      type: 'search',
      className: 'aispp-input aispp-tn-search-input',
      placeholder: 'Search turns, code, or #number…',
      'aria-label': 'Filter conversation turns',
      autocomplete: 'off',
      spellcheck: 'false',
      onInput: () => this.applyFilter(),
      onKeydown: (e: KeyboardEvent) => this.handleKeydown(e),
    });

    const searchRow = h('div', { className: 'aispp-tn-search-row' }, this.searchInputEl);

    const defaults = opts.getExportDefaults();
    this.includeThoughtsEl = h('input', {
      type: 'checkbox',
      checked: defaults.includeThoughts,
      onChange: () => {
        this.opts.onExportOptionChange({ includeThoughts: this.includeThoughtsEl.checked });
      },
    });

    this.includeTimestampsEl = h('input', {
      type: 'checkbox',
      checked: defaults.includeTimestamps,
      onChange: () => {
        this.opts.onExportOptionChange({ includeTimestamps: this.includeTimestampsEl.checked });
      },
    });

    this.downloadBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-primary aispp-btn-sm',
        onClick: () => void this.handleExport('download'),
      },
      '⬇ Download .md'
    );

    this.copyMdBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        onClick: () => void this.handleExport('copy'),
      },
      '📋 Copy Markdown'
    );

    this.progressTextEl = h('span', {}, '');
    const cancelProgressBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-btn-danger',
        onClick: () => this.cancelExport(),
      },
      'Cancel'
    );
    this.progressRowEl = h(
      'div',
      { className: 'aispp-tn-progress', hidden: true, role: 'status', 'aria-live': 'polite' },
      this.progressTextEl,
      cancelProgressBtn
    );

    this.exportPanelEl = h(
      'div',
      { className: 'aispp-tn-export-panel', hidden: true },
      h(
        'div',
        { className: 'aispp-tn-export-checks' },
        h('label', { className: 'aispp-tn-check-label' }, this.includeThoughtsEl, 'Include Thoughts'),
        h(
          'label',
          { className: 'aispp-tn-check-label' },
          this.includeTimestampsEl,
          'Include Timestamps'
        )
      ),
      h('div', { className: 'aispp-tn-export-btns' }, this.downloadBtn, this.copyMdBtn),
      this.progressRowEl
    );

    this.listEl = h('div', {
      className: 'aispp-tn-list',
      role: 'listbox',
      'aria-label': 'Conversation turns',
    });

    const foot = h(
      'div',
      { className: 'aispp-tn-foot' },
      h(
        'div',
        { className: 'aispp-tn-foot-hints' },
        h('span', {}, '↑↓ Navigate'),
        h('span', {}, '↵ Jump'),
        h('span', {}, 'Esc Close')
      ),
      h('span', {}, 'Alt+J')
    );

    this.dialogEl = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-tn-dialog',
        'aria-label': 'Turn Navigator & Markdown Export',
        closedby: 'any',
        onKeydown: (e: KeyboardEvent) => {
          if (e.target !== this.searchInputEl) {
            this.handleKeydown(e);
          }
        },
      },
      head,
      searchRow,
      this.exportPanelEl,
      this.listEl,
      foot
    );

    this.dialogEl.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close({ restoreFocus: true });
    });

    // Light-dismiss fallback for Chrome < 134 without closedby support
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
          this.close({ restoreFocus: true });
        }
      });
    } else {
      this.dialogEl.addEventListener('close', () => {
        this.cancelExport();
        const prev = this.previousFocusEl;
        this.previousFocusEl = null;
        if (prev && prev.isConnected) {
          try {
            prev.focus();
          } catch {}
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

  open(opts: { expandExport?: boolean } = {}): void {
    const active = document.activeElement;
    this.previousFocusEl =
      active instanceof HTMLElement && !this.opts.isOwnNode(active) ? active : null;

    const defaults = this.opts.getExportDefaults();
    this.includeThoughtsEl.checked = defaults.includeThoughts;
    this.includeTimestampsEl.checked = defaults.includeTimestamps;

    this.setExportExpanded(Boolean(opts.expandExport));
    this.searchInputEl.value = '';
    this.refreshTurns();

    if (!this.dialogEl.open) {
      if (typeof this.dialogEl.showModal === 'function') {
        this.dialogEl.showModal();
      } else {
        this.dialogEl.setAttribute('open', '');
      }
    }

    this.focusSearch();
  }

  close(opts: { restoreFocus?: boolean } = {}): void {
    this.cancelExport();
    const restoreFocus = opts.restoreFocus ?? true;
    const prev = this.previousFocusEl;
    this.previousFocusEl = null;

    if (this.dialogEl.open) {
      if (typeof this.dialogEl.close === 'function') {
        this.dialogEl.close();
      } else {
        this.dialogEl.removeAttribute('open');
      }
    }

    if (restoreFocus && prev && prev.isConnected) {
      try {
        prev.focus();
      } catch {}
    }
  }

  refreshTurns(): void {
    this.allTurns = this.opts.readTurns();
    // Precompute lowercase search haystacks once per refresh so search typing stays O(n) without reallocations
    this.searchHaystacks = this.allTurns.map((turn) => {
      const roleLabel = turn.role === 'user' ? 'you user' : 'model assistant';
      const parts = [roleLabel, turn.text.toLowerCase()];
      if (turn.thought) parts.push(turn.thought.toLowerCase());
      if (turn.timestamp) parts.push(turn.timestamp.toLowerCase());
      return parts.join('\n');
    });
    const n = this.allTurns.length;
    this.countBadgeEl.textContent = `${n} ${n === 1 ? 'turn' : 'turns'}`;
    this.applyFilter();
  }

  setExportExpanded(expanded: boolean): void {
    this.exportExpanded = expanded;
    this.exportPanelEl.hidden = !expanded;
    this.exportToggleBtn.classList.toggle('is-open', expanded);
    this.exportToggleBtn.setAttribute('aria-expanded', String(expanded));
  }

  dispose(): void {
    this.cancelExport();
    this.close({ restoreFocus: false });
  }

  private focusSearch(): void {
    try {
      this.searchInputEl.focus();
    } catch {}
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        if (this.isOpen()) {
          try {
            this.searchInputEl.focus();
          } catch {}
        }
      });
    }
  }

  private applyFilter(): void {
    const query = this.searchInputEl.value.trim().toLowerCase();
    if (!query) {
      this.filteredTurns = [...this.allTurns];
    } else {
      const strippedHash = query.startsWith('#') ? query.slice(1) : '';
      const matched: TranscriptTurn[] = [];
      for (let i = 0; i < this.allTurns.length; i++) {
        const turn = this.allTurns[i];
        const numStr = String(turn.index + 1);
        if ((strippedHash && numStr === strippedHash) || numStr === query) {
          matched.push(turn);
          continue;
        }
        const haystack = this.searchHaystacks[i];
        if (haystack && haystack.includes(query)) {
          matched.push(turn);
        }
      }
      this.filteredTurns = matched;
    }
    this.activeIndex = 0;
    this.renderList();
  }

  private renderList(): void {
    clearChildren(this.listEl);

    if (this.allTurns.length === 0) {
      this.listEl.appendChild(
        h(
          'div',
          { className: 'aispp-tn-empty' },
          'No chat turns found on this page yet.'
        )
      );
      return;
    }

    if (this.filteredTurns.length === 0) {
      this.listEl.appendChild(
        h('div', { className: 'aispp-tn-empty' }, 'No turns match your search.')
      );
      return;
    }

    const frag = document.createDocumentFragment();
    this.filteredTurns.forEach((turn, listIdx) => {
      const isActive = listIdx === this.activeIndex;
      const roleText = turn.role === 'user' ? 'You' : 'Model';
      const roleClass =
        turn.role === 'user' ? 'aispp-tn-role aispp-tn-role--user' : 'aispp-tn-role aispp-tn-role--model';

      const jumpBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm',
          title: `Jump to Turn #${turn.index + 1}`,
          onClick: (e: Event) => {
            e.stopPropagation();
            this.jumpToListIndex(listIdx);
          },
        },
        'Jump'
      );

      const copyBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm',
          title: `Copy Turn #${turn.index + 1}`,
          onClick: (e: Event) => {
            e.stopPropagation();
            void this.opts.copyTurnText(turn);
          },
        },
        'Copy'
      );

      const previewNode = turn.virtualized
        ? h('div', { className: 'aispp-tn-virtual-tag' }, 'Off-screen turn — click to jump')
        : h(
            'div',
            { className: 'aispp-tn-preview' },
            turn.text ? makePreviewSnippet(turn.text) : '(Thought / attachment turn)'
          );

      const card = h(
        'div',
        {
          className: `aispp-tn-card${isActive ? ' is-active' : ''}`,
          role: 'option',
          'aria-selected': String(isActive),
          dataset: { listIdx: String(listIdx) },
          onPointerenter: () => {
            if (this.activeIndex !== listIdx) {
              this.setActiveIndex(listIdx, false);
            }
          },
          onClick: () => this.jumpToListIndex(listIdx),
        },
        h(
          'div',
          { className: 'aispp-tn-card-top' },
          h(
            'div',
            { className: 'aispp-tn-card-meta' },
            h('span', { className: 'aispp-tn-idx' }, `#${turn.index + 1}`),
            h('span', { className: roleClass }, roleText),
            turn.hasCode ? h('span', { className: 'aispp-tn-code-tag' }, '</>') : null,
            turn.timestamp ? h('span', { className: 'aispp-tn-time' }, turn.timestamp) : null
          ),
          h('div', { className: 'aispp-tn-card-actions' }, jumpBtn, copyBtn)
        ),
        previewNode
      );

      frag.appendChild(card);
    });
    this.listEl.appendChild(frag);
  }

  private setActiveIndex(nextIdx: number, scrollIntoView: boolean): void {
    const count = this.filteredTurns.length;
    if (count === 0) return;
    const wrapped = ((nextIdx % count) + count) % count;
    this.activeIndex = wrapped;

    const cards = this.listEl.querySelectorAll<HTMLElement>('.aispp-tn-card');
    cards.forEach((card) => {
      const idx = Number(card.dataset.listIdx);
      const active = idx === wrapped;
      card.classList.toggle('is-active', active);
      card.setAttribute('aria-selected', String(active));
      if (active && scrollIntoView && typeof card.scrollIntoView === 'function') {
        card.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  private jumpToListIndex(listIdx: number): void {
    const turn = this.filteredTurns[listIdx];
    if (!turn) return;
    this.close({ restoreFocus: false });
    this.opts.jumpToTurn(turn.index);
  }

  private handleKeydown(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.setActiveIndex(this.activeIndex + 1, true);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.setActiveIndex(this.activeIndex - 1, true);
    } else if (e.key === 'Enter') {
      if (this.filteredTurns.length > 0) {
        e.preventDefault();
        this.jumpToListIndex(this.activeIndex);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close({ restoreFocus: true });
    }
  }

  private async handleExport(mode: 'download' | 'copy'): Promise<void> {
    if (this.exporting) return;
    this.exporting = true;
    this.exportAbort = new AbortController();
    this.downloadBtn.disabled = true;
    this.copyMdBtn.disabled = true;

    const hasVirtualized = this.allTurns.some((t) => t.virtualized);
    if (hasVirtualized) {
      const loaded = this.allTurns.filter((t) => !t.virtualized).length;
      this.progressTextEl.textContent = `Hydrating virtualized turns… ${loaded} / ${this.allTurns.length}`;
      this.progressRowEl.hidden = false;
    }

    try {
      await this.opts.runExport(
        mode,
        {
          includeThoughts: this.includeThoughtsEl.checked,
          includeTimestamps: this.includeTimestampsEl.checked,
        },
        (loaded, total) => {
          if (hasVirtualized && total > 0) {
            this.progressTextEl.textContent = `Hydrating virtualized turns… ${loaded} / ${total}`;
            this.progressRowEl.hidden = false;
          }
        },
        this.exportAbort.signal
      );
      if (this.isOpen()) {
        this.refreshTurns();
      }
    } finally {
      this.exporting = false;
      this.exportAbort = null;
      this.downloadBtn.disabled = false;
      this.copyMdBtn.disabled = false;
      this.progressRowEl.hidden = true;
    }
  }

  private cancelExport(): void {
    if (this.exportAbort) {
      this.exportAbort.abort();
      this.exportAbort = null;
    }
  }
}
