import type { PluginContext, PowerpackPlugin } from '../../core/types';
import {
  cloneDefaultSnippets,
  detectSlashTrigger,
  expandSnippetContent,
  filterSlashCommands,
  filterSlashModels,
  normalizeStoredSnippets,
  normalizeTrigger,
  restoreMissingDefaultSnippets,
  stripSlashRange,
  type PromptSnippet,
  type SlashCommandEntry,
  type SlashModelItem,
  type SlashTriggerMatch,
} from './logic';
import {
  PROMPT_SNIPPETS_CSS,
  SnippetAutocompletePopover,
  SnippetManagerDialog,
} from './ui';

export interface PromptSnippetsSettings extends Record<string, unknown> {
  enableSlashAutocomplete: boolean;
}

const DEFAULT_SETTINGS: PromptSnippetsSettings = {
  enableSlashAutocomplete: true,
};

const DATA_KEY = 'snippets';
const STYLE_ID = 'prompt-snippets';
const POPOVER_PANEL_ID = 'snippet-popover';
const MANAGER_DIALOG_ID = 'snippet-manager';
const QA_MANAGE_ID = 'manage-prompt-snippets';

function makeSnippetId(): string {
  return `snip-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

class PromptSnippetsController {
  private ctx: PluginContext<PromptSnippetsSettings> | null = null;
  private settings: PromptSnippetsSettings = { ...DEFAULT_SETTINGS };
  private snippets: PromptSnippet[] = cloneDefaultSnippets();
  private popover: SnippetAutocompletePopover | null = null;
  private manager: SnippetManagerDialog | null = null;

  private activeTextarea: HTMLTextAreaElement | null = null;
  private activeMatch: SlashTriggerMatch | null = null;
  private dismissedKey: string | null = null;

  async init(ctx: PluginContext<PromptSnippetsSettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();
    await this.loadSnippets();

    ctx.ui.addStyleSheet(STYLE_ID, PROMPT_SNIPPETS_CSS);

    this.popover = new SnippetAutocompletePopover({
      onSelectCommand: (entry) => this.selectCommandFromAutocomplete(entry),
      onSelectModel: (model) => {
        void this.selectModelFromAutocomplete(model);
      },
      onOpenManager: () => this.openManager(),
    });
    ctx.ui.mountFloatingPanel(POPOVER_PANEL_ID, this.popover.getElement());

    this.manager = new SnippetManagerDialog({
      getSnippets: () => this.snippets,
      onSaveSnippet: (input) => this.saveSnippet(input),
      onDeleteSnippet: (id) => this.deleteSnippet(id),
      onInsertSnippet: (snippet) => this.insertDirectlyIntoPrompt(snippet),
      onResetDefaults: () => this.resetDefaults(),
      isOwnNode: (node) => ctx.ui.isOwnNode(node),
    });
    ctx.ui.mountDialog(MANAGER_DIALOG_ID, this.manager.getDialog());

    ctx.ui.registerQuickAction({
      id: QA_MANAGE_ID,
      label: 'Manage Prompt Snippets',
      icon: '✂️',
      group: 'writing',
      onClick: () => this.openManager(),
    });

    ctx.storage.onDataChange<unknown>(DATA_KEY, (next) => {
      const normalized = normalizeStoredSnippets(next);
      if (normalized) {
        this.snippets = normalized;
        if (this.manager?.isOpen()) {
          this.manager.render();
        }
        if (this.popover?.isOpen() && this.activeTextarea) {
          this.evaluateTextarea(this.activeTextarea);
        }
      }
    });

    // Prompt textarea listeners (capture-phase on document so SPA remounts never break)
    ctx.timers.addEventListener(
      document,
      'input',
      (e) => {
        if (!this.settings.enableSlashAutocomplete) return;
        const ta = this.resolvePromptTextareaTarget(e.target);
        if (!ta) return;
        this.dismissedKey = null;
        this.evaluateTextarea(ta);
      },
      true
    );

    ctx.timers.addEventListener(
      document,
      'keyup',
      (e) => {
        if (!this.settings.enableSlashAutocomplete) return;
        if (
          e.key === 'Escape' ||
          e.key === 'ArrowDown' ||
          e.key === 'ArrowUp' ||
          e.key === 'Enter' ||
          e.key === 'Tab' ||
          e.key === 'Shift' ||
          e.key === 'Control' ||
          e.key === 'Alt' ||
          e.key === 'Meta' ||
          e.key === 'CapsLock'
        ) {
          return;
        }
        const ta = this.resolvePromptTextareaTarget(e.target);
        if (!ta) return;
        this.evaluateTextarea(ta);
      },
      true
    );

    ctx.timers.addEventListener(
      document,
      'click',
      (e) => {
        if (!this.settings.enableSlashAutocomplete) return;
        const ta = this.resolvePromptTextareaTarget(e.target);
        if (!ta) return;
        this.evaluateTextarea(ta);
      },
      true
    );

    ctx.timers.addEventListener(
      document,
      'keydown',
      (e) => {
        if (!this.popover?.isOpen()) return;
        const ta = this.resolvePromptTextareaTarget(e.target);
        if (!ta || ta !== this.activeTextarea) return;

        if (e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          this.popover.moveSelection(1);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          this.popover.moveSelection(-1);
          return;
        }
        if (
          (e.key === 'Tab' || e.key === 'Enter') &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey
        ) {
          if (this.popover.getMode() === 'model') {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            const selectedModel = this.popover.getActiveModel();
            if (selectedModel) {
              void this.selectModelFromAutocomplete(selectedModel);
            }
            return;
          }
          const selectedCmd = this.popover.getActiveCommand();
          if (!selectedCmd) return;
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          this.selectCommandFromAutocomplete(selectedCmd);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.dismissCurrentMatch();
        }
      },
      true
    );

    ctx.timers.addEventListener(
      document,
      'pointerdown',
      (e) => {
        if (!this.popover?.isOpen()) return;
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
        if (
          path.includes(this.popover.getElement()) ||
          (this.activeTextarea && path.includes(this.activeTextarea))
        ) {
          return;
        }
        this.hidePopover();
      },
      true
    );

    ctx.timers.addEventListener(
      document,
      'focusout',
      (e) => {
        if (!this.popover?.isOpen()) return;
        if (e.target === this.activeTextarea) {
          this.hidePopover();
        }
      },
      true
    );

    ctx.timers.addEventListener(window, 'resize', () => {
      if (this.popover?.isOpen() && this.activeTextarea) {
        this.popover.reposition(this.activeTextarea);
      }
    });

    ctx.bus.on('route:change', () => {
      this.hidePopover();
      this.dismissedKey = null;
    });
  }

  onSettingsChange(next: PromptSnippetsSettings): void {
    this.settings = { ...next };
    if (!next.enableSlashAutocomplete) {
      this.hidePopover();
    }
  }

  openManager(): void {
    this.hidePopover();
    this.manager?.open();
  }

  getSnippetCountLabel(): string {
    const n = this.snippets.length;
    return `${n} ${n === 1 ? 'snippet' : 'snippets'}`;
  }

  dispose(): void {
    this.hidePopover();
    this.manager?.dispose();
    this.manager = null;
    this.popover = null;
    if (this.ctx) {
      this.ctx.ui.unregisterQuickAction(QA_MANAGE_ID);
      this.ctx.ui.unmountFloatingPanel(POPOVER_PANEL_ID);
      this.ctx.ui.unmountDialog(MANAGER_DIALOG_ID);
      this.ctx.ui.removeStyleSheet(STYLE_ID);
    }
    this.activeTextarea = null;
    this.activeMatch = null;
    this.dismissedKey = null;
    this.ctx = null;
  }

  private async loadSnippets(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;
    const read = await ctx.storage.getDataWithStatus<unknown>(DATA_KEY);
    if (read.status === 'ok' && read.found) {
      const normalized = normalizeStoredSnippets(read.value);
      if (normalized) {
        this.snippets = normalized;
        return;
      }
    }
    this.snippets = cloneDefaultSnippets();
    if (read.status === 'ok' && !read.found) {
      await ctx.storage.setData(DATA_KEY, this.snippets);
    }
  }

  private async persistSnippets(next: PromptSnippet[]): Promise<void> {
    this.snippets = next;
    await this.ctx?.storage.setData(DATA_KEY, next);
  }

  private async saveSnippet(input: {
    id?: string;
    trigger: string;
    title: string;
    content: string;
  }): Promise<{ ok: boolean; error?: string }> {
    const trigger = normalizeTrigger(input.trigger);
    if (!trigger) {
      return { ok: false, error: 'Trigger must contain letters, numbers, dashes, or underscores.' };
    }
    if (!input.content.trim()) {
      return { ok: false, error: 'Snippet content cannot be empty.' };
    }

    const duplicate = this.snippets.find(
      (s) => s.trigger.toLowerCase() === trigger && s.id !== input.id
    );
    if (duplicate) {
      return { ok: false, error: `A snippet with trigger "/${trigger}" already exists.` };
    }

    const now = Date.now();
    let next: PromptSnippet[];
    if (input.id) {
      next = this.snippets.map((s) =>
        s.id === input.id
          ? {
              ...s,
              trigger,
              title: input.title.trim() || trigger,
              content: input.content,
              updatedAt: now,
            }
          : s
      );
    } else {
      next = [
        ...this.snippets,
        {
          id: makeSnippetId(),
          trigger,
          title: input.title.trim() || trigger,
          content: input.content,
          updatedAt: now,
        },
      ];
    }

    await this.persistSnippets(next);
    this.ctx?.ui.toast(`Saved snippet /${trigger}`, { level: 'info', durationMs: 2000 });
    return { ok: true };
  }

  private async deleteSnippet(id: string): Promise<void> {
    const target = this.snippets.find((s) => s.id === id);
    if (!target) return;
    const next = this.snippets.filter((s) => s.id !== id);
    await this.persistSnippets(next);
    this.ctx?.ui.toast(`Deleted /${target.trigger}`, { level: 'info', durationMs: 2000 });
  }

  private async resetDefaults(): Promise<void> {
    const { next, addedCount } = restoreMissingDefaultSnippets(this.snippets);
    if (addedCount > 0) {
      await this.persistSnippets(next);
      this.ctx?.ui.toast(
        `Restored ${addedCount} default ${addedCount === 1 ? 'snippet' : 'snippets'}`,
        { level: 'info', durationMs: 2200 }
      );
      return;
    }
    this.ctx?.ui.toast('All default snippets are already present', {
      level: 'info',
      durationMs: 2000,
    });
  }

  private resolvePromptTextareaTarget(target: EventTarget | null): HTMLTextAreaElement | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    if (!(target instanceof HTMLTextAreaElement)) return null;
    if (!ctx.adapter.selectors.isPromptTextarea(target)) return null;
    return target;
  }

  private evaluateTextarea(textarea: HTMLTextAreaElement): void {
    const ctx = this.ctx;
    if (!ctx || !this.popover || !this.settings.enableSlashAutocomplete) {
      this.hidePopover();
      return;
    }

    const caret = textarea.selectionStart;
    if (caret === null || textarea.selectionEnd !== caret) {
      if (this.popover.isOpen()) this.hidePopover();
      return;
    }

    const match = detectSlashTrigger(textarea.value, caret);
    if (!match) {
      this.dismissedKey = null;
      if (this.popover.isOpen() || this.activeMatch !== null) {
        this.hidePopover();
      }
      return;
    }

    const key = `${match.mode}:${match.start}:${match.query}`;
    if (this.dismissedKey === key) {
      this.hidePopover();
      return;
    }

    if (match.mode === 'model') {
      const available = ctx.adapter.actions.getAvailableModels();
      const currentModelId = ctx.adapter.selectors.readModelForMeter('unknown');
      const models = filterSlashModels(available, match.query, currentModelId);
      this.activeTextarea = textarea;
      this.activeMatch = match;
      this.popover.showModels(models, textarea);
      return;
    }

    const entries = filterSlashCommands(this.snippets, match.query);
    if (entries.length === 0) {
      this.hidePopover();
      return;
    }

    this.activeTextarea = textarea;
    this.activeMatch = match;
    this.popover.showCommands(entries, textarea);
  }

  private dismissCurrentMatch(): void {
    if (this.activeMatch) {
      this.dismissedKey = `${this.activeMatch.mode}:${this.activeMatch.start}:${this.activeMatch.query}`;
    }
    this.hidePopover();
  }

  private hidePopover(): void {
    this.popover?.hide();
    this.activeTextarea = null;
    this.activeMatch = null;
  }

  private selectCommandFromAutocomplete(entry: SlashCommandEntry): void {
    const ctx = this.ctx;
    const ta = this.activeTextarea;
    const match = this.activeMatch;
    if (!ctx || !ta || !match) {
      this.hidePopover();
      return;
    }

    if (entry.kind === 'action') {
      this.dismissedKey = null;
      ctx.adapter.actions.replacePromptRange(
        ta,
        match.start,
        match.end,
        entry.action.expandTo,
        entry.action.expandTo.length
      );
      try {
        ta.focus();
      } catch {}
      // Immediately transition into Model Picker mode without closing the popup
      this.evaluateTextarea(ta);
      return;
    }

    this.hidePopover();
    this.dismissedKey = null;
    const expanded = expandSnippetContent(entry.snippet.content);
    ctx.adapter.actions.replacePromptRange(
      ta,
      match.start,
      match.end,
      expanded.text,
      expanded.cursorOffset
    );
    try {
      ta.focus();
    } catch {}
  }

  private async selectModelFromAutocomplete(model: SlashModelItem): Promise<void> {
    const ctx = this.ctx;
    const ta = this.activeTextarea;
    const match = this.activeMatch;
    this.hidePopover();
    this.dismissedKey = null;
    if (!ctx || !ta || !match) return;

    const stripped = stripSlashRange(ta.value, match.start, match.end);
    ctx.adapter.actions.replacePromptRange(
      ta,
      0,
      ta.value.length,
      stripped.text,
      stripped.caret
    );
    try {
      ta.focus();
    } catch {}

    let result: { ok: boolean; modelLabel?: string; alreadyActive?: boolean; reason?: string };
    try {
      result = await ctx.adapter.actions.switchModelByQuery({
        id: model.id,
        label: model.label,
      });
    } catch (err) {
      result = {
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
      };
    }

    if (!this.ctx) return;

    const liveTa = ta.isConnected ? ta : ctx.adapter.actions.getPromptInputElement(document);
    if (liveTa && liveTa.isConnected) {
      try {
        liveTa.focus();
        if (liveTa.value === stripped.text) {
          liveTa.setSelectionRange(stripped.caret, stripped.caret);
        }
      } catch {}
    }

    const displayName = result.modelLabel || model.label;
    if (result.ok && result.alreadyActive) {
      ctx.ui.toast(`Already using ${displayName}`, { level: 'info', durationMs: 2200 });
    } else if (result.ok) {
      ctx.ui.toast(`Switched to ${displayName}`, { level: 'info', durationMs: 2400 });
    } else {
      const reasonSuffix = result.reason ? ` (${result.reason})` : '';
      ctx.ui.toast(`Could not switch to ${displayName}${reasonSuffix}`, {
        level: 'warn',
        durationMs: 3200,
      });
    }
  }

  private insertDirectlyIntoPrompt(snippet: PromptSnippet): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const ta = ctx.adapter.actions.getPromptInputElement(document);
    if (!ta) {
      ctx.ui.toast('Prompt box not found on this page', { level: 'warn' });
      return;
    }

    const expanded = expandSnippetContent(snippet.content);
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    ctx.adapter.actions.replacePromptRange(ta, start, end, expanded.text, expanded.cursorOffset);
    try {
      ta.focus();
    } catch {}
  }
}

const controller = new PromptSnippetsController();

export const plugin: PowerpackPlugin<PromptSnippetsSettings> = {
  id: 'prompt-snippets',
  name: 'Prompt Snippets',
  description:
    'Insert reusable prompt templates with /slash-command autocomplete and manage snippets in one place.',
  icon: '✂️',
  order: 25,
  dataPortability: 'portable',
  defaultEnabled: true,
  defaultSettings: { ...DEFAULT_SETTINGS },
  settingsSchema: [
    {
      type: 'info',
      key: 'snippetCount',
      label: 'Saved snippets',
      getValue: () => controller.getSnippetCountLabel(),
    },
    {
      type: 'boolean',
      key: 'enableSlashAutocomplete',
      label: 'Enable / slash-command popover',
      description: 'Shows matching snippets as you type /trigger inside the prompt box.',
    },
    {
      type: 'action',
      key: 'manageSnippets',
      label: 'Create, edit, or delete reusable prompt templates',
      buttonLabel: 'Manage Snippets',
      variant: 'primary',
      onClick: (ctx) => {
        ctx.ui.closeSettingsDrawer();
        controller.openManager();
      },
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
