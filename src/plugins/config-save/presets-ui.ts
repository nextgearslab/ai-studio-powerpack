import { clearChildren, h } from '../../core/ui/dom';
import type {
  SystemInstructionPreset,
  SystemInstructionPresetStore,
  UpsertPresetInput,
  UpsertPresetResult,
} from './presets';

export const SYSTEM_PRESETS_CSS = `
dialog.aispp-sys-presets-dialog {
  width: min(600px, 94vw);
  max-height: min(88dvh, 760px);
  background: var(--aispp-bg);
  border: 1px solid var(--aispp-border);
  border-radius: 14px;
  box-shadow: 0 22px 58px rgba(0, 0, 0, 0.72);
  display: none;
  flex-direction: column;
  overflow: hidden;
}

dialog.aispp-sys-presets-dialog[open] {
  display: flex;
}

.aispp-spres-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
}

.aispp-spres-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
}

.aispp-spres-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 12px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.aispp-spres-auto-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 12px;
  border-radius: 10px;
  background: var(--aispp-surface);
  border: 1px solid #303238;
}

.aispp-spres-auto-copy {
  flex: 1;
  min-width: 0;
}

.aispp-spres-auto-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--aispp-text);
}

.aispp-spres-auto-sub {
  font-size: 11px;
  color: var(--aispp-muted);
  margin-top: 2px;
  line-height: 1.35;
}

.aispp-spres-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.aispp-spres-empty {
  padding: 18px 14px;
  text-align: center;
  border-radius: 10px;
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
  font-size: 12px;
  color: var(--aispp-muted);
  line-height: 1.45;
}

.aispp-spres-card {
  background: var(--aispp-surface);
  border: 1px solid #303238;
  border-radius: 11px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.aispp-spres-card.is-default {
  border-color: rgba(138, 180, 248, 0.48);
}

.aispp-spres-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.aispp-spres-name-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}

.aispp-spres-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--aispp-text);
  word-break: break-word;
}

.aispp-spres-default-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  background: rgba(138, 180, 248, 0.16);
  border: 1px solid rgba(138, 180, 248, 0.42);
  color: var(--aispp-accent);
}

.aispp-spres-preview {
  font-size: 11.5px;
  color: var(--aispp-muted);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: pre-wrap;
  word-break: break-word;
}

.aispp-spres-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.aispp-spres-form {
  background: #1b1c21;
  border: 1px solid #303238;
  border-radius: 11px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.aispp-spres-form-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.aispp-spres-form-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--aispp-text);
}

.aispp-spres-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.aispp-spres-field-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.aispp-spres-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--aispp-muted);
}

.aispp-spres-error {
  padding: 7px 9px;
  border-radius: 8px;
  background: rgba(242, 139, 130, 0.12);
  border: 1px solid rgba(242, 139, 130, 0.4);
  color: var(--aispp-red);
  font-size: 11.5px;
}

.aispp-spres-form-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.aispp-spres-foot {
  flex-shrink: 0;
  padding: 9px 16px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
  font-size: 11px;
  color: var(--aispp-muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
`;

export interface SystemPresetsDialogCallbacks {
  getStore: () => SystemInstructionPresetStore;
  onApplyPreset: (preset: SystemInstructionPreset) => Promise<boolean>;
  onSavePreset: (input: UpsertPresetInput) => Promise<UpsertPresetResult>;
  onDeletePreset: (id: string) => Promise<void>;
  onSetDefaultPreset: (id: string | null) => Promise<void>;
  onToggleAutoApply: (enabled: boolean) => Promise<void>;
  onGrabCurrentChat: () => Promise<string | null>;
}

export class SystemPresetsDialog {
  private readonly cb: SystemPresetsDialogCallbacks;
  private readonly dialogEl: HTMLDialogElement;
  private readonly bodyEl: HTMLDivElement;
  private readonly countEl: HTMLSpanElement;

  private editingId: string | null = null;
  private draftName = '';
  private draftContent = '';
  private formError: string | null = null;

  constructor(cb: SystemPresetsDialogCallbacks) {
    this.cb = cb;

    const closeBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-icon-btn',
        'aria-label': 'Close System Instruction Presets',
        onClick: () => this.close(),
      },
      '✕'
    );

    const head = h(
      'div',
      { className: 'aispp-spres-head' },
      h(
        'h2',
        { className: 'aispp-spres-title' },
        h('span', { 'aria-hidden': 'true' }, '📝'),
        h('span', {}, 'System Instruction Presets')
      ),
      closeBtn
    );

    this.bodyEl = h('div', { className: 'aispp-spres-body' });
    this.countEl = h('span', {}, '0 presets');

    const foot = h(
      'div',
      { className: 'aispp-spres-foot' },
      h('span', {}, 'Tip: Press Alt+K and type "System Prompt" to swap presets fast.'),
      this.countEl
    );

    this.dialogEl = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-sys-presets-dialog',
        'aria-label': 'System Instruction Presets',
        closedby: 'any',
      },
      head,
      this.bodyEl,
      foot
    );

    this.dialogEl.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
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
          this.close();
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
    this.formError = null;
    this.render();
    if (!this.dialogEl.open) {
      if (typeof this.dialogEl.showModal === 'function') {
        this.dialogEl.showModal();
      } else {
        this.dialogEl.setAttribute('open', '');
      }
    }
  }

  close(): void {
    this.formError = null;
    if (this.dialogEl.open) {
      if (typeof this.dialogEl.close === 'function') {
        this.dialogEl.close();
      } else {
        this.dialogEl.removeAttribute('open');
      }
    }
  }

  render(): void {
    const store = this.cb.getStore();
    this.countEl.textContent = `${store.presets.length} ${store.presets.length === 1 ? 'preset' : 'presets'}`;
    clearChildren(this.bodyEl);

    // 1. Auto-apply toggle row
    const autoSwitch = h('input', {
      type: 'checkbox',
      role: 'switch',
      className: 'aispp-switch',
      checked: store.autoApplyDefaultPreset,
      'aria-checked': String(store.autoApplyDefaultPreset),
      'aria-label': 'Auto-apply default preset on new chats',
      onChange: (e: Event) => {
        const nextVal = (e.target as HTMLInputElement).checked;
        void this.cb.onToggleAutoApply(nextVal);
      },
    });

    const autoRow = h(
      'div',
      { className: 'aispp-spres-auto-row' },
      h(
        'div',
        { className: 'aispp-spres-auto-copy' },
        h('div', { className: 'aispp-spres-auto-title' }, 'Auto-apply default preset on new chats (/prompts/new_chat)'),
        h(
          'div',
          { className: 'aispp-spres-auto-sub' },
          'Off by default. Only fills System Instructions when the field is currently empty.'
        )
      ),
      autoSwitch
    );

    // 2. Saved presets list
    const listWrap = h('div', { className: 'aispp-spres-list' });
    if (store.presets.length === 0) {
      listWrap.appendChild(
        h(
          'div',
          { className: 'aispp-spres-empty' },
          'No System Instruction presets saved yet. Add one below or click "Grab from Current Chat".'
        )
      );
    } else {
      for (const preset of store.presets) {
        const isDefault = store.defaultPresetId === preset.id;
        const card = h(
          'div',
          { className: `aispp-spres-card${isDefault ? ' is-default' : ''}` },
          h(
            'div',
            { className: 'aispp-spres-card-top' },
            h(
              'div',
              { className: 'aispp-spres-name-wrap' },
              h('span', { className: 'aispp-spres-name' }, preset.name),
              isDefault ? h('span', { className: 'aispp-spres-default-pill' }, 'Default') : null
            ),
            h(
              'div',
              { className: 'aispp-spres-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'aispp-btn aispp-btn-sm aispp-btn-primary',
                  onClick: () => {
                    void this.cb.onApplyPreset(preset).then((ok) => {
                      if (ok) this.close();
                    });
                  },
                },
                'Apply'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'aispp-btn aispp-btn-sm',
                  onClick: () => {
                    void this.cb.onSetDefaultPreset(isDefault ? null : preset.id);
                  },
                },
                isDefault ? 'Unset Default' : 'Set as Default'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'aispp-btn aispp-btn-sm',
                  onClick: () => {
                    this.editingId = preset.id;
                    this.draftName = preset.name;
                    this.draftContent = preset.content;
                    this.formError = null;
                    this.render();
                  },
                },
                'Edit'
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'aispp-btn aispp-btn-sm aispp-btn-danger',
                  onClick: () => {
                    if (this.editingId === preset.id) {
                      this.resetForm();
                    }
                    void this.cb.onDeletePreset(preset.id);
                  },
                },
                'Delete'
              )
            )
          ),
          h('div', { className: 'aispp-spres-preview' }, preset.content)
        );
        listWrap.appendChild(card);
      }
    }

    // 3. Add / Edit Form
    const nameInput = h('input', {
      type: 'text',
      className: 'aispp-input',
      value: this.draftName,
      placeholder: 'e.g. Concise Reviewer, Technical Architect…',
      'aria-label': 'Preset Name',
      onInput: (e: Event) => {
        this.draftName = (e.target as HTMLInputElement).value;
      },
    });

    const contentTextarea = h('textarea', {
      className: 'aispp-textarea',
      rows: '5',
      value: this.draftContent,
      placeholder: 'Enter System Instructions to save as a reusable preset…',
      'aria-label': 'System Instructions',
      onInput: (e: Event) => {
        this.draftContent = (e.target as HTMLTextAreaElement).value;
      },
    });

    const grabBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        onClick: () => {
          void this.cb.onGrabCurrentChat().then((val) => {
            if (val === null) {
              this.formError = 'Could not find non-empty System Instructions in the current chat.';
              this.render();
              return;
            }
            this.draftContent = val;
            this.formError = null;
            this.render();
          });
        },
      },
      'Grab from Current Chat'
    );

    const saveBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-primary',
        onClick: () => {
          void this.handleSave();
        },
      },
      this.editingId ? 'Update Preset' : 'Save Preset'
    );

    const cancelEditBtn = this.editingId
      ? h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn',
            onClick: () => {
              this.resetForm();
              this.render();
            },
          },
          'Cancel Edit'
        )
      : null;

    const form = h(
      'div',
      { className: 'aispp-spres-form' },
      h(
        'div',
        { className: 'aispp-spres-form-head' },
        h(
          'h3',
          { className: 'aispp-spres-form-title' },
          this.editingId ? 'Edit Preset' : 'New Preset'
        )
      ),
      h(
        'div',
        { className: 'aispp-spres-field' },
        h('label', { className: 'aispp-spres-label' }, 'Preset Name'),
        nameInput
      ),
      h(
        'div',
        { className: 'aispp-spres-field' },
        h(
          'div',
          { className: 'aispp-spres-field-label-row' },
          h('label', { className: 'aispp-spres-label' }, 'System Instructions'),
          grabBtn
        ),
        contentTextarea
      ),
      this.formError ? h('div', { className: 'aispp-spres-error', role: 'alert' }, this.formError) : null,
      h('div', { className: 'aispp-spres-form-foot' }, cancelEditBtn, saveBtn)
    );

    this.bodyEl.append(autoRow, listWrap, form);
  }

  private resetForm(): void {
    this.editingId = null;
    this.draftName = '';
    this.draftContent = '';
    this.formError = null;
  }

  private async handleSave(): Promise<void> {
    const res = await this.cb.onSavePreset({
      id: this.editingId ?? undefined,
      name: this.draftName,
      content: this.draftContent,
    });
    if (!res.ok) {
      this.formError = res.error;
      this.render();
      return;
    }
    this.resetForm();
    this.render();
  }
}
