import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SIDEBAR_PINS_ATTR,
  SIDEBAR_RECENTS_ATTR,
  aistudioAdapter,
  findSidebarTopAnchor,
  isLeftSidebarCollapsed,
  removeSidebarPinnedSection,
  removeSidebarRecentSection,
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

/**
 * Mirrors AI Studio's live left sidebar DOM:
 * ms-navbar -> .sidenav-content -> [EXPLORE group (Playground..History native <a> links), BUILD group]
 */
function createRealisticSidebarDom(opts: { width?: number; chatTitle?: string } = {}): {
  nav: HTMLElement;
  scrollContainer: HTMLDivElement;
  exploreGroup: HTMLDivElement;
  buildGroup: HTMLDivElement;
  historyLink: HTMLAnchorElement;
  setWidth: (nextWidth: number) => void;
} {
  let width = opts.width ?? 240;
  const nav = document.createElement('ms-navbar');
  vi.spyOn(nav, 'getBoundingClientRect').mockImplementation(() => ({
    left: 0,
    top: 0,
    width,
    height: 760,
    right: width,
    bottom: 760,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  }));

  const scrollContainer = document.createElement('div');
  scrollContainer.className = 'sidenav-content';

  const exploreGroup = document.createElement('div');
  exploreGroup.className = 'nav-section';
  const exploreLabel = document.createElement('div');
  exploreLabel.className = 'nav-section-header';
  exploreLabel.textContent = 'EXPLORE';

  const makeLink = (href: string, label: string): HTMLAnchorElement => {
    const a = document.createElement('a');
    a.setAttribute('href', href);
    a.textContent = label;
    return a;
  };

  const playgroundLink = makeLink('/prompts/new_chat', 'Playground');
  const imagesLink = makeLink('/generate-image', 'Images');
  const videoLink = makeLink('/generate-video', 'Video');
  const decisionsLink = makeLink('/decisions', 'Decisions');
  const historyLink = makeLink('/library', 'History');
  exploreGroup.append(
    exploreLabel,
    playgroundLink,
    imagesLink,
    videoLink,
    decisionsLink,
    historyLink
  );

  const buildGroup = document.createElement('div');
  buildGroup.className = 'nav-section';
  const buildLabel = document.createElement('div');
  buildLabel.className = 'nav-section-header';
  buildLabel.textContent = 'BUILD';
  const appsLink = makeLink('/apps', 'Apps');
  buildGroup.append(buildLabel, appsLink);

  scrollContainer.append(exploreGroup, buildGroup);
  nav.appendChild(scrollContainer);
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
    scrollContainer,
    exploreGroup,
    buildGroup,
    historyLink,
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

    for (const badTitle of [
      '',
      '   ',
      'Untitled',
      'Untitled prompt',
      'Google AI Studio',
      'prompt_alpha_01',
    ]) {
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

    list = upsertRecentChat(
      list,
      { promptId: 'prompt_alpha_01', title: 'Project Alpha Renamed', updatedAt: 4500 },
      3,
      { touch: true }
    );
    expect(list[0].updatedAt).toBe(4500);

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
      { id: 'prompt_alpha_01', title: 'Project Alpha', pinnedAt: 1000, followLineage: true },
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
    const now = new Date(2026, 11, 31, 14, 0, 0).getTime();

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

describe('real-links unified top-of-sidebar PINNED + RECENT integration', () => {
  let manager: PluginManager | null = null;

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('real-links', false);
      manager = null;
    }
    removeSidebarRecentSection();
    removeSidebarPinnedSection();
    document.body.textContent = '';
    window.history.replaceState({}, '', '/');
    vi.restoreAllMocks();
  });

  it('mounts PINNED at top above EXPLORE, RECENT directly below PINNED above EXPLORE, and leaves native History completely untouched', async () => {
    window.history.replaceState({}, '', '/prompts/prompt_alpha_03');
    const { nav, scrollContainer, exploreGroup, buildGroup, historyLink, setWidth } =
      createRealisticSidebarDom({
        width: 240,
        chatTitle: 'Project Alpha Part 3',
      });

    const lineage = buildAlphaLineage();
    const initialRecents: RecentChatEntry[] = [
      {
        promptId: 'prompt_alpha_01',
        title: 'Project Alpha Part 1',
        updatedAt: Date.now() - 3 * 3_600_000,
      },
      {
        promptId: 'prompt_alpha_03',
        title: 'Project Alpha Part 3',
        updatedAt: Date.now() - 4 * 60_000,
      },
      {
        promptId: 'prompt_beta_01',
        title: 'Project Beta',
        updatedAt: Date.now() - 2 * 3_600_000,
      },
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

    // Anchor resolves strictly above EXPLORE
    const anchor = findSidebarTopAnchor(nav);
    expect(anchor?.container).toBe(scrollContainer);
    expect(anchor?.insertBefore).toBe(exploreGroup);

    const pinsSection = scrollContainer.querySelector<HTMLElement>(
      `section[${SIDEBAR_PINS_ATTR}="1"]`
    );
    const recentSection = scrollContainer.querySelector<HTMLElement>(
      `section[${SIDEBAR_RECENTS_ATTR}="1"]`
    );
    expect(pinsSection).not.toBeNull();
    expect(recentSection).not.toBeNull();

    // Exact top-of-sidebar ordering: [PINNED, RECENT, EXPLORE, BUILD]
    expect(Array.from(scrollContainer.children)).toEqual([
      pinsSection,
      recentSection,
      exploreGroup,
      buildGroup,
    ]);

    // Native History nav link is 100% untouched (zero injected buttons, zero attributes, zero siblings)
    expect(historyLink.children).toHaveLength(0);
    expect(historyLink.textContent).toBe('History');
    expect(historyLink.style.position).toBe('');
    expect(historyLink.nextElementSibling).toBeNull();

    // RECENT starts collapsed by default with count badge and flat unified header
    expect(recentSection!.classList.contains('is-collapsed')).toBe(true);
    const toggleBtn = recentSection!.querySelector<HTMLButtonElement>('button.aispp-sp-toggle')!;
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
    expect(toggleBtn.textContent).toContain('Recent');
    expect(toggleBtn.querySelector('.aispp-sp-count')?.textContent).toBe('(2)');
    const listEl = recentSection!.querySelector<HTMLElement>('.aispp-sp-list')!;
    expect(listEl.hidden).toBe(true);

    // Header right-side All link points to /library and does NOT toggle collapse
    const allLink = recentSection!.querySelector<HTMLAnchorElement>('a.aispp-sp-all-link')!;
    expect(allLink.getAttribute('href')).toBe('/library');
    allLink.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    expect(recentSection!.classList.contains('is-collapsed')).toBe(true);

    // Clicking RECENT header toggle expands flat list cleanly
    toggleBtn.click();
    await vi.waitFor(() => {
      expect(recentSection!.classList.contains('is-collapsed')).toBe(false);
    });
    const expandedToggle = recentSection!.querySelector<HTMLButtonElement>('button.aispp-sp-toggle')!;
    expect(expandedToggle.getAttribute('aria-expanded')).toBe('true');
    expect(expandedToggle.querySelector('.aispp-sp-count')).toBeNull();
    expect(recentSection!.querySelector<HTMLElement>('.aispp-sp-list')!.hidden).toBe(false);

    // Flat unified rows: native <a> links, active highlight, compact age, muted pin icon, sibling lineage pill
    const links = Array.from(recentSection!.querySelectorAll<HTMLAnchorElement>('a.aispp-sr-link'));
    expect(links).toHaveLength(2);
    expect(links[0].getAttribute('href')).toBe('/prompts/prompt_alpha_03');
    expect(links[0].classList.contains('is-active')).toBe(true);
    expect(links[1].getAttribute('href')).toBe('/prompts/prompt_beta_01');
    expect(recentSection!.querySelectorAll('.aispp-sp-recent-pin')).toHaveLength(1);
    expect(recentSection!.querySelectorAll('.aispp-sp-age')).toHaveLength(2);

    // Sibling lineage pill (never nested inside <a>) emits lineage:toggle-popover
    const chainBtn = recentSection!.querySelector<HTMLButtonElement>('button.aispp-sr-chain-btn')!;
    expect(chainBtn).not.toBeNull();
    expect(links[0].contains(chainBtn)).toBe(false);
    expect(chainBtn.textContent).toContain('3 chats ▾');
    chainBtn.click();
    expect(popoverEvents).toHaveLength(1);
    expect(popoverEvents[0].promptId).toBe('prompt_alpha_03');

    // Removing all pins keeps RECENT at top strictly before EXPLORE
    await storage.set(STORAGE_KEYS.dataKey('real-links', PINS_DATA_KEY), []);
    await vi.waitFor(() => {
      expect(scrollContainer.querySelector(`section[${SIDEBAR_PINS_ATTR}="1"]`)).toBeNull();
    });
    expect(Array.from(scrollContainer.children)).toEqual([
      recentSection,
      exploreGroup,
      buildGroup,
    ]);

    // Adding a pin back places PINNED strictly BEFORE RECENT and BEFORE EXPLORE
    await storage.set(STORAGE_KEYS.dataKey('real-links', PINS_DATA_KEY), initialPins);
    await vi.waitFor(() => {
      expect(scrollContainer.querySelector(`section[${SIDEBAR_PINS_ATTR}="1"]`)).not.toBeNull();
    });
    const reMountedPins = scrollContainer.querySelector<HTMLElement>(
      `section[${SIDEBAR_PINS_ATTR}="1"]`
    );
    expect(Array.from(scrollContainer.children)).toEqual([
      reMountedPins,
      recentSection,
      exploreGroup,
      buildGroup,
    ]);

    // Collapsed left sidebar cleanly hides BOTH PINNED and RECENT
    setWidth(64);
    expect(isLeftSidebarCollapsed(nav)).toBe(true);
    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/prompt_alpha_03',
      pathname: '/prompts/prompt_alpha_03',
      search: '',
      prevUrl: 'https://aistudio.google.com/prompts/prompt_alpha_03',
      prevPathname: '/prompts/prompt_alpha_03',
      source: 'pushState',
    });
    await vi.waitFor(() => {
      expect(document.querySelector(`section[${SIDEBAR_PINS_ATTR}="1"]`)).toBeNull();
      expect(document.querySelector(`section[${SIDEBAR_RECENTS_ATTR}="1"]`)).toBeNull();
    });

    // Expanding sidebar restores [PINNED, RECENT, EXPLORE, BUILD] without duplicates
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
      expect(document.querySelectorAll(`section[${SIDEBAR_PINS_ATTR}="1"]`)).toHaveLength(1);
      expect(document.querySelectorAll(`section[${SIDEBAR_RECENTS_ATTR}="1"]`)).toHaveLength(1);
    });
    expect(Array.from(scrollContainer.children)).toEqual([
      scrollContainer.querySelector(`section[${SIDEBAR_PINS_ATTR}="1"]`),
      scrollContainer.querySelector(`section[${SIDEBAR_RECENTS_ATTR}="1"]`),
      exploreGroup,
      buildGroup,
    ]);
  });

  it('bootstraps from chatStats, tracks usage:turn-recorded, syncs /library rows, renders empty state, and disposes cleanly', async () => {
    window.history.replaceState({}, '', '/library');
    createRealisticSidebarDom({ width: 240 });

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

    await storage.set(STORAGE_KEYS.dataKey('real-links', RECENTS_DATA_KEY), []);
    await vi.waitFor(() => {
      const emptyEl = document.querySelector('.aispp-sp-empty');
      expect(emptyEl?.textContent).toBe('Open History once to sync.');
    });

    await manager.setEnabled('real-links', false);
    expect(document.querySelector(`section[${SIDEBAR_PINS_ATTR}="1"]`)).toBeNull();
    expect(document.querySelector(`section[${SIDEBAR_RECENTS_ATTR}="1"]`)).toBeNull();
    expect(document.querySelector('style[data-aispp-sidebar-pins-style="1"]')).toBeNull();
  });
});
