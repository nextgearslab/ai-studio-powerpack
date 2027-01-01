import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_TOP_BANNER_ATTR,
  LIBRARY_ROW_META_ATTR,
  clearLibraryRowEnhancements,
  getLibraryRows,
  mountChatTopBanner,
  syncLibraryRowBadges,
  unmountChatTopBanner,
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
  removeCustomLabel,
  removeExternalLink,
  saveCustomLabel,
  saveExternalLinks,
  setExternalLink,
  validateExternalUrl,
  type ExternalLinksStorageLike,
  type ExternalLinksStore,
} from '../src/plugins/handoff-workflow/external-links';
import {
  ExternalLinkInChatBanner,
  ExternalLinkModal,
} from '../src/plugins/handoff-workflow/external-links-ui';
import { organizeHistoryRows } from '../src/plugins/handoff-workflow/history-logic';
import {
  addLineageLink,
  createEmptyLineageStore,
} from '../src/plugins/handoff-workflow/lineage';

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
  it('renders /library external chip in metadata line and invokes callback without bubbling', () => {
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
    rows[0].rowEl.addEventListener('click', rowClickSpy);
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
          targetUrl: 'https://aistudio.google.com/prompts/prompt_free_01',
          note: 'Hit Pro RPD',
        },
      },
      { onExternalChipClick: chipClickSpy }
    );

    const metaLine = rows[0].rowEl.querySelector<HTMLElement>(`[${LIBRARY_ROW_META_ATTR}="1"]`)!;
    const chip = metaLine.querySelector<HTMLButtonElement>('.aispp-lib-ext-chip')!;
    expect(chip).not.toBeNull();
    expect(chip.textContent).toBe('↗ Moved · Free');

    chip.click();
    expect(chipClickSpy).toHaveBeenCalledWith('prompt_alpha_01', chip);
    expect(rowClickSpy).not.toHaveBeenCalled();

    clearLibraryRowEnhancements(document);
    expect(document.querySelector(`[${LIBRARY_ROW_META_ATTR}]`)).toBeNull();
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
