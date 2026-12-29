import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aistudioAdapter,
  hydrateAndReadAllTurns,
  readRenderedTurns,
  scrollToTurnIndex,
  type TranscriptTurn,
} from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, ShadowUiHost } from '../../src/core/types';
import { plugin as turnNavigatorPlugin } from '../../src/plugins/turn-navigator';
import {
  buildExportFilename,
  formatChatAsMarkdown,
} from '../../src/plugins/turn-navigator/exporter';
import {
  ChatHydrationCache,
  HYDRATION_CACHE_TTL_MS,
  planIncrementalHydration,
  toLiveTurnSnapshot,
  type LiveTurnSnapshot,
} from '../../src/plugins/turn-navigator/hydration-cache';
import { formatHydrationProgressText } from '../../src/plugins/turn-navigator/ui';

function createMemoryBackend(): StorageBackend {
  const store = new Map<string, unknown>();
  return {
    async get(keys) {
      const out: Record<string, unknown> = {};
      if (keys === null) {
        for (const [k, v] of store.entries()) out[k] = v;
        return out;
      }
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        if (store.has(k)) out[k] = store.get(k);
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) store.set(k, v);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
    },
    addChangeListener: () => () => {},
  };
}

function createMockUi(): ShadowUiHost & {
  quickActions: Map<string, { label: string; shortcut?: string; onClick: () => void | Promise<void> }>;
  dialogs: Map<string, HTMLDialogElement>;
  toast: ReturnType<typeof vi.fn>;
} {
  const quickActions = new Map<
    string,
    { label: string; shortcut?: string; onClick: () => void | Promise<void> }
  >();
  const dialogs = new Map<string, HTMLDialogElement>();
  return {
    quickActions,
    dialogs,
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
    }),
    unmountDialog: vi.fn((id) => {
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

function buildDomTurn(
  role: 'User' | 'Model',
  opts: {
    domId?: string;
    text?: string;
    thought?: string;
    code?: { lang: string; body: string };
    timestamp?: string;
    virtualized?: boolean;
  }
): HTMLElement {
  const turn = document.createElement('ms-chat-turn');
  if (opts.domId) {
    turn.setAttribute('data-turn-id', opts.domId);
  }
  const container = document.createElement('div');
  container.setAttribute('data-turn-role', role);
  container.className = `chat-turn-container ${role.toLowerCase()}`;
  turn.appendChild(container);

  if (opts.virtualized) {
    return turn;
  }

  if (opts.thought) {
    const thoughtChunk = document.createElement('ms-thought-chunk');
    const p = document.createElement('p');
    p.textContent = opts.thought;
    thoughtChunk.appendChild(p);
    container.appendChild(thoughtChunk);
  }

  if (opts.text) {
    const textChunk = document.createElement('ms-text-chunk');
    const p = document.createElement('p');
    p.textContent = opts.text;
    textChunk.appendChild(p);
    container.appendChild(textChunk);
  }

  if (opts.code) {
    const codeBlock = document.createElement('ms-code-block');
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.className = `language-${opts.code.lang}`;
    code.textContent = opts.code.body;
    pre.appendChild(code);
    codeBlock.appendChild(pre);
    container.appendChild(codeBlock);
  }

  if (opts.timestamp) {
    const footer = document.createElement('ms-turn-footer');
    const time = document.createElement('time');
    time.textContent = opts.timestamp;
    footer.appendChild(time);
    container.appendChild(footer);
  }

  return turn;
}

describe('Turn Navigator Markdown exporter', () => {
  const fixedDate = new Date(2026, 11, 25, 14, 30, 0);

  const sampleTurns: TranscriptTurn[] = [
    {
      index: 0,
      role: 'user',
      text: 'Show a TypeScript debounce helper.',
      timestamp: '2:14 PM',
      hasCode: false,
      virtualized: false,
    },
    {
      index: 1,
      role: 'model',
      text: 'Here is a typed helper:\n\n```ts\nexport function debounce(fn: () => void, ms: number) {\n  let id: number | undefined;\n  return () => {\n    clearTimeout(id);\n    id = window.setTimeout(fn, ms);\n  };\n}\n```',
      thought: 'Keep the debounce helper small and dependency-free.',
      timestamp: '2:15 PM',
      hasCode: true,
      virtualized: false,
    },
  ];

  it('formats header, metadata, code fences, and toggles thoughts & timestamps cleanly', () => {
    const withThoughtsAndTs = formatChatAsMarkdown(sampleTurns, {
      includeThoughts: true,
      includeTimestamps: true,
      title: 'Debounce Helper',
      model: 'gemini-2.5-pro',
      exportedAt: fixedDate,
    });

    expect(withThoughtsAndTs).toContain('# Debounce Helper');
    expect(withThoughtsAndTs).toContain(
      '> Exported from Google AI Studio · 2026-12-25 · Model: gemini-2.5-pro · 2 turns'
    );
    expect(withThoughtsAndTs).toContain('## Turn 1 · User (2:14 PM)');
    expect(withThoughtsAndTs).toContain('## Turn 2 · Model (2:15 PM)');
    expect(withThoughtsAndTs).toContain(
      '<details>\n<summary>Thought</summary>\n\nKeep the debounce helper small and dependency-free.\n\n</details>'
    );
    expect(withThoughtsAndTs).toContain('```ts\nexport function debounce');

    const withoutThoughtsOrTs = formatChatAsMarkdown(sampleTurns, {
      includeThoughts: false,
      includeTimestamps: false,
      title: 'Debounce Helper',
      model: 'unknown',
      exportedAt: fixedDate,
    });

    expect(withoutThoughtsOrTs).toContain(
      '> Exported from Google AI Studio · 2026-12-25 · 2 turns'
    );
    expect(withoutThoughtsOrTs).not.toContain('Model: unknown');
    expect(withoutThoughtsOrTs).toContain('## Turn 1 · User\n\n');
    expect(withoutThoughtsOrTs).not.toContain('(2:14 PM)');
    expect(withoutThoughtsOrTs).not.toContain('<details>');
    expect(withoutThoughtsOrTs).not.toContain('dependency-free');
  });

  it('handles empty conversations and unhydrated virtualized turns gracefully', () => {
    const emptyMd = formatChatAsMarkdown([], {
      includeThoughts: false,
      includeTimestamps: true,
      exportedAt: fixedDate,
    });
    expect(emptyMd).toContain('# Untitled Chat');
    expect(emptyMd).toContain('0 turns');
    expect(emptyMd).toContain('_No turns found in this conversation._');

    const virtualMd = formatChatAsMarkdown(
      [
        {
          index: 0,
          role: 'user',
          text: '',
          hasCode: false,
          virtualized: true,
        },
      ],
      {
        includeThoughts: false,
        includeTimestamps: false,
        title: 'Long Chat',
        exportedAt: fixedDate,
      }
    );
    expect(virtualMd).toContain('## Turn 1 · User');
    expect(virtualMd).toContain('_(Off-screen turn — not hydrated)_');
  });

  it('sanitizes Windows and cross-platform invalid filename characters cleanly', () => {
    expect(buildExportFilename('API: Design <v2> / Draft? *Final*', fixedDate)).toBe(
      'api-design-v2-draft-final-2026-12-25.md'
    );
    expect(buildExportFilename('CON', fixedDate)).toBe('ai-studio-chat-2026-12-25.md');
    expect(buildExportFilename('   ...   ', fixedDate)).toBe('ai-studio-chat-2026-12-25.md');
    expect(buildExportFilename('My_Project\\Notes|2026', fixedDate)).toBe(
      'my-project-notes-2026-2026-12-25.md'
    );
  });
});

describe('Per-chat hydration cache & incremental planner', () => {
  function makeHydratedTurns(count: number, withDomIds = false): TranscriptTurn[] {
    return Array.from({ length: count }, (_, i) => {
      const role: 'user' | 'model' = i % 2 === 0 ? 'user' : 'model';
      return {
        index: i,
        ...(withDomIds ? { domId: `turn-${i}` } : {}),
        role,
        text: `Turn #${i + 1} content`,
        ...(role === 'model' ? { thought: `Model reasoning for #${i + 1}` } : {}),
        timestamp: `10:${String(i % 60).padStart(2, '0')} AM`,
        hasCode: i % 3 === 0,
        virtualized: false,
      };
    });
  }

  function makeLiveOffscreen(
    count: number,
    opts: { withDomIds?: boolean; onScreenIndices?: Set<number>; overrideText?: Map<number, string> } = {}
  ): LiveTurnSnapshot[] {
    return Array.from({ length: count }, (_, i) => {
      const role: 'user' | 'model' = i % 2 === 0 ? 'user' : 'model';
      const onScreen = opts.onScreenIndices?.has(i) ?? false;
      const text = onScreen ? opts.overrideText?.get(i) ?? `Turn #${i + 1} content` : '';
      return toLiveTurnSnapshot({
        index: i,
        ...(opts.withDomIds ? { domId: `turn-${i}` } : {}),
        role,
        text,
        ...(onScreen && role === 'model' ? { thought: `Model reasoning for #${i + 1}` } : {}),
        hasCode: false,
        virtualized: !onScreen,
      });
    });
  }

  it('queues all off-screen turns on full cache miss while refreshing on-screen turns for free', () => {
    const live = makeLiveOffscreen(5, { onScreenIndices: new Set([3, 4]) });
    const plan = planIncrementalHydration(live, null, 1_000, HYDRATION_CACHE_TTL_MS);

    expect(plan.cacheInvalidated).toBe(true);
    expect(plan.invalidationReason).toBe('no-cache');
    expect(plan.reusedFromCacheCount).toBe(0);
    expect(plan.refreshedOnScreenCount).toBe(2);
    expect(plan.turnsToHydrate).toEqual([0, 1, 2]);
    expect(plan.mergedTurns[3].virtualized).toBe(false);
    expect(plan.mergedTurns[0].virtualized).toBe(true);
  });

  it('achieves 100% cache hit with 0 turns to scroll when all off-screen turns match', () => {
    const cache = new ChatHydrationCache();
    const baseTime = 10_000;
    const entry = cache.setFromTurns('chat-161', makeHydratedTurns(161), baseTime);

    const live = makeLiveOffscreen(161, { onScreenIndices: new Set([159, 160]) });
    const plan = planIncrementalHydration(live, entry, baseTime + 60_000, HYDRATION_CACHE_TTL_MS);

    expect(plan.turnsToHydrate).toEqual([]);
    expect(plan.reusedFromCacheCount).toBe(159);
    expect(plan.refreshedOnScreenCount).toBe(2);
    expect(plan.cacheInvalidated).toBe(false);
    expect(plan.mergedTurns[0].text).toBe('Turn #1 content');
    expect(plan.mergedTurns[1].thought).toBe('Model reasoning for #2');
    expect(plan.mergedTurns[1].timestamp).toBe('10:01 AM');
  });

  it('queues only the 3 newly added turns when 161 are already cached (incremental hit)', () => {
    const cache = new ChatHydrationCache();
    const baseTime = 20_000;
    const entry = cache.setFromTurns('chat-164', makeHydratedTurns(161), baseTime);

    // 164 total turns, all off-screen -> 161 cached, only indices 161, 162, 163 need scroll-hydration
    const live = makeLiveOffscreen(164);
    const plan = planIncrementalHydration(live, entry, baseTime + 30_000, HYDRATION_CACHE_TTL_MS);

    expect(plan.reusedFromCacheCount).toBe(161);
    expect(plan.turnsToHydrate).toEqual([161, 162, 163]);
    expect(plan.cacheInvalidated).toBe(false);

    expect(
      formatHydrationProgressText({
        hydrated: 1,
        pendingTotal: 3,
        cachedCount: 161,
        totalTurns: 164,
        isIncremental: true,
      })
    ).toBe('Hydrating 3 new turns (161 cached)… 1 / 3');
  });

  it('refreshes edited on-screen turns directly from the DOM with zero scrolling', () => {
    const cache = new ChatHydrationCache();
    const baseTime = 30_000;
    const entry = cache.setFromTurns('chat-edit', makeHydratedTurns(6), baseTime);

    const live = makeLiveOffscreen(6, {
      onScreenIndices: new Set([5]),
      overrideText: new Map([[5, 'Regenerated fresh answer from model']]),
    });
    const plan = planIncrementalHydration(live, entry, baseTime + 5_000, HYDRATION_CACHE_TTL_MS);

    expect(plan.turnsToHydrate).toEqual([]);
    expect(plan.reusedFromCacheCount).toBe(5);
    expect(plan.refreshedOnScreenCount).toBe(1);
    expect(plan.mergedTurns[5].text).toBe('Regenerated fresh answer from model');
    expect(plan.mergedTurns[0].text).toBe('Turn #1 content');
  });

  it('expires cached entries after 15-minute TTL', () => {
    const cache = new ChatHydrationCache();
    const baseTime = 100_000;
    const entry = cache.setFromTurns('chat-ttl', makeHydratedTurns(4), baseTime);

    const live = makeLiveOffscreen(4);
    const expiredPlan = planIncrementalHydration(
      live,
      entry,
      baseTime + HYDRATION_CACHE_TTL_MS,
      HYDRATION_CACHE_TTL_MS
    );

    expect(expiredPlan.cacheInvalidated).toBe(true);
    expect(expiredPlan.invalidationReason).toBe('expired');
    expect(expiredPlan.turnsToHydrate).toEqual([0, 1, 2, 3]);
    expect(cache.get('chat-ttl', baseTime + HYDRATION_CACHE_TTL_MS)).toBeNull();
  });

  it('handles turn-count shrink & structural mismatches safely (both with and without DOM IDs)', () => {
    const cache = new ChatHydrationCache();
    const baseTime = 200_000;

    // 1. With stable DOM IDs: deleting earlier turns still reuses surviving turns by domId
    const domIdEntry = cache.setFromTurns('chat-dom-ids', makeHydratedTurns(6, true), baseTime);
    const survivingLive: LiveTurnSnapshot[] = [
      toLiveTurnSnapshot({ index: 0, domId: 'turn-0', role: 'user', text: '', hasCode: false, virtualized: true }),
      toLiveTurnSnapshot({ index: 1, domId: 'turn-1', role: 'model', text: '', hasCode: false, virtualized: true }),
      // turn-2 and turn-3 deleted; turn-4 and turn-5 shifted up, plus brand new turn-new
      toLiveTurnSnapshot({ index: 2, domId: 'turn-4', role: 'user', text: '', hasCode: false, virtualized: true }),
      toLiveTurnSnapshot({ index: 3, domId: 'turn-5', role: 'model', text: '', hasCode: false, virtualized: true }),
      toLiveTurnSnapshot({ index: 4, domId: 'turn-new', role: 'user', text: '', hasCode: false, virtualized: true }),
    ];
    const domIdPlan = planIncrementalHydration(survivingLive, domIdEntry, baseTime + 1_000);
    expect(domIdPlan.reusedFromCacheCount).toBe(4);
    expect(domIdPlan.turnsToHydrate).toEqual([4]);
    expect(domIdPlan.mergedTurns[2].text).toBe('Turn #5 content');
    expect(domIdPlan.mergedTurns[3].text).toBe('Turn #6 content');

    // 2. Without DOM IDs: tail deletion verified by on-screen bottom anchor preserves intact prefix
    const posEntry = cache.setFromTurns('chat-pos', makeHydratedTurns(6, false), baseTime);
    const tailDeletedLive = makeLiveOffscreen(4, { onScreenIndices: new Set([3]) });
    const tailPlan = planIncrementalHydration(tailDeletedLive, posEntry, baseTime + 1_000);
    expect(tailPlan.turnsToHydrate).toEqual([]);
    expect(tailPlan.reusedFromCacheCount).toBe(3);

    // 3. Without DOM IDs: middle deletion detected when on-screen bottom turn holds shifted text
    const middleDeletedLive = makeLiveOffscreen(4, {
      onScreenIndices: new Set([3]),
      overrideText: new Map([[3, 'Turn #6 content']]), // old index 5 shifted to index 3!
    });
    const shiftedPlan = planIncrementalHydration(middleDeletedLive, posEntry, baseTime + 1_000);
    expect(shiftedPlan.cacheInvalidated).toBe(true);
    expect(shiftedPlan.invalidationReason).toBe('shrunk-incompatible');
    expect(shiftedPlan.turnsToHydrate).toEqual([0, 1, 2]);
  });

  it('enforces LRU max 5 chats and supports forced rescan via invalidate()', () => {
    const cache = new ChatHydrationCache({ maxChats: 5 });
    const turns = makeHydratedTurns(2);

    cache.setFromTurns('chat-1', turns, 100);
    cache.setFromTurns('chat-2', turns, 200);
    cache.setFromTurns('chat-3', turns, 300);
    cache.setFromTurns('chat-4', turns, 400);
    cache.setFromTurns('chat-5', turns, 500);
    // Touch chat-1 so chat-2 becomes the LRU entry
    expect(cache.get('chat-1', 550)).not.toBeNull();
    cache.setFromTurns('chat-6', turns, 600);

    expect(cache.size()).toBe(5);
    expect(cache.hasValidCache('chat-2', 650)).toBe(false);
    expect(cache.hasValidCache('chat-1', 650)).toBe(true);
    expect(cache.hasValidCache('chat-6', 650)).toBe(true);

    // Forced rescan invalidates only that chat
    cache.invalidate('chat-1');
    expect(cache.hasValidCache('chat-1', 650)).toBe(false);
    const rescanPlan = planIncrementalHydration(makeLiveOffscreen(2), cache.get('chat-1', 650), 650);
    expect(rescanPlan.turnsToHydrate).toEqual([0, 1]);
  });
});

describe('Adapter transcript extraction & virtualized hydration', () => {
  beforeEach(() => {
    document.body.textContent = '';
  });

  afterEach(() => {
    document.body.textContent = '';
    vi.useRealTimers();
  });

  it('reads outer ms-chat-turn nodes without duplication, preserving domId, code blocks, and thoughts', () => {
    const t1 = buildDomTurn('User', { domId: 'turn-u1', text: 'Explain closures', timestamp: '10:01 AM' });
    const t2 = buildDomTurn('Model', {
      domId: 'turn-m1',
      thought: 'Think of a concise JS example.',
      text: 'A closure captures lexical scope.',
      code: { lang: 'js', body: 'const add = (a) => (b) => a + b;' },
      timestamp: '10:02 AM',
    });
    const t3 = buildDomTurn('User', { domId: 'turn-u2', virtualized: true });
    document.body.append(t1, t2, t3);

    const turns = readRenderedTurns(document);
    expect(turns).toHaveLength(3);
    expect(turns[0]).toMatchObject({
      index: 0,
      domId: 'turn-u1',
      role: 'user',
      text: 'Explain closures',
      timestamp: '10:01 AM',
      hasCode: false,
      virtualized: false,
    });
    expect(turns[1]).toMatchObject({
      index: 1,
      domId: 'turn-m1',
      role: 'model',
      thought: 'Think of a concise JS example.',
      timestamp: '10:02 AM',
      hasCode: true,
      virtualized: false,
    });
    expect(turns[1].text).toContain('A closure captures lexical scope.');
    expect(turns[1].text).toContain('```js\nconst add = (a) => (b) => a + b;\n```');
    expect(turns[2]).toMatchObject({
      index: 2,
      domId: 'turn-u2',
      role: 'user',
      text: '',
      virtualized: true,
    });
  });

  it('hydrates only targetIndices when provided and restores exact scrollTop', async () => {
    const scroller = document.createElement('ms-autoscroll-container');
    Object.defineProperty(scroller, 'scrollHeight', { value: 3000, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true });
    scroller.scrollTop = 420;

    const t0 = buildDomTurn('User', { virtualized: true });
    const t1 = buildDomTurn('Model', { virtualized: true });
    const t2 = buildDomTurn('User', { text: 'Already mounted turn' });

    const scrollT0 = vi.fn();
    const scrollT1 = vi.fn(() => {
      scroller.scrollTop = 100;
      const roleWrap = t1.querySelector('[data-turn-role="Model"]');
      if (roleWrap && !roleWrap.querySelector('p')) {
        const p = document.createElement('p');
        p.textContent = 'Targeted turn #2 content';
        roleWrap.appendChild(p);
      }
    });
    t0.scrollIntoView = scrollT0;
    t1.scrollIntoView = scrollT1;

    scroller.append(t0, t1, t2);
    document.body.appendChild(scroller);

    const progressUpdates: Array<[number, number]> = [];
    const hydrated = await hydrateAndReadAllTurns({
      doc: document,
      settleMs: 20,
      targetIndices: [1],
      onProgress: (loaded, total) => progressUpdates.push([loaded, total]),
    });

    expect(scrollT0).not.toHaveBeenCalled();
    expect(scrollT1).toHaveBeenCalledTimes(1);
    expect(hydrated[1].virtualized).toBe(false);
    expect(hydrated[1].text).toBe('Targeted turn #2 content');
    expect(progressUpdates).toEqual([
      [0, 1],
      [1, 1],
    ]);
    expect(scroller.scrollTop).toBe(420);
  });

  it('hydrates all virtualized turns when targetIndices is omitted and always restores scrollTop', async () => {
    const scroller = document.createElement('ms-autoscroll-container');
    Object.defineProperty(scroller, 'scrollHeight', { value: 3000, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true });
    scroller.scrollTop = 420;

    const t1 = buildDomTurn('User', { virtualized: true });
    const t2 = buildDomTurn('Model', { text: 'Already mounted turn' });

    t1.scrollIntoView = vi.fn(() => {
      scroller.scrollTop = 0;
      const roleWrap = t1.querySelector('[data-turn-role="User"]');
      if (roleWrap && !roleWrap.querySelector('p')) {
        const p = document.createElement('p');
        p.textContent = 'Hydrated first turn content';
        roleWrap.appendChild(p);
      }
    });

    scroller.append(t1, t2);
    document.body.appendChild(scroller);

    const progressUpdates: Array<[number, number]> = [];
    const hydrated = await hydrateAndReadAllTurns({
      doc: document,
      settleMs: 20,
      onProgress: (loaded, total) => progressUpdates.push([loaded, total]),
    });

    expect(hydrated).toHaveLength(2);
    expect(hydrated[0].virtualized).toBe(false);
    expect(hydrated[0].text).toBe('Hydrated first turn content');
    expect(hydrated[1].text).toBe('Already mounted turn');
    expect(progressUpdates.length).toBeGreaterThanOrEqual(2);
    expect(scroller.scrollTop).toBe(420);
  });

  it('scrolls to a turn and clears highlight class after duration', () => {
    vi.useFakeTimers();
    const t1 = buildDomTurn('User', { text: 'First turn' });
    const scrollSpy = vi.fn();
    t1.scrollIntoView = scrollSpy;
    document.body.appendChild(t1);

    expect(scrollToTurnIndex(0, document)).toBe(true);
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(t1.classList.contains('aispp-turn-highlight')).toBe(true);

    vi.advanceTimersByTime(1500);
    expect(t1.classList.contains('aispp-turn-highlight')).toBe(false);
  });
});

describe('Turn Navigator plugin: cache reuse, notifications, clipboard recovery & preview sync', () => {
  let manager: PluginManager | null = null;
  let ui: ReturnType<typeof createMockUi>;
  let originalClipboard: PropertyDescriptor | undefined;
  let originalHasFocus: (() => boolean) | undefined;

  beforeEach(() => {
    document.body.textContent = '';
    ui = createMockUi();
    originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    originalHasFocus = document.hasFocus;
    window.history.replaceState({}, '', '/prompts/test-chat-123');
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('turn-navigator', false);
      manager = null;
    }
    if (originalClipboard) {
      Object.defineProperty(navigator, 'clipboard', originalClipboard);
    } else {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
    if (originalHasFocus) {
      document.hasFocus = originalHasFocus;
    }
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.textContent = '';
  });

  async function bootPluginWithCustomAdapter(
    overrides?: Partial<typeof aistudioAdapter.actions>
  ): Promise<{ dialog: HTMLDialogElement; bus: EventBus }> {
    const bus = new EventBus();
    const storage = new StorageManager(createMemoryBackend());
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    const adapter = {
      selectors: aistudioAdapter.selectors,
      actions: {
        ...aistudioAdapter.actions,
        ...overrides,
      },
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter });
    manager.register(turnNavigatorPlugin);
    await manager.boot();

    const dialog = ui.dialogs.get('turn-navigator:turn-navigator')!;
    return { dialog, bus };
  }

  function mockClipboard(writeTextImpl: (text: string) => Promise<void>) {
    const writeText = vi.fn(writeTextImpl);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    return writeText;
  }

  it('registers quick actions, toggles dialog on Alt+J, and tears down cleanly', async () => {
    const { dialog } = await bootPluginWithCustomAdapter();

    expect(turnNavigatorPlugin.dataPortability).toBe('portable');
    expect(ui.quickActions.has('turn-navigator:open-turn-navigator')).toBe(true);
    expect(ui.quickActions.has('turn-navigator:export-chat-markdown')).toBe(true);
    expect(dialog.open).toBe(false);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', altKey: true, bubbles: true })
    );
    expect(dialog.hasAttribute('open')).toBe(true);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', altKey: true, bubbles: true })
    );
    expect(dialog.hasAttribute('open')).toBe(false);

    await manager!.setEnabled('turn-navigator', false);
    expect(ui.quickActions.size).toBe(0);
    expect(ui.dialogs.size).toBe(0);
  });

  it('reuses cached turns when toggling Include Thoughts / Include Timestamps without re-hydrating and populates off-screen previews', async () => {
    // Live DOM has 2 off-screen virtualized turns + 1 on-screen turn
    const liveTurns: TranscriptTurn[] = [
      { index: 0, domId: 't0', role: 'user', text: '', hasCode: false, virtualized: true },
      { index: 1, domId: 't1', role: 'model', text: '', hasCode: false, virtualized: true },
      { index: 2, domId: 't2', role: 'user', text: 'Follow-up question', timestamp: '10:05 AM', hasCode: false, virtualized: false },
    ];

    const hydratedTurns: TranscriptTurn[] = [
      { index: 0, domId: 't0', role: 'user', text: 'Explain virtual scrolling', timestamp: '10:01 AM', hasCode: false, virtualized: false },
      { index: 1, domId: 't1', role: 'model', text: 'Virtual scrolling recycles DOM nodes.', thought: 'Secret chain of thought reasoning', timestamp: '10:02 AM', hasCode: false, virtualized: false },
      liveTurns[2],
    ];

    const readRenderedTurnsMock = vi.fn(() => liveTurns.map((t) => ({ ...t })));
    const hydrateMock = vi.fn(async () => hydratedTurns.map((t) => ({ ...t })));
    const writeText = mockClipboard(async () => {});

    const { dialog } = await bootPluginWithCustomAdapter({
      readRenderedTurns: readRenderedTurnsMock,
      hydrateAndReadAllTurns: hydrateMock,
    });

    // Open with Export expanded — initially turns #1 and #2 show off-screen placeholder and Rescan row is hidden
    ui.quickActions.get('turn-navigator:export-chat-markdown')!.onClick();
    expect(dialog.textContent).toContain('Off-screen turn — click to jump');
    const cacheRow = dialog.querySelector<HTMLElement>('.aispp-tn-cache-row')!;
    expect(cacheRow.hidden).toBe(true);

    // 1st click: Copy Markdown (Include Thoughts OFF, Include Timestamps ON) -> hydrates once
    const copyBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="copy"]')!;
    copyBtn.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(dialog.querySelector<HTMLElement>('.aispp-tn-status')!.hidden).toBe(false));

    expect(hydrateMock).toHaveBeenCalledTimes(1);
    expect(hydrateMock).toHaveBeenCalledWith(expect.objectContaining({ targetIndices: [0, 1] }));
    const firstMd = writeText.mock.calls[0][0];
    expect(firstMd).toContain('Explain virtual scrolling');
    expect(firstMd).toContain('(10:02 AM)');
    expect(firstMd).not.toContain('Secret chain of thought reasoning');

    // Verify copy success banner, button state, toast, cache row, AND populated previews in Turn Navigator list!
    const statusBanner = dialog.querySelector<HTMLElement>('.aispp-tn-status')!;
    expect(statusBanner.hidden).toBe(false);
    expect(statusBanner.classList.contains('aispp-tn-status--success')).toBe(true);
    expect(statusBanner.textContent).toContain('✓ Copied 3 turns to clipboard');
    expect(copyBtn.textContent).toBe('✓ Copied!');
    expect(copyBtn.classList.contains('aispp-tn-btn-success')).toBe(true);
    expect(ui.toast).toHaveBeenCalledWith(
      'Copied 3 turns to clipboard',
      expect.objectContaining({ level: 'info' })
    );

    // Hydrated cache immediately populates previously off-screen previews & makes them searchable!
    expect(cacheRow.hidden).toBe(false);
    expect(cacheRow.textContent).toContain('3 turns cached');
    expect(dialog.textContent).not.toContain('Off-screen turn — click to jump');
    expect(dialog.textContent).toContain('Explain virtual scrolling');
    expect(dialog.textContent).toContain('Virtual scrolling recycles DOM nodes.');

    // Search for hydrated off-screen text finds Turn #1
    const searchInput = dialog.querySelector<HTMLInputElement>('.aispp-tn-search-input')!;
    searchInput.value = 'recycles DOM';
    searchInput.dispatchEvent(new Event('input'));
    const visibleCards = dialog.querySelectorAll('.aispp-tn-card');
    expect(visibleCards).toHaveLength(1);
    expect(visibleCards[0].textContent).toContain('#2');

    // 2nd click: Toggle Include Thoughts ON and Include Timestamps OFF -> 0ms instant cache hit (NO re-hydration!)
    const checkboxes = dialog.querySelectorAll<HTMLInputElement>('.aispp-tn-check-label input');
    const thoughtsCheckbox = checkboxes[0];
    const timestampsCheckbox = checkboxes[1];
    thoughtsCheckbox.checked = true;
    thoughtsCheckbox.dispatchEvent(new Event('change'));
    timestampsCheckbox.checked = false;
    timestampsCheckbox.dispatchEvent(new Event('change'));

    copyBtn.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(statusBanner.hidden).toBe(false));

    expect(hydrateMock).toHaveBeenCalledTimes(1); // STILL 1 — zero scrolling!
    const secondMd = writeText.mock.calls[1][0];
    expect(secondMd).toContain('<details>\n<summary>Thought</summary>\n\nSecret chain of thought reasoning\n\n</details>');
    expect(secondMd).not.toContain('(10:02 AM)');
    expect(statusBanner.textContent).toContain('instant from cache');

    // Clicking Rescan forces a full fresh hydration pass
    const rescanBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="rescan"]')!;
    rescanBtn.click();
    await vi.waitFor(() => expect(hydrateMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(statusBanner.textContent).toContain('✓ Rescanned 3 turns'));
  });

  it('recovers cleanly from unfocused clipboard NotAllowedError without discarding cache and copies in 0ms on 1-click button', async () => {
    const liveTurns: TranscriptTurn[] = [
      { index: 0, domId: 'a0', role: 'user', text: '', hasCode: false, virtualized: true },
      { index: 1, domId: 'a1', role: 'model', text: 'Visible answer', hasCode: false, virtualized: false },
    ];
    const hydratedTurns: TranscriptTurn[] = [
      { index: 0, domId: 'a0', role: 'user', text: 'Off-screen question recovered', hasCode: false, virtualized: false },
      liveTurns[1],
    ];

    const hydrateMock = vi.fn(async () => hydratedTurns.map((t) => ({ ...t })));

    // First clipboard write fails with NotAllowedError (unfocused tab); second succeeds!
    let shouldFailClipboard = true;
    const writeText = mockClipboard(async () => {
      if (shouldFailClipboard) {
        const err = new Error('Document is not focused.');
        err.name = 'NotAllowedError';
        throw err;
      }
    });
    document.hasFocus = () => !shouldFailClipboard;

    const { dialog } = await bootPluginWithCustomAdapter({
      readRenderedTurns: vi.fn(() => liveTurns.map((t) => ({ ...t }))),
      hydrateAndReadAllTurns: hydrateMock,
    });

    ui.quickActions.get('turn-navigator:export-chat-markdown')!.onClick();
    const copyBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="copy"]')!;
    copyBtn.click();

    const statusBanner = dialog.querySelector<HTMLElement>('.aispp-tn-status')!;
    await vi.waitFor(() => expect(statusBanner.hidden).toBe(false));

    // Amber recovery banner with 1-click Copy Ready Markdown button
    expect(statusBanner.classList.contains('aispp-tn-status--warn')).toBe(true);
    expect(statusBanner.textContent).toContain(
      'Hydrated 2 turns — browser blocked auto-copy while tab was unfocused'
    );
    expect(ui.toast).toHaveBeenCalledWith(
      'Hydration finished — click Copy Ready Markdown to copy',
      expect.objectContaining({ level: 'warn' })
    );

    // Cache was preserved AND preview was populated even though auto-copy failed!
    expect(dialog.textContent).toContain('Off-screen question recovered');
    expect(dialog.querySelector<HTMLElement>('.aispp-tn-cache-row')!.hidden).toBe(false);

    // Now tab regains focus and user clicks "Copy Ready Markdown" -> copies in 0ms with NO re-hydration
    shouldFailClipboard = false;
    const recoveryBtn = dialog.querySelector<HTMLButtonElement>(
      '[data-aispp-tn-action="recovery-copy"]'
    )!;
    expect(recoveryBtn.textContent).toBe('Copy Ready Markdown');
    recoveryBtn.click();

    await vi.waitFor(() =>
      expect(statusBanner.classList.contains('aispp-tn-status--success')).toBe(true)
    );
    expect(hydrateMock).toHaveBeenCalledTimes(1); // Zero extra hydration calls!
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText.mock.calls[1][0]).toContain('Off-screen question recovered');
    expect(statusBanner.textContent).toContain('✓ Copied 2 turns to clipboard');
    expect(statusBanner.textContent).toContain('instant from cache');
    expect(copyBtn.textContent).toBe('✓ Copied!');
    expect(ui.toast).toHaveBeenCalledWith(
      'Copied 2 turns to clipboard',
      expect.objectContaining({ level: 'info' })
    );
  });

  it('reverts the Copy button success flash back to default after 2.5 seconds and supports dismissing status banner', async () => {
    vi.useFakeTimers();
    const liveTurns: TranscriptTurn[] = [
      { index: 0, role: 'user', text: 'Quick chat', hasCode: false, virtualized: false },
    ];
    mockClipboard(async () => {});

    const { dialog } = await bootPluginWithCustomAdapter({
      readRenderedTurns: vi.fn(() => liveTurns),
      hydrateAndReadAllTurns: vi.fn(async () => liveTurns),
    });

    ui.quickActions.get('turn-navigator:export-chat-markdown')!.onClick();
    const copyBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="copy"]')!;
    copyBtn.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(copyBtn.textContent).toBe('✓ Copied!');
    expect(copyBtn.classList.contains('aispp-tn-btn-success')).toBe(true);

    vi.advanceTimersByTime(2500);
    expect(copyBtn.textContent).toBe('📋 Copy Markdown');
    expect(copyBtn.classList.contains('aispp-tn-btn-success')).toBe(false);

    // Banner remains visible until dismissed
    const statusBanner = dialog.querySelector<HTMLElement>('.aispp-tn-status')!;
    expect(statusBanner.hidden).toBe(false);
    const dismissBtn = statusBanner.querySelector<HTMLButtonElement>('.aispp-tn-status-dismiss')!;
    dismissBtn.click();
    expect(statusBanner.hidden).toBe(true);
  });

  it('shows incremental scan count on newly added turns and shows Download success banner + button flash', async () => {
    let turnList: TranscriptTurn[] = [
      { index: 0, domId: 'inc-0', role: 'user', text: '', hasCode: false, virtualized: true },
      { index: 1, domId: 'inc-1', role: 'model', text: '', hasCode: false, virtualized: true },
    ];
    let hydratedMap: Record<number, TranscriptTurn> = {
      0: { index: 0, domId: 'inc-0', role: 'user', text: 'First question', hasCode: false, virtualized: false },
      1: { index: 1, domId: 'inc-1', role: 'model', text: 'First answer', hasCode: false, virtualized: false },
    };

    const hydrateMock = vi.fn(async (opts?: { targetIndices?: readonly number[] }) => {
      return turnList.map((t) => {
        if (opts?.targetIndices && !opts.targetIndices.includes(t.index)) {
          return { ...t };
        }
        return { ...(hydratedMap[t.index] ?? t) };
      });
    });

    const writeText = mockClipboard(async () => {});
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const createObjectURLSpy = vi.fn(() => 'blob:mock-md');
    const revokeObjectURLSpy = vi.fn();
    URL.createObjectURL = createObjectURLSpy;
    URL.revokeObjectURL = revokeObjectURLSpy;

    try {
      const { dialog } = await bootPluginWithCustomAdapter({
        readRenderedTurns: vi.fn(() => turnList.map((t) => ({ ...t }))),
        hydrateAndReadAllTurns: hydrateMock,
      });

      ui.quickActions.get('turn-navigator:export-chat-markdown')!.onClick();
      const copyBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="copy"]')!;
      const downloadBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="download"]')!;
      const statusBanner = dialog.querySelector<HTMLElement>('.aispp-tn-status')!;

      // 1st copy hydrates turns 0 & 1
      copyBtn.click();
      await vi.waitFor(() => expect(statusBanner.hidden).toBe(false));
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(hydrateMock).toHaveBeenLastCalledWith(expect.objectContaining({ targetIndices: [0, 1] }));

      // Add 2 brand-new off-screen turns (indices 2 & 3)
      turnList = [
        ...turnList,
        { index: 2, domId: 'inc-2', role: 'user', text: '', hasCode: false, virtualized: true },
        { index: 3, domId: 'inc-3', role: 'model', text: '', hasCode: false, virtualized: true },
      ];
      hydratedMap = {
        ...hydratedMap,
        2: { index: 2, domId: 'inc-2', role: 'user', text: 'Second question', hasCode: false, virtualized: false },
        3: { index: 3, domId: 'inc-3', role: 'model', text: 'Second answer', hasCode: false, virtualized: false },
      };

      // 2nd copy only hydrates indices [2, 3] and reports "2 new turns scanned"
      copyBtn.click();
      await vi.waitFor(() => expect(statusBanner.textContent).toContain('2 new turns scanned'));
      expect(writeText).toHaveBeenCalledTimes(2);
      expect(hydrateMock).toHaveBeenLastCalledWith(expect.objectContaining({ targetIndices: [2, 3] }));
      expect(statusBanner.textContent).toContain('✓ Copied 4 turns to clipboard');

      // Download .md hits cache in 0ms (still 2 total hydrate calls), flips button to "✓ Downloaded!", shows green banner
      downloadBtn.click();
      await vi.waitFor(() => expect(statusBanner.textContent).toContain('✓ Downloaded '));
      expect(createObjectURLSpy).toHaveBeenCalledTimes(1);
      expect(hydrateMock).toHaveBeenCalledTimes(2);
      expect(downloadBtn.textContent).toBe('✓ Downloaded!');
      expect(downloadBtn.classList.contains('aispp-tn-btn-success')).toBe(true);
      expect(statusBanner.classList.contains('aispp-tn-status--success')).toBe(true);
      expect(statusBanner.textContent).toContain('4 turns');
      expect(revokeObjectURLSpy).toBeDefined();
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});
