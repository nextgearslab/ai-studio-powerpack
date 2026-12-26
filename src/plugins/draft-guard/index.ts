import type { PluginContext, PowerpackPlugin } from '../../core/types';

export interface DraftEntry {
  text: string;
  ts: number;
  from: string;
}

export interface DraftStore {
  byChat: Record<string, DraftEntry>;
  lastActive: DraftEntry | null;
}

export interface DraftGuardSettings extends Record<string, unknown> {
  globalDrafts: boolean;
  maxSavedDrafts: number;
  showToasts: boolean;
}

const DATA_KEY = 'store';

function createEmptyStore(): DraftStore {
  return { byChat: {}, lastActive: null };
}

class DraftGuardController {
  private ctx: PluginContext<DraftGuardSettings> | null = null;
  private settings: DraftGuardSettings = {
    globalDrafts: true,
    maxSavedDrafts: 25,
    showToasts: true,
  };
  private isApplyingDraft = false;
  private lastDraftTypingAt = 0;
  private lastSubmittedAt = 0;
  private restoredDraftForPath: string | null = null;
  private draftDebounceId = -1;
  private lastPathname = location.pathname;
  private activeAbort: AbortController | null = null;
  private lastPersistedKey: string | null = null;
  private lastPersistedText: string | null = null;

  async init(ctx: PluginContext<DraftGuardSettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();
    this.lastPathname = location.pathname;
    this.restoredDraftForPath = null;
    this.isApplyingDraft = false;
    this.activeAbort = ctx.timers.createAbortController();

    ctx.bus.on('route:change', (ev) => {
      const pathChanged = ev.pathname !== this.lastPathname;
      this.lastPathname = ev.pathname;
      if (pathChanged || ctx.adapter.selectors.isNewChatPath(ev.pathname)) {
        this.restoredDraftForPath = null;
      }
      if (ctx.adapter.selectors.isPromptPagePath(ev.pathname)) {
        void this.restoreDraftForCurrentChat();
      }
    });

    // Debounced auto-save on typing/paste/cut
    for (const evtName of ['input', 'paste', 'cut'] as const) {
      ctx.timers.addEventListener(
        document,
        evtName,
        (e) => {
          if (this.isApplyingDraft) return;
          if (ctx.adapter.selectors.isPromptTextarea(e.target)) {
            this.scheduleDraftSave(e.target);
          }
        },
        true
      );
    }

    // Detect Ctrl+Enter / Cmd+Enter submit inside the prompt box
    ctx.timers.addEventListener(
      document,
      'keydown',
      (e) => {
        if (this.isApplyingDraft) return;
        if (!ctx.adapter.selectors.isPromptTextarea(e.target)) return;
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          const text = ctx.adapter.actions.readPromptText(e.target);
          if (text.trim().length > 0) {
            void this.clearDraftOnSubmit();
          }
        }
      },
      true
    );

    // Detect clicks on Run submit button or New Chat / Playground links
    ctx.timers.addEventListener(
      document,
      'click',
      (e) => {
        const { selectors } = ctx.adapter;
        if (selectors.isSubmitTriggerClick(e.target)) {
          void this.clearDraftOnSubmit();
          return;
        }
        if (selectors.isNewChatTriggerClick(e.target)) {
          void this.persistCurrentDraft();
        }
      },
      true
    );

    // Flush pending draft immediately when tab closes, refreshes, or hides
    ctx.timers.addEventListener(window, 'beforeunload', () => {
      void this.persistCurrentDraft();
    });
    ctx.timers.addEventListener(window, 'pagehide', () => {
      void this.persistCurrentDraft();
    });
    ctx.timers.addEventListener(document, 'visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        void this.persistCurrentDraft();
      }
    });

    if (document.readyState === 'loading') {
      ctx.timers.addEventListener(
        document,
        'DOMContentLoaded',
        () => {
          void this.restoreDraftForCurrentChat();
        },
        { once: true }
      );
    } else {
      void this.restoreDraftForCurrentChat();
    }
  }

  onSettingsChange(next: DraftGuardSettings): void {
    this.settings = next;
  }

  dispose(): void {
    this.activeAbort?.abort();
    this.activeAbort = null;
    if (this.ctx && this.draftDebounceId !== -1) {
      this.ctx.timers.clearTimeout(this.draftDebounceId);
      this.draftDebounceId = -1;
    }
    this.lastPersistedKey = null;
    this.lastPersistedText = null;
    this.ctx = null;
  }

  async loadStore(ctxOverride?: PluginContext<DraftGuardSettings>): Promise<DraftStore> {
    const ctx = ctxOverride ?? this.ctx;
    if (!ctx) return createEmptyStore();
    const raw = await ctx.storage.getData<Partial<DraftStore>>(DATA_KEY, createEmptyStore());
    return {
      byChat: raw?.byChat && typeof raw.byChat === 'object' ? raw.byChat : {},
      lastActive: raw?.lastActive || null,
    };
  }

  async clearAllDrafts(ctxOverride?: PluginContext<DraftGuardSettings>): Promise<void> {
    const ctx = ctxOverride ?? this.ctx;
    if (!ctx) return;
    await ctx.storage.setData(DATA_KEY, createEmptyStore());
    this.lastPersistedKey = null;
    this.lastPersistedText = null;
    ctx.ui.toast('All saved drafts cleared', { level: 'info', durationMs: 2200 });
  }

  private getChatDraftKey(pathname: string = location.pathname): string {
    const isNew = this.ctx?.adapter.selectors.isNewChatPath(pathname) ?? /^\/prompts\/new_chat\/?$/.test(pathname);
    return isNew ? 'new_chat' : pathname;
  }

  private scheduleDraftSave(el: HTMLElement): void {
    if (!this.ctx || this.isApplyingDraft) return;
    this.lastDraftTypingAt = Date.now();
    if (this.draftDebounceId !== -1) {
      this.ctx.timers.clearTimeout(this.draftDebounceId);
    }
    this.draftDebounceId = this.ctx.timers.setTimeout(() => {
      this.draftDebounceId = -1;
      void this.persistCurrentDraft(el);
    }, 300);
  }

  private async persistCurrentDraft(elOverride?: HTMLElement | null): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || this.isApplyingDraft) return;
    if (Date.now() - this.lastSubmittedAt < 1200) return;

    const el = elOverride ?? ctx.adapter.selectors.findPromptTextarea();
    if (!el) return;

    const text = ctx.adapter.actions.readPromptText(el);
    const chatKey = this.getChatDraftKey();
    // Skip redundant storage read-modify-write when draft content hasn't changed (e.g. tab hide/unload)
    if (this.lastPersistedKey === chatKey && this.lastPersistedText === text) {
      return;
    }
    const maxSaved = Math.max(5, Number(this.settings.maxSavedDrafts) || 25);

    await ctx.storage.mutateData<DraftStore>(DATA_KEY, createEmptyStore(), (store) => {
      if (!store.byChat || typeof store.byChat !== 'object') store.byChat = {};

      if (text.trim().length > 0) {
        if (store.byChat[chatKey]?.text === text && store.lastActive?.from === chatKey && store.lastActive?.text === text) {
          return;
        }
        const entry: DraftEntry = { text, ts: Date.now(), from: chatKey };
        store.byChat[chatKey] = entry;
        store.lastActive = entry;
        this.pruneStore(store, maxSaved);
      } else {
        if (store.byChat[chatKey]) {
          delete store.byChat[chatKey];
        }
        if (store.lastActive && store.lastActive.from === chatKey) {
          store.lastActive = null;
        }
      }
    });
    this.lastPersistedKey = chatKey;
    this.lastPersistedText = text;
  }

  private pruneStore(store: DraftStore, maxSaved: number): void {
    const keys = Object.keys(store.byChat);
    if (keys.length <= maxSaved) return;
    keys
      .filter((k) => k !== 'new_chat')
      .sort((a, b) => (store.byChat[a]?.ts || 0) - (store.byChat[b]?.ts || 0))
      .slice(0, keys.length - maxSaved)
      .forEach((k) => delete store.byChat[k]);
  }

  private async clearDraftOnSubmit(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    this.lastSubmittedAt = Date.now();
    if (this.draftDebounceId !== -1) {
      ctx.timers.clearTimeout(this.draftDebounceId);
      this.draftDebounceId = -1;
    }

    const chatKey = this.getChatDraftKey();
    this.lastPersistedKey = null;
    this.lastPersistedText = null;
    await ctx.storage.mutateData<DraftStore>(DATA_KEY, createEmptyStore(), (store) => {
      delete store.byChat[chatKey];
      delete store.byChat['new_chat'];
      store.lastActive = null;
    });
  }

  private async restoreDraftForCurrentChat(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const { selectors, actions } = ctx.adapter;

    if (!selectors.isPromptPagePath()) return;

    const currentPathKey = location.pathname;
    if (this.restoredDraftForPath === currentPathKey) return;

    const chatKey = this.getChatDraftKey(currentPathKey);
    const store = await this.loadStore();

    // Priority 1: Exact draft for this chat (or new_chat)
    let draftText = store.byChat[chatKey]?.text || '';

    // Priority 2: If opening a new Playground tab and Global Drafts is ON, pull last unsent draft
    if (!draftText && selectors.isNewChatPath(currentPathKey) && this.settings.globalDrafts) {
      draftText = store.lastActive?.text || '';
    }

    if (!draftText || !draftText.trim()) {
      this.restoredDraftForPath = currentPathKey;
      return;
    }

    const signal = this.activeAbort?.signal;
    const el = await actions.waitForPromptTextarea(10_000, signal);
    if (!el || signal?.aborted || location.pathname !== currentPathKey) return;

    // Give Angular reactive forms a moment to bind
    await new Promise<void>((r) => ctx.timers.setTimeout(r, 350));
    if (signal?.aborted || location.pathname !== currentPathKey) return;

    if (Date.now() - this.lastDraftTypingAt < 2000 || Date.now() - this.lastSubmittedAt < 2000) {
      this.restoredDraftForPath = currentPathKey;
      return;
    }

    if (actions.readPromptText(el).trim().length > 0) {
      this.restoredDraftForPath = currentPathKey;
      return;
    }

    this.isApplyingDraft = true;
    this.restoredDraftForPath = currentPathKey;

    try {
      actions.writePromptTextSync(el, draftText);
      if (this.settings.showToasts) {
        ctx.ui.toast(`Restored draft (${draftText.length} chars)`, {
          level: 'info',
          durationMs: 2200,
        });
      }

      // Re-verify once in case Angular hydrated/cleared the control right after mount
      ctx.timers.setTimeout(() => {
        if (
          location.pathname === currentPathKey &&
          Date.now() - this.lastDraftTypingAt > 1500 &&
          Date.now() - this.lastSubmittedAt > 1500
        ) {
          const freshEl = selectors.findPromptTextarea();
          if (freshEl && actions.readPromptText(freshEl).trim().length === 0) {
            this.isApplyingDraft = true;
            actions.writePromptTextSync(freshEl, draftText);
            ctx.timers.setTimeout(() => {
              this.isApplyingDraft = false;
            }, 250);
          }
        }
      }, 650);
    } finally {
      ctx.timers.setTimeout(() => {
        this.isApplyingDraft = false;
      }, 300);
    }
  }
}

const controller = new DraftGuardController();

export const plugin: PowerpackPlugin<DraftGuardSettings> = {
  id: 'draft-guard',
  name: 'Draft Guard',
  description: 'Preserves unsent prompt drafts per chat and across new Playground tabs with Angular-safe restoration.',
  icon: '📝',
  order: 20,
  defaultEnabled: true,
  defaultSettings: {
    globalDrafts: true,
    maxSavedDrafts: 25,
    showToasts: true,
  },
  settingsSchema: [
    {
      type: 'info',
      key: 'savedCount',
      label: 'Stored chat drafts',
      getValue: async (ctx) => {
        const store = await controller.loadStore(ctx);
        const count = Object.keys(store.byChat).length;
        return `${count} saved${store.lastActive ? ' (active draft ready)' : ''}`;
      },
    },
    {
      type: 'boolean',
      key: 'globalDrafts',
      label: 'Carry draft into New Playground',
      description: 'Restores your last unsent draft when opening a new chat if none exists yet.',
    },
    {
      type: 'number',
      key: 'maxSavedDrafts',
      label: 'Max saved per-chat drafts',
      min: 5,
      max: 100,
      step: 5,
    },
    {
      type: 'boolean',
      key: 'showToasts',
      label: 'Show restore notifications',
    },
    {
      type: 'action',
      key: 'clearDrafts',
      label: 'Remove all stored drafts',
      buttonLabel: 'Clear Drafts',
      variant: 'danger',
      onClick: async (ctx) => {
        await controller.clearAllDrafts(ctx);
      },
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
