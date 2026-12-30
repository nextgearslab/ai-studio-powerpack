import { afterEach, describe, expect, it, vi } from 'vitest';
import { aistudioAdapter } from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, PowerpackPlugin } from '../../src/core/types';
import {
  CommandPalette,
  filterAndRankCommands,
  type CommandPaletteItem,
} from '../../src/core/ui/command-palette';
import { ShadowHostManager } from '../../src/core/ui/shadow-host';

function createMemoryBackend(): StorageBackend {
  const store = new Map<string, unknown>();
  const listeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
  >();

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
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: store.get(k), newValue: v };
        store.set(k, v);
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

const mockBridge: MainBridgeClient = {
  setFlag: vi.fn(),
  setFlags: vi.fn(),
  requestStats: vi.fn(),
};

function makeCmd(partial: Partial<CommandPaletteItem> & Pick<CommandPaletteItem, 'id' | 'label' | 'category'>): CommandPaletteItem {
  return {
    execute: vi.fn(),
    ...partial,
  };
}

describe('filterAndRankCommands', () => {
  const sampleCommands: CommandPaletteItem[] = [
    makeCmd({ id: 'p-1', label: 'Disable Wide Chat', category: 'plugin', pluginName: 'Wide Chat' }),
    makeCmd({ id: 'c-1', label: 'Open Powerpack Settings', category: 'core' }),
    makeCmd({
      id: 'a-1',
      label: 'Chat Lineage Map',
      category: 'action',
      pluginName: 'Handoff Workflow',
    }),
    makeCmd({
      id: 'a-2',
      label: 'Toggle Zen Mode',
      category: 'action',
      pluginName: 'Wide Chat',
      shortcut: 'Alt+Z',
    }),
    makeCmd({ id: 'c-2', label: 'Open Diagnostics / Health', category: 'core' }),
    makeCmd({ id: 'p-2', label: 'Enable Voice Chat', category: 'plugin', pluginName: 'Voice Chat' }),
  ];

  it('orders empty query by category priority (action -> core -> plugin) preserving relative order', () => {
    const result = filterAndRankCommands(sampleCommands, '   ');
    expect(result.map((c) => c.id)).toEqual(['a-1', 'a-2', 'c-1', 'c-2', 'p-1', 'p-2']);
  });

  it('ranks exact match > prefix match > word-prefix match > substring match > fuzzy subsequence', () => {
    const cmds: CommandPaletteItem[] = [
      makeCmd({ id: 'subseq', label: 'Zone Echo Node', category: 'action' }),
      makeCmd({ id: 'substr', label: 'Frozen Column', category: 'action' }),
      makeCmd({ id: 'word', label: 'Toggle Zen Mode', category: 'action' }),
      makeCmd({ id: 'prefix', label: 'Zen Layout', category: 'action' }),
      makeCmd({ id: 'exact', label: 'Zen', category: 'action' }),
    ];

    const result = filterAndRankCommands(cmds, 'zen');
    expect(result.map((c) => c.id)).toEqual(['exact', 'prefix', 'word', 'substr', 'subseq']);
  });

  it('matches word prefixes and subsequence fuzzy queries case-insensitively', () => {
    const linResults = filterAndRankCommands(sampleCommands, 'LIN');
    expect(linResults[0]?.id).toBe('a-1');

    const zenResults = filterAndRankCommands(sampleCommands, 'zen');
    expect(zenResults[0]?.id).toBe('a-2');

    // Subsequence fuzzy match across word initials: C-L-M -> Chat Lineage Map
    const fuzzyResults = filterAndRankCommands(sampleCommands, 'clm');
    expect(fuzzyResults.some((c) => c.id === 'a-1')).toBe(true);
  });

  it('returns empty array when no command matches', () => {
    expect(filterAndRankCommands(sampleCommands, 'zzzz_nomatch')).toEqual([]);
  });
});

describe('CommandPalette UI & keyboard behavior', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('toggles via Alt+K, exposes top quick-menu item, navigates with arrows, executes on Enter, and restores focus on Escape', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = new ShadowHostManager(storage);
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    const quickSpy = vi.fn();
    const healthSpy = vi.fn();
    const backupSpy = vi.fn();

    const samplePlugin: PowerpackPlugin<Record<string, unknown>> = {
      id: 'sample-tool',
      name: 'Sample Tool',
      description: 'Sample description',
      icon: '🧪',
      defaultEnabled: true,
      defaultSettings: {},
      settingsSchema: [],
      init(ctx) {
        ctx.ui.registerQuickAction({
          id: 'run-sample',
          label: 'Run Sample Action',
          icon: '✨',
          shortcut: 'Alt+S',
          onClick: quickSpy,
        });
      },
      dispose() {},
    };

    manager.register(samplePlugin);
    await ui.mount();
    await manager.boot();

    const palette = new CommandPalette({
      manager,
      ui,
      onOpenHealth: healthSpy,
      onOpenBackup: backupSpy,
    });
    palette.mount();

    const host = document.getElementById('aispp-shadow-host');
    const shadow = host?.shadowRoot;
    expect(shadow).toBeTruthy();

    // Top item in quick-actions menu is Command Palette with right-aligned Alt+K kbd badge
    const quickMenuItems = Array.from(
      shadow?.querySelectorAll<HTMLButtonElement>('.aispp-quick-menu [role="menuitem"]') ?? []
    );
    expect(quickMenuItems[0]?.querySelector('.aispp-quick-item-label')?.textContent).toBe(
      'Command Palette'
    );
    expect(quickMenuItems[0]?.querySelector('kbd.aispp-quick-item-kbd')?.textContent).toBe('Alt+K');

    // Focus an external page button to verify focus restoration on Escape
    const outsideBtn = document.createElement('button');
    outsideBtn.textContent = 'Page Control';
    document.body.appendChild(outsideBtn);
    outsideBtn.focus();
    expect(document.activeElement).toBe(outsideBtn);

    // Ctrl+Alt+K must be ignored
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', altKey: true, ctrlKey: true, cancelable: true })
    );
    expect(palette.isOpen()).toBe(false);

    // Alt+K opens palette
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', altKey: true, cancelable: true })
    );
    expect(palette.isOpen()).toBe(true);

    const input = shadow?.querySelector<HTMLInputElement>('.aispp-cmd-input');
    expect(input).toBeTruthy();

    // Verify dynamic aggregation includes quick action, core actions, and live plugin toggle
    const options = Array.from(shadow?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    const labels = options.map((el) => el.textContent ?? '');
    expect(labels.some((t) => t.includes('Run Sample Action') && t.includes('Alt+S'))).toBe(true);
    expect(labels.some((t) => t.includes('Open Powerpack Settings'))).toBe(true);
    expect(labels.some((t) => t.includes('Open Diagnostics / Health'))).toBe(true);
    expect(labels.some((t) => t.includes('Open Backup / Port'))).toBe(true);
    expect(labels.some((t) => t.includes('Reset Floating Positions'))).toBe(true);
    expect(labels.some((t) => t.includes('Disable Sample Tool') && t.includes('ON'))).toBe(true);

    // Escape closes and restores focus to outsideBtn
    input?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(palette.isOpen()).toBe(false);
    expect(document.activeElement).toBe(outsideBtn);

    // Re-open, verify ArrowUp wraps to last item and ArrowDown wraps back to first
    palette.open();
    if (input) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      expect(input.getAttribute('aria-activedescendant')).toBe(
        `aispp-cmd-opt-${options.length - 1}`
      );
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      expect(input.getAttribute('aria-activedescendant')).toBe('aispp-cmd-opt-0');

      input.value = 'sample action';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }

    expect(quickSpy).toHaveBeenCalledTimes(1);
    expect(palette.isOpen()).toBe(false);

    // Toggle plugin live from palette
    palette.open();
    if (input) {
      input.value = 'disable sample tool';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }

    await vi.waitFor(() => {
      expect(manager.isEnabled('sample-tool')).toBe(false);
    });

    palette.dispose();
    await manager.disposeAll();
    storage.dispose();
  });

  it('registers New Chat and Open History (/library) quick navigation commands and invokes their callbacks', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = new ShadowHostManager(storage);
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    const openHistorySpy = vi.fn();
    const newChatSpy = vi.fn();

    await ui.mount();
    await manager.boot();

    const palette = new CommandPalette({
      manager,
      ui,
      onOpenHistory: openHistorySpy,
      onNewChat: newChatSpy,
    });
    palette.mount();

    const shadow = document.getElementById('aispp-shadow-host')?.shadowRoot;
    palette.open();

    const input = shadow?.querySelector<HTMLInputElement>('.aispp-cmd-input');
    const labels = Array.from(shadow?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []).map(
      (el) => el.textContent ?? ''
    );
    expect(labels.some((t) => t.includes('New Chat'))).toBe(true);
    expect(labels.some((t) => t.includes('Open History (/library)'))).toBe(true);

    // Filter by "library" and execute Open History
    if (input) {
      input.value = 'library';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
    expect(openHistorySpy).toHaveBeenCalledTimes(1);

    // Re-open, filter by "new chat", and execute New Chat
    palette.open();
    if (input) {
      input.value = 'new chat';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }
    expect(newChatSpy).toHaveBeenCalledTimes(1);

    palette.dispose();
    await manager.disposeAll();
    storage.dispose();
  });

  it('queries dynamic search providers only when open & non-empty, renders safe <mark> snippets & badges, caps at 12, and supports keyboard execution', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = new ShadowHostManager(storage);
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    await ui.mount();
    await manager.boot();

    const executeHitSpy = vi.fn();
    const searchSpy = vi.fn((query: string) => {
      if (query.trim().length < 2) return [];
      if (query === 'many') {
        return Array.from({ length: 18 }, (_, i) => ({
          id: `hit-${i}`,
          label: `Dynamic Result ${i + 1}`,
          rankScore: 100 - i,
          execute: vi.fn(),
        }));
      }
      return [
        {
          id: 'chat-alpha',
          label: 'Project Alpha',
          icon: '💬',
          badges: ['Pinned', 'Lineage #2/4', 'Brief'],
          snippetParts: [
            { text: '…confirm ', match: false },
            { text: 'backup', match: true },
            { text: ' checklist before release…', match: false },
          ],
          rankScore: 520,
          source: 'test-search',
          execute: executeHitSpy,
        },
      ];
    });

    const palette = new CommandPalette({ manager, ui });
    palette.mount();
    const unregister = palette.registerSearchProvider({
      id: 'test-provider',
      sectionLabel: 'Local Matches',
      search: searchSpy,
    });

    // Provider must never be called while palette is closed or on empty open()
    expect(searchSpy).not.toHaveBeenCalled();
    palette.open();
    expect(searchSpy).not.toHaveBeenCalled();

    const shadow = document.getElementById('aispp-shadow-host')?.shadowRoot;
    const input = shadow?.querySelector<HTMLInputElement>('.aispp-cmd-input');
    expect(input).toBeTruthy();

    // Typing a query invokes provider and renders badges + <mark> highlight nodes
    input!.value = 'backup';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    expect(searchSpy).toHaveBeenCalledWith('backup');

    const groupLabels = Array.from(
      shadow?.querySelectorAll<HTMLElement>('.aispp-cmd-group-label') ?? []
    ).map((el) => el.textContent);
    expect(groupLabels).toContain('Local Matches');

    const options = Array.from(shadow?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    const dynamicRow = options.find((opt) => opt.textContent?.includes('Project Alpha'));
    expect(dynamicRow).toBeTruthy();

    const renderedBadges = Array.from(
      dynamicRow?.querySelectorAll<HTMLElement>('.aispp-cmd-badge') ?? []
    ).map((el) => el.textContent);
    expect(renderedBadges).toEqual(['Pinned', 'Lineage #2/4', 'Brief']);

    const snippetEl = dynamicRow?.querySelector<HTMLElement>('.aispp-cmd-item-snippet');
    expect(snippetEl?.textContent).toBe('…confirm backup checklist before release…');
    const markEls = Array.from(snippetEl?.querySelectorAll('mark.aispp-cmd-mark') ?? []);
    expect(markEls).toHaveLength(1);
    expect(markEls[0].textContent).toBe('backup');

    // Keyboard navigation reaches the dynamic row and Enter runs its execute callback
    const targetIdx = options.indexOf(dynamicRow!);
    for (let i = 0; i < targetIdx; i++) {
      input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    }
    expect(input!.getAttribute('aria-activedescendant')).toBe(`aispp-cmd-opt-${targetIdx}`);
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(executeHitSpy).toHaveBeenCalledTimes(1);
    expect(palette.isOpen()).toBe(false);

    // Dynamic hits are capped cleanly at 12
    palette.open();
    input!.value = 'many';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    const cappedOptions = Array.from(
      shadow?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []
    );
    expect(cappedOptions).toHaveLength(12);

    unregister();
    palette.dispose();
    await manager.disposeAll();
    storage.dispose();
  });
});
