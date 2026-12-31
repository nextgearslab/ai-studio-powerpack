import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SIDEBAR_HISTORY_TOGGLE_ATTR,
  SIDEBAR_RECENTS_ATTR,
  aistudioAdapter,
  findSidebarHistoryNavItem,
  isLeftSidebarCollapsed,
  removeSidebarHistoryRecents,
  removeSidebarPinnedSection,
} from '../src/adapters/aistudio';
import { EventBus } from '../src/core/event-bus';
import { PluginManager } from '../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../src/core/storage';
import {
  STORAGE_KEYS,
  type LineageTogglePopoverEvent,
  type MainBridgeClient,
  type QuickActionDef,
  type ShadowUiHost,
} from '../src/core/types';
import type { ChatStatsMap } from '../src/plugins/handoff-workflow/chat-stats';
import {
  addLineageLink,
  createEmptyLineageStore,
  type LineageStore,
} from '../src/plugins/handoff-workflow/lineage';
import { plugin as realLinksPlugin } from '../src/plugins/real-links';
import { PINS_DATA_KEY, type PinnedChat } from '../src/plugins/real-links/pins';
import {
  MAX_RECENT_CHATS,
  RECENTS_DATA_KEY,
  buildRecentDropdownItems,
  extractRecentChatsFromChatStats,
  formatCompactAge,
  mergeRecentChats,
  normalizeRecentChats,
  upsertRecentChat,
  type RecentChatEntry,
} from '../src/plugins/real-links/recent-chats';

function createMemoryBackend(initial: Record<string, unknown> = {}): StorageBackend {
  const store = new Map<string, unknown>(Object.entries(initial));
  const listeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
  >();

  return {
    async get(keys) {
      const out: Record<string, unknown> = {};
      if (keys === null) {
        for (const [k, v] of store.entries()) out[k] = structuredClone(v);
        return out;
      }
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        if (store.has(k)) out[k] = structuredClone(store.get(k));
      }
      return out;
    },
    async set(items) {
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: store.get(k), newValue: v };
        store.set(k, structuredClone(v));
      }
      for (const fn of listeners) fn(changes);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const k of list) {
        if (store.has(k)) {
          changes[k] = { oldValue: store.get(k), newValue: undefined };
          store.delete(k);
        }
      }
      for (const fn of listeners) fn(changes);
    },
    addChangeListener(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

function createMockUi(): ShadowUiHost {
  const quickActions = new Map<string, QuickActionDef>();
  const dialogs = new Map<string, HTMLDialogElement>();
  return {
    toast: vi.fn(),
    mountFloatingPanel: vi.fn(),
    unmountFloatingPanel: vi.fn(),
    registerToolbarButton: vi.fn(),
    unregisterToolbarButton: vi.fn(),
    registerQuickAction: vi.fn((def) => {
      quickActions.set(def.id, def);
    }),
    unregisterQuickAction: vi.fn((id) => {
      quickActions.delete(id);
    }),
    setPillBadge: vi.fn(),
    mountDialog: vi.fn((id, el) => {
      dialogs.set(id, el);
      if (!el.isConnected) document.body.appendChild(el);
    }),
    unmountDialog: vi.fn((id) => {
      dialogs.get(id)?.remove();
      dialogs.delete(id);
    }),
    addStyleSheet: vi.fn(),
    removeStyleSheet: vi.fn(),
    openSettingsDrawer: vi.fn(),
    closeSettingsDrawer: vi.fn(),
    resetLauncherPosition: vi.fn(async () => {}),
    isOwnNode: () => false,
  };
}

function createMockBridge(): MainBridgeClient {
  return {
    setFlag: vi.fn(),
    setFlags: vi.fn(),
    requestStats: vi.fn(),
  };
}

function createSidebarDom(opts: { width?: number; chatTitle?: string } = {}): {
  nav: HTMLElement;
  historyLi: HTMLLIElement;
  setWidth: (nextWidth: number) => void;
} {
  let width = opts.width ?? 240;
  const nav = document.createElement('nav');
  vi.spyOn(nav, 'getBoundingClientRect').mockImplementation(() => ({
    left: 0,
    top: 0,
    width,
    height: 700,
    right: width,
    bottom: 700,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  }));

  const ul = document.createElement('ul');
  const playgroundLi = document.createElement('li');
  playgroundLi.textContent = 'Playground';
  const historyLi = document.createElement('li');
  historyLi.textContent = 'History';
  const buildLi = document.createElement('li');
  buildLi.textContent = 'Build';
  ul.append(playgroundLi, historyLi, buildLi);
  nav.appendChild(ul);
  document.body.appendChild(nav);

  if (opts.chatTitle !== undefined) {
    const header = document.createElement('ms-prompt-header');
    const input = document.createElement('input');
    input.value = opts.chatTitle;
    header.appendChild(input);
    document.body.appendChild(header);
  }

  return {
    nav,
    historyLi,
    setWidth: (nextWidth: number) => {
      width = nextWidth;
    },
  };
}

function buildAlphaLineage(): LineageStore {
  let store = createEmptyLineageStore();
  store = addLineageLink(store, {
    fromId: 'prompt_alpha_01',
    toId: 'prompt_alpha_02',
    fromTitle: 'Project Alpha Part 1',
    toTitle: 'Project Alpha Part 2',
    createdAt: 2_000,
  }).store;
  store = addLineageLink(store, {
    fromId: 'prompt_alpha_02',
    toId: 'prompt_alpha_03',
    fromTitle: 'Project Alpha Part 2',
    toTitle: 'Project Alpha Part 3',
    createdAt: 3_000,
  }).store;
  return store;
}

describe('recent-chats pure store & helpers', () => {
  it('normalizes empty and corrupt storage safely', () => {
    expect(normalizeRecentChats(null)).toEqual([]);
    expect(normalizeRecentChats(undefined)).toEqual([]);
    expect(normalizeRecentChats('corrupt')).toEqual([]);
    expect(normalizeRecentChats({ promptId: 'prompt_alpha_01' })).toEqual([]);

    const cleaned = normalizeRecentChats(
      [
        null,
        42,
        { promptId: '', title: 'Empty', updatedAt: 1000 },
        { promptId: 'new_chat', title: 'New Chat', updatedAt: 9000 },
        { promptId: 'library', title: 'History', updatedAt: 9000 },
        { promptId: 'session:new', title: 'Temp', updatedAt: 9000 },
        { promptId: '__proto__', title: 'Bad', updatedAt: 9000 },
        { promptId: 'prompt_alpha_01', title: 'Project Alpha', updatedAt: 1000 },
        { promptId: 'prompt_alpha_01', title: 'Google AI Studio', updatedAt: 2500 },
        { promptId: 'prompt_beta_01', title: 'Untitled', updatedAt: Number.NaN },
        { promptId: 'prompt_gamma_01', title: '  Project   Gamma  ', updatedAt: 5000 },
      ],
      10
    );

    expect(cleaned).toEqual([
      { promptId: 'prompt_gamma_01', title: 'Project Gamma', updatedAt: 5000 },
      { promptId: 'prompt_alpha_01', title: 'Project Alpha', updatedAt: 2500 },
      { promptId: 'prompt_beta_01', title: '', updatedAt: 0 },
    ]);
  });

  it('upserts newest-first, enforces maxEntries, preserves newer timestamps, and refuses generic title overwrites', () => {
    let list: RecentChatEntry[] = [];
    list = upsertRecentChat(
      list,
      { promptId: 'prompt_alpha_01', title: 'Project Alpha', updatedAt: 2000 },
      3
    );
    list = upsertRecentChat(
      list,
      { promptId: 'prompt_beta_01', title: 'Project Beta', updatedAt: 4000 },
      3
    );
    expect(list.map((e) => e.promptId)).toEqual(['prompt_beta_01', 'prompt_alpha_01']);

    // Refuses to overwrite known title with empty, "Untitled", "Google AI Studio", or raw promptId
    for (const badTitle of ['', '   ', 'Untitled', 'Untitled prompt', 'Google AI Studio', 'prompt_alpha_01']) {
      list = upsertRecentChat(
        list,
        { promptId: 'prompt_alpha_01', title: badTitle, updatedAt: 5000 },
        3
      );
      expect(list[0]).toEqual({
        promptId: 'prompt_alpha_01',
        title: 'Project Alpha',
        updatedAt: 5000,
      });
    }

    // Prefers newer timestamp when incoming timestamp is older
    list = upsertRecentChat(
      list,
      { promptId: 'prompt_alpha_01', title: 'Project Alpha Renamed', updatedAt: 3000 },
      3
    );
    expect(list[0]).toEqual({
      promptId: 'prompt_alpha_01',
      title: 'Project Alpha Renamed',
      updatedAt: 5000,
    });

    // Explicit touch updates timestamp even if different
    list = upsertRecentChat(
      list,
      { promptId: 'prompt_alpha_01', title: 'Project Alpha Renamed', updatedAt: 4500 },
      3,
      { touch: true }
    );
    expect(list[0].updatedAt).toBe(4500);

    // Enforces maxEntries cap by keeping newest entries
    list = upsertRecentChat(
      list,
      { promptId: 'prompt_gamma_01', title: 'Project Gamma', updatedAt: 6000 },
      3
    );
    list = upsertRecentChat(
      list,
      { promptId: 'prompt_delta_01', title: 'Project Delta', updatedAt: 7000 },
      3
    );
    expect(list).toHaveLength(3);
    expect(list.map((e) => e.promptId)).toEqual([
      'prompt_delta_01',
      'prompt_gamma_01',
      'prompt_alpha_01',
    ]);
  });

  it('batch-merges entries and bootstraps defensively from chatStats', () => {
    const existing: RecentChatEntry[] = [
      { promptId: 'prompt_alpha_01', title: 'Project Alpha', updatedAt: 3000 },
      { promptId: 'prompt_beta_01', title: '', updatedAt: 1000 },
    ];
    const incoming: RecentChatEntry[] = [
      { promptId: 'prompt_alpha_01', title: 'Untitled', updatedAt: 4000 },
      { promptId: 'prompt_beta_01', title: 'Project Beta', updatedAt: 2500 },
      { promptId: 'prompt_gamma_01', title: 'Project Gamma', updatedAt: 5000 },
    ];

    const merged = mergeRecentChats(existing, incoming, MAX_RECENT_CHATS);
    expect(merged).toEqual([
      { promptId: 'prompt_gamma_01', title: 'Project Gamma', updatedAt: 5000 },
      { promptId: 'prompt_alpha_01', title: 'Project Alpha', updatedAt: 4000 },
      { promptId: 'prompt_beta_01', title: 'Project Beta', updatedAt: 2500 },
    ]);

    const lineage = buildAlphaLineage();
    const pins: PinnedChat[] = [
      { id: 'prompt_beta_01', title: 'Project Beta Pin', pinnedAt: 1000, followLineage: true },
    ];
    const chatStats: ChatStatsMap = {
      prompt_alpha_03: {
        promptId: 'prompt_alpha_03',
        firstSeenAt: 1000,
        lastActiveAt: 9000,
        activeDurationMs: 60_000,
        turns: 4,
        peakContextTokens: 12000,
        totalTokens: 20000,
        totalInputTokens: 15000,
        totalOutputTokens: 5000,
        totalThinkingTokens: 0,
        estimatedCostUsd: 0.05,
        modelsUsed: ['gemini-4-neon'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
      prompt_beta_01: {
        promptId: 'prompt_beta_01',
        firstSeenAt: 1000,
        lastActiveAt: 7500,
        activeDurationMs: 30_000,
        turns: 2,
        peakContextTokens: 8000,
        totalTokens: 10000,
        totalInputTokens: 7000,
        totalOutputTokens: 3000,
        totalThinkingTokens: 0,
        estimatedCostUsd: 0.02,
        modelsUsed: ['gemini-4-neon'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
    };

    const bootstrapped = extractRecentChatsFromChatStats(chatStats, lineage, pins);
    expect(bootstrapped).toEqual([
      { promptId: 'prompt_alpha_03', title: 'Project Alpha Part 3', updatedAt: 9000 },
      { promptId: 'prompt_beta_01', title: 'Project Beta Pin', updatedAt: 7500 },
    ]);
    expect(extractRecentChatsFromChatStats(null)).toEqual([]);
    expect(extractRecentChatsFromChatStats('corrupt')).toEqual([]);
  });

  it('deduplicates lineage chains to latest member, respects limit, and flags active & pinned chats in chronological order', () => {
    const lineage = buildAlphaLineage();
    const pins: PinnedChat[] = [
      // Pinned on root of Alpha chain -> lineage-aware isPinned should mark the deduplicated Alpha row
      { id: 'prompt_alpha_01', title: 'Project Alpha', pinnedAt: 1000, followLineage: true },
      // Pinned standalone Gamma
      { id: 'prompt_gamma_01', title: 'Project Gamma', pinnedAt: 1000, followLineage: true },
    ];

    const recents: RecentChatEntry[] = [
      { promptId: 'prompt_alpha_01', title: 'Project Alpha Part 1', updatedAt: 1000 },
      { promptId: 'prompt_beta_01', title: 'Project Beta', updatedAt: 6000 },
      { promptId: 'prompt_alpha_02', title: 'Project Alpha Part 2', updatedAt: 4500 },
      { promptId: 'prompt_alpha_03', title: 'Project Alpha Part 3', updatedAt: 5500 },
      { promptId: 'prompt_gamma_01', title: 'Project Gamma', updatedAt: 3500 },
      { promptId: 'prompt_delta_01', title: 'Project Delta', updatedAt: 2000 },
    ];

    const items = buildRecentDropdownItems({
      recents,
      lineage,
      pins,
      activePromptId: 'prompt_alpha_03',
      limit: 3,
    });

    expect(items).toHaveLength(3);
    // Strict newest-first chronological order (pinned chats stay in order, not hidden or hoisted)
    expect(items.map((i) => i.promptId)).toEqual([
      'prompt_beta_01',
      'prompt_alpha_03',
      'prompt_gamma_01',
    ]);

    expect(items[0]).toMatchObject({
      promptId: 'prompt_beta_01',
      title: 'Project Beta',
      href: '/prompts/prompt_beta_01',
      chainCount: 1,
      chainRootId: null,
      memberIds: ['prompt_beta_01'],
      isActive: false,
      isPinned: false,
    });

    expect(items[1]).toMatchObject({
      promptId: 'prompt_alpha_03',
      title: 'Project Alpha Part 3',
      href: '/prompts/prompt_alpha_03',
      updatedAt: 5500,
      chainCount: 3,
      chainRootId: 'prompt_alpha_01',
      memberIds: ['prompt_alpha_01', 'prompt_alpha_02', 'prompt_alpha_03'],
      isActive: true,
      isPinned: true,
    });

    expect(items[2]).toMatchObject({
      promptId: 'prompt_gamma_01',
      chainCount: 1,
      isActive: false,
      isPinned: true,
    });
  });

  it('picks chain member by highest updatedAt and falls back to lineage head on ties or missing timestamps', () => {
    const lineage = buildAlphaLineage();

    // Case 1: Older member in chain was revisited more recently -> highest updatedAt wins
    const byHighestTs = buildRecentDropdownItems({
      recents: [
        { promptId: 'prompt_alpha_01', title: 'Project Alpha Part 1', updatedAt: 9000 },
        { promptId: 'prompt_alpha_03', title: 'Project Alpha Part 3', updatedAt: 5000 },
      ],
      lineage,
      pins: [],
    });
    expect(byHighestTs).toHaveLength(1);
    expect(byHighestTs[0].promptId).toBe('prompt_alpha_01');
    expect(byHighestTs[0].chainCount).toBe(3);

    // Case 2: Equal updatedAt -> falls back to lineage head (prompt_alpha_03)
    const byTieFallback = buildRecentDropdownItems({
      recents: [
        { promptId: 'prompt_alpha_01', title: 'Project Alpha Part 1', updatedAt: 5000 },
        { promptId: 'prompt_alpha_03', title: 'Project Alpha Part 3', updatedAt: 5000 },
      ],
      lineage,
      pins: [],
    });
    expect(byTieFallback).toHaveLength(1);
    expect(byTieFallback[0].promptId).toBe('prompt_alpha_03');

    // Case 3: Works cleanly when lineage and pins are null/omitted
    const standaloneOnly = buildRecentDropdownItems({
      recents: [{ promptId: 'prompt_beta_01', title: 'Project Beta', updatedAt: 2000 }],
      lineage: null,
      pins: null,
      activePromptId: 'prompt_beta_01',
    });
    expect(standaloneOnly).toHaveLength(1);
    expect(standaloneOnly[0]).toMatchObject({
      promptId: 'prompt_beta_01',
      chainCount: 1,
      chainRootId: null,
      isActive: true,
      isPinned: false,
    });
  });

  it('formats compact relative ages across seconds, minutes, hours, days, and older dates', () => {
    const now = new Date(2026, 11, 31, 14, 0, 0).getTime(); // Dec 31, 2026 14:00 local

    expect(formatCompactAge(0, now)).toBe('');
    expect(formatCompactAge(Number.NaN, now)).toBe('');
    expect(formatCompactAge(now + 5_000, now)).toBe('now');
    expect(formatCompactAge(now - 25_000, now)).toBe('now');
    expect(formatCompactAge(now - 4 * 60_000, now)).toBe('4m');
    expect(formatCompactAge(now - 2 * 3_600_000, now)).toBe('2h');
    expect(formatCompactAge(now - 3 * 86_400_000, now)).toBe('3d');

    const dec20 = new Date(2026, 11, 20, 10, 30, 0).getTime();
    expect(formatCompactAge(dec20, now)).toBe('Dec 20');
  });
});

describe('real-links History sidebar dropdown integration', () => {
  let manager: PluginManager | null = null;

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('real-links', false);
      manager = null;
    }
    removeSidebarHistoryRecents();
    removeSidebarPinnedSection();
    document.body.textContent = '';
    window.history.replaceState({}, '', '/');
    vi.restoreAllMocks();
  });

  it('starts collapsed by default, toggles only via chevron, hides when sidebar collapses, and emits lineage:toggle-popover', async () => {
    window.history.replaceState({}, '', '/prompts/prompt_alpha_03');
    const { nav, historyLi, setWidth } = createSidebarDom({
      width: 240,
      chatTitle: 'Project Alpha Part 3',
    });

    const historyClickSpy = vi.fn();
    historyLi.addEventListener('click', historyClickSpy);

    const lineage = buildAlphaLineage();
    const initialRecents: RecentChatEntry[] = [
      { promptId: 'prompt_alpha_01', title: 'Project Alpha Part 1', updatedAt: Date.now() - 3 * 3_600_000 },
      { promptId: 'prompt_alpha_03', title: 'Project Alpha Part 3', updatedAt: Date.now() - 4 * 60_000 },
      { promptId: 'prompt_beta_01', title: 'Project Beta', updatedAt: Date.now() - 2 * 3_600_000 },
    ];
    const initialPins: PinnedChat[] = [
      { id: 'prompt_alpha_01', title: 'Project Alpha', pinnedAt: 1000, followLineage: true },
    ];

    const backend = createMemoryBackend({
      [STORAGE_KEYS.dataKey('real-links', RECENTS_DATA_KEY)]: initialRecents,
      [STORAGE_KEYS.dataKey('real-links', PINS_DATA_KEY)]: initialPins,
      [STORAGE_KEYS.dataKey('handoff-workflow', 'lineage')]: lineage,
    });
    const storage = new StorageManager(backend);
    const bus = new EventBus();
    const popoverEvents: LineageTogglePopoverEvent[] = [];
    bus.on('lineage:toggle-popover', (ev) => popoverEvents.push(ev));

    manager = new PluginManager({
      bus,
      bridge: createMockBridge(),
      storage,
      ui: createMockUi(),
      adapter: aistudioAdapter,
    });
    manager.register(realLinksPlugin);
    await manager.boot();

    expect(findSidebarHistoryNavItem(nav)).toBe(historyLi);
    expect(isLeftSidebarCollapsed(nav)).toBe(false);

    // Collapsed by default: chevron present (▸), dropdown absent
    const toggleBtn = historyLi.querySelector<HTMLButtonElement>(
      `button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"]`
    );
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(toggleBtn?.textContent).toBe('▸');
    expect(document.querySelector(`section[${SIDEBAR_RECENTS_ATTR}="1"]`)).toBeNull();

    // Clicking chevron toggles dropdown without triggering History row navigation
    toggleBtn!.click();
    await vi.waitFor(() => {
      expect(document.querySelector(`section[${SIDEBAR_RECENTS_ATTR}="1"]`)).not.toBeNull();
    });
    expect(historyClickSpy).not.toHaveBeenCalled();
    expect(toggleBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(toggleBtn?.textContent).toBe('▾');

    const dropdown = document.querySelector<HTMLElement>(`section[${SIDEBAR_RECENTS_ATTR}="1"]`)!;
    // Mounted right after History row
    expect(historyLi.nextElementSibling).toBe(dropdown);

    // Chain deduplication rendered 2 rows (Alpha chain collapsed + Beta standalone)
    const links = Array.from(dropdown.querySelectorAll<HTMLAnchorElement>('a.aispp-sh-link'));
    expect(links).toHaveLength(2);
    expect(links[0].getAttribute('href')).toBe('/prompts/prompt_alpha_03');
    expect(links[0].classList.contains('is-active')).toBe(true);
    expect(links[1].getAttribute('href')).toBe('/prompts/prompt_beta_01');

    // Pinned indicator present on deduplicated Alpha chain row
    expect(dropdown.querySelectorAll('.aispp-sh-pin')).toHaveLength(1);

    // Chain pill emits lineage:toggle-popover and does not trigger navigation
    const chainBtn = dropdown.querySelector<HTMLButtonElement>('.aispp-sh-chain-btn');
    expect(chainBtn).not.toBeNull();
    expect(chainBtn?.textContent).toBe('⛓ 3 chats ▾');
    chainBtn!.click();
    expect(popoverEvents).toHaveLength(1);
    expect(popoverEvents[0].promptId).toBe('prompt_alpha_03');

    // Footer link points to /library
    const footerLink = dropdown.querySelector<HTMLAnchorElement>('a.aispp-sh-footer-link');
    expect(footerLink?.getAttribute('href')).toBe('/library');
    expect(footerLink?.textContent).toBe('View all in History →');

    // Collapsed sidebar hides BOTH chevron and dropdown
    setWidth(64);
    expect(isLeftSidebarCollapsed(nav)).toBe(true);
    aistudioAdapter.actions.mountSidebarHistoryRecents([], {
      expanded: true,
      onToggleExpanded: () => {},
    });
    expect(document.querySelector(`button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"]`)).toBeNull();
    expect(document.querySelector(`section[${SIDEBAR_RECENTS_ATTR}="1"]`)).toBeNull();

    // Expanding sidebar restores chevron & dropdown without duplicates
    setWidth(240);
    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/prompt_alpha_03',
      pathname: '/prompts/prompt_alpha_03',
      search: '',
      prevUrl: 'https://aistudio.google.com/prompts/prompt_alpha_03',
      prevPathname: '/prompts/prompt_alpha_03',
      source: 'pushState',
    });
    await vi.waitFor(() => {
      expect(document.querySelectorAll(`button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"]`)).toHaveLength(1);
      expect(document.querySelectorAll(`section[${SIDEBAR_RECENTS_ATTR}="1"]`)).toHaveLength(1);
    });
  });

  it('bootstraps from chatStats, tracks usage:turn-recorded, syncs /library rows, and renders clean empty state', async () => {
    window.history.replaceState({}, '', '/library');
    createSidebarDom({ width: 240 });

    // Create a /library table with one row
    const lib = document.createElement('ms-library');
    const tableWrap = document.createElement('ms-library-table');
    const table = document.createElement('table');
    const tbody = document.createElement('tbody');
    const tr = document.createElement('tr');
    const tdName = document.createElement('td');
    const a = document.createElement('a');
    a.setAttribute('href', '/prompts/prompt_mobile_01');
    a.textContent = 'Project Mobile Sync';
    tdName.appendChild(a);
    const tdUpdated = document.createElement('td');
    tdUpdated.className = 'mat-column-updated';
    tdUpdated.textContent = '5 minutes ago';
    tr.append(tdName, tdUpdated);
    tbody.appendChild(tr);
    table.appendChild(tbody);
    tableWrap.appendChild(table);
    lib.appendChild(tableWrap);
    document.body.appendChild(lib);

    const chatStats: ChatStatsMap = {
      prompt_alpha_01: {
        promptId: 'prompt_alpha_01',
        firstSeenAt: 1000,
        lastActiveAt: Date.now() - 30 * 60_000,
        activeDurationMs: 10_000,
        turns: 1,
        peakContextTokens: 1000,
        totalTokens: 1500,
        totalInputTokens: 1000,
        totalOutputTokens: 500,
        totalThinkingTokens: 0,
        estimatedCostUsd: 0.01,
        modelsUsed: ['gemini-4-neon'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
    };

    const backend = createMemoryBackend({
      [STORAGE_KEYS.settingsKey('real-links')]: {
        includeSavedModelOnPlayground: true,
        sidebarPinsCollapsed: false,
        sidebarHistoryExpanded: true,
        pinSortMode: 'manual',
      },
      [STORAGE_KEYS.dataKey('handoff-workflow', 'chatStats')]: chatStats,
    });
    const storage = new StorageManager(backend);
    const bus = new EventBus();

    manager = new PluginManager({
      bus,
      bridge: createMockBridge(),
      storage,
      ui: createMockUi(),
      adapter: aistudioAdapter,
    });
    manager.register(realLinksPlugin);
    await manager.boot();

    // Both chatStats bootstrap and /library row should be persisted in recents
    await vi.waitFor(async () => {
      const saved = await storage.get<RecentChatEntry[]>(
        STORAGE_KEYS.dataKey('real-links', RECENTS_DATA_KEY),
        []
      );
      expect(saved.some((e) => e.promptId === 'prompt_alpha_01')).toBe(true);
      expect(
        saved.some((e) => e.promptId === 'prompt_mobile_01' && e.title === 'Project Mobile Sync')
      ).toBe(true);
    });

    // Emitting usage:turn-recorded upserts active chat
    const turnTs = Date.now() + 1000;
    bus.emit('usage:turn-recorded', {
      promptId: 'prompt_gamma_01',
      model: 'gemini-4-neon',
      inputTokens: 100,
      outputTokens: 50,
      thinkingTokens: 0,
      totalTokens: 150,
      status: 'ok',
      timestamp: turnTs,
      estimatedCostUsd: 0.001,
    });

    await vi.waitFor(async () => {
      const saved = await storage.get<RecentChatEntry[]>(
        STORAGE_KEYS.dataKey('real-links', RECENTS_DATA_KEY),
        []
      );
      expect(saved[0].promptId).toBe('prompt_gamma_01');
      expect(saved[0].updatedAt).toBe(turnTs);
    });

    // Clearing recents shows clean empty state
    await storage.set(STORAGE_KEYS.dataKey('real-links', RECENTS_DATA_KEY), []);
    await vi.waitFor(() => {
      const emptyEl = document.querySelector('.aispp-sh-empty');
      expect(emptyEl?.textContent).toBe('Open History once to populate recent chats.');
    });

    // Disposing removes chevron and dropdown cleanly
    await manager.setEnabled('real-links', false);
    expect(document.querySelector(`button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"]`)).toBeNull();
    expect(document.querySelector(`section[${SIDEBAR_RECENTS_ATTR}="1"]`)).toBeNull();
  });
});
