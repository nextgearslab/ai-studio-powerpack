import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import { STORAGE_KEYS, type ShadowUiHost } from '../../src/core/types';
import { plugin as handoffPlugin } from '../../src/plugins/handoff-workflow';
import {
  MAX_MODAL_DRAFTS,
  MODAL_DRAFTS_DATA_KEY,
  MODAL_DRAFT_DEBOUNCE_MS,
  NEW_CHAT_DRAFT_KEY,
  clearModalDraft,
  getModalDraft,
  hasDraftContent,
  pruneModalDrafts,
  resolveModalDraftChatKey,
  upsertModalDraft,
  type HandoffModalDraftStore,
} from '../../src/plugins/handoff-workflow/modal-draft';
import {
  DEFAULT_HANDOFF_SETTINGS,
  saveTemplateOverride,
  type HandoffWorkflowSettings,
} from '../../src/plugins/handoff-workflow/state';
import { CODING_HANDOFF_TEMPLATE } from '../../src/plugins/handoff-workflow/templates';

function createMemoryBackend(): {
  backend: StorageBackend;
  store: Map<string, unknown>;
} {
  const store = new Map<string, unknown>();
  const listeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
  >();

  const backend: StorageBackend = {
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
        const cloned = structuredClone(v);
        changes[k] = { oldValue: store.get(k), newValue: cloned };
        store.set(k, cloned);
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

  return { backend, store };
}

function createModalHarness(
  backend: StorageBackend,
  opts: { setPromptResult?: boolean } = {}
) {
  const storage = new StorageManager(backend);
  const bus = new EventBus();
  const mountedDialogs = new Map<string, HTMLDialogElement>();
  const registeredQuickActions: Array<{
    id: string;
    label: string;
    onClick: () => void | Promise<void>;
  }> = [];
  const setPromptSpy = vi.fn(async () => opts.setPromptResult ?? true);

  const ui: ShadowUiHost = {
    toast: vi.fn(),
    mountFloatingPanel: vi.fn(),
    unmountFloatingPanel: vi.fn(),
    registerToolbarButton: vi.fn(),
    unregisterToolbarButton: vi.fn(),
    registerQuickAction: vi.fn((def) => registeredQuickActions.push(def)),
    unregisterQuickAction: vi.fn(),
    setPillBadge: vi.fn(),
    mountDialog: vi.fn((id, el) => {
      Object.assign(el, {
        showModal: () => {
          el.setAttribute('open', '');
        },
        close: () => {
          if (el.hasAttribute('open')) {
            el.removeAttribute('open');
            el.dispatchEvent(new Event('close'));
          }
        },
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

  const manager = new PluginManager({
    bus,
    bridge: { setFlag: vi.fn(), setFlags: vi.fn(), requestStats: vi.fn() },
    storage,
    ui,
    adapter: {
      selectors: {
        getCurrentChatTitle: () => 'Test Chat Session',
        isNewChatPath: () => false,
        extractMarkdownFromRpcPayload: () => '',
        hasCodeBlockCopyButton: () => false,
      } as never,
      actions: {
        setPromptText: setPromptSpy,
        submitPrompt: vi.fn(async () => false),
        waitForStreamComplete: vi.fn(),
        getLastResponseMarkdown: vi.fn(() => ''),
        getModelTurns: vi.fn(() => []),
        navigateToNewChat: vi.fn(async () => false),
      } as never,
    },
  });

  manager.register(handoffPlugin);

  return {
    storage,
    manager,
    mountedDialogs,
    registeredQuickActions,
    setPromptSpy,
    openModal: async () => {
      await registeredQuickActions.find((a) => a.label === 'Continue in New Chat')!.onClick();
      return Array.from(mountedDialogs.values())[0];
    },
  };
}

describe('handoff-workflow modal draft pure helpers', () => {
  it('resolves chat keys and detects meaningful draft content', () => {
    expect(resolveModalDraftChatKey('prompt_alpha_01')).toBe('prompt_alpha_01');
    expect(resolveModalDraftChatKey(null)).toBe(NEW_CHAT_DRAFT_KEY);
    expect(resolveModalDraftChatKey('   ')).toBe(NEW_CHAT_DRAFT_KEY);
    expect(resolveModalDraftChatKey('__proto__')).toBe(NEW_CHAT_DRAFT_KEY);

    expect(hasDraftContent(null)).toBe(false);
    expect(hasDraftContent({ customNote: '   \n  ', templateId: 'coding' })).toBe(false);
    expect(hasDraftContent({ customNote: 'Focus on parser invariants.' })).toBe(true);
    expect(
      hasDraftContent({ customNote: '', customTemplateText: 'Custom template body' })
    ).toBe(true);
    expect(
      hasDraftContent({
        customNote: '',
        unsavedPreviewEdits: { coding: 'Edited coding preview' },
      })
    ).toBe(true);
    expect(
      hasDraftContent({
        customNote: '',
        unsavedPreviewEdits: { coding: '   ' },
      })
    ).toBe(false);
  });

  it('saves, restores, isolates, and clears customNote, customTemplateText, and unsavedPreviewEdits per chat key', () => {
    let store: HandoffModalDraftStore = {};

    store = upsertModalDraft(
      store,
      'prompt_alpha_01',
      {
        templateId: 'coding',
        customNote: 'Keep exact CLI flags.',
        customTemplateText: 'Draft custom template alpha',
        unsavedPreviewEdits: {
          coding: 'Unsaved coding preview alpha',
          universal: '   ',
        },
      },
      { now: 1000 }
    );

    store = upsertModalDraft(
      store,
      'prompt_beta_02',
      {
        templateId: 'custom',
        customNote: 'Summarize design decisions.',
        customTemplateText: 'Draft custom template beta',
      },
      { now: 2000 }
    );

    const alpha = getModalDraft(store, 'prompt_alpha_01');
    expect(alpha).toEqual({
      templateId: 'coding',
      customNote: 'Keep exact CLI flags.',
      customTemplateText: 'Draft custom template alpha',
      unsavedPreviewEdits: { coding: 'Unsaved coding preview alpha' },
      updatedAt: 1000,
    });

    const beta = getModalDraft(store, 'prompt_beta_02');
    expect(beta).toEqual({
      templateId: 'custom',
      customNote: 'Summarize design decisions.',
      customTemplateText: 'Draft custom template beta',
      updatedAt: 2000,
    });

    expect(getModalDraft(store, 'prompt_gamma_03')).toBeNull();

    // Upserting an empty draft removes that chat's entry without touching other chats
    const afterEmptyUpsert = upsertModalDraft(
      store,
      'prompt_alpha_01',
      { templateId: 'coding', customNote: '   ' },
      { now: 3000 }
    );
    expect(getModalDraft(afterEmptyUpsert, 'prompt_alpha_01')).toBeNull();
    expect(getModalDraft(afterEmptyUpsert, 'prompt_beta_02')).toEqual(beta);

    // Explicit clearModalDraft removes only the targeted chat key
    const afterClear = clearModalDraft(store, 'prompt_beta_02');
    expect(getModalDraft(afterClear, 'prompt_beta_02')).toBeNull();
    expect(getModalDraft(afterClear, 'prompt_alpha_01')).toEqual(alpha);
  });

  it('caps stored drafts at 15 entries and evicts oldest by updatedAt', () => {
    let store: HandoffModalDraftStore = {};
    for (let i = 1; i <= 18; i++) {
      const chatKey = `prompt_item_${String(i).padStart(2, '0')}`;
      store = upsertModalDraft(
        store,
        chatKey,
        {
          templateId: 'universal',
          customNote: `Draft note #${i}`,
        },
        { now: i * 1000 }
      );
    }

    expect(Object.keys(store)).toHaveLength(MAX_MODAL_DRAFTS);
    // Oldest 3 (updatedAt 1000, 2000, 3000) evicted
    expect(getModalDraft(store, 'prompt_item_01')).toBeNull();
    expect(getModalDraft(store, 'prompt_item_02')).toBeNull();
    expect(getModalDraft(store, 'prompt_item_03')).toBeNull();
    // 4..18 retained
    expect(getModalDraft(store, 'prompt_item_04')?.customNote).toBe('Draft note #4');
    expect(getModalDraft(store, 'prompt_item_18')?.customNote).toBe('Draft note #18');

    // Touching prompt_item_04 with a newer timestamp keeps it ahead of prompt_item_05 on next eviction
    store = upsertModalDraft(
      store,
      'prompt_item_04',
      { customNote: 'Refreshed draft #4' },
      { now: 50_000 }
    );
    store = upsertModalDraft(
      store,
      'prompt_item_19',
      { customNote: 'Draft note #19' },
      { now: 51_000 }
    );

    expect(Object.keys(store)).toHaveLength(MAX_MODAL_DRAFTS);
    expect(getModalDraft(store, 'prompt_item_04')?.customNote).toBe('Refreshed draft #4');
    expect(getModalDraft(store, 'prompt_item_05')).toBeNull();
    expect(getModalDraft(store, 'prompt_item_19')?.customNote).toBe('Draft note #19');

    // Direct pruneModalDrafts enforces custom max cleanly
    const pruned = pruneModalDrafts(store, 3);
    expect(Object.keys(pruned).sort()).toEqual([
      'prompt_item_04',
      'prompt_item_18',
      'prompt_item_19',
    ]);
  });
});

describe('handoff-workflow modal draft persistence & backdrop guard', () => {
  it('preserves typed note, custom template text, unsaved preview edits, and template tab across accidental close/reopen and reload', async () => {
    const { backend, store } = createMemoryBackend();
    const origPath = location.pathname;
    history.replaceState({}, '', '/prompts/prompt_alpha_01');

    const s1 = createModalHarness(backend);
    await s1.manager.boot();

    try {
      // Seed a saved coding override so we verify unsaved edits never clobber it
      const scoped = s1.storage.createScoped<HandoffWorkflowSettings>(
        'handoff-workflow',
        DEFAULT_HANDOFF_SETTINGS
      );
      await saveTemplateOverride(scoped, 'coding', 'Saved Coding Override Base');

      const dialog = await s1.openModal();
      const noteEl = dialog.querySelector('textarea.aispp-handoff-note') as HTMLTextAreaElement;
      const editorEl = dialog.querySelector(
        'textarea.aispp-handoff-prompt-editor'
      ) as HTMLTextAreaElement;
      const draftControls = dialog.querySelector(
        '.aispp-handoff-draft-controls'
      ) as HTMLSpanElement;
      const buttons = Array.from(dialog.querySelectorAll('button'));
      const codingTab = buttons.find((b) => b.textContent === 'Coding / Repo') as HTMLButtonElement;
      const customTab = buttons.find((b) => b.textContent === 'Custom') as HTMLButtonElement;
      const cancelBtn = buttons.find((b) => b.textContent === 'Cancel') as HTMLButtonElement;

      // Initially hidden when note is empty
      expect(draftControls.hidden).toBe(true);

      // Edit Custom template draft
      customTab.click();
      editorEl.value = 'Unsent custom template draft text';
      editorEl.dispatchEvent(new Event('input'));

      // Switch to Coding / Repo, make an unsaved preview edit, and type a Custom Note
      codingTab.click();
      editorEl.value = 'Unsaved coding preview edit for this chat';
      editorEl.dispatchEvent(new Event('input'));

      noteEl.value = 'Emphasize zero-PII fixtures and strict layering.';
      noteEl.dispatchEvent(new Event('input'));

      expect(draftControls.hidden).toBe(false);
      expect(draftControls.textContent).toContain('Draft saved');

      // Close immediately via Cancel (before 250ms debounce fires) -> must flush immediately
      cancelBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      expect(dialog.open).toBe(false);

      const persistedRaw = store.get(
        STORAGE_KEYS.dataKey('handoff-workflow', MODAL_DRAFTS_DATA_KEY)
      ) as HandoffModalDraftStore;
      expect(persistedRaw?.prompt_alpha_01).toMatchObject({
        templateId: 'coding',
        customNote: 'Emphasize zero-PII fixtures and strict layering.',
        customTemplateText: 'Unsent custom template draft text',
        unsavedPreviewEdits: {
          custom: 'Unsent custom template draft text',
          coding: 'Unsaved coding preview edit for this chat',
        },
      });
    } finally {
      await s1.manager.disposeAll();
    }

    // Simulate reload + another chat changing defaultTemplate to 'universal'
    const s2 = createModalHarness(backend);
    await s2.manager.boot();
    try {
      const scoped = s2.storage.createScoped<HandoffWorkflowSettings>(
        'handoff-workflow',
        DEFAULT_HANDOFF_SETTINGS
      );
      await scoped.setSettings({ defaultTemplate: 'universal' });

      // Reopen on prompt_alpha_01 -> restores template tab, customNote, and unsaved preview edits
      const dialog = await s2.openModal();
      const noteEl = dialog.querySelector('textarea.aispp-handoff-note') as HTMLTextAreaElement;
      const editorEl = dialog.querySelector(
        'textarea.aispp-handoff-prompt-editor'
      ) as HTMLTextAreaElement;
      const draftControls = dialog.querySelector(
        '.aispp-handoff-draft-controls'
      ) as HTMLSpanElement;
      const buttons = Array.from(dialog.querySelectorAll('button'));
      const codingTab = buttons.find((b) => b.textContent === 'Coding / Repo') as HTMLButtonElement;
      const customTab = buttons.find((b) => b.textContent === 'Custom') as HTMLButtonElement;
      const resetBtn = buttons.find((b) => b.textContent === 'Reset to Default') as HTMLButtonElement;

      expect(codingTab.getAttribute('aria-checked')).toBe('true');
      expect(noteEl.value).toBe('Emphasize zero-PII fixtures and strict layering.');
      expect(editorEl.value).toBe('Unsaved coding preview edit for this chat');
      expect(draftControls.hidden).toBe(false);

      // Saved override is still intact in settings
      expect((await scoped.getSettings()).templateOverrides.coding).toBe(
        'Saved Coding Override Base'
      );

      // Switching to Custom tab restores the unsent custom template draft too
      customTab.click();
      expect(editorEl.value).toBe('Unsent custom template draft text');

      // Switching back to Coding and clicking Reset to Default still works cleanly
      codingTab.click();
      expect(editorEl.value).toBe('Unsaved coding preview edit for this chat');
      resetBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      expect(editorEl.value).toBe(CODING_HANDOFF_TEMPLATE);
      expect((await scoped.getSettings()).templateOverrides.coding).toBeUndefined();
    } finally {
      await s2.manager.disposeAll();
      history.replaceState({}, '', origPath);
    }
  });

  it('clears the draft immediately when clicking Clear or when starting the handoff workflow, and flushes on debounced input & beforeunload', async () => {
    const { backend, store } = createMemoryBackend();
    const origPath = location.pathname;
    history.replaceState({}, '', '/prompts/prompt_alpha_02');

    const harness = createModalHarness(backend);
    await harness.manager.boot();

    try {
      const dialog = await harness.openModal();
      const noteEl = dialog.querySelector('textarea.aispp-handoff-note') as HTMLTextAreaElement;
      const draftControls = dialog.querySelector(
        '.aispp-handoff-draft-controls'
      ) as HTMLSpanElement;
      const clearBtn = dialog.querySelector(
        'button.aispp-handoff-draft-clear'
      ) as HTMLButtonElement;
      const submitBtn = Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent === 'Continue in New Chat'
      ) as HTMLButtonElement;

      // 1. Auto-saves after ~250ms debounce
      noteEl.value = 'Debounced auto-save note';
      noteEl.dispatchEvent(new Event('input'));
      expect(draftControls.hidden).toBe(false);

      await new Promise((r) => setTimeout(r, MODAL_DRAFT_DEBOUNCE_MS + 60));
      const storageKey = STORAGE_KEYS.dataKey('handoff-workflow', MODAL_DRAFTS_DATA_KEY);
      expect(
        (store.get(storageKey) as HandoffModalDraftStore)?.prompt_alpha_02?.customNote
      ).toBe('Debounced auto-save note');

      // 2. Clicking Clear wipes note and removes saved draft immediately
      clearBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      expect(noteEl.value).toBe('');
      expect(draftControls.hidden).toBe(true);
      expect(
        (store.get(storageKey) as HandoffModalDraftStore)?.prompt_alpha_02
      ).toBeUndefined();

      // 3. beforeunload flushes immediately without waiting for debounce
      noteEl.value = 'Unsaved beforeunload note';
      noteEl.dispatchEvent(new Event('input'));
      window.dispatchEvent(new Event('beforeunload'));
      await new Promise((r) => setTimeout(r, 20));
      expect(
        (store.get(storageKey) as HandoffModalDraftStore)?.prompt_alpha_02?.customNote
      ).toBe('Unsaved beforeunload note');

      // 4. Starting handoff workflow clears the draft
      submitBtn.click();
      await new Promise((r) => setTimeout(r, 30));
      expect(harness.setPromptSpy).toHaveBeenCalledTimes(1);
      expect(
        (store.get(storageKey) as HandoffModalDraftStore)?.prompt_alpha_02
      ).toBeUndefined();

      // Reopening after handoff starts with a clean empty note
      await harness.openModal();
      expect(noteEl.value).toBe('');
      expect(draftControls.hidden).toBe(true);
    } finally {
      await harness.manager.disposeAll();
      history.replaceState({}, '', origPath);
    }
  });

  it('guards against accidental backdrop drag-close while allowing intentional backdrop clicks and preserving draft', async () => {
    const { backend, store } = createMemoryBackend();
    const origPath = location.pathname;
    history.replaceState({}, '', '/prompts/prompt_alpha_03');

    const harness = createModalHarness(backend);
    await harness.manager.boot();

    try {
      const dialog = await harness.openModal();
      const noteEl = dialog.querySelector('textarea.aispp-handoff-note') as HTMLTextAreaElement;

      noteEl.value = 'Keep this note during text selection drag';
      noteEl.dispatchEvent(new Event('input'));
      expect(dialog.open).toBe(true);

      // Drag-select starting inside textarea and releasing on dialog backdrop -> MUST NOT close
      noteEl.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      noteEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      dialog.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(dialog.open).toBe(true);

      // Stray click directly on dialog without prior backdrop pointerdown -> MUST NOT close
      dialog.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(dialog.open).toBe(true);

      // Intentional backdrop click: BOTH pointerdown and click on <dialog> -> DOES close & preserves draft
      dialog.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      dialog.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 20));
      expect(dialog.open).toBe(false);

      const storageKey = STORAGE_KEYS.dataKey('handoff-workflow', MODAL_DRAFTS_DATA_KEY);
      expect(
        (store.get(storageKey) as HandoffModalDraftStore)?.prompt_alpha_03?.customNote
      ).toBe('Keep this note during text selection drag');

      // Reopening restores the preserved draft
      await harness.openModal();
      expect(dialog.open).toBe(true);
      expect(noteEl.value).toBe('Keep this note during text selection drag');
    } finally {
      await harness.manager.disposeAll();
      history.replaceState({}, '', origPath);
    }
  });
});
