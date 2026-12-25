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

describe('Adapter transcript extraction & virtualized hydration', () => {
  beforeEach(() => {
    document.body.textContent = '';
  });

  afterEach(() => {
    document.body.textContent = '';
    vi.useRealTimers();
  });

  function buildTurn(role: 'User' | 'Model', opts: {
    text?: string;
    thought?: string;
    code?: { lang: string; body: string };
    timestamp?: string;
    virtualized?: boolean;
  }): HTMLElement {
    const turn = document.createElement('ms-chat-turn');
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

  it('reads outer ms-chat-turn nodes without duplication, preserving code blocks and thoughts', () => {
    const t1 = buildTurn('User', { text: 'Explain closures', timestamp: '10:01 AM' });
    const t2 = buildTurn('Model', {
      thought: 'Think of a concise JS example.',
      text: 'A closure captures lexical scope.',
      code: { lang: 'js', body: 'const add = (a) => (b) => a + b;' },
      timestamp: '10:02 AM',
    });
    const t3 = buildTurn('User', { virtualized: true });
    document.body.append(t1, t2, t3);

    const turns = readRenderedTurns(document);
    expect(turns).toHaveLength(3);
    expect(turns[0]).toMatchObject({
      index: 0,
      role: 'user',
      text: 'Explain closures',
      timestamp: '10:01 AM',
      hasCode: false,
      virtualized: false,
    });
    expect(turns[1]).toMatchObject({
      index: 1,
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
      role: 'user',
      text: '',
      virtualized: true,
    });
  });

  it('hydrates virtualized off-screen turns and always restores exact scrollTop', async () => {
    const scroller = document.createElement('ms-autoscroll-container');
    Object.defineProperty(scroller, 'scrollHeight', { value: 3000, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true });
    scroller.scrollTop = 420;

    const t1 = buildTurn('User', { virtualized: true });
    const t2 = buildTurn('Model', { text: 'Already mounted turn' });

    // Simulate Angular hydrating t1 when scrolled into view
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
    const t1 = buildTurn('User', { text: 'First turn' });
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

describe('Turn Navigator plugin lifecycle & Alt+J shortcut', () => {
  let manager: PluginManager | null = null;
  let ui: ReturnType<typeof createMockUi>;

  beforeEach(() => {
    document.body.textContent = '';
    ui = createMockUi();
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('turn-navigator', false);
      manager = null;
    }
    document.body.textContent = '';
  });

  it('registers quick actions, toggles dialog on Alt+J, and tears down cleanly', async () => {
    const bus = new EventBus();
    const storage = new StorageManager(createMemoryBackend());
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };

    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(turnNavigatorPlugin);
    await manager.boot();

    expect(turnNavigatorPlugin.dataPortability).toBe('portable');
    expect(ui.quickActions.has('turn-navigator:open-turn-navigator')).toBe(true);
    expect(ui.quickActions.has('turn-navigator:export-chat-markdown')).toBe(true);

    const dialog = ui.dialogs.get('turn-navigator:turn-navigator');
    expect(dialog).toBeDefined();
    expect(dialog?.open).toBe(false);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', altKey: true, bubbles: true })
    );
    expect(dialog?.hasAttribute('open')).toBe(true);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', altKey: true, bubbles: true })
    );
    expect(dialog?.hasAttribute('open')).toBe(false);

    await manager.setEnabled('turn-navigator', false);
    expect(ui.quickActions.size).toBe(0);
    expect(ui.dialogs.size).toBe(0);
  });
});
