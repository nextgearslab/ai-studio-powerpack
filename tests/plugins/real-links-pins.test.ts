import { afterEach, describe, expect, it, vi } from 'vitest';
import { aistudioAdapter } from '../../src/adapters/aistudio';
import { SIDEBAR_PINS_CSS } from '../../src/adapters/aistudio/actions';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import {
  STORAGE_KEYS,
  type LineageTogglePopoverEvent,
  type MainBridgeClient,
  type QuickActionDef,
  type ShadowUiHost,
} from '../../src/core/types';
import { plugin as handoffWorkflowPlugin } from '../../src/plugins/handoff-workflow';
import {
  computeChainPopoverPosition,
  UNIFIED_CHAIN_POPOVER_PANEL_ID,
} from '../../src/plugins/handoff-workflow/chain-popover';
import {
  addLineageLink,
  createEmptyLineageStore,
  setNodeNote,
  type LineageStore,
} from '../../src/plugins/handoff-workflow/lineage';
import { plugin as realLinksPlugin } from '../../src/plugins/real-links';
import {
  PINS_DATA_KEY,
  findMatchingPinForChat,
  getPinDisplayLabel,
  getStepNumberInResolvedPin,
  isPinActiveForChat,
  movePinByDelta,
  normalizePinnedChats,
  renamePin,
  reorderPin,
  resolvePinTarget,
  setPinFollowLineage,
  sortPins,
  syncPinTitle,
  togglePin,
  type PinnedChat,
} from '../../src/plugins/real-links/pins';
import type { ChatStatsMap } from '../../src/plugins/handoff-workflow/chat-stats';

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
  const floatingPanels = new Map<string, HTMLElement>();
  const toasts: string[] = [];

  const ui: ShadowUiHost = {
    toast: vi.fn((msg: string) => {
      toasts.push(msg);
    }),
    mountFloatingPanel: vi.fn((id: string, el: HTMLElement) => {
      const prev = floatingPanels.get(id);
      if (prev && prev !== el) prev.remove();
      floatingPanels.set(id, el);
      if (!el.isConnected) {
        document.body.appendChild(el);
      }
    }),
    unmountFloatingPanel: vi.fn((id: string) => {
      const prev = floatingPanels.get(id);
      if (prev) prev.remove();
      floatingPanels.delete(id);
    }),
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
      if (!el.isConnected) {
        document.body.appendChild(el);
      }
    }),
    unmountDialog: vi.fn((id: string) => {
      const prev = dialogs.get(id);
      if (prev) prev.remove();
      dialogs.delete(id);
    }),
    addStyleSheet: vi.fn(),
    removeStyleSheet: vi.fn(),
    openSettingsDrawer: vi.fn(),
    closeSettingsDrawer: vi.fn(),
    resetLauncherPosition: vi.fn(async () => {}),
    isOwnNode: () => false,
  };

  return { ui, quickActions, dialogs, floatingPanels, toasts };
}

function createExpandedSidebarDom(chatTitle = 'Project Alpha'): HTMLElement {
  const nav = document.createElement('nav');
  vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 240,
    height: 700,
    right: 240,
    bottom: 700,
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
  titleInput.value = chatTitle;
  header.appendChild(titleInput);
  document.body.append(nav, header);
  return nav;
}

function buildThreeStepLineage(): LineageStore {
  let store = createEmptyLineageStore();
  store = addLineageLink(store, {
    fromId: 'prompt_alpha_01',
    toId: 'prompt_alpha_02',
    fromTitle: '[TRANSFERRED] Project Alpha',
    toTitle: '[TRANSFERRED] Project Alpha Phase 2',
    createdAt: 2000,
  }).store;
  store = addLineageLink(store, {
    fromId: 'prompt_alpha_02',
    toId: 'prompt_alpha_03',
    fromTitle: '[TRANSFERRED] Project Alpha Phase 2',
    toTitle: '[TRANSFERRED] Project Alpha Latest',
    createdAt: 3000,
  }).store;
  return store;
}

describe('real-links lineage-first pinned chats pure helpers', () => {
  it('defaults followLineage to true for new and legacy pins and strips transfer prefixes', () => {
    const first = togglePin(
      [],
      {
        id: 'prompt_alpha_01',
        title: '[TRANSFERRED] Project Alpha',
      },
      1000
    );

    expect(first.pinned).toBe(true);
    expect(first.pins).toHaveLength(1);
    expect(first.pins[0]).toEqual({
      id: 'prompt_alpha_01',
      title: 'Project Alpha',
      pinnedAt: 1000,
      followLineage: true,
    });

    // Legacy record missing followLineage defaults to true
    const normalizedLegacy = normalizePinnedChats([
      { id: 'prompt_beta_01', title: 'Project Beta', pinnedAt: 1500 },
    ]);
    expect(normalizedLegacy[0].followLineage).toBe(true);

    const second = togglePin(first.pins, { id: 'prompt_beta_02', title: 'Project Beta' }, 2000);
    expect(second.pinned).toBe(true);
    expect(second.pins.map((p) => p.id)).toEqual(['prompt_beta_02', 'prompt_alpha_01']);

    const unpinned = togglePin(second.pins, { id: 'prompt_alpha_01' });
    expect(unpinned.pinned).toBe(false);
    expect(unpinned.pins.map((p) => p.id)).toEqual(['prompt_beta_02']);

    // Empty ID is a safe no-op
    const empty = togglePin(unpinned.pins, { id: '   ' });
    expect(empty.pinned).toBe(false);
    expect(empty.pins).toHaveLength(1);
  });

  it('renames pins with custom labels and clears customLabel when blank', () => {
    const base: PinnedChat[] = [
      { id: 'prompt_alpha_01', title: 'Project Alpha', pinnedAt: 1000, followLineage: true },
    ];

    const renamed = renamePin(base, 'prompt_alpha_01', '  Alpha Workspace  ');
    expect(renamed[0].customLabel).toBe('Alpha Workspace');
    expect(renamed[0].title).toBe('Project Alpha');

    const cleared = renamePin(renamed, 'prompt_alpha_01', '   ');
    expect(cleared[0].customLabel).toBeUndefined();
    expect(cleared[0].title).toBe('Project Alpha');
  });

  it('auto-syncs real titles while ignoring placeholder titles and preserving customLabel', () => {
    const base: PinnedChat[] = [
      {
        id: 'prompt_alpha_01',
        title: 'prompt_alpha_01',
        pinnedAt: 1000,
        followLineage: true,
        customLabel: 'Alpha Shortcut',
      },
    ];

    expect(syncPinTitle(base, 'prompt_alpha_01', 'Untitled prompt').changed).toBe(false);
    expect(syncPinTitle(base, 'prompt_alpha_01', 'Google AI Studio').changed).toBe(false);
    expect(syncPinTitle(base, 'prompt_alpha_01', 'prompt_alpha_01').changed).toBe(false);

    const synced = syncPinTitle(base, 'prompt_alpha_01', 'Project Alpha Real');
    expect(synced.changed).toBe(true);
    expect(synced.pins[0].title).toBe('Project Alpha Real');
    expect(synced.pins[0].customLabel).toBe('Alpha Shortcut');
  });

  it('resolves multi-hop, middle-pinned, branched, followLineage: false, and cyclic lineage targets cleanly', () => {
    const pin: PinnedChat = {
      id: 'prompt_alpha_01',
      title: 'Project Alpha',
      pinnedAt: 1000,
      followLineage: true,
    };

    // 1. No lineage store -> standalone fallback with full metadata
    const noLineage = resolvePinTarget(pin, null);
    expect(noLineage).toMatchObject({
      targetId: 'prompt_alpha_01',
      targetTitle: 'Project Alpha',
      originalId: 'prompt_alpha_01',
      movedToChild: false,
      inLineage: false,
      rootId: null,
      latestPromptId: 'prompt_alpha_01',
      chainLength: 1,
      pinStepNumber: 1,
      targetStepNumber: 1,
      chainPromptIds: ['prompt_alpha_01'],
      followLineage: true,
    });

    // 2. Multi-hop linear chain: #1 -> #2 -> #3
    const linear = buildThreeStepLineage();
    const linearResolved = resolvePinTarget(pin, linear);
    expect(linearResolved).toMatchObject({
      targetId: 'prompt_alpha_03',
      targetTitle: 'Project Alpha Latest',
      originalId: 'prompt_alpha_01',
      movedToChild: true,
      depthLabel: '3/3',
      inLineage: true,
      rootId: 'prompt_alpha_01',
      latestPromptId: 'prompt_alpha_03',
      chainLength: 3,
      pinStepNumber: 1,
      targetStepNumber: 3,
      chainPromptIds: ['prompt_alpha_01', 'prompt_alpha_02', 'prompt_alpha_03'],
      followLineage: true,
    });

    // Pinning middle node (#2) also resolves to #3
    const midPin: PinnedChat = {
      id: 'prompt_alpha_02',
      title: 'Project Alpha Phase 2',
      pinnedAt: 1500,
      followLineage: true,
    };
    const midResolved = resolvePinTarget(midPin, linear);
    expect(midResolved.targetId).toBe('prompt_alpha_03');
    expect(midResolved.pinStepNumber).toBe(2);
    expect(midResolved.targetStepNumber).toBe(3);
    expect(midResolved.chainLength).toBe(3);

    // 3. Branched chain: root -> branchA (ts 2000), root -> branchB (ts 4000)
    let branched = createEmptyLineageStore();
    branched = addLineageLink(branched, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_branch_a',
      fromTitle: 'Project Alpha',
      toTitle: 'Branch A',
      createdAt: 2000,
    }).store;
    branched = addLineageLink(branched, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_branch_b',
      fromTitle: 'Project Alpha',
      toTitle: 'Branch B Latest',
      createdAt: 4000,
    }).store;

    const branchedResolved = resolvePinTarget(pin, branched);
    expect(branchedResolved.targetId).toBe('prompt_branch_b');
    expect(branchedResolved.targetTitle).toBe('Branch B Latest');
    expect(branchedResolved.movedToChild).toBe(true);
    expect(branchedResolved.chainLength).toBe(3);

    // Pinning branchA walks full connected graph to resolve branchB as latest
    const branchAPin: PinnedChat = {
      id: 'prompt_branch_a',
      title: 'Branch A',
      pinnedAt: 2100,
      followLineage: true,
    };
    expect(resolvePinTarget(branchAPin, branched).targetId).toBe('prompt_branch_b');

    // 4. followLineage: false -> stays fixed to original pin while still exposing lineage metadata
    const disabledFollow = setPinFollowLineage([pin], 'prompt_alpha_01', false)[0];
    const noFollowResolved = resolvePinTarget(disabledFollow, linear);
    expect(noFollowResolved).toMatchObject({
      targetId: 'prompt_alpha_01',
      targetTitle: 'Project Alpha',
      originalId: 'prompt_alpha_01',
      movedToChild: false,
      inLineage: true,
      latestPromptId: 'prompt_alpha_03',
      latestTitle: 'Project Alpha Latest',
      chainLength: 3,
      pinStepNumber: 1,
      targetStepNumber: 1,
      followLineage: false,
    });

    // 5. Corrupted cyclic lineage -> terminates safely and falls back to original pin
    const cyclicStore: LineageStore = {
      version: 1,
      nodes: {
        prompt_alpha_01: { id: 'prompt_alpha_01', title: 'Project Alpha', createdAt: 1000, updatedAt: 1000 },
        prompt_cycle_02: { id: 'prompt_cycle_02', title: 'Cycle Node', createdAt: 2000, updatedAt: 2000 },
      },
      edges: [
        { id: 'e1', fromId: 'prompt_alpha_01', toId: 'prompt_cycle_02', createdAt: 2000 },
        { id: 'e2', fromId: 'prompt_cycle_02', toId: 'prompt_alpha_01', createdAt: 3000 },
      ],
    };

    const cyclicResolved = resolvePinTarget(pin, cyclicStore);
    expect(cyclicResolved.targetId).toBe('prompt_alpha_01');
    expect(cyclicResolved.movedToChild).toBe(false);
    expect(getPinDisplayLabel(pin, cyclicResolved)).toBe('Project Alpha');
  });

  it('dynamically displays latest clean title (stripping transfer prefix) unless customLabel is set', () => {
    const lineage = buildThreeStepLineage();
    const autoPin: PinnedChat = {
      id: 'prompt_alpha_01',
      title: '[TRANSFERRED] Project Alpha',
      pinnedAt: 1000,
      followLineage: true,
    };

    const resolvedAuto = resolvePinTarget(autoPin, lineage);
    expect(getPinDisplayLabel(autoPin, resolvedAuto)).toBe('Project Alpha Latest');

    // Manual custom rename is preserved across hops
    const renamedPin = renamePin([autoPin], 'prompt_alpha_01', 'Alpha Custom Label')[0];
    expect(getPinDisplayLabel(renamedPin, resolvedAuto)).toBe('Alpha Custom Label');

    // When latest title isn't cached yet (placeholder), falls back cleanly to original clean title
    let uncached = createEmptyLineageStore();
    uncached = addLineageLink(uncached, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: '[TRANSFERRED] Project Alpha',
      toTitle: 'Untitled prompt',
      createdAt: 2000,
    }).store;
    const resolvedUncached = resolvePinTarget(autoPin, uncached);
    expect(getPinDisplayLabel(autoPin, resolvedUncached)).toBe('Project Alpha');
  });

  it('deduplicates pins across an entire lineage and detects active chat across lineage members', () => {
    const lineage = buildThreeStepLineage();

    // Pin #1
    const step1 = togglePin(
      [],
      { id: 'prompt_alpha_01', title: 'Project Alpha', followLineage: true },
      1000,
      lineage
    );
    expect(step1.pinned).toBe(true);
    expect(step1.pins).toHaveLength(1);

    // Pinning #2 while #1 is already pinned (followLineage: true) unpins #1 instead of duplicating
    const step2 = togglePin(
      step1.pins,
      { id: 'prompt_alpha_02', title: 'Project Alpha Phase 2', followLineage: true },
      2000,
      lineage
    );
    expect(step2.pinned).toBe(false);
    expect(step2.pins).toHaveLength(0);
    expect(step2.matchedPinId).toBe('prompt_alpha_01');

    // findMatchingPinForChat matches #1, #2, and #3 to the single lineage pin
    expect(findMatchingPinForChat(step1.pins, 'prompt_alpha_03', lineage)?.id).toBe('prompt_alpha_01');
    expect(findMatchingPinForChat(step1.pins, 'prompt_other_99', lineage)).toBeNull();

    // Active-chat detection across lineage members
    const resolved = resolvePinTarget(step1.pins[0], lineage);
    expect(isPinActiveForChat(step1.pins[0], resolved, 'prompt_alpha_03')).toBe(true);
    expect(isPinActiveForChat(step1.pins[0], resolved, 'prompt_alpha_02')).toBe(true);
    expect(isPinActiveForChat(step1.pins[0], resolved, 'prompt_alpha_01')).toBe(true);
    expect(isPinActiveForChat(step1.pins[0], resolved, 'prompt_other_99')).toBe(false);
    expect(getStepNumberInResolvedPin(resolved, 'prompt_alpha_02')).toBe(2);

    // Fixed pin (followLineage: false) is only active on its exact pinned chat
    const fixedPin = setPinFollowLineage(step1.pins, 'prompt_alpha_01', false)[0];
    const resolvedFixed = resolvePinTarget(fixedPin, lineage);
    expect(isPinActiveForChat(fixedPin, resolvedFixed, 'prompt_alpha_01')).toBe(true);
    expect(isPinActiveForChat(fixedPin, resolvedFixed, 'prompt_alpha_03')).toBe(false);
  });

  it('clamps right-side and bottom-side chain popover positions cleanly within viewport bounds', () => {
    // Right-side placement with room on right
    const rightNormal = computeChainPopoverPosition(
      { top: 120, left: 20, right: 200, bottom: 144, width: 180, height: 24 },
      { width: 360, height: 300 },
      { width: 1280, height: 800 },
      'right'
    );
    expect(rightNormal).toEqual({ left: 208, top: 110 });

    // Right-side near bottom edge clamps top so popover never overflows vertically
    const rightBottomClamped = computeChainPopoverPosition(
      { top: 680, left: 20, right: 200, bottom: 704, width: 180, height: 24 },
      { width: 360, height: 320 },
      { width: 1280, height: 760 },
      'right'
    );
    expect(rightBottomClamped.left).toBe(208);
    expect(rightBottomClamped.top).toBe(430);

    // Narrow viewport clamps right-side cleanly inside viewport width
    const narrowViewport = computeChainPopoverPosition(
      { top: 100, left: 20, right: 220, bottom: 124, width: 200, height: 24 },
      { width: 360, height: 280 },
      { width: 420, height: 600 },
      'right'
    );
    expect(narrowViewport.left).toBe(50);
    expect(narrowViewport.left + 360).toBeLessThanOrEqual(420);
  });

  it('moves pins up and down safely via movePinByDelta with boundary clamping and unknown ID no-op', () => {
    const pins: PinnedChat[] = [
      { id: 'prompt_alpha_01', title: 'Project Alpha', pinnedAt: 1000, followLineage: true },
      { id: 'prompt_beta_01', title: 'Project Beta', pinnedAt: 2000, followLineage: true },
      { id: 'prompt_gamma_01', title: 'Project Gamma', pinnedAt: 3000, followLineage: true },
    ];

    // Move middle up & down
    expect(movePinByDelta(pins, 'prompt_beta_01', -1).map((p) => p.id)).toEqual([
      'prompt_beta_01',
      'prompt_alpha_01',
      'prompt_gamma_01',
    ]);
    expect(movePinByDelta(pins, 'prompt_beta_01', 1).map((p) => p.id)).toEqual([
      'prompt_alpha_01',
      'prompt_gamma_01',
      'prompt_beta_01',
    ]);

    // Clamping at top and bottom bounds -> no-op
    expect(movePinByDelta(pins, 'prompt_alpha_01', -1).map((p) => p.id)).toEqual([
      'prompt_alpha_01',
      'prompt_beta_01',
      'prompt_gamma_01',
    ]);
    expect(movePinByDelta(pins, 'prompt_gamma_01', 1).map((p) => p.id)).toEqual([
      'prompt_alpha_01',
      'prompt_beta_01',
      'prompt_gamma_01',
    ]);

    // Unknown ID -> no-op without mutating original array
    expect(movePinByDelta(pins, 'prompt_missing_99', 1).map((p) => p.id)).toEqual([
      'prompt_alpha_01',
      'prompt_beta_01',
      'prompt_gamma_01',
    ]);
    expect(pins.map((p) => p.id)).toEqual([
      'prompt_alpha_01',
      'prompt_beta_01',
      'prompt_gamma_01',
    ]);
  });

  it('reorders pins cleanly via reorderPin (before/after, moving earlier or later, same-item no-op)', () => {
    const pins: PinnedChat[] = [
      { id: 'prompt_alpha_01', title: 'Project Alpha', pinnedAt: 1000, followLineage: true },
      { id: 'prompt_beta_01', title: 'Project Beta', pinnedAt: 2000, followLineage: true },
      { id: 'prompt_gamma_01', title: 'Project Gamma', pinnedAt: 3000, followLineage: true },
      { id: 'prompt_delta_01', title: 'Project Delta', pinnedAt: 4000, followLineage: true },
    ];

    // Move earlier item later (before & after)
    expect(reorderPin(pins, 'prompt_alpha_01', 'prompt_gamma_01', 'before').map((p) => p.id)).toEqual([
      'prompt_beta_01',
      'prompt_alpha_01',
      'prompt_gamma_01',
      'prompt_delta_01',
    ]);
    expect(reorderPin(pins, 'prompt_alpha_01', 'prompt_gamma_01', 'after').map((p) => p.id)).toEqual([
      'prompt_beta_01',
      'prompt_gamma_01',
      'prompt_alpha_01',
      'prompt_delta_01',
    ]);

    // Move later item earlier (before & after)
    expect(reorderPin(pins, 'prompt_delta_01', 'prompt_beta_01', 'before').map((p) => p.id)).toEqual([
      'prompt_alpha_01',
      'prompt_delta_01',
      'prompt_beta_01',
      'prompt_gamma_01',
    ]);
    expect(reorderPin(pins, 'prompt_delta_01', 'prompt_beta_01', 'after').map((p) => p.id)).toEqual([
      'prompt_alpha_01',
      'prompt_beta_01',
      'prompt_delta_01',
      'prompt_gamma_01',
    ]);

    // Same-item or missing ID -> safe no-op
    expect(reorderPin(pins, 'prompt_beta_01', 'prompt_beta_01', 'before').map((p) => p.id)).toEqual([
      'prompt_alpha_01',
      'prompt_beta_01',
      'prompt_gamma_01',
      'prompt_delta_01',
    ]);
    expect(reorderPin(pins, 'prompt_missing_99', 'prompt_beta_01', 'after')).toHaveLength(4);
  });

  it('sorts pins by recent activity, title A-Z / Z-A (respecting custom labels and lineage titles), and chain size', () => {
    // Lineage A: 3 chats, latest title "Zeta Latest", updatedAt 3000, chatStats.lastActiveAt 9000
    let lineage = buildThreeStepLineage();
    lineage = {
      ...lineage,
      nodes: {
        ...lineage.nodes,
        prompt_alpha_03: {
          ...lineage.nodes.prompt_alpha_03,
          title: 'Zeta Latest',
          updatedAt: 3000,
        },
      },
    };
    // Lineage B: 2 chats, latest title "Beta Continued", updatedAt 7000
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_beta_01',
      toId: 'prompt_beta_02',
      fromTitle: 'Project Beta',
      toTitle: 'Beta Continued',
      createdAt: 7000,
    }).store;

    const chatStats: ChatStatsMap = {
      prompt_alpha_03: {
        promptId: 'prompt_alpha_03',
        firstSeenAt: 2000,
        lastActiveAt: 9000,
        activeDurationMs: 60_000,
        turns: 5,
        peakContextTokens: 12_000,
        totalTokens: 25_000,
        totalInputTokens: 20_000,
        totalOutputTokens: 5_000,
        totalThinkingTokens: 0,
        estimatedCostUsd: 0.1,
        modelsUsed: ['gemini-4-neon'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
    };

    const pins: PinnedChat[] = [
      // Standalone with customLabel "Alpha Custom", pinnedAt 5000 (fallback recency)
      {
        id: 'prompt_solo_01',
        title: 'Omega Raw Title',
        customLabel: 'Alpha Custom',
        pinnedAt: 5000,
        followLineage: true,
      },
      // 2-chat chain -> display title "Beta Continued", activity 7000
      {
        id: 'prompt_beta_01',
        title: 'Project Beta',
        pinnedAt: 1000,
        followLineage: true,
      },
      // 3-chat chain -> display title "Zeta Latest", chatStats.lastActiveAt 9000
      {
        id: 'prompt_alpha_01',
        title: 'Project Alpha',
        pinnedAt: 500,
        followLineage: true,
      },
    ];

    const ctx = { lineageStore: lineage, chatStats };

    // 1. Recent: alpha (9000 via chatStats on latest) > beta (7000 via lineage) > solo (5000 via pinnedAt)
    expect(sortPins(pins, 'recent', ctx).map((p) => p.id)).toEqual([
      'prompt_alpha_01',
      'prompt_beta_01',
      'prompt_solo_01',
    ]);

    // 2. Title A -> Z: "Alpha Custom" (customLabel) < "Beta Continued" (lineage latest) < "Zeta Latest" (lineage latest)
    expect(sortPins(pins, 'title-asc', ctx).map((p) => p.id)).toEqual([
      'prompt_solo_01',
      'prompt_beta_01',
      'prompt_alpha_01',
    ]);

    // 3. Title Z -> A
    expect(sortPins(pins, 'title-desc', ctx).map((p) => p.id)).toEqual([
      'prompt_alpha_01',
      'prompt_beta_01',
      'prompt_solo_01',
    ]);

    // 4. Chain size: 3 chats (alpha) > 2 chats (beta) > 1 chat (solo)
    expect(sortPins(pins, 'chain-size', ctx).map((p) => p.id)).toEqual([
      'prompt_alpha_01',
      'prompt_beta_01',
      'prompt_solo_01',
    ]);
  });
});

describe('real-links sidebar glow-up, live reactivity, and 1-click lineage popover integration', () => {
  afterEach(() => {
    document.body.textContent = '';
    document.querySelectorAll('style[data-aispp-sidebar-pins-style="1"]').forEach((s) => s.remove());
    window.history.replaceState({}, '', '/');
  });

  it('enforces sidebar CSS readability contract (no blue links, 2-line clamp, borderless section, scrollbar)', () => {
    expect(SIDEBAR_PINS_CSS).toContain('color: #e3e3e3 !important');
    expect(SIDEBAR_PINS_CSS).toContain('color: #ffffff !important');
    expect(SIDEBAR_PINS_CSS).toContain('-webkit-line-clamp: 2');
    expect(SIDEBAR_PINS_CSS).toContain('border-bottom: 1px solid rgba(255, 255, 255, 0.08)');
    expect(SIDEBAR_PINS_CSS).toContain('scrollbar-width: thin');
    expect(SIDEBAR_PINS_CSS).not.toContain('border: 1px solid rgba(255, 255, 255, 0.08)');
  });

  it('renders native-styled sidebar pins with SVG icon, sibling lineage pill, live reactivity on lineage updates, and clean dispose', async () => {
    window.history.replaceState({}, '', '/prompts/prompt_alpha_01');
    const nav = createExpandedSidebarDom('Project Alpha');

    // Start with 2-chat chain: prompt_alpha_01 -> prompt_alpha_02
    const initialLineage = addLineageLink(createEmptyLineageStore(), {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha',
      toTitle: 'Project Alpha Part 2',
      createdAt: 5000,
    }).store;

    const storage = new StorageManager(
      createMemoryBackend({
        [STORAGE_KEYS.dataKey('handoff-workflow', 'lineage')]: initialLineage,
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

    // Initially unpinned
    expect(uiHarness.quickActions.get('real-links:pin-current-chat')?.label).toBe('Pin Current Chat');

    // Pin current chat (#1) -> dynamically follows latest (#2)
    await uiHarness.quickActions.get('real-links:pin-current-chat')?.onClick();

    expect(uiHarness.quickActions.get('real-links:pin-current-chat')?.label).toBe('Unpin Current Chat');
    const jumpAction = uiHarness.quickActions.get('real-links:pin-jump:prompt_alpha_01');
    expect(jumpAction).toBeDefined();
    expect(jumpAction?.paletteOnly).toBe(true);
    expect(jumpAction?.label).toBe('Jump: Project Alpha Part 2 → Latest');

    // Sidebar DOM contract: SVG pin icon (no 📌 emoji), 2-line label, active highlight (viewing #1 in pinned lineage),
    // and separate sibling <button> pill showing `#1 of 2 ▾` (since viewing older chat #1 in chain)
    const section = nav.querySelector<HTMLElement>('section[data-aispp-sidebar-pins="1"]');
    expect(section).not.toBeNull();
    const rowItem = section!.querySelector<HTMLElement>('.aispp-sp-item');
    expect(rowItem?.classList.contains('is-active')).toBe(true);
    const pinLink = rowItem!.querySelector<HTMLAnchorElement>('a.aispp-sp-link');
    expect(pinLink).not.toBeNull();
    expect(pinLink!.getAttribute('href')).toBe('/prompts/prompt_alpha_02');
    expect(pinLink!.querySelector('svg.aispp-sp-icon')).not.toBeNull();
    expect(pinLink!.textContent).not.toContain('📌');
    expect(pinLink!.querySelector('.aispp-sp-label')?.textContent).toBe('Project Alpha Part 2');
    // Must NOT have hover × unpin button
    expect(rowItem!.querySelector('button[aria-label*="Unpin" i]')).toBeNull();

    const chainPillBtn = rowItem!.querySelector<HTMLButtonElement>('button.aispp-sp-chain-btn');
    expect(chainPillBtn).not.toBeNull();
    expect(pinLink!.contains(chainPillBtn!)).toBe(false); // Strictly sibling, never nested inside <a>!
    expect(chainPillBtn!.getAttribute('aria-haspopup')).toBe('dialog');
    expect(chainPillBtn!.getAttribute('aria-expanded')).toBe('false');
    expect(chainPillBtn!.textContent).toContain('#1 of 2 ▾');

    // LIVE REACTIVITY: simulate completing "Continue in New Chat" (#2 -> #3) in storage (no page reload!)
    const extendedLineage = addLineageLink(initialLineage, {
      fromId: 'prompt_alpha_02',
      toId: 'prompt_alpha_03',
      fromTitle: '[TRANSFERRED] Project Alpha Part 2',
      toTitle: 'Project Alpha Part 3',
      createdAt: 8000,
    }).store;
    await storage.set(STORAGE_KEYS.dataKey('handoff-workflow', 'lineage'), extendedLineage);

    // Sidebar link, title, pill, and Alt+K jump immediately update to #3
    const updatedLink = nav.querySelector<HTMLAnchorElement>('a.aispp-sp-link');
    expect(updatedLink?.getAttribute('href')).toBe('/prompts/prompt_alpha_03');
    expect(updatedLink?.querySelector('.aispp-sp-label')?.textContent).toBe('Project Alpha Part 3');
    expect(nav.querySelector('button.aispp-sp-chain-btn')?.textContent).toContain('#1 of 3 ▾');
    expect(uiHarness.quickActions.get('real-links:pin-jump:prompt_alpha_01')?.label).toBe(
      'Jump: Project Alpha Part 3 → Latest'
    );

    // Navigating to #3 switches pill from `#1 of 3 ▾` to `3 chats ▾`, and modal header shows `Unpin Current (Lineage)`
    window.history.replaceState({}, '', '/prompts/prompt_alpha_03');
    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/prompt_alpha_03',
      pathname: '/prompts/prompt_alpha_03',
      search: '',
      prevUrl: 'https://aistudio.google.com/prompts/prompt_alpha_01',
      prevPathname: '/prompts/prompt_alpha_01',
      source: 'pushState',
    });
    await new Promise((r) => setTimeout(r, 10));

    expect(nav.querySelector('button.aispp-sp-chain-btn')?.textContent).toContain('3 chats ▾');

    // Open Pinned Chats modal -> verify `Unpin Current (Lineage)` header button and `Tracking latest · #3 of 3` badge
    await uiHarness.quickActions.get('real-links:manage-pinned-chats')?.onClick();
    const pinsDialog = uiHarness.dialogs.get('real-links:pins-manager')!;
    expect(pinsDialog.textContent).toContain('Unpin Current (Lineage)');
    expect(pinsDialog.textContent).toContain('Tracking latest · #3 of 3');

    // Toggle Follow lineage OFF -> pill updates to `Fixed #1/3 ▾`, modal shows `Fixed to #1 of 3`
    const followSwitch = pinsDialog.querySelector<HTMLInputElement>('input[role="switch"]')!;
    followSwitch.checked = false;
    followSwitch.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 10));

    expect(pinsDialog.textContent).toContain('Fixed to #1 of 3');
    expect(nav.querySelector('button.aispp-sp-chain-btn')?.textContent).toContain('Fixed #1/3 ▾');
    expect(nav.querySelector<HTMLAnchorElement>('a.aispp-sp-link')?.getAttribute('href')).toBe(
      '/prompts/prompt_alpha_01'
    );

    // Standalone pinned chat has NO lineage pill sub-row
    await storage.set(STORAGE_KEYS.dataKey('real-links', PINS_DATA_KEY), [
      { id: 'prompt_solo_01', title: 'Standalone Project', pinnedAt: 9000, followLineage: true },
    ]);
    const soloRow = nav.querySelector<HTMLElement>('.aispp-sp-item');
    expect(soloRow?.querySelector('.aispp-sp-sub')).toBeNull();
    expect(soloRow?.querySelector('button.aispp-sp-chain-btn')).toBeNull();

    // Collapsed sidebar cleanly unmounts the PINNED section
    nav.setAttribute('aria-expanded', 'false');
    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/prompt_solo_01',
      pathname: '/prompts/prompt_solo_01',
      search: '',
      prevUrl: 'https://aistudio.google.com/prompts/prompt_alpha_03',
      prevPathname: '/prompts/prompt_alpha_03',
      source: 'pushState',
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(nav.querySelector('section[data-aispp-sidebar-pins="1"]')).toBeNull();

    // Disposing removes sidebar section, styles, and quick actions cleanly
    await manager.setEnabled('real-links', false);
    expect(document.querySelector('section[data-aispp-sidebar-pins="1"]')).toBeNull();
    expect(document.querySelector('style[data-aispp-sidebar-pins-style="1"]')).toBeNull();
    expect(uiHarness.quickActions.size).toBe(0);

    await manager.disposeAll();
  });

  it('emits lineage:toggle-popover from sidebar pill and opens right-side unified popover in handoff-workflow on any page', async () => {
    // Non-library page (in-chat page)
    window.history.replaceState({}, '', '/prompts/prompt_alpha_03');
    const nav = createExpandedSidebarDom('Project Alpha Latest');

    let lineage = buildThreeStepLineage();
    lineage = setNodeNote(lineage, 'prompt_alpha_03', 'Ready for final verification');
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_beta_01',
      toId: 'prompt_beta_02',
      fromTitle: 'Project Beta OG',
      toTitle: 'Project Beta Latest',
      createdAt: 4000,
    }).store;

    const storage = new StorageManager(
      createMemoryBackend({
        [STORAGE_KEYS.dataKey('handoff-workflow', 'lineage')]: lineage,
        [STORAGE_KEYS.dataKey('real-links', PINS_DATA_KEY)]: [
          { id: 'prompt_alpha_01', title: 'Project Alpha', pinnedAt: 1000, followLineage: true },
          { id: 'prompt_beta_01', title: 'Project Beta OG', pinnedAt: 2000, followLineage: true },
        ],
      })
    );
    const bus = new EventBus();
    const uiHarness = createMockUiHarness();
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };

    const emittedEvents: LineageTogglePopoverEvent[] = [];
    bus.on('lineage:toggle-popover', (ev) => emittedEvents.push(ev));

    const manager = new PluginManager({
      bus,
      bridge,
      storage,
      ui: uiHarness.ui,
      adapter: aistudioAdapter,
    });
    manager.register(realLinksPlugin);
    manager.register(handoffWorkflowPlugin);
    await manager.boot();

    const chainBtns = Array.from(
      nav.querySelectorAll<HTMLButtonElement>('button.aispp-sp-chain-btn')
    );
    expect(chainBtns).toHaveLength(2);

    vi.spyOn(chainBtns[0], 'getBoundingClientRect').mockReturnValue({
      top: 120,
      left: 30,
      right: 190,
      bottom: 144,
      width: 160,
      height: 24,
      x: 30,
      y: 120,
      toJSON: () => ({}),
    });
    vi.spyOn(chainBtns[1], 'getBoundingClientRect').mockReturnValue({
      top: 180,
      left: 30,
      right: 190,
      bottom: 204,
      width: 160,
      height: 24,
      x: 30,
      y: 180,
      toJSON: () => ({}),
    });

    // 1. Click first pin's pill -> emits event with preferredSide: 'right' and opens unified popover
    chainBtns[0].click();
    expect(emittedEvents).toHaveLength(1);
    expect(emittedEvents[0]).toMatchObject({
      promptId: 'prompt_alpha_03',
      preferredSide: 'right',
      anchorRect: { top: 120, left: 30, right: 190, bottom: 144, width: 160, height: 24 },
    });

    const popover = uiHarness.floatingPanels.get(
      `handoff-workflow:${UNIFIED_CHAIN_POPOVER_PANEL_ID}`
    );
    expect(popover).toBeDefined();
    expect(popover!.className).toBe('aispp-ho-popover');
    expect(popover!.style.left).toBe('198px'); // anchorRect.right (190) + 8
    expect(popover!.textContent).toContain('Project Alpha Latest');
    expect(popover!.textContent).toContain('OG: Project Alpha');
    expect(popover!.textContent).toContain('3 chats');
    expect(popover!.textContent).toContain('Ready for final verification');
    expect(popover!.textContent).toContain('Open in Map');
    expect(popover!.querySelectorAll('a.aispp-lineage-tl-link')).toHaveLength(3);
    expect(chainBtns[0].getAttribute('aria-expanded')).toBe('true');

    // 2. Click second pin's pill -> switches directly to Project Beta chain
    chainBtns[1].click();
    const switchedPop = uiHarness.floatingPanels.get(
      `handoff-workflow:${UNIFIED_CHAIN_POPOVER_PANEL_ID}`
    );
    expect(switchedPop).toBeDefined();
    expect(switchedPop!.textContent).toContain('Project Beta Latest');
    expect(chainBtns[0].getAttribute('aria-expanded')).toBe('false');
    expect(chainBtns[1].getAttribute('aria-expanded')).toBe('true');

    // 3. Click same second pin's pill again -> toggles closed cleanly
    chainBtns[1].click();
    expect(
      uiHarness.floatingPanels.get(`handoff-workflow:${UNIFIED_CHAIN_POPOVER_PANEL_ID}`)
    ).toBeUndefined();
    expect(chainBtns[1].getAttribute('aria-expanded')).toBe('false');

    // 4. Open again, then Escape closes it cleanly
    chainBtns[0].click();
    expect(
      uiHarness.floatingPanels.get(`handoff-workflow:${UNIFIED_CHAIN_POPOVER_PANEL_ID}`)
    ).toBeDefined();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(
      uiHarness.floatingPanels.get(`handoff-workflow:${UNIFIED_CHAIN_POPOVER_PANEL_ID}`)
    ).toBeUndefined();

    // 5. Open again, then route:change closes it cleanly
    chainBtns[0].click();
    expect(
      uiHarness.floatingPanels.get(`handoff-workflow:${UNIFIED_CHAIN_POPOVER_PANEL_ID}`)
    ).toBeDefined();
    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/new_chat',
      pathname: '/prompts/new_chat',
      search: '',
      prevUrl: 'https://aistudio.google.com/prompts/prompt_alpha_03',
      prevPathname: '/prompts/prompt_alpha_03',
      source: 'pushState',
    });
    expect(
      uiHarness.floatingPanels.get(`handoff-workflow:${UNIFIED_CHAIN_POPOVER_PANEL_ID}`)
    ).toBeUndefined();

    // 6. Disabling handoff-workflow degrades gracefully without errors when clicking pill
    await manager.setEnabled('handoff-workflow', false);
    expect(() => chainBtns[0].click()).not.toThrow();
    expect(
      uiHarness.floatingPanels.get(`handoff-workflow:${UNIFIED_CHAIN_POPOVER_PANEL_ID}`)
    ).toBeUndefined();

    await manager.disposeAll();
  });

  it('announces pin handler availability and handles decoupled pins:toggle with lineage deduplication', async () => {
    window.history.replaceState({}, '', '/library');

    const lineage = buildThreeStepLineage();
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

    // Toggle pin on for #1 via bus event
    const pinResult = await new Promise<{ pinned: boolean; count: number }>((resolve) => {
      bus.emit('pins:toggle', {
        id: 'prompt_alpha_01',
        title: '[TRANSFERRED] Project Alpha',
        followLineage: true,
        onHandled: resolve,
      });
    });
    expect(pinResult).toEqual({ pinned: true, count: 1 });

    // Toggling pin on #3 (same lineage!) cleanly unpins #1 instead of creating a duplicate
    const unpinViaHeadResult = await new Promise<{ pinned: boolean; count: number }>((resolve) => {
      bus.emit('pins:toggle', {
        id: 'prompt_alpha_03',
        title: 'Project Alpha Latest',
        followLineage: true,
        onHandled: resolve,
      });
    });
    expect(unpinViaHeadResult).toEqual({ pinned: false, count: 0 });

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

  it('supports drag-and-drop, arrow buttons, and quick-sort in Pinned Chats modal with instant sidebar & Alt+K order sync', async () => {
    window.history.replaceState({}, '', '/prompts/prompt_solo_01');
    const nav = createExpandedSidebarDom('Project Gamma');

    // Lineage: alpha (3 chats, latest "Project Alpha Latest", ts 3000)
    const lineage = buildThreeStepLineage();
    const initialPins: PinnedChat[] = [
      { id: 'prompt_gamma_01', title: 'Project Gamma', pinnedAt: 1000, followLineage: true },
      { id: 'prompt_beta_01', title: 'Project Beta', pinnedAt: 8000, followLineage: true },
      { id: 'prompt_alpha_01', title: 'Project Alpha', pinnedAt: 2000, followLineage: true },
    ];

    const storage = new StorageManager(
      createMemoryBackend({
        [STORAGE_KEYS.dataKey('handoff-workflow', 'lineage')]: lineage,
        [STORAGE_KEYS.dataKey('real-links', PINS_DATA_KEY)]: initialPins,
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

    const getPalettePinOrder = () =>
      Array.from(uiHarness.quickActions.keys()).filter((id) =>
        id.startsWith('real-links:pin-jump:')
      );
    const getSidebarPinOrder = () =>
      Array.from(nav.querySelectorAll<HTMLElement>('.aispp-sp-item')).map(
        (el) => el.dataset.aisppPinOriginal
      );

    // Open Pinned Chats modal
    await uiHarness.quickActions.get('real-links:manage-pinned-chats')?.onClick();
    const dialog = uiHarness.dialogs.get('real-links:pins-manager')!;
    const sortSelect = dialog.querySelector<HTMLSelectElement>('select.aispp-pins-sort-select')!;
    expect(sortSelect).not.toBeNull();
    expect(sortSelect.hidden).toBe(false);
    expect(sortSelect.disabled).toBe(false);

    // Verify drag grips (inline SVG, zero innerHTML) & ↑/↓ button disabled states on first/last cards
    const getCards = () => Array.from(dialog.querySelectorAll<HTMLElement>('.aispp-pins-card'));
    const cards0 = getCards();
    expect(cards0).toHaveLength(3);
    expect(cards0[0].draggable).toBe(true);
    expect(cards0[0].querySelector('svg.aispp-pins-grip-svg')).not.toBeNull();

    const firstUp = cards0[0].querySelector<HTMLButtonElement>('button[aria-label="Move up"]')!;
    const firstDown = cards0[0].querySelector<HTMLButtonElement>('button[aria-label="Move down"]')!;
    const lastUp = cards0[2].querySelector<HTMLButtonElement>('button[aria-label="Move up"]')!;
    const lastDown = cards0[2].querySelector<HTMLButtonElement>('button[aria-label="Move down"]')!;
    expect(firstUp.disabled).toBe(true);
    expect(firstDown.disabled).toBe(false);
    expect(lastUp.disabled).toBe(false);
    expect(lastDown.disabled).toBe(true);

    // 1. Click Move down on first card (gamma -> index 1)
    firstDown.click();
    await new Promise((r) => setTimeout(r, 15));

    expect(getCards().map((c) => c.dataset.pinId)).toEqual([
      'prompt_beta_01',
      'prompt_gamma_01',
      'prompt_alpha_01',
    ]);
    expect(getSidebarPinOrder()).toEqual([
      'prompt_beta_01',
      'prompt_gamma_01',
      'prompt_alpha_01',
    ]);
    expect(getPalettePinOrder()).toEqual([
      'real-links:pin-jump:prompt_beta_01',
      'real-links:pin-jump:prompt_gamma_01',
      'real-links:pin-jump:prompt_alpha_01',
    ]);

    // 2. HTML5 Drag-and-drop: drag 3rd card (alpha) onto top half of 1st card (beta) -> lands before beta
    const cards1 = getCards();
    const dragSrc = cards1[2];
    const dropTgt = cards1[0];
    vi.spyOn(dropTgt, 'getBoundingClientRect').mockReturnValue({
      top: 100,
      left: 0,
      right: 500,
      bottom: 180,
      width: 500,
      height: 80,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    });

    const dtStore = new Map<string, string>();
    const dataTransfer = {
      effectAllowed: 'none',
      dropEffect: 'none',
      setData: vi.fn((type: string, val: string) => dtStore.set(type, val)),
      getData: vi.fn((type: string) => dtStore.get(type) ?? ''),
    };

    const dragStartEv = new Event('dragstart', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(dragStartEv, 'dataTransfer', { value: dataTransfer });
    dragSrc.dispatchEvent(dragStartEv);
    expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', 'prompt_alpha_01');
    expect(dragSrc.classList.contains('is-dragging')).toBe(true);

    const dragOverEv = new Event('dragover', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(dragOverEv, 'dataTransfer', { value: dataTransfer });
    Object.defineProperty(dragOverEv, 'clientY', { value: 110 }); // top half -> 'before'
    dropTgt.dispatchEvent(dragOverEv);
    expect(dragOverEv.defaultPrevented).toBe(true);
    expect(dropTgt.classList.contains('is-drop-before')).toBe(true);

    const dropEv = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
    Object.defineProperty(dropEv, 'dataTransfer', { value: dataTransfer });
    Object.defineProperty(dropEv, 'clientY', { value: 110 });
    dropTgt.dispatchEvent(dropEv);
    await new Promise((r) => setTimeout(r, 15));

    expect(getCards().map((c) => c.dataset.pinId)).toEqual([
      'prompt_alpha_01',
      'prompt_beta_01',
      'prompt_gamma_01',
    ]);
    expect(getSidebarPinOrder()).toEqual([
      'prompt_alpha_01',
      'prompt_beta_01',
      'prompt_gamma_01',
    ]);
    expect(getPalettePinOrder()).toEqual([
      'real-links:pin-jump:prompt_alpha_01',
      'real-links:pin-jump:prompt_beta_01',
      'real-links:pin-jump:prompt_gamma_01',
    ]);

    // 3. Auto-Sort control: select "Auto: Name (Z → A)" -> stays selected & highlighted, persists setting
    sortSelect.value = 'title-desc';
    sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 15));

    expect(sortSelect.value).toBe('title-desc');
    expect(sortSelect.classList.contains('is-auto-active')).toBe(true);
    expect(getCards().map((c) => c.dataset.pinId)).toEqual([
      'prompt_gamma_01',
      'prompt_beta_01',
      'prompt_alpha_01',
    ]);
    expect(getSidebarPinOrder()).toEqual([
      'prompt_gamma_01',
      'prompt_beta_01',
      'prompt_alpha_01',
    ]);

    // Pinning a new chat ("Project Delta") while Auto: Name (Z -> A) is active auto-places it between Gamma and Beta!
    await new Promise<{ pinned: boolean; count: number }>((resolve) => {
      bus.emit('pins:toggle', {
        id: 'prompt_delta_01',
        title: 'Project Delta',
        followLineage: true,
        onHandled: resolve,
      });
    });
    expect(getCards().map((c) => c.dataset.pinId)).toEqual([
      'prompt_gamma_01',
      'prompt_delta_01',
      'prompt_beta_01',
      'prompt_alpha_01',
    ]);
    expect(getSidebarPinOrder()).toEqual([
      'prompt_gamma_01',
      'prompt_delta_01',
      'prompt_beta_01',
      'prompt_alpha_01',
    ]);

    // 4. Switch to "Auto: Recently active" -> live chatStats update floats newly active chat to the top
    sortSelect.value = 'recent';
    sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 15));
    expect(sortSelect.value).toBe('recent');

    await storage.set(STORAGE_KEYS.dataKey('handoff-workflow', 'chatStats'), {
      prompt_gamma_01: {
        promptId: 'prompt_gamma_01',
        firstSeenAt: 1000,
        lastActiveAt: Date.now() + 50_000,
        activeDurationMs: 1000,
        turns: 2,
        peakContextTokens: 1000,
        totalTokens: 2000,
        totalInputTokens: 1500,
        totalOutputTokens: 500,
        totalThinkingTokens: 0,
        estimatedCostUsd: 0.01,
        modelsUsed: ['gemini-4-neon'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
    });
    expect(getCards()[0].dataset.pinId).toBe('prompt_gamma_01');
    expect(getSidebarPinOrder()[0]).toBe('prompt_gamma_01');

    // 5. Clicking Move down while Auto-Sort is active applies move AND automatically switches mode back to 'manual'
    const topMoveDown = getCards()[0].querySelector<HTMLButtonElement>('button[aria-label="Move down"]')!;
    topMoveDown.click();
    await new Promise((r) => setTimeout(r, 15));
    expect(sortSelect.value).toBe('manual');
    expect(sortSelect.classList.contains('is-auto-active')).toBe(false);
    expect(getCards()[1].dataset.pinId).toBe('prompt_gamma_01');

    // 6. Auto-Sort select remains available even with 1 pin so users can set it before pinning more
    await storage.set(STORAGE_KEYS.dataKey('real-links', PINS_DATA_KEY), [initialPins[0]]);
    expect(sortSelect.hidden).toBe(false);
    expect(sortSelect.disabled).toBe(false);

    await manager.disposeAll();
  });

  it('collapses and expands the sidebar PINNED section with persisted state across reloads and cross-tab sync', async () => {
    window.history.replaceState({}, '', '/prompts/prompt_alpha_01');
    const nav = createExpandedSidebarDom('Project Alpha');

    const backend = createMemoryBackend({
      [STORAGE_KEYS.dataKey('real-links', PINS_DATA_KEY)]: [
        { id: 'prompt_alpha_01', title: 'Project Alpha', pinnedAt: 1000, followLineage: true },
        { id: 'prompt_beta_01', title: 'Project Beta', pinnedAt: 2000, followLineage: true },
      ],
    });
    const storage = new StorageManager(backend);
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

    // Initially expanded
    const getSection = () => nav.querySelector<HTMLElement>('section[data-aispp-sidebar-pins="1"]')!;
    const getToggleBtn = () => getSection().querySelector<HTMLButtonElement>('button.aispp-sp-toggle')!;
    const getList = () => getSection().querySelector<HTMLElement>('.aispp-sp-list')!;

    expect(getSection().classList.contains('is-collapsed')).toBe(false);
    expect(getToggleBtn().getAttribute('aria-expanded')).toBe('true');
    expect(getList().hidden).toBe(false);
    expect(getToggleBtn().querySelector('.aispp-sp-count')).toBeNull();

    // Click to collapse -> hides list, shows (2) count, persists sidebarPinsCollapsed: true
    getToggleBtn().click();
    await new Promise((r) => setTimeout(r, 15));

    expect(getSection().classList.contains('is-collapsed')).toBe(true);
    expect(getToggleBtn().getAttribute('aria-expanded')).toBe('false');
    expect(getList().hidden).toBe(true);
    expect(getToggleBtn().querySelector('.aispp-sp-count')?.textContent).toBe('(2)');

    const savedSettings = await storage.get<{ sidebarPinsCollapsed?: boolean }>(
      STORAGE_KEYS.settingsKey('real-links'),
      {}
    );
    expect(savedSettings.sidebarPinsCollapsed).toBe(true);

    // Simulate reload: dispose and boot a fresh PluginManager against the same storage
    await manager.disposeAll();
    const manager2 = new PluginManager({
      bus: new EventBus(),
      bridge,
      storage: new StorageManager(backend),
      ui: createMockUiHarness().ui,
      adapter: aistudioAdapter,
    });
    manager2.register(realLinksPlugin);
    await manager2.boot();

    expect(getSection().classList.contains('is-collapsed')).toBe(true);
    expect(getToggleBtn().getAttribute('aria-expanded')).toBe('false');
    expect(getList().hidden).toBe(true);

    // Click again to expand -> restores visible list and persists false
    getToggleBtn().click();
    await new Promise((r) => setTimeout(r, 15));

    expect(getSection().classList.contains('is-collapsed')).toBe(false);
    expect(getToggleBtn().getAttribute('aria-expanded')).toBe('true');
    expect(getList().hidden).toBe(false);

    const savedAfterExpand = await storage.get<{ sidebarPinsCollapsed?: boolean }>(
      STORAGE_KEYS.settingsKey('real-links'),
      {}
    );
    expect(savedAfterExpand.sidebarPinsCollapsed).toBe(false);

    // Cross-tab sync: external storage update immediately collapses sidebar
    await backend.set({
      [STORAGE_KEYS.settingsKey('real-links')]: {
        includeSavedModelOnPlayground: true,
        sidebarPinsCollapsed: true,
      },
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(getSection().classList.contains('is-collapsed')).toBe(true);
    expect(getList().hidden).toBe(true);

    await manager2.disposeAll();
  });
});
