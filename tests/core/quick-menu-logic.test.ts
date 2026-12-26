import { afterEach, describe, expect, it, vi } from 'vitest';
import { aistudioAdapter } from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import {
  STORAGE_KEYS,
  type MainBridgeClient,
  type QuickActionDef,
  type QuickMenuPrefs,
} from '../../src/core/types';
import { CommandPalette } from '../../src/core/ui/command-palette';
import {
  COMMAND_PALETTE_ACTION_ID,
  buildCustomizeMenuSections,
  buildQuickMenuModel,
  moveAction,
  normalizeQuickActionLabel,
  normalizeQuickMenuPrefs,
  resetQuickMenuPrefs,
  toggleHideAction,
  togglePinAction,
} from '../../src/core/ui/quick-menu-logic';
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
        changes[k] = { oldValue: store.get(k), newValue: structuredClone(v) };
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

function makeAction(
  partial: Partial<QuickActionDef> & Pick<QuickActionDef, 'id' | 'label'>
): QuickActionDef {
  return {
    onClick: vi.fn(),
    ...partial,
  };
}

const SAMPLE_ACTIONS: QuickActionDef[] = [
  makeAction({ id: 'real-links:pins', label: 'Pinned Chats', icon: '📌', group: 'navigation' }),
  makeAction({ id: 'real-links:pin-cur', label: 'Pin Current Chat', icon: '📌', group: 'navigation' }),
  makeAction({
    id: 'turn-navigator:open',
    label: 'Turn Navigator (Alt+J)',
    icon: '🧭',
    shortcut: 'Alt+J',
    group: 'navigation',
  }),
  makeAction({
    id: 'handoff-workflow:continue',
    label: 'Continue in New Chat',
    icon: '↪',
    group: 'workflow',
  }),
  makeAction({
    id: 'config-save:presets',
    label: 'System Instruction Presets',
    icon: '📝',
    group: 'writing',
  }),
  makeAction({
    id: 'wide-chat:zen',
    label: 'Toggle Zen Mode (Alt+Z)',
    icon: '🧘',
    shortcut: 'Alt+Z',
    group: 'view',
  }),
  makeAction({
    id: 'read-aloud:latest',
    label: 'Read Latest Reply',
    icon: '🔊',
    shortcut: 'Alt+R',
    group: 'view',
  }),
  makeAction({ id: 'custom-plugin:tool', label: 'Future Tool' }),
  makeAction({
    id: 'real-links:jump-1',
    label: 'Jump: Saved Chat',
    paletteOnly: true,
    group: 'navigation',
  }),
];

const CMD_PALETTE_ACTION = makeAction({
  id: COMMAND_PALETTE_ACTION_ID,
  label: 'Command Palette (Alt+K)',
  icon: '⌘',
  shortcut: 'Alt+K',
});

describe('quick-menu-logic pure helpers', () => {
  it('groups actions semantically, omits empty groups, excludes paletteOnly items, and normalizes shortcut labels', () => {
    const model = buildQuickMenuModel(SAMPLE_ACTIONS, resetQuickMenuPrefs(), CMD_PALETTE_ACTION);

    expect(model.commandPalette?.label).toBe('Command Palette');
    expect(model.commandPalette?.shortcut).toBe('Alt+K');
    expect(model.pinned).toEqual([]);
    expect(model.hiddenCount).toBe(0);
    expect(model.sections.map((s) => [s.id, s.label])).toEqual([
      ['navigation', 'Chats & Navigation'],
      ['workflow', 'Handoff & Export'],
      ['writing', 'Prompts & Writing'],
      ['view', 'View & Audio'],
      ['other', 'Tools'],
    ]);

    const navItems = model.sections[0].items;
    expect(navItems.map((i) => i.id)).toEqual([
      'real-links:pins',
      'real-links:pin-cur',
      'turn-navigator:open',
    ]);
    // Duplicate inline shortcut text stripped cleanly
    expect(navItems[2].label).toBe('Turn Navigator');
    expect(navItems[2].shortcut).toBe('Alt+J');

    const viewItems = model.sections[3].items;
    expect(viewItems[0].label).toBe('Toggle Zen Mode');
    expect(viewItems[0].shortcut).toBe('Alt+Z');
    expect(viewItems[1].label).toBe('Read Latest Reply');
    expect(viewItems[1].shortcut).toBe('Alt+R');

    // paletteOnly item never appears in ⋮ popover sections
    const allIds = model.sections.flatMap((s) => s.items.map((i) => i.id));
    expect(allIds).not.toContain('real-links:jump-1');
  });

  it('omits empty groups when actions in those groups are absent or hidden', () => {
    const subset = [
      makeAction({ id: 'a1', label: 'Pinned Chats', group: 'navigation' }),
      makeAction({ id: 'a2', label: 'Toggle Zen Mode', group: 'view', shortcut: 'Alt+Z' }),
    ];

    const model = buildQuickMenuModel(subset, resetQuickMenuPrefs(), CMD_PALETTE_ACTION);
    expect(model.sections.map((s) => s.id)).toEqual(['navigation', 'view']);

    const hiddenPrefs = toggleHideAction(resetQuickMenuPrefs(), 'a1');
    const afterHide = buildQuickMenuModel(subset, hiddenPrefs, CMD_PALETTE_ACTION);
    expect(afterHide.sections.map((s) => s.id)).toEqual(['view']);
    expect(afterHide.hiddenCount).toBe(1);
  });

  it('pins and unpins actions in custom order and never hides or pins Command Palette', () => {
    let prefs: QuickMenuPrefs = resetQuickMenuPrefs();
    prefs = togglePinAction(prefs, 'wide-chat:zen');
    prefs = togglePinAction(prefs, 'handoff-workflow:continue');
    // Command Palette cannot be pinned/hidden
    prefs = togglePinAction(prefs, COMMAND_PALETTE_ACTION_ID);
    prefs = toggleHideAction(prefs, COMMAND_PALETTE_ACTION_ID);

    expect(prefs.pinnedIds).toEqual(['wide-chat:zen', 'handoff-workflow:continue']);
    expect(prefs.hiddenIds).toEqual([]);

    const model = buildQuickMenuModel(SAMPLE_ACTIONS, prefs, CMD_PALETTE_ACTION);
    expect(model.commandPalette?.id).toBe(COMMAND_PALETTE_ACTION_ID);
    expect(model.pinned.map((a) => a.id)).toEqual(['wide-chat:zen', 'handoff-workflow:continue']);
    // Pinned items are not duplicated inside their original sections
    const sectionIds = model.sections.flatMap((s) => s.items.map((i) => i.id));
    expect(sectionIds).not.toContain('wide-chat:zen');
    expect(sectionIds).not.toContain('handoff-workflow:continue');
    // Workflow section had only one item which is now pinned, so it is omitted
    expect(model.sections.some((s) => s.id === 'workflow')).toBe(false);

    // Unpinning returns item to its original section
    prefs = togglePinAction(prefs, 'handoff-workflow:continue');
    const afterUnpin = buildQuickMenuModel(SAMPLE_ACTIONS, prefs, CMD_PALETTE_ACTION);
    expect(afterUnpin.pinned.map((a) => a.id)).toEqual(['wide-chat:zen']);
    expect(afterUnpin.sections.some((s) => s.id === 'workflow')).toBe(true);
  });

  it('hides and unhides actions, unhides when pinned, and resets cleanly', () => {
    let prefs = toggleHideAction(resetQuickMenuPrefs(), 'real-links:pins');
    prefs = toggleHideAction(prefs, 'config-save:presets');

    const hiddenModel = buildQuickMenuModel(SAMPLE_ACTIONS, prefs, CMD_PALETTE_ACTION);
    expect(hiddenModel.hiddenCount).toBe(2);
    expect(hiddenModel.sections.some((s) => s.id === 'writing')).toBe(false);

    // Customize sections still include hidden actions so users can restore them
    const customSections = buildCustomizeMenuSections(SAMPLE_ACTIONS, prefs);
    const writingCustom = customSections.find((s) => s.id === 'writing');
    expect(writingCustom?.items[0].hidden).toBe(true);

    // Pinning a hidden action automatically makes it visible in Pinned
    prefs = togglePinAction(prefs, 'config-save:presets');
    expect(prefs.hiddenIds).not.toContain('config-save:presets');
    expect(prefs.pinnedIds).toContain('config-save:presets');

    // Unhiding restores visibility
    prefs = toggleHideAction(prefs, 'real-links:pins');
    expect(prefs.hiddenIds).toEqual([]);

    // Reset clears everything
    expect(resetQuickMenuPrefs()).toEqual({ pinnedIds: [], hiddenIds: [], customOrder: [] });
  });

  it('reorders items within Pinned and within semantic groups without disturbing other groups', () => {
    let prefs = resetQuickMenuPrefs();
    const navIds = ['real-links:pins', 'real-links:pin-cur', 'turn-navigator:open'];
    const viewIds = ['wide-chat:zen', 'read-aloud:latest'];

    // Move Turn Navigator up twice to top of navigation group
    prefs = moveAction(prefs, 'turn-navigator:open', 'up', navIds);
    expect(
      buildQuickMenuModel(SAMPLE_ACTIONS, prefs).sections[0].items.map((a) => a.id)
    ).toEqual(['real-links:pins', 'turn-navigator:open', 'real-links:pin-cur']);

    prefs = moveAction(prefs, 'turn-navigator:open', 'up', [
      'real-links:pins',
      'turn-navigator:open',
      'real-links:pin-cur',
    ]);
    expect(
      buildQuickMenuModel(SAMPLE_ACTIONS, prefs).sections[0].items.map((a) => a.id)
    ).toEqual(['turn-navigator:open', 'real-links:pins', 'real-links:pin-cur']);

    // Reorder view group independently
    prefs = moveAction(prefs, 'read-aloud:latest', 'up', viewIds);
    const model = buildQuickMenuModel(SAMPLE_ACTIONS, prefs);
    expect(model.sections.find((s) => s.id === 'navigation')?.items.map((a) => a.id)).toEqual([
      'turn-navigator:open',
      'real-links:pins',
      'real-links:pin-cur',
    ]);
    expect(model.sections.find((s) => s.id === 'view')?.items.map((a) => a.id)).toEqual([
      'read-aloud:latest',
      'wide-chat:zen',
    ]);

    // Reorder pinned items
    prefs = togglePinAction(prefs, 'wide-chat:zen');
    prefs = togglePinAction(prefs, 'read-aloud:latest');
    prefs = moveAction(prefs, 'read-aloud:latest', 'up', ['wide-chat:zen', 'read-aloud:latest']);
    expect(prefs.pinnedIds).toEqual(['read-aloud:latest', 'wide-chat:zen']);

    // Boundary no-op
    const unchanged = moveAction(prefs, 'read-aloud:latest', 'up', [
      'read-aloud:latest',
      'wide-chat:zen',
    ]);
    expect(unchanged.pinnedIds).toEqual(['read-aloud:latest', 'wide-chat:zen']);
  });

  it('normalizes shortcut suffixes and defensive prefs input', () => {
    expect(normalizeQuickActionLabel('Turn Navigator (Alt+J)', 'Alt+J')).toBe('Turn Navigator');
    expect(normalizeQuickActionLabel('Toggle Zen Mode (alt+z)', 'Alt+Z')).toBe('Toggle Zen Mode');
    expect(normalizeQuickActionLabel('Read Latest Reply', 'Alt+R')).toBe('Read Latest Reply');
    expect(
      normalizeQuickMenuPrefs({
        pinnedIds: ['a', 'a', COMMAND_PALETTE_ACTION_ID, 42],
        hiddenIds: [COMMAND_PALETTE_ACTION_ID, 'b'],
        customOrder: ['c', '', 'c'],
      })
    ).toEqual({
      pinnedIds: ['a'],
      hiddenIds: ['b'],
      customOrder: ['c'],
    });
  });
});

describe('ShadowHostManager organized quick menu & inline customizer', () => {
  afterEach(() => {
    document.getElementById('aispp-shadow-host')?.remove();
    document.body.innerHTML = '';
  });

  it('persists pin/hide/reorder customization under aispp:ui:quickMenuPrefs while keeping hidden actions searchable in Alt+K', async () => {
    const backend = createMemoryBackend();
    const storage = new StorageManager(backend);
    const bus = new EventBus();
    const ui = new ShadowHostManager(storage);
    const mockBridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    await ui.mount();
    const palette = new CommandPalette({ manager, ui });
    palette.mount();

    ui.registerQuickAction({
      id: 'real-links:pins',
      label: 'Pinned Chats',
      icon: '📌',
      group: 'navigation',
      onClick: vi.fn(),
    });
    ui.registerQuickAction({
      id: 'wide-chat:zen',
      label: 'Toggle Zen Mode',
      icon: '🧘',
      shortcut: 'Alt+Z',
      group: 'view',
      onClick: vi.fn(),
    });

    const shadow = document.getElementById('aispp-shadow-host')?.shadowRoot;
    const quickBtn = shadow?.querySelector<HTMLButtonElement>('.aispp-quick-btn');
    const quickMenu = shadow?.querySelector<HTMLDivElement>('.aispp-quick-menu');
    expect(quickBtn).toBeTruthy();
    expect(quickMenu).toBeTruthy();

    // Open menu
    quickBtn?.click();
    expect(quickMenu?.hidden).toBe(false);

    // Section headers present
    const sectionLabels = Array.from(
      quickMenu?.querySelectorAll('.aispp-quick-section-label') ?? []
    ).map((el) => el.textContent);
    expect(sectionLabels).toEqual(['Chats & Navigation', 'View & Audio']);

    // Switch to Customize Mode inline without closing popover
    const customizeBtn = Array.from(
      quickMenu?.querySelectorAll<HTMLButtonElement>('.aispp-quick-footer-btn') ?? []
    ).find((b) => b.textContent?.includes('Customize'));
    customizeBtn?.click();
    expect(quickMenu?.hidden).toBe(false);
    expect(quickMenu?.textContent).toContain('Hidden items remain available in Alt+K Command Palette.');

    // Hide Pinned Chats & Pin Toggle Zen Mode
    const hidePinsBtn = quickMenu?.querySelector<HTMLButtonElement>(
      'button[aria-label="Hide Pinned Chats"]'
    );
    hidePinsBtn?.click();

    const pinZenBtn = quickMenu?.querySelector<HTMLButtonElement>(
      'button[aria-label="Pin Toggle Zen Mode"]'
    );
    pinZenBtn?.click();

    // Click Done to return to normal view
    const doneBtn = Array.from(
      quickMenu?.querySelectorAll<HTMLButtonElement>('.aispp-quick-footer-btn') ?? []
    ).find((b) => b.textContent === 'Done');
    doneBtn?.click();

    expect(quickMenu?.hidden).toBe(false);
    expect(quickMenu?.textContent).toContain('Pinned');
    expect(quickMenu?.textContent).toContain('1 hidden');
    const menuItems = Array.from(
      quickMenu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []
    ).map((el) => el.querySelector('.aispp-quick-item-label')?.textContent);
    expect(menuItems).toEqual(['Command Palette', 'Toggle Zen Mode']);

    // Persisted in storage under aispp:ui:quickMenuPrefs
    await vi.waitFor(async () => {
      const stored = await storage.get<QuickMenuPrefs | null>(STORAGE_KEYS.QUICK_MENU_PREFS, null);
      expect(stored).toEqual({
        pinnedIds: ['wide-chat:zen'],
        hiddenIds: ['real-links:pins'],
        customOrder: [],
      });
    });

    // Hidden item is STILL searchable in Alt+K Command Palette!
    palette.open();
    const cmdLabels = Array.from(shadow?.querySelectorAll('[role="option"]') ?? []).map(
      (el) => el.textContent ?? ''
    );
    expect(cmdLabels.some((t) => t.includes('Pinned Chats'))).toBe(true);

    palette.dispose();
    storage.dispose();
  });
});
