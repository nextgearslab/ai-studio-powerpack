import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LIBRARY_BADGES_ATTR,
  LIBRARY_ROW_HIDDEN_ATTR,
  LIBRARY_STYLE_ATTR,
  LIBRARY_TOOLBAR_ATTR,
  aistudioAdapter,
  clearLibraryRowEnhancements,
  getLibraryElements,
  getLibraryRows,
  getLibrarySearchQuery,
  isLibraryRoute,
  mountLibraryToolbar,
  openLibraryRow,
  setLibraryRowHidden,
  syncLibraryRowBadges,
} from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient } from '../../src/core/types';
import { ShadowHostManager } from '../../src/core/ui/shadow-host';
import { plugin as handoffPlugin } from '../../src/plugins/handoff-workflow';
import {
  LINEAGE_DATA_KEY,
  addLineageLink,
  createEmptyLineageStore,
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

    // Clicking chain badge opens floating Shadow DOM popover listing full chain
    trs[0].querySelector<HTMLButtonElement>('.aispp-lib-chain-btn')?.click();
    const hostRoot = document.getElementById('aispp-shadow-host')?.shadowRoot;
    const popover = hostRoot?.querySelector('.aispp-ho-popover');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain('Project Alpha v2');
    expect(popover?.textContent).toContain('[TRANSFERRED] Project Alpha');
    expect(popover?.textContent).toContain('Open in Map');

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
});
