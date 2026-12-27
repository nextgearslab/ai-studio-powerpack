import type { PluginContext } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import { getViewportSize, listenViewportResize } from '../../core/ui/position';
import { normalizePinnedChats, type PinnedChat } from '../real-links/pins';
import type { ChatStatsMap } from './chat-stats';
import {
  buildHistoryChainPopoverModel,
  organizeHistoryRows,
  type HistoryBucketJumpTarget,
  type HistoryChainPopoverModel,
  type HistoryFilter,
  type HistoryFilterCounts,
  type HistoryRowInput,
} from './history-logic';
import type { LineageStore } from './lineage';
import { isPlainLeftClick } from './lineage-ui';
import type { HandoffHistoryEntry, HandoffWorkflowSettings } from './state';

const REAL_LINKS_PLUGIN_ID = 'real-links';
const REAL_LINKS_PINS_KEY = 'pins';
const CHAIN_POPOVER_PANEL_ID = 'history-chain-popover';
const NEW_CHAT_HREF = '/prompts/new_chat';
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
  color-scheme: dark;
  --ho-bg: #1e1f24;
  --ho-surface: #282a30;
  --ho-surface-hover: #32353d;
  --ho-border: rgba(255, 255, 255, 0.12);
  --ho-text: #e8eaed;
  --ho-muted: #9aa0a6;
  --ho-accent: #8ab4f8;
  --ho-accent-bg: rgba(138, 180, 248, 0.16);
  --ho-accent-border: rgba(138, 180, 248, 0.55);
  --ho-primary-bg: #8ab4f8;
  --ho-primary-hover: #a8c7fa;
  --ho-primary-text: #0b1b34;
  --ho-amber: #fdd663;
  --ho-amber-bg: rgba(253, 214, 99, 0.14);
  --ho-amber-border: rgba(253, 214, 99, 0.42);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: nowrap;
  gap: 6px 10px;
  min-height: 42px;
  padding: 6px 10px;
  border-radius: 12px;
  background: var(--ho-bg);
  border: 1px solid var(--ho-border);
  color: var(--ho-text);
  white-space: nowrap;
}

.aispp-ho-bar[data-theme="light"] {
  color-scheme: light;
  --ho-bg: #f8f9fa;
  --ho-surface: #ffffff;
  --ho-surface-hover: #eef2f6;
  --ho-border: rgba(60, 64, 67, 0.18);
  --ho-text: #202124;
  --ho-muted: #5f6368;
  --ho-accent: #1a73e8;
  --ho-accent-bg: rgba(26, 115, 232, 0.12);
  --ho-accent-border: rgba(26, 115, 232, 0.45);
  --ho-primary-bg: #1a73e8;
  --ho-primary-hover: #1765cc;
  --ho-primary-text: #ffffff;
  --ho-amber: #b06000;
  --ho-amber-bg: rgba(249, 171, 0, 0.14);
  --ho-amber-border: rgba(249, 171, 0, 0.45);
}

.aispp-ho-left,
.aispp-ho-right {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  flex-shrink: 0;
  gap: 4px;
}

.aispp-ho-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--ho-border);
  background: var(--ho-surface);
  color: var(--ho-muted);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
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
  gap: 4px;
  height: 28px;
  padding: 0 9px;
  border-radius: 999px;
  background: var(--ho-amber-bg);
  border: 1px solid var(--ho-amber-border);
  color: var(--ho-amber);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  flex-shrink: 0;
}

.aispp-ho-search-pill[hidden] {
  display: none;
}

.aispp-ho-fold-badge {
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 999px;
  background: rgba(138, 180, 248, 0.2);
  color: var(--ho-accent);
  white-space: nowrap;
}

.aispp-ho-jump-select {
  height: 28px;
  max-width: 128px;
  padding: 0 6px 0 8px;
  border-radius: 999px;
  border: 1px solid var(--ho-border);
  background-color: var(--ho-surface);
  color: var(--ho-muted);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  text-overflow: ellipsis;
  transition: background-color 0.13s ease, border-color 0.13s ease, color 0.13s ease;
}

.aispp-ho-jump-select:hover {
  background-color: var(--ho-surface-hover);
  color: var(--ho-text);
}

.aispp-ho-jump-select:focus-visible {
  outline: 2px solid var(--ho-accent);
  outline-offset: 2px;
}

.aispp-ho-jump-select[hidden] {
  display: none;
}

.aispp-ho-jump-select option {
  background-color: var(--ho-surface);
  color: var(--ho-text);
}

.aispp-ho-new-chat {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: var(--ho-primary-bg);
  color: var(--ho-primary-text);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1;
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
  transition: background 0.13s ease, filter 0.13s ease;
}

.aispp-ho-new-chat:hover {
  background: var(--ho-primary-hover);
}

.aispp-ho-new-chat:focus-visible {
  outline: 2px solid var(--ho-accent);
  outline-offset: 2px;
}

@media (max-width: 960px) {
  .aispp-ho-bar {
    flex-wrap: wrap;
    gap: 6px 8px;
  }

  .aispp-ho-left,
  .aispp-ho-right {
    flex-wrap: wrap;
    flex-shrink: 1;
  }
}
`;

export interface HistoryOrganizerCallbacks {
  getLineageStore: () => LineageStore;
  getChatStats?: () => ChatStatsMap;
  getHistorySync?: () => HandoffHistoryEntry[];
  getHistory?: () => Promise<HandoffHistoryEntry[]>;
  getRenamePrefix: () => string;
  isEnabled: () => boolean;
  isGroupChainsEnabled: () => boolean;
  onToggleGroupChains: (next: boolean) => void;
  isCompactViewEnabled?: () => boolean;
  onToggleCompactView?: (next: boolean) => void;
  onOpenLineageMap: (chainRootId?: string) => void;
  onNavigate?: (chatId: string) => void;
  onCopyBrief?: (text: string) => Promise<void> | void;
  onEnsureStatsBackfilled?: () => Promise<boolean>;
}

export class HistoryPageOrganizer {
  private readonly ctx: PluginContext<HandoffWorkflowSettings>;
  private readonly cb: HistoryOrganizerCallbacks;

  private active = false;
  private filter: HistoryFilter = 'all';
  private pins: PinnedChat[] = [];
  private pinsHandlerAvailable = false;
  private unsubPins: (() => void) | null = null;
  private unsubPinsAvailability: (() => void) | null = null;

  private toolbarHostEl: HTMLDivElement | null = null;
  private toolbarShadow: ShadowRoot | null = null;
  private toolbarBarEl: HTMLDivElement | null = null;
  private filterButtons = new Map<HistoryFilter, { btn: HTMLButtonElement; countEl: HTMLSpanElement }>();
  private searchPillEl: HTMLSpanElement | null = null;
  private jumpSelectEl: HTMLSelectElement | null = null;
  private compactToggleBtn: HTMLButtonElement | null = null;
  private groupToggleBtn: HTMLButtonElement | null = null;
  private groupFoldBadgeEl: HTMLSpanElement | null = null;
  private lastBucketTargets: HistoryBucketJumpTarget[] = [];
  private lastBucketJumpSig = '';

  private observedTarget: HTMLElement | null = null;
  private observer: MutationObserver | null = null;
  private debounceTimerId = -1;
  private mountRetryTimerIds: number[] = [];

  private boundSearchInput: HTMLInputElement | null = null;
  private unbindSearchListeners: Array<() => void> = [];

  private popoverEl: HTMLDivElement | null = null;
  private popoverAnchorEl: HTMLElement | null = null;
  private popoverChainKey: string | null = null;
  private popoverChainRootId: string | null = null;
  private unbindPopoverDismiss: Array<() => void> = [];
  private copyFeedbackTimerIds: number[] = [];
  private historyCache: HandoffHistoryEntry[] = [];
  private lastRowInputs: HistoryRowInput[] = [];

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
          this.organizeNow();
        }
      }
    );

    let available = false;
    this.ctx.bus.emit('pins:query-availability', {
      onRespond: (ok) => {
        if (ok) available = true;
      },
    });
    this.pinsHandlerAvailable = available;
    this.unsubPinsAvailability = this.ctx.bus.on('pins:availability', ({ available: nextAvail }) => {
      if (this.pinsHandlerAvailable === nextAvail) return;
      this.pinsHandlerAvailable = nextAvail;
      if (this.active) {
        this.organizeNow();
      }
    });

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

  handleTelemetryUpdated(): void {
    if (this.active) {
      this.scheduleOrganize(50);
    }
  }

  handleHistoryUpdated(): void {
    if (this.cb.getHistorySync) {
      this.historyCache = this.cb.getHistorySync();
    }
    if (this.active && this.popoverEl && this.popoverChainRootId) {
      this.refreshOpenPopover();
    }
  }

  dispose(): void {
    this.deactivate();
    this.unsubPins?.();
    this.unsubPins = null;
    this.unsubPinsAvailability?.();
    this.unsubPinsAvailability = null;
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
    if (this.cb.onEnsureStatsBackfilled) {
      void this.cb.onEnsureStatsBackfilled().then((changed) => {
        if (changed && this.active) {
          this.scheduleOrganize(30);
        }
      });
    }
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

      this.jumpSelectEl = h(
        'select',
        {
          className: 'aispp-ho-jump-select',
          'aria-label': 'Jump to date section',
          title: 'Jump straight to a visible date section',
          hidden: true,
          onChange: () => {
            this.handleJumpSelectChange();
          },
        },
        h('option', { value: '' }, 'Jump to…')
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

      const compactActive = Boolean(this.cb.isCompactViewEnabled?.());
      this.compactToggleBtn = h(
        'button',
        {
          type: 'button',
          className: `aispp-ho-chip${compactActive ? ' is-active' : ''}`,
          'aria-pressed': String(compactActive),
          title: 'Tighten row vertical spacing to fit more chats per screen',
          onClick: () => {
            const next = !Boolean(this.cb.isCompactViewEnabled?.());
            this.cb.onToggleCompactView?.(next);
          },
        },
        'Compact'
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

      const newChatLink = h(
        'a',
        {
          href: NEW_CHAT_HREF,
          className: 'aispp-ho-new-chat',
          title: 'Start a new chat (middle-click for new tab)',
        },
        '+ New Chat'
      );

      this.toolbarBarEl = h(
        'div',
        {
          className: 'aispp-ho-bar',
          role: 'region',
          'aria-label': 'History organizer controls',
        },
        h('div', { className: 'aispp-ho-left', role: 'group', 'aria-label': 'Filter history' }, ...filterEls, this.searchPillEl),
        h(
          'div',
          { className: 'aispp-ho-right' },
          this.jumpSelectEl,
          this.compactToggleBtn,
          this.groupToggleBtn,
          mapBtn,
          newChatLink
        )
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
    this.jumpSelectEl = null;
    this.compactToggleBtn = null;
    this.groupToggleBtn = null;
    this.groupFoldBadgeEl = null;
    this.lastBucketTargets = [];
    this.lastBucketJumpSig = '';
  }

  private organizeNow(): void {
    if (!this.active) return;

    const rows = this.ctx.adapter.selectors.getLibraryRows(document);
    const searchQuery = this.ctx.adapter.selectors.getLibrarySearchQuery(document);
    const groupChains = this.cb.isGroupChainsEnabled();
    const compactView = Boolean(this.cb.isCompactViewEnabled?.());
    const renamePrefix = this.cb.getRenamePrefix();
    const chatStats = this.cb.getChatStats?.() ?? {};

    if (typeof this.ctx.adapter.actions.setLibraryCompactMode === 'function') {
      this.ctx.adapter.actions.setLibraryCompactMode(document, compactView);
    }

    const rowInputs: HistoryRowInput[] = rows.map((r) => ({
      index: r.index,
      title: r.title,
      promptId: r.promptId,
      updatedText: r.updatedText,
      updatedTimestampRaw: r.updatedTimestampRaw ?? null,
    }));

    const result = organizeHistoryRows({
      rows: rowInputs,
      lineage: this.cb.getLineageStore(),
      pins: this.pins,
      filter: this.filter,
      groupChains,
      searchQuery,
      renamePrefix,
      chatStats,
    });

    this.lastRowInputs = rowInputs.map((input, idx) => ({
      ...input,
      promptId: result.viewModels[idx]?.resolvedPromptId ?? input.promptId,
    }));

    this.updateToolbarUI(
      result.counts,
      result.searchBypassActive,
      groupChains,
      compactView,
      result.bucketTargets
    );

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const vm = result.viewModels[i];

      this.ctx.adapter.actions.setLibraryRowHidden(row.rowEl, !vm.visible);

      if (typeof this.ctx.adapter.actions.syncLibraryRowBucket === 'function') {
        this.ctx.adapter.actions.syncLibraryRowBucket(
          row,
          vm.visible ? vm.bucketHeader : null,
          vm.isFirstVisibleBucket
        );
      }

      if (typeof this.ctx.adapter.actions.syncLibraryRowUpdatedCell === 'function') {
        this.ctx.adapter.actions.syncLibraryRowUpdatedCell(
          row,
          vm.updatedDisplay
            ? {
                primaryText: vm.updatedDisplay.primaryText,
                subText: vm.updatedDisplay.subText,
                tooltip: vm.updatedDisplay.tooltip,
                isEstimated: vm.updatedDisplay.isEstimated,
              }
            : null
        );
      }

      const pill = vm.chainPill;
      const isUnlinkedTransferred = vm.isTransferred && vm.chainId === null;
      const showRowPinButton = this.pinsHandlerAvailable && Boolean(vm.pinTargetId);

      if (typeof this.ctx.adapter.actions.syncLibraryRowPinButton === 'function') {
        if (showRowPinButton && vm.pinTargetId) {
          const targetId = vm.pinTargetId;
          const targetTitle = vm.pinTargetTitle ?? row.title;
          const isPinnedVisual = vm.isChainPinned;
          this.ctx.adapter.actions.syncLibraryRowPinButton(
            row,
            {
              isPinned: isPinnedVisual,
              title: isPinnedVisual ? 'Unpin chat' : 'Pin chat',
            },
            {
              onToggle: () => {
                this.ctx.bus.emit('pins:toggle', {
                  id: targetId,
                  title: targetTitle,
                  followLineage: true,
                });
              },
            }
          );
        } else {
          this.ctx.adapter.actions.syncLibraryRowPinButton(row, null);
        }
      }

      this.ctx.adapter.actions.syncLibraryRowBadges(
        row,
        {
          isPinned: showRowPinButton ? false : vm.isPinned || vm.isChainPinned,
          chainCount: pill ? pill.stepCount : 0,
          chainLabel: pill?.label,
          chainTitle: pill?.tooltip,
          chainTone: pill?.tone,
          chainMetaText: pill?.turnsLabel ?? undefined,
          chainCustomTitle: pill?.customChainTitle ?? undefined,
          showArchived: isUnlinkedTransferred,
          showLink: isUnlinkedTransferred,
          metaItems: vm.singleChatMeta.length > 0 ? vm.singleChatMeta : undefined,
        },
        {
          onChainBadgeClick:
            pill && vm.chainRootId
              ? (anchorEl) => {
                  this.toggleChainPopover(anchorEl, vm.chainRootId!, row.index);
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

    if (this.popoverEl && this.popoverChainRootId) {
      this.refreshOpenPopover();
    }
  }

  private updateToolbarUI(
    counts: HistoryFilterCounts,
    searchBypassActive: boolean,
    groupChains: boolean,
    compactView: boolean,
    bucketTargets: HistoryBucketJumpTarget[]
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

    if (this.compactToggleBtn) {
      this.compactToggleBtn.classList.toggle('is-active', compactView);
      this.compactToggleBtn.setAttribute('aria-pressed', String(compactView));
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

    this.syncJumpSelect(bucketTargets);
  }

  private syncJumpSelect(bucketTargets: HistoryBucketJumpTarget[]): void {
    this.lastBucketTargets = bucketTargets;
    const select = this.jumpSelectEl;
    if (!select) return;

    if (bucketTargets.length < 2) {
      select.hidden = true;
      if (this.lastBucketJumpSig !== '') {
        this.lastBucketJumpSig = '';
        clearChildren(select);
        select.appendChild(h('option', { value: '' }, 'Jump to…'));
      }
      select.value = '';
      select.selectedIndex = 0;
      return;
    }

    select.hidden = false;
    const sig = bucketTargets.map((t) => `${t.bucketKey}:${t.label}`).join('|');
    if (sig !== this.lastBucketJumpSig) {
      this.lastBucketJumpSig = sig;
      clearChildren(select);
      select.appendChild(h('option', { value: '' }, 'Jump to…'));
      for (const target of bucketTargets) {
        select.appendChild(h('option', { value: target.bucketKey }, target.label));
      }
      select.value = '';
      select.selectedIndex = 0;
    }
  }

  private handleJumpSelectChange(): void {
    const select = this.jumpSelectEl;
    if (!select) return;
    const selectedKey = select.value;
    select.value = '';
    select.selectedIndex = 0;
    if (!selectedKey) return;

    const target = this.lastBucketTargets.find((t) => t.bucketKey === selectedKey);
    if (!target) return;

    this.closePopover();
    if (typeof this.ctx.adapter.actions.scrollToLibraryBucket === 'function') {
      this.ctx.adapter.actions.scrollToLibraryBucket(target.label, document, target.rowIndex);
    }
  }

  private toggleChainPopover(
    anchorEl: HTMLElement,
    chainRootId: string,
    rowIndex: number
  ): void {
    const chainKey = `${chainRootId}:${rowIndex}`;
    if (this.popoverEl && this.popoverChainKey === chainKey) {
      this.closePopover();
      return;
    }

    if (this.cb.getHistorySync) {
      this.historyCache = this.cb.getHistorySync();
    }

    const model = this.buildPopoverModel(chainRootId);
    if (!model) {
      this.closePopover();
      return;
    }

    this.closePopover();
    this.popoverAnchorEl = anchorEl;
    this.popoverChainKey = chainKey;
    this.popoverChainRootId = chainRootId;

    const popover = this.renderPopover(model);
    this.popoverEl = popover;
    this.ctx.ui.mountFloatingPanel(CHAIN_POPOVER_PANEL_ID, popover);
    this.positionPopover();
    this.bindPopoverDismiss();

    if (this.cb.getHistory) {
      const openedEl = popover;
      void this.cb.getHistory().then((entries) => {
        if (this.popoverEl !== openedEl) return;
        const prevSig = this.historyCache.map((hItem) => hItem.id).join(',');
        const nextSig = entries.map((hItem) => hItem.id).join(',');
        this.historyCache = entries;
        if (prevSig !== nextSig) {
          this.refreshOpenPopover();
        }
      });
    }

    if (this.cb.onEnsureStatsBackfilled) {
      const openedEl = popover;
      void this.cb.onEnsureStatsBackfilled().then((changed) => {
        if (changed && this.popoverEl === openedEl) {
          this.refreshOpenPopover();
        }
      });
    }
  }

  private buildPopoverModel(chainRootId: string): HistoryChainPopoverModel | null {
    return buildHistoryChainPopoverModel({
      chainRootId,
      lineage: this.cb.getLineageStore(),
      chatStats: this.cb.getChatStats?.() ?? {},
      history: this.historyCache,
      pins: this.pins,
      rows: this.lastRowInputs,
      renamePrefix: this.cb.getRenamePrefix(),
    });
  }

  private refreshOpenPopover(): void {
    if (!this.popoverEl || !this.popoverChainRootId || !this.popoverAnchorEl) return;
    if (!this.popoverAnchorEl.isConnected) {
      this.closePopover();
      return;
    }
    const model = this.buildPopoverModel(this.popoverChainRootId);
    if (!model) {
      this.closePopover();
      return;
    }
    this.clearCopyFeedbackTimers();
    const nextEl = this.renderPopover(model);
    this.popoverEl = nextEl;
    this.ctx.ui.mountFloatingPanel(CHAIN_POPOVER_PANEL_ID, nextEl);
    this.positionPopover();
  }

  private navigateToPrompt(promptId: string, href: string): void {
    if (this.cb.onNavigate) {
      this.cb.onNavigate(promptId);
      return;
    }
    if (typeof this.ctx.adapter.actions.navigateToPrompt === 'function') {
      this.ctx.adapter.actions.navigateToPrompt(promptId);
      return;
    }
    try {
      location.assign(href);
    } catch {
      // ignore in restricted environments
    }
  }

  private renderPopover(model: HistoryChainPopoverModel): HTMLDivElement {
    const isBranched = model.branchCount > 0;

    const summaryStrip =
      model.summaryChips.length > 0
        ? h(
            'div',
            {
              className: 'aispp-ho-pop-summary',
              role: 'region',
              'aria-label': 'Chain telemetry summary',
            },
            model.summaryChips.map((chip) =>
              h(
                'span',
                {
                  className: `aispp-lineage-stat-chip${chip.kind === 'cost' ? ' is-cost' : ''}`,
                  title: chip.tooltip,
                },
                chip.label
              )
            )
          )
        : null;

    const timelineItems = model.steps.map((step) => {
      const rolePills: HTMLElement[] = [];
      if (step.isRoot) {
        rolePills.push(h('span', { className: 'aispp-lineage-pill is-og is-micro' }, 'OG'));
      }
      if (step.isLatest) {
        rolePills.push(h('span', { className: 'aispp-lineage-pill is-latest is-micro' }, 'Latest'));
      }
      if (step.isTransferred) {
        rolePills.push(
          h('span', { className: 'aispp-lineage-pill is-transferred is-micro' }, 'Transferred')
        );
      }

      let copyBtn: HTMLButtonElement | null = null;
      if (step.briefText) {
        const briefToCopy = step.briefText;
        const copyTitle = step.briefSizeLabel
          ? `Copy handoff brief (${step.briefSizeLabel})`
          : 'Copy handoff brief';
        let resetTimerId = -1;
        const btn = h(
          'button',
          {
            type: 'button',
            className: 'aispp-lineage-tl-copy',
            title: copyTitle,
            'aria-label': `Copy handoff brief for step #${step.stepNumber}`,
            onClick: (e: MouseEvent) => {
              e.preventDefault();
              e.stopPropagation();
              void this.cb.onCopyBrief?.(briefToCopy);
              btn.textContent = 'Copied';
              btn.classList.add('is-copied');
              if (resetTimerId !== -1) {
                this.ctx.timers.clearTimeout(resetTimerId);
              }
              resetTimerId = this.ctx.timers.setTimeout(() => {
                resetTimerId = -1;
                if (btn.isConnected) {
                  btn.textContent = 'Copy';
                  btn.classList.remove('is-copied');
                }
              }, 1500);
              this.copyFeedbackTimerIds.push(resetTimerId);
            },
          },
          'Copy'
        );
        copyBtn = btn;
      }

      const linkEl = h(
        'a',
        {
          href: step.href,
          rel: 'noopener',
          className: 'aispp-lineage-tl-link',
          title: step.rawTitle,
          onClick: (e: MouseEvent) => {
            if (!isPlainLeftClick(e)) {
              return;
            }
            e.preventDefault();
            this.closePopover();
            this.navigateToPrompt(step.promptId, step.href);
          },
        },
        step.displayTitle
      );

      const hasMeta = Boolean(step.statsSummary) || Boolean(step.relativeTime);
      const indentPx = isBranched ? Math.min(3, Math.max(0, step.depth - 1)) * 10 : 0;

      return h(
        'div',
        {
          className: `aispp-lineage-tl-item${step.isLatest ? ' is-latest' : ''}`,
          role: 'listitem',
          dataset: { promptId: step.promptId },
          style: indentPx > 0 ? { paddingLeft: `${indentPx}px` } : undefined,
        },
        h(
          'div',
          { className: 'aispp-lineage-tl-rail', 'aria-hidden': 'true' },
          h('span', { className: `aispp-lineage-tl-dot${step.isLatest ? ' is-latest' : ''}` })
        ),
        h(
          'div',
          { className: 'aispp-lineage-tl-content' },
          h(
            'div',
            { className: 'aispp-lineage-tl-top' },
            h('span', { className: 'aispp-lineage-step-badge is-mini' }, `#${step.stepNumber}`),
            step.isPinned
              ? h(
                  'span',
                  {
                    className: 'aispp-ho-pop-pin',
                    title: 'Pinned chat',
                    'aria-label': 'Pinned chat',
                  },
                  '📌'
                )
              : null,
            linkEl,
            copyBtn
              ? h('span', { className: 'aispp-lineage-tl-right' }, copyBtn)
              : null
          ),
          rolePills.length > 0
            ? h('div', { className: 'aispp-lineage-tl-pills' }, rolePills)
            : null,
          hasMeta
            ? h(
                'div',
                { className: 'aispp-ho-pop-step-meta' },
                step.statsSummary
                  ? h(
                      'span',
                      { className: 'aispp-lineage-tl-stats', title: step.statsTooltip },
                      step.statsSummary
                    )
                  : null,
                step.statsSummary && step.relativeTime
                  ? h('span', { className: 'aispp-ho-pop-meta-sep', 'aria-hidden': 'true' }, '·')
                  : null,
                step.relativeTime
                  ? h(
                      'span',
                      { className: 'aispp-lineage-pop-row-meta', title: step.timeTooltip },
                      step.relativeTime
                    )
                  : null
              )
            : null,
          step.note
            ? h(
                'div',
                { className: 'aispp-lineage-tl-note', title: step.note },
                `📝 ${step.note}`
              )
            : null
        )
      );
    });

    return h(
      'div',
      {
        className: 'aispp-ho-popover',
        role: 'dialog',
        'aria-label': `Lineage chain for ${model.headerTitle}`,
      },
      h(
        'div',
        { className: 'aispp-ho-pop-head' },
        h(
          'div',
          { className: 'aispp-ho-pop-head-main' },
          h(
            'div',
            { className: 'aispp-ho-pop-head-copy' },
            h(
              'span',
              { className: 'aispp-ho-pop-title', title: model.headerTitle },
              model.headerTitle
            ),
            h('span', { className: 'aispp-lineage-step-chip' }, model.countBadgeText)
          ),
          model.ogSubtitle
            ? h(
                'div',
                { className: 'aispp-ho-pop-subtitle', title: model.ogSubtitle },
                model.ogSubtitle
              )
            : null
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
      summaryStrip,
      h(
        'div',
        {
          className: 'aispp-lineage-timeline aispp-ho-pop-timeline',
          role: 'list',
          'aria-label': 'Chain timeline',
        },
        timelineItems
      ),
      h(
        'div',
        { className: 'aispp-ho-pop-foot' },
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-sm',
            onClick: () => {
              const rootId = model.chainRootId;
              this.closePopover();
              this.cb.onOpenLineageMap(rootId);
            },
          },
          '🗺 Open in Map'
        )
      )
    );
  }

  private clearCopyFeedbackTimers(): void {
    for (const id of this.copyFeedbackTimerIds) {
      this.ctx.timers.clearTimeout(id);
    }
    this.copyFeedbackTimerIds = [];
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
    this.clearCopyFeedbackTimers();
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
    this.popoverChainRootId = null;
  }

  /** Exposed for tests to verify toolbar shadow DOM rendering cleanly. */
  getToolbarShadowRoot(): ShadowRoot | null {
    return this.toolbarShadow;
  }
}
