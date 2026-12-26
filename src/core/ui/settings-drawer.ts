import { formatCompactBuildTag, formatVersionWithBuild } from '../build-info';
import type { PluginManager } from '../plugin-manager';
import type { PowerpackPlugin, SettingFieldSchema } from '../types';
import { BackupPortModal } from './backup-modal';
import { clearChildren, h } from './dom';
import type { ShadowHostManager } from './shadow-host';

const DRAWER_DIALOG_ID = '__core:settings-drawer';

function formatRangeValue(value: number, step?: number): string {
  if (!step || step >= 1) return String(Math.round(value));
  const stepStr = String(step);
  const decimals = stepStr.includes('.') ? stepStr.split('.')[1].length : 1;
  const fixed = value.toFixed(Math.min(3, decimals));
  return decimals > 1 ? fixed.replace(/(\.\d)0+$/, '$1') : fixed;
}

export interface SettingsDrawerOptions {
  onOpenHealth?: () => void;
}

export class SettingsDrawer {
  private readonly manager: PluginManager;
  private readonly ui: ShadowHostManager;
  private readonly backupModal: BackupPortModal;
  private readonly onOpenHealth?: () => void;
  private dialogEl: HTMLDialogElement | null = null;
  private bodyEl: HTMLDivElement | null = null;
  private healthDotEl: HTMLSpanElement | null = null;
  private expandedIds = new Set<string>();
  private unsubStatus: (() => void) | null = null;
  private unsubHealth: (() => void) | null = null;
  private renderSeq = 0;

  constructor(manager: PluginManager, ui: ShadowHostManager, opts: SettingsDrawerOptions = {}) {
    this.manager = manager;
    this.ui = ui;
    this.onOpenHealth = opts.onOpenHealth;
    this.backupModal = new BackupPortModal(manager, ui);

    this.ui.setSettingsDrawerHandlers({
      open: (pluginId) => this.open(pluginId),
      close: () => this.close(),
    });

    this.unsubStatus = this.manager.onStatusChange(() => {
      if (this.dialogEl?.open) {
        void this.renderBody();
      }
    });

    this.unsubHealth = this.manager.getHealth().subscribe((summary) => {
      this.syncHealthDot(summary.overall);
    });
  }

  open(focusPluginId?: string): void {
    this.ensureDialog();
    if (!this.dialogEl) return;

    if (focusPluginId) {
      this.expandedIds.add(focusPluginId);
    }

    if (!this.dialogEl.open) {
      if (typeof this.dialogEl.showModal === 'function') {
        this.dialogEl.showModal();
      } else {
        this.dialogEl.setAttribute('open', '');
      }
    }

    void this.syncAndRender();
  }

  close(): void {
    if (this.dialogEl?.open) {
      if (typeof this.dialogEl.close === 'function') {
        this.dialogEl.close();
      } else {
        this.dialogEl.removeAttribute('open');
      }
    }
  }

  openBackupModal(tab: 'export' | 'import' = 'export'): void {
    this.close();
    this.backupModal.open(tab);
  }

  dispose(): void {
    this.unsubStatus?.();
    this.unsubStatus = null;
    this.unsubHealth?.();
    this.unsubHealth = null;
    this.backupModal.dispose();
    this.ui.unmountDialog(DRAWER_DIALOG_ID);
    this.dialogEl = null;
    this.bodyEl = null;
    this.healthDotEl = null;
  }

  private syncHealthDot(overall: 'ok' | 'warn' | 'error'): void {
    if (!this.healthDotEl) return;
    this.healthDotEl.className = `aispp-health-dot is-${overall}`;
  }

  private ensureDialog(): void {
    if (this.dialogEl) return;

    const titleId = 'aispp-settings-drawer-title';
    const closeBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-icon-btn',
        'aria-label': 'Close Powerpack Settings',
        autofocus: true,
        onClick: () => this.close(),
      },
      '✕'
    );

    const header = h(
      'div',
      { className: 'aispp-drawer-head' },
      h(
        'h1',
        { id: titleId, className: 'aispp-drawer-title' },
        h('span', { 'aria-hidden': 'true' }, '⚡'),
        h('span', {}, 'AI Studio Powerpack')
      ),
      closeBtn
    );

    this.bodyEl = h('div', { className: 'aispp-drawer-body' });

    this.healthDotEl = h('span', {
      className: `aispp-health-dot is-${this.manager.getHealth().getSummary().overall}`,
      'aria-hidden': 'true',
    });

    const healthBtn = this.onOpenHealth
      ? h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-sm',
            title: 'Inspect runtime health, drift probes, and copy diagnostic report',
            onClick: () => {
              this.close();
              this.onOpenHealth?.();
            },
          },
          h('span', { 'aria-hidden': 'true' }, '🩺'),
          h('span', {}, 'Health'),
          this.healthDotEl
        )
      : null;

    const backupBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        title: 'Export or import Powerpack settings and plugin data',
        onClick: () => {
          this.close();
          this.backupModal.open('export');
        },
      },
      'Backup / Port'
    );

    const resetPosBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        title: 'Reset floating launcher and widget positions',
        onClick: async () => {
          await this.ui.resetLauncherPosition();
          this.manager.resetFloatingPositions();
          this.ui.toast('Floating widget positions reset', { level: 'info', durationMs: 2000 });
        },
      },
      'Reset Pos'
    );

    let extVersion = '';
    try {
      extVersion = globalThis.chrome?.runtime?.getManifest?.()?.version?.trim() || '';
    } catch {
      extVersion = '';
    }
    const buildTag = formatCompactBuildTag();
    const footerMetaParts: string[] = [];
    if (extVersion) footerMetaParts.push(`v${extVersion}`);
    if (buildTag) footerMetaParts.push(buildTag);
    footerMetaParts.push('Local-only MV3');
    const footerTitle = extVersion
      ? `${formatVersionWithBuild(extVersion)} • Local-only MV3 • Zero external calls`
      : 'Local-only MV3 • Zero external calls';

    const footer = h(
      'div',
      { className: 'aispp-drawer-foot' },
      h(
        'span',
        { className: 'aispp-drawer-foot-meta', title: footerTitle },
        footerMetaParts.join(' · ')
      ),
      h('div', { className: 'aispp-drawer-foot-actions' }, healthBtn, backupBtn, resetPosBtn)
    );

    const dialog = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-drawer-dialog',
        'aria-labelledby': titleId,
        closedby: 'any',
      },
      header,
      this.bodyEl,
      footer
    );

    // Light-dismiss fallback for Chrome < 134 without closedby support
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e)) dialog.close();
      });
    }

    this.dialogEl = dialog;
    this.ui.mountDialog(DRAWER_DIALOG_ID, dialog);
  }

  private async syncAndRender(): Promise<void> {
    await this.manager.syncEnabledFromStorage();
    await this.renderBody();
  }

  private async renderBody(): Promise<void> {
    if (!this.bodyEl) return;
    const seq = ++this.renderSeq;
    const plugins = this.manager.getPlugins();
    const enabledMap = await this.manager.getEnabledMap();
    if (seq !== this.renderSeq || !this.bodyEl) return;

    const cards = await Promise.all(
      plugins.map((plugin) => this.renderPluginCard(plugin, Boolean(enabledMap[plugin.id])))
    );
    if (seq !== this.renderSeq || !this.bodyEl) return;

    clearChildren(this.bodyEl);
    for (const card of cards) {
      this.bodyEl.appendChild(card);
    }
  }

  private async renderPluginCard(
    plugin: PowerpackPlugin<Record<string, unknown>>,
    isEnabled: boolean
  ): Promise<HTMLElement> {
    const info = this.manager.getRuntimeInfo(plugin.id);
    const isExpanded = this.expandedIds.has(plugin.id);

    const statusPill =
      info.status === 'error'
        ? h('span', { className: 'aispp-pill aispp-pill-error' }, 'Error')
        : isEnabled
          ? h('span', { className: 'aispp-pill aispp-pill-active' }, 'Active')
          : h('span', { className: 'aispp-pill' }, 'Off');

    const toggleInput = h('input', {
      type: 'checkbox',
      role: 'switch',
      className: 'aispp-switch',
      checked: isEnabled,
      'aria-checked': String(isEnabled),
      'aria-label': `Toggle ${plugin.name}`,
      onChange: async (e: Event) => {
        const checked = (e.target as HTMLInputElement).checked;
        await this.manager.setEnabled(plugin.id, checked);
      },
    });

    const hasSchema = plugin.settingsSchema.length > 0;
    const chevronBtn = hasSchema
      ? h(
          'button',
          {
            type: 'button',
            className: 'aispp-icon-btn',
            'aria-expanded': String(isExpanded),
            'aria-label': `${isExpanded ? 'Collapse' : 'Expand'} ${plugin.name} settings`,
            onClick: () => {
              if (this.expandedIds.has(plugin.id)) this.expandedIds.delete(plugin.id);
              else this.expandedIds.add(plugin.id);
              void this.renderBody();
            },
          },
          isExpanded ? '▾' : '▸'
        )
      : null;

    const metaClick = () => {
      if (!hasSchema) return;
      if (this.expandedIds.has(plugin.id)) this.expandedIds.delete(plugin.id);
      else this.expandedIds.add(plugin.id);
      void this.renderBody();
    };

    const head = h(
      'div',
      { className: 'aispp-plugin-head' },
      h(
        'div',
        { className: 'aispp-plugin-meta', onClick: metaClick },
        h(
          'div',
          { className: 'aispp-plugin-title-row' },
          plugin.icon ? h('span', { 'aria-hidden': 'true' }, plugin.icon) : null,
          h('span', {}, plugin.name),
          statusPill
        ),
        h('div', { className: 'aispp-plugin-desc' }, plugin.description)
      ),
      chevronBtn,
      toggleInput
    );

    const card = h(
      'section',
      { className: `aispp-plugin-card ${info.status === 'error' ? 'is-error' : ''}` },
      head
    );

    if (info.status === 'error' && info.errorMessage) {
      card.appendChild(
        h('div', { className: 'aispp-plugin-error-box' }, `Plugin error: ${info.errorMessage}`)
      );
    }

    if (hasSchema && isExpanded) {
      const settings = await this.manager.getPluginSettings(plugin.id);
      const settingsWrap = h('div', { className: 'aispp-plugin-settings' });
      for (const field of plugin.settingsSchema) {
        const row = await this.renderSchemaField(plugin, field, settings);
        settingsWrap.appendChild(row);
      }
      card.appendChild(settingsWrap);
    }

    return card;
  }

  private async renderSchemaField(
    plugin: PowerpackPlugin<Record<string, unknown>>,
    field: SettingFieldSchema<Record<string, unknown>>,
    settings: Record<string, unknown>
  ): Promise<HTMLElement> {
    const labelWrap = h(
      'div',
      { className: 'aispp-field-label-wrap' },
      h('div', { className: 'aispp-field-label' }, field.label),
      'description' in field && field.description
        ? h('div', { className: 'aispp-field-desc' }, field.description)
        : null
    );

    if (field.type === 'info') {
      const valueText = await this.manager.getFieldInfo(plugin.id, field.getValue);
      return h(
        'div',
        { className: 'aispp-field-row' },
        labelWrap,
        h('span', { className: 'aispp-info-val', title: valueText }, valueText)
      );
    }

    if (field.type === 'action') {
      const variantCls =
        field.variant === 'primary'
          ? 'aispp-btn aispp-btn-sm aispp-btn-primary'
          : field.variant === 'danger'
            ? 'aispp-btn aispp-btn-sm aispp-btn-danger'
            : 'aispp-btn aispp-btn-sm';
      const btn = h(
        'button',
        {
          type: 'button',
          className: variantCls,
          onClick: async () => {
            await this.manager.runPluginAction(plugin.id, field.onClick);
            if (this.dialogEl?.open) {
              void this.renderBody();
            }
          },
        },
        field.buttonLabel
      );
      return h('div', { className: 'aispp-field-row' }, labelWrap, btn);
    }

    if (field.type === 'boolean') {
      const checked = Boolean(settings[field.key]);
      const sw = h('input', {
        type: 'checkbox',
        role: 'switch',
        className: 'aispp-switch',
        checked,
        'aria-checked': String(checked),
        'aria-label': field.label,
        onChange: async (e: Event) => {
          const val = (e.target as HTMLInputElement).checked;
          await this.manager.updatePluginSettings(plugin.id, { [field.key]: val });
        },
      });
      return h('div', { className: 'aispp-field-row' }, labelWrap, sw);
    }

    if (field.type === 'number') {
      const numVal = Number(settings[field.key] ?? 0);
      if (field.control === 'range') {
        const readOut = h(
          'span',
          { style: { fontFamily: 'var(--aispp-mono)', fontSize: '11.5px', minWidth: '42px', textAlign: 'right' } },
          `${formatRangeValue(numVal, field.step)}${field.unit ?? ''}`
        );
        const slider = h('input', {
          type: 'range',
          className: 'aispp-range',
          min: field.min ?? 0,
          max: field.max ?? 100,
          step: field.step ?? 1,
          value: numVal,
          'aria-label': field.label,
          onInput: (e: Event) => {
            const v = parseFloat((e.target as HTMLInputElement).value);
            readOut.textContent = `${formatRangeValue(v, field.step)}${field.unit ?? ''}`;
          },
          onChange: async (e: Event) => {
            const v = parseFloat((e.target as HTMLInputElement).value);
            if (Number.isFinite(v)) {
              await this.manager.updatePluginSettings(plugin.id, { [field.key]: v });
            }
          },
        });
        return h(
          'div',
          { className: 'aispp-field-row' },
          labelWrap,
          h('div', { className: 'aispp-field-control' }, slider, readOut)
        );
      }

      const input = h('input', {
        type: 'number',
        className: 'aispp-input',
        style: { width: '78px', fontFamily: 'var(--aispp-mono)' },
        min: field.min,
        max: field.max,
        step: field.step ?? 1,
        value: numVal,
        'aria-label': field.label,
        onChange: async (e: Event) => {
          const v = parseFloat((e.target as HTMLInputElement).value);
          if (Number.isFinite(v)) {
            await this.manager.updatePluginSettings(plugin.id, { [field.key]: v });
          }
        },
      });
      return h('div', { className: 'aispp-field-row' }, labelWrap, input);
    }

    if (field.type === 'string') {
      const strVal = String(settings[field.key] ?? '');
      if (field.multiline) {
        const textarea = h('textarea', {
          className: 'aispp-textarea',
          rows: field.rows ?? 5,
          style: { width: '100%', fontFamily: 'var(--aispp-mono)', fontSize: '11.5px' },
          placeholder: field.placeholder ?? '',
          value: strVal,
          'aria-label': field.label,
          onChange: async (e: Event) => {
            await this.manager.updatePluginSettings(plugin.id, {
              [field.key]: (e.target as HTMLTextAreaElement).value,
            });
          },
        });
        return h('div', { className: 'aispp-field-col' }, labelWrap, textarea);
      }
      const input = h('input', {
        type: field.inputType ?? 'text',
        className: 'aispp-input',
        style: { width: '150px' },
        placeholder: field.placeholder ?? '',
        value: strVal,
        'aria-label': field.label,
        onChange: async (e: Event) => {
          await this.manager.updatePluginSettings(plugin.id, {
            [field.key]: (e.target as HTMLInputElement).value,
          });
        },
      });
      return h('div', { className: 'aispp-field-row' }, labelWrap, input);
    }

    // select
    const curVal = String(settings[field.key] ?? '');
    const rawOptions = typeof field.options === 'function' ? field.options() : field.options;
    const options =
      curVal && !rawOptions.some((opt) => opt.value === curVal)
        ? [...rawOptions, { value: curVal, label: curVal }]
        : rawOptions;
    const select = h(
      'select',
      {
        className: 'aispp-select',
        style: { maxWidth: '185px' },
        value: curVal,
        'aria-label': field.label,
        onChange: async (e: Event) => {
          await this.manager.updatePluginSettings(plugin.id, {
            [field.key]: (e.target as HTMLSelectElement).value,
          });
        },
      },
      options.map((opt) =>
        h('option', { value: opt.value, selected: opt.value === curVal }, opt.label)
      )
    );
    return h('div', { className: 'aispp-field-row' }, labelWrap, select);
  }
}
