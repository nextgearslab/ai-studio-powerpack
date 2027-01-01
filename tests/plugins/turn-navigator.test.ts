import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aistudioAdapter,
  hasFencedCodeBlock,
  hasRenderedCodeBlock,
  hydrateAndReadAllTurns,
  readRenderedTurns,
  scrollToTurnIndex,
  type TranscriptTurn,
} from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, ShadowUiHost } from '../../src/core/types';
import {
  extractMovedChatCheckpoint,
  plugin as turnNavigatorPlugin,
} from '../../src/plugins/turn-navigator';
import {
  buildExportFilename,
  formatChatAsMarkdown,
} from '../../src/plugins/turn-navigator/exporter';
import {
  ChatHydrationCache,
  HYDRATION_CACHE_TTL_MS,
  computeIndexCoverage,
  planIncrementalHydration,
  toLiveTurnSnapshot,
  type LiveTurnSnapshot,
} from '../../src/plugins/turn-navigator/hydration-cache';
import {
  extractMatchSnippet,
  isPureTurnNumberJump,
  searchTurns,
  splitHighlightSegments,
} from '../../src/plugins/turn-navigator/search';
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
    expect(statusBanner.textContent).toContain('Copied all 3 turns ✓');
    expect(copyBtn.textContent).toBe('✓ Copied!');
    expect(copyBtn.classList.contains('aispp-tn-btn-success')).toBe(true);
    expect(ui.toast).toHaveBeenCalledWith(
      'Copied all 3 turns ✓',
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

    // Amber recovery banner with 1-click Hydrated! Click to Copy Markdown button
    expect(statusBanner.classList.contains('aispp-tn-status--warn')).toBe(true);
    expect(statusBanner.textContent).toContain(
      'Hydrated all 2 turns — browser blocked auto-copy after scrolling'
    );
    expect(ui.toast).toHaveBeenCalledWith(
      'Hydration finished — click "Hydrated! Click to Copy Markdown"',
      expect.objectContaining({ level: 'warn' })
    );

    // Cache was preserved AND preview was populated even though auto-copy failed!
    expect(dialog.textContent).toContain('Off-screen question recovered');
    expect(dialog.querySelector<HTMLElement>('.aispp-tn-cache-row')!.hidden).toBe(false);

    // Now tab regains focus and user clicks "Hydrated! Click to Copy Markdown" -> copies in 0ms with NO re-hydration
    shouldFailClipboard = false;
    const recoveryBtn = dialog.querySelector<HTMLButtonElement>(
      '[data-aispp-tn-action="recovery-copy"]'
    )!;
    expect(recoveryBtn.textContent).toBe('Hydrated! Click to Copy Markdown');
    recoveryBtn.click();

    await vi.waitFor(() =>
      expect(statusBanner.classList.contains('aispp-tn-status--success')).toBe(true)
    );
    expect(hydrateMock).toHaveBeenCalledTimes(1); // Zero extra hydration calls!
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText.mock.calls[1][0]).toContain('Off-screen question recovered');
    expect(statusBanner.textContent).toContain('Copied all 2 turns ✓');
    expect(statusBanner.textContent).toContain('instant from cache');
    expect(copyBtn.textContent).toBe('✓ Copied!');
    expect(ui.toast).toHaveBeenCalledWith(
      'Copied all 2 turns ✓',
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
      expect(statusBanner.textContent).toContain('Copied all 4 turns ✓');

      // Download .md hits cache in 0ms (still 2 total hydrate calls), flips button to "✓ Downloaded!", shows green banner
      downloadBtn.click();
      await vi.waitFor(() => expect(statusBanner.textContent).toContain('Downloaded 4 turns (.md) ✓'));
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

describe('Per-chat search indexing, coverage stats, snippets & hasCode regressions', () => {
  beforeEach(() => {
    document.body.textContent = '';
  });

  afterEach(() => {
    document.body.textContent = '';
    vi.restoreAllMocks();
  });

  it('computes index coverage stats and detects Update index (+N) when new turns append', () => {
    const cache = new ChatHydrationCache({ maxChats: 5 });
    const baseTime = 50_000;

    // 1. Fresh chat: 4 rendered + 7 off-screen = 11 turns -> "Index chat"
    const initialLive: LiveTurnSnapshot[] = Array.from({ length: 11 }, (_, i) =>
      toLiveTurnSnapshot({
        index: i,
        domId: `turn_${i}`,
        role: i % 2 === 0 ? 'user' : 'model',
        text: i >= 7 ? `Sample plain reply ${i + 1}` : '',
        hasCode: false,
        virtualized: i < 7,
      })
    );
    const freshCoverage = computeIndexCoverage(initialLive, null, baseTime);
    expect(freshCoverage.totalTurns).toBe(11);
    expect(freshCoverage.indexedCount).toBe(4);
    expect(freshCoverage.missingCount).toBe(7);
    expect(freshCoverage.missingIndices).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(freshCoverage.isUpdate).toBe(false);
    expect(freshCoverage.actionLabel).toBe('Index chat');

    // 2. After full index of 11 turns -> 0 missing
    const full11: TranscriptTurn[] = Array.from({ length: 11 }, (_, i) => ({
      index: i,
      domId: `turn_${i}`,
      role: i % 2 === 0 ? 'user' : 'model',
      text: `Sample indexed body ${i + 1}`,
      hasCode: false,
      virtualized: false,
    }));
    const entry = cache.setFromTurns('prompt_alpha_01', full11, baseTime);
    const completeCoverage = computeIndexCoverage(initialLive, entry, baseTime + 5_000);
    expect(completeCoverage.indexedCount).toBe(11);
    expect(completeCoverage.missingCount).toBe(0);
    expect(completeCoverage.isUpdate).toBe(false);
    expect(completeCoverage.actionLabel).toBe('');

    // 3. Two new off-screen turns append (total 13) -> "Update index (+2)" targeting only [11, 12]
    const grownLive: LiveTurnSnapshot[] = [
      ...initialLive,
      toLiveTurnSnapshot({
        index: 11,
        domId: 'turn_11',
        role: 'model',
        text: '',
        hasCode: false,
        virtualized: true,
      }),
      toLiveTurnSnapshot({
        index: 12,
        domId: 'turn_12',
        role: 'user',
        text: '',
        hasCode: false,
        virtualized: true,
      }),
    ];
    const updateCoverage = computeIndexCoverage(grownLive, entry, baseTime + 10_000);
    expect(updateCoverage.totalTurns).toBe(13);
    expect(updateCoverage.indexedCount).toBe(11);
    expect(updateCoverage.missingCount).toBe(2);
    expect(updateCoverage.missingIndices).toEqual([11, 12]);
    expect(updateCoverage.isUpdate).toBe(true);
    expect(updateCoverage.actionLabel).toBe('Update index (+2)');
  });

  it('reuses incremental cache on second pass and enforces bounded LRU eviction across chats', () => {
    const cache = new ChatHydrationCache({ maxChats: 4 });
    const makeTurns = (prefix: string, count: number): TranscriptTurn[] =>
      Array.from({ length: count }, (_, i) => ({
        index: i,
        domId: `${prefix}_${i}`,
        role: i % 2 === 0 ? 'user' : 'model',
        text: `${prefix} sample reply ${i + 1}`,
        hasCode: false,
        virtualized: false,
      }));

    // Fill 4 chats (at limit), touch prompt_alpha_01, then add 5th chat -> evicts prompt_beta_02
    cache.setFromTurns('prompt_alpha_01', makeTurns('alpha', 3), 100);
    cache.setFromTurns('prompt_beta_02', makeTurns('beta', 3), 200);
    cache.setFromTurns('prompt_gamma_03', makeTurns('gamma', 3), 300);
    cache.setFromTurns('prompt_delta_04', makeTurns('delta', 3), 400);
    expect(cache.get('prompt_alpha_01', 450)).not.toBeNull();
    cache.setFromTurns('prompt_epsilon_05', makeTurns('epsilon', 3), 500);

    expect(cache.size()).toBe(4);
    expect(cache.hasValidCache('prompt_beta_02', 550)).toBe(false);
    expect(cache.hasValidCache('prompt_alpha_01', 550)).toBe(true);
    expect(cache.hasValidCache('prompt_epsilon_05', 550)).toBe(true);

    // Second pass on prompt_alpha_01 after 1 new turn arrives only schedules index [3]
    const liveAlpha: LiveTurnSnapshot[] = [
      toLiveTurnSnapshot({ index: 0, domId: 'alpha_0', role: 'user', text: '', hasCode: false, virtualized: true }),
      toLiveTurnSnapshot({ index: 1, domId: 'alpha_1', role: 'model', text: '', hasCode: false, virtualized: true }),
      toLiveTurnSnapshot({ index: 2, domId: 'alpha_2', role: 'user', text: '', hasCode: false, virtualized: true }),
      toLiveTurnSnapshot({ index: 3, domId: 'alpha_3', role: 'model', text: '', hasCode: false, virtualized: true }),
    ];
    const cov = computeIndexCoverage(liveAlpha, cache.get('prompt_alpha_01', 600), 600);
    expect(cov.missingIndices).toEqual([3]);
    expect(cov.indexedCount).toBe(3);
  });

  it('retains already-hydrated turns and restores scrollTop when canceled via AbortSignal mid-sweep', async () => {
    const scroller = document.createElement('ms-autoscroll-container');
    Object.defineProperty(scroller, 'scrollHeight', { value: 4000, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true });
    scroller.scrollTop = 750;

    const t0 = buildDomTurn('User', { domId: 'cancel_0', virtualized: true });
    const t1 = buildDomTurn('Model', { domId: 'cancel_1', virtualized: true });
    const t2 = buildDomTurn('User', { domId: 'cancel_2', text: 'Sample plain reply visible' });

    const abortController = new AbortController();

    t0.scrollIntoView = vi.fn(() => {
      scroller.scrollTop = 50;
      const wrap = t0.querySelector('[data-turn-role="User"]');
      if (wrap && !wrap.querySelector('p')) {
        const p = document.createElement('p');
        p.textContent = 'First hydrated turn before cancel';
        wrap.appendChild(p);
      }
    });
    const scrollT1 = vi.fn(() => {
      scroller.scrollTop = 200;
    });
    t1.scrollIntoView = scrollT1;

    scroller.append(t0, t1, t2);
    document.body.appendChild(scroller);

    const partial = await hydrateAndReadAllTurns({
      doc: document,
      settleMs: 20,
      targetIndices: [0, 1],
      signal: abortController.signal,
      onProgress: (loaded) => {
        if (loaded >= 1) {
          abortController.abort();
        }
      },
    });

    expect(partial[0].virtualized).toBe(false);
    expect(partial[0].text).toBe('First hydrated turn before cancel');
    expect(partial[1].virtualized).toBe(true);
    expect(scrollT1).not.toHaveBeenCalled();
    expect(scroller.scrollTop).toBe(750);
  });

  it('extracts focused mid-turn snippets, splits case-insensitive highlights safely, and keeps #number lookup working', () => {
    const longReply = [
      'This opening paragraph provides generic background context so that the target keyword sits far in the middle of the turn.',
      'During the migration step we configure the RetryBackoffPolicy handler with jitter and exponential backoff for resilient requests.',
      'Finally we verify the health summary and clean up temporary buffers at the end of the pipeline.',
    ].join(' ');

    const snippet = extractMatchSnippet(longReply, 'retrybackoffpolicy', {
      maxLength: 110,
      leadingContext: 32,
    });
    expect(snippet).not.toBeNull();
    expect(snippet!.startsWith('…')).toBe(true);
    expect(snippet!.endsWith('…')).toBe(true);
    expect(snippet!.toLowerCase()).toContain('retrybackoffpolicy');

    const segments = splitHighlightSegments(
      'Configure RetryBackoffPolicy and retrybackoffpolicy cleanly',
      'RETRYBACKOFFPOLICY'
    );
    expect(segments).toEqual([
      { text: 'Configure ', match: false },
      { text: 'RetryBackoffPolicy', match: true },
      { text: ' and ', match: false },
      { text: 'retrybackoffpolicy', match: true },
      { text: ' cleanly', match: false },
    ]);

    const turns: TranscriptTurn[] = [
      { index: 0, role: 'user', text: 'Sample plain question', hasCode: false, virtualized: false },
      {
        index: 1,
        role: 'model',
        text: longReply,
        thought: 'Consider using SentinelTokenAlpha in internal reasoning.',
        hasCode: false,
        virtualized: false,
      },
      {
        index: 2,
        role: 'model',
        text: 'Code example:\n\n```ts\nexport const sentinelCodeFn = () => 42;\n```',
        hasCode: true,
        virtualized: false,
      },
      { index: 3, role: 'user', text: '', hasCode: false, virtualized: true },
    ];

    // Pure #number jump still works even for virtualized turns
    expect(isPureTurnNumberJump('#4')).toBe(true);
    expect(isPureTurnNumberJump('RetryBackoffPolicy')).toBe(false);
    const numHits = searchTurns(turns, '#4');
    expect(numHits).toHaveLength(1);
    expect(numHits[0].turn.index).toBe(3);

    // Full-text search matches code content and returns a snippet
    const codeHits = searchTurns(turns, 'sentinelCodeFn');
    expect(codeHits).toHaveLength(1);
    expect(codeHits[0].turn.index).toBe(2);
    expect(codeHits[0].snippet).toContain('sentinelCodeFn');

    // Thought text is searched ONLY when includeThoughts is true
    expect(searchTurns(turns, 'SentinelTokenAlpha', { includeThoughts: false })).toHaveLength(0);
    const thoughtHits = searchTurns(turns, 'SentinelTokenAlpha', { includeThoughts: true });
    expect(thoughtHits).toHaveLength(1);
    expect(thoughtHits[0].turn.index).toBe(1);
    expect(thoughtHits[0].snippetFromThought).toBe(true);
    expect(thoughtHits[0].snippet).toContain('SentinelTokenAlpha');
  });

  it('fixes false-positive hasCode detection on plain-text turns, generic wrappers, and unhydrated placeholders', () => {
    // 1. Plain 3-word user message with a generic UI wrapper carrying a "code-block" class & hidden empty <pre>
    const plainUserTurn = buildDomTurn('User', { domId: 'hc_u1', text: 'Sample plain prompt' });
    const uiWrapper = document.createElement('div');
    uiWrapper.className = 'hide-code-block-header turn-ui-wrapper';
    const emptyPre = document.createElement('pre');
    uiWrapper.appendChild(emptyPre);
    plainUserTurn.querySelector('[data-turn-role="User"]')!.appendChild(uiWrapper);

    // 2. Plain model reply with inline <code> (not a code block) and thought-only code block
    const plainModelTurn = buildDomTurn('Model', { domId: 'hc_m1', text: 'Sample plain reply' });
    const inlineCode = document.createElement('code');
    inlineCode.textContent = 'inlineVar';
    plainModelTurn.querySelector('p')!.append(document.createTextNode(' using '), inlineCode);
    const thoughtWithCode = document.createElement('ms-thought-chunk');
    const thoughtBlock = document.createElement('ms-code-block');
    const thoughtPre = document.createElement('pre');
    const thoughtCode = document.createElement('code');
    thoughtCode.textContent = 'const hiddenThoughtCode = 1;';
    thoughtPre.appendChild(thoughtCode);
    thoughtBlock.appendChild(thoughtPre);
    thoughtWithCode.appendChild(thoughtBlock);
    plainModelTurn.querySelector('[data-turn-role="Model"]')!.prepend(thoughtWithCode);

    // 3. Unhydrated off-screen placeholder with a wrapper matching [class*="code-block"] & empty ms-code-block
    const virtualizedTurn = buildDomTurn('Model', { domId: 'hc_v1', virtualized: true });
    const ghostWrap = document.createElement('div');
    ghostWrap.className = 'code-block-container';
    ghostWrap.appendChild(document.createElement('ms-code-block'));
    virtualizedTurn.querySelector('[data-turn-role="Model"]')!.appendChild(ghostWrap);

    // 4. Genuine model turn with rendered ms-code-block
    const msCodeTurn = buildDomTurn('Model', {
      domId: 'hc_m2',
      text: 'Sample reply with code:',
      code: { lang: 'ts', body: 'export const value = 123;' },
    });

    // 5. Genuine turn with rendered <pre><code> (no ms-code-block)
    const preCodeTurn = buildDomTurn('Model', { domId: 'hc_m3' });
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = 'console.log("hello");';
    pre.appendChild(code);
    preCodeTurn.querySelector('[data-turn-role="Model"]')!.appendChild(pre);

    // 6. Plain user turn with literal multiline fenced markdown code block (via textarea)
    const fencedUserTurn = buildDomTurn('User', { domId: 'hc_u2' });
    const userTa = document.createElement('textarea');
    userTa.value = 'Check this snippet:\n```js\nreturn true;\n```';
    fencedUserTurn.querySelector('[data-turn-role="User"]')!.appendChild(userTa);

    document.body.append(
      plainUserTurn,
      plainModelTurn,
      virtualizedTurn,
      msCodeTurn,
      preCodeTurn,
      fencedUserTurn
    );

    const turns = readRenderedTurns(document);
    expect(turns).toHaveLength(6);
    expect(turns[0].hasCode).toBe(false);
    expect(turns[1].hasCode).toBe(false);
    expect(turns[2].virtualized).toBe(true);
    expect(turns[2].hasCode).toBe(false);
    expect(turns[3].hasCode).toBe(true);
    expect(turns[4].hasCode).toBe(true);
    expect(turns[5].hasCode).toBe(true);

    // Cached text with fenced code block preserves hasCode: true; unhydrated placeholder stays false
    const cache = new ChatHydrationCache();
    const cachedEntry = cache.setFromTurns('prompt_code_01', [
      { index: 0, role: 'user', text: 'Sample plain prompt', hasCode: false, virtualized: false },
      { index: 1, role: 'model', text: 'Answer:\n```ts\nconst ok = true;\n```', hasCode: false, virtualized: false },
      { index: 2, role: 'model', text: '', hasCode: true, virtualized: true },
    ]);
    expect(cachedEntry.turns[0].hasCode).toBe(false);
    expect(cachedEntry.turns[1].hasCode).toBe(true);
    expect(cachedEntry.turns[2].hasCode).toBe(false);

    // Direct helper checks
    expect(hasRenderedCodeBlock(plainUserTurn)).toBe(false);
    expect(hasRenderedCodeBlock(virtualizedTurn)).toBe(false);
    expect(hasRenderedCodeBlock(msCodeTurn)).toBe(true);
    expect(hasRenderedCodeBlock(preCodeTurn)).toBe(true);
    expect(hasFencedCodeBlock('Sample plain reply with ``` backticks inline')).toBe(false);
    expect(hasFencedCodeBlock('```\n   \n```')).toBe(false);
    expect(hasFencedCodeBlock('Intro\n```py\nprint(1)\n```')).toBe(true);
  });
});

describe('Turn Navigator UI: on-demand search indexing, status bar, nudge & <mark> snippets', () => {
  let manager: PluginManager | null = null;
  let ui: ReturnType<typeof createMockUi>;
  let storageBackend: StorageBackend;

  beforeEach(() => {
    document.body.textContent = '';
    ui = createMockUi();
    storageBackend = createMemoryBackend();
    window.history.replaceState({}, '', '/prompts/prompt_alpha_01');
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('turn-navigator', false);
      manager = null;
    }
    vi.restoreAllMocks();
    document.body.textContent = '';
  });

  async function bootWithOverrides(
    overrides?: Partial<typeof aistudioAdapter.actions>
  ): Promise<{ dialog: HTMLDialogElement }> {
    const bus = new EventBus();
    const storage = new StorageManager(storageBackend);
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
    return { dialog: ui.dialogs.get('turn-navigator:turn-navigator')! };
  }

  it('shows compact index bar, search-time nudge, highlights <mark> snippets after Index & search, warms .md export, and persists zero chat text', async () => {
    let liveTurns: TranscriptTurn[] = [
      { index: 0, domId: 's0', role: 'user', text: '', hasCode: false, virtualized: true },
      { index: 1, domId: 's1', role: 'model', text: '', hasCode: false, virtualized: true },
      { index: 2, domId: 's2', role: 'user', text: 'Sample plain prompt', hasCode: false, virtualized: false },
    ];
    let hydratedByIdx: Record<number, TranscriptTurn> = {
      0: {
        index: 0,
        domId: 's0',
        role: 'user',
        text: 'Please review the AlphaCheckpointService module behavior',
        hasCode: false,
        virtualized: false,
      },
      1: {
        index: 1,
        domId: 's1',
        role: 'model',
        text: 'Sure, here is the AlphaCheckpointService fix:\n\n```ts\nexport function runCheck() { return true; }\n```',
        hasCode: true,
        virtualized: false,
      },
      2: liveTurns[2],
    };

    const hydrateMock = vi.fn(async (opts?: { targetIndices?: readonly number[]; onProgress?: (loaded: number, total: number) => void }) => {
      const targets = opts?.targetIndices ?? [];
      opts?.onProgress?.(targets.length, targets.length);
      return liveTurns.map((t) =>
        targets.includes(t.index) ? { ...(hydratedByIdx[t.index] ?? t) } : { ...t }
      );
    });

    const { dialog } = await bootWithOverrides({
      readRenderedTurns: vi.fn(() => liveTurns.map((t) => ({ ...t }))),
      hydrateAndReadAllTurns: hydrateMock,
    });

    // Opening Alt+J never auto-scrolls / never hydrates automatically
    ui.quickActions.get('turn-navigator:open-turn-navigator')!.onClick();
    expect(hydrateMock).not.toHaveBeenCalled();

    // Compact index bar shows "1 / 3 indexed" + "Index chat"
    const indexBar = dialog.querySelector<HTMLElement>('.aispp-tn-index-bar')!;
    const indexBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="index-chat"]')!;
    expect(indexBar.hidden).toBe(false);
    expect(indexBar.textContent).toContain('1 / 3 indexed');
    expect(indexBtn.textContent).toBe('Index chat');

    // No </> badge on plain-text or unhydrated placeholder turns
    expect(dialog.querySelectorAll('.aispp-tn-code-tag')).toHaveLength(0);

    // Pure #number jump does NOT show search-time nudge
    const searchInput = dialog.querySelector<HTMLInputElement>('.aispp-tn-search-input')!;
    searchInput.value = '#1';
    searchInput.dispatchEvent(new Event('input'));
    expect(dialog.querySelector('.aispp-tn-search-nudge')).toBeNull();

    // Text search with unindexed turns shows inline nudge at bottom of list
    searchInput.value = 'AlphaCheckpointService';
    searchInput.dispatchEvent(new Event('input'));
    const nudge = dialog.querySelector<HTMLElement>('.aispp-tn-search-nudge')!;
    expect(nudge).not.toBeNull();
    expect(nudge.textContent).toContain('2 off-screen turns not searched');
    const nudgeBtn = nudge.querySelector<HTMLButtonElement>('[data-aispp-tn-action="index-and-search"]')!;
    expect(nudgeBtn.textContent).toBe('Index & search');

    // Click "Index & search" -> hydrates missing [0, 1], re-filters active query, highlights <mark>
    nudgeBtn.click();
    await vi.waitFor(() => expect(indexBar.textContent).toContain('All 3 turns indexed ✓'));

    expect(hydrateMock).toHaveBeenCalledTimes(1);
    expect(hydrateMock).toHaveBeenCalledWith(expect.objectContaining({ targetIndices: [0, 1] }));
    expect(dialog.querySelector('.aispp-tn-search-nudge')).toBeNull();

    const matchedCards = dialog.querySelectorAll('.aispp-tn-card');
    expect(matchedCards).toHaveLength(2);
    const marks = dialog.querySelectorAll('mark.aispp-tn-mark');
    expect(marks.length).toBeGreaterThanOrEqual(2);
    expect(marks[0].textContent).toBe('AlphaCheckpointService');

    // Only turn #2 (which genuinely has code) displays the </> code badge
    expect(matchedCards[0].querySelector('.aispp-tn-code-tag')).toBeNull();
    expect(matchedCards[1].querySelector('.aispp-tn-code-tag')).not.toBeNull();

    // Append a new off-screen turn (#4) -> bar transitions to "Update index (+1)"
    liveTurns = [
      ...liveTurns,
      { index: 3, domId: 's3', role: 'model', text: '', hasCode: false, virtualized: true },
    ];
    hydratedByIdx = {
      ...hydratedByIdx,
      3: {
        index: 3,
        domId: 's3',
        role: 'model',
        text: 'Follow-up note for AlphaCheckpointService',
        hasCode: false,
        virtualized: false,
      },
    };

    // Re-open dialog to inspect updated index status
    ui.quickActions.get('turn-navigator:open-turn-navigator')!.onClick();
    expect(indexBar.textContent).toContain('3 / 4 indexed');
    expect(indexBtn.hidden).toBe(false);
    expect(indexBtn.textContent).toBe('Update index (+1)');

    // Clicking "Update index (+1)" only hydrates index [3]
    indexBtn.click();
    await vi.waitFor(() => expect(indexBar.textContent).toContain('All 4 turns indexed ✓'));
    expect(hydrateMock).toHaveBeenCalledTimes(2);
    expect(hydrateMock).toHaveBeenLastCalledWith(expect.objectContaining({ targetIndices: [3] }));

    // Verify ZERO chat text was persisted to storage
    const allStored = JSON.stringify(await storageBackend.get(null));
    expect(allStored).not.toContain('AlphaCheckpointService');
    expect(allStored).not.toContain('Sample plain prompt');
  });

  it('shows live Indexing X / Y… with Cancel button, preserves partial progress on cancel, and warms .md export on completion', async () => {
    const liveTurns: TranscriptTurn[] = [
      { index: 0, domId: 'p0', role: 'user', text: '', hasCode: false, virtualized: true },
      { index: 1, domId: 'p1', role: 'model', text: '', hasCode: false, virtualized: true },
      { index: 2, domId: 'p2', role: 'user', text: 'Sample visible turn', hasCode: false, virtualized: false },
    ];

    let releaseFirstPass!: () => void;
    const firstPassGate = new Promise<void>((resolve) => {
      releaseFirstPass = resolve;
    });

    const hydrateMock = vi.fn(
      async (opts?: {
        targetIndices?: readonly number[];
        onProgress?: (loaded: number, total: number) => void;
        signal?: AbortSignal;
      }): Promise<TranscriptTurn[]> => {
        const targets = opts?.targetIndices ?? [];
        if (targets.includes(0) && targets.includes(1)) {
          opts?.onProgress?.(1, targets.length);
          await firstPassGate;
          // Return partial progress (turn 0 hydrated, turn 1 still virtualized) when aborted
          return [
            {
              index: 0,
              domId: 'p0',
              role: 'user',
              text: 'Hydrated turn zero before cancel',
              hasCode: false,
              virtualized: false,
            },
            liveTurns[1],
            liveTurns[2],
          ];
        }
        opts?.onProgress?.(targets.length, targets.length);
        return [
          liveTurns[0],
          {
            index: 1,
            domId: 'p1',
            role: 'model',
            text: 'Hydrated turn one on second pass',
            hasCode: false,
            virtualized: false,
          },
          liveTurns[2],
        ];
      }
    );

    const writeText = vi.fn(async (_text: string) => {});
    const origClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    try {
      const { dialog } = await bootWithOverrides({
        readRenderedTurns: vi.fn(() => liveTurns.map((t) => ({ ...t }))),
        hydrateAndReadAllTurns: hydrateMock,
      });

      ui.quickActions.get('turn-navigator:open-turn-navigator')!.onClick();
      const indexBar = dialog.querySelector<HTMLElement>('.aispp-tn-index-bar')!;
      const indexBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="index-chat"]')!;
      const cancelBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="cancel-index"]')!;

      // Start indexing -> live progress shows "Indexing 2 / 3…" + visible Cancel button
      indexBtn.click();
      await vi.waitFor(() => expect(indexBar.textContent).toContain('Indexing 2 / 3…'));
      expect(cancelBtn.hidden).toBe(false);
      expect(indexBtn.disabled).toBe(true);

      // Cancel mid-sweep -> retains turn 0, now shows "2 / 3 indexed"
      cancelBtn.click();
      releaseFirstPass();
      await vi.waitFor(() => expect(indexBar.textContent).toContain('2 / 3 indexed'));
      expect(dialog.textContent).toContain('Hydrated turn zero before cancel');

      // Second index pass only hydrates remaining index [1]
      indexBtn.click();
      await vi.waitFor(() => expect(indexBar.textContent).toContain('All 3 turns indexed ✓'));
      expect(hydrateMock).toHaveBeenCalledTimes(2);
      expect(hydrateMock).toHaveBeenLastCalledWith(expect.objectContaining({ targetIndices: [1] }));

      // Export Copy Markdown immediately reuses warmed index cache (still 2 hydrate calls!)
      const exportToggle = dialog.querySelector<HTMLButtonElement>('.aispp-tn-export-toggle')!;
      exportToggle.click();
      const copyMdBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="copy"]')!;
      copyMdBtn.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(hydrateMock).toHaveBeenCalledTimes(2);
      expect(writeText.mock.calls[0][0]).toContain('Hydrated turn zero before cancel');
      expect(writeText.mock.calls[0][0]).toContain('Hydrated turn one on second pass');
    } finally {
      if (origClipboard) {
        Object.defineProperty(navigator, 'clipboard', origClipboard);
      } else {
        Reflect.deleteProperty(navigator, 'clipboard');
      }
    }
  });
});

describe('Turn Navigator export auto-hydration, retry recovery, non-text turns & honest completion', () => {
  let manager: PluginManager | null = null;
  let ui: ReturnType<typeof createMockUi>;
  let originalClipboard: PropertyDescriptor | undefined;
  let originalHasFocus: (() => boolean) | undefined;

  beforeEach(() => {
    document.body.textContent = '';
    ui = createMockUi();
    originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    originalHasFocus = document.hasFocus;
    window.history.replaceState({}, '', '/prompts/prompt_export_hardening');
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

  async function bootPlugin(
    overrides?: Partial<typeof aistudioAdapter.actions>
  ): Promise<{ dialog: HTMLDialogElement }> {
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
    return { dialog: ui.dialogs.get('turn-navigator:turn-navigator')! };
  }

  it('auto-hydrates missing turns on Download .md before generating output and skips sweeping once 100% cached', async () => {
    const liveTurns: TranscriptTurn[] = [
      { index: 0, domId: 'dl-0', role: 'user', text: '', hasCode: false, virtualized: true },
      { index: 1, domId: 'dl-1', role: 'model', text: '', hasCode: false, virtualized: true },
      { index: 2, domId: 'dl-2', role: 'user', text: 'Visible bottom prompt', hasCode: false, virtualized: false },
    ];
    const hydratedTurns: TranscriptTurn[] = [
      { index: 0, domId: 'dl-0', role: 'user', text: 'Hydrated turn one text', hasCode: false, virtualized: false },
      { index: 1, domId: 'dl-1', role: 'model', text: 'Hydrated turn two text', hasCode: false, virtualized: false },
      liveTurns[2],
    ];

    const hydrateMock = vi.fn(async () => hydratedTurns.map((t) => ({ ...t })));
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const capturedBlobs: Blob[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      capturedBlobs.push(blob as Blob);
      return 'blob:mock-download';
    });
    URL.revokeObjectURL = vi.fn();

    try {
      const { dialog } = await bootPlugin({
        readRenderedTurns: vi.fn(() => liveTurns.map((t) => ({ ...t }))),
        hydrateAndReadAllTurns: hydrateMock,
      });

      ui.quickActions.get('turn-navigator:export-chat-markdown')!.onClick();
      const downloadBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="download"]')!;
      const copyBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="copy"]')!;
      const statusBanner = dialog.querySelector<HTMLElement>('.aispp-tn-status')!;

      // Download .md with missingCount > 0 auto-hydrates missing [0, 1] first
      downloadBtn.click();
      await vi.waitFor(() => expect(capturedBlobs).toHaveLength(1));
      await vi.waitFor(() => expect(statusBanner.hidden).toBe(false));

      expect(hydrateMock).toHaveBeenCalledTimes(1);
      expect(hydrateMock).toHaveBeenCalledWith(expect.objectContaining({ targetIndices: [0, 1] }));
      expect(statusBanner.classList.contains('aispp-tn-status--success')).toBe(true);
      expect(statusBanner.textContent).toContain('Downloaded 3 turns (.md) ✓');
      expect(ui.toast).toHaveBeenCalledWith(
        'Downloaded 3 turns (.md) ✓',
        expect.objectContaining({ level: 'info' })
      );

      const downloadedMd = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error ?? new Error('Failed to read blob'));
        reader.readAsText(capturedBlobs[0]);
      });
      expect(downloadedMd).toContain('Hydrated turn one text');
      expect(downloadedMd).toContain('Hydrated turn two text');
      expect(downloadedMd).toContain('Visible bottom prompt');
      expect(downloadedMd).not.toContain('Off-screen turn — not hydrated');

      // Subsequent Copy Markdown hits 100% cache -> skips hydrateAndReadAllTurns completely
      copyBtn.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(hydrateMock).toHaveBeenCalledTimes(1);
      expect(writeText.mock.calls[0][0]).toContain('Hydrated turn one text');
      expect(writeText.mock.calls[0][0]).not.toContain('Off-screen turn — not hydrated');
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it('recovers a turn missed on pass 1 via targeted retry pass 2 with 0 unhydrated placeholders in final Markdown', async () => {
    const scroller = document.createElement('ms-autoscroll-container');
    Object.defineProperty(scroller, 'scrollHeight', { value: 5000, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true });
    scroller.scrollTop = 900;

    const t0 = buildDomTurn('User', { domId: 'retry-0', virtualized: true });
    const t1 = buildDomTurn('Model', { domId: 'retry-1', virtualized: true });
    const t2 = buildDomTurn('User', { domId: 'retry-2', virtualized: true }); // Turn 3: misses pass 1, resolves on pass 2!
    const t3 = buildDomTurn('Model', { domId: 'retry-3', text: 'Visible final turn' });

    const scrollT0 = vi.fn(() => {
      scroller.scrollTop = 0;
      const wrap = t0.querySelector('[data-turn-role="User"]');
      if (wrap && !wrap.querySelector('p')) {
        const p = document.createElement('p');
        p.textContent = 'Recovered turn one';
        wrap.appendChild(p);
      }
    });
    const scrollT1 = vi.fn(() => {
      scroller.scrollTop = 200;
      const wrap = t1.querySelector('[data-turn-role="Model"]');
      if (wrap && !wrap.querySelector('p')) {
        const p = document.createElement('p');
        p.textContent = 'Recovered turn two';
        wrap.appendChild(p);
      }
    });
    let t2ScrollAttempts = 0;
    const scrollT2 = vi.fn(() => {
      t2ScrollAttempts++;
      scroller.scrollTop = 450;
      // Simulate layout shift on pass 1: turn 3 stays empty on first visit, mounts on retry pass 2
      if (t2ScrollAttempts >= 2) {
        const wrap = t2.querySelector('[data-turn-role="User"]');
        if (wrap && !wrap.querySelector('p')) {
          const p = document.createElement('p');
          p.textContent = 'Recovered turn three on retry pass';
          wrap.appendChild(p);
        }
      }
    });

    t0.scrollIntoView = scrollT0;
    t1.scrollIntoView = scrollT1;
    t2.scrollIntoView = scrollT2;

    scroller.append(t0, t1, t2, t3);
    document.body.appendChild(scroller);

    const hydrated = await hydrateAndReadAllTurns({
      doc: document,
      settleMs: 15,
      maxWaitMs: 60,
      pollIntervalMs: 15,
      retrySettleMs: 15,
      targetIndices: [0, 1, 2],
    });

    // Pass 1 hydrated t0 and t1 once; only t2 was retried on pass 2!
    expect(scrollT0).toHaveBeenCalledTimes(1);
    expect(scrollT1).toHaveBeenCalledTimes(1);
    expect(scrollT2).toHaveBeenCalledTimes(2);
    expect(scroller.scrollTop).toBe(900);

    expect(hydrated.every((t) => !t.virtualized)).toBe(true);
    expect(hydrated[2].text).toBe('Recovered turn three on retry pass');

    const md = formatChatAsMarkdown(hydrated, {
      includeThoughts: false,
      includeTimestamps: false,
      title: 'Retry Recovery Chat',
    });
    expect(md).toContain('Recovered turn one');
    expect(md).toContain('Recovered turn two');
    expect(md).toContain('Recovered turn three on retry pass');
    expect(md).toContain('Visible final turn');
    expect(md).not.toContain('Off-screen turn — not hydrated');
  });

  it('does NOT mislabel genuine attachment/media or thought-only turns as unhydrated off-screen placeholders', () => {
    // 1. User turn with an image attachment and zero prose text
    const imageTurn = buildDomTurn('User', { domId: 'media-0' });
    const img = document.createElement('img');
    img.setAttribute('src', 'data:image/png;base64,AAAA');
    imageTurn.querySelector('[data-turn-role="User"]')!.appendChild(img);

    // 2. Model turn with a thought block only (no reply body text)
    const thoughtOnlyTurn = buildDomTurn('Model', {
      domId: 'thought-1',
      thought: 'Internal reasoning step without final prose.',
    });

    // 3. User turn with a mounted file attachment chip and zero prose text
    const fileTurn = buildDomTurn('User', { domId: 'file-2' });
    const fileChip = document.createElement('ms-file-chunk');
    fileTurn.querySelector('[data-turn-role="User"]')!.appendChild(fileChip);

    // 4. Genuine off-screen empty virtualized stub
    const offscreenStub = buildDomTurn('Model', { domId: 'stub-3', virtualized: true });

    document.body.append(imageTurn, thoughtOnlyTurn, fileTurn, offscreenStub);

    const rendered = readRenderedTurns(document);
    expect(rendered).toHaveLength(4);
    expect(rendered[0].virtualized).toBe(false);
    expect(rendered[0].hasAttachment).toBe(true);
    expect(rendered[1].virtualized).toBe(false);
    expect(rendered[1].thought).toBe('Internal reasoning step without final prose.');
    expect(rendered[2].virtualized).toBe(false);
    expect(rendered[2].hasAttachment).toBe(true);
    expect(rendered[3].virtualized).toBe(true);

    // Incremental hydration planner must NOT queue mounted attachment/thought-only turns for scrolling
    const plan = planIncrementalHydration(rendered.map(toLiveTurnSnapshot), null, 5_000);
    expect(plan.turnsToHydrate).toEqual([3]);
    expect(plan.refreshedOnScreenCount).toBe(3);
    expect(plan.mergedTurns[0].virtualized).toBe(false);
    expect(plan.mergedTurns[0].hasAttachment).toBe(true);
    expect(plan.mergedTurns[1].virtualized).toBe(false);
    expect(plan.mergedTurns[2].virtualized).toBe(false);

    // Cache round-trip preserves hasAttachment & complete=true
    const cache = new ChatHydrationCache();
    const cached = cache.setFromTurns('prompt_media_01', rendered, 5_000);
    expect(cached.turns[0].complete).toBe(true);
    expect(cached.turns[0].hasAttachment).toBe(true);
    expect(cached.turns[1].complete).toBe(true);
    expect(cached.turns[2].complete).toBe(true);
    expect(cached.turns[3].complete).toBe(false);

    // Markdown export never labels mounted attachment/thought turns as "(Off-screen turn — not hydrated)"
    const mdNoThoughts = formatChatAsMarkdown(rendered.slice(0, 3), {
      includeThoughts: false,
      includeTimestamps: false,
      title: 'Non-Text Turns',
    });
    expect(mdNoThoughts).not.toContain('Off-screen turn — not hydrated');
    expect(mdNoThoughts).toContain('_(Attachment / media turn)_');
    expect(mdNoThoughts).toContain('_(Thought-only turn)_');

    const mdWithThoughts = formatChatAsMarkdown(rendered.slice(0, 3), {
      includeThoughts: true,
      includeTimestamps: false,
      title: 'Non-Text Turns',
    });
    expect(mdWithThoughts).not.toContain('Off-screen turn — not hydrated');
    expect(mdWithThoughts).toContain('Internal reasoning step without final prose.');
    expect(mdWithThoughts).not.toContain('_(Thought-only turn)_');
  });

  it('distinguishes full hydration vs partial hydration completion status on both Copy and Download', async () => {
    const liveTurns: TranscriptTurn[] = [
      { index: 0, domId: 'part-0', role: 'user', text: '', hasCode: false, virtualized: true },
      { index: 1, domId: 'part-1', role: 'model', text: '', hasCode: false, virtualized: true },
      { index: 2, domId: 'part-2', role: 'user', text: 'Mounted turn three', hasCode: false, virtualized: false },
    ];

    // Simulate turn 0 hydrating cleanly while turn 1 stays virtualized even after retry
    const partialHydrated: TranscriptTurn[] = [
      { index: 0, domId: 'part-0', role: 'user', text: 'Hydrated turn one', hasCode: false, virtualized: false },
      { index: 1, domId: 'part-1', role: 'model', text: '', hasCode: false, virtualized: true },
      liveTurns[2],
    ];

    const hydrateMock = vi.fn(async () => partialHydrated.map((t) => ({ ...t })));
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:partial-md');
    URL.revokeObjectURL = vi.fn();

    try {
      const { dialog } = await bootPlugin({
        readRenderedTurns: vi.fn(() => liveTurns.map((t) => ({ ...t }))),
        hydrateAndReadAllTurns: hydrateMock,
      });

      ui.quickActions.get('turn-navigator:export-chat-markdown')!.onClick();
      const copyBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="copy"]')!;
      const downloadBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="download"]')!;
      const statusBanner = dialog.querySelector<HTMLElement>('.aispp-tn-status')!;

      // Partial Copy reports exact missing count as a warning, never pretending full success
      copyBtn.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(statusBanner.hidden).toBe(false));

      expect(statusBanner.classList.contains('aispp-tn-status--warn')).toBe(true);
      expect(statusBanner.classList.contains('aispp-tn-status--success')).toBe(false);
      expect(statusBanner.textContent).toContain(
        'Copied 3 turns (1 off-screen turn could not hydrate)'
      );
      expect(copyBtn.classList.contains('aispp-tn-btn-success')).toBe(false);
      expect(ui.toast).toHaveBeenCalledWith(
        'Copied 3 turns (1 off-screen turn could not hydrate)',
        expect.objectContaining({ level: 'warn' })
      );

      // Partial Download also explicitly reports remaining unhydrated count as a warning
      downloadBtn.click();
      await vi.waitFor(() =>
        expect(statusBanner.textContent).toContain(
          'Downloaded 3 turns (1 off-screen turn could not hydrate)'
        )
      );
      expect(statusBanner.classList.contains('aispp-tn-status--warn')).toBe(true);
      expect(downloadBtn.classList.contains('aispp-tn-btn-success')).toBe(false);
      expect(ui.toast).toHaveBeenCalledWith(
        'Downloaded 3 turns (1 off-screen turn could not hydrate)',
        expect.objectContaining({ level: 'warn' })
      );
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it('handles clipboard NotAllowedError after async hydration without unhandled rejections and copies synchronously on 1-click recovery', async () => {
    const liveTurns: TranscriptTurn[] = [
      { index: 0, domId: 'cb-0', role: 'user', text: '', hasCode: false, virtualized: true },
      { index: 1, domId: 'cb-1', role: 'model', text: 'Mounted reply', hasCode: false, virtualized: false },
    ];
    const hydratedTurns: TranscriptTurn[] = [
      { index: 0, domId: 'cb-0', role: 'user', text: 'Async hydrated prompt', hasCode: false, virtualized: false },
      liveTurns[1],
    ];

    const hydrateMock = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return hydratedTurns.map((t) => ({ ...t }));
    });

    let blockCopy = true;
    const writeText = vi.fn((text: string) => {
      if (blockCopy) {
        const err = new Error('Write permission denied after user activation expired');
        err.name = 'NotAllowedError';
        return Promise.reject(err);
      }
      return Promise.resolve().then(() => {
        expect(text).toContain('Async hydrated prompt');
      });
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    document.hasFocus = () => true; // Focused tab, but user activation expired -> NotAllowedError

    const { dialog } = await bootPlugin({
      readRenderedTurns: vi.fn(() => liveTurns.map((t) => ({ ...t }))),
      hydrateAndReadAllTurns: hydrateMock,
    });

    ui.quickActions.get('turn-navigator:export-chat-markdown')!.onClick();
    const copyBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="copy"]')!;
    const statusBanner = dialog.querySelector<HTMLElement>('.aispp-tn-status')!;

    copyBtn.click();
    await vi.waitFor(() => expect(statusBanner.hidden).toBe(false));
    expect(statusBanner.classList.contains('aispp-tn-status--warn')).toBe(true);

    const recoveryBtn = dialog.querySelector<HTMLButtonElement>(
      '[data-aispp-tn-action="recovery-copy"]'
    )!;
    expect(recoveryBtn.textContent).toBe('Hydrated! Click to Copy Markdown');

    // Synchronous user click calls navigator.clipboard.writeText immediately inside the click handler (before awaiting!)
    blockCopy = false;
    recoveryBtn.click();
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(hydrateMock).toHaveBeenCalledTimes(1); // Zero re-hydration!

    await vi.waitFor(() =>
      expect(statusBanner.classList.contains('aispp-tn-status--success')).toBe(true)
    );
    expect(statusBanner.textContent).toContain('Copied all 2 turns ✓');
  });
});

describe('Turn Navigator moved-chat checkpoint divider & post-move partial export', () => {
  let manager: PluginManager | null = null;
  let ui: ReturnType<typeof createMockUi>;
  let originalClipboard: PropertyDescriptor | undefined;

  beforeEach(() => {
    document.body.textContent = '';
    ui = createMockUi();
    originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    window.history.replaceState({}, '', '/prompts/prompt_alpha_01');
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
    vi.restoreAllMocks();
    document.body.textContent = '';
  });

  function createSeededBackend(initial: Record<string, unknown>): StorageBackend {
    const store = new Map<string, unknown>(Object.entries(initial));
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

  async function bootWithExternalLinks(
    externalLinksStore: unknown,
    adapterOverrides?: Partial<typeof aistudioAdapter.actions>
  ): Promise<{ dialog: HTMLDialogElement }> {
    const bus = new EventBus();
    const initial: Record<string, unknown> = {};
    if (externalLinksStore !== undefined) {
      initial['aispp:data:handoff-workflow:externalLinks'] = externalLinksStore;
    }
    const storage = new StorageManager(createSeededBackend(initial));
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    const adapter = {
      selectors: aistudioAdapter.selectors,
      actions: {
        ...aistudioAdapter.actions,
        ...adapterOverrides,
      },
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter });
    manager.register(turnNavigatorPlugin);
    await manager.boot();
    return { dialog: ui.dialogs.get('turn-navigator:turn-navigator')! };
  }

  it('defensively parses movedAtTurnCount from externalLinks store and ignores continued_from or malformed entries', () => {
    const raw = {
      version: 1,
      links: {
        prompt_alpha_01: {
          promptId: 'prompt_alpha_01',
          targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
          accountLabel: 'Account B',
          direction: 'moved_out',
          movedAtTurnCount: 45,
          updatedAt: 1000,
        },
        prompt_alpha_02: {
          promptId: 'prompt_alpha_02',
          targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_01',
          accountLabel: 'Free',
          direction: 'continued_from',
          movedAtTurnCount: 45,
          updatedAt: 2000,
        },
        prompt_alpha_legacy: {
          promptId: 'prompt_alpha_legacy',
          targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_03',
          accountLabel: 'Free',
          direction: 'moved_out',
          updatedAt: 3000,
        },
      },
    };

    expect(extractMovedChatCheckpoint(raw, 'prompt_alpha_01')).toEqual({
      accountLabel: 'Account B',
      movedAtTurnCount: 45,
    });
    expect(extractMovedChatCheckpoint(raw, 'prompt_alpha_02')).toBeNull();
    expect(extractMovedChatCheckpoint(raw, 'prompt_alpha_legacy')).toBeNull();
    expect(extractMovedChatCheckpoint(null, 'prompt_alpha_01')).toBeNull();
    expect(extractMovedChatCheckpoint('corrupt', 'prompt_alpha_01')).toBeNull();
  });

  it('formats partial post-move Markdown with accurate 1-based turn numbers and subtitle note', () => {
    const fixedDate = new Date(2026, 11, 25, 14, 30, 0);
    const slicedTurns: TranscriptTurn[] = [
      { index: 45, role: 'user', text: 'Follow-up after move', hasCode: false, virtualized: false },
      { index: 46, role: 'model', text: 'Reply after move', hasCode: false, virtualized: false },
    ];

    const md = formatChatAsMarkdown(slicedTurns, {
      includeThoughts: false,
      includeTimestamps: false,
      title: 'Project Alpha',
      exportedAt: fixedDate,
      movedCheckpoint: { movedAtTurnCount: 45, accountLabel: 'Account B' },
    });

    expect(md).toContain('> Turns 46–47 (added after move checkpoint at turn 45)');
    expect(md).toContain('## Turn 46 · User');
    expect(md).toContain('## Turn 47 · Model');
    expect(md).not.toContain('## Turn 1 ·');
  });

  it('shows amber moved divider, defaults Only after moved (+N) checked, hydrates ONLY indices >= movedAtTurnCount, and supports unchecking for full export', async () => {
    // 48 total turns; marked moved at turn #45 -> 3 new turns (#46, #47, #48 -> indices 45, 46, 47)
    // Make older turns 0..44 AND new turn 45 virtualized (off-screen), while 46 & 47 are visible on-screen
    const liveTurns: TranscriptTurn[] = Array.from({ length: 48 }, (_, i) => {
      const role: 'user' | 'model' = i % 2 === 0 ? 'user' : 'model';
      const onScreen = i >= 46;
      return {
        index: i,
        domId: `turn-${i}`,
        role,
        text: onScreen ? `Turn ${i + 1} visible body` : '',
        hasCode: false,
        virtualized: !onScreen,
      };
    });

    const hydrateMock = vi.fn(async (opts?: { targetIndices?: readonly number[] }) => {
      const targets = new Set(opts?.targetIndices ?? []);
      return liveTurns.map((t) =>
        targets.has(t.index)
          ? { ...t, text: `Hydrated turn ${t.index + 1} body`, virtualized: false }
          : { ...t }
      );
    });

    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const externalLinksStore = {
      version: 1,
      links: {
        prompt_alpha_01: {
          promptId: 'prompt_alpha_01',
          targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
          accountLabel: 'Account B',
          direction: 'moved_out',
          movedAtTurnCount: 45,
          updatedAt: 1000,
        },
      },
    };

    const { dialog } = await bootWithExternalLinks(externalLinksStore, {
      readRenderedTurns: vi.fn(() => liveTurns.map((t) => ({ ...t }))),
      hydrateAndReadAllTurns: hydrateMock,
    });

    ui.quickActions.get('turn-navigator:export-chat-markdown')!.onClick();

    // 1. Visual amber divider row sits right between turn #45 (index 44) and turn #46 (index 45)
    const listChildren = Array.from(dialog.querySelector<HTMLElement>('.aispp-tn-list')!.children);
    const dividerIdx = listChildren.findIndex((el) => el.classList.contains('aispp-tn-moved-divider'));
    expect(dividerIdx).toBe(45);
    expect(listChildren[dividerIdx - 1].textContent).toContain('#45');
    expect(listChildren[dividerIdx].textContent).toContain('↗ Marked moved to Account B');
    expect(listChildren[dividerIdx + 1].textContent).toContain('#46');

    // 2. Checkbox "Only after moved (+3)" is visible and defaulted to checked
    const onlyMovedCb = dialog.querySelector<HTMLInputElement>(
      '[data-aispp-tn-option="only-after-moved"]'
    )!;
    const onlyMovedLabel = onlyMovedCb.closest('label')!;
    expect(onlyMovedLabel.hidden).toBe(false);
    expect(onlyMovedLabel.textContent).toContain('Only after moved (+3)');
    expect(onlyMovedCb.checked).toBe(true);

    // 3. Copy Markdown with "Only after moved (+3)" checked hydrates ONLY index 45 (skips 0..44!)
    const copyBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="copy"]')!;
    copyBtn.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));

    expect(hydrateMock).toHaveBeenCalledTimes(1);
    expect(hydrateMock).toHaveBeenCalledWith(expect.objectContaining({ targetIndices: [45] }));

    const partialMd = writeText.mock.calls[0][0];
    expect(partialMd).toContain('> Turns 46–48 (added after move checkpoint at turn 45)');
    expect(partialMd).toContain('## Turn 46 · Model');
    expect(partialMd).toContain('Hydrated turn 46 body');
    expect(partialMd).toContain('## Turn 47 · User');
    expect(partialMd).toContain('## Turn 48 · Model');
    expect(partialMd).not.toContain('## Turn 45 ·');
    expect(partialMd).not.toContain('## Turn 1 ·');

    // 4. Unchecking "Only after moved" exports all 1..48 turns normally
    onlyMovedCb.checked = false;
    onlyMovedCb.dispatchEvent(new Event('change'));
    copyBtn.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));

    expect(hydrateMock).toHaveBeenCalledTimes(2);
    const secondTargets = hydrateMock.mock.calls[1][0]?.targetIndices ?? [];
    expect(secondTargets).toContain(0);
    expect(secondTargets).toContain(44);
    expect(secondTargets).not.toContain(45); // Already cached from partial export!

    const fullMd = writeText.mock.calls[1][0];
    expect(fullMd).not.toContain('added after move checkpoint');
    expect(fullMd).toContain('## Turn 1 · User');
    expect(fullMd).toContain('## Turn 45 · User');
    expect(fullMd).toContain('## Turn 48 · Model');
  });

  it('handles movedAtTurnCount >= totalTurns (newTurnCount === 0) gracefully without hiding normal export', async () => {
    const liveTurns: TranscriptTurn[] = [
      { index: 0, domId: 't0', role: 'user', text: 'First turn', hasCode: false, virtualized: false },
      { index: 1, domId: 't1', role: 'model', text: 'Second turn', hasCode: false, virtualized: false },
    ];

    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const externalLinksStore = {
      version: 1,
      links: {
        prompt_alpha_01: {
          promptId: 'prompt_alpha_01',
          targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
          accountLabel: 'Free',
          direction: 'moved_out',
          movedAtTurnCount: 2,
          updatedAt: 1000,
        },
      },
    };

    const { dialog } = await bootWithExternalLinks(externalLinksStore, {
      readRenderedTurns: vi.fn(() => liveTurns.map((t) => ({ ...t }))),
      hydrateAndReadAllTurns: vi.fn(async () => liveTurns.map((t) => ({ ...t }))),
    });

    ui.quickActions.get('turn-navigator:export-chat-markdown')!.onClick();

    const onlyMovedCb = dialog.querySelector<HTMLInputElement>(
      '[data-aispp-tn-option="only-after-moved"]'
    )!;
    expect(onlyMovedCb.closest('label')!.hidden).toBe(true);
    expect(onlyMovedCb.checked).toBe(false);

    // Normal full export still works seamlessly
    const copyBtn = dialog.querySelector<HTMLButtonElement>('[data-aispp-tn-action="copy"]')!;
    copyBtn.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const md = writeText.mock.calls[0][0];
    expect(md).toContain('## Turn 1 · User');
    expect(md).toContain('## Turn 2 · Model');
    expect(md).not.toContain('added after move checkpoint');
  });
});
