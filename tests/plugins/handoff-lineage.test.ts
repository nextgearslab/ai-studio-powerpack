import { describe, expect, it, vi } from 'vitest';
import { PluginDisposables } from '../../src/core/disposables';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { PillBadgeOptions, QuickActionDef, ShadowUiHost } from '../../src/core/types';
import { ShadowHostManager } from '../../src/core/ui/shadow-host';
import { plugin as handoffPlugin } from '../../src/plugins/handoff-workflow';
import {
  CHAT_STATS_DATA_KEY,
  type ChatStatsMap,
} from '../../src/plugins/handoff-workflow/chat-stats';
import {
  LINEAGE_DATA_KEY,
  PENDING_LINEAGE_KEY,
  addLineageLink,
  cleanDisplayTitle,
  computePromptFingerprint,
  createEmptyLineageStore,
  extractPromptIdFromUrl,
  filterChains,
  flattenChainSteps,
  getChainDisplayTitle,
  getChatLineagePosition,
  getLineageChains,
  normalizeLineageStore,
  removeEdge,
  removeNode,
  setChainName,
  setNodeNote,
  stripTransferPrefix,
  syncNodeTitle,
  updateNodeTitle,
  type LineageStore,
  type PendingLineageLink,
} from '../../src/plugins/handoff-workflow/lineage';
import {
  LineageMapModal,
  LineageQuickJumpPopover,
  formatDateWithAge,
  formatTooltipDateTime,
} from '../../src/plugins/handoff-workflow/lineage-ui';
import type { HandoffHistoryEntry } from '../../src/plugins/handoff-workflow/state';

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

describe('handoff-workflow lineage: extractPromptIdFromUrl & stripTransferPrefix', () => {
  it('extracts valid prompt IDs and strips query params, hashes, and trailing slashes', () => {
    expect(
      extractPromptIdFromUrl('https://aistudio.google.com/prompts/prompt_alpha_01')
    ).toBe('prompt_alpha_01');
    expect(
      extractPromptIdFromUrl(
        'https://aistudio.google.com/prompts/prompt_alpha_01/?model=gemini-2.5-pro#top'
      )
    ).toBe('prompt_alpha_01');
    expect(
      extractPromptIdFromUrl('https://aistudio.google.com/u/1/prompts/1AbCdEfGhIjKlMnOpQrS')
    ).toBe('1AbCdEfGhIjKlMnOpQrS');
    expect(extractPromptIdFromUrl('/prompts/prompt_beta_02/')).toBe('prompt_beta_02');
  });

  it('rejects reserved routes, empty values, non-prompt paths, and short slugs', () => {
    expect(extractPromptIdFromUrl('https://aistudio.google.com/prompts/new_chat')).toBeNull();
    expect(
      extractPromptIdFromUrl('https://aistudio.google.com/prompts/new_chat?model=gemini-2.5-pro')
    ).toBeNull();
    expect(extractPromptIdFromUrl('https://aistudio.google.com/prompts/library')).toBeNull();
    expect(extractPromptIdFromUrl('https://aistudio.google.com/prompts/history')).toBeNull();
    expect(extractPromptIdFromUrl('https://aistudio.google.com/prompts/abc12')).toBeNull();
    expect(extractPromptIdFromUrl('https://aistudio.google.com/usage')).toBeNull();
    expect(extractPromptIdFromUrl('')).toBeNull();
  });

  it('cleanly strips default [TRANSFERRED] and custom prefixes without mutating IDs', () => {
    expect(stripTransferPrefix('[TRANSFERRED] Project Alpha')).toBe('Project Alpha');
    expect(stripTransferPrefix('[transferred]   Project Alpha')).toBe('Project Alpha');
    expect(stripTransferPrefix('[MOVED] Project Alpha', '[MOVED] ')).toBe('Project Alpha');
    expect(stripTransferPrefix('[MOVED] [TRANSFERRED] Project Alpha', '[MOVED] ')).toBe(
      'Project Alpha'
    );
    expect(stripTransferPrefix('Project Beta')).toBe('Project Beta');
  });
});

describe('handoff-workflow lineage: addLineageLink & updateNodeTitle', () => {
  it('builds linear chains, branching trees, deduplicates edges, and protects real titles', () => {
    let store = createEmptyLineageStore();

    const r1 = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha Part 1',
      toTitle: 'Project Alpha Part 2',
      createdAt: 1000,
      template: 'coding',
      charCount: 12000,
    });
    expect(r1.added).toBe(true);
    store = r1.store;

    // Duplicate edge updates metadata without duplicating edge or clobbering real title
    const dup = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Untitled prompt',
      toTitle: 'Google AI Studio',
      createdAt: 1500,
      charCount: 14500,
      historyId: 'hf_01',
    });
    expect(dup.added).toBe(false);
    expect(dup.reason).toBeUndefined();
    expect(dup.store.edges).toHaveLength(1);
    expect(dup.store.edges[0].charCount).toBe(14500);
    expect(dup.store.edges[0].historyId).toBe('hf_01');
    expect(dup.store.nodes['prompt_alpha_01'].title).toBe('Project Alpha Part 1');
    expect(dup.store.nodes['prompt_alpha_02'].title).toBe('Project Alpha Part 2');
    store = dup.store;

    // Branch from root
    const branch = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_03',
      fromTitle: 'New chat',
      toTitle: 'Project Alpha Alt Branch',
      createdAt: 2000,
      template: 'universal',
    });
    expect(branch.added).toBe(true);
    expect(branch.store.edges).toHaveLength(2);
    expect(branch.store.nodes['prompt_alpha_01'].title).toBe('Project Alpha Part 1');
    expect(branch.store.nodes['prompt_alpha_03'].title).toBe('Project Alpha Alt Branch');
  });

  it('rejects self-loops and multi-hop cycles', () => {
    let store = createEmptyLineageStore();
    const self = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_01',
    });
    expect(self.added).toBe(false);
    expect(self.reason).toBe('self-loop');

    store = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      createdAt: 1000,
    }).store;
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_02',
      toId: 'prompt_alpha_03',
      createdAt: 2000,
    }).store;

    const directBack = addLineageLink(store, {
      fromId: 'prompt_alpha_02',
      toId: 'prompt_alpha_01',
    });
    expect(directBack.added).toBe(false);
    expect(directBack.reason).toBe('cycle');

    const multiHopCycle = addLineageLink(store, {
      fromId: 'prompt_alpha_03',
      toId: 'prompt_alpha_01',
    });
    expect(multiHopCycle.added).toBe(false);
    expect(multiHopCycle.reason).toBe('cycle');
    expect(multiHopCycle.store.edges).toHaveLength(2);
  });

  it('updateNodeTitle ignores placeholders and non-existent nodes, and updates real titles', () => {
    let store = addLineageLink(createEmptyLineageStore(), {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha',
      toTitle: 'Untitled prompt',
      createdAt: 1000,
    }).store;

    expect(updateNodeTitle(store, 'prompt_missing_99', 'Real Title').changed).toBe(false);
    expect(updateNodeTitle(store, 'prompt_alpha_01', '').changed).toBe(false);
    expect(updateNodeTitle(store, 'prompt_alpha_01', 'Untitled prompt').changed).toBe(false);
    expect(updateNodeTitle(store, 'prompt_alpha_01', 'Google AI Studio').changed).toBe(false);
    expect(updateNodeTitle(store, 'prompt_alpha_01', 'New chat').changed).toBe(false);
    expect(updateNodeTitle(store, 'prompt_alpha_01', 'prompt_alpha_01').changed).toBe(false);
    expect(updateNodeTitle(store, 'prompt_alpha_01', 'Project Alpha').changed).toBe(false);

    const updated = updateNodeTitle(store, 'prompt_alpha_02', 'Project Alpha Continued', 5000);
    expect(updated.changed).toBe(true);
    expect(updated.store.nodes['prompt_alpha_02'].title).toBe('Project Alpha Continued');
    expect(updated.store.nodes['prompt_alpha_02'].updatedAt).toBe(5000);
  });
});

describe('handoff-workflow lineage: getChatLineagePosition & getLineageChains', () => {
  it('computes depth, chainTotal, latestDescendant, and compact badges across linear & branched trees', () => {
    let store = createEmptyLineageStore();
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha OG',
      toTitle: 'Project Alpha Step 2',
      createdAt: 1000,
    }).store;
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_02',
      toId: 'prompt_alpha_03',
      toTitle: 'Project Alpha Branch A',
      createdAt: 2000,
    }).store;
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_02',
      toId: 'prompt_alpha_04',
      toTitle: 'Project Alpha Branch B',
      createdAt: 3000,
    }).store;

    // OG root (1 direct child, 4 total nodes)
    const rootPos = getChatLineagePosition(store, 'prompt_alpha_01');
    expect(rootPos.inLineage).toBe(true);
    expect(rootPos.isRoot).toBe(true);
    expect(rootPos.isLatest).toBe(false);
    expect(rootPos.hasChildren).toBe(true);
    expect(rootPos.depth).toBe(1);
    expect(rootPos.chainTotal).toBe(4);
    expect(rootPos.maxDepth).toBe(3);
    expect(rootPos.latestDescendant?.id).toBe('prompt_alpha_04');
    expect(rootPos.badgeText).toBe('⛓ 1/4 →');
    expect(rootPos.badgeTone).toBe('accent');

    // Branched middle node (2 children)
    const midPos = getChatLineagePosition(store, 'prompt_alpha_02');
    expect(midPos.inLineage).toBe(true);
    expect(midPos.isRoot).toBe(false);
    expect(midPos.depth).toBe(2);
    expect(midPos.chainTotal).toBe(4);
    expect(midPos.parents.map((p) => p.id)).toEqual(['prompt_alpha_01']);
    expect(midPos.children.map((c) => c.id)).toEqual(['prompt_alpha_03', 'prompt_alpha_04']);
    expect(midPos.latestDescendant?.id).toBe('prompt_alpha_04');
    expect(midPos.badgeText).toBe('⛓ 2/4 →2');
    expect(midPos.badgeTone).toBe('accent');

    // Leaf node (no children, has parent)
    const leafPos = getChatLineagePosition(store, 'prompt_alpha_04');
    expect(leafPos.inLineage).toBe(true);
    expect(leafPos.isRoot).toBe(false);
    expect(leafPos.isLatest).toBe(true);
    expect(leafPos.hasChildren).toBe(false);
    expect(leafPos.rootId).toBe('prompt_alpha_01');
    expect(leafPos.depth).toBe(3);
    expect(leafPos.latestDescendant).toBeNull();
    expect(leafPos.badgeText).toBe('⛓ 3/4');
    expect(leafPos.badgeTone).toBe('neutral');

    // Unrelated chat
    const nonePos = getChatLineagePosition(store, 'prompt_gamma_99');
    expect(nonePos.inLineage).toBe(false);
    expect(nonePos.badgeText).toBe('');
  });

  it('groups multiple disconnected chains sorted by latest activity and stays cycle-safe', () => {
    let store = createEmptyLineageStore();
    // Chain 1 (older)
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha',
      toTitle: 'Project Alpha 2',
      createdAt: 1000,
    }).store;
    // Chain 2 (newer, branched)
    store = addLineageLink(store, {
      fromId: 'prompt_beta_01',
      toId: 'prompt_beta_02',
      fromTitle: 'Project Beta',
      toTitle: 'Project Beta 2A',
      createdAt: 4000,
    }).store;
    store = addLineageLink(store, {
      fromId: 'prompt_beta_01',
      toId: 'prompt_beta_03',
      toTitle: 'Project Beta 2B',
      createdAt: 5000,
    }).store;

    const chains = getLineageChains(store);
    expect(chains).toHaveLength(2);
    expect(chains[0].rootNode.id).toBe('prompt_beta_01');
    expect(chains[0].totalNodes).toBe(3);
    expect(chains[0].branchCount).toBe(2);
    expect(chains[0].latestNodeId).toBe('prompt_beta_03');
    expect(chains[0].tree.isRoot).toBe(true);
    expect(chains[0].tree.children).toHaveLength(2);
    expect(chains[0].tree.children[1].isLatestInChain).toBe(true);

    expect(chains[1].rootNode.id).toBe('prompt_alpha_01');
    expect(chains[1].totalNodes).toBe(2);
    expect(chains[1].branchCount).toBe(0);

    // Cycle safety on corrupted external store data
    const cyclicStore: LineageStore = {
      version: 1,
      nodes: {
        prompt_cyc_01: { id: 'prompt_cyc_01', title: 'Cycle A', createdAt: 100, updatedAt: 100 },
        prompt_cyc_02: { id: 'prompt_cyc_02', title: 'Cycle B', createdAt: 200, updatedAt: 200 },
      },
      edges: [
        { id: 'e1', fromId: 'prompt_cyc_01', toId: 'prompt_cyc_02', createdAt: 150 },
        { id: 'e2', fromId: 'prompt_cyc_02', toId: 'prompt_cyc_01', createdAt: 250 },
      ],
    };
    const cyclicChains = getLineageChains(cyclicStore);
    expect(cyclicChains).toHaveLength(1);
    expect(cyclicChains[0].totalNodes).toBe(2);
    const cycPos = getChatLineagePosition(cyclicStore, 'prompt_cyc_01');
    expect(cycPos.inLineage).toBe(true);
    expect(cycPos.chainTotal).toBe(2);
  });

  it('removeEdge and removeNode prune orphaned nodes cleanly', () => {
    let store = createEmptyLineageStore();
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Step 1',
      toTitle: 'Step 2',
      createdAt: 1000,
    }).store;
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_02',
      toId: 'prompt_alpha_03',
      toTitle: 'Step 3',
      createdAt: 2000,
    }).store;

    // Removing edge 2 -> 3 prunes orphan 3 while keeping 1 & 2
    const afterEdge = removeEdge(store, 'prompt_alpha_02', 'prompt_alpha_03');
    expect(afterEdge.edges).toHaveLength(1);
    expect(Object.keys(afterEdge.nodes).sort()).toEqual(['prompt_alpha_01', 'prompt_alpha_02']);

    // Removing remaining edge prunes both 1 & 2
    const emptyAfterEdge = removeEdge(afterEdge, 'prompt_alpha_01', 'prompt_alpha_02');
    expect(emptyAfterEdge.edges).toHaveLength(0);
    expect(Object.keys(emptyAfterEdge.nodes)).toHaveLength(0);

    // Removing middle node 2 from 1->2->3 prunes all nodes since 1 and 3 become orphans
    const afterNode = removeNode(store, 'prompt_alpha_02');
    expect(afterNode.edges).toHaveLength(0);
    expect(Object.keys(afterNode.nodes)).toHaveLength(0);
  });
});

describe('core ShadowHostManager pill badge & handoff-workflow lineage integration', () => {
  it('renders, updates, and clears pill badges inside ShadowHostManager toolbar', async () => {
    document.body.textContent = '';
    const storage = new StorageManager(createMemoryBackend());
    const host = new ShadowHostManager(storage);
    await host.mount();

    const shadow = document.getElementById('aispp-shadow-host')?.shadowRoot;
    expect(shadow).toBeTruthy();

    const onClick = vi.fn();
    host.setPillBadge('test:lineage', {
      text: '⛓ 1/3 →',
      title: 'Step 1 of 3',
      tone: 'accent',
      onClick,
    });

    const badgeBtn = shadow!.querySelector<HTMLButtonElement>('.aispp-pill-badge');
    expect(badgeBtn).toBeTruthy();
    expect(badgeBtn!.textContent).toBe('⛓ 1/3 →');
    expect(badgeBtn!.classList.contains('aispp-pill-badge--accent')).toBe(true);

    badgeBtn!.click();
    expect(onClick).toHaveBeenCalledWith(badgeBtn);

    // Update in place to neutral
    host.setPillBadge('test:lineage', {
      text: '⛓ 3/3',
      tone: 'neutral',
      onClick,
    });
    expect(shadow!.querySelectorAll('.aispp-pill-badge')).toHaveLength(1);
    expect(badgeBtn!.textContent).toBe('⛓ 3/3');
    expect(badgeBtn!.classList.contains('aispp-pill-badge--neutral')).toBe(true);

    // Clear hides completely
    host.setPillBadge('test:lineage', null);
    expect(shadow!.querySelectorAll('.aispp-pill-badge')).toHaveLength(0);
  });

  it('auto-links new_chat -> /prompts/<newId>, guards known chats, syncs titles, and renders popover + map modal', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const mountedPanels = new Map<string, HTMLElement>();
    const mountedDialogs = new Map<string, HTMLDialogElement>();
    const quickActions = new Map<string, QuickActionDef>();
    const badges = new Map<string, PillBadgeOptions>();
    const toasts: string[] = [];

    let currentTitle = 'Project Alpha Continued';
    const userTurnEl = document.createElement('div');
    userTurnEl.textContent = 'Full handoff brief for Project Alpha continuing seamlessly.';

    const ui: ShadowUiHost = {
      toast: vi.fn((msg) => toasts.push(msg)),
      mountFloatingPanel: vi.fn((id, el) => mountedPanels.set(id, el)),
      unmountFloatingPanel: vi.fn((id) => mountedPanels.delete(id)),
      registerToolbarButton: vi.fn(),
      unregisterToolbarButton: vi.fn(),
      registerQuickAction: vi.fn((def) => quickActions.set(def.id, def)),
      unregisterQuickAction: vi.fn((id) => quickActions.delete(id)),
      setPillBadge: vi.fn((id, badge) => {
        if (!badge) badges.delete(id);
        else badges.set(id, badge);
      }),
      mountDialog: vi.fn((id, el) => {
        Object.assign(el, {
          showModal: () => el.setAttribute('open', ''),
          close: () => el.removeAttribute('open'),
        });
        mountedDialogs.set(id, el);
      }),
      unmountDialog: vi.fn((id) => mountedDialogs.delete(id)),
      addStyleSheet: vi.fn(),
      removeStyleSheet: vi.fn(),
      openSettingsDrawer: vi.fn(),
      closeSettingsDrawer: vi.fn(),
      resetLauncherPosition: vi.fn(async () => {}),
      isOwnNode: () => false,
    };

    // Start on /prompts/new_chat with a pendingLink from prompt_alpha_01
    window.history.replaceState({}, '', '/prompts/new_chat');
    const pendingLink: PendingLineageLink = {
      fromId: 'prompt_alpha_01',
      fromTitle: 'Project Alpha OG',
      createdAt: Date.now(),
      expiresAt: Date.now() + 20 * 60 * 1000,
      template: 'coding',
      charCount: 4200,
      promptFingerprint: computePromptFingerprint(userTurnEl.textContent || ''),
      note: 'Finished Milestone 1 refactor',
    };
    const scoped = storage.createScoped('handoff-workflow', {});
    await scoped.setData(PENDING_LINEAGE_KEY, pendingLink);

    const manager = new PluginManager({
      bus,
      bridge: { setFlag: vi.fn(), setFlags: vi.fn(), requestStats: vi.fn() },
      storage,
      ui,
      adapter: {
        selectors: {
          getCurrentChatTitle: () => currentTitle,
          isNewChatPath: (p = location.pathname) => /^\/prompts\/new_chat\/?$/.test(p),
          extractMarkdownFromRpcPayload: () => '',
          hasCodeBlockCopyButton: () => false,
          findUserTurns: () => [userTurnEl],
        } as never,
        actions: {
          setPromptText: vi.fn(async () => true),
          submitPrompt: vi.fn(async () => true),
          waitForStreamComplete: vi.fn(),
          getLastResponseMarkdown: vi.fn(() => ''),
          getModelTurns: vi.fn(() => []),
          navigateToNewChat: vi.fn(async () => true),
        } as never,
      },
    });

    manager.register(handoffPlugin);
    await manager.boot();

    try {
      // Quick action registered
      expect(
        Array.from(quickActions.values()).some((a) => a.label === 'Chat Lineage Map')
      ).toBe(true);

      // Transition /prompts/new_chat -> /prompts/prompt_alpha_02
      window.history.replaceState({}, '', '/prompts/prompt_alpha_02');
      bus.emit('route:change', {
        url: location.href,
        pathname: '/prompts/prompt_alpha_02',
        search: '',
        prevUrl: 'https://aistudio.google.com/prompts/new_chat',
        prevPathname: '/prompts/new_chat',
        source: 'replaceState',
      });
      await new Promise((r) => setTimeout(r, 30));

      const storedLineage = await scoped.getData<LineageStore>(
        LINEAGE_DATA_KEY,
        createEmptyLineageStore()
      );
      expect(storedLineage.edges).toHaveLength(1);
      expect(storedLineage.edges[0].fromId).toBe('prompt_alpha_01');
      expect(storedLineage.edges[0].toId).toBe('prompt_alpha_02');
      expect(storedLineage.nodes['prompt_alpha_02'].title).toBe('Project Alpha Continued');
      expect(storedLineage.nodes['prompt_alpha_02'].note).toBe('Finished Milestone 1 refactor');
      expect(await scoped.getData(PENDING_LINEAGE_KEY, null)).toBeNull();
      expect(toasts.some((t) => t.includes('Linked to "Project Alpha OG"'))).toBe(true);

      // Pill badge rendered for leaf node 2/2
      const badge = badges.get('handoff-workflow:lineage');
      expect(badge).toBeDefined();
      expect(badge!.text).toBe('⛓ 2/2');
      expect(badge!.tone).toBe('neutral');

      // Clicking badge opens Quick-Jump Popover with Previous link and full mini-timeline
      const anchor = document.createElement('button');
      await badge!.onClick(anchor);
      const popover = mountedPanels.get('handoff-workflow:lineage-popover');
      expect(popover).toBeDefined();
      expect(popover!.textContent).toContain('Step 2 of 2');
      expect(popover!.textContent).toContain('← Prev');
      expect(popover!.textContent).toContain('#1');
      expect(popover!.textContent).toContain('#2');
      expect(popover!.textContent).toContain('Project Alpha OG');
      expect(popover!.textContent).toContain('Finished Milestone 1 refactor');

      // Open Full Lineage Map modal via Quick Action and test manual linking
      const mapAction = Array.from(quickActions.values()).find(
        (a) => a.label === 'Chat Lineage Map'
      )!;
      await mapAction.onClick();
      await new Promise((r) => setTimeout(r, 10));

      const mapDialog = mountedDialogs.get('handoff-workflow:lineage-map');
      expect(mapDialog).toBeDefined();
      expect(mapDialog!.hasAttribute('open')).toBe(true);
      expect(mapDialog!.textContent).toContain('1 chain · 2 chats');
      expect(mapDialog!.textContent).toContain('You are here');
      expect(mapDialog!.textContent).toContain('OG');

      // Passive title sync updates title on revisit
      currentTitle = 'Project Alpha Renamed Live';
      bus.emit('route:change', {
        url: location.href,
        pathname: '/prompts/prompt_alpha_02',
        search: '',
        prevUrl: location.href,
        prevPathname: '/prompts/prompt_alpha_02',
        source: 'pushState',
      });
      await new Promise((r) => setTimeout(r, 20));
      const refreshed = await scoped.getData<LineageStore>(
        LINEAGE_DATA_KEY,
        createEmptyLineageStore()
      );
      expect(refreshed.nodes['prompt_alpha_02'].title).toBe('Project Alpha Renamed Live');

      // Live title sync also fires on generation completion (net:rpc-complete generate)
      currentTitle = 'Project Alpha After Generation';
      bus.emit('net:rpc-complete', {
        kind: 'generate',
        status: 200,
        resText: '',
        url: location.href,
        reqBodyText: '',
        preDomTokens: null,
        preModel: null,
        chatId: 'prompt_alpha_02',
        chatTitle: currentTitle,
        transport: 'fetch',
      });
      await new Promise((r) => setTimeout(r, 20));
      const afterGen = await scoped.getData<LineageStore>(
        LINEAGE_DATA_KEY,
        createEmptyLineageStore()
      );
      expect(afterGen.nodes['prompt_alpha_02'].title).toBe('Project Alpha After Generation');
    } finally {
      await manager.disposeAll();
      expect(badges.size).toBe(0);
    }
  });
});

describe('handoff-workflow lineage: chainNames, notes, display title, filtering, and backward compat', () => {
  it('loads legacy lineage objects without chainNames or note cleanly', () => {
    const legacyRaw = {
      version: 1,
      nodes: {
        prompt_alpha_01: {
          id: 'prompt_alpha_01',
          title: 'Project Alpha OG',
          createdAt: 1000,
          updatedAt: 1000,
        },
        prompt_alpha_02: {
          id: 'prompt_alpha_02',
          title: '[TRANSFERRED] Project Alpha Step 2',
          createdAt: 2000,
          updatedAt: 2000,
        },
      },
      edges: [
        {
          id: 'prompt_alpha_01->prompt_alpha_02',
          fromId: 'prompt_alpha_01',
          toId: 'prompt_alpha_02',
          createdAt: 2000,
          template: 'coding',
        },
      ],
    };

    const normalized = normalizeLineageStore(legacyRaw);
    expect(normalized.version).toBe(1);
    expect(normalized.chainNames).toBeUndefined();
    expect(normalized.nodes['prompt_alpha_01'].note).toBeUndefined();
    expect(normalized.edges).toHaveLength(1);
  });

  it('supports setChainName, setNodeNote, cleanDisplayTitle, and getChainDisplayTitle priority', () => {
    let store = createEmptyLineageStore();
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: '[TRANSFERRED] Project Alpha OG',
      toTitle: 'Untitled prompt',
      createdAt: 1000,
    }).store;

    expect(cleanDisplayTitle('[TRANSFERRED] Project Alpha OG')).toBe('Project Alpha OG');
    expect(cleanDisplayTitle('[MOVED] Project Alpha OG', '[MOVED] ')).toBe('Project Alpha OG');

    // Latest node is placeholder -> falls back to root clean title
    let [chain] = getLineageChains(store);
    expect(getChainDisplayTitle(chain, store)).toBe('Project Alpha OG');

    // Sync real title onto latest node -> latest node title wins over root
    const synced = syncNodeTitle(store, 'prompt_alpha_02', '[TRANSFERRED] Project Alpha v2', 3000);
    expect(synced.changed).toBe(true);
    store = synced.store;
    [chain] = getLineageChains(store);
    expect(getChainDisplayTitle(chain, store)).toBe('Project Alpha v2');

    // syncNodeTitle ignores placeholder titles
    expect(syncNodeTitle(store, 'prompt_alpha_02', 'Untitled prompt').changed).toBe(false);
    expect(syncNodeTitle(store, 'prompt_alpha_02', '   ').changed).toBe(false);

    // Custom chain name wins over latest node title
    store = setChainName(store, 'prompt_alpha_01', '  Alpha Launch Track  ');
    expect(store.chainNames?.['prompt_alpha_01']).toBe('Alpha Launch Track');
    [chain] = getLineageChains(store);
    expect(getChainDisplayTitle(chain, store)).toBe('Alpha Launch Track');

    // Blank chain name clears override and returns to automatic latest title
    store = setChainName(store, 'prompt_alpha_01', '   ');
    expect(store.chainNames?.['prompt_alpha_01']).toBeUndefined();
    [chain] = getLineageChains(store);
    expect(getChainDisplayTitle(chain, store)).toBe('Project Alpha v2');

    // setNodeNote trims, collapses newlines, and clears on blank
    store = setNodeNote(store, 'prompt_alpha_02', '  Added schema\nmigration tests  ');
    expect(store.nodes['prompt_alpha_02'].note).toBe('Added schema migration tests');
    // syncNodeTitle preserves existing note and chainNames
    store = setChainName(store, 'prompt_alpha_01', 'Alpha Track');
    const resynced = syncNodeTitle(store, 'prompt_alpha_02', 'Project Alpha v3', 4000);
    expect(resynced.store.nodes['prompt_alpha_02'].note).toBe('Added schema migration tests');
    expect(resynced.store.chainNames?.['prompt_alpha_01']).toBe('Alpha Track');

    const cleared = setNodeNote(resynced.store, 'prompt_alpha_02', '  ');
    expect(cleared.nodes['prompt_alpha_02'].note).toBeUndefined();
    expect(setNodeNote(cleared, 'prompt_missing_01', 'noop')).toBe(cleared);
  });

  it('filterChains matches custom chain names, node titles, notes, templates, and saved brief text', () => {
    let store = createEmptyLineageStore();
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha Kickoff',
      toTitle: 'Project Alpha Implementation',
      createdAt: 1000,
      template: 'coding',
      historyId: 'hf_alpha_01',
      note: 'Refactored auth token flow',
    }).store;
    store = addLineageLink(store, {
      fromId: 'prompt_beta_01',
      toId: 'prompt_beta_02',
      fromTitle: 'Project Beta Research',
      toTitle: 'Project Beta Summary',
      createdAt: 5000,
      template: 'universal',
      historyId: 'hf_beta_01',
      briefPreview: 'Executive brief covering quarterly telemetry',
    }).store;
    store = setChainName(store, 'prompt_alpha_01', 'Core Engine Track');

    const chains = getLineageChains(store);
    // Most recently active chain first
    expect(chains.map((c) => c.rootNode.id)).toEqual(['prompt_beta_01', 'prompt_alpha_01']);

    const historyByPromptId: Record<string, string> = {
      prompt_alpha_02: 'Detailed handoff brief: resolved WebSocket reconnect jitter bug.',
      prompt_beta_02: 'Executive brief covering quarterly telemetry metrics.',
    };

    // Custom chain name match
    expect(
      filterChains(chains, store, 'core engine', historyByPromptId).map((c) => c.rootNode.id)
    ).toEqual(['prompt_alpha_01']);

    // Node title match
    expect(
      filterChains(chains, store, 'beta summary', historyByPromptId).map((c) => c.rootNode.id)
    ).toEqual(['prompt_beta_01']);

    // Step note match
    expect(
      filterChains(chains, store, 'auth token', historyByPromptId).map((c) => c.rootNode.id)
    ).toEqual(['prompt_alpha_01']);

    // Template match
    expect(
      filterChains(chains, store, 'coding / repo', historyByPromptId).map((c) => c.rootNode.id)
    ).toEqual(['prompt_alpha_01']);

    // Saved brief text match
    expect(
      filterChains(chains, store, 'websocket reconnect', historyByPromptId).map((c) => c.rootNode.id)
    ).toEqual(['prompt_alpha_01']);

    // Empty query returns all chains in sorted order
    expect(filterChains(chains, store, '   ', historyByPromptId)).toHaveLength(2);
  });

  it('flattenChainSteps assigns sequential #1..#N step numbers', () => {
    let store = createEmptyLineageStore();
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha',
      toTitle: 'Project Alpha',
      createdAt: 1000,
    }).store;
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_02',
      toId: 'prompt_alpha_03',
      toTitle: 'Project Alpha',
      createdAt: 2000,
    }).store;

    const [chain] = getLineageChains(store);
    const steps = flattenChainSteps(chain);
    expect(steps.map((s) => [s.stepNumber, s.node.id])).toEqual([
      [1, 'prompt_alpha_01'],
      [2, 'prompt_alpha_02'],
      [3, 'prompt_alpha_03'],
    ]);
  });
});

describe('handoff-workflow lineage-ui DOM behavior', () => {
  function buildSampleFixture(): {
    store: LineageStore;
    history: HandoffHistoryEntry[];
  } {
    let store = createEmptyLineageStore();
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: '[TRANSFERRED] Project Alpha OG',
      toTitle: '[TRANSFERRED] Project Alpha Step 2',
      createdAt: 1000,
      template: 'coding',
      charCount: 180,
      historyId: 'hf_alpha_02',
      note: 'Completed API contract',
    }).store;
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_02',
      toId: 'prompt_alpha_03',
      toTitle: 'Project Alpha Final',
      createdAt: 2000,
      template: 'universal',
      charCount: 220,
      historyId: 'hf_alpha_03',
      note: 'Shipped UI polish',
    }).store;

    const history: HandoffHistoryEntry[] = [
      {
        id: 'hf_alpha_02',
        text: 'Brief #2: Migrated storage layer with <img src=x onerror=alert(1)> safely escaped.',
        createdAt: 1000,
        sourceTitle: 'Project Alpha OG',
        templateId: 'coding',
      },
      {
        id: 'hf_alpha_03',
        text: 'Brief #3: Final verification checklist for Project Alpha deployment.',
        createdAt: 2000,
        sourceTitle: 'Project Alpha Step 2',
        templateId: 'universal',
      },
    ];
    return { store, history };
  }

  it('LineageQuickJumpPopover renders full #1..#N mini-timeline, native <a> links, and safe Copy Brief button', () => {
    const { store: initialStore, history } = buildSampleFixture();
    const store = setChainName(initialStore, 'prompt_alpha_01', 'Alpha Release');
    const timers = new PluginDisposables();
    const mounted = new Map<string, HTMLElement>();
    const onNavigate = vi.fn();
    const onCopyBrief = vi.fn();
    const onOpenFullMap = vi.fn();

    const popover = new LineageQuickJumpPopover({
      getStore: () => store,
      getCurrentChatId: () => 'prompt_alpha_02',
      getRenamePrefix: () => '[TRANSFERRED] ',
      getHistorySync: () => history,
      onCopyBrief,
      onNavigate,
      onOpenFullMap,
      mountFloatingPanel: (id, el) => mounted.set(id, el),
      unmountFloatingPanel: (id) => mounted.delete(id),
      timers,
    });

    const anchor = document.createElement('button');
    popover.open(anchor);

    const el = mounted.get('lineage-popover');
    expect(el).toBeDefined();
    expect(el!.textContent).toContain('Alpha Release');
    expect(el!.textContent).toContain('Step 2 of 3');
    expect(el!.textContent).toContain('← Prev');
    expect(el!.textContent).toContain('Next →');

    // Renders full #1..#3 mini-timeline
    const items = el!.querySelectorAll('.aispp-lineage-tl-item');
    expect(items).toHaveLength(3);
    expect(el!.textContent).toContain('#1');
    expect(el!.textContent).toContain('#2');
    expect(el!.textContent).toContain('#3');
    expect(el!.textContent).toContain('Completed API contract');
    expect(el!.textContent).toContain('Shipped UI polish');
    expect(items[1].classList.contains('is-current')).toBe(true);

    // Native <a href="/prompts/..."> links with rel="noopener"
    const step1Link = el!.querySelector<HTMLAnchorElement>('a[href="/prompts/prompt_alpha_01"]');
    expect(step1Link).toBeTruthy();
    expect(step1Link!.getAttribute('rel')).toBe('noopener');

    // Ctrl+click does NOT call preventDefault() or onNavigate
    const ctrlEv = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
    step1Link!.dispatchEvent(ctrlEv);
    expect(ctrlEv.defaultPrevented).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(popover.isOpen()).toBe(true);

    // Middle-click does NOT call preventDefault() or onNavigate
    const midEv = new MouseEvent('click', { bubbles: true, cancelable: true, button: 1 });
    step1Link!.dispatchEvent(midEv);
    expect(midEv.defaultPrevented).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();

    // Mini Copy button copies brief without navigating or closing popover
    const copyBtn = items[1].querySelector<HTMLButtonElement>('.aispp-lineage-tl-copy');
    expect(copyBtn).toBeTruthy();
    copyBtn!.click();
    expect(onCopyBrief).toHaveBeenCalledWith(history[0].text);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(popover.isOpen()).toBe(true);

    // Plain left-click calls preventDefault(), closes popover, and navigates SPA
    const plainEv = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    step1Link!.dispatchEvent(plainEv);
    expect(plainEv.defaultPrevented).toBe(true);
    expect(onNavigate).toHaveBeenCalledWith('prompt_alpha_01');
    expect(popover.isOpen()).toBe(false);

    timers.disposeAll();
  });

  it('LineageMapModal supports native <a> links, brief preview without innerHTML, brief search, inline rename, and step notes', async () => {
    const fixture = buildSampleFixture();
    let store = fixture.store;
    const history = fixture.history;
    const timers = new PluginDisposables();
    const dialogs = new Map<string, HTMLDialogElement>();
    const onNavigate = vi.fn();
    const onCopyBrief = vi.fn(async () => {});

    const modal = new LineageMapModal({
      getStore: () => store,
      getHistory: async () => history,
      getCurrentChatId: () => 'prompt_alpha_02',
      getCurrentChatTitle: () => 'Project Alpha Step 2',
      getRenamePrefix: () => '[TRANSFERRED] ',
      onManualLink: async () => ({ ok: true }),
      onRemoveEdge: async () => {},
      onRemoveNode: async () => {},
      onRenameChain: async (rootId, name) => {
        store = setChainName(store, rootId, name);
      },
      onSetNodeNote: async (promptId, note) => {
        store = setNodeNote(store, promptId, note);
      },
      onNavigate,
      onCopyBrief,
      mountDialog: (id, dlg) => {
        Object.assign(dlg, {
          showModal: () => dlg.setAttribute('open', ''),
          close: () => dlg.removeAttribute('open'),
        });
        dialogs.set(id, dlg);
      },
      unmountDialog: (id) => dialogs.delete(id),
      timers,
    });

    await modal.open();
    const dlg = dialogs.get('lineage-map')!;
    expect(dlg).toBeDefined();

    // Sidebar displays latest title (not stale OG) + OG subtitle + native <a> row
    const sidebarItem = dlg.querySelector<HTMLAnchorElement>('.aispp-lineage-chain-item');
    expect(sidebarItem).toBeTruthy();
    expect(sidebarItem!.tagName).toBe('A');
    expect(sidebarItem!.getAttribute('href')).toBe('/prompts/prompt_alpha_03');
    expect(sidebarItem!.getAttribute('rel')).toBe('noopener');
    expect(sidebarItem!.textContent).toContain('Project Alpha Final');
    expect(sidebarItem!.textContent).toContain('OG: Project Alpha OG');

    // Ctrl+click on sidebar chain row does NOT call preventDefault()
    const sidebarCtrl = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: true,
    });
    sidebarItem!.dispatchEvent(sidebarCtrl);
    expect(sidebarCtrl.defaultPrevented).toBe(false);

    // Step cards show #1, #2, #3 badges and native <a href="/prompts/..."> Open links
    const stepBadges = Array.from(dlg.querySelectorAll('.aispp-lineage-step-badge')).map(
      (b) => b.textContent
    );
    expect(stepBadges).toEqual(['#1', '#2', '#3']);

    const openLink = dlg.querySelector<HTMLAnchorElement>(
      '.aispp-lineage-open-link[href="/prompts/prompt_alpha_01"]'
    );
    expect(openLink).toBeTruthy();
    expect(openLink!.getAttribute('rel')).toBe('noopener');

    // Ctrl+click on Open link does NOT preventDefault or navigate SPA
    const openCtrl = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: true,
    });
    openLink!.dispatchEvent(openCtrl);
    expect(openCtrl.defaultPrevented).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();

    // Preview Brief toggle expands/collapses safely with zero innerHTML (no injected <img>)
    const step2Card = dlg.querySelector<HTMLElement>(
      '.aispp-lineage-node-card[data-prompt-id="prompt_alpha_02"]'
    )!;
    const previewBtn = Array.from(step2Card.querySelectorAll('button')).find(
      (b) => b.textContent === 'Preview Brief'
    )!;
    expect(previewBtn).toBeTruthy();
    previewBtn.click();

    const previewBody = dlg.querySelector<HTMLElement>('.aispp-lineage-brief-body');
    expect(previewBody).toBeTruthy();
    expect(previewBody!.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(previewBody!.querySelector('img')).toBeNull();

    // Collapsing brief preview removes panel
    const hideBtn = Array.from(
      dlg
        .querySelector<HTMLElement>('.aispp-lineage-node-card[data-prompt-id="prompt_alpha_02"]')!
        .querySelectorAll('button')
    ).find((b) => b.textContent === 'Hide Brief')!;
    hideBtn.click();
    expect(dlg.querySelector('.aispp-lineage-brief-body')).toBeNull();

    // Search input matches inside brief text and displays Brief match badge
    const searchInput = dlg.querySelector<HTMLInputElement>('.aispp-lineage-search')!;
    expect(searchInput.placeholder).toBe('Filter chains, titles, notes, or briefs...');
    searchInput.value = 'migrated storage layer';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(dlg.textContent).toContain('Brief match');
    searchInput.value = '';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));

    // Inline chain rename saves on Enter and updates store + header
    const renameBtn = Array.from(dlg.querySelectorAll('button')).find(
      (b) => b.textContent === '✏️ Rename'
    )!;
    renameBtn.click();
    const renameInput = dlg.querySelector<HTMLInputElement>('.aispp-lineage-rename-input')!;
    expect(renameInput).toBeTruthy();
    renameInput.value = 'Project Alpha Master';
    renameInput.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(store.chainNames?.['prompt_alpha_01']).toBe('Project Alpha Master');
    expect(dlg.querySelector('.aispp-lineage-canvas-title')?.textContent).toBe(
      'Project Alpha Master'
    );

    // Inline step note saves cleanly via Save button
    const step1Card = dlg.querySelector<HTMLElement>(
      '.aispp-lineage-node-card[data-prompt-id="prompt_alpha_01"]'
    )!;
    const noteBtn = Array.from(step1Card.querySelectorAll('button')).find(
      (b) => b.textContent === '📝 Note'
    )!;
    noteBtn.click();
    const noteInput = dlg.querySelector<HTMLInputElement>('.aispp-lineage-note-input')!;
    expect(noteInput).toBeTruthy();
    noteInput.value = 'Initial architecture design';
    const saveNoteBtn = Array.from(
      dlg.querySelectorAll('.aispp-lineage-note-editor button')
    ).find((b) => b.textContent === 'Save') as HTMLButtonElement;
    saveNoteBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(store.nodes['prompt_alpha_01'].note).toBe('Initial architecture design');
    expect(dlg.textContent).toContain('Initial architecture design');

    // Plain left-click on Open link closes modal and calls onNavigate
    const freshOpenLink = dlg.querySelector<HTMLAnchorElement>(
      '.aispp-lineage-open-link[href="/prompts/prompt_alpha_01"]'
    )!;
    const plainOpenEv = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    freshOpenLink.dispatchEvent(plainOpenEv);
    expect(plainOpenEv.defaultPrevented).toBe(true);
    expect(onNavigate).toHaveBeenCalledWith('prompt_alpha_01');
    expect(modal.isOpen()).toBe(false);

    modal.dispose();
    timers.disposeAll();
  });

  it('renders ~X tok brief, chain summary strip, per-step telemetry chips, and omits zero clutter on legacy nodes', async () => {
    const BASE_TS = 1_750_000_000_000;
    const MIN = 60_000;
    const HR = 60 * MIN;

    let store = createEmptyLineageStore();
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha OG',
      toTitle: 'Project Alpha Step 2',
      createdAt: BASE_TS + 2 * HR,
      template: 'coding',
      charCount: 27_700,
    }).store;
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_02',
      toId: 'prompt_alpha_03',
      toTitle: 'Project Alpha Legacy Step 3',
      createdAt: BASE_TS + 4 * HR,
      template: 'universal',
    }).store;

    const statsMap = {
      prompt_alpha_01: {
        promptId: 'prompt_alpha_01',
        firstSeenAt: BASE_TS,
        lastActiveAt: BASE_TS + 2 * HR,
        transferredAt: BASE_TS + 2 * HR,
        activeDurationMs: 105 * MIN, // 1h 45m
        turns: 32,
        peakContextTokens: 96_400,
        totalTokens: 1_450_000,
        totalInputTokens: 1_100_000,
        totalOutputTokens: 200_000,
        totalThinkingTokens: 150_000,
        estimatedCostUsd: 2.1,
        modelsUsed: ['gemini-4-neon', 'gemini-4-helium'],
        canceledTurns: 1,
        safetyTurns: 0,
      },
      prompt_alpha_02: {
        promptId: 'prompt_alpha_02',
        firstSeenAt: BASE_TS + 2 * HR,
        lastActiveAt: BASE_TS + 3 * HR,
        activeDurationMs: 30 * MIN,
        turns: 12,
        peakContextTokens: 128_400,
        totalTokens: 370_000,
        totalInputTokens: 300_000,
        totalOutputTokens: 50_000,
        totalThinkingTokens: 20_000,
        estimatedCostUsd: 0.55,
        modelsUsed: ['gemini-4-neon'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
    };

    const timers = new PluginDisposables();
    const dialogs = new Map<string, HTMLDialogElement>();
    const panels = new Map<string, HTMLElement>();

    const modal = new LineageMapModal({
      getStore: () => store,
      getChatStats: () => statsMap,
      getHistory: async () => [],
      getCurrentChatId: () => 'prompt_alpha_02',
      getCurrentChatTitle: () => 'Project Alpha Step 2',
      getRenamePrefix: () => '[TRANSFERRED] ',
      onManualLink: async () => ({ ok: true }),
      onRemoveEdge: async () => {},
      onRemoveNode: async () => {},
      onCopyBrief: async () => {},
      mountDialog: (id, dlg) => {
        Object.assign(dlg, {
          showModal: () => dlg.setAttribute('open', ''),
          close: () => dlg.removeAttribute('open'),
        });
        dialogs.set(id, dlg);
      },
      unmountDialog: (id) => dialogs.delete(id),
      timers,
    });

    await modal.open();
    const dlg = dialogs.get('lineage-map')!;

    // Left sidebar shows crisp chat + turn counts
    const sidebarItem = dlg.querySelector<HTMLElement>('.aispp-lineage-chain-item')!;
    expect(sidebarItem.textContent).toContain('3 chats · 44 turns');

    // Chain summary strip renders aggregated telemetry with plain-English size/quota labels
    const summaryStrip = dlg.querySelector<HTMLElement>('.aispp-lineage-summary-strip')!;
    expect(summaryStrip).toBeTruthy();
    expect(summaryStrip.textContent).toContain('3 chats');
    expect(summaryStrip.textContent).toContain('44 turns');
    expect(summaryStrip.textContent).toContain('224.8K total size');
    expect(summaryStrip.textContent).not.toContain('max size');
    expect(summaryStrip.textContent).toContain('1.82M quota used');
    expect(summaryStrip.textContent).not.toContain('peak ctx');
    expect(summaryStrip.textContent).not.toContain('total tok');
    expect(summaryStrip.textContent).toContain('Active 2h 15m');
    expect(summaryStrip.textContent).toContain('~$2.65');
    expect(summaryStrip.textContent).toContain('neon');
    expect(summaryStrip.textContent).toContain('helium');

    const summaryTotalSizeChip = Array.from(
      summaryStrip.querySelectorAll('.aispp-lineage-stat-chip')
    ).find((el) => el.textContent?.includes('224.8K total size'))!;
    expect(summaryTotalSizeChip.getAttribute('title')).toBe(
      "Sum of each chat's size across 3 chats (largest single chat: 128.4K)"
    );

    const summaryQuotaChip = Array.from(
      summaryStrip.querySelectorAll('.aispp-lineage-stat-chip')
    ).find((el) => el.textContent?.includes('1.82M quota used'))!;
    expect(summaryQuotaChip.getAttribute('title')).toBe(
      'Cumulative tokens used across all turns (each turn re-sends prior chat history). In: 1.40M · Out: 250.0K · Think: 170.0K'
    );

    // Step 2 brief size uses ~6.9K tok brief (NOT 27.7K chars) with char-count tooltip
    const step2Card = dlg.querySelector<HTMLElement>(
      '.aispp-lineage-node-card[data-prompt-id="prompt_alpha_02"]'
    )!;
    const briefSizeEl = step2Card.querySelector<HTMLElement>('.aispp-lineage-node-size')!;
    expect(briefSizeEl.textContent).toBe('~6.9K tok brief');
    expect(briefSizeEl.getAttribute('title')).toBe('27,700 chars');
    expect(step2Card.textContent).not.toContain('27.7K chars');

    // Step 1 card renders full stat chips with plain-English size/quota labels and helpful tooltips
    const step1Card = dlg.querySelector<HTMLElement>(
      '.aispp-lineage-node-card[data-prompt-id="prompt_alpha_01"]'
    )!;
    const step1Stats = step1Card.querySelector<HTMLElement>('.aispp-lineage-node-stats')!;
    expect(step1Stats).toBeTruthy();
    expect(step1Stats.textContent).toContain('32 turns');
    expect(step1Stats.textContent).toContain('96.4K size');
    expect(step1Stats.textContent).toContain('1.45M quota');
    expect(step1Stats.textContent).toContain('Active 1h 45m');
    expect(step1Stats.textContent).toContain('~$2.10');
    expect(step1Stats.textContent).toContain('neon');
    expect(step1Stats.textContent).toContain('helium');

    const sizeChip = Array.from(step1Stats.querySelectorAll('.aispp-lineage-stat-chip')).find(
      (el) => el.textContent?.includes('96.4K size')
    )!;
    expect(sizeChip.getAttribute('title')).toBe(
      'Chat length (context window) shown at the top of AI Studio'
    );

    const quotaChip = Array.from(step1Stats.querySelectorAll('.aispp-lineage-stat-chip')).find(
      (el) => el.textContent?.includes('1.45M quota')
    )!;
    expect(quotaChip.getAttribute('title')).toBe(
      'Cumulative tokens used across all turns (each turn re-sends prior chat history). In: 1.10M · Out: 200.0K · Think: 150.0K'
    );

    // Legacy step 3 without stats renders cleanly with NO stat chip row / zero clutter
    const step3Card = dlg.querySelector<HTMLElement>(
      '.aispp-lineage-node-card[data-prompt-id="prompt_alpha_03"]'
    )!;
    expect(step3Card.querySelector('.aispp-lineage-node-stats')).toBeNull();
    expect(step3Card.textContent).not.toContain('0 turns');
    expect(step3Card.textContent).not.toContain('0 size');

    // Quick-Jump Popover renders compact turns + size micro-meta for tracked steps only
    const popover = new LineageQuickJumpPopover({
      getStore: () => store,
      getChatStats: () => statsMap,
      getCurrentChatId: () => 'prompt_alpha_02',
      getRenamePrefix: () => '[TRANSFERRED] ',
      onOpenFullMap: () => {},
      mountFloatingPanel: (id, el) => panels.set(id, el),
      unmountFloatingPanel: (id) => panels.delete(id),
      timers,
    });
    popover.open(document.createElement('button'));
    const popEl = panels.get('lineage-popover')!;
    const popItems = popEl.querySelectorAll('.aispp-lineage-tl-item');
    expect(popItems[0].textContent).toContain('32 turns · 96.4K size');
    expect(popItems[1].textContent).toContain('12 turns · 128.4K size');
    expect(popItems[2].querySelector('.aispp-lineage-tl-stats')).toBeNull();

    // Legacy chain with zero stats omits summary strip cleanly
    modal.dispose();
    const legacyModal = new LineageMapModal({
      getStore: () => store,
      getHistory: async () => [],
      getCurrentChatId: () => 'prompt_alpha_01',
      getCurrentChatTitle: () => 'Project Alpha OG',
      getRenamePrefix: () => '[TRANSFERRED] ',
      onManualLink: async () => ({ ok: true }),
      onRemoveEdge: async () => {},
      onRemoveNode: async () => {},
      onCopyBrief: async () => {},
      mountDialog: (id, d) => {
        Object.assign(d, {
          showModal: () => d.setAttribute('open', ''),
          close: () => d.removeAttribute('open'),
        });
        dialogs.set(id, d);
      },
      unmountDialog: (id) => dialogs.delete(id),
      timers,
    });
    await legacyModal.open();
    const legacyDlg = dialogs.get('lineage-map')!;
    expect(legacyDlg.querySelector('.aispp-lineage-summary-strip')).toBeNull();
    expect(legacyDlg.querySelector('.aispp-lineage-node-stats')).toBeNull();

    popover.close();
    legacyModal.dispose();
    timers.disposeAll();
  });

  it('read-only peek of an already-transferred chat does not bump lastActiveAt or chain sort order', async () => {
    const OLD_TS = 1_740_000_000_000;
    const NEWER_TS = 1_750_000_000_000;

    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const quickActions = new Map<string, QuickActionDef>();
    const dialogs = new Map<string, HTMLDialogElement>();
    const badges = new Map<string, PillBadgeOptions>();

    let store = createEmptyLineageStore();
    store = addLineageLink(store, {
      fromId: 'prompt_old_01',
      toId: 'prompt_old_02',
      fromTitle: 'Old Chain Step 1',
      toTitle: 'Old Chain Step 2',
      createdAt: OLD_TS,
    }).store;
    store = addLineageLink(store, {
      fromId: 'prompt_new_01',
      toId: 'prompt_new_02',
      fromTitle: 'New Chain Step 1',
      toTitle: 'New Chain Step 2',
      createdAt: NEWER_TS,
    }).store;

    const initialStats: ChatStatsMap = {
      prompt_old_01: {
        promptId: 'prompt_old_01',
        firstSeenAt: OLD_TS - 3600_000,
        lastActiveAt: OLD_TS,
        transferredAt: OLD_TS,
        activeDurationMs: 1800_000,
        turns: 14,
        peakContextTokens: 82_000,
        totalTokens: 540_000,
        totalInputTokens: 450_000,
        totalOutputTokens: 60_000,
        totalThinkingTokens: 30_000,
        estimatedCostUsd: 0.95,
        modelsUsed: ['gemini-4-neon'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
    };

    const scoped = storage.createScoped('handoff-workflow', {});
    await scoped.setData(LINEAGE_DATA_KEY, store);
    await scoped.setData(CHAT_STATS_DATA_KEY, initialStats);

    const ui: ShadowUiHost = {
      toast: vi.fn(),
      mountFloatingPanel: vi.fn(),
      unmountFloatingPanel: vi.fn(),
      registerToolbarButton: vi.fn(),
      unregisterToolbarButton: vi.fn(),
      registerQuickAction: vi.fn((def) => quickActions.set(def.id, def)),
      unregisterQuickAction: vi.fn((id) => quickActions.delete(id)),
      setPillBadge: vi.fn((id, badge) => {
        if (!badge) badges.delete(id);
        else badges.set(id, badge);
      }),
      mountDialog: vi.fn((id, el) => {
        Object.assign(el, {
          showModal: () => el.setAttribute('open', ''),
          close: () => el.removeAttribute('open'),
        });
        dialogs.set(id, el);
      }),
      unmountDialog: vi.fn((id) => dialogs.delete(id)),
      addStyleSheet: vi.fn(),
      removeStyleSheet: vi.fn(),
      openSettingsDrawer: vi.fn(),
      closeSettingsDrawer: vi.fn(),
      resetLauncherPosition: vi.fn(async () => {}),
      isOwnNode: () => false,
    };

    // Peek at the already-transferred old chat (even with AI Studio showing "[TRANSFERRED] " prefix)
    window.history.replaceState({}, '', '/prompts/prompt_old_01');
    const manager = new PluginManager({
      bus,
      bridge: { setFlag: vi.fn(), setFlags: vi.fn(), requestStats: vi.fn() },
      storage,
      ui,
      adapter: {
        selectors: {
          getCurrentChatTitle: () => '[TRANSFERRED] Old Chain Step 1',
          isNewChatPath: (p = location.pathname) => /^\/prompts\/new_chat\/?$/.test(p),
          readModelForMeter: () => 'gemini-4-neon',
          getHeaderTokenCount: () => 82_000,
          findModelTurns: () => new Array(14).fill(document.createElement('div')),
          extractMarkdownFromRpcPayload: () => '',
          hasCodeBlockCopyButton: () => false,
          findUserTurns: () => [],
        } as never,
        actions: {
          setPromptText: vi.fn(async () => true),
          submitPrompt: vi.fn(async () => true),
          waitForStreamComplete: vi.fn(),
          getLastResponseMarkdown: vi.fn(() => ''),
          getModelTurns: vi.fn(() => []),
          navigateToNewChat: vi.fn(async () => true),
        } as never,
      },
    });

    manager.register(handoffPlugin);
    await manager.boot();

    try {
      // Simulate opening the pill badge, visibilitychange, opening Lineage Map, and navigating away
      const badge = badges.get('handoff-workflow:lineage');
      expect(badge).toBeDefined();
      await badge!.onClick(document.createElement('button'));
      document.dispatchEvent(new Event('visibilitychange'));

      const mapAction = Array.from(quickActions.values()).find(
        (a) => a.label === 'Chat Lineage Map'
      )!;
      await mapAction.onClick();

      // Navigate away to another chat
      window.history.replaceState({}, '', '/prompts/prompt_new_02');
      bus.emit('route:change', {
        url: location.href,
        pathname: '/prompts/prompt_new_02',
        search: '',
        prevUrl: 'https://aistudio.google.com/prompts/prompt_old_01',
        prevPathname: '/prompts/prompt_old_01',
        source: 'pushState',
      });
      await new Promise((r) => setTimeout(r, 30));

      const afterStats = await scoped.getData<ChatStatsMap>(CHAT_STATS_DATA_KEY, {});
      expect(afterStats['prompt_old_01'].lastActiveAt).toBe(OLD_TS);
      expect(afterStats['prompt_old_01'].activeDurationMs).toBe(1800_000);

      const afterLineage = await scoped.getData<LineageStore>(
        LINEAGE_DATA_KEY,
        createEmptyLineageStore()
      );
      expect(afterLineage.nodes['prompt_old_01'].updatedAt).toBe(OLD_TS);
      const chains = getLineageChains(afterLineage);
      // Newer chain MUST remain first in sidebar sort order
      expect(chains.map((c) => c.rootNode.id)).toEqual(['prompt_new_01', 'prompt_old_01']);
    } finally {
      await manager.disposeAll();
      storage.dispose();
    }
  });
});

describe('handoff-workflow lineage-ui: formatDateWithAge & unified surface timestamps', () => {
  it('formats same-day, different-day, prior-year, and invalid timestamps concisely', () => {
    // Sun, Dec 27, 2026 11:31:00 AM local time
    const now = new Date(2026, 11, 27, 11, 31, 0).getTime();

    // Same calendar day < 1m
    const justNowTs = new Date(2026, 11, 27, 11, 30, 40).getTime();
    expect(formatDateWithAge(justNowTs, now)).toBe('11:30 AM · just now');

    // Same calendar day 2m ago
    const twoMinTs = new Date(2026, 11, 27, 11, 29, 0).getTime();
    expect(formatDateWithAge(twoMinTs, now)).toBe('11:29 AM · 2m ago');

    // Yesterday 21h ago (different calendar day, same year)
    const twentyOneHrTs = new Date(2026, 11, 26, 14, 31, 0).getTime();
    expect(formatDateWithAge(twentyOneHrTs, now)).toBe('Dec 26 · 21h ago');

    // Multi-day 2d ago (same year)
    const twoDaysTs = new Date(2026, 11, 25, 11, 31, 0).getTime();
    expect(formatDateWithAge(twoDaysTs, now)).toBe('Dec 25 · 2d ago');

    // Prior year
    const priorYearTs = new Date(2025, 11, 25, 10, 0, 0).getTime();
    expect(formatDateWithAge(priorYearTs, now)).toBe('Dec 25, 2025 · 1y ago');

    // Invalid / missing timestamps omit cleanly
    expect(formatDateWithAge(0, now)).toBe('');
    expect(formatDateWithAge(-1000, now)).toBe('');
    expect(formatDateWithAge(Number.NaN, now)).toBe('');
    expect(formatDateWithAge(Number.POSITIVE_INFINITY, now)).toBe('');
    expect(formatDateWithAge(undefined as unknown as number, now)).toBe('');
  });

  it('renders date + age with full localized tooltip and lastActiveAt preference in popover and map', async () => {
    const now = Date.now();
    const MIN = 60_000;
    const HR = 60 * MIN;
    const DAY = 24 * HR;

    const step1ActiveTs = now - 2 * DAY;
    const step2ActiveTs = now - 2 * MIN;
    const edgeTs = now - 10 * MIN;

    let store = createEmptyLineageStore();
    store = addLineageLink(store, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha',
      toTitle: 'Project Alpha v2',
      createdAt: edgeTs,
    }).store;

    const chatStats: ChatStatsMap = {
      prompt_alpha_01: {
        promptId: 'prompt_alpha_01',
        firstSeenAt: step1ActiveTs - HR,
        lastActiveAt: step1ActiveTs,
        activeDurationMs: 600_000,
        turns: 3,
        peakContextTokens: 12_000,
        totalTokens: 20_000,
        totalInputTokens: 16_000,
        totalOutputTokens: 3_000,
        totalThinkingTokens: 1_000,
        estimatedCostUsd: 0.05,
        modelsUsed: ['gemini-4-neon'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
      prompt_alpha_02: {
        promptId: 'prompt_alpha_02',
        firstSeenAt: step2ActiveTs - HR,
        lastActiveAt: step2ActiveTs,
        activeDurationMs: 300_000,
        turns: 2,
        peakContextTokens: 18_000,
        totalTokens: 25_000,
        totalInputTokens: 20_000,
        totalOutputTokens: 4_000,
        totalThinkingTokens: 1_000,
        estimatedCostUsd: 0.06,
        modelsUsed: ['gemini-4-neon'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
    };

    const timers = new PluginDisposables();
    let mountedPopover: HTMLElement | null = null;
    let mountedDialog: HTMLDialogElement | null = null;

    const popover = new LineageQuickJumpPopover({
      getStore: () => store,
      getChatStats: () => chatStats,
      getCurrentChatId: () => 'prompt_alpha_02',
      getRenamePrefix: () => '[TRANSFERRED] ',
      onOpenFullMap: vi.fn(),
      mountFloatingPanel: (_id, el) => {
        mountedPopover = el;
      },
      unmountFloatingPanel: () => {
        mountedPopover = null;
      },
      timers,
    });

    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    popover.open(anchor);

    try {
      expect(mountedPopover).not.toBeNull();
      const popTimes = mountedPopover!.querySelectorAll('.aispp-lineage-pop-row-meta');
      expect(popTimes.length).toBe(2);
      expect(popTimes[0].textContent).toBe(formatDateWithAge(step1ActiveTs, now));
      expect(popTimes[0].getAttribute('title')).toBe(formatTooltipDateTime(step1ActiveTs));
      expect(popTimes[1].textContent).toBe(formatDateWithAge(step2ActiveTs, now));
      expect(popTimes[1].getAttribute('title')).toBe(formatTooltipDateTime(step2ActiveTs));
      // Timestamp lives in the pills/meta row, not squeezing the title row
      expect(mountedPopover!.querySelector('.aispp-lineage-tl-top .aispp-lineage-pop-row-meta')).toBeNull();
    } finally {
      popover.close();
      anchor.remove();
    }

    const modal = new LineageMapModal({
      getStore: () => store,
      getChatStats: () => chatStats,
      getHistory: async () => [],
      getCurrentChatId: () => 'prompt_alpha_02',
      getCurrentChatTitle: () => 'Project Alpha v2',
      getRenamePrefix: () => '[TRANSFERRED] ',
      onManualLink: async () => ({ ok: true }),
      onRemoveEdge: async () => {},
      onRemoveNode: async () => {},
      onCopyBrief: async () => {},
      mountDialog: (_id, el) => {
        Object.assign(el, {
          showModal: () => el.setAttribute('open', ''),
          close: () => el.removeAttribute('open'),
        });
        mountedDialog = el;
      },
      unmountDialog: () => {
        mountedDialog = null;
      },
      timers,
    });

    await modal.open('prompt_alpha_01');
    try {
      expect(mountedDialog).not.toBeNull();
      const sidebarTime = mountedDialog!.querySelector('.aispp-lineage-chain-time');
      expect(sidebarTime?.textContent).toBe(formatDateWithAge(step2ActiveTs, now));
      expect(sidebarTime?.getAttribute('title')).toBe(formatTooltipDateTime(step2ActiveTs));

      const cardDates = mountedDialog!.querySelectorAll('.aispp-lineage-node-date');
      expect(cardDates.length).toBe(2);
      expect(cardDates[0].textContent).toBe(formatDateWithAge(step1ActiveTs, now));
      expect(cardDates[0].getAttribute('title')).toBe(formatTooltipDateTime(step1ActiveTs));
      expect(cardDates[1].textContent).toBe(formatDateWithAge(step2ActiveTs, now));
      expect(cardDates[1].getAttribute('title')).toBe(formatTooltipDateTime(step2ActiveTs));
    } finally {
      modal.dispose();
      timers.disposeAll();
    }
  });
});
