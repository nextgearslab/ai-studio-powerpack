import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  aistudioAdapter,
  getSystemInstructionsInput,
  setSystemInstructionsValue,
} from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import {
  STORAGE_KEYS,
  type MainBridgeClient,
  type PillBadgeOptions,
  type QuickActionDef,
  type ShadowUiHost,
} from '../../src/core/types';
import { plugin as configSavePlugin } from '../../src/plugins/config-save';
import {
  DEFAULT_PRESET_STORE,
  PRESETS_DATA_KEY,
  deletePreset,
  getDefaultPreset,
  resolvePresetToApply,
  setAutoApplyDefaultPreset,
  setDefaultPreset,
  upsertPreset,
  type SystemInstructionPresetStore,
} from '../../src/plugins/config-save/presets';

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
  const pillBadges = new Map<string, PillBadgeOptions>();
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
    setPillBadge: vi.fn((id: string, badge: PillBadgeOptions | null) => {
      if (!badge) pillBadges.delete(id);
      else pillBadges.set(id, badge);
    }),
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

  return { ui, quickActions, pillBadges, dialogs, toasts };
}

describe('config-save System Instruction Presets pure logic', () => {
  it('supports create, update, duplicate-name rejection, empty-name validation, default lookup, and delete', () => {
    let store: SystemInstructionPresetStore = { ...DEFAULT_PRESET_STORE, presets: [] };

    // Rejects empty name and empty content
    expect(upsertPreset(store, { name: '   ', content: 'Be concise.' })).toMatchObject({ ok: false });
    expect(upsertPreset(store, { name: 'Concise', content: '   ' })).toMatchObject({ ok: false });

    // Create first preset
    const created1 = upsertPreset(
      store,
      { name: 'Strict Reviewer', content: 'Review code carefully for edge cases.' },
      1000
    );
    expect(created1.ok).toBe(true);
    if (!created1.ok) return;
    store = created1.store;
    expect(store.presets).toHaveLength(1);

    // Reject duplicate name (case-insensitive)
    const dup = upsertPreset(
      store,
      { name: 'strict reviewer', content: 'Duplicate content.' },
      1500
    );
    expect(dup.ok).toBe(false);

    // Create second preset
    const created2 = upsertPreset(
      store,
      { name: 'Architecture Advisor', content: 'Explain tradeoffs clearly.' },
      2000
    );
    expect(created2.ok).toBe(true);
    if (!created2.ok) return;
    store = created2.store;
    expect(store.presets).toHaveLength(2);

    // Edit existing preset by ID (same name allowed for self)
    const edited = upsertPreset(
      store,
      {
        id: created1.preset.id,
        name: 'Strict Reviewer',
        content: 'Updated strict reviewer instructions.',
      },
      3000
    );
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    store = edited.store;
    expect(store.presets.find((p) => p.id === created1.preset.id)?.content).toBe(
      'Updated strict reviewer instructions.'
    );

    // Set default preset & verify lookup
    store = setDefaultPreset(store, created1.preset.id);
    expect(getDefaultPreset(store)?.id).toBe(created1.preset.id);

    // Deleting the default preset clears defaultPresetId
    store = deletePreset(store, created1.preset.id);
    expect(store.presets).toHaveLength(1);
    expect(store.defaultPresetId).toBeNull();
    expect(getDefaultPreset(store)).toBeNull();
  });

  it('autoApplyDefaultPreset resolves ONLY on new_chat when enabled and refuses to overwrite non-empty instructions', () => {
    const res = upsertPreset(
      { ...DEFAULT_PRESET_STORE, presets: [] },
      { name: 'Default Helper', content: 'Always respond with concise bullet points.' },
      1000
    );
    if (!res.ok) throw new Error('expected preset creation to succeed');

    let store = setDefaultPreset(res.store, res.preset.id);

    // OFF by default -> never auto-applies
    expect(store.autoApplyDefaultPreset).toBe(false);
    expect(
      resolvePresetToApply(store, { forAutoApply: true, isNewChat: true, currentValue: '' })
    ).toBeNull();

    // Enable auto-apply
    store = setAutoApplyDefaultPreset(store, true);

    // Not on /prompts/new_chat -> does not auto-apply
    expect(
      resolvePresetToApply(store, { forAutoApply: true, isNewChat: false, currentValue: '' })
    ).toBeNull();

    // Non-empty existing system instructions -> REFUSES to overwrite
    expect(
      resolvePresetToApply(store, {
        forAutoApply: true,
        isNewChat: true,
        currentValue: 'User already typed custom instructions.',
      })
    ).toBeNull();

    // Empty or whitespace-only on new_chat -> resolves default preset cleanly
    expect(
      resolvePresetToApply(store, { forAutoApply: true, isNewChat: true, currentValue: '   ' })?.id
    ).toBe(res.preset.id);
    expect(
      resolvePresetToApply(store, { forAutoApply: true, isNewChat: true, currentValue: null })?.id
    ).toBe(res.preset.id);
  });
});

describe('System Instructions adapter & config-save plugin integration', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/');
    vi.useRealTimers();
  });

  it('expands collapsed System Instructions only when explicitly applying and fires Angular-safe input/change events', async () => {
    const toggleBtn = document.createElement('button');
    toggleBtn.setAttribute('aria-label', 'System Instructions');
    toggleBtn.textContent = 'System Instructions';

    const container = document.createElement('ms-system-instructions');
    container.appendChild(toggleBtn);
    document.body.appendChild(container);

    // Passive lookup does NOT click toggle
    expect(getSystemInstructionsInput(document)).toBeNull();

    const inputSpy = vi.fn();
    const changeSpy = vi.fn();
    toggleBtn.addEventListener('click', () => {
      const ta = document.createElement('textarea');
      ta.setAttribute('aria-label', 'System Instructions');
      ta.addEventListener('input', inputSpy);
      ta.addEventListener('change', changeSpy);
      container.appendChild(ta);
    });

    const applied = await setSystemInstructionsValue('Respond in crisp structured markdown.', document);
    expect(applied).toBe(true);

    const ta = getSystemInstructionsInput(document);
    expect(ta).not.toBeNull();
    expect(ta?.value).toBe('Respond in crisp structured markdown.');
    expect(inputSpy).toHaveBeenCalledTimes(1);
    expect(changeSpy).toHaveBeenCalledTimes(1);

    // onlyIfEmpty refuses to overwrite non-empty textarea
    const blocked = await setSystemInstructionsValue('Should not overwrite', document, {
      onlyIfEmpty: true,
    });
    expect(blocked).toBe(false);
    expect(ta?.value).toBe('Respond in crisp structured markdown.');
  });

  it('surfaces presets in Alt+K & pill badge, auto-applies on empty new_chat, refuses to overwrite non-empty text, and cleans up on dispose', async () => {
    vi.useFakeTimers();
    window.history.replaceState({}, '', '/prompts/new_chat');

    const container = document.createElement('ms-system-instructions');
    const ta = document.createElement('textarea');
    ta.setAttribute('aria-label', 'System Instructions');
    ta.value = 'Already typed by user';
    container.appendChild(ta);
    document.body.appendChild(container);

    const presetStore: SystemInstructionPresetStore = {
      presets: [
        {
          id: 'preset-concise',
          name: 'Concise Expert',
          content: 'Be direct and structured.',
          updatedAt: 1000,
        },
      ],
      defaultPresetId: 'preset-concise',
      autoApplyDefaultPreset: true,
    };

    const storage = new StorageManager(
      createMemoryBackend({
        [STORAGE_KEYS.dataKey('config-save', PRESETS_DATA_KEY)]: presetStore,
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

    manager.register(configSavePlugin);
    await manager.boot();

    // Quick action, dynamic Alt+K preset command, and subtle quick-picker pill chip registered
    expect(uiHarness.quickActions.get('config-save:system-instruction-presets')?.label).toBe(
      'System Instruction Presets'
    );
    const paletteItem = uiHarness.quickActions.get('config-save:sys-preset:preset-concise');
    expect(paletteItem?.label).toBe('System Prompt: Concise Expert');
    expect(paletteItem?.paletteOnly).toBe(true);
    expect(uiHarness.pillBadges.get('config-save:sys-presets')?.text).toBe('📝 Presets');

    // Auto-apply timer fires after 600ms -> MUST NOT overwrite non-empty user text!
    await vi.advanceTimersByTimeAsync(700);
    expect(ta.value).toBe('Already typed by user');

    // Explicitly invoking the Alt+K preset command applies it immediately
    await paletteItem?.onClick();
    expect(ta.value).toBe('Be direct and structured.');

    // Disposing removes quick actions, pill badge, and dialog
    await manager.setEnabled('config-save', false);
    expect(uiHarness.quickActions.size).toBe(0);
    expect(uiHarness.pillBadges.size).toBe(0);

    await manager.disposeAll();
  });
});
