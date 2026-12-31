import { OVERLAY_LINK_CLASS } from '../../adapters/aistudio/selectors';
import type { SidebarPinnedItem, SidebarRecentItem } from '../../adapters/aistudio/types';
import type {
  PinsToggleEvent,
  PluginContext,
  PowerpackPlugin,
  UsageTurnRecordedEvent,
} from '../../core/types';
import type { SavedRunConfig } from '../config-save';
import { normalizeChatStatsMap, type ChatStatsMap } from '../handoff-workflow/chat-stats';
import { parseNativeLibraryUpdatedDate } from '../handoff-workflow/history-logic';
import { normalizeLineageStore, type LineageStore } from '../handoff-workflow/lineage';
import {
  HANDOFF_CHAT_STATS_KEY,
  HANDOFF_LINEAGE_KEY,
  HANDOFF_PLUGIN_ID,
  PINS_DATA_KEY,
  PIN_SORT_MODE_LABELS,
  buildPromptHref,
  findMatchingPinForChat,
  getPinDisplayLabel,
  getStepNumberInResolvedPin,
  isChatPinned,
  isPinActiveForChat,
  movePinByDelta,
  normalizePinAutoSortMode,
  normalizePinnedChats,
  renamePin,
  reorderPin,
  resolvePinTarget,
  setPinFollowLineage,
  sortPins,
  syncPinTitle,
  togglePin,
  type PinAutoSortMode,
  type PinnedChat,
} from './pins';
import { PinsManagerDialog, REAL_LINKS_PINS_CSS } from './pins-ui';
import {
  DEFAULT_RECENT_DROPDOWN_LIMIT,
  MAX_RECENT_CHATS,
  RECENTS_DATA_KEY,
  areRecentChatListsEqual,
  buildRecentDropdownItems,
  extractRecentChatsFromChatStats,
  formatCompactAge,
  isGenericRecentTitle,
  isValidRecentPromptId,
  mergeRecentChats,
  normalizeRecentChats,
  upsertRecentChat,
  type RecentChatEntry,
} from './recent-chats';

export interface RealLinksSettings extends Record<string, unknown> {
  includeSavedModelOnPlayground: boolean;
  sidebarPinsCollapsed: boolean;
  sidebarHistoryExpanded: boolean;
  pinSortMode: PinAutoSortMode;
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
const PINS_STYLE_ID = 'pins';
const PINS_DIALOG_ID = 'pins-manager';
const QA_PIN_CURRENT_ID = 'pin-current-chat';
const QA_MANAGE_PINS_ID = 'manage-pinned-chats';
const QA_PIN_JUMP_PREFIX = 'pin-jump:';

class RealLinksController {
  private ctx: PluginContext<RealLinksSettings> | null = null;
  private settings: RealLinksSettings = {
    includeSavedModelOnPlayground: true,
    sidebarPinsCollapsed: false,
    sidebarHistoryExpanded: false,
    pinSortMode: 'manual',
  };
  private learnedRoutes: Record<string, string> = {};
  private pins: PinnedChat[] = [];
  private recents: RecentChatEntry[] = [];
  private lineageStore: LineageStore | null = null;
  private chatStats: ChatStatsMap = {};
  private savedModel: string | null = null;
  private lastClickedSidebarItem: { label: string; ts: number } | null = null;
  private lastRecordedVisit: { promptId: string; title: string; ts: number } | null = null;
  private scanTimerId = -1;
  private scanRafId = -1;
  private titleSyncTimerIds: number[] = [];
  private librarySyncTimerIds: number[] = [];
  private learnAbort: AbortController | null = null;
  private pinsDialog: PinsManagerDialog | null = null;
  private registeredPinJumpIds = new Set<string>();
  private observedSidebarEl: HTMLElement | null = null;
  private sidebarResizeObserver: ResizeObserver | null = null;
  private lastSidebarCollapsed: boolean | null = null;
  private readonly modifiedHosts = new Map<HTMLElement, string>();

  async init(ctx: PluginContext<RealLinksSettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();
    this.learnedRoutes = await ctx.storage.getData<Record<string, string>>(ROUTES_DATA_KEY, {});
    this.pins = normalizePinnedChats(await ctx.storage.getData<unknown>(PINS_DATA_KEY, []));
    this.recents = normalizeRecentChats(await ctx.storage.getData<unknown>(RECENTS_DATA_KEY, []));
    const initialLineage = await ctx.storage.readExternalData<LineageStore | null>(
      HANDOFF_PLUGIN_ID,
      HANDOFF_LINEAGE_KEY,
      null
    );
    this.lineageStore = initialLineage ? normalizeLineageStore(initialLineage) : null;
    const initialChatStats = await ctx.storage.readExternalData<ChatStatsMap | null>(
      HANDOFF_PLUGIN_ID,
      HANDOFF_CHAT_STATS_KEY,
      null
    );
    this.chatStats = initialChatStats ? normalizeChatStatsMap(initialChatStats) : {};
    await this.bootstrapRecentsFromChatStats();
    this.learnAbort = ctx.timers.createAbortController();

    const configData = await ctx.storage.readExternalData<SavedRunConfig | null>(
      'config-save',
      'savedConfig',
      null
    );
    this.savedModel = configData?.model ?? null;

    ctx.ui.addStyleSheet(PINS_STYLE_ID, REAL_LINKS_PINS_CSS);

    this.pinsDialog = new PinsManagerDialog({
      getPins: () => this.getOrderedPins(),
      getLineageStore: () => this.lineageStore,
      getCurrentChatId: () => ctx.adapter.selectors.getPromptIdFromLocation(),
      getSortMode: () => this.getActiveSortMode(),
      onTogglePinCurrent: () => this.togglePinCurrentChat(),
      onRenamePin: (id, label) => this.handleRenamePin(id, label),
      onToggleFollowLineage: (id, nextVal) => this.handleToggleFollowLineage(id, nextVal),
      onUnpin: (id) => this.handleUnpin(id),
      onMovePin: (id, delta) => this.handleMovePin(id, delta),
      onReorderPin: (sourceId, targetId, pos) => this.handleReorderPin(sourceId, targetId, pos),
      onSetSortMode: (mode) => this.handleSetPinSortMode(mode),
      onRefreshLineage: () => this.refreshLineageStore(),
    });
    ctx.ui.mountDialog(PINS_DIALOG_ID, this.pinsDialog.getDialog());

    ctx.ui.registerQuickAction({
      id: QA_MANAGE_PINS_ID,
      label: 'Pinned Chats',
      icon: '📌',
      group: 'navigation',
      onClick: () => this.openPinsModal(),
    });

    this.syncPinQuickActions();

    ctx.bus.on('config:model-changed', ({ model }) => {
      this.savedModel = model;
      this.scheduleScan();
    });

    ctx.bus.on('route:change', () => {
      void this.onUrlChanged();
    });

    ctx.bus.on('usage:turn-recorded', (ev) => {
      void this.handleTurnRecorded(ev);
    });

    ctx.bus.on('pins:toggle', (ev) => {
      void this.handleTogglePinEvent(ev);
    });

    ctx.bus.on('pins:query-availability', ({ onRespond }) => {
      onRespond(true);
    });

    ctx.bus.emit('pins:availability', { available: true });

    ctx.storage.onSettingsChange((next) => {
      this.settings = {
        ...this.settings,
        ...next,
        pinSortMode: normalizePinAutoSortMode(next.pinSortMode),
      };
      this.renderSidebarPins();
      this.renderSidebarHistoryRecents();
    });

    ctx.storage.onDataChange<Record<string, string>>(ROUTES_DATA_KEY, (next) => {
      this.learnedRoutes = next && typeof next === 'object' ? next : {};
      this.scheduleScan();
    });

    ctx.storage.onDataChange<unknown>(PINS_DATA_KEY, (next) => {
      this.pins = normalizePinnedChats(next);
      this.syncPinQuickActions();
      this.pinsDialog?.render();
      this.renderSidebarPins();
      this.renderSidebarHistoryRecents();
    });

    ctx.storage.onDataChange<unknown>(RECENTS_DATA_KEY, (next) => {
      this.recents = normalizeRecentChats(next);
      this.renderSidebarHistoryRecents();
    });

    ctx.storage.onExternalDataChange<LineageStore | null>(
      HANDOFF_PLUGIN_ID,
      HANDOFF_LINEAGE_KEY,
      (next) => {
        this.lineageStore = next ? normalizeLineageStore(next) : null;
        this.syncPinQuickActions();
        this.renderSidebarPins();
        this.renderSidebarHistoryRecents();
        if (this.pinsDialog?.isOpen()) {
          this.pinsDialog.render();
        }
      }
    );

    ctx.storage.onExternalDataChange<ChatStatsMap | null>(
      HANDOFF_PLUGIN_ID,
      HANDOFF_CHAT_STATS_KEY,
      (next) => {
        this.chatStats = next ? normalizeChatStatsMap(next) : {};
        if (this.getActiveSortMode() !== 'manual') {
          this.syncPinQuickActions();
          this.renderSidebarPins();
          if (this.pinsDialog?.isOpen()) {
            this.pinsDialog.render();
          }
        }
      }
    );

    const startObserving = () => {
      if (!this.ctx || !document.body) return;
      this.ctx.timers.observeMutations(
        document.body,
        { childList: true, subtree: true },
        (mutations) => {
          if (!this.ctx) return;
          for (const m of mutations) {
            if (this.ctx.adapter.selectors.isSidebarRelatedMutation(m)) {
              this.scheduleScan();
              return;
            }
          }
        }
      );
      this.renderSidebarPins();
      this.renderSidebarHistoryRecents();
      this.scanSidebar();
      this.schedulePinTitleSync();
      this.scheduleLibraryRecentsSync();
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
    this.settings = {
      ...next,
      pinSortMode: normalizePinAutoSortMode(next.pinSortMode),
    };
    this.syncPinQuickActions();
    this.renderSidebarPins();
    this.renderSidebarHistoryRecents();
    if (this.pinsDialog?.isOpen()) {
      this.pinsDialog.render();
    }
    this.scheduleScan();
  }

  dispose(): void {
    if (this.ctx && this.scanTimerId !== -1) {
      this.ctx.timers.clearTimeout(this.scanTimerId);
      this.scanTimerId = -1;
    }
    if (this.scanRafId !== -1 && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.scanRafId);
      this.scanRafId = -1;
    }
    this.clearPinTitleSyncTimers();
    this.clearLibrarySyncTimers();
    this.disconnectSidebarResizeObserver();
    this.learnAbort?.abort();
    this.learnAbort = null;

    if (this.ctx) {
      this.ctx.adapter.actions.removeSidebarPinnedSection();
      this.ctx.adapter.actions.removeSidebarRecentSection();
      this.ctx.ui.unregisterQuickAction(QA_PIN_CURRENT_ID);
      this.ctx.ui.unregisterQuickAction(QA_MANAGE_PINS_ID);
      for (const id of this.registeredPinJumpIds) {
        this.ctx.ui.unregisterQuickAction(id);
      }
      this.registeredPinJumpIds.clear();
      this.ctx.ui.unmountDialog(PINS_DIALOG_ID);
      this.ctx.ui.removeStyleSheet(PINS_STYLE_ID);
      this.ctx.bus.emit('pins:availability', { available: false });
    }
    this.pinsDialog = null;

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
    this.lastRecordedVisit = null;
    this.recents = [];
    this.lineageStore = null;
    this.chatStats = {};
    this.ctx = null;
  }

  async getLearnedCount(ctxOverride?: PluginContext<RealLinksSettings>): Promise<number> {
    const ctx = ctxOverride ?? this.ctx;
    if (!ctx) return Object.keys(this.learnedRoutes).length;
    const routes = await ctx.storage.getData<Record<string, string>>(ROUTES_DATA_KEY, {});
    return Object.keys(routes).length;
  }

  async getPinnedCount(ctxOverride?: PluginContext<RealLinksSettings>): Promise<number> {
    const ctx = ctxOverride ?? this.ctx;
    if (!ctx) return this.pins.length;
    const raw = await ctx.storage.getData<unknown>(PINS_DATA_KEY, []);
    return normalizePinnedChats(raw).length;
  }

  async openPinsModal(): Promise<void> {
    await this.pinsDialog?.open();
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

  private getActiveSortMode(): PinAutoSortMode {
    return normalizePinAutoSortMode(this.settings.pinSortMode);
  }

  private applyAutoSortIfEnabled(pins: readonly PinnedChat[]): PinnedChat[] {
    const mode = this.getActiveSortMode();
    if (mode === 'manual' || pins.length < 2) {
      return [...pins];
    }
    return sortPins(pins, mode, {
      lineageStore: this.lineageStore,
      chatStats: this.chatStats,
    });
  }

  private getOrderedPins(): PinnedChat[] {
    return this.applyAutoSortIfEnabled(this.pins);
  }

  private async refreshLineageStore(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const [rawLineage, rawStats] = await Promise.all([
      ctx.storage.readExternalData<LineageStore | null>(
        HANDOFF_PLUGIN_ID,
        HANDOFF_LINEAGE_KEY,
        null
      ),
      ctx.storage.readExternalData<ChatStatsMap | null>(
        HANDOFF_PLUGIN_ID,
        HANDOFF_CHAT_STATS_KEY,
        null
      ),
    ]);
    this.lineageStore = rawLineage ? normalizeLineageStore(rawLineage) : null;
    this.chatStats = rawStats ? normalizeChatStatsMap(rawStats) : {};
    this.syncPinQuickActions();
    this.renderSidebarPins();
    this.renderSidebarHistoryRecents();
  }

  private async bootstrapRecentsFromChatStats(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const extracted = extractRecentChatsFromChatStats(
      this.chatStats,
      this.lineageStore,
      this.pins,
      MAX_RECENT_CHATS
    );
    if (extracted.length === 0) return;

    const preview = mergeRecentChats(this.recents, extracted, MAX_RECENT_CHATS);
    if (areRecentChatListsEqual(this.recents, preview)) return;

    const saved = await ctx.storage.mutateData<RecentChatEntry[]>(RECENTS_DATA_KEY, [], (cur) =>
      mergeRecentChats(normalizeRecentChats(cur), extracted, MAX_RECENT_CHATS)
    );
    if (this.ctx === ctx) {
      this.recents = normalizeRecentChats(saved);
    }
  }

  private async upsertRecentEntry(
    entry: { promptId: string; title?: string; updatedAt: number }
  ): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !isValidRecentPromptId(entry.promptId)) return;

    const preview = upsertRecentChat(this.recents, entry, MAX_RECENT_CHATS);
    if (areRecentChatListsEqual(this.recents, preview)) return;

    const saved = await ctx.storage.mutateData<RecentChatEntry[]>(RECENTS_DATA_KEY, [], (cur) =>
      upsertRecentChat(normalizeRecentChats(cur), entry, MAX_RECENT_CHATS)
    );
    if (this.ctx === ctx) {
      this.recents = normalizeRecentChats(saved);
      this.renderSidebarHistoryRecents();
    }
  }

  private async handleTurnRecorded(ev: UsageTurnRecordedEvent): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    const routePromptId = ctx.adapter.selectors.getPromptIdFromLocation();
    const promptId = isValidRecentPromptId(ev.promptId)
      ? ev.promptId.trim()
      : routePromptId && isValidRecentPromptId(routePromptId)
        ? routePromptId
        : '';
    if (!promptId) return;

    let title = '';
    if (routePromptId === promptId) {
      const candidate =
        ctx.adapter.selectors.readChatTitleFromDom() ?? ctx.adapter.selectors.getCurrentChatTitle();
      if (!isGenericRecentTitle(candidate, promptId)) {
        title = candidate;
      }
    }

    const updatedAt =
      typeof ev.timestamp === 'number' && Number.isFinite(ev.timestamp) && ev.timestamp > 0
        ? ev.timestamp
        : Date.now();

    await this.upsertRecentEntry({ promptId, title, updatedAt });
  }

  private clearLibrarySyncTimers(): void {
    if (this.ctx) {
      for (const id of this.librarySyncTimerIds) {
        this.ctx.timers.clearTimeout(id);
      }
    }
    this.librarySyncTimerIds = [];
  }

  private async syncRecentsFromLibraryDom(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !ctx.adapter.selectors.isLibraryRoute()) return;

    const rows = ctx.adapter.selectors.getLibraryRows();
    if (rows.length === 0) return;

    const now = Date.now();
    const incoming: RecentChatEntry[] = [];
    const maxScan = Math.min(rows.length, MAX_RECENT_CHATS);

    for (let i = 0; i < maxScan; i++) {
      const row = rows[i];
      if (!row.promptId || !isValidRecentPromptId(row.promptId)) continue;
      const parsed = parseNativeLibraryUpdatedDate({
        updatedTimestampRaw: row.updatedTimestampRaw,
        updatedText: row.updatedText,
        now,
      });
      let updatedAt = parsed?.resolved.timestampMs ?? 0;
      if (updatedAt > 0 && parsed?.resolved.isEstimated) {
        // Preserve AI Studio's top-to-bottom newest-first ordering across identical coarse labels
        updatedAt = Math.max(1, updatedAt - i);
      }
      incoming.push({
        promptId: row.promptId,
        title: row.title || '',
        updatedAt,
      });
    }

    if (incoming.length === 0) return;

    const preview = mergeRecentChats(this.recents, incoming, MAX_RECENT_CHATS);
    if (areRecentChatListsEqual(this.recents, preview)) return;

    const saved = await ctx.storage.mutateData<RecentChatEntry[]>(RECENTS_DATA_KEY, [], (cur) =>
      mergeRecentChats(normalizeRecentChats(cur), incoming, MAX_RECENT_CHATS)
    );
    if (this.ctx === ctx) {
      this.recents = normalizeRecentChats(saved);
      this.renderSidebarHistoryRecents();
    }
  }

  private scheduleLibraryRecentsSync(): void {
    const ctx = this.ctx;
    this.clearLibrarySyncTimers();
    if (!ctx || !ctx.adapter.selectors.isLibraryRoute()) return;

    void this.syncRecentsFromLibraryDom();
    this.librarySyncTimerIds.push(ctx.timers.setTimeout(() => void this.syncRecentsFromLibraryDom(), 300));
    this.librarySyncTimerIds.push(ctx.timers.setTimeout(() => void this.syncRecentsFromLibraryDom(), 1000));
    this.librarySyncTimerIds.push(ctx.timers.setTimeout(() => void this.syncRecentsFromLibraryDom(), 2200));
  }

  private async handleToggleSidebarHistoryExpanded(nextExpanded: boolean): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    this.settings = { ...this.settings, sidebarHistoryExpanded: nextExpanded };
    this.renderSidebarHistoryRecents();
    const saved = await ctx.storage.setSettings({ sidebarHistoryExpanded: nextExpanded });
    if (this.ctx === ctx) {
      this.settings = saved;
      this.renderSidebarHistoryRecents();
    }
  }

  private disconnectSidebarResizeObserver(): void {
    this.sidebarResizeObserver?.disconnect();
    this.sidebarResizeObserver = null;
    this.observedSidebarEl = null;
    this.lastSidebarCollapsed = null;
  }

  private ensureSidebarResizeObserver(sidebar: HTMLElement | null): void {
    if (typeof ResizeObserver === 'undefined') return;
    if (!sidebar) {
      this.disconnectSidebarResizeObserver();
      return;
    }
    if (this.observedSidebarEl === sidebar && this.sidebarResizeObserver) {
      return;
    }
    this.disconnectSidebarResizeObserver();
    this.observedSidebarEl = sidebar;
    this.lastSidebarCollapsed = this.ctx?.adapter.selectors.isLeftSidebarCollapsed(sidebar) ?? null;

    const ro = new ResizeObserver(() => {
      if (!this.ctx || !this.observedSidebarEl?.isConnected) return;
      const collapsed = this.ctx.adapter.selectors.isLeftSidebarCollapsed(this.observedSidebarEl);
      if (collapsed !== this.lastSidebarCollapsed) {
        this.lastSidebarCollapsed = collapsed;
        this.renderSidebarPins();
        this.renderSidebarHistoryRecents();
      }
    });
    ro.observe(sidebar);
    this.sidebarResizeObserver = ro;
  }

  private renderSidebarHistoryRecents(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const currentChatId = ctx.adapter.selectors.getPromptIdFromLocation();
    const now = Date.now();
    const dropdownItems = buildRecentDropdownItems({
      recents: this.recents,
      lineage: this.lineageStore,
      pins: this.pins,
      activePromptId: currentChatId,
      limit: DEFAULT_RECENT_DROPDOWN_LIMIT,
    });

    const sidebarItems: SidebarRecentItem[] = dropdownItems.map((item) => ({
      promptId: item.promptId,
      title: item.title,
      href: item.href,
      ageText: formatCompactAge(item.updatedAt, now),
      chainCount: item.chainCount,
      chainRootId: item.chainRootId,
      isActive: item.isActive,
      isTargetActive: Boolean(currentChatId) && currentChatId === item.promptId,
      isPinned: item.isPinned,
    }));

    ctx.adapter.actions.mountSidebarRecentSection(sidebarItems, {
      collapsed: !Boolean(this.settings.sidebarHistoryExpanded),
      onToggleCollapsed: (nextCollapsed) => {
        void this.handleToggleSidebarHistoryExpanded(!nextCollapsed);
      },
      onLineagePillClick: (item, buttonEl) => {
        const rect = buttonEl.getBoundingClientRect();
        ctx.bus.emit('lineage:toggle-popover', {
          promptId: item.promptId,
          anchorRect: {
            top: rect.top,
            left: rect.left,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          },
          preferredSide: 'right',
          onStateChange: (open) => {
            if (buttonEl.isConnected) {
              buttonEl.setAttribute('aria-expanded', String(open));
              buttonEl.classList.toggle('is-open', open);
            }
          },
        });
      },
    });
  }

  private async togglePinCurrentChat(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    const chatId = ctx.adapter.selectors.getPromptIdFromLocation();
    if (!chatId) {
      ctx.ui.toast('Open a saved chat first to pin it.', { level: 'info', durationMs: 2400 });
      return;
    }

    const [rawLineage, rawStats] = await Promise.all([
      ctx.storage.readExternalData<LineageStore | null>(
        HANDOFF_PLUGIN_ID,
        HANDOFF_LINEAGE_KEY,
        null
      ),
      ctx.storage.readExternalData<ChatStatsMap | null>(
        HANDOFF_PLUGIN_ID,
        HANDOFF_CHAT_STATS_KEY,
        null
      ),
    ]);
    this.lineageStore = rawLineage ? normalizeLineageStore(rawLineage) : null;
    this.chatStats = rawStats ? normalizeChatStatsMap(rawStats) : {};

    const title = ctx.adapter.selectors.getCurrentChatTitle();
    let pinnedNow = false;
    const nextPins = await ctx.storage.mutateData<PinnedChat[]>(PINS_DATA_KEY, [], (cur) => {
      const normalized = normalizePinnedChats(cur);
      const res = togglePin(
        normalized,
        { id: chatId, title, followLineage: true },
        Date.now(),
        this.lineageStore
      );
      pinnedNow = res.pinned;
      return this.applyAutoSortIfEnabled(res.pins);
    });

    this.pins = normalizePinnedChats(nextPins);
    this.syncPinQuickActions();
    this.renderSidebarPins();
    this.pinsDialog?.render();

    ctx.ui.toast(
      pinnedNow ? `Pinned "${title || chatId}"` : 'Removed chat from Pinned Chats',
      { level: 'info', durationMs: 2200 }
    );
  }

  private async handleTogglePinEvent(ev: PinsToggleEvent): Promise<void> {
    const ctx = this.ctx;
    const id = (ev.id ?? '').trim();
    if (!ctx || !id) return;

    const [rawLineage, rawStats] = await Promise.all([
      ctx.storage.readExternalData<LineageStore | null>(
        HANDOFF_PLUGIN_ID,
        HANDOFF_LINEAGE_KEY,
        null
      ),
      ctx.storage.readExternalData<ChatStatsMap | null>(
        HANDOFF_PLUGIN_ID,
        HANDOFF_CHAT_STATS_KEY,
        null
      ),
    ]);
    this.lineageStore = rawLineage ? normalizeLineageStore(rawLineage) : null;
    this.chatStats = rawStats ? normalizeChatStatsMap(rawStats) : {};

    const title = (ev.title ?? '').trim() || undefined;
    let pinnedNow = false;
    const nextPins = await ctx.storage.mutateData<PinnedChat[]>(PINS_DATA_KEY, [], (cur) => {
      const normalized = normalizePinnedChats(cur);
      const res = togglePin(
        normalized,
        {
          id,
          title,
          followLineage: ev.followLineage ?? true,
        },
        Date.now(),
        this.lineageStore
      );
      pinnedNow = res.pinned;
      return this.applyAutoSortIfEnabled(res.pins);
    });

    this.pins = normalizePinnedChats(nextPins);
    this.syncPinQuickActions();
    this.renderSidebarPins();
    this.pinsDialog?.render();
    ev.onHandled?.({ pinned: pinnedNow, count: this.pins.length });
  }

  private async handleRenamePin(id: string, customLabel: string): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const nextPins = await ctx.storage.mutateData<PinnedChat[]>(PINS_DATA_KEY, [], (cur) =>
      this.applyAutoSortIfEnabled(renamePin(normalizePinnedChats(cur), id, customLabel))
    );
    this.pins = normalizePinnedChats(nextPins);
    this.syncPinQuickActions();
    this.renderSidebarPins();
    this.pinsDialog?.render();
  }

  private async handleToggleFollowLineage(id: string, nextValue: boolean): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const nextPins = await ctx.storage.mutateData<PinnedChat[]>(PINS_DATA_KEY, [], (cur) =>
      this.applyAutoSortIfEnabled(setPinFollowLineage(normalizePinnedChats(cur), id, nextValue))
    );
    this.pins = normalizePinnedChats(nextPins);
    this.syncPinQuickActions();
    this.renderSidebarPins();
    this.pinsDialog?.render();
  }

  private async handleUnpin(id: string): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const nextPins = await ctx.storage.mutateData<PinnedChat[]>(PINS_DATA_KEY, [], (cur) =>
      normalizePinnedChats(cur).filter((p) => p.id !== id)
    );
    this.pins = normalizePinnedChats(nextPins);
    this.syncPinQuickActions();
    this.renderSidebarPins();
    this.pinsDialog?.render();
  }

  private async handleMovePin(id: string, delta: -1 | 1): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const wasAuto = this.getActiveSortMode() !== 'manual';
    const nextPins = await ctx.storage.mutateData<PinnedChat[]>(PINS_DATA_KEY, [], (cur) => {
      const base = this.applyAutoSortIfEnabled(normalizePinnedChats(cur));
      return movePinByDelta(base, id, delta);
    });
    this.pins = normalizePinnedChats(nextPins);
    if (wasAuto) {
      this.settings = { ...this.settings, pinSortMode: 'manual' };
      await ctx.storage.setSettings({ pinSortMode: 'manual' });
      ctx.ui.toast('Switched pinned chats to Manual order', {
        level: 'info',
        durationMs: 2000,
      });
    }
    this.syncPinQuickActions();
    this.renderSidebarPins();
    this.pinsDialog?.render();
  }

  private async handleReorderPin(
    sourceId: string,
    targetId: string,
    position: 'before' | 'after'
  ): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const wasAuto = this.getActiveSortMode() !== 'manual';
    const nextPins = await ctx.storage.mutateData<PinnedChat[]>(PINS_DATA_KEY, [], (cur) => {
      const base = this.applyAutoSortIfEnabled(normalizePinnedChats(cur));
      return reorderPin(base, sourceId, targetId, position);
    });
    this.pins = normalizePinnedChats(nextPins);
    if (wasAuto) {
      this.settings = { ...this.settings, pinSortMode: 'manual' };
      await ctx.storage.setSettings({ pinSortMode: 'manual' });
      ctx.ui.toast('Switched pinned chats to Manual order', {
        level: 'info',
        durationMs: 2000,
      });
    }
    this.syncPinQuickActions();
    this.renderSidebarPins();
    this.pinsDialog?.render();
  }

  private async handleToggleSidebarPinsCollapsed(nextCollapsed: boolean): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    this.settings = { ...this.settings, sidebarPinsCollapsed: nextCollapsed };
    this.renderSidebarPins();
    const saved = await ctx.storage.setSettings({ sidebarPinsCollapsed: nextCollapsed });
    if (this.ctx === ctx) {
      this.settings = saved;
      this.renderSidebarPins();
    }
  }

  private async handleSetPinSortMode(mode: PinAutoSortMode): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const normalizedMode = normalizePinAutoSortMode(mode);

    this.settings = { ...this.settings, pinSortMode: normalizedMode };
    await ctx.storage.setSettings({ pinSortMode: normalizedMode });

    if (normalizedMode !== 'manual') {
      const [rawLineage, rawStats] = await Promise.all([
        ctx.storage.readExternalData<LineageStore | null>(
          HANDOFF_PLUGIN_ID,
          HANDOFF_LINEAGE_KEY,
          null
        ),
        ctx.storage.readExternalData<ChatStatsMap | null>(
          HANDOFF_PLUGIN_ID,
          HANDOFF_CHAT_STATS_KEY,
          null
        ),
      ]);
      this.lineageStore = rawLineage ? normalizeLineageStore(rawLineage) : null;
      this.chatStats = rawStats ? normalizeChatStatsMap(rawStats) : {};

      const nextPins = await ctx.storage.mutateData<PinnedChat[]>(PINS_DATA_KEY, [], (cur) =>
        sortPins(normalizePinnedChats(cur), normalizedMode, {
          lineageStore: this.lineageStore,
          chatStats: this.chatStats,
        })
      );
      this.pins = normalizePinnedChats(nextPins);
    }

    this.syncPinQuickActions();
    this.renderSidebarPins();
    this.pinsDialog?.render();

    ctx.ui.toast(
      normalizedMode === 'manual'
        ? 'Pinned chats set to Manual order'
        : `Auto-sorting pinned chats by ${PIN_SORT_MODE_LABELS[normalizedMode]}`,
      {
        level: 'info',
        durationMs: 2200,
      }
    );
  }

  private syncPinQuickActions(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const currentChatId = ctx.adapter.selectors.getPromptIdFromLocation();
    const pinnedCurrent =
      findMatchingPinForChat(this.pins, currentChatId, this.lineageStore) !== null;

    ctx.ui.registerQuickAction({
      id: QA_PIN_CURRENT_ID,
      label: pinnedCurrent ? 'Unpin Current Chat' : 'Pin Current Chat',
      icon: '📌',
      group: 'navigation',
      onClick: () => this.togglePinCurrentChat(),
    });

    // Unregister previous pin-jump entries first so JS Map insertion order in ShadowHostManager
    // always reflects the exact saved pin order for the Alt+K Command Palette.
    for (const oldId of this.registeredPinJumpIds) {
      ctx.ui.unregisterQuickAction(oldId);
    }

    const orderedPins = this.getOrderedPins();
    const nextIds = new Set<string>();
    for (const pin of orderedPins) {
      const actionId = `${QA_PIN_JUMP_PREFIX}${pin.id}`;
      nextIds.add(actionId);
      const resolved = resolvePinTarget(pin, this.lineageStore);
      const displayLabel = getPinDisplayLabel(pin, resolved);
      const hint = resolved.movedToChild ? ' → Latest' : '';

      ctx.ui.registerQuickAction({
        id: actionId,
        label: `Jump: ${displayLabel}${hint}`,
        icon: '📌',
        group: 'navigation',
        paletteOnly: true,
        onClick: () => {
          const freshResolved = resolvePinTarget(pin, this.lineageStore);
          const freshLabel = getPinDisplayLabel(pin, freshResolved);
          const liveId = ctx.adapter.selectors.getPromptIdFromLocation();
          if (liveId === freshResolved.targetId) {
            ctx.ui.toast(`Already on "${freshLabel}"`, { level: 'info', durationMs: 1800 });
            return;
          }
          location.assign(buildPromptHref(freshResolved.targetId));
        },
      });
    }

    this.registeredPinJumpIds = nextIds;
  }

  private renderSidebarPins(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const currentChatId = ctx.adapter.selectors.getPromptIdFromLocation();
    const orderedPins = this.getOrderedPins();
    const sidebarItems: SidebarPinnedItem[] = orderedPins.map((pin) => {
      const resolved = resolvePinTarget(pin, this.lineageStore);
      const label = getPinDisplayLabel(pin, resolved);
      const active = isPinActiveForChat(pin, resolved, currentChatId);
      const isTargetActive = Boolean(currentChatId) && currentChatId === resolved.targetId;
      const title =
        resolved.inLineage && resolved.followLineage && resolved.movedToChild
          ? `${label} (Latest #${resolved.targetStepNumber} of ${resolved.chainLength})`
          : label;

      let lineagePillLabel: string | undefined;
      let lineagePillTone: 'follow' | 'viewing-older' | 'fixed' | undefined;
      let lineagePillTitle: string | undefined;
      let lineagePromptId: string | undefined;

      if (resolved.inLineage && resolved.chainLength > 1) {
        lineagePillTitle = 'Inspect or jump to any chat in this lineage';
        lineagePromptId = resolved.targetId;
        if (!resolved.followLineage) {
          lineagePillLabel = `Fixed #${resolved.pinStepNumber}/${resolved.chainLength} ▾`;
          lineagePillTone = 'fixed';
        } else {
          const viewingStep = getStepNumberInResolvedPin(resolved, currentChatId);
          if (viewingStep !== null && currentChatId !== resolved.latestPromptId) {
            lineagePillLabel = `#${viewingStep} of ${resolved.chainLength} ▾`;
            lineagePillTone = 'viewing-older';
          } else {
            lineagePillLabel = `${resolved.chainLength} chats ▾`;
            lineagePillTone = 'follow';
          }
        }
      }

      return {
        originalId: resolved.originalId,
        targetId: resolved.targetId,
        label,
        href: buildPromptHref(resolved.targetId),
        title,
        movedToChild: resolved.movedToChild,
        depthLabel: resolved.depthLabel,
        active,
        isTargetActive,
        chainLength: resolved.chainLength,
        lineagePillLabel,
        lineagePillTone,
        lineagePillTitle,
        lineagePromptId,
      };
    });

    ctx.adapter.actions.mountSidebarPinnedSection(sidebarItems, {
      collapsed: Boolean(this.settings.sidebarPinsCollapsed),
      onToggleCollapsed: (nextCollapsed) => {
        void this.handleToggleSidebarPinsCollapsed(nextCollapsed);
      },
      onManageClick: () => {
        void this.openPinsModal();
      },
      onLineagePillClick: (item, buttonEl) => {
        const rect = buttonEl.getBoundingClientRect();
        ctx.bus.emit('lineage:toggle-popover', {
          promptId: item.lineagePromptId ?? item.targetId,
          anchorRect: {
            top: rect.top,
            left: rect.left,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          },
          preferredSide: 'right',
          onStateChange: (open) => {
            if (buttonEl.isConnected) {
              buttonEl.setAttribute('aria-expanded', String(open));
              buttonEl.classList.toggle('is-open', open);
            }
          },
        });
      },
    });
  }

  private clearPinTitleSyncTimers(): void {
    if (this.ctx) {
      for (const id of this.titleSyncTimerIds) {
        this.ctx.timers.clearTimeout(id);
      }
    }
    this.titleSyncTimerIds = [];
  }

  private schedulePinTitleSync(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.clearPinTitleSyncTimers();

    const trySync = async () => {
      if (!this.ctx) return;
      const chatId = this.ctx.adapter.selectors.getPromptIdFromLocation();
      if (!chatId) return;

      const domTitle =
        this.ctx.adapter.selectors.readChatTitleFromDom() ??
        this.ctx.adapter.selectors.getCurrentChatTitle();

      if (isChatPinned(this.pins, chatId)) {
        const check = syncPinTitle(this.pins, chatId, domTitle);
        if (check.changed) {
          const updated = await this.ctx.storage.mutateData<PinnedChat[]>(
            PINS_DATA_KEY,
            [],
            (cur) => {
              const res = syncPinTitle(normalizePinnedChats(cur), chatId, domTitle);
              return res.pins;
            }
          );
          if (this.ctx) {
            this.pins = normalizePinnedChats(updated);
            this.syncPinQuickActions();
            this.renderSidebarPins();
            if (this.pinsDialog?.isOpen()) {
              this.pinsDialog.render();
            }
          }
        }
      }

      if (
        this.ctx &&
        isValidRecentPromptId(chatId) &&
        !isGenericRecentTitle(domTitle, chatId)
      ) {
        const now = Date.now();
        const prev = this.lastRecordedVisit;
        if (
          !prev ||
          prev.promptId !== chatId ||
          prev.title !== domTitle ||
          now - prev.ts > 10_000
        ) {
          this.lastRecordedVisit = { promptId: chatId, title: domTitle, ts: now };
          await this.upsertRecentEntry({ promptId: chatId, title: domTitle, updatedAt: now });
        }
      }
    };

    void trySync();
    this.titleSyncTimerIds.push(ctx.timers.setTimeout(() => void trySync(), 700));
    this.titleSyncTimerIds.push(ctx.timers.setTimeout(() => void trySync(), 2200));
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

  private patchNavItem(
    el: HTMLElement,
    label: string,
    href: string,
    needsRelativePosition?: boolean
  ): void {
    const ctx = this.ctx;
    if (!ctx || !href || ctx.adapter.selectors.isAlreadyNativeLink(el)) return;

    let overlay = el.querySelector<HTMLAnchorElement>(`:scope > a.${OVERLAY_LINK_CLASS}`);
    if (overlay) {
      if (overlay.getAttribute('href') !== href) {
        overlay.setAttribute('href', href);
      }
      return;
    }

    const shouldSetRelative =
      needsRelativePosition !== undefined
        ? needsRelativePosition
        : getComputedStyle(el).position === 'static';
    if (shouldSetRelative) {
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

    // Prune detached host references so SPA sidebar re-mounts never leak DOM nodes
    for (const host of Array.from(this.modifiedHosts.keys())) {
      if (!host.isConnected) {
        this.modifiedHosts.delete(host);
      }
    }

    const sidebar = selectors.findLeftSidebar();
    this.ensureSidebarResizeObserver(sidebar);
    if (!sidebar) {
      this.renderSidebarPins();
      this.renderSidebarHistoryRecents();
      return;
    }

    const candidates = selectors.getSidebarItemCandidates(sidebar);

    if (this.scanRafId !== -1 && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.scanRafId);
    }

    // Batch layout reads BEFORE DOM writes inside a single requestAnimationFrame (zero reflow thrash)
    this.scanRafId = requestAnimationFrame(() => {
      this.scanRafId = -1;
      if (!this.ctx) return;

      const seen = new Set<HTMLElement>();
      const toPatch: Array<{
        el: HTMLElement;
        label: string;
        href: string;
        needsRelative: boolean;
      }> = [];
      const toBindLearn: Array<{ el: HTMLElement; label: string }> = [];

      // Phase 1: Layout & style reads only
      for (const el of candidates) {
        if (seen.has(el)) continue;
        if (el.classList.contains(OVERLAY_LINK_CLASS)) continue;
        if (selectors.isAlreadyNativeLink(el)) continue;

        const rect = el.getBoundingClientRect();
        if (rect.height < 24 || rect.height > 64 || rect.width < 32) continue;

        const label = selectors.getCleanSidebarLabel(el);
        if (!label || IGNORED_LABELS.has(label) || label.length > 40) continue;

        const childInteractive = Array.from(
          el.querySelectorAll('button, [role="button"], a[href]')
        ).find((child) => child !== el && !child.closest('[data-aispp-root="1"]'));
        if (childInteractive) continue;

        seen.add(el);

        const attrRoute = selectors.getAngularRouterLink(el);
        let href = this.resolveHrefForLabel(label);
        if (!href && attrRoute && attrRoute.startsWith('/')) {
          href = attrRoute;
        }

        if (href) {
          const existingOverlay = el.querySelector<HTMLAnchorElement>(
            `:scope > a.${OVERLAY_LINK_CLASS}`
          );
          const needsRelative = !existingOverlay && getComputedStyle(el).position === 'static';
          toPatch.push({ el, label, href, needsRelative });
        } else if (!el.dataset.aisLearnBound && this.learnAbort) {
          toBindLearn.push({ el, label });
        }
      }

      // Phase 2: DOM writes only
      for (const item of toPatch) {
        this.patchNavItem(item.el, item.label, item.href, item.needsRelative);
      }
      for (const item of toBindLearn) {
        if (!this.learnAbort) break;
        item.el.dataset.aisLearnBound = '1';
        item.el.addEventListener(
          'click',
          () => {
            this.lastClickedSidebarItem = { label: item.label, ts: Date.now() };
          },
          { capture: true, signal: this.learnAbort.signal }
        );
      }

      this.renderSidebarPins();
      this.renderSidebarHistoryRecents();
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
    }

    await this.refreshLineageStore();
    if (this.pinsDialog?.isOpen()) {
      this.pinsDialog.render();
    }
    this.schedulePinTitleSync();
    this.scheduleLibraryRecentsSync();
    this.scheduleScan();
  }
}

const controller = new RealLinksController();

export const plugin: PowerpackPlugin<RealLinksSettings> = {
  id: 'real-links',
  name: 'Real Sidebar Links',
  description:
    'Turns sidebar buttons into native <a> overlays and adds lineage-aware pinned chats and recent History dropdown.',
  icon: '🔗',
  order: 30,
  dataPortability: 'portable',
  dataKeyPortability: {
    routes: 'portable',
    pins: 'account',
    recents: 'account',
  },
  defaultEnabled: true,
  defaultSettings: {
    includeSavedModelOnPlayground: true,
    sidebarPinsCollapsed: false,
    sidebarHistoryExpanded: false,
    pinSortMode: 'manual',
  },
  settingsSchema: [
    {
      type: 'info',
      key: 'learnedRoutesCount',
      label: 'Self-learned routes',
      getValue: async (ctx) => `${await controller.getLearnedCount(ctx)} learned`,
    },
    {
      type: 'info',
      key: 'pinnedChatsCount',
      label: 'Pinned chats',
      getValue: async (ctx) => `${await controller.getPinnedCount(ctx)} pinned`,
    },
    {
      type: 'action',
      key: 'openPinnedChats',
      label: 'Manage lineage-aware pinned chats',
      buttonLabel: 'Pinned Chats',
      variant: 'primary',
      onClick: async () => {
        await controller.openPinsModal();
      },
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
