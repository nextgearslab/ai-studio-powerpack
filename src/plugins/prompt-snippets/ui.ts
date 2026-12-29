import { clearChildren, h } from '../../core/ui/dom';
import { getViewportSize } from '../../core/ui/position';
import {
  CURSOR_TOKEN,
  normalizeTrigger,
  type PromptSnippet,
  type SlashCommandEntry,
  type SlashModelItem,
} from './logic';

export const PROMPT_SNIPPETS_CSS = `
/* Floating Slash-Command Autocomplete Popover */
.aispp-snip-popover {
  position: fixed;
  z-index: 2147483636;
  width: min(420px, calc(100vw - 24px));
  max-height: 290px;
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  background: rgba(24, 25, 29, 0.98);
  backdrop-filter: blur(12px);
  border: 1px solid var(--aispp-border);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.62);
  overflow: hidden;
}

.aispp-snip-popover[hidden] {
  display: none;
}

.aispp-snip-pop-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 5px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.aispp-snip-pop-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 7px 9px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--aispp-text);
  font-family: var(--aispp-font);
  text-align: left;
  cursor: pointer;
  transition: background 0.1s ease, border-color 0.1s ease;
}

.aispp-snip-pop-item:hover {
  background: rgba(255, 255, 255, 0.05);
}

.aispp-snip-pop-item.is-active {
  background: rgba(138, 180, 248, 0.16);
  border-color: rgba(138, 180, 248, 0.45);
}

.aispp-snip-pop-top {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.aispp-snip-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 6px;
  background: rgba(138, 180, 248, 0.16);
  border: 1px solid rgba(138, 180, 248, 0.35);
  color: var(--aispp-accent);
  font-family: var(--aispp-mono);
  font-size: 11px;
  font-weight: 600;
  flex-shrink: 0;
}

.aispp-snip-chip-action {
  background: rgba(197, 138, 249, 0.16);
  border-color: rgba(197, 138, 249, 0.42);
  color: #d7aefb;
}

.aispp-snip-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  flex-shrink: 0;
}

.aispp-snip-badge-action {
  margin-left: auto;
  background: rgba(197, 138, 249, 0.14);
  border: 1px solid rgba(197, 138, 249, 0.34);
  color: #d7aefb;
}

.aispp-snip-badge-current {
  background: rgba(129, 201, 149, 0.16);
  border: 1px solid rgba(129, 201, 149, 0.4);
  color: #81c995;
}

.aispp-snip-model-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-width: 0;
}

.aispp-snip-model-main {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}

.aispp-snip-model-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--aispp-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-snip-model-id {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--aispp-border-soft);
  color: var(--aispp-muted);
  font-family: var(--aispp-mono);
  font-size: 10.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 185px;
  flex-shrink: 0;
}

.aispp-snip-pop-empty {
  padding: 10px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--aispp-muted);
}

.aispp-snip-pop-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--aispp-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-snip-pop-preview {
  font-size: 11.5px;
  color: var(--aispp-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-snip-pop-foot {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
  font-size: 10.5px;
  color: var(--aispp-muted);
}

.aispp-snip-pop-manage {
  background: transparent;
  border: 1px solid var(--aispp-border);
  border-radius: 6px;
  color: var(--aispp-accent);
  font-family: var(--aispp-font);
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  cursor: pointer;
}

.aispp-snip-pop-manage:hover {
  background: rgba(138, 180, 248, 0.14);
}

/* Snippet Manager Modal (<dialog>) */
dialog.aispp-snip-dialog {
  width: min(620px, 94vw);
  max-height: min(88dvh, 760px);
  background: var(--aispp-bg);
  border: 1px solid var(--aispp-border);
  border-radius: 14px;
  box-shadow: 0 22px 58px rgba(0, 0, 0, 0.72);
  display: none;
  flex-direction: column;
  overflow: hidden;
}

dialog.aispp-snip-dialog[open] {
  display: flex;
}

.aispp-snip-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
}

.aispp-snip-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.aispp-snip-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

.aispp-snip-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.aispp-snip-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 12px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.aispp-snip-form {
  padding: 12px;
  border-radius: 10px;
  background: #1c1e24;
  border: 1px solid rgba(138, 180, 248, 0.35);
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.aispp-snip-form[hidden] {
  display: none;
}

.aispp-snip-form-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--aispp-accent);
}

.aispp-snip-form-row {
  display: grid;
  grid-template-columns: 1fr 1.35fr;
  gap: 8px;
}

.aispp-snip-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.aispp-snip-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--aispp-muted);
}

.aispp-snip-trigger-wrap {
  display: flex;
  align-items: center;
  background: #131417;
  border: 1px solid var(--aispp-border);
  border-radius: 8px;
  overflow: hidden;
}

.aispp-snip-trigger-prefix {
  padding: 5px 4px 5px 9px;
  font-family: var(--aispp-mono);
  font-size: 12.5px;
  color: var(--aispp-accent);
  user-select: none;
}

.aispp-snip-trigger-input {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: none;
  outline: none;
  color: var(--aispp-text);
  font-family: var(--aispp-mono);
  font-size: 12px;
  padding: 5px 8px 5px 2px;
}

.aispp-snip-hint {
  font-size: 11px;
  color: var(--aispp-muted);
}

.aispp-snip-error {
  font-size: 11.5px;
  color: var(--aispp-red);
}

.aispp-snip-form-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.aispp-snip-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.aispp-snip-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--aispp-surface);
  border: 1px solid #303238;
}

.aispp-snip-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.aispp-snip-card-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.aispp-snip-card-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--aispp-text);
}

.aispp-snip-card-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.aispp-snip-card-body {
  font-size: 12px;
  line-height: 1.42;
  color: var(--aispp-muted);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 88px;
  overflow: hidden;
}

.aispp-snip-empty {
  padding: 22px 12px;
  text-align: center;
  font-size: 12.5px;
  color: var(--aispp-muted);
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
  border-radius: 10px;
}

.aispp-snip-foot {
  flex-shrink: 0;
  padding: 10px 16px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.aispp-snip-foot-hint {
  font-size: 11px;
  color: var(--aispp-muted);
}
`;

function formatSingleLinePreview(content: string): string {
  return content
    .split(CURSOR_TOKEN)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

export type PopoverMode = 'command' | 'model';

export interface SnippetPopoverCallbacks {
  onSelectCommand: (entry: SlashCommandEntry) => void;
  onSelectModel: (model: SlashModelItem) => void;
  onOpenManager: () => void;
}

const COMMAND_FOOTER_HINT = '↑↓ navigate · Tab/Enter insert · Esc dismiss';
const MODEL_FOOTER_HINT = '↑↓ navigate · Tab/Enter switch model · Esc dismiss';

export class SnippetAutocompletePopover {
  private readonly callbacks: SnippetPopoverCallbacks;
  private readonly rootEl: HTMLDivElement;
  private readonly listEl: HTMLDivElement;
  private readonly footerHintEl: HTMLSpanElement;
  private readonly manageBtn: HTMLButtonElement;
  private mode: PopoverMode = 'command';
  private commandItems: SlashCommandEntry[] = [];
  private modelItems: SlashModelItem[] = [];
  private activeIndex = 0;
  private lastRenderSig = '';
  private openState = false;

  constructor(callbacks: SnippetPopoverCallbacks) {
    this.callbacks = callbacks;

    this.listEl = h('div', {
      className: 'aispp-snip-pop-list',
      role: 'listbox',
      'aria-label': 'Slash commands and prompt snippets',
    });

    this.footerHintEl = h('span', {}, COMMAND_FOOTER_HINT);

    this.manageBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-snip-pop-manage',
        onMousedown: (e: Event) => e.preventDefault(),
        onClick: (e: Event) => {
          e.preventDefault();
          e.stopPropagation();
          this.hide();
          this.callbacks.onOpenManager();
        },
      },
      'Manage'
    );

    const footer = h(
      'div',
      { className: 'aispp-snip-pop-foot' },
      this.footerHintEl,
      this.manageBtn
    );

    this.rootEl = h(
      'div',
      {
        className: 'aispp-snip-popover',
        hidden: true,
        onMousedown: (e: Event) => {
          // Keep focus inside AI Studio's prompt textarea when interacting with popover
          e.preventDefault();
        },
      },
      this.listEl,
      footer
    );
  }

  getElement(): HTMLDivElement {
    return this.rootEl;
  }

  getMode(): PopoverMode {
    return this.mode;
  }

  isOpen(): boolean {
    return this.openState;
  }

  getActiveCommand(): SlashCommandEntry | null {
    if (this.mode !== 'command') return null;
    return this.commandItems[this.activeIndex] ?? null;
  }

  getActiveModel(): SlashModelItem | null {
    if (this.mode !== 'model') return null;
    return this.modelItems[this.activeIndex] ?? null;
  }

  showCommands(entries: readonly SlashCommandEntry[], anchorTextarea: HTMLTextAreaElement): void {
    if (entries.length === 0) {
      this.hide();
      return;
    }

    const sig = `cmd:${entries.map((e) => (e.kind === 'action' ? `a:${e.action.id}` : `s:${e.snippet.id}`)).join(',')}`;
    if (this.mode !== 'command' || sig !== this.lastRenderSig) {
      this.activeIndex = 0;
    } else {
      this.activeIndex = Math.max(0, Math.min(this.activeIndex, entries.length - 1));
    }

    this.mode = 'command';
    this.lastRenderSig = sig;
    this.commandItems = [...entries];
    this.modelItems = [];

    this.listEl.setAttribute('aria-label', 'Slash commands and prompt snippets');
    this.footerHintEl.textContent = COMMAND_FOOTER_HINT;
    this.manageBtn.hidden = false;

    this.renderCommandItems();
    this.openState = true;
    this.rootEl.hidden = false;
    this.reposition(anchorTextarea);
  }

  showModels(
    models: readonly SlashModelItem[],
    anchorTextarea: HTMLTextAreaElement
  ): void {
    const sig = `model:${models.map((m) => `${m.id}:${m.active ? '1' : '0'}`).join(',')}`;
    if (this.mode !== 'model' || sig !== this.lastRenderSig) {
      this.activeIndex = 0;
    } else if (models.length > 0) {
      this.activeIndex = Math.max(0, Math.min(this.activeIndex, models.length - 1));
    } else {
      this.activeIndex = 0;
    }

    this.mode = 'model';
    this.lastRenderSig = sig;
    this.commandItems = [];
    this.modelItems = [...models];

    this.listEl.setAttribute('aria-label', 'Switch AI Studio model');
    this.footerHintEl.textContent = MODEL_FOOTER_HINT;
    this.manageBtn.hidden = true;

    this.renderModelItems();
    this.openState = true;
    this.rootEl.hidden = false;
    this.reposition(anchorTextarea);
  }

  hide(): void {
    if (!this.openState) return;
    this.openState = false;
    this.rootEl.hidden = true;
    this.commandItems = [];
    this.modelItems = [];
    this.lastRenderSig = '';
    this.activeIndex = 0;
  }

  moveSelection(delta: number): void {
    const count = this.mode === 'model' ? this.modelItems.length : this.commandItems.length;
    if (!this.openState || count === 0) return;
    this.activeIndex = ((this.activeIndex + delta) % count + count) % count;

    const buttons = this.listEl.querySelectorAll<HTMLButtonElement>('.aispp-snip-pop-item');
    buttons.forEach((btn) => {
      const idx = Number(btn.dataset.idx);
      const active = idx === this.activeIndex;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
      if (active && typeof btn.scrollIntoView === 'function') {
        btn.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  reposition(anchorTextarea: HTMLTextAreaElement): void {
    if (!this.openState || !anchorTextarea.isConnected) return;
    const rect = anchorTextarea.getBoundingClientRect();
    const viewport = getViewportSize();
    const pad = 10;

    const popRect = this.rootEl.getBoundingClientRect();
    const popW = popRect.width > 40 ? popRect.width : Math.min(420, viewport.width - pad * 2);
    const popH = popRect.height > 40 ? popRect.height : 220;

    const left = Math.max(pad, Math.min(viewport.width - popW - pad, rect.left));
    const spaceAbove = rect.top - pad;
    const top =
      spaceAbove >= popH + 8
        ? rect.top - popH - 8
        : Math.min(viewport.height - popH - pad, rect.bottom + 8);

    this.rootEl.style.left = `${Math.round(left)}px`;
    this.rootEl.style.top = `${Math.round(Math.max(pad, top))}px`;
  }

  private renderCommandItems(): void {
    clearChildren(this.listEl);
    this.commandItems.forEach((entry, idx) => {
      const isActive = idx === this.activeIndex;
      const isAction = entry.kind === 'action';

      const topRow = isAction
        ? h(
            'div',
            { className: 'aispp-snip-pop-top' },
            h('span', { className: 'aispp-snip-chip aispp-snip-chip-action' }, `/${entry.action.trigger}`),
            h('span', { className: 'aispp-snip-pop-title' }, entry.action.title),
            h('span', { className: 'aispp-snip-badge aispp-snip-badge-action' }, entry.action.badge)
          )
        : h(
            'div',
            { className: 'aispp-snip-pop-top' },
            h('span', { className: 'aispp-snip-chip' }, `/${entry.snippet.trigger}`),
            h('span', { className: 'aispp-snip-pop-title' }, entry.snippet.title)
          );

      const previewText = isAction
        ? entry.action.description
        : formatSingleLinePreview(entry.snippet.content);

      const btn = h(
        'button',
        {
          type: 'button',
          role: 'option',
          'aria-selected': String(isActive),
          className: `aispp-snip-pop-item${isActive ? ' is-active' : ''}`,
          dataset: { idx: String(idx), kind: entry.kind },
          onMousedown: (e: Event) => e.preventDefault(),
          onPointerenter: () => {
            if (this.activeIndex !== idx) {
              this.activeIndex = idx;
              this.moveSelection(0);
            }
          },
          onClick: (e: Event) => {
            e.preventDefault();
            e.stopPropagation();
            this.callbacks.onSelectCommand(entry);
          },
        },
        topRow,
        h('div', { className: 'aispp-snip-pop-preview' }, previewText)
      );
      this.listEl.appendChild(btn);
    });
  }

  private renderModelItems(): void {
    clearChildren(this.listEl);
    if (this.modelItems.length === 0) {
      this.listEl.appendChild(
        h('div', { className: 'aispp-snip-pop-empty', role: 'status' }, 'No matching models')
      );
      return;
    }

    this.modelItems.forEach((model, idx) => {
      const isSelected = idx === this.activeIndex;
      const rightChildren: HTMLElement[] = [
        h('span', { className: 'aispp-snip-model-id' }, model.id),
      ];
      if (model.active) {
        rightChildren.push(
          h('span', { className: 'aispp-snip-badge aispp-snip-badge-current' }, 'Active')
        );
      }

      const btn = h(
        'button',
        {
          type: 'button',
          role: 'option',
          'aria-selected': String(isSelected),
          className: `aispp-snip-pop-item${isSelected ? ' is-active' : ''}`,
          dataset: { idx: String(idx), modelId: model.id },
          onMousedown: (e: Event) => e.preventDefault(),
          onPointerenter: () => {
            if (this.activeIndex !== idx) {
              this.activeIndex = idx;
              this.moveSelection(0);
            }
          },
          onClick: (e: Event) => {
            e.preventDefault();
            e.stopPropagation();
            this.callbacks.onSelectModel(model);
          },
        },
        h(
          'div',
          { className: 'aispp-snip-model-row' },
          h(
            'div',
            { className: 'aispp-snip-model-main' },
            h('span', { className: 'aispp-snip-model-name' }, model.label)
          ),
          ...rightChildren
        )
      );
      this.listEl.appendChild(btn);
    });
  }
}

export interface SnippetManagerUiOptions {
  getSnippets: () => PromptSnippet[];
  onSaveSnippet: (input: {
    id?: string;
    trigger: string;
    title: string;
    content: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  onDeleteSnippet: (id: string) => Promise<void>;
  onInsertSnippet: (snippet: PromptSnippet) => void;
  onResetDefaults: () => Promise<void>;
  isOwnNode: (node: EventTarget | null) => boolean;
}

export class SnippetManagerDialog {
  private readonly opts: SnippetManagerUiOptions;
  private readonly dialogEl: HTMLDialogElement;
  private readonly countEl: HTMLSpanElement;
  private readonly searchEl: HTMLInputElement;
  private readonly formEl: HTMLFormElement;
  private readonly formTitleEl: HTMLDivElement;
  private readonly triggerInputEl: HTMLInputElement;
  private readonly titleInputEl: HTMLInputElement;
  private readonly contentTextareaEl: HTMLTextAreaElement;
  private readonly formErrorEl: HTMLDivElement;
  private readonly listEl: HTMLDivElement;

  private editingId: string | null = null;
  private previousFocusEl: HTMLElement | null = null;

  constructor(opts: SnippetManagerUiOptions) {
    this.opts = opts;

    this.countEl = h('span', { className: 'aispp-pill' }, '0 snippets');

    const newBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-primary aispp-btn-sm',
        onClick: () => this.openForm(null),
      },
      '+ New Snippet'
    );

    const closeBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-icon-btn',
        title: 'Close (Esc)',
        'aria-label': 'Close Prompt Snippets Manager',
        onClick: () => this.close({ restoreFocus: true }),
      },
      '×'
    );

    const head = h(
      'div',
      { className: 'aispp-snip-head' },
      h(
        'div',
        { className: 'aispp-snip-head-left' },
        h('h2', { className: 'aispp-snip-title' }, '✂️ Prompt Snippets'),
        this.countEl
      ),
      h('div', { className: 'aispp-snip-head-actions' }, newBtn, closeBtn)
    );

    this.searchEl = h('input', {
      type: 'search',
      className: 'aispp-input',
      placeholder: 'Search snippets by /trigger, title, or content…',
      'aria-label': 'Search prompt snippets',
      autocomplete: 'off',
      onInput: () => this.renderList(),
    });

    this.formTitleEl = h('div', { className: 'aispp-snip-form-title' }, 'Add Snippet');
    this.triggerInputEl = h('input', {
      type: 'text',
      className: 'aispp-snip-trigger-input',
      placeholder: 'concise',
      'aria-label': 'Snippet trigger (without leading slash)',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    this.titleInputEl = h('input', {
      type: 'text',
      className: 'aispp-input',
      placeholder: 'Concise Answer',
      'aria-label': 'Snippet title',
    });
    this.contentTextareaEl = h('textarea', {
      className: 'aispp-textarea',
      rows: 4,
      placeholder: 'Enter reusable prompt text…',
      'aria-label': 'Snippet content',
    });
    this.formErrorEl = h('div', { className: 'aispp-snip-error', hidden: true });

    const cancelFormBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        onClick: () => this.hideForm(),
      },
      'Cancel'
    );

    const saveFormBtn = h(
      'button',
      {
        type: 'submit',
        className: 'aispp-btn aispp-btn-primary aispp-btn-sm',
      },
      'Save Snippet'
    );

    this.formEl = h(
      'form',
      {
        className: 'aispp-snip-form',
        hidden: true,
        onSubmit: (e: Event) => {
          e.preventDefault();
          void this.submitForm();
        },
      },
      this.formTitleEl,
      h(
        'div',
        { className: 'aispp-snip-form-row' },
        h(
          'div',
          { className: 'aispp-snip-field' },
          h('label', { className: 'aispp-snip-label' }, 'Trigger (without /)'),
          h(
            'div',
            { className: 'aispp-snip-trigger-wrap' },
            h('span', { className: 'aispp-snip-trigger-prefix', 'aria-hidden': 'true' }, '/'),
            this.triggerInputEl
          )
        ),
        h(
          'div',
          { className: 'aispp-snip-field' },
          h('label', { className: 'aispp-snip-label' }, 'Title'),
          this.titleInputEl
        )
      ),
      h(
        'div',
        { className: 'aispp-snip-field' },
        h('label', { className: 'aispp-snip-label' }, 'Content'),
        this.contentTextareaEl,
        h(
          'div',
          { className: 'aispp-snip-hint' },
          'Optional: put {{cursor}} where your cursor should land'
        )
      ),
      this.formErrorEl,
      h('div', { className: 'aispp-snip-form-actions' }, cancelFormBtn, saveFormBtn)
    );

    this.listEl = h('div', { className: 'aispp-snip-list' });

    const body = h('div', { className: 'aispp-snip-body' }, this.searchEl, this.formEl, this.listEl);

    const resetBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        title: 'Restore any missing starter snippets without removing your custom ones',
        onClick: () => {
          void this.opts.onResetDefaults().then(() => this.render());
        },
      },
      'Reset Defaults'
    );

    const foot = h(
      'div',
      { className: 'aispp-snip-foot' },
      h('span', { className: 'aispp-snip-foot-hint' }, 'Type /trigger in the prompt box to insert'),
      resetBtn
    );

    this.dialogEl = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-snip-dialog',
        'aria-label': 'Manage Prompt Snippets',
        closedby: 'any',
      },
      head,
      body,
      foot
    );

    this.dialogEl.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close({ restoreFocus: true });
    });

    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = this.dialogEl.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      this.dialogEl.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e);
      });
      this.dialogEl.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e)) {
          this.close({ restoreFocus: true });
        }
      });
    } else {
      this.dialogEl.addEventListener('close', () => {
        const prev = this.previousFocusEl;
        this.previousFocusEl = null;
        if (prev && prev.isConnected) {
          try {
            prev.focus();
          } catch {}
        }
      });
    }
  }

  getDialog(): HTMLDialogElement {
    return this.dialogEl;
  }

  isOpen(): boolean {
    return this.dialogEl.open;
  }

  open(): void {
    const active = document.activeElement;
    this.previousFocusEl =
      active instanceof HTMLElement && !this.opts.isOwnNode(active) ? active : null;

    this.hideForm();
    this.searchEl.value = '';
    this.render();

    if (!this.dialogEl.open) {
      if (typeof this.dialogEl.showModal === 'function') {
        this.dialogEl.showModal();
      } else {
        this.dialogEl.setAttribute('open', '');
      }
    }

    try {
      this.searchEl.focus();
    } catch {}
  }

  close(opts: { restoreFocus?: boolean } = {}): void {
    const restoreFocus = opts.restoreFocus ?? true;
    const prev = this.previousFocusEl;
    this.previousFocusEl = null;

    if (this.dialogEl.open) {
      if (typeof this.dialogEl.close === 'function') {
        this.dialogEl.close();
      } else {
        this.dialogEl.removeAttribute('open');
      }
    }

    if (restoreFocus && prev && prev.isConnected) {
      try {
        prev.focus();
      } catch {}
    }
  }

  render(): void {
    const all = this.opts.getSnippets();
    this.countEl.textContent = `${all.length} ${all.length === 1 ? 'snippet' : 'snippets'}`;
    this.renderList();
  }

  dispose(): void {
    this.close({ restoreFocus: false });
  }

  private openForm(snippet: PromptSnippet | null): void {
    this.editingId = snippet?.id ?? null;
    this.formTitleEl.textContent = snippet ? `Edit /${snippet.trigger}` : 'New Snippet';
    this.triggerInputEl.value = snippet?.trigger ?? '';
    this.titleInputEl.value = snippet?.title ?? '';
    this.contentTextareaEl.value = snippet?.content ?? '';
    this.formErrorEl.hidden = true;
    this.formErrorEl.textContent = '';
    this.formEl.hidden = false;
    try {
      this.triggerInputEl.focus();
    } catch {}
  }

  private hideForm(): void {
    this.editingId = null;
    this.formEl.hidden = true;
    this.formErrorEl.hidden = true;
    this.formErrorEl.textContent = '';
  }

  private async submitForm(): Promise<void> {
    const trigger = normalizeTrigger(this.triggerInputEl.value);
    const title = this.titleInputEl.value.trim();
    const content = this.contentTextareaEl.value;

    if (!trigger) {
      this.showFormError('Enter a trigger using letters, numbers, dashes, or underscores.');
      return;
    }
    if (!content.trim()) {
      this.showFormError('Snippet content cannot be empty.');
      return;
    }

    const res = await this.opts.onSaveSnippet({
      id: this.editingId ?? undefined,
      trigger,
      title: title || trigger,
      content,
    });

    if (!res.ok) {
      this.showFormError(res.error || 'Could not save snippet.');
      return;
    }

    this.hideForm();
    this.render();
  }

  private showFormError(msg: string): void {
    this.formErrorEl.textContent = msg;
    this.formErrorEl.hidden = false;
  }

  private renderList(): void {
    clearChildren(this.listEl);
    const all = this.opts.getSnippets();
    const q = this.searchEl.value.trim().toLowerCase().replace(/^\/+/, '');

    const filtered = !q
      ? all
      : all.filter(
          (s) =>
            s.trigger.toLowerCase().includes(q) ||
            s.title.toLowerCase().includes(q) ||
            s.content.toLowerCase().includes(q)
        );

    if (filtered.length === 0) {
      this.listEl.appendChild(
        h(
          'div',
          { className: 'aispp-snip-empty' },
          all.length === 0
            ? 'No snippets yet. Click "+ New Snippet" or "Reset Defaults".'
            : 'No snippets match your search.'
        )
      );
      return;
    }

    for (const snippet of filtered) {
      const insertBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-primary aispp-btn-sm',
          onClick: () => {
            this.close({ restoreFocus: false });
            this.opts.onInsertSnippet(snippet);
          },
        },
        'Insert'
      );

      const editBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm',
          onClick: () => this.openForm(snippet),
        },
        'Edit'
      );

      const deleteBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-danger aispp-btn-sm',
          onClick: () => {
            void this.opts.onDeleteSnippet(snippet.id).then(() => {
              if (this.editingId === snippet.id) {
                this.hideForm();
              }
              this.render();
            });
          },
        },
        'Delete'
      );

      const card = h(
        'div',
        { className: 'aispp-snip-card' },
        h(
          'div',
          { className: 'aispp-snip-card-top' },
          h(
            'div',
            { className: 'aispp-snip-card-meta' },
            h('span', { className: 'aispp-snip-chip' }, `/${snippet.trigger}`),
            h('span', { className: 'aispp-snip-card-title' }, snippet.title)
          ),
          h('div', { className: 'aispp-snip-card-actions' }, insertBtn, editBtn, deleteBtn)
        ),
        h('div', { className: 'aispp-snip-card-body' }, snippet.content)
      );

      this.listEl.appendChild(card);
    }
  }
}
