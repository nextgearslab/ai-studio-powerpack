import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_TOP_BANNER_ATTR,
  CHAT_TURN_DIVIDER_ATTR,
  COMPOSER_SHIELD_ATTR,
  COMPOSER_SHIELD_HOST_POS_ATTR,
  LIBRARY_ROW_META_ATTR,
  clearLibraryRowEnhancements,
  getChatTurnCount,
  getLibraryRows,
  mountChatTopBanner,
  mountChatTurnDivider,
  mountComposerShield,
  readRenderedTurns,
  syncLibraryRowBadges,
  unmountChatTopBanner,
  unmountChatTurnDivider,
  unmountComposerShield,
} from '../src/adapters/aistudio';
import {
  SETTINGS_CATEGORY_ID,
  applyBackupImport,
  categorizeStorageSnapshot,
  createBackupBundle,
  parseBackupBundle,
} from '../src/core/backup';
import { PluginDisposables } from '../src/core/disposables';
import { StorageManager, type StorageBackend } from '../src/core/storage';
import { STORAGE_KEYS } from '../src/core/types';
import {
  EXTERNAL_LINKS_DATA_KEY,
  MAX_ACCOUNT_LABEL_LENGTH,
  MAX_EXTERNAL_NOTE_LENGTH,
  MAX_SAVED_CUSTOM_LABELS,
  createEmptyExternalLinksStore,
  getEffectiveExternalLink,
  getExternalLink,
  getQuickLabelChips,
  loadExternalLinks,
  normalizeExternalLinksStore,
  normalizeMovedAtTurnCount,
  removeCustomLabel,
  removeExternalLink,
  saveCustomLabel,
  saveExternalLinks,
  setExternalLink,
  updateExternalLinkCheckpoint,
  validateExternalUrl,
  type ExternalLinksStorageLike,
  type ExternalLinksStore,
} from '../src/plugins/handoff-workflow/external-links';
import {
  ExternalLinkComposerShield,
  ExternalLinkInChatBanner,
  ExternalLinkModal,
  ExternalLinkTurnDivider,
} from '../src/plugins/handoff-workflow/external-links-ui';
import { organizeHistoryRows } from '../src/plugins/handoff-workflow/history-logic';
import {
  addLineageLink,
  createEmptyLineageStore,
} from '../src/plugins/handoff-workflow/lineage';
import { LineageMapModal } from '../src/plugins/handoff-workflow/lineage-ui';

function createMemoryStorage(initial: Record<string, unknown> = {}): {
  storage: StorageManager;
  map: Map<string, unknown>;
} {
  const map = new Map<string, unknown>(Object.entries(initial));
  const backend: StorageBackend = {
    isAvailable: () => true,
    async get(keys) {
      if (keys === null) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of map.entries()) out[k] = structuredClone(v);
        return out;
      }
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (map.has(k)) out[k] = structuredClone(map.get(k));
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        map.set(k, structuredClone(v));
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) map.delete(k);
    },
    addChangeListener: () => () => {},
  };
  return { storage: new StorageManager(backend), map };
}

afterEach(() => {
  clearLibraryRowEnhancements(document);
  unmountChatTopBanner(document);
  unmountComposerShield(document);
  unmountChatTurnDivider(document);
  document.body.innerHTML = '';
});

describe('validateExternalUrl', () => {
  it('accepts valid https:// and http:// URLs and trims surrounding whitespace', () => {
    const res1 = validateExternalUrl(
      '  https://aistudio.google.com/prompts/prompt_alpha_02?usp=sharing  '
    );
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.url).toBe('https://aistudio.google.com/prompts/prompt_alpha_02?usp=sharing');
    }

    const res2 = validateExternalUrl('http://localhost:3000/prompts/prompt_alpha_03');
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.url).toBe('http://localhost:3000/prompts/prompt_alpha_03');
    }
  });

  it('strips _gl, _ga, _ga_*, and utm_* tracking params while preserving valid params and paths', () => {
    const noisyAiStudioUrl =
      'https://aistudio.google.com/prompts/prompt_alpha_04?_gl=1*abc123*_ga*987654*_ga_XYZ987*111&_ga=GA1.2.123&_ga_ABCD=GS1.1.999&utm_source=share&UTM_MEDIUM=copy#section';
    const res1 = validateExternalUrl(noisyAiStudioUrl);
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.url).toBe('https://aistudio.google.com/prompts/prompt_alpha_04#section');
    }

    const mixedUrl =
      'https://aistudio.google.com/prompts/prompt_alpha_05?authuser=1&_gl=1*noise&utm_campaign=handoff&model=gemini-2.5-pro&_ga_TEST=42';
    const res2 = validateExternalUrl(mixedUrl);
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.url).toBe(
        'https://aistudio.google.com/prompts/prompt_alpha_05?authuser=1&model=gemini-2.5-pro'
      );
    }
  });

  it('strictly rejects empty, malformed, and dangerous non-http(s) URL schemes', () => {
    const invalidInputs = [
      '',
      '   ',
      'not a url',
      'aistudio.google.com/prompts/prompt_alpha_01',
      'https://aistudio.google.com/prompts/has space',
      'javascript:alert(1)',
      'JAVASCRIPT:void(0)',
      'data:text/html,<script>alert(1)</script>',
      'file:///C:/Users/example/chat.html',
      'vbscript:msgbox(1)',
      'ftp://example.com/prompts/prompt_alpha_01',
    ];

    for (const raw of invalidInputs) {
      const res = validateExternalUrl(raw);
      expect(res.ok, `expected "${raw}" to be rejected`).toBe(false);
      if (!res.ok) {
        expect(res.error.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('External links store normalization, CRUD & limits', () => {
  it('recovers gracefully from empty or corrupt payloads and drops unsafe entries', () => {
    expect(normalizeExternalLinksStore(null)).toEqual({ version: 1, links: {} });
    expect(normalizeExternalLinksStore('corrupt')).toEqual({ version: 1, links: {} });
    expect(normalizeExternalLinksStore([])).toEqual({ version: 1, links: {} });

    const corruptInput = {
      version: 99,
      links: {
        prompt_alpha_01: {
          promptId: 'prompt_alpha_01',
          targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
          accountLabel: '  Free  ',
          direction: 'moved_out',
          note: '  Hit Pro RPD, continuing on Free  ',
          updatedAt: 1700000000000,
        },
        prompt_bad_scheme: {
          promptId: 'prompt_bad_scheme',
          targetUrl: 'javascript:alert(1)',
          accountLabel: 'Alt',
          direction: 'moved_out',
          updatedAt: 1700000000001,
        },
        prompt_missing_label: {
          promptId: 'prompt_missing_label',
          targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_03',
          accountLabel: '   ',
          direction: 'continued_from',
          updatedAt: 1700000000002,
        },
        prompt_null: null,
      },
    };

    const normalized = normalizeExternalLinksStore(corruptInput);
    expect(Object.keys(normalized.links)).toEqual(['prompt_alpha_01']);
    expect(normalized.links.prompt_alpha_01).toEqual({
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
      accountLabel: 'Free',
      direction: 'moved_out',
      note: 'Hit Pro RPD, continuing on Free',
      updatedAt: 1700000000000,
    });
  });

  it('enforces trim & max-length limits on accountLabel and note, and supports set/remove/load/save', async () => {
    let store = createEmptyExternalLinksStore();

    const longLabel = '   Pro   Account   Profile   Name   Exceeding   Limit   ';
    const longNote = `  ${'A'.repeat(MAX_EXTERNAL_NOTE_LENGTH + 40)}  `;

    const setRes = setExternalLink(store, {
      promptId: 'prompt_alpha_01',
      targetUrl: ' https://aistudio.google.com/prompts/prompt_alpha_02 ',
      accountLabel: longLabel,
      direction: 'moved_out',
      note: longNote,
      updatedAt: 1700000100000,
    });

    expect(setRes.error).toBeUndefined();
    expect(setRes.entry).not.toBeNull();
    expect(setRes.entry!.accountLabel.length).toBeLessThanOrEqual(MAX_ACCOUNT_LABEL_LENGTH);
    expect(setRes.entry!.note!.length).toBeLessThanOrEqual(MAX_EXTERNAL_NOTE_LENGTH);
    expect(setRes.entry!.targetUrl).toBe('https://aistudio.google.com/prompts/prompt_alpha_02');
    store = setRes.store;

    expect(getExternalLink(store, 'prompt_alpha_01')?.accountLabel).toBe(
      setRes.entry!.accountLabel
    );

    // Rejects dangerous URL without mutating store
    const badRes = setExternalLink(store, {
      promptId: 'prompt_alpha_02',
      targetUrl: 'data:text/html,hello',
      accountLabel: 'Free',
    });
    expect(badRes.error).toBeTruthy();
    expect(badRes.entry).toBeNull();
    expect(getExternalLink(badRes.store, 'prompt_alpha_02')).toBeNull();

    // Persists and reloads via storage helper
    let savedValue: unknown = null;
    const mockStorage: ExternalLinksStorageLike = {
      async getData<T>(key: string, fallback: T): Promise<T> {
        expect(key).toBe(EXTERNAL_LINKS_DATA_KEY);
        return (savedValue as T) ?? fallback;
      },
      async setData<T>(key: string, value: T): Promise<void> {
        expect(key).toBe(EXTERNAL_LINKS_DATA_KEY);
        savedValue = structuredClone(value);
      },
    };

    await saveExternalLinks(mockStorage, store);
    const loaded = await loadExternalLinks(mockStorage);
    expect(loaded).toEqual(store);

    // Remove deletes entry cleanly and is a no-op for missing IDs
    const afterRemove = removeExternalLink(loaded, 'prompt_alpha_01');
    expect(getExternalLink(afterRemove, 'prompt_alpha_01')).toBeNull();
    expect(removeExternalLink(afterRemove, 'nonexistent_id')).toEqual(afterRemove);
  });
});

describe('Custom saved account labels & quick chips', () => {
  it('saves custom labels to front, dedupes case-insensitively, skips defaults, and enforces cap & length', () => {
    let store = createEmptyExternalLinksStore();

    // Skips empty & built-in defaults (case-insensitive)
    expect(saveCustomLabel(store, '   ').savedLabels).toBeUndefined();
    expect(saveCustomLabel(store, 'free').savedLabels).toBeUndefined();
    expect(saveCustomLabel(store, 'PRO').savedLabels).toBeUndefined();
    expect(saveCustomLabel(store, 'Alt').savedLabels).toBeUndefined();
    expect(saveCustomLabel(store, 'work').savedLabels).toBeUndefined();

    // Adds custom labels to front
    store = saveCustomLabel(store, '  Account B  ');
    store = saveCustomLabel(store, 'Alt Profile');
    expect(store.savedLabels).toEqual(['Alt Profile', 'Account B']);

    // Case-insensitive duplicate moves to front and updates casing
    store = saveCustomLabel(store, 'account b');
    expect(store.savedLabels).toEqual(['account b', 'Alt Profile']);

    // Enforces MAX_ACCOUNT_LABEL_LENGTH (24)
    const longCustom = '   Secondary   Research   Profile   Exceeding   Max   Length   ';
    store = saveCustomLabel(store, longCustom);
    expect(store.savedLabels![0].length).toBeLessThanOrEqual(MAX_ACCOUNT_LABEL_LENGTH);

    // Enforces MAX_SAVED_CUSTOM_LABELS cap (10)
    let capped = createEmptyExternalLinksStore();
    for (let i = 1; i <= MAX_SAVED_CUSTOM_LABELS + 4; i++) {
      capped = saveCustomLabel(capped, `Profile ${i}`);
    }
    expect(capped.savedLabels).toHaveLength(MAX_SAVED_CUSTOM_LABELS);
    expect(capped.savedLabels![0]).toBe(`Profile ${MAX_SAVED_CUSTOM_LABELS + 4}`);
  });

  it('removes saved custom labels cleanly without altering existing chat links', () => {
    let store = createEmptyExternalLinksStore();
    store = setExternalLink(store, {
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
      accountLabel: 'Account B',
      direction: 'moved_out',
      updatedAt: 1700000500000,
    }).store;
    store = saveCustomLabel(store, 'Account B');
    store = saveCustomLabel(store, 'Alt Profile');

    // Case-insensitive removal preserves links
    const afterOne = removeCustomLabel(store, 'account b');
    expect(afterOne.savedLabels).toEqual(['Alt Profile']);
    expect(getExternalLink(afterOne, 'prompt_alpha_01')?.accountLabel).toBe('Account B');

    // Removing last custom label omits savedLabels cleanly
    const afterAll = removeCustomLabel(afterOne, 'Alt Profile');
    expect(afterAll.savedLabels).toBeUndefined();
    expect(getExternalLink(afterAll, 'prompt_alpha_01')?.accountLabel).toBe('Account B');
  });

  it('returns saved custom chips (removable) before built-in defaults (non-removable)', () => {
    // Backward compatibility: v1 store without savedLabels field
    const legacyV1 = normalizeExternalLinksStore({
      version: 1,
      links: {
        prompt_alpha_01: {
          promptId: 'prompt_alpha_01',
          targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
          accountLabel: 'Free',
          direction: 'moved_out',
          updatedAt: 1700000600000,
        },
      },
    });
    expect(legacyV1.savedLabels).toBeUndefined();
    expect(getQuickLabelChips(legacyV1)).toEqual([
      { label: 'Free', removable: false },
      { label: 'Pro', removable: false },
      { label: 'Alt', removable: false },
      { label: 'Work', removable: false },
    ]);

    let withCustom = saveCustomLabel(legacyV1, 'Account B');
    withCustom = saveCustomLabel(withCustom, 'Alt Profile');
    expect(getQuickLabelChips(withCustom)).toEqual([
      { label: 'Alt Profile', removable: true },
      { label: 'Account B', removable: true },
      { label: 'Free', removable: false },
      { label: 'Pro', removable: false },
      { label: 'Alt', removable: false },
      { label: 'Work', removable: false },
    ]);
  });
});

describe('getEffectiveExternalLink across multi-chat lineage chains', () => {
  it('prefers the newest moved_out entry over newer continued_from entries', () => {
    let store = createEmptyExternalLinksStore();
    store = setExternalLink(store, {
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_origin_00',
      accountLabel: 'Pro',
      direction: 'continued_from',
      updatedAt: 5000,
    }).store;
    store = setExternalLink(store, {
      promptId: 'prompt_alpha_02',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_free_old',
      accountLabel: 'Free',
      direction: 'moved_out',
      updatedAt: 2000,
    }).store;
    store = setExternalLink(store, {
      promptId: 'prompt_alpha_03',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_alt_new',
      accountLabel: 'Alt',
      direction: 'moved_out',
      updatedAt: 3500,
    }).store;

    const effective = getEffectiveExternalLink(store, [
      'prompt_alpha_01',
      'prompt_alpha_02',
      'prompt_alpha_03',
    ]);
    expect(effective?.promptId).toBe('prompt_alpha_03');
    expect(effective?.direction).toBe('moved_out');
    expect(effective?.accountLabel).toBe('Alt');
  });

  it('falls back to the newest continued_from entry when no moved_out entry exists', () => {
    let store = createEmptyExternalLinksStore();
    store = setExternalLink(store, {
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_origin_01',
      accountLabel: 'Pro',
      direction: 'continued_from',
      updatedAt: 1000,
    }).store;
    store = setExternalLink(store, {
      promptId: 'prompt_alpha_02',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_origin_02',
      accountLabel: 'Work',
      direction: 'continued_from',
      updatedAt: 2500,
    }).store;

    const effective = getEffectiveExternalLink(store, ['prompt_alpha_01', 'prompt_alpha_02']);
    expect(effective?.promptId).toBe('prompt_alpha_02');
    expect(effective?.direction).toBe('continued_from');
    expect(effective?.accountLabel).toBe('Work');
  });

  it('propagates chain member external link onto grouped /library head row', () => {
    let lineage = createEmptyLineageStore();
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha',
      toTitle: 'Project Alpha',
    }).store;

    let extStore = createEmptyExternalLinksStore();
    extStore = setExternalLink(extStore, {
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_free_01',
      accountLabel: 'Free',
      direction: 'moved_out',
      note: 'Continuing on Free profile',
      updatedAt: 4000,
    }).store;

    const res = organizeHistoryRows({
      rows: [
        { index: 0, title: 'Project Alpha', promptId: 'prompt_alpha_02', updatedText: '1 hour ago' },
        {
          index: 1,
          title: '[TRANSFERRED] Project Alpha',
          promptId: 'prompt_alpha_01',
          updatedText: '2 hours ago',
        },
      ],
      lineage,
      pins: [],
      filter: 'all',
      groupChains: true,
      searchQuery: '',
      externalLinksStore: extStore,
    });

    expect(res.viewModels[0].visible).toBe(true);
    expect(res.viewModels[1].visible).toBe(false);
    expect(res.viewModels[0].externalLink?.accountLabel).toBe('Free');
    expect(res.viewModels[0].externalLink?.direction).toBe('moved_out');
  });
});

describe('Adapter UI integration: /library chip, in-chat banner, and modal editor', () => {
  it('renders /library external chip as native <a href> with proper left-click, modifier-click, middle-click, and contextmenu behavior', () => {
    const targetUrl = 'https://aistudio.google.com/prompts/prompt_free_01';
    document.body.innerHTML = `
      <ms-library>
        <ms-library-table>
          <table>
            <tbody>
              <tr class="mat-mdc-row">
                <td class="mat-column-name"><a href="/prompts/prompt_alpha_01">Project Alpha</a></td>
                <td class="mat-column-updated">1 hour ago</td>
              </tr>
            </tbody>
          </table>
        </ms-library-table>
      </ms-library>
    `;

    const rows = getLibraryRows(document);
    expect(rows).toHaveLength(1);

    const rowClickSpy = vi.fn();
    const rowAuxClickSpy = vi.fn();
    const rowContextMenuSpy = vi.fn();
    rows[0].rowEl.addEventListener('click', rowClickSpy);
    rows[0].rowEl.addEventListener('auxclick', rowAuxClickSpy);
    rows[0].rowEl.addEventListener('contextmenu', rowContextMenuSpy);
    const chipClickSpy = vi.fn();

    syncLibraryRowBadges(
      rows[0],
      {
        isPinned: false,
        chainCount: 0,
        showArchived: false,
        showLink: false,
        externalLink: {
          promptId: 'prompt_alpha_01',
          direction: 'moved_out',
          accountLabel: 'Free',
          targetUrl,
          note: 'Hit Pro RPD',
        },
      },
      { onExternalChipClick: chipClickSpy }
    );

    const metaLine = rows[0].rowEl.querySelector<HTMLElement>(`[${LIBRARY_ROW_META_ATTR}="1"]`)!;
    const chip = metaLine.querySelector<HTMLAnchorElement>('a.aispp-lib-ext-chip')!;
    expect(chip).not.toBeNull();
    expect(chip.tagName).toBe('A');
    expect(chip.getAttribute('href')).toBe(targetUrl);
    expect(chip.href).toBe(targetUrl);
    expect(chip.getAttribute('target')).toBe('_blank');
    expect(chip.getAttribute('rel')).toBe('noopener noreferrer');
    expect(chip.textContent).toBe('↗ Moved · Free');
    expect(chip.getAttribute('title')).toContain('Hit Pro RPD');
    expect(chip.getAttribute('title')).toContain('Right-click → Open link as [Profile]');
    // Must not be nested inside any ancestor <a>
    expect(chip.parentElement?.closest('a')).toBeNull();

    // Plain left-click calls preventDefault() + stopPropagation() and opens popover
    const plainLeft = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    chip.dispatchEvent(plainLeft);
    expect(plainLeft.defaultPrevented).toBe(true);
    expect(chipClickSpy).toHaveBeenCalledTimes(1);
    expect(chipClickSpy).toHaveBeenCalledWith('prompt_alpha_01', chip);
    expect(rowClickSpy).not.toHaveBeenCalled();

    // Ctrl+click does NOT call preventDefault(), calls stopPropagation(), and does NOT open popover
    const ctrlClick = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: true,
    });
    chip.dispatchEvent(ctrlClick);
    expect(ctrlClick.defaultPrevented).toBe(false);
    expect(chipClickSpy).toHaveBeenCalledTimes(1);
    expect(rowClickSpy).not.toHaveBeenCalled();

    // Cmd+click (metaKey) does NOT call preventDefault(), calls stopPropagation(), and does NOT open popover
    const metaClick = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      button: 0,
      metaKey: true,
    });
    chip.dispatchEvent(metaClick);
    expect(metaClick.defaultPrevented).toBe(false);
    expect(chipClickSpy).toHaveBeenCalledTimes(1);
    expect(rowClickSpy).not.toHaveBeenCalled();

    // Middle-click (auxclick) does NOT call preventDefault() and calls stopPropagation()
    const midClick = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
    chip.dispatchEvent(midClick);
    expect(midClick.defaultPrevented).toBe(false);
    expect(rowAuxClickSpy).not.toHaveBeenCalled();

    // Right-click (contextmenu) does NOT call preventDefault() so native "Open link as [Profile]" works
    const ctxMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    chip.dispatchEvent(ctxMenu);
    expect(ctxMenu.defaultPrevented).toBe(false);
    expect(rowContextMenuSpy).not.toHaveBeenCalled();

    clearLibraryRowEnhancements(document);
    expect(document.querySelector(`[${LIBRARY_ROW_META_ATTR}]`)).toBeNull();
  });

  it('rejects non-http(s) URLs on /library chip and does not pollute promptId detection on button-titled rows', () => {
    document.body.innerHTML = `
      <ms-library>
        <ms-library-table>
          <table>
            <tbody>
              <tr class="mat-mdc-row">
                <td class="mat-column-name"><button type="button" class="name-btn">Project Alpha</button></td>
                <td class="mat-column-updated">2 hours ago</td>
              </tr>
            </tbody>
          </table>
        </ms-library-table>
      </ms-library>
    `;

    const rows = getLibraryRows(document);
    expect(rows).toHaveLength(1);
    expect(rows[0].promptId).toBeNull();

    // Unsafe URL must never be bound to an <a href>
    syncLibraryRowBadges(rows[0], {
      isPinned: false,
      chainCount: 0,
      showArchived: false,
      showLink: false,
      externalLink: {
        promptId: 'prompt_alpha_01',
        direction: 'moved_out',
        accountLabel: 'Account B',
        targetUrl: 'javascript:alert(1)',
      },
    });
    expect(rows[0].rowEl.querySelector('.aispp-lib-ext-chip')).toBeNull();

    // Valid URL renders <a href> without polluting subsequent getLibraryRows() promptId/title reads
    syncLibraryRowBadges(rows[0], {
      isPinned: false,
      chainCount: 0,
      showArchived: false,
      showLink: false,
      externalLink: {
        promptId: 'prompt_alpha_01',
        direction: 'continued_from',
        accountLabel: 'Account B',
        targetUrl: 'https://aistudio.google.com/prompts/prompt_external_99',
      },
    });

    const chip = rows[0].rowEl.querySelector<HTMLAnchorElement>('a.aispp-lib-ext-chip')!;
    expect(chip).not.toBeNull();
    expect(chip.textContent).toBe('↙ From · Account B');
    expect(chip.href).toBe('https://aistudio.google.com/prompts/prompt_external_99');

    const rowsAfter = getLibraryRows(document);
    expect(rowsAfter).toHaveLength(1);
    expect(rowsAfter[0].promptId).toBeNull();
    expect(rowsAfter[0].title).toBe('Project Alpha');
  });

  it('renders Lineage Map external pill and open link as native <a href> with untouched contextmenu', async () => {
    let lineage = createEmptyLineageStore();
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha',
      toTitle: 'Project Alpha v2',
    }).store;

    const targetUrl = 'https://aistudio.google.com/prompts/prompt_ext_02';
    const extStore = setExternalLink(createEmptyExternalLinksStore(), {
      promptId: 'prompt_alpha_02',
      targetUrl,
      accountLabel: 'Account B',
      direction: 'moved_out',
      note: 'Moved after quota cap',
      updatedAt: 1700000700000,
    }).store;

    const timers = new PluginDisposables();
    let mountedDlg: HTMLDialogElement | null = null;
    const modal = new LineageMapModal({
      getStore: () => lineage,
      getExternalLinksStore: () => extStore,
      getHistory: async () => [],
      getCurrentChatId: () => 'prompt_alpha_02',
      getCurrentChatTitle: () => 'Project Alpha v2',
      getRenamePrefix: () => '[TRANSFERRED] ',
      onManualLink: async () => ({ ok: true }),
      onRemoveEdge: async () => {},
      onRemoveNode: async () => {},
      onCopyBrief: async () => {},
      mountDialog: (_id, dlg) => {
        mountedDlg = dlg;
        if (typeof dlg.showModal !== 'function') {
          dlg.showModal = () => dlg.setAttribute('open', '');
        }
        if (typeof dlg.close !== 'function') {
          dlg.close = () => dlg.removeAttribute('open');
        }
        document.body.appendChild(dlg);
      },
      unmountDialog: () => {
        mountedDlg?.remove();
        mountedDlg = null;
      },
      timers,
    });

    await modal.open('prompt_alpha_01');
    expect(mountedDlg).not.toBeNull();

    const pill = mountedDlg!.querySelector<HTMLAnchorElement>('a.aispp-lineage-ext-pill')!;
    const openLink = mountedDlg!.querySelector<HTMLAnchorElement>('a.aispp-lineage-ext-link')!;
    expect(pill).not.toBeNull();
    expect(pill.tagName).toBe('A');
    expect(pill.href).toBe(targetUrl);
    expect(pill.getAttribute('target')).toBe('_blank');
    expect(pill.getAttribute('rel')).toBe('noopener noreferrer');
    expect(pill.textContent).toBe('↗ Moved to Account B');

    expect(openLink).not.toBeNull();
    expect(openLink.href).toBe(targetUrl);
    expect(openLink.getAttribute('target')).toBe('_blank');
    expect(openLink.getAttribute('rel')).toBe('noopener noreferrer');

    const ctxMenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
    pill.dispatchEvent(ctxMenu);
    expect(ctxMenu.defaultPrevented).toBe(false);

    modal.dispose();
    timers.disposeAll();
  });

  it('mounts slim in-chat banner with real <a href> above ms-autoscroll-container and cleans up on dismiss/dispose', () => {
    document.body.innerHTML = `
      <main>
        <ms-prompt-header><h1>Project Alpha</h1></ms-prompt-header>
        <div class="chat-body">
          <ms-autoscroll-container><ms-chat-turn>Hello</ms-chat-turn></ms-autoscroll-container>
        </div>
      </main>
    `;

    let store = setExternalLink(createEmptyExternalLinksStore(), {
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_free_01',
      accountLabel: 'Free',
      direction: 'moved_out',
      note: 'Hit Pro RPD, continuing on Free',
      updatedAt: 1700000200000,
    }).store;

    const timers = new PluginDisposables();
    const onEdit = vi.fn();
    const onCopyUrl = vi.fn(async () => true);

    const banner = new ExternalLinkInChatBanner({
      getStore: () => store,
      getCurrentPromptId: () => 'prompt_alpha_01',
      isLightTheme: () => false,
      mountBannerHost: (host) => mountChatTopBanner(document, host),
      unmountBannerHost: () => unmountChatTopBanner(document),
      onCopyUrl,
      onEdit,
      timers,
    });

    banner.sync(false);

    const host = document.querySelector<HTMLElement>(`[${CHAT_TOP_BANNER_ATTR}="1"]`)!;
    expect(host).not.toBeNull();
    expect(host.nextElementSibling?.tagName).toBe('MS-AUTOSCROLL-CONTAINER');

    const shadow = banner.getShadowRoot()!;
    const anchor = shadow.querySelector<HTMLAnchorElement>('a.aispp-ext-banner-link')!;
    expect(anchor).not.toBeNull();
    expect(anchor.getAttribute('href')).toBe('https://aistudio.google.com/prompts/prompt_free_01');
    expect(anchor.getAttribute('target')).toBe('_blank');
    expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');

    // Dismiss hides banner for this tab session
    shadow.querySelector<HTMLButtonElement>('.aispp-ext-banner-dismiss')!.click();
    expect(document.querySelector(`[${CHAT_TOP_BANNER_ATTR}="1"]`)).toBeNull();

    // Clearing dismissal after an edit re-shows updated banner
    banner.clearDismissal('prompt_alpha_01');
    store = setExternalLink(store, {
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_pro_01',
      accountLabel: 'Pro',
      direction: 'continued_from',
      updatedAt: 1700000300000,
    }).store;
    banner.sync(false);

    const updatedBadge = banner.getShadowRoot()!.querySelector('.aispp-ext-banner-badge')!;
    expect(updatedBadge.textContent).toBe('↙ Continued from Pro');

    banner.dispose();
    timers.disposeAll();
    expect(document.querySelector(`[${CHAT_TOP_BANNER_ATTR}="1"]`)).toBeNull();
  });

  it('shows clean notice in ExternalLinkModal when invoked on unsaved /prompts/new_chat', () => {
    let mountedDlg: HTMLDialogElement | null = null;
    const modal = new ExternalLinkModal({
      getStore: () => createEmptyExternalLinksStore(),
      getCurrentChatInfo: () => ({ promptId: null, title: 'New chat' }),
      onSave: async () => ({ ok: true }),
      onRemove: async () => {},
      mountDialog: (_id, dlg) => {
        mountedDlg = dlg;
        document.body.appendChild(dlg);
      },
      unmountDialog: () => {
        mountedDlg?.remove();
        mountedDlg = null;
      },
    });

    modal.open();
    expect(mountedDlg).not.toBeNull();
    expect(mountedDlg!.textContent).toContain('does not have a saved ID yet');

    modal.dispose();
    expect(mountedDlg).toBeNull();
  });

  it('renders custom chips with × removal before defaults and highlights active chip case-insensitively', async () => {
    let store = saveCustomLabel(createEmptyExternalLinksStore(), 'Account B');
    store = saveCustomLabel(store, 'Alt Profile');
    let mountedDlg: HTMLDialogElement | null = null;

    const modal = new ExternalLinkModal({
      getStore: () => store,
      getCurrentChatInfo: () => ({ promptId: 'prompt_alpha_01', title: 'Project Alpha' }),
      onSave: async () => ({ ok: true }),
      onRemove: async () => {},
      onRemoveCustomLabel: async (label) => {
        store = removeCustomLabel(store, label);
      },
      mountDialog: (_id, dlg) => {
        mountedDlg = dlg;
        document.body.appendChild(dlg);
      },
      unmountDialog: () => {
        mountedDlg?.remove();
        mountedDlg = null;
      },
    });

    modal.open();
    expect(mountedDlg).not.toBeNull();

    const chipItems = Array.from(
      mountedDlg!.querySelectorAll<HTMLElement>('.aispp-ext-quick-chip-item')
    );
    expect(chipItems.map((el) => el.dataset.label)).toEqual([
      'Alt Profile',
      'Account B',
      'Free',
      'Pro',
      'Alt',
      'Work',
    ]);
    expect(chipItems[0].querySelector('button[aria-label="Remove saved label"]')).not.toBeNull();
    expect(chipItems[2].querySelector('button[aria-label="Remove saved label"]')).toBeNull();

    // Typing a custom label highlights matching chip case-insensitively
    const labelInput = mountedDlg!.querySelector<HTMLInputElement>('.aispp-ext-label-input')!;
    labelInput.value = 'account b';
    labelInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(chipItems[1].classList.contains('is-active')).toBe(true);
    expect(chipItems[0].classList.contains('is-active')).toBe(false);

    // Clicking × removes the custom chip without overwriting the input value
    const removeBtn = chipItems[0].querySelector<HTMLButtonElement>(
      'button[aria-label="Remove saved label"]'
    )!;
    removeBtn.click();
    await Promise.resolve();

    const remainingLabels = Array.from(
      mountedDlg!.querySelectorAll<HTMLElement>('.aispp-ext-quick-chip-item')
    ).map((el) => el.dataset.label);
    expect(remainingLabels).toEqual(['Account B', 'Free', 'Pro', 'Alt', 'Work']);
    expect(labelInput.value).toBe('account b');

    modal.dispose();
  });
});

describe('Backup & Port round-trip for External Continuation Links', () => {
  it('includes aispp:data:handoff-workflow:externalLinks in account backup and restores cleanly', async () => {
    let extStore: ExternalLinksStore = createEmptyExternalLinksStore();
    extStore = setExternalLink(extStore, {
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_free_01',
      accountLabel: 'Free',
      direction: 'moved_out',
      note: 'Hit Pro RPD, continuing on Free',
      updatedAt: 1700000400000,
    }).store;

    const extKey = STORAGE_KEYS.dataKey('handoff-workflow', EXTERNAL_LINKS_DATA_KEY);
    const snapshot: Record<string, unknown> = {
      [STORAGE_KEYS.ENABLED_MAP]: { 'handoff-workflow': true },
      [extKey]: extStore,
    };

    const categories = categorizeStorageSnapshot(snapshot, [
      { id: 'handoff-workflow', name: 'Handoff Workflow', icon: '↪', order: 45 },
    ]);
    const settingsCat = categories.find((c) => c.id === SETTINGS_CATEGORY_ID);
    const handoffCat = categories.find((c) => c.id === 'data:handoff-workflow');

    expect(settingsCat?.keys).not.toContain(extKey);
    expect(handoffCat).toBeDefined();
    expect(handoffCat?.keys).toContain(extKey);
    expect(handoffCat?.detailSummary).toContain('1 external link');

    const created = createBackupBundle(snapshot, ['data:handoff-workflow']);
    const parsed = parseBackupBundle(created.json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const { storage, map } = createMemoryStorage({});
    const applied = await applyBackupImport(storage, parsed.bundle, ['data:handoff-workflow']);
    expect(applied.writtenKeys).toBe(1);
    expect(map.get(extKey)).toEqual(extStore);
    storage.dispose();
  });
});

describe('Turn checkpoint (movedAtTurnCount) persistence, normalization & updates', () => {
  it('normalizes movedAtTurnCount, preserves backward compatibility when omitted, and strips on continued_from', () => {
    expect(normalizeMovedAtTurnCount(45)).toBe(45);
    expect(normalizeMovedAtTurnCount(45.9)).toBe(45);
    expect(normalizeMovedAtTurnCount(0)).toBeUndefined();
    expect(normalizeMovedAtTurnCount(-3)).toBeUndefined();
    expect(normalizeMovedAtTurnCount(Number.NaN)).toBeUndefined();
    expect(normalizeMovedAtTurnCount('45')).toBeUndefined();

    const normalized = normalizeExternalLinksStore({
      version: 1,
      links: {
        prompt_alpha_01: {
          promptId: 'prompt_alpha_01',
          targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
          accountLabel: 'Account B',
          direction: 'moved_out',
          movedAtTurnCount: 45,
          updatedAt: 1700001000000,
        },
        prompt_alpha_legacy: {
          promptId: 'prompt_alpha_legacy',
          targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_03',
          accountLabel: 'Free',
          direction: 'moved_out',
          updatedAt: 1700001000001,
        },
        prompt_alpha_continued: {
          promptId: 'prompt_alpha_continued',
          targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_04',
          accountLabel: 'Pro',
          direction: 'continued_from',
          movedAtTurnCount: 12,
          updatedAt: 1700001000002,
        },
      },
    });

    expect(normalized.links.prompt_alpha_01.movedAtTurnCount).toBe(45);
    expect(normalized.links.prompt_alpha_legacy.movedAtTurnCount).toBeUndefined();
    expect(normalized.links.prompt_alpha_continued.movedAtTurnCount).toBeUndefined();
  });

  it('preserves existing movedAtTurnCount on metadata edits and updates via updateExternalLinkCheckpoint', () => {
    let store = setExternalLink(createEmptyExternalLinksStore(), {
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
      accountLabel: 'Account B',
      direction: 'moved_out',
      movedAtTurnCount: 45,
      updatedAt: 1000,
    }).store;

    // Editing note/label without specifying movedAtTurnCount preserves checkpoint 45
    const edited = setExternalLink(store, {
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
      accountLabel: 'Free',
      direction: 'moved_out',
      note: 'Updated note',
      updatedAt: 2000,
    });
    expect(edited.entry?.movedAtTurnCount).toBe(45);
    store = edited.store;

    // Dedicated checkpoint update helper advances checkpoint cleanly
    const bumped = updateExternalLinkCheckpoint(store, 'prompt_alpha_01', 48, 3000);
    expect(bumped.error).toBeUndefined();
    expect(bumped.entry?.movedAtTurnCount).toBe(48);
    expect(bumped.entry?.accountLabel).toBe('Free');
    expect(bumped.entry?.note).toBe('Updated note');
    store = bumped.store;

    // Rejects invalid turn counts and missing/continued_from entries
    expect(updateExternalLinkCheckpoint(store, 'prompt_alpha_01', 0).error).toBeTruthy();
    expect(updateExternalLinkCheckpoint(store, 'prompt_missing', 10).error).toBeTruthy();

    const contStore = setExternalLink(store, {
      promptId: 'prompt_alpha_02',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_01',
      accountLabel: 'Pro',
      direction: 'continued_from',
      updatedAt: 4000,
    }).store;
    expect(updateExternalLinkCheckpoint(contStore, 'prompt_alpha_02', 10).error).toBeTruthy();
  });

  it('shows checkpoint & Update to current (#48) button in ExternalLinkModal when active chat has grown', async () => {
    const store = setExternalLink(createEmptyExternalLinksStore(), {
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
      accountLabel: 'Account B',
      direction: 'moved_out',
      movedAtTurnCount: 45,
      updatedAt: 1000,
    }).store;

    let mountedDlg: HTMLDialogElement | null = null;
    const savedCalls: Array<{ movedAtTurnCount?: number }> = [];

    const modal = new ExternalLinkModal({
      getStore: () => store,
      getCurrentChatInfo: () => ({ promptId: 'prompt_alpha_01', title: 'Project Alpha' }),
      getCurrentTurnCount: () => 48,
      onSave: async (entry) => {
        savedCalls.push({ movedAtTurnCount: entry.movedAtTurnCount });
        return { ok: true };
      },
      onRemove: async () => {},
      mountDialog: (_id, dlg) => {
        mountedDlg = dlg;
        document.body.appendChild(dlg);
      },
      unmountDialog: () => {
        mountedDlg?.remove();
        mountedDlg = null;
      },
    });

    modal.open();
    const row = mountedDlg!.querySelector<HTMLElement>('.aispp-ext-checkpoint-row')!;
    expect(row.hidden).toBe(false);
    expect(row.textContent).toContain('Marked moved at turn #45');

    const updateBtn = row.querySelector<HTMLButtonElement>('[data-action="update-checkpoint"]')!;
    expect(updateBtn).not.toBeNull();
    expect(updateBtn.textContent).toBe('Update to current (#48)');

    updateBtn.click();
    expect(row.textContent).toContain('Marked moved at turn #48');
    expect(row.querySelector('[data-action="update-checkpoint"]')).toBeNull();

    mountedDlg!.querySelector<HTMLButtonElement>('.aispp-btn-primary')!.click();
    await Promise.resolve();
    expect(savedCalls).toEqual([{ movedAtTurnCount: 48 }]);

    modal.dispose();
  });
});

describe('Blocking amber composer shield & inline turn checkpoint divider', () => {
  it('mounts blocking amber composer shield ONLY on moved_out chats (not continued_from) with real <a href> and session unlock', async () => {
    document.body.innerHTML = `
      <main>
        <ms-autoscroll-container>
          <ms-chat-turn><div data-turn-role="User"><p>Turn 1</p></div></ms-chat-turn>
        </ms-autoscroll-container>
        <ms-prompt-box>
          <textarea placeholder="Start typing a prompt"></textarea>
        </ms-prompt-box>
      </main>
    `;

    const promptBox = document.querySelector<HTMLElement>('ms-prompt-box')!;
    let store = setExternalLink(createEmptyExternalLinksStore(), {
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
      accountLabel: 'Account B',
      direction: 'moved_out',
      movedAtTurnCount: 45,
      updatedAt: 1000,
    }).store;

    const timers = new PluginDisposables();
    const onCopyUrl = vi.fn(async () => true);
    const onUnlock = vi.fn();
    let activePromptId: string | null = 'prompt_alpha_01';

    const shield = new ExternalLinkComposerShield({
      getStore: () => store,
      getCurrentPromptId: () => activePromptId,
      isLightTheme: () => false,
      mountShieldHost: (host) => mountComposerShield(document, host),
      unmountShieldHost: () => unmountComposerShield(document),
      onCopyUrl,
      onUnlock,
      timers,
    });

    shield.sync(false);

    const host = document.querySelector<HTMLElement>(`[${COMPOSER_SHIELD_ATTR}="1"]`)!;
    expect(host).not.toBeNull();
    expect(host.parentElement).toBe(promptBox);
    expect(promptBox.getAttribute(COMPOSER_SHIELD_HOST_POS_ATTR)).toBe('1');
    expect(promptBox.style.position).toBe('relative');

    const shadow = shield.getShadowRoot()!;
    expect(shadow.textContent).toContain('↗ Chat moved to Account B');
    expect(shadow.textContent).toContain('Marked at turn #45');

    const anchor = shadow.querySelector<HTMLAnchorElement>('a.aispp-ext-shield-link')!;
    expect(anchor).not.toBeNull();
    expect(anchor.getAttribute('href')).toBe('https://aistudio.google.com/prompts/prompt_alpha_02');
    expect(anchor.getAttribute('target')).toBe('_blank');
    expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');
    expect(anchor.getAttribute('title')).toContain('Open link as');

    // Copy URL feedback
    const copyBtn = shadow.querySelector<HTMLButtonElement>('[data-action="copy-url"]')!;
    copyBtn.click();
    await Promise.resolve();
    expect(onCopyUrl).toHaveBeenCalledWith('https://aistudio.google.com/prompts/prompt_alpha_02');
    expect(copyBtn.textContent).toBe('Copied ✓');

    // Unlock dismisses composer shield for this tab session and restores container position
    const unlockBtn = shadow.querySelector<HTMLButtonElement>('[data-action="unlock-composer"]')!;
    unlockBtn.click();
    expect(onUnlock).toHaveBeenCalledWith('prompt_alpha_01');
    expect(shield.isDismissed('prompt_alpha_01')).toBe(true);
    expect(document.querySelector(`[${COMPOSER_SHIELD_ATTR}="1"]`)).toBeNull();
    expect(promptBox.getAttribute(COMPOSER_SHIELD_HOST_POS_ATTR)).toBeNull();
    expect(promptBox.style.position).toBe('');

    // Re-syncing while dismissed keeps it unlocked
    shield.sync(false);
    expect(document.querySelector(`[${COMPOSER_SHIELD_ATTR}="1"]`)).toBeNull();

    // Switching to a continued_from chat MUST NOT mount the blocking shield
    store = setExternalLink(store, {
      promptId: 'prompt_alpha_02',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_01',
      accountLabel: 'Free',
      direction: 'continued_from',
      updatedAt: 2000,
    }).store;
    activePromptId = 'prompt_alpha_02';
    shield.sync(false);
    expect(document.querySelector(`[${COMPOSER_SHIELD_ATTR}="1"]`)).toBeNull();

    // Clearing dismissal on prompt_alpha_01 re-mounts cleanly, then dispose tears down
    activePromptId = 'prompt_alpha_01';
    shield.clearDismissal('prompt_alpha_01');
    shield.sync(false);
    expect(document.querySelector(`[${COMPOSER_SHIELD_ATTR}="1"]`)).not.toBeNull();

    shield.dispose();
    timers.disposeAll();
    expect(document.querySelector(`[${COMPOSER_SHIELD_ATTR}="1"]`)).toBeNull();
  });

  it('renders inline turn checkpoint divider right after turn #movedAtTurnCount without affecting turn counting or extraction', () => {
    document.body.innerHTML = `
      <main>
        <ms-autoscroll-container>
          <ms-chat-turn><div data-turn-role="User"><ms-text-chunk><p>Turn 1</p></ms-text-chunk></div></ms-chat-turn>
          <ms-chat-turn><div data-turn-role="Model"><ms-text-chunk><p>Turn 2</p></ms-text-chunk></div></ms-chat-turn>
          <ms-chat-turn><div data-turn-role="User"><ms-text-chunk><p>Turn 3</p></ms-text-chunk></div></ms-chat-turn>
        </ms-autoscroll-container>
      </main>
    `;

    const store = setExternalLink(createEmptyExternalLinksStore(), {
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
      accountLabel: 'Account B',
      direction: 'moved_out',
      movedAtTurnCount: 2,
      updatedAt: 1000,
    }).store;

    const timers = new PluginDisposables();
    const divider = new ExternalLinkTurnDivider({
      getStore: () => store,
      getCurrentPromptId: () => 'prompt_alpha_01',
      isLightTheme: () => false,
      mountDividerHost: (afterTurn, host) => mountChatTurnDivider(document, afterTurn, host),
      unmountDividerHost: () => unmountChatTurnDivider(document),
      timers,
    });

    divider.sync(false);
    // Idempotent second sync should keep single divider in exact slot
    divider.sync(false);

    const dividers = document.querySelectorAll<HTMLElement>(`[${CHAT_TURN_DIVIDER_ATTR}="1"]`);
    expect(dividers).toHaveLength(1);
    const turns = Array.from(document.querySelectorAll('ms-chat-turn'));
    expect(turns[1].nextElementSibling).toBe(dividers[0]);
    expect(dividers[0].nextElementSibling).toBe(turns[2]);
    expect(divider.getShadowRoot()!.textContent).toContain('↗ Moved to Account B (turn #2)');

    // Never interferes with turn counting or transcript extraction
    expect(getChatTurnCount(document)).toBe(3);
    expect(readRenderedTurns(document)).toHaveLength(3);

    divider.dispose();
    timers.disposeAll();
    expect(document.querySelector(`[${CHAT_TURN_DIVIDER_ATTR}="1"]`)).toBeNull();
  });

  it('shows Update checkpoint and Re-lock controls in slim top banner when chat grows and composer is unlocked', async () => {
    document.body.innerHTML = `
      <main>
        <ms-prompt-header><h1>Project Alpha</h1></ms-prompt-header>
        <div class="chat-body">
          <ms-autoscroll-container><ms-chat-turn>Hello</ms-chat-turn></ms-autoscroll-container>
        </div>
      </main>
    `;

    const store = setExternalLink(createEmptyExternalLinksStore(), {
      promptId: 'prompt_alpha_01',
      targetUrl: 'https://aistudio.google.com/prompts/prompt_alpha_02',
      accountLabel: 'Free',
      direction: 'moved_out',
      movedAtTurnCount: 45,
      updatedAt: 1000,
    }).store;

    const timers = new PluginDisposables();
    const onRelockComposer = vi.fn();
    const onUpdateCheckpoint = vi.fn();

    const banner = new ExternalLinkInChatBanner({
      getStore: () => store,
      getCurrentPromptId: () => 'prompt_alpha_01',
      getCurrentTurnCount: () => 48,
      isComposerUnlocked: () => true,
      onRelockComposer,
      onUpdateCheckpoint,
      isLightTheme: () => false,
      mountBannerHost: (host) => mountChatTopBanner(document, host),
      unmountBannerHost: () => unmountChatTopBanner(document),
      onCopyUrl: async () => true,
      onEdit: () => {},
      timers,
    });

    banner.sync(false);
    const shadow = banner.getShadowRoot()!;
    expect(shadow.textContent).toContain('Turn #45');

    const updateBtn = shadow.querySelector<HTMLButtonElement>('[data-action="update-checkpoint"]')!;
    expect(updateBtn).not.toBeNull();
    expect(updateBtn.textContent).toBe('Update checkpoint (#48)');
    updateBtn.click();
    expect(onUpdateCheckpoint).toHaveBeenCalledWith('prompt_alpha_01', 48);

    const relockBtn = shadow.querySelector<HTMLButtonElement>('[data-action="relock-composer"]')!;
    expect(relockBtn).not.toBeNull();
    relockBtn.click();
    expect(onRelockComposer).toHaveBeenCalledWith('prompt_alpha_01');

    banner.dispose();
    timers.disposeAll();
  });
});
