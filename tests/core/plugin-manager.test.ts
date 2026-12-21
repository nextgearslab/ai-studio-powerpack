import { describe, expect, it, vi } from 'vitest';
import { aistudioAdapter } from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import {
  STORAGE_KEYS,
  type MainBridgeClient,
  type PluginRegistryEntry,
  type PowerpackPlugin,
  type ShadowUiHost,
} from '../../src/core/types';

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

function createMockUi(): ShadowUiHost {
  return {
    toast: vi.fn(),
    mountFloatingPanel: vi.fn(),
    unmountFloatingPanel: vi.fn(),
    registerToolbarButton: vi.fn(),
    unregisterToolbarButton: vi.fn(),
    registerQuickAction: vi.fn(),
    unregisterQuickAction: vi.fn(),
    mountDialog: vi.fn(),
    unmountDialog: vi.fn(),
    addStyleSheet: vi.fn(),
    removeStyleSheet: vi.fn(),
    openSettingsDrawer: vi.fn(),
    closeSettingsDrawer: vi.fn(),
    resetLauncherPosition: vi.fn(async () => {}),
    isOwnNode: () => false,
  };
}

const mockBridge: MainBridgeClient = {
  setFlag: vi.fn(),
  setFlags: vi.fn(),
  requestStats: vi.fn(),
};

describe('PluginManager', () => {
  it('isolates crashing plugins and boots healthy siblings + writes aispp:registry', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = createMockUi();
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    const healthyInit = vi.fn();
    const brokenPlugin: PowerpackPlugin = {
      id: 'broken',
      name: 'Broken',
      description: 'Throws in init',
      order: 1,
      defaultEnabled: true,
      defaultSettings: {},
      settingsSchema: [],
      init() {
        throw new Error('init crash');
      },
      dispose() {},
    };

    const healthyPlugin: PowerpackPlugin = {
      id: 'healthy',
      name: 'Healthy',
      description: 'Works fine',
      order: 2,
      defaultEnabled: true,
      defaultSettings: {},
      settingsSchema: [],
      init: healthyInit,
      dispose() {},
    };

    manager.register(brokenPlugin);
    manager.register(healthyPlugin);
    await manager.boot();

    expect(manager.getRuntimeInfo('broken').status).toBe('error');
    expect(manager.getRuntimeInfo('broken').errorMessage).toContain('init crash');
    expect(manager.getRuntimeInfo('healthy').status).toBe('active');
    expect(healthyInit).toHaveBeenCalledTimes(1);

    const registry = await storage.get<PluginRegistryEntry[]>(STORAGE_KEYS.REGISTRY, []);
    expect(registry.map((r) => r.id)).toEqual(['broken', 'healthy']);

    errSpy.mockRestore();
  });

  it('auto-disposes timers, event listeners, and UI slots on toggle OFF', async () => {
    vi.useFakeTimers();
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = createMockUi();
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    const tickSpy = vi.fn();
    const busSpy = vi.fn();
    const disposeSpy = vi.fn();

    const plugin: PowerpackPlugin = {
      id: 'leaky',
      name: 'Leaky',
      description: 'Creates timers & panels',
      defaultEnabled: true,
      defaultSettings: {},
      settingsSchema: [],
      init(ctx) {
        ctx.timers.setInterval(tickSpy, 100);
        ctx.bus.on('config:model-changed', busSpy);
        ctx.ui.mountFloatingPanel('box', document.createElement('div'));
      },
      dispose: disposeSpy,
    };

    manager.register(plugin);
    await manager.boot();

    vi.advanceTimersByTime(250);
    expect(tickSpy).toHaveBeenCalledTimes(2);

    await manager.setEnabled('leaky', false);
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(ui.unmountFloatingPanel).toHaveBeenCalledWith('leaky:box');

    // No further timer ticks or bus events should fire after disable
    vi.advanceTimersByTime(500);
    bus.emit('config:model-changed', { model: 'gemini-2.5-pro' });
    expect(tickSpy).toHaveBeenCalledTimes(2);
    expect(busSpy).not.toHaveBeenCalled();

    vi.useRealTimers();
  });
});
