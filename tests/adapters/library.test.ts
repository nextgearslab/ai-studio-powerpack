import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LIBRARY_BADGES_ATTR,
  LIBRARY_BUCKET_HEADER_ATTR,
  LIBRARY_COMPACT_ATTR,
  LIBRARY_NATIVE_UPDATED_ATTR,
  LIBRARY_PIN_BTN_ATTR,
  LIBRARY_PIN_CELL_ATTR,
  LIBRARY_PIN_COL_ATTR,
  LIBRARY_PIN_HEADER_ATTR,
  LIBRARY_PIN_WRAP_ATTR,
  LIBRARY_ROW_HIDDEN_ATTR,
  LIBRARY_ROW_META_ATTR,
  LIBRARY_STYLE_ATTR,
  LIBRARY_TOOLBAR_ATTR,
  LIBRARY_UPDATED_DISPLAY_ATTR,
  LIBRARY_UPDATED_ENHANCED_ATTR,
  aistudioAdapter,
  clearLibraryRowEnhancements,
  getLibraryElements,
  getLibraryRows,
  getLibrarySearchQuery,
  isLibraryRoute,
  mountLibraryToolbar,
  navigateToLibrary,
  openLibraryRow,
  scrollToLibraryBucket,
  setLibraryCompactMode,
  setLibraryRowHidden,
  syncLibraryRowBadges,
  syncLibraryRowBucket,
  syncLibraryRowPinButton,
  syncLibraryRowUpdatedCell,
} from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient } from '../../src/core/types';
import { ShadowHostManager } from '../../src/core/ui/shadow-host';
import { plugin as handoffPlugin } from '../../src/plugins/handoff-workflow';
import { plugin as realLinksPlugin } from '../../src/plugins/real-links';
import {
  CHAT_STATS_DATA_KEY,
  type ChatStatsMap,
} from '../../src/plugins/handoff-workflow/chat-stats';
import {
  LINEAGE_DATA_KEY,
  addLineageLink,
  createEmptyLineageStore,
  setChainName,
  setNodeNote,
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
      for (const k of list) store.delete(k);
    },
    addChangeListener(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

function mountSampleLibraryDom(
  rows: Array<{ title: string; promptId?: string | null; updated: string }>
): { libraryEl: HTMLElement; tableEl: HTMLElement; searchInput: HTMLInputElement } {
  document.body.innerHTML = '';

  const libraryEl = document.createElement('ms-library');

  const searchBar = document.createElement('ms-library-search-bar');
  const inputField = document.createElement('ms-input-field');
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.placeholder = 'Search history';
  inputField.appendChild(searchInput);
  searchBar.appendChild(inputField);

  const tableHost = document.createElement('ms-library-table');
  const table = document.createElement('table');

  const thead = document.createElement('thead');
  const headerTr = document.createElement('tr');
  headerTr.className = 'mat-mdc-header-row';
  const thName = document.createElement('th');
  thName.textContent = 'Name';
  const thUpdated = document.createElement('th');
  thUpdated.textContent = 'Updated';
  const thActions = document.createElement('th');
  headerTr.append(thName, thUpdated, thActions);
  thead.appendChild(headerTr);

  const tbody = document.createElement('tbody');
  for (const item of rows) {
    const tr = document.createElement('tr');
    tr.className = 'mat-mdc-row';

    const nameTd = document.createElement('td');
    nameTd.className = 'mat-column-name';
    if (item.promptId) {
      const a = document.createElement('a');
      a.href = `/prompts/${item.promptId}`;
      a.textContent = item.title;
      nameTd.appendChild(a);
    } else {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'name-btn';
      btn.textContent = item.title;
      nameTd.appendChild(btn);
    }

    const updatedTd = document.createElement('td');
    updatedTd.className = 'mat-column-updated';
    updatedTd.textContent = item.updated;

    const menuTd = document.createElement('td');
    const optionsMenu = document.createElement('ms-prompt-options-menu');
    menuTd.appendChild(optionsMenu);

    tr.append(nameTd, updatedTd, menuTd);
    tbody.appendChild(tr);
  }

  table.append(thead, tbody);
  tableHost.appendChild(table);
  libraryEl.append(searchBar, tableHost);
  document.body.appendChild(libraryEl);

  return { libraryEl, tableEl: tableHost, searchInput };
}

const mockBridge: MainBridgeClient = {
  setFlag: vi.fn(),
  setFlags: vi.fn(),
  requestStats: vi.fn(),
};

describe('AI Studio /library adapter', () => {
  afterEach(() => {
    clearLibraryRowEnhancements(document);
    document.getElementById('aispp-shadow-host')?.remove();
    document.body.innerHTML = '';
    history.replaceState({}, '', '/');
    vi.restoreAllMocks();
  });

  it('matches /library and /app/library routes accurately', () => {
    expect(isLibraryRoute('/library')).toBe(true);
    expect(isLibraryRoute('/library/')).toBe(true);
    expect(isLibraryRoute('/app/library')).toBe(true);
    expect(isLibraryRoute('/app/library/')).toBe(true);
    expect(isLibraryRoute('/u/1/library')).toBe(true);
    expect(isLibraryRoute('/library?sort=updated')).toBe(true);

    expect(isLibraryRoute('/prompts/new_chat')).toBe(false);
    expect(isLibraryRoute('/prompts/prompt_alpha_01')).toBe(false);
    expect(isLibraryRoute('/usage')).toBe(false);
    expect(isLibraryRoute('/')).toBe(false);
  });

  it('parses rows from ms-library-table, reads search query, mounts toolbar idempotently, and handles row navigation & badges cleanly', () => {
    const { tableEl, searchInput } = mountSampleLibraryDom([
      { title: 'Project Alpha', promptId: 'prompt_alpha_01', updated: '2 hours ago' },
      { title: '[TRANSFERRED] Project Beta', promptId: null, updated: 'Dec 20, 2026' },
    ]);

    const els = getLibraryElements(document);
    expect(els.libraryEl?.tagName).toBe('MS-LIBRARY');
    expect(els.tableEl).toBe(tableEl);
    expect(els.searchInputEl).toBe(searchInput);

    searchInput.value = 'Alpha';
    expect(getLibrarySearchQuery(document)).toBe('Alpha');

    const rows = getLibraryRows(document);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      index: 0,
      title: 'Project Alpha',
      promptId: 'prompt_alpha_01',
      updatedText: '2 hours ago',
    });
    expect(rows[1]).toMatchObject({
      index: 1,
      title: '[TRANSFERRED] Project Beta',
      promptId: null,
      updatedText: 'Dec 20, 2026',
    });

    // Mount toolbar right above ms-library-table (idempotent)
    const host = document.createElement('div');
    expect(mountLibraryToolbar(document, host)).toBe(true);
    expect(host.nextElementSibling).toBe(tableEl);
    expect(host.getAttribute(LIBRARY_TOOLBAR_ATTR)).toBe('1');
    expect(mountLibraryToolbar(document, host)).toBe(true);

    // Hiding via attribute
    setLibraryRowHidden(rows[1].rowEl, true);
    expect(rows[1].rowEl.getAttribute(LIBRARY_ROW_HIDDEN_ATTR)).toBe('true');
    setLibraryRowHidden(rows[1].rowEl, false);
    expect(rows[1].rowEl.hasAttribute(LIBRARY_ROW_HIDDEN_ATTR)).toBe(false);

    // Inline badges: clicking badge stops propagation & does NOT pollute subsequent title reads
    const rowClickSpy = vi.fn();
    rows[0].rowEl.addEventListener('click', rowClickSpy);
    const badgeClickSpy = vi.fn();

    syncLibraryRowBadges(
      rows[0],
      { isPinned: true, chainCount: 3, showArchived: false, showLink: false },
      { onChainBadgeClick: badgeClickSpy }
    );

    const chainBtn = rows[0].rowEl.querySelector<HTMLButtonElement>('.aispp-lib-chain-btn');
    expect(chainBtn?.textContent).toBe('⛓ 3 chats ▾');
    chainBtn?.click();
    expect(badgeClickSpy).toHaveBeenCalledTimes(1);
    expect(rowClickSpy).not.toHaveBeenCalled();

    // Re-reading rows excludes injected badge text cleanly
    const rowsAfterBadge = getLibraryRows(document);
    expect(rowsAfterBadge[0].title).toBe('Project Alpha');

    // openLibraryRow uses navigateFn for known promptId, and clicks titleEl fallback when promptId is null
    const navSpy = vi.fn();
    expect(openLibraryRow(rows[0], navSpy)).toBe(true);
    expect(navSpy).toHaveBeenCalledWith('/prompts/prompt_alpha_01');

    const titleClickSpy = vi.fn();
    rows[1].titleEl?.addEventListener('click', titleClickSpy);
    expect(openLibraryRow(rows[1], navSpy)).toBe(true);
    expect(titleClickSpy).toHaveBeenCalledTimes(1);

    // Full teardown removes toolbar, badges, attributes, and style tag
    clearLibraryRowEnhancements(document);
    expect(document.querySelector(`[${LIBRARY_TOOLBAR_ATTR}="1"]`)).toBeNull();
    expect(document.querySelector(`[${LIBRARY_BADGES_ATTR}="1"]`)).toBeNull();
    expect(document.querySelector(`style[${LIBRARY_STYLE_ATTR}="1"]`)).toBeNull();
  });

  it('integrates HistoryPageOrganizer inside handoff-workflow on /library and cleans up completely on route leave', async () => {
    history.replaceState({}, '', '/library');
    mountSampleLibraryDom([
      { title: 'Project Alpha v2', promptId: 'prompt_alpha_02', updated: '10m ago' },
      { title: '[TRANSFERRED] Project Alpha', promptId: 'prompt_alpha_01', updated: '2h ago' },
      { title: '[TRANSFERRED] Legacy Unlinked', promptId: 'prompt_legacy_01', updated: '5d ago' },
    ]);

    const storage = new StorageManager(createMemoryBackend());
    let lineage = createEmptyLineageStore();
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha',
      toTitle: 'Project Alpha v2',
      createdAt: 1000,
    }).store;
    await storage.set(`aispp:data:handoff-workflow:${LINEAGE_DATA_KEY}`, lineage);
    await storage.set('aispp:data:real-links:pins', [
      { id: 'prompt_alpha_02', title: 'Project Alpha v2', pinnedAt: 500, followLineage: true },
    ]);

    const bus = new EventBus();
    const ui = new ShadowHostManager(storage);
    await ui.mount();

    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });
    manager.register(handoffPlugin);
    await manager.boot();

    // Toolbar is mounted above ms-library-table inside an isolated Shadow DOM host
    const toolbarHost = document.querySelector<HTMLElement>(`[${LIBRARY_TOOLBAR_ATTR}="1"]`);
    expect(toolbarHost).not.toBeNull();
    expect(toolbarHost?.shadowRoot?.textContent).toContain('All');
    expect(toolbarHost?.shadowRoot?.textContent).toContain('Chains');
    expect(toolbarHost?.shadowRoot?.textContent).toContain('Group Chains');

    const trs = Array.from(document.querySelectorAll<HTMLElement>('tbody tr'));
    // Head row visible with 📌 and ⛓ 2 chats ▾
    expect(trs[0].hasAttribute(LIBRARY_ROW_HIDDEN_ATTR)).toBe(false);
    expect(trs[0].querySelector('.aispp-lib-pin-badge')?.textContent).toBe('📌');
    expect(trs[0].querySelector('.aispp-lib-chain-btn')?.textContent).toBe('⛓ 2 chats ▾');

    // Ancestor folded cleanly via CSS attribute (never reparented)
    expect(trs[1].getAttribute(LIBRARY_ROW_HIDDEN_ATTR)).toBe('true');

    // Unlinked transferred row gets Archived pill + Link button
    expect(trs[2].querySelector('.aispp-lib-archived-pill')?.textContent).toBe('Archived');
    expect(trs[2].querySelector('.aispp-lib-link-btn')?.textContent).toBe('Link');

    // Clicking chain badge opens floating Shadow DOM popover listing full chronological chain
    trs[0].querySelector<HTMLButtonElement>('.aispp-lib-chain-btn')?.click();
    const hostRoot = document.getElementById('aispp-shadow-host')?.shadowRoot;
    const popover = hostRoot?.querySelector('.aispp-ho-popover');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain('Project Alpha v2');
    expect(popover?.textContent).toContain('OG: Project Alpha');
    expect(popover?.textContent).toContain('Open in Map');

    const stepLinks = Array.from(
      popover?.querySelectorAll<HTMLAnchorElement>('.aispp-lineage-tl-link') ?? []
    );
    expect(stepLinks).toHaveLength(2);
    // Chronological order: #1 OG root first, #2 Latest second
    expect(stepLinks[0].getAttribute('href')).toBe('/prompts/prompt_alpha_01');
    expect(stepLinks[0].textContent).toBe('Project Alpha');
    expect(stepLinks[0].getAttribute('title')).toBe('[TRANSFERRED] Project Alpha');
    expect(stepLinks[1].getAttribute('href')).toBe('/prompts/prompt_alpha_02');
    expect(stepLinks[1].textContent).toBe('Project Alpha v2');

    // Leaving /library tears down toolbar, popover, badges, and hidden attributes cleanly
    history.replaceState({}, '', '/prompts/new_chat');
    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/new_chat',
      pathname: '/prompts/new_chat',
      search: '',
      prevUrl: 'https://aistudio.google.com/library',
      prevPathname: '/library',
      source: 'pushState',
    });

    expect(document.querySelector(`[${LIBRARY_TOOLBAR_ATTR}="1"]`)).toBeNull();
    expect(document.querySelector(`[${LIBRARY_ROW_HIDDEN_ATTR}]`)).toBeNull();
    expect(document.querySelector(`[${LIBRARY_BADGES_ATTR}="1"]`)).toBeNull();
    expect(hostRoot?.querySelector('.aispp-ho-popover')).toBeNull();

    await manager.disposeAll();
    storage.dispose();
  });

  it('renders telemetry chips, timeline notes, brief copy feedback, and flat row pills when ungrouped or searching', async () => {
    history.replaceState({}, '', '/library');
    const { searchInput } = mountSampleLibraryDom([
      { title: 'Alpha Phase 3', promptId: 'prompt_alpha_03', updated: '10m ago' },
      { title: '[TRANSFERRED] Alpha Phase 2', promptId: 'prompt_alpha_02', updated: '2h ago' },
      { title: '[TRANSFERRED] Alpha Root', promptId: 'prompt_alpha_01', updated: '1d ago' },
    ]);

    const now = Date.now();
    const storage = new StorageManager(createMemoryBackend());
    let lineage = createEmptyLineageStore();
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Alpha Root',
      toTitle: 'Alpha Phase 2',
      createdAt: now - 4 * 3_600_000,
      historyId: 'hf_alpha_01',
    }).store;
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_alpha_02',
      toId: 'prompt_alpha_03',
      fromTitle: 'Alpha Phase 2',
      toTitle: 'Alpha Phase 3',
      createdAt: now - 2 * 3_600_000,
    }).store;
    lineage = setChainName(lineage, 'prompt_alpha_01', 'Project Alpha Custom');
    lineage = setNodeNote(lineage, 'prompt_alpha_02', 'Captured integration contract');

    const chatStats: ChatStatsMap = {
      prompt_alpha_01: {
        promptId: 'prompt_alpha_01',
        firstSeenAt: now - 5 * 3_600_000,
        lastActiveAt: now - 3 * 3_600_000,
        activeDurationMs: 20 * 60_000,
        turns: 5,
        peakContextTokens: 52_000,
        totalTokens: 120_000,
        totalInputTokens: 100_000,
        totalOutputTokens: 15_000,
        totalThinkingTokens: 5_000,
        estimatedCostUsd: 0.4,
        modelsUsed: ['gemini-2.5-pro'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
      prompt_alpha_02: {
        promptId: 'prompt_alpha_02',
        firstSeenAt: now - 4 * 3_600_000,
        lastActiveAt: now - 90 * 60_000,
        activeDurationMs: 40 * 60_000,
        turns: 7,
        peakContextTokens: 128_000,
        totalTokens: 280_000,
        totalInputTokens: 240_000,
        totalOutputTokens: 30_000,
        totalThinkingTokens: 10_000,
        estimatedCostUsd: 0.8,
        modelsUsed: ['gemini-2.5-pro'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
      prompt_alpha_03: {
        promptId: 'prompt_alpha_03',
        firstSeenAt: now - 2 * 3_600_000,
        lastActiveAt: now - 10 * 60_000,
        activeDurationMs: 15 * 60_000,
        turns: 4,
        peakContextTokens: 76_000,
        totalTokens: 110_000,
        totalInputTokens: 90_000,
        totalOutputTokens: 15_000,
        totalThinkingTokens: 5_000,
        estimatedCostUsd: 0.3,
        modelsUsed: ['gemini-2.5-pro'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
    };

    const clipboardWrite = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardWrite },
    });

    await storage.set(`aispp:data:handoff-workflow:${LINEAGE_DATA_KEY}`, lineage);
    await storage.set(`aispp:data:handoff-workflow:${CHAT_STATS_DATA_KEY}`, chatStats);
    await storage.set('aispp:data:handoff-workflow:history', [
      {
        id: 'hf_alpha_01',
        createdAt: now - 4 * 3_600_000,
        templateId: 'coding',
        sourceTitle: 'Alpha Root',
        text: 'Stored handoff brief for Alpha Phase 2',
      },
    ]);

    const bus = new EventBus();
    const ui = new ShadowHostManager(storage);
    await ui.mount();

    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });
    manager.register(handoffPlugin);
    await manager.boot();

    const trs = Array.from(document.querySelectorAll<HTMLElement>('tbody tr'));
    // Folded head row shows crisp chain pill + muted turns count + custom chain title
    expect(trs[0].querySelector('.aispp-lib-chain-btn')?.textContent).toBe('⛓ 3 chats ▾');
    expect(trs[0].querySelector('.aispp-lib-chain-meta')?.textContent).toBe('16 turns');
    expect(trs[0].querySelector('.aispp-lib-chain-custom-name')?.textContent).toBe(
      '· Project Alpha Custom'
    );

    // Open popover and verify header, summary chips, chronological steps, note, and brief copy
    trs[0].querySelector<HTMLButtonElement>('.aispp-lib-chain-btn')?.click();
    const hostRoot = document.getElementById('aispp-shadow-host')?.shadowRoot;
    const popover = hostRoot?.querySelector('.aispp-ho-popover');
    expect(popover).not.toBeNull();
    expect(popover?.querySelector('.aispp-ho-pop-title')?.textContent).toBe('Project Alpha Custom');
    expect(popover?.querySelector('.aispp-ho-pop-subtitle')?.textContent).toBe('OG: Alpha Root');
    expect(popover?.querySelector('.aispp-lineage-step-chip')?.textContent).toBe('3 chats · 16 turns');

    const summaryText = popover?.querySelector('.aispp-ho-pop-summary')?.textContent ?? '';
    expect(summaryText).toContain('256.0K total size');
    expect(summaryText).not.toContain('max size');
    expect(summaryText).toContain('510.0K quota');
    expect(summaryText).toContain('Active 1h 15m');
    expect(summaryText).toContain('~$1.50');

    const totalSizeChip = Array.from(
      popover?.querySelectorAll('.aispp-ho-pop-summary .aispp-lineage-stat-chip') ?? []
    ).find((el) => el.textContent?.includes('256.0K total size'));
    expect(totalSizeChip?.getAttribute('title')).toBe(
      "Sum of each chat's size across 3 chats (largest single chat: 128.0K)"
    );

    const items = Array.from(popover?.querySelectorAll<HTMLElement>('.aispp-lineage-tl-item') ?? []);
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain('#1');
    expect(items[0].textContent).toContain('OG');
    expect(items[0].textContent).toContain('Transferred');
    expect(items[1].textContent).toContain('#2');
    expect(items[1].textContent).toContain('📝 Captured integration contract');
    expect(items[2].classList.contains('is-latest')).toBe(true);
    expect(items[2].textContent).toContain('#3');
    expect(items[2].textContent).toContain('Latest');

    const copyBtn = items[1].querySelector<HTMLButtonElement>('.aispp-lineage-tl-copy');
    expect(copyBtn?.textContent).toBe('Copy');
    copyBtn?.click();
    expect(clipboardWrite).toHaveBeenCalledWith('Stored handoff brief for Alpha Phase 2');
    expect(copyBtn?.textContent).toBe('Copied');

    // Search bypasses folding and shows flat position/role pills on all 3 rows
    searchInput.value = 'Alpha';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 120));

    expect(trs[0].querySelector('.aispp-lib-chain-btn')?.textContent).toBe('⛓ Latest · 3/3 ▾');
    expect(trs[1].querySelector('.aispp-lib-chain-btn')?.textContent).toBe('⛓ #2 · 2/3 ▾');
    expect(trs[2].querySelector('.aispp-lib-chain-btn')?.textContent).toBe('⛓ OG · 1/3 ▾');

    await manager.disposeAll();
    storage.dispose();
  });

  it('extracts DOM timestamp attributes, formats Updated cells, renders bucket dividers, persists Compact toggle, and shows single-chat metadata cleanly', async () => {
    history.replaceState({}, '', '/library');
    mountSampleLibraryDom([
      { title: 'Project Alpha Solo', promptId: 'prompt_solo_01', updated: '2 hours ago' },
      { title: 'Project Beta Attr', promptId: 'prompt_beta_01', updated: '2 weeks ago' },
      { title: 'Project Gamma Fuzzy', promptId: 'prompt_gamma_01', updated: '2 weeks ago' },
    ]);

    // Add an exact DOM timestamp attribute on row 1's Updated cell
    const trs = Array.from(document.querySelectorAll<HTMLElement>('tbody tr'));
    const updatedCell1 = trs[1].querySelector<HTMLElement>('td.mat-column-updated');
    updatedCell1?.setAttribute('title', '2026-12-12T15:45:00');

    const parsedBefore = getLibraryRows(document);
    expect(parsedBefore[1].updatedText).toBe('2 weeks ago');
    expect(parsedBefore[1].updatedTimestampRaw).toBe('2026-12-12T15:45:00');

    const now = Date.now();
    const storage = new StorageManager(createMemoryBackend());
    const chatStats: ChatStatsMap = {
      prompt_solo_01: {
        promptId: 'prompt_solo_01',
        firstSeenAt: now - 3 * 3_600_000,
        lastActiveAt: now - 30 * 60_000,
        activeDurationMs: 25 * 60_000,
        turns: 18,
        peakContextTokens: 64_000,
        totalTokens: 210_000,
        totalInputTokens: 180_000,
        totalOutputTokens: 20_000,
        totalThinkingTokens: 10_000,
        estimatedCostUsd: 0.42,
        modelsUsed: ['gemini-4-helium'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
    };
    await storage.set(`aispp:data:handoff-workflow:${CHAT_STATS_DATA_KEY}`, chatStats);

    const bus = new EventBus();
    const ui = new ShadowHostManager(storage);
    await ui.mount();

    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });
    manager.register(handoffPlugin);
    await manager.boot();

    // Verify zero <tr> reparenting
    const tbody = document.querySelector('tbody');
    expect(Array.from(tbody?.children ?? [])).toEqual(trs);

    // Row 0: single-chat inline metadata chip line + Today bucket header
    const metaEl = trs[0].querySelector<HTMLElement>(`[${LIBRARY_ROW_META_ATTR}="1"]`);
    expect(metaEl?.textContent).toContain('18 turns');
    expect(metaEl?.textContent).toContain('64.0K size');
    expect(metaEl?.textContent).toContain('helium');
    expect(trs[0].getAttribute(LIBRARY_BUCKET_HEADER_ATTR)).toBe('Today');
    expect(trs[0].classList.contains('aispp-lib-bucket-start')).toBe(true);
    expect(
      trs[0].querySelector('td')?.getAttribute(LIBRARY_BUCKET_HEADER_ATTR)
    ).toBe('Today');

    // Row 1: exact concise date from DOM timestamp attribute, preserving original text in tooltip
    const disp1 = trs[1].querySelector<HTMLElement>(`[${LIBRARY_UPDATED_DISPLAY_ATTR}="1"]`);
    const expectedAttrDate = new Date().getFullYear() === 2026 ? 'Dec 12' : 'Dec 12, 2026';
    expect(disp1?.querySelector('.aispp-lib-updated-primary')?.textContent).toBe(expectedAttrDate);
    expect(disp1?.getAttribute('title')).toContain('AI Studio: 2 weeks ago');

    // Injected library CSS unclips Updated column with comfortable min-width and nowrap
    const libStyle = document.querySelector('style[data-aispp-history-style="1"]')?.textContent ?? '';
    expect(libStyle).toContain('min-width: 112px !important;');
    expect(libStyle).toContain('overflow: visible !important;');
    expect(libStyle).toContain('white-space: nowrap !important;');

    // Row 2: estimated ~ date from fuzzy text
    const disp2 = trs[2].querySelector<HTMLElement>(`[${LIBRARY_UPDATED_DISPLAY_ATTR}="1"]`);
    expect(disp2?.querySelector('.aispp-lib-updated-primary')?.textContent).toMatch(/^~/);

    // Re-reading rows still extracts clean original titles and original updatedText (no self-pollution!)
    const parsedAfter = getLibraryRows(document);
    expect(parsedAfter[0].title).toBe('Project Alpha Solo');
    expect(parsedAfter[0].updatedText).toBe('2 hours ago');
    expect(parsedAfter[1].updatedText).toBe('2 weeks ago');
    expect(parsedAfter[1].updatedTimestampRaw).toBe('2026-12-12T15:45:00');

    // Toggle persisted Compact button in toolbar
    const toolbarHost = document.querySelector<HTMLElement>(`[${LIBRARY_TOOLBAR_ATTR}="1"]`);
    const compactBtn = Array.from(
      toolbarHost?.shadowRoot?.querySelectorAll<HTMLButtonElement>('button') ?? []
    ).find((b) => b.textContent === 'Compact');
    expect(compactBtn).toBeDefined();
    expect(compactBtn?.getAttribute('aria-pressed')).toBe('false');

    compactBtn?.click();
    await new Promise((r) => setTimeout(r, 40));

    expect(compactBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('ms-library-table')?.getAttribute(LIBRARY_COMPACT_ATTR)).toBe(
      'true'
    );

    // Direct helper tests + full cleanup on teardown
    setLibraryCompactMode(document, false);
    expect(document.querySelector('ms-library-table')?.hasAttribute(LIBRARY_COMPACT_ATTR)).toBe(
      false
    );
    syncLibraryRowUpdatedCell(parsedAfter[0], null);
    expect(trs[0].querySelector(`[${LIBRARY_UPDATED_ENHANCED_ATTR}="1"]`)).toBeNull();
    syncLibraryRowBucket(parsedAfter[0], null);
    expect(trs[0].hasAttribute(LIBRARY_BUCKET_HEADER_ATTR)).toBe(false);

    clearLibraryRowEnhancements(document);
    expect(document.querySelector(`[${LIBRARY_BUCKET_HEADER_ATTR}]`)).toBeNull();
    expect(document.querySelector(`[${LIBRARY_UPDATED_DISPLAY_ATTR}]`)).toBeNull();
    expect(document.querySelector(`[${LIBRARY_ROW_META_ATTR}]`)).toBeNull();
    expect(document.querySelector(`[${LIBRARY_COMPACT_ATTR}]`)).toBeNull();

    await manager.disposeAll();
    storage.dispose();
  });

  it('renders native + New Chat link, dynamic Jump to… bucket selector, smooth-scrolls to picked bucket, and resets placeholder', async () => {
    history.replaceState({}, '', '/library');
    mountSampleLibraryDom([
      { title: 'Today Chat One', promptId: 'prompt_t1', updated: '15 minutes ago' },
      { title: 'Today Chat Two', promptId: 'prompt_t2', updated: '2 hours ago' },
      { title: '[TRANSFERRED] Older Nov Chat', promptId: 'prompt_nov1', updated: 'Nov 15, 2026' },
    ]);

    const trs = Array.from(document.querySelectorAll<HTMLElement>('tbody tr'));
    const scrollSpies = trs.map((tr) => {
      const spy = vi.fn();
      tr.scrollIntoView = spy;
      return spy;
    });

    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = new ShadowHostManager(storage);
    await ui.mount();

    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });
    manager.register(handoffPlugin);
    await manager.boot();

    const toolbarHost = document.querySelector<HTMLElement>(`[${LIBRARY_TOOLBAR_ATTR}="1"]`);
    const toolbarShadow = toolbarHost?.shadowRoot;
    expect(toolbarShadow).toBeTruthy();

    // 1. Prominent native <a href="/prompts/new_chat"> + New Chat button
    const newChatLink = toolbarShadow?.querySelector<HTMLAnchorElement>('a.aispp-ho-new-chat');
    expect(newChatLink).toBeTruthy();
    expect(newChatLink?.getAttribute('href')).toBe('/prompts/new_chat');
    expect(newChatLink?.textContent).toBe('+ New Chat');
    expect(newChatLink?.title).toBe('Start a new chat (middle-click for new tab)');

    // 2. Dynamic Jump to… selector lists visible buckets in order
    const jumpSelect = toolbarShadow?.querySelector<HTMLSelectElement>('select.aispp-ho-jump-select');
    expect(jumpSelect).toBeTruthy();
    expect(jumpSelect?.hidden).toBe(false);
    const optionTexts = Array.from(jumpSelect?.options ?? []).map((o) => o.textContent);
    expect(optionTexts).toEqual(['Jump to…', 'Today', 'November 2026']);

    // Selecting "November 2026" smooth-scrolls to row 2 and resets back to placeholder
    if (jumpSelect) {
      jumpSelect.value = 'month:2026-11';
      jumpSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
    expect(scrollSpies[2]).toHaveBeenCalledTimes(1);
    expect(scrollSpies[2]).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(jumpSelect?.value).toBe('');

    // Selecting the same bucket again works because placeholder was reset
    if (jumpSelect) {
      jumpSelect.value = 'month:2026-11';
      jumpSelect.dispatchEvent(new Event('change', { bubbles: true }));
    }
    expect(scrollSpies[2]).toHaveBeenCalledTimes(2);
    expect(jumpSelect?.value).toBe('');

    // Switching filter to Active leaves only 1 visible bucket (Today) -> Jump selector hides cleanly
    const activeFilterBtn = Array.from(
      toolbarShadow?.querySelectorAll<HTMLButtonElement>('.aispp-ho-left button') ?? []
    ).find((b) => b.textContent?.startsWith('Active'));
    expect(activeFilterBtn).toBeDefined();
    activeFilterBtn?.click();

    expect(jumpSelect?.hidden).toBe(true);

    // Direct helper check: hidden bucket row is skipped; visible bucket row scrolls
    expect(scrollToLibraryBucket('November 2026', document)).toBe(false);
    expect(scrollToLibraryBucket('Today', document)).toBe(true);
    expect(scrollSpies[0]).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });

    // Injected CSS sets scroll-margin-top on bucket start rows
    const libStyle = document.querySelector('style[data-aispp-history-style="1"]')?.textContent ?? '';
    expect(libStyle).toContain('scroll-margin-top:');

    // navigateToLibrary clicks native /library link when off /library
    history.replaceState({}, '', '/prompts/new_chat');
    const navLink = document.createElement('a');
    navLink.href = '/library';
    const navClickSpy = vi.fn((e: Event) => e.preventDefault());
    navLink.addEventListener('click', navClickSpy);
    document.body.appendChild(navLink);
    expect(navigateToLibrary()).toBe(true);
    expect(navClickSpy).toHaveBeenCalledTimes(1);

    await manager.disposeAll();
    storage.dispose();
  });

  it('mounts 1-click Pin / Unpin button next to ⋮ without reparenting, syncs with real-links, updates Pinned filter live, and hides when real-links is disabled', async () => {
    history.replaceState({}, '', '/library');
    mountSampleLibraryDom([
      { title: 'Project Alpha Latest', promptId: 'prompt_alpha_02', updated: '5m ago' },
      { title: '[TRANSFERRED] Project Alpha OG', promptId: 'prompt_alpha_01', updated: '1h ago' },
      { title: 'Project Beta Solo', promptId: 'prompt_beta_01', updated: '2h ago' },
    ]);

    const trs = Array.from(document.querySelectorAll<HTMLElement>('tbody tr'));
    const tbody = document.querySelector('tbody');
    const menuEl0 = trs[0].querySelector('ms-prompt-options-menu');
    const menuClickSpy = vi.fn();
    menuEl0?.addEventListener('click', menuClickSpy);
    const rowClickSpy = vi.fn();
    trs[0].addEventListener('click', rowClickSpy);

    const storage = new StorageManager(createMemoryBackend());
    let lineage = createEmptyLineageStore();
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha OG',
      toTitle: 'Project Alpha Latest',
      createdAt: 1000,
    }).store;
    await storage.set(`aispp:data:handoff-workflow:${LINEAGE_DATA_KEY}`, lineage);

    const bus = new EventBus();
    const ui = new ShadowHostManager(storage);
    await ui.mount();

    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });
    manager.register(realLinksPlugin);
    manager.register(handoffPlugin);
    await manager.boot();

    const toolbarHost = document.querySelector<HTMLElement>(`[${LIBRARY_TOOLBAR_ATTR}="1"]`);
    const toolbarShadow = toolbarHost?.shadowRoot;
    const getPinnedFilterBtn = () =>
      Array.from(toolbarShadow?.querySelectorAll<HTMLButtonElement>('.aispp-ho-left button') ?? []).find(
        (b) => b.textContent?.startsWith('Pinned')
      );

    // Zero reparenting of Angular <tr> rows or ms-prompt-options-menu
    expect(Array.from(tbody?.children ?? [])).toEqual(trs);
    const pinBtn0 = trs[0].querySelector<HTMLButtonElement>(`button[${LIBRARY_PIN_BTN_ATTR}="1"]`);
    const pinBtn2 = trs[2].querySelector<HTMLButtonElement>(`button[${LIBRARY_PIN_BTN_ATTR}="1"]`);
    expect(pinBtn0).not.toBeNull();
    expect(pinBtn2).not.toBeNull();
    expect(pinBtn0?.nextSibling).toBe(menuEl0);
    expect(pinBtn0?.closest('td')?.getAttribute(LIBRARY_PIN_CELL_ATTR)).toBe('1');
    expect(pinBtn0?.getAttribute('aria-label')).toBe('Pin chat');
    expect(pinBtn0?.getAttribute('aria-pressed')).toBe('false');
    expect(getPinnedFilterBtn()?.textContent).toBe('Pinned(0)');

    // Calm UX: no duplicate emoji 📌 badge when interactive pin button is mounted
    expect(trs[0].querySelector('.aispp-lib-pin-badge')).toBeNull();

    // Clicking Pin on grouped chain row pins the chain's latest/active promptId without bubbling
    pinBtn0?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(rowClickSpy).not.toHaveBeenCalled();
    expect(menuClickSpy).not.toHaveBeenCalled();
    expect(pinBtn0?.getAttribute('aria-label')).toBe('Unpin chat');
    expect(pinBtn0?.getAttribute('aria-pressed')).toBe('true');
    expect(pinBtn0?.classList.contains('is-pinned')).toBe(true);
    expect(getPinnedFilterBtn()?.textContent).toBe('Pinned(1)');

    const storedPins = await storage.get<Array<{ id: string; title: string }>>(
      'aispp:data:real-links:pins',
      []
    );
    expect(storedPins.map((p) => p.id)).toEqual(['prompt_alpha_02']);

    // Pin standalone row too -> Pinned (2)
    pinBtn2?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(getPinnedFilterBtn()?.textContent).toBe('Pinned(2)');

    // Switch to Pinned filter -> only rows 0 and 2 visible
    getPinnedFilterBtn()?.click();
    expect(trs[0].hasAttribute(LIBRARY_ROW_HIDDEN_ATTR)).toBe(false);
    expect(trs[1].getAttribute(LIBRARY_ROW_HIDDEN_ATTR)).toBe('true');
    expect(trs[2].hasAttribute(LIBRARY_ROW_HIDDEN_ATTR)).toBe(false);

    // Unpinning while on the Pinned filter removes the row cleanly and decrements Pinned (N)
    pinBtn2?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(getPinnedFilterBtn()?.textContent).toBe('Pinned(1)');
    expect(trs[2].getAttribute(LIBRARY_ROW_HIDDEN_ATTR)).toBe('true');
    expect(trs[0].hasAttribute(LIBRARY_ROW_HIDDEN_ATTR)).toBe(false);

    // Disabling real-links live removes /library pin buttons cleanly (zero dead buttons)
    await manager.setEnabled('real-links', false);
    expect(document.querySelectorAll(`button[${LIBRARY_PIN_BTN_ATTR}="1"]`)).toHaveLength(0);
    expect(document.querySelectorAll(`[${LIBRARY_PIN_CELL_ATTR}]`)).toHaveLength(0);
    expect(document.querySelectorAll(`[${LIBRARY_PIN_HEADER_ATTR}]`)).toHaveLength(0);
    // Passive pin badge stays visible for still-pinned row 0
    expect(trs[0].querySelector('.aispp-lib-pin-badge')?.textContent).toBe('📌');

    // Re-enabling real-links live restores /library pin buttons with current pin state
    await manager.setEnabled('real-links', true);
    const restoredBtn0 = trs[0].querySelector<HTMLButtonElement>(`button[${LIBRARY_PIN_BTN_ATTR}="1"]`);
    expect(restoredBtn0).not.toBeNull();
    expect(restoredBtn0?.getAttribute('aria-pressed')).toBe('true');
    expect(restoredBtn0?.classList.contains('is-pinned')).toBe(true);
    expect(document.querySelectorAll(`th[${LIBRARY_PIN_HEADER_ATTR}="1"]`)).toHaveLength(1);

    // Adapter direct helper safety: re-reading rows ignores pin button & cleanup removes everything
    const parsedRows = getLibraryRows(document);
    expect(parsedRows[0].title).toBe('Project Alpha Latest');
    syncLibraryRowPinButton(parsedRows[0], null);
    expect(trs[0].querySelector(`button[${LIBRARY_PIN_BTN_ATTR}="1"]`)).toBeNull();
    // Header stays tagged while other rows still have pin buttons
    expect(document.querySelectorAll(`th[${LIBRARY_PIN_HEADER_ATTR}="1"]`)).toHaveLength(1);

    clearLibraryRowEnhancements(document);
    expect(document.querySelector(`button[${LIBRARY_PIN_BTN_ATTR}="1"]`)).toBeNull();
    expect(document.querySelector(`[${LIBRARY_PIN_HEADER_ATTR}]`)).toBeNull();
    expect(document.querySelector(`[${LIBRARY_PIN_COL_ATTR}]`)).toBeNull();
    expect(document.querySelector(`[${LIBRARY_PIN_WRAP_ATTR}]`)).toBeNull();

    await manager.disposeAll();
    storage.dispose();
  });

  it('widens trailing actions col/th/td cleanly without clipping, supports inner menu wrappers, and keeps Pin separated from native menu button', () => {
    mountSampleLibraryDom([
      { title: 'Wrapped Menu Row', promptId: 'prompt_wrap_01', updated: '5m ago' },
      { title: 'Direct Menu Row', promptId: 'prompt_direct_02', updated: '10m ago' },
    ]);

    // Add a <colgroup> to verify fixed-table <col> widening
    const table = document.querySelector('table')!;
    const colgroup = document.createElement('colgroup');
    const colName = document.createElement('col');
    const colUpdated = document.createElement('col');
    const colActions = document.createElement('col');
    colgroup.append(colName, colUpdated, colActions);
    table.insertBefore(colgroup, table.firstChild);

    // Wrap ms-prompt-options-menu in row 0 inside an inner container div (common Angular Material pattern)
    const trs = Array.from(document.querySelectorAll<HTMLElement>('tbody tr'));
    const row0MenuTd = trs[0].querySelectorAll<HTMLElement>('td')[2];
    const row0MenuEl = row0MenuTd.querySelector<HTMLElement>('ms-prompt-options-menu')!;
    const innerWrap = document.createElement('div');
    innerWrap.className = 'actions-wrap';
    row0MenuTd.appendChild(innerWrap);
    innerWrap.appendChild(row0MenuEl);

    const rows = getLibraryRows(document);
    syncLibraryRowPinButton(rows[0], { isPinned: false, title: 'Pin chat' });
    syncLibraryRowPinButton(rows[1], { isPinned: true, title: 'Unpin chat' });

    // Row 0 pin mounts inside innerWrap directly before ms-prompt-options-menu without reparenting menu
    const pin0 = row0MenuTd.querySelector<HTMLButtonElement>(`button[${LIBRARY_PIN_BTN_ATTR}="1"]`);
    expect(pin0?.parentElement).toBe(innerWrap);
    expect(pin0?.nextSibling).toBe(row0MenuEl);
    expect(innerWrap.getAttribute(LIBRARY_PIN_WRAP_ATTR)).toBe('1');
    expect(row0MenuTd.getAttribute(LIBRARY_PIN_CELL_ATTR)).toBe('1');

    // Matching trailing <th> and <col> are tagged for fixed-table widening
    const ths = Array.from(document.querySelectorAll<HTMLElement>('thead th'));
    expect(ths[0].hasAttribute(LIBRARY_PIN_HEADER_ATTR)).toBe(false);
    expect(ths[1].hasAttribute(LIBRARY_PIN_HEADER_ATTR)).toBe(false);
    expect(ths[2].getAttribute(LIBRARY_PIN_HEADER_ATTR)).toBe('1');
    expect(colActions.getAttribute(LIBRARY_PIN_COL_ATTR)).toBe('1');

    // Injected CSS enforces unclipped widened column, >=10px separation, static 28px button, and never turns HTML <td> into flex
    const css = document.querySelector(`style[${LIBRARY_STYLE_ATTR}="1"]`)?.textContent ?? '';
    expect(css).toContain(`th[${LIBRARY_PIN_HEADER_ATTR}="1"]`);
    expect(css).toContain(`td[${LIBRARY_PIN_CELL_ATTR}="1"]`);
    expect(css).toContain('width: 112px !important;');
    expect(css).toContain('min-width: 112px !important;');
    expect(css).toContain('overflow: visible !important;');
    expect(css).toContain('text-overflow: clip !important;');
    expect(css).toContain('padding-right: 12px !important;');
    expect(css).toContain(`:not(td)[role="cell"][${LIBRARY_PIN_CELL_ATTR}="1"]`);
    expect(css).toContain('position: static;');
    expect(css).toContain('width: 28px;');
    expect(css).toContain('height: 28px;');
    expect(css).toContain('margin: 0 10px 0 0;');
    expect(css).toContain('pointer-events: auto;');

    // Removing pin from row 0 only keeps th/col tagged while row 1 still has a pin button
    syncLibraryRowPinButton(rows[0], null);
    expect(innerWrap.hasAttribute(LIBRARY_PIN_WRAP_ATTR)).toBe(false);
    expect(row0MenuTd.hasAttribute(LIBRARY_PIN_CELL_ATTR)).toBe(false);
    expect(ths[2].getAttribute(LIBRARY_PIN_HEADER_ATTR)).toBe('1');
    expect(colActions.getAttribute(LIBRARY_PIN_COL_ATTR)).toBe('1');

    // Removing the last remaining pin button cleans up th and col attributes too
    syncLibraryRowPinButton(rows[1], null);
    expect(ths[2].hasAttribute(LIBRARY_PIN_HEADER_ATTR)).toBe(false);
    expect(colActions.hasAttribute(LIBRARY_PIN_COL_ATTR)).toBe(false);
  });

  it('preserves and refreshes true native Updated text without reading Powerpack overlay, and keeps mobile-continued rows in Today', async () => {
    history.replaceState({}, '', '/library');
    mountSampleLibraryDom([
      { title: 'Mobile Continued Chat', promptId: 'prompt_mobile_01', updated: 'Today' },
      { title: 'Yesterday Desktop Chat', promptId: 'prompt_yest_01', updated: 'Yesterday' },
    ]);

    // Remove mat-column-updated class on row 0 to verify generic cell detection never confuses
    // Powerpack's `.aispp-lib-updated-primary` overlay span with Angular's native text node
    const trs = Array.from(document.querySelectorAll<HTMLElement>('tbody tr'));
    const updatedCell0 = trs[0].querySelectorAll<HTMLElement>('td')[1];
    updatedCell0.className = '';

    const now = Date.now();
    const yesterdayMs = now - 30 * 3_600_000;
    const storage = new StorageManager(createMemoryBackend());
    const chatStats: ChatStatsMap = {
      prompt_mobile_01: {
        promptId: 'prompt_mobile_01',
        firstSeenAt: yesterdayMs - 3_600_000,
        lastActiveAt: yesterdayMs,
        activeDurationMs: 15 * 60_000,
        turns: 6,
        peakContextTokens: 48_000,
        totalTokens: 90_000,
        totalInputTokens: 75_000,
        totalOutputTokens: 10_000,
        totalThinkingTokens: 5_000,
        estimatedCostUsd: 0.2,
        modelsUsed: ['gemini-2.5-pro'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
      prompt_yest_01: {
        promptId: 'prompt_yest_01',
        firstSeenAt: yesterdayMs - 2 * 3_600_000,
        lastActiveAt: yesterdayMs,
        activeDurationMs: 10 * 60_000,
        turns: 3,
        peakContextTokens: 20_000,
        totalTokens: 40_000,
        totalInputTokens: 32_000,
        totalOutputTokens: 6_000,
        totalThinkingTokens: 2_000,
        estimatedCostUsd: 0.1,
        modelsUsed: ['gemini-2.5-pro'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
    };
    await storage.set(`aispp:data:handoff-workflow:${CHAT_STATS_DATA_KEY}`, chatStats);

    const bus = new EventBus();
    const ui = new ShadowHostManager(storage);
    await ui.mount();

    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });
    manager.register(handoffPlugin);
    await manager.boot();

    // Row 0 stays in Today bucket and shows Today + Other device (not stale yesterday date)
    expect(trs[0].getAttribute(LIBRARY_BUCKET_HEADER_ATTR)).toBe('Today');
    const disp0 = trs[0].querySelector<HTMLElement>(`[${LIBRARY_UPDATED_DISPLAY_ATTR}="1"]`);
    expect(disp0?.querySelector('.aispp-lib-updated-primary')?.textContent).toBe('Today');
    expect(disp0?.querySelector('.aispp-lib-updated-sub')?.textContent).toBe('Other device');
    expect(disp0?.getAttribute('title')).toContain('Updated today (another device/session)');
    expect(disp0?.getAttribute('title')).toContain('Last tracked on this browser:');

    // Re-scanning rows still reads the true native text ("Today") and caches it cleanly
    expect(updatedCell0.getAttribute(LIBRARY_NATIVE_UPDATED_ATTR)).toBe('Today');
    const rescan1 = getLibraryRows(document);
    expect(rescan1[0].updatedText).toBe('Today');
    expect(rescan1[0].updatedEl).toBe(updatedCell0);

    // Simulate Angular updating the native text node in-place (e.g. "Today" -> "3 hours ago")
    const nativeTextNode = Array.from(updatedCell0.childNodes).find(
      (n) => n.nodeType === Node.TEXT_NODE
    );
    expect(nativeTextNode).toBeDefined();
    if (nativeTextNode) {
      nativeTextNode.textContent = '3 hours ago';
    }
    await new Promise((r) => setTimeout(r, 220));

    // Adapter refreshes cached native text and organizer updates display to Today / 3h ago
    expect(updatedCell0.getAttribute(LIBRARY_NATIVE_UPDATED_ATTR)).toBe('3 hours ago');
    expect(getLibraryRows(document)[0].updatedText).toBe('3 hours ago');
    const disp0Updated = trs[0].querySelector<HTMLElement>(`[${LIBRARY_UPDATED_DISPLAY_ATTR}="1"]`);
    expect(disp0Updated?.querySelector('.aispp-lib-updated-primary')?.textContent).toBe('Today');
    expect(disp0Updated?.querySelector('.aispp-lib-updated-sub')?.textContent).toBe('3h ago');

    // Teardown clears cached native attribute too
    clearLibraryRowEnhancements(document);
    expect(updatedCell0.hasAttribute(LIBRARY_NATIVE_UPDATED_ATTR)).toBe(false);

    await manager.disposeAll();
    storage.dispose();
  });
});
