import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { PillBadgeOptions, QuickActionDef, ShadowUiHost } from '../../src/core/types';
import { ShadowHostManager } from '../../src/core/ui/shadow-host';
import { plugin as handoffPlugin } from '../../src/plugins/handoff-workflow';
import {
  LINEAGE_DATA_KEY,
  PENDING_LINEAGE_KEY,
  addLineageLink,
  computePromptFingerprint,
  createEmptyLineageStore,
  extractPromptIdFromUrl,
  getChatLineagePosition,
  getLineageChains,
  removeEdge,
  removeNode,
  stripTransferPrefix,
  updateNodeTitle,
  type LineageStore,
  type PendingLineageLink,
} from '../../src/plugins/handoff-workflow/lineage';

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
      expect(await scoped.getData(PENDING_LINEAGE_KEY, null)).toBeNull();
      expect(toasts.some((t) => t.includes('Linked to "Project Alpha OG"'))).toBe(true);

      // Pill badge rendered for leaf node 2/2
      const badge = badges.get('handoff-workflow:lineage');
      expect(badge).toBeDefined();
      expect(badge!.text).toBe('⛓ 2/2');
      expect(badge!.tone).toBe('neutral');

      // Clicking badge opens Quick-Jump Popover with Previous link
      const anchor = document.createElement('button');
      await badge!.onClick(anchor);
      const popover = mountedPanels.get('handoff-workflow:lineage-popover');
      expect(popover).toBeDefined();
      expect(popover!.textContent).toContain('Step 2 of 2');
      expect(popover!.textContent).toContain('← Previous');
      expect(popover!.textContent).toContain('Project Alpha OG');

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
    } finally {
      await manager.disposeAll();
      expect(badges.size).toBe(0);
    }
  });
});
