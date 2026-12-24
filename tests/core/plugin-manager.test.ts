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
import { SettingsDrawer } from '../../src/core/ui/settings-drawer';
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

function createMockUi(): ShadowUiHost {
  return {
    toast: vi.fn(),
    mountFloatingPanel: vi.fn(),
    unmountFloatingPanel: vi.fn(),
    registerToolbarButton: vi.fn(),
    unregisterToolbarButton: vi.fn(),
    registerQuickAction: vi.fn(),
    unregisterQuickAction: vi.fn(),
    setPillBadge: vi.fn(),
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

  it('syncs external popup toggles live into PluginManager and open SettingsDrawer without desync', async () => {
    document.body.innerHTML = '';
    const backend = createMemoryBackend();
    const storage = new StorageManager(backend);
    const bus = new EventBus();
    const ui = new ShadowHostManager(storage);
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    let mountedEl: HTMLDivElement | null = null;
    const initSpy = vi.fn();
    const disposeSpy = vi.fn();

    const voiceLikePlugin: PowerpackPlugin = {
      id: 'voice-chat',
      name: 'Voice Chat',
      description: 'Hands-free voice loop',
      order: 60,
      defaultEnabled: false,
      defaultSettings: {},
      settingsSchema: [],
      init(ctx) {
        initSpy();
        mountedEl = document.createElement('div');
        mountedEl.dataset.testVoiceBar = '1';
        ctx.ui.mountFloatingPanel('bar', mountedEl);
      },
      dispose() {
        disposeSpy();
        mountedEl = null;
      },
    };

    const toggledEvents: Array<{ id: string; enabled: boolean }> = [];
    bus.on('plugin:toggled', (ev) => toggledEvents.push(ev));

    manager.register(voiceLikePlugin);
    const drawer = new SettingsDrawer(manager, ui);
    await ui.mount();
    await manager.boot();

    // Fresh install keeps voice-chat OFF by default
    expect(manager.isEnabled('voice-chat')).toBe(false);
    expect(initSpy).not.toHaveBeenCalled();

    // Open the Settings Drawer and wait for initial render
    drawer.open();
    await vi.waitFor(() => {
      const host = document.getElementById('aispp-shadow-host');
      const sw = host?.shadowRoot?.querySelector<HTMLInputElement>(
        'input[aria-label="Toggle Voice Chat"]'
      );
      expect(sw).toBeTruthy();
      expect(sw?.checked).toBe(false);
    });

    const getDrawerVoiceState = () => {
      const shadow = document.getElementById('aispp-shadow-host')?.shadowRoot;
      const sw = shadow?.querySelector<HTMLInputElement>('input[aria-label="Toggle Voice Chat"]');
      const card = sw?.closest('.aispp-plugin-card');
      const pill = card?.querySelector('.aispp-pill');
      const floating = shadow?.querySelector('[data-test-voice-bar="1"]');
      return {
        checked: sw?.checked,
        ariaChecked: sw?.getAttribute('aria-checked'),
        pillText: pill?.textContent,
        pillActive: pill?.classList.contains('aispp-pill-active'),
        hasFloatingPanel: Boolean(floating),
      };
    };

    expect(getDrawerVoiceState()).toEqual({
      checked: false,
      ariaChecked: 'false',
      pillText: 'Off',
      pillActive: false,
      hasFloatingPanel: false,
    });

    // Simulate Chrome extension popup toggling Voice Chat ON in chrome.storage.local
    await backend.set({
      [STORAGE_KEYS.ENABLED_MAP]: { 'voice-chat': true },
    });

    await vi.waitFor(() => {
      expect(manager.isEnabled('voice-chat')).toBe(true);
      expect(getDrawerVoiceState()).toEqual({
        checked: true,
        ariaChecked: 'true',
        pillText: 'Active',
        pillActive: true,
        hasFloatingPanel: true,
      });
    });
    expect(initSpy).toHaveBeenCalledTimes(1);
    expect(toggledEvents).toContainEqual({ id: 'voice-chat', enabled: true });

    // Simulate Chrome extension popup toggling Voice Chat OFF
    await backend.set({
      [STORAGE_KEYS.ENABLED_MAP]: { 'voice-chat': false },
    });

    await vi.waitFor(() => {
      expect(manager.isEnabled('voice-chat')).toBe(false);
      expect(getDrawerVoiceState()).toEqual({
        checked: false,
        ariaChecked: 'false',
        pillText: 'Off',
        pillActive: false,
        hasFloatingPanel: false,
      });
    });
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(toggledEvents).toContainEqual({ id: 'voice-chat', enabled: false });

    // Simulate toggling Voice Chat ON from inside Settings Drawer -> persists to storage for popup
    const shadow = document.getElementById('aispp-shadow-host')?.shadowRoot;
    const sw = shadow?.querySelector<HTMLInputElement>('input[aria-label="Toggle Voice Chat"]');
    expect(sw).toBeTruthy();
    sw!.checked = true;
    sw!.dispatchEvent(new Event('change', { bubbles: true }));

    await vi.waitFor(async () => {
      const stored = await storage.get<Record<string, boolean>>(STORAGE_KEYS.ENABLED_MAP, {});
      expect(stored['voice-chat']).toBe(true);
      expect(manager.isEnabled('voice-chat')).toBe(true);
      expect(getDrawerVoiceState().pillText).toBe('Active');
    });

    // And toggling OFF from Settings Drawer cleanly removes floating panel and updates storage
    const sw2 = shadow?.querySelector<HTMLInputElement>('input[aria-label="Toggle Voice Chat"]');
    sw2!.checked = false;
    sw2!.dispatchEvent(new Event('change', { bubbles: true }));

    await vi.waitFor(async () => {
      const stored = await storage.get<Record<string, boolean>>(STORAGE_KEYS.ENABLED_MAP, {});
      expect(stored['voice-chat']).toBe(false);
      expect(manager.isEnabled('voice-chat')).toBe(false);
      expect(getDrawerVoiceState().hasFloatingPanel).toBe(false);
      expect(getDrawerVoiceState().pillText).toBe('Off');
    });

    drawer.dispose();
    await manager.disposeAll();
    document.getElementById('aispp-shadow-host')?.remove();
  });
});
