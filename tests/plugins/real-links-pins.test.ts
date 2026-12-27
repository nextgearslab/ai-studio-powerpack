import { afterEach, describe, expect, it, vi } from 'vitest';
import { aistudioAdapter } from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import {
  STORAGE_KEYS,
  type MainBridgeClient,
  type QuickActionDef,
  type ShadowUiHost,
} from '../../src/core/types';
import {
  addLineageLink,
  createEmptyLineageStore,
  type LineageStore,
} from '../../src/plugins/handoff-workflow/lineage';
import { plugin as realLinksPlugin } from '../../src/plugins/real-links';
import {
  PINS_DATA_KEY,
  getPinDisplayLabel,
  renamePin,
  resolvePinTarget,
  setPinFollowLineage,
  syncPinTitle,
  togglePin,
  type PinnedChat,
} from '../../src/plugins/real-links/pins';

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

function createMockUiHarness() {
  const quickActions = new Map<string, QuickActionDef>();
  const dialogs = new Map<string, HTMLDialogElement>();
  const toasts: string[] = [];

  const ui: ShadowUiHost = {
    toast: vi.fn((msg: string) => {
      toasts.push(msg);
    }),
    mountFloatingPanel: vi.fn(),
    unmountFloatingPanel: vi.fn(),
    registerToolbarButton: vi.fn(),
    unregisterToolbarButton: vi.fn(),
    registerQuickAction: vi.fn((def: QuickActionDef) => {
      quickActions.set(def.id, def);
    }),
    unregisterQuickAction: vi.fn((id: string) => {
      quickActions.delete(id);
    }),
    setPillBadge: vi.fn(),
    mountDialog: vi.fn((id: string, el: HTMLDialogElement) => {
      dialogs.set(id, el);
    }),
    unmountDialog: vi.fn((id: string) => {
      dialogs.delete(id);
    }),
    addStyleSheet: vi.fn(),
    removeStyleSheet: vi.fn(),
    openSettingsDrawer: vi.fn(),
    closeSettingsDrawer: vi.fn(),
    resetLauncherPosition: vi.fn(async () => {}),
    isOwnNode: () => false,
  };

  return { ui, quickActions, dialogs, toasts };
}

describe('real-links lineage-aware pinned chats pure helpers', () => {
  it('toggles pins on and off cleanly and strips transfer prefixes', () => {
    const first = togglePin([], {
      id: 'chat-alpha-01',
      title: '[TRANSFERRED] Architecture Notes',
    }, 1000);

    expect(first.pinned).toBe(true);
    expect(first.pins).toHaveLength(1);
    expect(first.pins[0]).toEqual({
      id: 'chat-alpha-01',
      title: 'Architecture Notes',
      pinnedAt: 1000,
      followLineage: true,
    });

    const second = togglePin(first.pins, { id: 'chat-beta-02', title: 'API Design' }, 2000);
    expect(second.pinned).toBe(true);
    expect(second.pins.map((p) => p.id)).toEqual(['chat-beta-02', 'chat-alpha-01']);

    const unpinned = togglePin(second.pins, { id: 'chat-alpha-01' });
    expect(unpinned.pinned).toBe(false);
    expect(unpinned.pins.map((p) => p.id)).toEqual(['chat-beta-02']);

    // Empty ID is a safe no-op
    const empty = togglePin(unpinned.pins, { id: '   ' });
    expect(empty.pinned).toBe(false);
    expect(empty.pins).toHaveLength(1);
  });

  it('renames pins with custom labels and clears customLabel when blank', () => {
    const base: PinnedChat[] = [
      { id: 'chat-alpha-01', title: 'Original Title', pinnedAt: 1000, followLineage: true },
    ];

    const renamed = renamePin(base, 'chat-alpha-01', '  Core Workspace  ');
    expect(renamed[0].customLabel).toBe('Core Workspace');
    expect(renamed[0].title).toBe('Original Title');

    const cleared = renamePin(renamed, 'chat-alpha-01', '   ');
    expect(cleared[0].customLabel).toBeUndefined();
    expect(cleared[0].title).toBe('Original Title');
  });

  it('auto-syncs real titles while ignoring placeholder titles and preserving customLabel', () => {
    const base: PinnedChat[] = [
      {
        id: 'chat-alpha-01',
        title: 'chat-alpha-01',
        pinnedAt: 1000,
        followLineage: true,
        customLabel: 'My Shortcut',
      },
    ];

    expect(syncPinTitle(base, 'chat-alpha-01', 'Untitled prompt').changed).toBe(false);
    expect(syncPinTitle(base, 'chat-alpha-01', 'Google AI Studio').changed).toBe(false);
    expect(syncPinTitle(base, 'chat-alpha-01', 'chat-alpha-01').changed).toBe(false);

    const synced = syncPinTitle(base, 'chat-alpha-01', 'Real Synced Title');
    expect(synced.changed).toBe(true);
    expect(synced.pins[0].title).toBe('Real Synced Title');
    expect(synced.pins[0].customLabel).toBe('My Shortcut');
  });

  it('resolves pin targets with no lineage, linear chain, branched chain, followLineage: false, and cycle-safe fallback', () => {
    const pin: PinnedChat = {
      id: 'chat-root-01',
      title: 'Project Root',
      pinnedAt: 1000,
      followLineage: true,
    };

    // 1. No lineage store -> graceful fallback
    const noLineage = resolvePinTarget(pin, null);
    expect(noLineage).toEqual({
      targetId: 'chat-root-01',
      targetTitle: 'Project Root',
      originalId: 'chat-root-01',
      movedToChild: false,
    });

    // 2. Linear chain: root -> mid -> latest
    let linear = createEmptyLineageStore();
    linear = addLineageLink(linear, {
      fromId: 'chat-root-01',
      toId: 'chat-mid-02',
      fromTitle: 'Project Root',
      toTitle: 'Part 2',
      createdAt: 2000,
    }).store;
    linear = addLineageLink(linear, {
      fromId: 'chat-mid-02',
      toId: 'chat-leaf-03',
      fromTitle: 'Part 2',
      toTitle: 'Part 3 Final',
      createdAt: 3000,
    }).store;

    const linearResolved = resolvePinTarget(pin, linear);
    expect(linearResolved).toEqual({
      targetId: 'chat-leaf-03',
      targetTitle: 'Part 3 Final',
      originalId: 'chat-root-01',
      movedToChild: true,
      depthLabel: '3/3',
    });

    // 3. Branched chain: root -> branchA (ts 2000), root -> branchB (ts 4000)
    let branched = createEmptyLineageStore();
    branched = addLineageLink(branched, {
      fromId: 'chat-root-01',
      toId: 'chat-branch-a',
      fromTitle: 'Project Root',
      toTitle: 'Branch A',
      createdAt: 2000,
    }).store;
    branched = addLineageLink(branched, {
      fromId: 'chat-root-01',
      toId: 'chat-branch-b',
      fromTitle: 'Project Root',
      toTitle: 'Branch B Latest',
      createdAt: 4000,
    }).store;

    const branchedResolved = resolvePinTarget(pin, branched);
    expect(branchedResolved.targetId).toBe('chat-branch-b');
    expect(branchedResolved.targetTitle).toBe('Branch B Latest');
    expect(branchedResolved.movedToChild).toBe(true);

    // 4. followLineage: false -> stays on original pin even with active chain
    const disabledFollow = setPinFollowLineage([pin], 'chat-root-01', false)[0];
    const noFollowResolved = resolvePinTarget(disabledFollow, linear);
    expect(noFollowResolved).toEqual({
      targetId: 'chat-root-01',
      targetTitle: 'Project Root',
      originalId: 'chat-root-01',
      movedToChild: false,
    });

    // 5. Corrupted cyclic lineage -> terminates safely and falls back to original pin
    const cyclicStore: LineageStore = {
      version: 1,
      nodes: {
        'chat-root-01': { id: 'chat-root-01', title: 'Project Root', createdAt: 1000, updatedAt: 1000 },
        'chat-cycle-02': { id: 'chat-cycle-02', title: 'Cycle Node', createdAt: 2000, updatedAt: 2000 },
      },
      edges: [
        { id: 'e1', fromId: 'chat-root-01', toId: 'chat-cycle-02', createdAt: 2000 },
        { id: 'e2', fromId: 'chat-cycle-02', toId: 'chat-root-01', createdAt: 3000 },
      ],
    };

    const cyclicResolved = resolvePinTarget(pin, cyclicStore);
    expect(cyclicResolved.targetId).toBe('chat-root-01');
    expect(cyclicResolved.movedToChild).toBe(false);
    expect(getPinDisplayLabel(pin, cyclicResolved)).toBe('Project Root');
  });
});

describe('real-links pinned chats plugin integration', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/');
  });

  it('registers dynamic pin/unpin & Alt+K jump commands, injects expanded sidebar pins, and cleans up on dispose', async () => {
    window.history.replaceState({}, '', '/prompts/chat-root-01');

    // Create expanded sidebar DOM
    const nav = document.createElement('nav');
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 240,
      height: 600,
      right: 240,
      bottom: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const list = document.createElement('ul');
    const playgroundLi = document.createElement('li');
    playgroundLi.textContent = 'Playground';
    const historyLi = document.createElement('li');
    historyLi.textContent = 'History';
    list.append(playgroundLi, historyLi);
    nav.appendChild(list);

    const header = document.createElement('ms-prompt-header');
    const titleInput = document.createElement('input');
    titleInput.value = 'Root Workspace';
    header.appendChild(titleInput);
    document.body.append(nav, header);

    // Pre-seed lineage store where chat-root-01 -> chat-child-02
    const lineage = addLineageLink(createEmptyLineageStore(), {
      fromId: 'chat-root-01',
      toId: 'chat-child-02',
      fromTitle: 'Root Workspace',
      toTitle: 'Continued Workspace',
      createdAt: 5000,
    }).store;

    const storage = new StorageManager(
      createMemoryBackend({
        [STORAGE_KEYS.dataKey('handoff-workflow', 'lineage')]: lineage,
      })
    );
    const bus = new EventBus();
    const uiHarness = createMockUiHarness();
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };

    const manager = new PluginManager({
      bus,
      bridge,
      storage,
      ui: uiHarness.ui,
      adapter: aistudioAdapter,
    });

    manager.register(realLinksPlugin);
    await manager.boot();

    // Initially unpinned -> "Pin Current Chat" quick action
    expect(uiHarness.quickActions.get('real-links:pin-current-chat')?.label).toBe('Pin Current Chat');
    expect(uiHarness.quickActions.get('real-links:manage-pinned-chats')?.label).toBe('Pinned Chats');

    // Trigger "Pin Current Chat"
    await uiHarness.quickActions.get('real-links:pin-current-chat')?.onClick();

    // Label flips to "Unpin Current Chat" and Alt+K jump action targets latest descendant
    expect(uiHarness.quickActions.get('real-links:pin-current-chat')?.label).toBe('Unpin Current Chat');
    const jumpAction = uiHarness.quickActions.get('real-links:pin-jump:chat-root-01');
    expect(jumpAction).toBeDefined();
    expect(jumpAction?.paletteOnly).toBe(true);
    expect(jumpAction?.label).toContain('Jump: Root Workspace');
    expect(jumpAction?.label).toContain('→ Latest');

    // Persisted under account-scoped aispp:data:real-links:pins
    const savedPins = await storage.get<PinnedChat[]>(
      STORAGE_KEYS.dataKey('real-links', PINS_DATA_KEY),
      []
    );
    expect(savedPins).toHaveLength(1);
    expect(savedPins[0].id).toBe('chat-root-01');

    // Sidebar Pinned section mounted with native <a> pointing to latest child
    const pinLink = nav.querySelector<HTMLAnchorElement>(
      'section[data-aispp-sidebar-pins="1"] a.aispp-sp-link'
    );
    expect(pinLink).not.toBeNull();
    expect(pinLink?.getAttribute('href')).toBe('https://aistudio.google.com/prompts/chat-child-02');
    expect(pinLink?.textContent).toContain('↳');

    // Disposing removes sidebar section, quick actions, and dialog cleanly
    await manager.setEnabled('real-links', false);
    expect(document.querySelector('section[data-aispp-sidebar-pins="1"]')).toBeNull();
    expect(document.querySelector('style[data-aispp-sidebar-pins-style="1"]')).toBeNull();
    expect(uiHarness.quickActions.size).toBe(0);

    await manager.disposeAll();
  });

  it('announces pin handler availability and handles decoupled pins:toggle events via EventBus', async () => {
    window.history.replaceState({}, '', '/library');

    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const uiHarness = createMockUiHarness();
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };

    const availabilityChanges: boolean[] = [];
    bus.on('pins:availability', ({ available }) => availabilityChanges.push(available));

    const manager = new PluginManager({
      bus,
      bridge,
      storage,
      ui: uiHarness.ui,
      adapter: aistudioAdapter,
    });

    manager.register(realLinksPlugin);
    await manager.boot();

    let responded = false;
    bus.emit('pins:query-availability', {
      onRespond: (ok) => {
        responded = ok;
      },
    });
    expect(responded).toBe(true);
    expect(availabilityChanges).toContain(true);

    // Toggle pin on via bus event (strips transfer prefix & invokes onHandled)
    const pinResult = await new Promise<{ pinned: boolean; count: number }>((resolve) => {
      bus.emit('pins:toggle', {
        id: 'prompt_alpha_01',
        title: '[TRANSFERRED] Project Alpha',
        followLineage: true,
        onHandled: resolve,
      });
    });
    expect(pinResult).toEqual({ pinned: true, count: 1 });

    const savedAfterPin = await storage.get<PinnedChat[]>(
      STORAGE_KEYS.dataKey('real-links', PINS_DATA_KEY),
      []
    );
    expect(savedAfterPin).toHaveLength(1);
    expect(savedAfterPin[0]).toMatchObject({
      id: 'prompt_alpha_01',
      title: 'Project Alpha',
      followLineage: true,
    });

    // Toggle pin off via bus event
    const unpinResult = await new Promise<{ pinned: boolean; count: number }>((resolve) => {
      bus.emit('pins:toggle', {
        id: 'prompt_alpha_01',
        title: 'Project Alpha',
        onHandled: resolve,
      });
    });
    expect(unpinResult).toEqual({ pinned: false, count: 0 });

    // Disabling emits pins:availability false and stops answering queries
    await manager.setEnabled('real-links', false);
    expect(availabilityChanges[availabilityChanges.length - 1]).toBe(false);

    let respondedAfterDisable = false;
    bus.emit('pins:query-availability', {
      onRespond: (ok) => {
        respondedAfterDisable = ok;
      },
    });
    expect(respondedAfterDisable).toBe(false);

    await manager.disposeAll();
  });
});
