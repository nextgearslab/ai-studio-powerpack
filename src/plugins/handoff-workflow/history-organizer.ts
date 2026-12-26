import type { LibraryRowInfo } from '../../adapters/aistudio/types';
import type { PluginContext } from '../../core/types';
import { h } from '../../core/ui/dom';
import { getViewportSize, listenViewportResize } from '../../core/ui/position';
import { normalizePinnedChats, type PinnedChat } from '../real-links/pins';
import {
  organizeHistoryRows,
  type HistoryFilter,
  type HistoryFilterCounts,
  type HistoryRowViewModel,
} from './history-logic';
import { stripTransferPrefix, type LineageStore } from './lineage';
import type { HandoffWorkflowSettings } from './state';

const REAL_LINKS_PLUGIN_ID = 'real-links';
const REAL_LINKS_PINS_KEY = 'pins';
const CHAIN_POPOVER_PANEL_ID = 'history-chain-popover';
const MUTATION_DEBOUNCE_MS = 150;
const MOUNT_RETRY_DELAYS_MS = [120, 350, 800, 1600] as const;

const FILTER_DEFS: ReadonlyArray<{ id: HistoryFilter; label: string; countKey: keyof HistoryFilterCounts }> = [
  { id: 'all', label: 'All', countKey: 'total' },
  { id: 'active', label: 'Active', countKey: 'active' },
  { id: 'chains', label: 'Chains', countKey: 'chains' },
  { id: 'pinned', label: 'Pinned', countKey: 'pinned' },
  { id: 'transferred', label: 'Transferred', countKey: 'transferred' },
];

const HISTORY_TOOLBAR_SHADOW_CSS = `
:host {
  all: initial;
  display: block;
  margin: 0 0 12px 0;
  font-family: 'Google Sans', Roboto, system-ui, -apple-system, sans-serif;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.aispp-ho-bar {
  --ho-bg: #1e1f24;
  --ho-surface: #282a30;
  --ho-surface-hover: #32353d;
  --ho-border: rgba(255, 255, 255, 0.12);
  --ho-text: #e8eaed;
  --ho-muted: #9aa0a6;
  --ho-accent: #8ab4f8;
  --ho-accent-bg: rgba(138, 180, 248, 0.16);
  --ho-accent-border: rgba(138, 180, 248, 0.55);
  --ho-amber: #fdd663;
  --ho-amber-bg: rgba(253, 214, 99, 0.14);
  --ho-amber-border: rgba(253, 214, 99, 0.42);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 8px 12px;
  border-radius: 12px;
  background: var(--ho-bg);
  border: 1px solid var(--ho-border);
  color: var(--ho-text);
}

.aispp-ho-bar[data-theme="light"] {
  --ho-bg: #f8f9fa;
  --ho-surface: #ffffff;
  --ho-surface-hover: #eef2f6;
  --ho-border: rgba(60, 64, 67, 0.18);
  --ho-text: #202124;
  --ho-muted: #5f6368;
  --ho-accent: #1a73e8;
  --ho-accent-bg: rgba(26, 115, 232, 0.12);
  --ho-accent-border: rgba(26, 115, 232, 0.45);
  --ho-amber: #b06000;
  --ho-amber-bg: rgba(249, 171, 0, 0.14);
  --ho-amber-border: rgba(249, 171, 0, 0.45);
}

.aispp-ho-left,
.aispp-ho-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.aispp-ho-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--ho-border);
  background: var(--ho-surface);
  color: var(--ho-muted);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.2;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.13s ease, border-color 0.13s ease, color 0.13s ease;
}

.aispp-ho-chip:hover {
  background: var(--ho-surface-hover);
  color: var(--ho-text);
}

.aispp-ho-chip.is-active {
  background: var(--ho-accent-bg);
  border-color: var(--ho-accent-border);
  color: var(--ho-accent);
  font-weight: 600;
}

.aispp-ho-chip:focus-visible {
  outline: 2px solid var(--ho-accent);
  outline-offset: 2px;
}

.aispp-ho-count {
  font-variant-numeric: tabular-nums;
  opacity: 0.85;
  font-size: 11px;
}

.aispp-ho-search-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--ho-amber-bg);
  border: 1px solid var(--ho-amber-border);
  color: var(--ho-amber);
  font-size: 11.5px;
  font-weight: 500;
  white-space: nowrap;
}

.aispp-ho-search-pill[hidden] {
  display: none;
}

.aispp-ho-fold-badge {
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(138, 180, 248, 0.2);
  color: var(--ho-accent);
}
`;

export interface HistoryOrganizerCallbacks {
  getLineageStore: () => LineageStore;
  getRenamePrefix: () => string;
  isEnabled: () => boolean;
  isGroupChainsEnabled: () => boolean;
  onToggleGroupChains: (next: boolean) => void;
  onOpenLineageMap: (chainRootId?: string) => void;
}

interface ChainPopoverEntry {
  row: LibraryRowInfo;
  isHead: boolean;
  isTransferred: boolean;
  isPinned: boolean;
}

export class HistoryPageOrganizer {
  private readonly ctx: PluginContext<HandoffWorkflowSettings>;
  private readonly cb: HistoryOrganizerCallbacks;

  private active = false;
  private filter: HistoryFilter = 'all';
  private pins: PinnedChat[] = [];
  private unsubPins: (() => void) | null = null;

  private toolbarHostEl: HTMLDivElement | null = null;
  private toolbarShadow: ShadowRoot | null = null;
  private toolbarBarEl: HTMLDivElement | null = null;
  private filterButtons = new Map<HistoryFilter, { btn: HTMLButtonElement; countEl: HTMLSpanElement }>();
  private searchPillEl: HTMLSpanElement | null = null;
  private groupToggleBtn: HTMLButtonElement | null = null;
  private groupFoldBadgeEl: HTMLSpanElement | null = null;

  private observedTarget: HTMLElement | null = null;
  private observer: MutationObserver | null = null;
  private debounceTimerId = -1;
  private mountRetryTimerIds: number[] = [];

  private boundSearchInput: HTMLInputElement | null = null;
  private unbindSearchListeners: Array<() => void> = [];

  private popoverEl: HTMLDivElement | null = null;
  private popoverAnchorEl: HTMLElement | null = null;
  private popoverChainKey: string | null = null;
  private unbindPopoverDismiss: Array<() => void> = [];

  constructor(ctx: PluginContext<HandoffWorkflowSettings>, cb: HistoryOrganizerCallbacks) {
    this.ctx = ctx;
    this.cb = cb;
  }

  async init(): Promise<void> {
    await this.loadPins();
    this.unsubPins = this.ctx.storage.onExternalDataChange<unknown>(
      REAL_LINKS_PLUGIN_ID,
      REAL_LINKS_PINS_KEY,
      (next) => {
        this.pins = normalizePinnedChats(next);
        if (this.active) {
          this.scheduleOrganize(50);
        }
      }
    );
    this.syncRouteState(typeof location !== 'undefined' ? location.pathname : '');
  }

  handleRouteChange(pathname: string): void {
    this.syncRouteState(pathname);
  }

  private isOnLibraryRoute(pathname: string): boolean {
    return (
      typeof this.ctx.adapter.selectors.isLibraryRoute === 'function' &&
      this.ctx.adapter.selectors.isLibraryRoute(pathname)
    );
  }

  handleSettingsUpdated(): void {
    const pathname = typeof location !== 'undefined' ? location.pathname : '';
    if (!this.cb.isEnabled()) {
      this.deactivate();
      return;
    }
    if (this.isOnLibraryRoute(pathname)) {
      if (!this.active) {
        this.activate();
      } else {
        this.organizeNow();
      }
    }
  }

  handleLineageUpdated(): void {
    if (this.active) {
      this.scheduleOrganize(50);
    }
  }

  dispose(): void {
    this.deactivate();
    this.unsubPins?.();
    this.unsubPins = null;
  }

  private async loadPins(): Promise<void> {
    try {
      const raw = await this.ctx.storage.readExternalData<unknown>(
        REAL_LINKS_PLUGIN_ID,
        REAL_LINKS_PINS_KEY,
        []
      );
      this.pins = normalizePinnedChats(raw);
    } catch {
      this.pins = [];
    }
  }

  private syncRouteState(pathname: string): void {
    const shouldBeActive = this.cb.isEnabled() && this.isOnLibraryRoute(pathname);
    if (shouldBeActive) {
      if (!this.active) {
        this.activate();
      } else {
        this.scheduleOrganize(50);
      }
    } else if (this.active) {
      this.deactivate();
    }
  }

  private activate(): void {
    this.active = true;
    void this.loadPins().then(() => {
      if (this.active) this.organizeNow();
    });
    this.attachAndOrganize();
    this.scheduleMountRetries();
  }

  private deactivate(): void {
    this.active = false;
    this.clearMountRetries();
    if (this.debounceTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.debounceTimerId);
      this.debounceTimerId = -1;
    }
    this.disconnectObserver();
    this.unbindSearchInput();
    this.closePopover();
    this.destroyToolbar();
    if (typeof this.ctx.adapter.actions.clearLibraryRowEnhancements === 'function') {
      this.ctx.adapter.actions.clearLibraryRowEnhancements(document);
    }
  }

  private scheduleMountRetries(): void {
    this.clearMountRetries();
    for (const delay of MOUNT_RETRY_DELAYS_MS) {
      const id = this.ctx.timers.setTimeout(() => {
        if (!this.active) return;
        this.attachAndOrganize();
      }, delay);
      this.mountRetryTimerIds.push(id);
    }
  }

  private clearMountRetries(): void {
    for (const id of this.mountRetryTimerIds) {
      this.ctx.timers.clearTimeout(id);
    }
    this.mountRetryTimerIds = [];
  }

  private attachAndOrganize(): void {
    if (!this.active) return;
    const els = this.ctx.adapter.selectors.getLibraryElements(document);
    const observeRoot = els.libraryEl ?? els.tableEl;
    if (observeRoot && observeRoot !== this.observedTarget) {
      this.attachScopedObserver(observeRoot);
    }
    if (els.searchInputEl !== this.boundSearchInput) {
      this.bindSearchInput(els.searchInputEl);
    }
    if (els.tableEl) {
      this.ensureToolbarMounted();
      this.organizeNow();
    }
  }

  private attachScopedObserver(target: HTMLElement): void {
    this.disconnectObserver();
    this.observedTarget = target;
    this.observer = this.ctx.timers.observeMutations(
      target,
      { childList: true, subtree: true },
      (mutations) => {
        if (!this.active) return;
        for (const m of mutations) {
          if (this.isRelevantLibraryMutation(m)) {
            this.scheduleOrganize(MUTATION_DEBOUNCE_MS);
            return;
          }
        }
      }
    );
  }

  private isRelevantLibraryMutation(record: MutationRecord): boolean {
    const targetEl = record.target instanceof Element ? record.target : record.target.parentElement;
    if (!targetEl) return false;
    if (targetEl.closest('[data-aispp-root="1"]')) return false;

    if (record.type === 'childList') {
      for (const n of Array.from(record.addedNodes)) {
        if (n.nodeType === Node.ELEMENT_NODE && !(n as Element).closest('[data-aispp-root="1"]')) {
          return true;
        }
      }
      for (const n of Array.from(record.removedNodes)) {
        if (n.nodeType === Node.ELEMENT_NODE && !(n as Element).closest('[data-aispp-root="1"]')) {
          return true;
        }
      }
      return false;
    }

    return true;
  }

  private disconnectObserver(): void {
    if (this.observer) {
      try {
        this.observer.disconnect();
      } catch {
        // ignore
      }
      this.observer = null;
    }
    this.observedTarget = null;
  }

  private bindSearchInput(inputEl: HTMLInputElement | null): void {
    this.unbindSearchInput();
    if (!inputEl) return;
    this.boundSearchInput = inputEl;
    const onSearchUpdate = () => {
      if (!this.active) return;
      this.scheduleOrganize(80);
    };
    this.unbindSearchListeners = [
      this.ctx.timers.addEventListener(inputEl, 'input', onSearchUpdate),
      this.ctx.timers.addEventListener(inputEl, 'change', onSearchUpdate),
    ];
  }

  private unbindSearchInput(): void {
    for (const unbind of this.unbindSearchListeners) {
      unbind();
    }
    this.unbindSearchListeners = [];
    this.boundSearchInput = null;
  }

  private scheduleOrganize(delayMs: number = MUTATION_DEBOUNCE_MS): void {
    if (!this.active) return;
    if (this.debounceTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.debounceTimerId);
    }
    this.debounceTimerId = this.ctx.timers.setTimeout(() => {
      this.debounceTimerId = -1;
      if (!this.active) return;
      this.attachAndOrganize();
    }, delayMs);
  }

  private ensureToolbarMounted(): void {
    if (!this.toolbarHostEl) {
      const host = document.createElement('div');
      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = HISTORY_TOOLBAR_SHADOW_CSS;
      shadow.appendChild(style);

      this.filterButtons.clear();
      const filterEls = FILTER_DEFS.map((def) => {
        const countEl = h('span', { className: 'aispp-ho-count' }, '(0)');
        const btn = h(
          'button',
          {
            type: 'button',
            className: `aispp-ho-chip${this.filter === def.id ? ' is-active' : ''}`,
            'aria-pressed': String(this.filter === def.id),
            onClick: () => {
              if (this.filter === def.id) return;
              this.filter = def.id;
              this.closePopover();
              this.organizeNow();
            },
          },
          h('span', {}, def.label),
          countEl
        );
        this.filterButtons.set(def.id, { btn, countEl });
        return btn;
      });

      this.searchPillEl = h(
        'span',
        { className: 'aispp-ho-search-pill', hidden: true },
        'Search active — showing all matches'
      );

      this.groupFoldBadgeEl = h('span', { className: 'aispp-ho-fold-badge', hidden: true });
      const groupActive = this.cb.isGroupChainsEnabled();
      this.groupToggleBtn = h(
        'button',
        {
          type: 'button',
          className: `aispp-ho-chip${groupActive ? ' is-active' : ''}`,
          'aria-pressed': String(groupActive),
          title: 'Fold older chats in a lineage chain under their active head row',
          onClick: () => {
            const next = !this.cb.isGroupChainsEnabled();
            this.closePopover();
            this.cb.onToggleGroupChains(next);
          },
        },
        h('span', {}, '⛓ Group Chains'),
        this.groupFoldBadgeEl
      );

      const mapBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-ho-chip',
          title: 'Open visual Chat Lineage Map',
          onClick: () => {
            this.closePopover();
            this.cb.onOpenLineageMap();
          },
        },
        '🗺 Lineage Map'
      );

      this.toolbarBarEl = h(
        'div',
        {
          className: 'aispp-ho-bar',
          role: 'region',
          'aria-label': 'History organizer controls',
        },
        h('div', { className: 'aispp-ho-left', role: 'group', 'aria-label': 'Filter history' }, ...filterEls, this.searchPillEl),
        h('div', { className: 'aispp-ho-right' }, this.groupToggleBtn, mapBtn)
      );

      shadow.appendChild(this.toolbarBarEl);
      this.toolbarHostEl = host;
      this.toolbarShadow = shadow;
    }

    if (this.toolbarBarEl) {
      const isLight = this.ctx.adapter.selectors.isLibraryLightTheme(document);
      this.toolbarBarEl.setAttribute('data-theme', isLight ? 'light' : 'dark');
    }

    this.ctx.adapter.actions.mountLibraryToolbar(document, this.toolbarHostEl);
  }

  private destroyToolbar(): void {
    if (this.toolbarHostEl) {
      this.toolbarHostEl.remove();
    }
    this.toolbarHostEl = null;
    this.toolbarShadow = null;
    this.toolbarBarEl = null;
    this.filterButtons.clear();
    this.searchPillEl = null;
    this.groupToggleBtn = null;
    this.groupFoldBadgeEl = null;
  }

  private organizeNow(): void {
    if (!this.active) return;

    const rows = this.ctx.adapter.selectors.getLibraryRows(document);
    const searchQuery = this.ctx.adapter.selectors.getLibrarySearchQuery(document);
    const groupChains = this.cb.isGroupChainsEnabled();
    const renamePrefix = this.cb.getRenamePrefix();

    const result = organizeHistoryRows({
      rows: rows.map((r) => ({
        index: r.index,
        title: r.title,
        promptId: r.promptId,
        updatedText: r.updatedText,
      })),
      lineage: this.cb.getLineageStore(),
      pins: this.pins,
      filter: this.filter,
      groupChains,
      searchQuery,
      renamePrefix,
    });

    this.updateToolbarUI(result.counts, result.searchBypassActive, groupChains);

    const rowByIndex = new Map<number, LibraryRowInfo>();
    const vmByIndex = new Map<number, HistoryRowViewModel>();
    for (let i = 0; i < rows.length; i++) {
      rowByIndex.set(rows[i].index, rows[i]);
      vmByIndex.set(result.viewModels[i].rowIndex, result.viewModels[i]);
    }

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const vm = result.viewModels[i];

      this.ctx.adapter.actions.setLibraryRowHidden(row.rowEl, !vm.visible);

      const hasFolded = vm.chainRole === 'head' && vm.foldedMembers.length > 0;
      const isUnlinkedTransferred = vm.isTransferred && vm.chainId === null;

      this.ctx.adapter.actions.syncLibraryRowBadges(
        row,
        {
          isPinned: vm.isPinned,
          chainCount: hasFolded ? 1 + vm.foldedMembers.length : 0,
          showArchived: isUnlinkedTransferred,
          showLink: isUnlinkedTransferred,
        },
        {
          onChainBadgeClick: hasFolded
            ? (anchorEl) => {
                this.toggleChainPopover(anchorEl, row, vm, rowByIndex, vmByIndex);
              }
            : undefined,
          onLinkClick: isUnlinkedTransferred
            ? () => {
                this.closePopover();
                this.cb.onOpenLineageMap();
              }
            : undefined,
        }
      );
    }
  }

  private updateToolbarUI(
    counts: HistoryFilterCounts,
    searchBypassActive: boolean,
    groupChains: boolean
  ): void {
    for (const def of FILTER_DEFS) {
      const entry = this.filterButtons.get(def.id);
      if (!entry) continue;
      const countVal = counts[def.countKey];
      const countText = `(${countVal})`;
      if (entry.countEl.textContent !== countText) {
        entry.countEl.textContent = countText;
      }
      const isActive = !searchBypassActive && this.filter === def.id;
      entry.btn.classList.toggle('is-active', isActive);
      entry.btn.setAttribute('aria-pressed', String(isActive));
    }

    if (this.searchPillEl) {
      this.searchPillEl.hidden = !searchBypassActive;
    }

    if (this.groupToggleBtn) {
      this.groupToggleBtn.classList.toggle('is-active', groupChains);
      this.groupToggleBtn.setAttribute('aria-pressed', String(groupChains));
      this.groupToggleBtn.title =
        counts.foldedCount > 0
          ? `${counts.foldedCount} older chat${counts.foldedCount === 1 ? '' : 's'} folded under active chain heads`
          : 'Fold older chats in a lineage chain under their active head row';
    }

    if (this.groupFoldBadgeEl) {
      if (groupChains && counts.foldedCount > 0 && !searchBypassActive) {
        this.groupFoldBadgeEl.hidden = false;
        this.groupFoldBadgeEl.textContent = `-${counts.foldedCount}`;
      } else {
        this.groupFoldBadgeEl.hidden = true;
      }
    }
  }

  private toggleChainPopover(
    anchorEl: HTMLElement,
    headRow: LibraryRowInfo,
    headVm: HistoryRowViewModel,
    rowByIndex: Map<number, LibraryRowInfo>,
    vmByIndex: Map<number, HistoryRowViewModel>
  ): void {
    const chainKey = `${headVm.chainRootId ?? headRow.index}:${headRow.index}`;
    if (this.popoverEl && this.popoverChainKey === chainKey) {
      this.closePopover();
      return;
    }

    const entries: ChainPopoverEntry[] = [
      {
        row: headRow,
        isHead: true,
        isTransferred: headVm.isTransferred,
        isPinned: headVm.isPinned,
      },
    ];

    for (const member of headVm.foldedMembers) {
      const memberRow = rowByIndex.get(member.rowIndex);
      if (!memberRow) continue;
      const memberVm = vmByIndex.get(member.rowIndex);
      entries.push({
        row: memberRow,
        isHead: false,
        isTransferred: member.isTransferred,
        isPinned: Boolean(memberVm?.isPinned),
      });
    }

    // Order newest -> oldest by row index
    entries.sort((a, b) => a.row.index - b.row.index);

    this.closePopover();
    this.popoverAnchorEl = anchorEl;
    this.popoverChainKey = chainKey;

    const renamePrefix = this.cb.getRenamePrefix();
    const cleanHeadTitle =
      stripTransferPrefix(headRow.title, renamePrefix) || headRow.title || 'Chat Chain';

    const listEl = h(
      'div',
      { className: 'aispp-ho-pop-list' },
      entries.map((entry) => {
        const displayTitle = entry.row.title || entry.row.promptId || 'Untitled prompt';
        return h(
          'button',
          {
            type: 'button',
            className: `aispp-ho-pop-item${entry.isHead ? ' is-head' : ''}`,
            title: displayTitle,
            onClick: () => {
              this.closePopover();
              this.ctx.adapter.actions.openLibraryRow(entry.row);
            },
          },
          h(
            'div',
            { className: 'aispp-ho-pop-item-main' },
            h(
              'div',
              { className: 'aispp-ho-pop-item-title' },
              entry.isPinned ? '📌 ' : '',
              displayTitle
            ),
            h(
              'div',
              { className: 'aispp-ho-pop-item-meta' },
              entry.isHead
                ? h('span', { className: 'aispp-ho-pop-tag is-latest' }, 'Latest')
                : null,
              entry.isTransferred
                ? h('span', { className: 'aispp-ho-pop-tag is-transferred' }, '[TRANSFERRED]')
                : null,
              entry.row.updatedText
                ? h('span', { className: 'aispp-ho-pop-updated' }, entry.row.updatedText)
                : null
            )
          ),
          h('span', { className: 'aispp-ho-pop-open', 'aria-hidden': 'true' }, '↗')
        );
      })
    );

    const popover = h(
      'div',
      {
        className: 'aispp-ho-popover',
        role: 'dialog',
        'aria-label': `Lineage chain for ${cleanHeadTitle}`,
      },
      h(
        'div',
        { className: 'aispp-ho-pop-head' },
        h(
          'div',
          { className: 'aispp-ho-pop-head-copy' },
          h('span', { className: 'aispp-ho-pop-title' }, cleanHeadTitle),
          h('span', { className: 'aispp-lineage-step-chip' }, `${entries.length} chats`)
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-icon-btn',
            'aria-label': 'Close chain popover',
            onClick: () => this.closePopover(),
          },
          '✕'
        )
      ),
      listEl,
      h(
        'div',
        { className: 'aispp-ho-pop-foot' },
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-sm',
            onClick: () => {
              const rootId = headVm.chainRootId ?? undefined;
              this.closePopover();
              this.cb.onOpenLineageMap(rootId);
            },
          },
          '🗺 Open in Map'
        )
      )
    );

    this.popoverEl = popover;
    this.ctx.ui.mountFloatingPanel(CHAIN_POPOVER_PANEL_ID, popover);
    this.positionPopover();
    this.bindPopoverDismiss();
  }

  private positionPopover(): void {
    if (!this.popoverEl || !this.popoverAnchorEl) return;
    if (!this.popoverAnchorEl.isConnected) {
      this.closePopover();
      return;
    }

    const anchor = this.popoverAnchorEl.getBoundingClientRect();
    const popRect = this.popoverEl.getBoundingClientRect();
    const viewport = getViewportSize();
    const popW = popRect.width || 350;
    const popH = popRect.height || 240;
    const pad = 10;

    let left = anchor.left;
    if (left + popW + pad > viewport.width) {
      left = viewport.width - popW - pad;
    }
    left = Math.max(pad, left);

    const spaceBelow = viewport.height - anchor.bottom - pad;
    let top =
      spaceBelow >= popH + 8 || spaceBelow >= anchor.top - pad
        ? anchor.bottom + 8
        : anchor.top - popH - 8;
    top = Math.max(pad, Math.min(viewport.height - popH - pad, top));

    this.popoverEl.style.left = `${Math.round(left)}px`;
    this.popoverEl.style.top = `${Math.round(top)}px`;
  }

  private bindPopoverDismiss(): void {
    const unsubPointer = this.ctx.timers.addEventListener(
      document,
      'pointerdown',
      (e: PointerEvent) => {
        if (!this.popoverEl) return;
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
        if (
          path.includes(this.popoverEl) ||
          (this.popoverAnchorEl && path.includes(this.popoverAnchorEl))
        ) {
          return;
        }
        this.closePopover();
      },
      true
    );

    const unsubKey = this.ctx.timers.addEventListener(document, 'keydown', (e: KeyboardEvent) => {
      if (!this.popoverEl) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const anchor = this.popoverAnchorEl;
        this.closePopover();
        anchor?.focus();
      }
    });

    const unsubResize = listenViewportResize(() => {
      this.positionPopover();
    }, this.ctx.timers);

    this.unbindPopoverDismiss = [unsubPointer, unsubKey, unsubResize];
  }

  closePopover(): void {
    for (const unbind of this.unbindPopoverDismiss) {
      unbind();
    }
    this.unbindPopoverDismiss = [];
    if (this.popoverEl) {
      this.ctx.ui.unmountFloatingPanel(CHAIN_POPOVER_PANEL_ID);
      this.popoverEl = null;
    }
    this.popoverAnchorEl = null;
    this.popoverChainKey = null;
  }

  /** Exposed for tests to verify toolbar shadow DOM rendering cleanly. */
  getToolbarShadowRoot(): ShadowRoot | null {
    return this.toolbarShadow;
  }
}
