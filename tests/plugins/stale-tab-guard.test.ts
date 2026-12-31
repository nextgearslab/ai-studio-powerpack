import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aistudioAdapter,
  getChatTurnCount,
  getHeaderTokenCount,
  getPromptIdFromLocation,
  getUnsentPromptText,
  isMutatingChatControl,
} from '../../src/adapters/aistudio';
import {
  IsolatedBridgeClient,
  MainBridgeHost,
  STALE_TAB_BLOCKED_ERROR_NAME,
  isStaleTabBlockedError,
} from '../../src/core/bridge';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import {
  STORAGE_KEYS,
  type MainBridgeClient,
  type ShadowUiHost,
} from '../../src/core/types';
import {
  StaleTabGuardController,
  plugin as staleTabGuardPlugin,
} from '../../src/plugins/stale-tab-guard';
import {
  RELOAD_BYPASS_STORAGE_KEY,
  RELOAD_BYPASS_TTL_MS,
  TAB_ID_STORAGE_KEY,
  consumeReloadBypass,
  evaluateStaleStatus,
  formatStaleSummary,
  getOrCreateSessionTabId,
  rebaselineRevision,
  recordMutation,
  writeReloadBypass,
  type RevisionMap,
} from '../../src/plugins/stale-tab-guard/state';
import { plugin as usageMeterPlugin } from '../../src/plugins/usage-meter';

function createMemoryBackend() {
  const store = new Map<string, unknown>();
  const listeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
  >();

  const backend: StorageBackend = {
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
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const [k, v] of Object.entries(items)) {
        const oldValue = store.get(k);
        store.set(k, v);
        changes[k] = { oldValue, newValue: v };
      }
      for (const fn of listeners) fn(changes);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const k of list) {
        const oldValue = store.get(k);
        store.delete(k);
        changes[k] = { oldValue, newValue: undefined };
      }
      for (const fn of listeners) fn(changes);
    },
    addChangeListener(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  return {
    backend,
    store,
    emitRemoteChange(key: string, newValue: unknown) {
      const oldValue = store.get(key);
      store.set(key, newValue);
      for (const fn of listeners) {
        fn({ [key]: { oldValue, newValue } });
      }
    },
  };
}

function createMockUi() {
  const panels = new Map<string, HTMLElement>();
  const styles = new Map<string, string>();
  const toasts: Array<{ message: string; level?: string }> = [];
  const hostRoot = document.createElement('div');
  hostRoot.id = 'aispp-shadow-host';
  hostRoot.dataset.aisppRoot = '1';
  document.body.appendChild(hostRoot);

  const ui: ShadowUiHost = {
    toast: vi.fn((message, opts) => {
      toasts.push({ message, level: opts?.level });
    }),
    mountFloatingPanel: vi.fn((id, el) => {
      const prev = panels.get(id);
      if (prev) prev.remove();
      panels.set(id, el);
      hostRoot.appendChild(el);
    }),
    unmountFloatingPanel: vi.fn((id) => {
      const prev = panels.get(id);
      if (prev) {
        prev.remove();
        panels.delete(id);
      }
    }),
    registerToolbarButton: vi.fn(),
    unregisterToolbarButton: vi.fn(),
    registerQuickAction: vi.fn(),
    unregisterQuickAction: vi.fn(),
    setPillBadge: vi.fn(),
    mountDialog: vi.fn(),
    unmountDialog: vi.fn(),
    addStyleSheet: vi.fn((id, css) => {
      styles.set(id, css);
    }),
    removeStyleSheet: vi.fn((id) => {
      styles.delete(id);
    }),
    openSettingsDrawer: vi.fn(),
    closeSettingsDrawer: vi.fn(),
    resetLauncherPosition: vi.fn(async () => {}),
    isOwnNode: (node) => {
      if (!(node instanceof Node)) return false;
      return hostRoot === node || hostRoot.contains(node);
    },
  };

  return { ui, panels, styles, toasts, hostRoot };
}

function mountChatDom(opts: { turns: number; headerTokens?: string; draftText?: string }) {
  const header = document.createElement('ms-prompt-header');
  if (opts.headerTokens) {
    const tok = document.createElement('ms-token-count');
    tok.textContent = opts.headerTokens;
    header.appendChild(tok);
  }
  document.body.appendChild(header);

  for (let i = 0; i < opts.turns; i++) {
    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', i % 2 === 0 ? 'User' : 'Model');
    turn.textContent = `Turn ${i + 1}`;
    document.body.appendChild(turn);
  }

  const promptBox = document.createElement('ms-prompt-box');
  const ta = document.createElement('textarea');
  ta.setAttribute('placeholder', 'Type something...');
  ta.value = opts.draftText ?? '';
  promptBox.appendChild(ta);

  const runWrap = document.createElement('ms-run-button');
  const runBtn = document.createElement('button');
  runBtn.textContent = 'Run';
  runWrap.appendChild(runBtn);
  promptBox.appendChild(runWrap);

  document.body.appendChild(promptBox);

  return { header, ta, runBtn };
}

class FakeBroadcastChannel {
  static instances = new Set<FakeBroadcastChannel>();
  readonly name: string;
  private readonly listeners = new Set<(ev: MessageEvent) => void>();
  closed = false;

  constructor(name: string) {
    this.name = name;
    FakeBroadcastChannel.instances.add(this);
  }

  addEventListener(type: string, cb: EventListenerOrEventListenerObject): void {
    if (type !== 'message') return;
    if (typeof cb === 'function') this.listeners.add(cb as (ev: MessageEvent) => void);
  }

  removeEventListener(type: string, cb: EventListenerOrEventListenerObject): void {
    if (type !== 'message') return;
    if (typeof cb === 'function') this.listeners.delete(cb as (ev: MessageEvent) => void);
  }

  postMessage(data: unknown): void {
    if (this.closed) return;
    for (const peer of FakeBroadcastChannel.instances) {
      if (peer === this || peer.closed || peer.name !== this.name) continue;
      const evt = new MessageEvent('message', { data });
      for (const fn of peer.listeners) fn(evt);
    }
  }

  close(): void {
    this.closed = true;
    FakeBroadcastChannel.instances.delete(this);
  }
}

describe('Stale Tab Guard — pure revision & stale-detection engine', () => {
  it('locks stale Tab A in the nightmare scenario when Tab B advances rev 5 -> rev 12 (12 -> 40 turns)', () => {
    const baseTime = 1_700_000_000_000;
    let map: RevisionMap = {};

    // Tab A reaches rev 5 with 12 turns
    for (let i = 1; i <= 5; i++) {
      const res = recordMutation(map, {
        chatId: 'chat_01',
        tabId: 'tab_a',
        turnCount: 8 + i - 1,
        tokenCount: 15_000,
        now: baseTime + i * 1000,
      });
      map = res.map;
    }
    expect(map.chat_01.revision).toBe(5);
    expect(map.chat_01.turnCount).toBe(12);

    const tabABaseline = { revision: map.chat_01.revision, turnCount: 12 };

    // Tab B continues chat_01 up to rev 12 (40 turns, 58,465 tokens) and closes
    for (let i = 6; i <= 12; i++) {
      const res = recordMutation(map, {
        chatId: 'chat_01',
        tabId: 'tab_b',
        turnCount: 12 + (i - 5) * 4,
        tokenCount: 58_465,
        now: baseTime + i * 60_000,
      });
      map = res.map;
    }

    expect(map.chat_01.revision).toBe(12);
    expect(map.chat_01.turnCount).toBe(40);
    expect(map.chat_01.lastWriterTabId).toBe('tab_b');

    // Tab A comes back into focus and evaluates stale status -> LOCKED
    const evalResult = evaluateStaleStatus({
      stored: map.chat_01,
      localBaseline: tabABaseline,
      currentDomTurnCount: 12,
      myTabId: 'tab_a',
    });

    expect(evalResult.isStale).toBe(true);
    expect(evalResult.reason).toBe('newer-revision');
    expect(evalResult.missingTurns).toBe(28);
    expect(evalResult.stored?.revision).toBe(12);
  });

  it('never falsely locks same-tab edits (lastWriterTabId === myTabId)', () => {
    const { map } = recordMutation(
      {},
      {
        chatId: 'chat_01',
        tabId: 'tab_a',
        turnCount: 16,
        tokenCount: 22_000,
        now: 1_700_000_000_000,
      }
    );

    const evalResult = evaluateStaleStatus({
      stored: map.chat_01,
      localBaseline: { revision: 0, turnCount: 12 },
      currentDomTurnCount: 14,
      myTabId: 'tab_a',
    });

    expect(evalResult.isStale).toBe(false);
  });

  it('never falsely locks when Tab B opens the same chat read-only without mutating it', () => {
    // Case 1: No stored revision exists yet
    const evalNoStored = evaluateStaleStatus({
      stored: undefined,
      localBaseline: { revision: 0, turnCount: 10 },
      currentDomTurnCount: 10,
      myTabId: 'tab_a',
    });
    expect(evalNoStored.isStale).toBe(false);

    // Case 2: Existing rev 3 with 10 turns written earlier; Tab B opens read-only (no bump)
    const { map } = recordMutation(
      {},
      { chatId: 'chat_01', tabId: 'tab_prev', turnCount: 10, now: 1_700_000_000_000 }
    );
    const evalUnchanged = evaluateStaleStatus({
      stored: map.chat_01,
      localBaseline: { revision: map.chat_01.revision, turnCount: 10 },
      currentDomTurnCount: 10,
      myTabId: 'tab_a',
    });
    expect(evalUnchanged.isStale).toBe(false);
  });

  it('locks a stale tab opened before any prior revision existed (baseline = 0) when Tab B bumps to rev 1', () => {
    const { map } = recordMutation(
      {},
      { chatId: 'chat_02', tabId: 'tab_b', turnCount: 6, now: 1_700_000_000_000 }
    );

    const evalResult = evaluateStaleStatus({
      stored: map.chat_02,
      localBaseline: { revision: 0, turnCount: 4 },
      currentDomTurnCount: 4,
      myTabId: 'tab_a',
    });

    expect(evalResult.isStale).toBe(true);
    expect(evalResult.reason).toBe('newer-revision');
    expect(evalResult.missingTurns).toBe(2);
  });

  it('locks via more-turns-remotely even if localBaseline was null or equal when DOM has fewer turns', () => {
    const { map } = recordMutation(
      {},
      { chatId: 'chat_03', tabId: 'tab_b', turnCount: 20, now: 1_700_000_000_000 }
    );

    const evalNullBaseline = evaluateStaleStatus({
      stored: map.chat_03,
      localBaseline: null,
      currentDomTurnCount: 8,
      myTabId: 'tab_a',
    });
    expect(evalNullBaseline.isStale).toBe(true);
    expect(evalNullBaseline.reason).toBe('more-turns-remotely');
    expect(evalNullBaseline.missingTurns).toBe(12);

    // Should NOT trigger more-turns-remotely when DOM has 0 turns (still hydrating)
    const evalHydrating = evaluateStaleStatus({
      stored: map.chat_03,
      localBaseline: { revision: map.chat_03.revision, turnCount: 0 },
      currentDomTurnCount: 0,
      myTabId: 'tab_a',
    });
    expect(evalHydrating.isStale).toBe(false);
  });

  it('LRU-prunes oldest entries beyond maxEntries while keeping newest chats', () => {
    let map: RevisionMap = {};
    const base = 1_700_000_000_000;
    for (let i = 1; i <= 5; i++) {
      const res = recordMutation(
        map,
        {
          chatId: `chat_0${i}`,
          tabId: 'tab_a',
          turnCount: i * 2,
          now: base + i * 1000,
        },
        3
      );
      map = res.map;
    }

    const keys = Object.keys(map).sort();
    expect(keys).toEqual(['chat_03', 'chat_04', 'chat_05']);
  });

  it('formats clear human-readable proof text via formatStaleSummary', () => {
    const now = 1_700_001_000_000;
    const fourteenMinsAgo = now - 14 * 60 * 1000;

    const { map } = recordMutation(
      {},
      {
        chatId: 'chat_01',
        tabId: 'tab_b',
        turnCount: 40,
        tokenCount: 58_465,
        now: fourteenMinsAgo,
      }
    );

    const evalResult = evaluateStaleStatus({
      stored: map.chat_01,
      localBaseline: { revision: 0, turnCount: 12 },
      currentDomTurnCount: 12,
      myTabId: 'tab_a',
    });

    const summary = formatStaleSummary(evalResult, 12, now);
    expect(summary).toContain('Updated in another tab 14m ago');
    expect(summary).toContain('40 turns');
    expect(summary).toContain('58.5K tokens');
    expect(summary).toContain('This tab only has 12 turns in memory.');
  });

  it('uses accurate modal wording when writer tab differs vs matches current tab', () => {
    const now = 1_700_001_000_000;
    const stored = {
      chatId: 'prompt_alpha_01',
      revision: 8,
      turnCount: 56,
      tokenCount: 42_000,
      lastWrittenAt: now - 51 * 60 * 1000,
      lastWriterTabId: 'tab_alpha',
    };

    const differentTabSummary = formatStaleSummary(
      { isStale: true, reason: 'more-turns-remotely', stored, isDifferentTab: true },
      52,
      now,
      'tab_beta'
    );
    expect(differentTabSummary).toContain('Updated in another tab 51m ago');
    expect(differentTabSummary).toContain('56 turns');
    expect(differentTabSummary).toContain('This tab only has 52 turns in memory.');

    const sameTabSummary = formatStaleSummary(
      { isStale: true, reason: 'more-turns-remotely', stored, isDifferentTab: false },
      52,
      now,
      'tab_alpha'
    );
    expect(sameTabSummary).toContain('Saved snapshot differs from this tab');
    expect(sameTabSummary).toContain('51m ago');
    expect(sameTabSummary).toContain('56 turns');
    expect(sameTabSummary).toContain('This tab only has 52 turns in memory.');
    expect(sameTabSummary).not.toContain('Updated in another tab');
  });

  it('allows shrinking turn counts on delete/edit/rerun while ignoring transient 0 unless forced', () => {
    let map: RevisionMap = {};
    map = recordMutation(map, {
      chatId: 'prompt_alpha_01',
      tabId: 'tab_a',
      turnCount: 56,
      now: 1_700_000_000_000,
    }).map;
    expect(map.prompt_alpha_01.turnCount).toBe(56);

    // Deleting/rerunning 4 turns shrinks the watermark cleanly to 52
    map = recordMutation(map, {
      chatId: 'prompt_alpha_01',
      tabId: 'tab_a',
      turnCount: 52,
      now: 1_700_000_010_000,
    }).map;
    expect(map.prompt_alpha_01.turnCount).toBe(52);
    expect(map.prompt_alpha_01.revision).toBe(2);

    // Transient 0-turn snapshot during teardown does not wipe stored turn count
    map = recordMutation(map, {
      chatId: 'prompt_alpha_01',
      tabId: 'tab_a',
      turnCount: 0,
      now: 1_700_000_020_000,
    }).map;
    expect(map.prompt_alpha_01.turnCount).toBe(52);

    // Explicit re-baseline overwrites verbatim even for 0
    map = rebaselineRevision(map, {
      chatId: 'prompt_alpha_01',
      tabId: 'tab_a',
      turnCount: 0,
      now: 1_700_000_030_000,
    }).map;
    expect(map.prompt_alpha_01.turnCount).toBe(0);
  });

  it('requests clean re-baseline on fresh load against an old historical watermark, but locks on recent competing writes', () => {
    const now = 1_700_005_000_000;

    // 50-minute-old watermark (56 vs 52) with no live peer tab -> re-baseline instead of deadlock
    const oldStored = {
      chatId: 'prompt_alpha_01',
      revision: 12,
      turnCount: 56,
      tokenCount: 50_000,
      lastWrittenAt: now - 50 * 60 * 1000,
      lastWriterTabId: 'tab_old',
    };
    const oldFreshEval = evaluateStaleStatus({
      stored: oldStored,
      localBaseline: { revision: 12, turnCount: 52 },
      currentDomTurnCount: 52,
      myTabId: 'tab_fresh',
      isFreshLoad: true,
      hasActivePeerTab: false,
      now,
    });
    expect(oldFreshEval.isStale).toBe(false);
    expect(oldFreshEval.shouldRebaseline).toBe(true);

    // Recent write (20s ago) by a different tab -> STILL locks on fresh load
    const recentStored = {
      ...oldStored,
      lastWrittenAt: now - 20_000,
      lastWriterTabId: 'tab_b',
    };
    const recentFreshEval = evaluateStaleStatus({
      stored: recentStored,
      localBaseline: { revision: 12, turnCount: 52 },
      currentDomTurnCount: 52,
      myTabId: 'tab_fresh',
      isFreshLoad: true,
      hasActivePeerTab: false,
      now,
    });
    expect(recentFreshEval.isStale).toBe(true);
    expect(recentFreshEval.reason).toBe('more-turns-remotely');

    // Old watermark while another live peer tab holds the same prompt open -> STILL locks
    const peerActiveEval = evaluateStaleStatus({
      stored: oldStored,
      localBaseline: { revision: 12, turnCount: 52 },
      currentDomTurnCount: 52,
      myTabId: 'tab_fresh',
      isFreshLoad: true,
      hasActivePeerTab: true,
      now,
    });
    expect(peerActiveEval.isStale).toBe(true);
    expect(peerActiveEval.reason).toBe('more-turns-remotely');
  });

  it('writes and consumes one-shot reload bypass flags with TTL enforcement', () => {
    const store = new Map<string, string>();
    const fakeSession = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };

    const t0 = 1_700_000_000_000;
    writeReloadBypass('prompt_alpha_01', t0, fakeSession);

    // Wrong prompt ID does not consume
    expect(consumeReloadBypass('prompt_beta_02', t0 + 1000, RELOAD_BYPASS_TTL_MS, fakeSession)).toBe(false);
    expect(store.has(RELOAD_BYPASS_STORAGE_KEY)).toBe(true);

    // Matching prompt ID within TTL consumes once
    expect(consumeReloadBypass('prompt_alpha_01', t0 + 2000, RELOAD_BYPASS_TTL_MS, fakeSession)).toBe(true);
    expect(store.has(RELOAD_BYPASS_STORAGE_KEY)).toBe(false);
    expect(consumeReloadBypass('prompt_alpha_01', t0 + 3000, RELOAD_BYPASS_TTL_MS, fakeSession)).toBe(false);

    // Expired flag returns false and cleans itself up
    writeReloadBypass('prompt_alpha_01', t0, fakeSession);
    expect(
      consumeReloadBypass(
        'prompt_alpha_01',
        t0 + RELOAD_BYPASS_TTL_MS + 1000,
        RELOAD_BYPASS_TTL_MS,
        fakeSession
      )
    ).toBe(false);
    expect(store.has(RELOAD_BYPASS_STORAGE_KEY)).toBe(false);
  });
});

describe('AI Studio adapter helpers for Stale Tab Guard', () => {
  beforeEach(() => {
    document.body.textContent = '';
    window.history.replaceState({}, '', '/prompts/chat_01?model=gemini-2.5-pro');
  });

  it('extracts persistent prompt IDs and excludes reserved routes', () => {
    expect(getPromptIdFromLocation('https://aistudio.google.com/prompts/chat_abc123?model=foo')).toBe(
      'chat_abc123'
    );
    expect(getPromptIdFromLocation('/prompts/chat_xyz')).toBe('chat_xyz');
    expect(getPromptIdFromLocation('/prompts/new_chat')).toBeNull();
    expect(getPromptIdFromLocation('/prompts/library')).toBeNull();
    expect(getPromptIdFromLocation('/prompts/history')).toBeNull();
    expect(getPromptIdFromLocation('/apikey')).toBeNull();
  });

  it('counts chat turns, parses header token count, and reads unsent prompt text', () => {
    mountChatDom({
      turns: 6,
      headerTokens: '58,465 tokens',
      draftText: 'Unsent follow-up message',
    });

    expect(getChatTurnCount(document)).toBe(6);
    expect(getHeaderTokenCount(document)).toBe(58465);
    expect(getUnsentPromptText(document)).toBe('Unsent follow-up message');
  });

  it('distinguishes mutating chat controls from safe read-only controls', () => {
    const { runBtn } = mountChatDom({ turns: 2 });

    // Mutating controls -> true
    expect(isMutatingChatControl(runBtn)).toBe(true);

    const editBtn = document.createElement('button');
    editBtn.setAttribute('aria-label', 'Edit turn');
    document.body.appendChild(editBtn);
    expect(isMutatingChatControl(editBtn)).toBe(true);

    const deleteBtn = document.createElement('button');
    deleteBtn.setAttribute('aria-label', 'Delete turn');
    document.body.appendChild(deleteBtn);
    expect(isMutatingChatControl(deleteBtn)).toBe(true);

    const saveBtn = document.createElement('button');
    saveBtn.textContent = 'Save prompt';
    document.body.appendChild(saveBtn);
    expect(isMutatingChatControl(saveBtn)).toBe(true);

    const runSettings = document.createElement('ms-run-settings');
    const switchBtn = document.createElement('button');
    switchBtn.setAttribute('role', 'switch');
    switchBtn.textContent = 'Grounding';
    runSettings.appendChild(switchBtn);
    document.body.appendChild(runSettings);
    expect(isMutatingChatControl(switchBtn)).toBe(true);

    // Safe read-only controls -> false
    const copyBtn = document.createElement('button');
    copyBtn.setAttribute('aria-label', 'Copy');
    copyBtn.textContent = 'content_copy';
    document.body.appendChild(copyBtn);
    expect(isMutatingChatControl(copyBtn)).toBe(false);

    const thoughtChunk = document.createElement('ms-thought-chunk');
    const thoughtBtn = document.createElement('button');
    thoughtBtn.textContent = 'Thoughts';
    thoughtChunk.appendChild(thoughtBtn);
    document.body.appendChild(thoughtChunk);
    expect(isMutatingChatControl(thoughtBtn)).toBe(false);

    const nav = document.createElement('nav');
    const navLink = document.createElement('a');
    navLink.href = '/prompts/chat_02';
    navLink.textContent = 'Other chat';
    nav.appendChild(navLink);
    document.body.appendChild(nav);
    expect(isMutatingChatControl(navLink)).toBe(false);

    const prose = document.createElement('p');
    prose.textContent = 'Selectable response text';
    document.body.appendChild(prose);
    expect(isMutatingChatControl(prose)).toBe(false);

    const ownHost = document.createElement('div');
    ownHost.id = 'aispp-shadow-host';
    const ownBtn = document.createElement('button');
    ownBtn.textContent = 'Run';
    ownHost.appendChild(ownBtn);
    document.body.appendChild(ownHost);
    expect(isMutatingChatControl(ownBtn)).toBe(false);
  });
});

describe('Stale Tab Guard — plugin integration, bridge, UI, and usage-meter isolation', () => {
  const originalBroadcastChannel = globalThis.BroadcastChannel;

  beforeEach(() => {
    document.body.textContent = '';
    sessionStorage.clear();
    FakeBroadcastChannel.instances.clear();
    (globalThis as unknown as { BroadcastChannel: typeof BroadcastChannel }).BroadcastChannel =
      FakeBroadcastChannel as unknown as typeof BroadcastChannel;
    window.history.replaceState({}, '', '/prompts/chat_01');
  });

  afterEach(async () => {
    FakeBroadcastChannel.instances.clear();
    (globalThis as unknown as { BroadcastChannel: typeof BroadcastChannel }).BroadcastChannel =
      originalBroadcastChannel;
    vi.restoreAllMocks();
  });

  it('locks tab on cross-tab update, blocks Ctrl+Enter & Run clicks, supports Peek mode, Copy Unsent, and 2-step unlock', async () => {
    const { backend, emitRemoteChange } = createMemoryBackend();
    const storage = new StorageManager(backend);
    const bus = new EventBus();
    const { ui, panels } = createMockUi();
    const setStaleLock = vi.fn();
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
      setStaleLock,
    };

    const { runBtn } = mountChatDom({
      turns: 12,
      headerTokens: '12,000 tokens',
      draftText: 'My important unsent draft',
    });

    const clipboardWrite = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardWrite },
    });

    const manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(staleTabGuardPlugin);
    await manager.boot();

    expect(manager.isEnabled('stale-tab-guard')).toBe(true);

    // Simulate another tab advancing chat_01 to revision 3 (40 turns, 58,465 tokens)
    emitRemoteChange(STORAGE_KEYS.dataKey('stale-tab-guard', 'revisions'), {
      chat_01: {
        chatId: 'chat_01',
        revision: 3,
        turnCount: 40,
        tokenCount: 58_465,
        lastWrittenAt: Date.now() - 60_000,
        lastWriterTabId: 'remote_tab_b',
      },
    });

    // Firewall lock engaged + Full Shield mounted
    expect(setStaleLock).toHaveBeenCalledWith('chat_01', true);
    const shield = panels.get('stale-tab-guard:shield');
    expect(shield).toBeDefined();
    expect(shield?.textContent).toContain('Stale Tab Locked — Overwrite Prevented');
    expect(shield?.textContent).toContain('40 turns');
    expect(shield?.textContent).toContain('This tab only has 12 turns in memory.');

    // Blocked network event shows badge
    bus.emit('aispp:stale-net-blocked', {
      chatId: 'chat_01',
      endpoint: 'UpdatePrompt',
      ts: Date.now(),
    });
    expect(panels.get('stale-tab-guard:shield')?.textContent).toContain(
      'Blocked 1 background overwrite request(s)'
    );

    // Ctrl+Enter submit shortcut is blocked in capture phase
    const keySpy = vi.fn();
    window.addEventListener('keydown', keySpy);
    const ctrlEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(ctrlEnter);
    expect(ctrlEnter.defaultPrevented).toBe(true);
    expect(keySpy).not.toHaveBeenCalled();
    window.removeEventListener('keydown', keySpy);

    // Clicking Run button is blocked in capture phase
    const clickSpy = vi.fn();
    runBtn.addEventListener('click', clickSpy);
    const runClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    runBtn.dispatchEvent(runClick);
    expect(runClick.defaultPrevented).toBe(true);
    expect(clickSpy).not.toHaveBeenCalled();

    // Conditional "Copy Unsent Text" copies prompt draft
    const copyBtn = panels
      .get('stale-tab-guard:shield')
      ?.querySelector<HTMLButtonElement>('[data-aispp-stg-action="copy-unsent"]');
    expect(copyBtn).toBeTruthy();
    copyBtn?.click();
    expect(clipboardWrite).toHaveBeenCalledWith('My important unsent draft');

    // Switch to Peek Read-Only mode -> banner visible, shield hidden, lock STILL active
    const peekBtn = panels
      .get('stale-tab-guard:shield')
      ?.querySelector<HTMLButtonElement>('[data-aispp-stg-action="peek"]');
    peekBtn?.click();
    expect(panels.get('stale-tab-guard:shield')).toBeUndefined();
    const banner = panels.get('stale-tab-guard:peek-banner');
    expect(banner?.textContent).toContain('STALE TAB — Read-Only Mode');

    // Run button is STILL blocked while in Peek mode
    const runClick2 = new MouseEvent('click', { bubbles: true, cancelable: true });
    runBtn.dispatchEvent(runClick2);
    expect(runClick2.defaultPrevented).toBe(true);

    // Return to Shield and exercise 2-step Unlock Anyway -> Confirm Unlock
    banner?.querySelector<HTMLButtonElement>('[data-aispp-stg-action="show-shield"]')?.click();
    const shieldAgain = panels.get('stale-tab-guard:shield');
    shieldAgain?.querySelector<HTMLButtonElement>('[data-aispp-stg-action="unlock-anyway"]')?.click();
    expect(shieldAgain?.textContent).toContain('Are you sure? This can overwrite newer history.');

    shieldAgain?.querySelector<HTMLButtonElement>('[data-aispp-stg-action="confirm-unlock"]')?.click();
    expect(panels.get('stale-tab-guard:shield')).toBeUndefined();
    expect(setStaleLock).toHaveBeenLastCalledWith(null, false);

    // Run button now works again after confirmed unlock
    const runClick3 = new MouseEvent('click', { bubbles: true, cancelable: true });
    runBtn.dispatchEvent(runClick3);
    expect(clickSpy).toHaveBeenCalledTimes(1);

    await manager.disposeAll();
  });

  it('clears lock on SPA navigation to a different chat and re-evaluates on bfcache pageshow', async () => {
    const { backend, emitRemoteChange } = createMemoryBackend();
    const storage = new StorageManager(backend);
    const bus = new EventBus();
    const { ui, panels } = createMockUi();
    const setStaleLock = vi.fn();
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
      setStaleLock,
    };

    mountChatDom({ turns: 4 });
    const manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(staleTabGuardPlugin);
    await manager.boot();

    // Another tab updates chat_01
    emitRemoteChange(STORAGE_KEYS.dataKey('stale-tab-guard', 'revisions'), {
      chat_01: {
        chatId: 'chat_01',
        revision: 2,
        turnCount: 8,
        tokenCount: null,
        lastWrittenAt: Date.now(),
        lastWriterTabId: 'tab_other',
      },
    });
    expect(panels.has('stale-tab-guard:shield')).toBe(true);

    // SPA navigation to chat_02 clears the lock cleanly
    window.history.replaceState({}, '', '/prompts/chat_02');
    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/chat_02',
      pathname: '/prompts/chat_02',
      search: '',
      prevUrl: 'https://aistudio.google.com/prompts/chat_01',
      prevPathname: '/prompts/chat_01',
      source: 'pushState',
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(panels.has('stale-tab-guard:shield')).toBe(false);
    expect(setStaleLock).toHaveBeenLastCalledWith(null, false);

    // Simulate bfcache pageshow (persisted: true) after remote tab wrote to chat_02
    await storage.set(STORAGE_KEYS.dataKey('stale-tab-guard', 'revisions'), {
      chat_02: {
        chatId: 'chat_02',
        revision: 1,
        turnCount: 10,
        tokenCount: null,
        lastWrittenAt: Date.now(),
        lastWriterTabId: 'tab_other',
      },
    });

    const pageshowEvt = new Event('pageshow') as PageTransitionEvent;
    Object.defineProperty(pageshowEvt, 'persisted', { value: true });
    window.dispatchEvent(pageshowEvt);
    await new Promise((r) => setTimeout(r, 10));

    expect(panels.has('stale-tab-guard:shield')).toBe(true);
    expect(setStaleLock).toHaveBeenLastCalledWith('chat_02', true);

    await manager.disposeAll();
  });

  it('shows non-blocking duplicate-tab caution strip via BroadcastChannel and cleans up on peer close', async () => {
    const { backend } = createMemoryBackend();
    const storage = new StorageManager(backend);
    const bus = new EventBus();
    const { ui, panels } = createMockUi();
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
      setStaleLock: vi.fn(),
    };

    mountChatDom({ turns: 4 });
    const manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(staleTabGuardPlugin);
    await manager.boot();

    const peerChannel = new FakeBroadcastChannel('aispp-stale-tab-guard');
    peerChannel.postMessage({ type: 'hello', tabId: 'peer_tab_2', chatId: 'chat_01' });

    const dupStrip = panels.get('stale-tab-guard:dup-strip');
    expect(dupStrip).toBeDefined();
    expect(dupStrip?.textContent).toContain('Open in another tab too');

    peerChannel.postMessage({ type: 'bye', tabId: 'peer_tab_2', chatId: 'chat_01' });
    expect(panels.get('stale-tab-guard:dup-strip')).toBeUndefined();

    peerChannel.close();
    await manager.disposeAll();
  });

  it('wires MainBridgeHost <-> IsolatedBridgeClient stale-lock messages and usage-meter ignores StaleTabBlockedError', async () => {
    // In jsdom, window.postMessage delivers MessageEvent with source: null;
    // bridge it to match real Chrome same-window MAIN <-> ISOLATED postMessage semantics.
    vi.spyOn(window, 'postMessage').mockImplementation((data: unknown) => {
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: window,
            origin: window.location.origin,
            data,
          })
        );
      });
    });

    const onStaleLock = vi.fn();
    const mainHost = new MainBridgeHost({
      initialFlags: { noIdleMatchMedia: true, noIdleKeepAlive: true, usageMeterNet: true },
      onFlagsChange: vi.fn(),
      onStatsRequest: () => ({
        fetchCalls: 0,
        xhrCalls: 0,
        responseStreams: 0,
        responseMethods: 0,
        matchedGen: 0,
        matchedCount: 0,
        matchedUpdate: 0,
        errors: 0,
      }),
      onStaleLock,
    });

    const bus = new EventBus();
    const isoClient = new IsolatedBridgeClient(bus);
    isoClient.connect({ noIdleMatchMedia: true, noIdleKeepAlive: true, usageMeterNet: true });
    await new Promise((r) => setTimeout(r, 10));

    // Direct aispp-content postMessage triggers onStaleLock
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        origin: window.location.origin,
        data: {
          source: 'aispp-content',
          type: 'aispp:stale-lock',
          chatId: 'chat_01',
          locked: true,
        },
      })
    );
    expect(onStaleLock).toHaveBeenCalledWith('chat_01', true);

    // Bridge client setStaleLock & host aispp:stale-net-blocked round-trip
    isoClient.setStaleLock('chat_01', false);
    const blockedEvents: unknown[] = [];
    bus.on('aispp:stale-net-blocked', (ev) => blockedEvents.push(ev));

    mainHost.send({
      type: 'aispp:stale-net-blocked',
      payload: { chatId: 'chat_01', endpoint: 'GenerateContent', ts: 12345 },
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(onStaleLock).toHaveBeenCalledWith('chat_01', false);
    expect(blockedEvents).toHaveLength(1);
    expect(blockedEvents[0]).toMatchObject({
      chatId: 'chat_01',
      endpoint: 'GenerateContent',
    });

    // Helper recognizes StaleTabBlockedError DOMException
    const err = new DOMException(
      'Blocked by AI Studio Powerpack Stale Tab Guard',
      STALE_TAB_BLOCKED_ERROR_NAME
    );
    expect(isStaleTabBlockedError(err)).toBe(true);

    // usage-meter ignores StaleTabBlockedError hook errors & stale-net-blocked events
    const { backend } = createMemoryBackend();
    const storage = new StorageManager(backend);
    const { ui } = createMockUi();
    const manager = new PluginManager({
      bus,
      bridge: isoClient,
      storage,
      ui,
      adapter: aistudioAdapter,
    });
    manager.register(usageMeterPlugin);
    await manager.boot();

    bus.emit('net:hook-error', {
      transport: 'fetch',
      url: 'https://alkalimakersuite-pa.clients6.google.com/GenerateContent',
      message: 'StaleTabBlockedError: Blocked by AI Studio Powerpack Stale Tab Guard',
    });
    bus.emit('aispp:stale-net-blocked', {
      chatId: 'chat_01',
      endpoint: 'GenerateContent',
      ts: Date.now(),
    });

    const meterState = await storage.get<{ turns?: unknown[] }>(
      STORAGE_KEYS.dataKey('usage-meter', 'state'),
      { turns: [] }
    );
    expect(meterState.turns ?? []).toHaveLength(0);

    await manager.disposeAll();
    isoClient.dispose();
  });

  it('breaks Reload Latest Version loop by setting one-shot bypass flag and re-baselining 56 -> 52 on fresh load', async () => {
    const { backend } = createMemoryBackend();
    const storage = new StorageManager(backend);
    const bus = new EventBus();
    const { ui, panels } = createMockUi();
    const setStaleLock = vi.fn();
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
      setStaleLock,
    };

    window.history.replaceState({}, '', '/prompts/prompt_alpha_01');
    mountChatDom({ turns: 52, headerTokens: '40,000 tokens' });

    // Seed a recent (15s ago) higher watermark from another tab so initial load locks
    await storage.set(STORAGE_KEYS.dataKey('stale-tab-guard', 'revisions'), {
      prompt_alpha_01: {
        chatId: 'prompt_alpha_01',
        revision: 12,
        turnCount: 56,
        tokenCount: 44_000,
        lastWrittenAt: Date.now() - 15_000,
        lastWriterTabId: 'remote_tab_b',
      },
    });

    const reloadSpy = vi.fn();
    const controller1 = new StaleTabGuardController({ reloadPage: reloadSpy });
    const plugin1 = {
      ...staleTabGuardPlugin,
      init: (ctx: Parameters<typeof staleTabGuardPlugin.init>[0]) => controller1.init(ctx),
      dispose: () => controller1.dispose(),
      onSettingsChange: (next: Record<string, unknown>) =>
        controller1.onSettingsChange(next as { blockBackgroundWrites: boolean; warnDuplicateTabs: boolean }),
    };

    const manager1 = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager1.register(plugin1);
    await manager1.boot();

    // Recent competing write locked the fresh load
    expect(panels.has('stale-tab-guard:shield')).toBe(true);
    expect(setStaleLock).toHaveBeenLastCalledWith('prompt_alpha_01', true);

    // Click "Reload Latest Version"
    const reloadBtn = panels
      .get('stale-tab-guard:shield')
      ?.querySelector<HTMLButtonElement>('[data-aispp-stg-action="reload"]');
    expect(reloadBtn).toBeTruthy();
    reloadBtn?.click();

    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(setStaleLock).toHaveBeenLastCalledWith(null, false);
    const rawFlag = sessionStorage.getItem(RELOAD_BYPASS_STORAGE_KEY);
    expect(rawFlag).toBeTruthy();
    expect(JSON.parse(rawFlag!)).toMatchObject({ promptId: 'prompt_alpha_01' });

    await manager1.disposeAll();

    // Simulate the reloaded page: fresh controller boots on the same tab with Drive still returning 52 turns
    setStaleLock.mockClear();
    const controller2 = new StaleTabGuardController({ reloadPage: reloadSpy });
    const plugin2 = {
      ...staleTabGuardPlugin,
      init: (ctx: Parameters<typeof staleTabGuardPlugin.init>[0]) => controller2.init(ctx),
      dispose: () => controller2.dispose(),
      onSettingsChange: (next: Record<string, unknown>) =>
        controller2.onSettingsChange(next as { blockBackgroundWrites: boolean; warnDuplicateTabs: boolean }),
    };

    const manager2 = new PluginManager({ bus: new EventBus(), bridge, storage, ui, adapter: aistudioAdapter });
    manager2.register(plugin2);
    await manager2.boot();

    // Flag consumed (one-shot), no re-lock, firewall lock cleared, watermark re-baselined 56 -> 52
    expect(sessionStorage.getItem(RELOAD_BYPASS_STORAGE_KEY)).toBeNull();
    expect(panels.has('stale-tab-guard:shield')).toBe(false);
    expect(setStaleLock).not.toHaveBeenCalledWith('prompt_alpha_01', true);
    expect(setStaleLock).toHaveBeenCalledWith(null, false);

    const storedAfter = await storage.get<RevisionMap>(
      STORAGE_KEYS.dataKey('stale-tab-guard', 'revisions'),
      {}
    );
    expect(storedAfter.prompt_alpha_01.turnCount).toBe(52);
    expect(storedAfter.prompt_alpha_01.lastWriterTabId).toBe(getOrCreateSessionTabId());
    expect(storedAfter.prompt_alpha_01.revision).toBe(13);

    await manager2.disposeAll();
  });

  it('re-baselines a 50-minute-old higher watermark (56 vs 52) on fresh single-tab load instead of deadlocking', async () => {
    const { backend } = createMemoryBackend();
    const storage = new StorageManager(backend);
    const bus = new EventBus();
    const { ui, panels } = createMockUi();
    const setStaleLock = vi.fn();
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
      setStaleLock,
    };

    window.history.replaceState({}, '', '/prompts/prompt_alpha_01');
    mountChatDom({ turns: 52, headerTokens: '38,000 tokens' });

    await storage.set(STORAGE_KEYS.dataKey('stale-tab-guard', 'revisions'), {
      prompt_alpha_01: {
        chatId: 'prompt_alpha_01',
        revision: 9,
        turnCount: 56,
        tokenCount: 41_000,
        lastWrittenAt: Date.now() - 50 * 60 * 1000,
        lastWriterTabId: 'old_closed_tab',
      },
    });

    const manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(staleTabGuardPlugin);
    await manager.boot();

    expect(panels.has('stale-tab-guard:shield')).toBe(false);
    expect(setStaleLock).not.toHaveBeenCalledWith('prompt_alpha_01', true);

    const storedAfter = await storage.get<RevisionMap>(
      STORAGE_KEYS.dataKey('stale-tab-guard', 'revisions'),
      {}
    );
    expect(storedAfter.prompt_alpha_01.turnCount).toBe(52);
    expect(storedAfter.prompt_alpha_01.tokenCount).toBe(38_000);
    expect(storedAfter.prompt_alpha_01.lastWriterTabId).toBe(getOrCreateSessionTabId());

    await manager.disposeAll();
  });

  it('still locks when Tab B writes 56 turns while Tab A is open at 52 turns or just moments before Tab A loads', async () => {
    const { backend, emitRemoteChange } = createMemoryBackend();
    const storage = new StorageManager(backend);
    const bus = new EventBus();
    const { ui, panels } = createMockUi();
    const setStaleLock = vi.fn();
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
      setStaleLock,
    };

    window.history.replaceState({}, '', '/prompts/prompt_alpha_01');
    mountChatDom({ turns: 52, headerTokens: '38,000 tokens' });

    // Scenario A: Tab A is already open at 52 turns, then Tab B writes 56 turns
    const managerA = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    managerA.register(staleTabGuardPlugin);
    await managerA.boot();

    expect(panels.has('stale-tab-guard:shield')).toBe(false);

    emitRemoteChange(STORAGE_KEYS.dataKey('stale-tab-guard', 'revisions'), {
      prompt_alpha_01: {
        chatId: 'prompt_alpha_01',
        revision: 4,
        turnCount: 56,
        tokenCount: 45_000,
        lastWrittenAt: Date.now(),
        lastWriterTabId: 'tab_b_remote',
      },
    });

    expect(panels.has('stale-tab-guard:shield')).toBe(true);
    expect(panels.get('stale-tab-guard:shield')?.textContent).toContain('Updated in another tab');
    expect(setStaleLock).toHaveBeenLastCalledWith('prompt_alpha_01', true);

    await managerA.disposeAll();

    // Scenario B: Fresh Tab C opens moments (10s) after Tab B wrote 56 turns, seeing only 52 turns
    sessionStorage.clear();
    setStaleLock.mockClear();
    const managerC = new PluginManager({ bus: new EventBus(), bridge, storage, ui, adapter: aistudioAdapter });
    managerC.register(staleTabGuardPlugin);
    await managerC.boot();

    expect(panels.has('stale-tab-guard:shield')).toBe(true);
    expect(setStaleLock).toHaveBeenLastCalledWith('prompt_alpha_01', true);

    await managerC.disposeAll();
  });

  it('persists re-baseline on Unlock Anyway so refreshing afterward stays unlocked', async () => {
    const { backend, emitRemoteChange } = createMemoryBackend();
    const storage = new StorageManager(backend);
    const bus = new EventBus();
    const { ui, panels } = createMockUi();
    const setStaleLock = vi.fn();
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
      setStaleLock,
    };

    window.history.replaceState({}, '', '/prompts/prompt_alpha_01');
    mountChatDom({ turns: 52, headerTokens: '39,500 tokens' });

    const manager1 = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager1.register(staleTabGuardPlugin);
    await manager1.boot();

    // Remote tab writes 56 turns -> locks this tab
    emitRemoteChange(STORAGE_KEYS.dataKey('stale-tab-guard', 'revisions'), {
      prompt_alpha_01: {
        chatId: 'prompt_alpha_01',
        revision: 6,
        turnCount: 56,
        tokenCount: 44_000,
        lastWrittenAt: Date.now() - 5_000,
        lastWriterTabId: 'tab_b_remote',
      },
    });
    expect(panels.has('stale-tab-guard:shield')).toBe(true);

    // 2-step Unlock Anyway -> Confirm Unlock
    const shield = panels.get('stale-tab-guard:shield');
    shield?.querySelector<HTMLButtonElement>('[data-aispp-stg-action="unlock-anyway"]')?.click();
    shield?.querySelector<HTMLButtonElement>('[data-aispp-stg-action="confirm-unlock"]')?.click();

    expect(panels.has('stale-tab-guard:shield')).toBe(false);
    expect(setStaleLock).toHaveBeenLastCalledWith(null, false);

    // Allow async storage re-baseline to flush
    await new Promise((r) => setTimeout(r, 10));

    const stored = await storage.get<RevisionMap>(
      STORAGE_KEYS.dataKey('stale-tab-guard', 'revisions'),
      {}
    );
    expect(stored.prompt_alpha_01.turnCount).toBe(52);
    expect(stored.prompt_alpha_01.tokenCount).toBe(39_500);
    expect(stored.prompt_alpha_01.lastWriterTabId).toBe(sessionStorage.getItem(TAB_ID_STORAGE_KEY));

    await manager1.disposeAll();

    // Simulate page refresh (same tab or even new tab) -> stays unlocked!
    sessionStorage.clear();
    setStaleLock.mockClear();
    const manager2 = new PluginManager({ bus: new EventBus(), bridge, storage, ui, adapter: aistudioAdapter });
    manager2.register(staleTabGuardPlugin);
    await manager2.boot();

    expect(panels.has('stale-tab-guard:shield')).toBe(false);
    expect(setStaleLock).not.toHaveBeenCalledWith('prompt_alpha_01', true);

    await manager2.disposeAll();
  });
});
