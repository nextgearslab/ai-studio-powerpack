import {
  applyBackupImport,
  categorizeStorageSnapshot,
  createBackupBundle,
  formatBytes,
  parseBackupBundle,
  type BackupBundleV1,
  type BackupCategorySummary,
  type BackupPluginMeta,
  type BackupPreset,
} from '../backup';
import type { PluginManager } from '../plugin-manager';
import { clearChildren, h } from './dom';
import type { ShadowHostManager } from './shadow-host';

const BACKUP_DIALOG_ID = '__core:backup-modal';

type BackupModalTab = 'export' | 'import';

interface ParsedImportState {
  bundle: BackupBundleV1;
  categories: BackupCategorySummary[];
  totalKeys: number;
  sizeBytes: number;
  strippedKeys: number;
  sourceName: string;
}

interface RestoreSuccessState {
  writtenKeys: number;
  removedKeys: number;
  categoryCount: number;
}

function formatPresetLabel(preset: BackupPreset): string {
  if (preset === 'full') return 'Full Backup';
  if (preset === 'settings-only') return 'Settings Only';
  return 'Custom';
}

function formatExportDate(iso: string): string {
  if (!iso) return 'Unknown';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  try {
    return parsed.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 19).replace('T', ' ');
  }
}

function triggerJsonDownload(filename: string, jsonText: string): void {
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = h('a', {
    href: url,
    download: filename,
    style: { display: 'none' },
  });
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = h('textarea', {
      value: text,
      style: { position: 'fixed', top: '-9999px', left: '-9999px', opacity: '0' },
    });
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
    reader.readAsText(file);
  });
}

export class BackupPortModal {
  private readonly manager: PluginManager;
  private readonly ui: ShadowHostManager;

  private dialogEl: HTMLDialogElement | null = null;
  private bodyEl: HTMLDivElement | null = null;
  private footEl: HTMLDivElement | null = null;
  private exportTabBtn: HTMLButtonElement | null = null;
  private importTabBtn: HTMLButtonElement | null = null;

  private activeTab: BackupModalTab = 'export';
  private exportSnapshot: Record<string, unknown> = {};
  private exportCategories: BackupCategorySummary[] = [];
  private exportSelected = new Set<string>();
  private exportPresetHint: BackupPreset | undefined = 'full';
  private exportLoading = false;
  private exportError: string | null = null;

  private importParsed: ParsedImportState | null = null;
  private importSelected = new Set<string>();
  private importError: string | null = null;
  private importSuccess: RestoreSuccessState | null = null;
  private importBusy = false;
  private pasteDraft = '';
  private pasteOpen = false;
  private loadSeq = 0;

  constructor(manager: PluginManager, ui: ShadowHostManager) {
    this.manager = manager;
    this.ui = ui;
  }

  open(tab: BackupModalTab = 'export'): void {
    this.ensureDialog();
    if (!this.dialogEl) return;

    this.activeTab = tab;
    this.importError = null;
    this.importSuccess = null;

    if (!this.dialogEl.open) {
      if (typeof this.dialogEl.showModal === 'function') {
        this.dialogEl.showModal();
      } else {
        this.dialogEl.setAttribute('open', '');
      }
    }

    if (tab === 'export') {
      void this.refreshExportSnapshot();
    } else {
      this.render();
    }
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

  dispose(): void {
    this.ui.unmountDialog(BACKUP_DIALOG_ID);
    this.dialogEl = null;
    this.bodyEl = null;
    this.footEl = null;
    this.exportTabBtn = null;
    this.importTabBtn = null;
  }

  private getPluginMeta(): BackupPluginMeta[] {
    return this.manager.getPlugins().map((p) => ({
      id: p.id,
      name: p.name,
      icon: p.icon,
      order: p.order,
      dataPortability: p.dataPortability,
      dataKeyPortability: p.dataKeyPortability,
    }));
  }

  private ensureDialog(): void {
    if (this.dialogEl) return;

    const titleId = 'aispp-backup-modal-title';
    const closeBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-icon-btn',
        'aria-label': 'Close Backup & Port',
        autofocus: true,
        onClick: () => this.close(),
      },
      '✕'
    );

    const header = h(
      'div',
      { className: 'aispp-backup-head' },
      h(
        'h2',
        { id: titleId, className: 'aispp-backup-title' },
        h('span', { 'aria-hidden': 'true' }, '⇄'),
        h('span', {}, 'Backup & Port')
      ),
      closeBtn
    );

    this.exportTabBtn = h(
      'button',
      {
        type: 'button',
        role: 'tab',
        id: 'aispp-backup-tab-export',
        'aria-controls': 'aispp-backup-panel',
        'aria-selected': 'true',
        className: 'aispp-backup-tab is-active',
        onClick: () => this.switchTab('export'),
      },
      'Export'
    );

    this.importTabBtn = h(
      'button',
      {
        type: 'button',
        role: 'tab',
        id: 'aispp-backup-tab-import',
        'aria-controls': 'aispp-backup-panel',
        'aria-selected': 'false',
        className: 'aispp-backup-tab',
        onClick: () => this.switchTab('import'),
      },
      'Import'
    );

    const tabsBar = h(
      'div',
      {
        className: 'aispp-backup-tabs',
        role: 'tablist',
        'aria-label': 'Backup and restore mode',
        onKeydown: (e: KeyboardEvent) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            const nextTab: BackupModalTab = this.activeTab === 'export' ? 'import' : 'export';
            this.switchTab(nextTab);
            (nextTab === 'export' ? this.exportTabBtn : this.importTabBtn)?.focus();
          }
        },
      },
      this.exportTabBtn,
      this.importTabBtn
    );

    this.bodyEl = h('div', {
      id: 'aispp-backup-panel',
      role: 'tabpanel',
      className: 'aispp-backup-body',
    });

    this.footEl = h('div', { className: 'aispp-backup-foot' });

    const dialog = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-backup-dialog',
        'aria-labelledby': titleId,
        closedby: 'any',
      },
      header,
      tabsBar,
      this.bodyEl,
      this.footEl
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
    this.ui.mountDialog(BACKUP_DIALOG_ID, dialog);
  }

  private switchTab(tab: BackupModalTab): void {
    this.activeTab = tab;
    if (tab === 'export') {
      void this.refreshExportSnapshot();
    } else {
      this.render();
    }
  }

  private async refreshExportSnapshot(): Promise<void> {
    const seq = ++this.loadSeq;
    this.exportLoading = true;
    this.exportError = null;
    this.render();

    const storage = this.manager.getStorage();
    if (!storage.isAvailable()) {
      if (seq !== this.loadSeq) return;
      this.exportLoading = false;
      this.exportError = 'Extension context was reloaded — please refresh AI Studio to export data.';
      this.exportCategories = [];
      this.exportSelected.clear();
      this.render();
      return;
    }

    try {
      const allData = await storage.getAll();
      if (seq !== this.loadSeq) return;
      this.exportSnapshot = allData;
      this.exportCategories = categorizeStorageSnapshot(allData, this.getPluginMeta());
      this.exportSelected = new Set(this.exportCategories.map((c) => c.id));
      this.exportPresetHint = 'full';
      this.exportLoading = false;
      this.render();
    } catch (err) {
      if (seq !== this.loadSeq) return;
      this.exportLoading = false;
      this.exportError = `Could not read local storage: ${err instanceof Error ? err.message : String(err)}`;
      this.exportCategories = [];
      this.exportSelected.clear();
      this.render();
    }
  }

  private render(): void {
    if (!this.bodyEl || !this.footEl) return;

    const isExport = this.activeTab === 'export';
    if (this.exportTabBtn && this.importTabBtn) {
      this.exportTabBtn.className = `aispp-backup-tab ${isExport ? 'is-active' : ''}`;
      this.exportTabBtn.setAttribute('aria-selected', String(isExport));
      this.importTabBtn.className = `aispp-backup-tab ${!isExport ? 'is-active' : ''}`;
      this.importTabBtn.setAttribute('aria-selected', String(!isExport));
    }
    this.bodyEl.setAttribute(
      'aria-labelledby',
      isExport ? 'aispp-backup-tab-export' : 'aispp-backup-tab-import'
    );

    clearChildren(this.bodyEl);
    clearChildren(this.footEl);

    if (isExport) {
      this.renderExportTab(this.bodyEl, this.footEl);
    } else {
      this.renderImportTab(this.bodyEl, this.footEl);
    }
  }

  private isFullSelection(categories: BackupCategorySummary[], selected: Set<string>): boolean {
    return categories.length > 0 && categories.every((c) => selected.has(c.id));
  }

  private isSettingsOnlySelection(
    categories: BackupCategorySummary[],
    selected: Set<string>
  ): boolean {
    const portable = categories.filter((c) => c.portable);
    const hasAccount = categories.some((c) => !c.portable);
    if (portable.length === 0) return false;
    const onlyPortable =
      selected.size === portable.length && portable.every((c) => selected.has(c.id));
    if (!hasAccount) {
      return onlyPortable && this.exportPresetHint === 'settings-only';
    }
    return onlyPortable;
  }

  private renderCategoryChecklist(
    categories: BackupCategorySummary[],
    selected: Set<string>,
    onToggle: (catId: string, checked: boolean) => void
  ): HTMLElement {
    const list = h('div', { className: 'aispp-backup-list' });
    for (const cat of categories) {
      const checked = selected.has(cat.id);
      const cb = h('input', {
        type: 'checkbox',
        className: 'aispp-backup-check-input',
        checked,
        'aria-label': `Include ${cat.label}`,
        onChange: (e: Event) => {
          onToggle(cat.id, (e.target as HTMLInputElement).checked);
        },
      });

      const badge = cat.portable
        ? h('span', { className: 'aispp-backup-badge aispp-backup-badge--portable' }, 'Portable')
        : h('span', { className: 'aispp-backup-badge aispp-backup-badge--account' }, 'Account Data');

      const row = h(
        'label',
        { className: `aispp-backup-row ${checked ? 'is-checked' : ''}` },
        cb,
        h(
          'div',
          { className: 'aispp-backup-row-main' },
          h(
            'div',
            { className: 'aispp-backup-row-top' },
            h('span', { 'aria-hidden': 'true' }, cat.icon),
            h('span', { className: 'aispp-backup-row-name' }, cat.label),
            badge
          ),
          h('div', { className: 'aispp-backup-row-summary' }, cat.detailSummary)
        ),
        h('span', { className: 'aispp-backup-row-size' }, formatBytes(cat.sizeBytes))
      );

      list.appendChild(row);
    }
    return list;
  }

  private renderExportTab(body: HTMLElement, foot: HTMLElement): void {
    if (this.exportLoading) {
      body.appendChild(h('div', { className: 'aispp-backup-empty' }, 'Scanning local Powerpack storage…'));
      return;
    }

    if (this.exportError) {
      body.appendChild(h('div', { className: 'aispp-backup-error', role: 'alert' }, this.exportError));
      return;
    }

    if (this.exportCategories.length === 0) {
      body.appendChild(
        h('div', { className: 'aispp-backup-empty' }, 'No Powerpack data found in local storage yet.')
      );
      return;
    }

    const fullActive =
      this.isFullSelection(this.exportCategories, this.exportSelected) &&
      !this.isSettingsOnlySelection(this.exportCategories, this.exportSelected);
    const settingsOnlyActive = this.isSettingsOnlySelection(
      this.exportCategories,
      this.exportSelected
    );

    const presets = h(
      'div',
      { className: 'aispp-backup-presets' },
      h(
        'button',
        {
          type: 'button',
          className: `aispp-backup-preset-btn ${fullActive ? 'is-active' : ''}`,
          onClick: () => {
            this.exportSelected = new Set(this.exportCategories.map((c) => c.id));
            this.exportPresetHint = 'full';
            this.render();
          },
        },
        h('span', { className: 'aispp-backup-preset-title' }, 'Full Backup (Same Account)'),
        h('span', { className: 'aispp-backup-preset-sub' }, 'Settings + all personal history & drafts')
      ),
      h(
        'button',
        {
          type: 'button',
          className: `aispp-backup-preset-btn ${settingsOnlyActive ? 'is-active' : ''}`,
          onClick: () => {
            this.exportSelected = new Set(
              this.exportCategories.filter((c) => c.portable).map((c) => c.id)
            );
            this.exportPresetHint = 'settings-only';
            this.render();
          },
        },
        h('span', { className: 'aispp-backup-preset-title' }, 'Settings Only (New Account)'),
        h('span', { className: 'aispp-backup-preset-sub' }, 'Portable preferences only; excludes history')
      )
    );

    const checklist = this.renderCategoryChecklist(
      this.exportCategories,
      this.exportSelected,
      (catId, checked) => {
        if (checked) this.exportSelected.add(catId);
        else this.exportSelected.delete(catId);
        this.exportPresetHint = undefined;
        this.render();
      }
    );

    const privacyNote = h(
      'div',
      { className: 'aispp-backup-note' },
      'Full Backup includes chat titles, drafts, and usage history — keep the file private. Settings Only excludes personal history.'
    );

    body.append(presets, checklist, privacyNote);

    const selectedCats = this.exportCategories.filter((c) => this.exportSelected.has(c.id));
    const selectedBytes = selectedCats.reduce((sum, c) => sum + c.sizeBytes, 0);
    const noneSelected = selectedCats.length === 0;

    const buildCurrentBackup = () =>
      createBackupBundle(this.exportSnapshot, Array.from(this.exportSelected), {
        pluginMeta: this.getPluginMeta(),
        preset: this.exportPresetHint,
      });

    const copyBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn',
        disabled: noneSelected,
        onClick: async () => {
          const built = buildCurrentBackup();
          const ok = await copyTextToClipboard(built.json);
          this.ui.toast(
            ok ? `Copied backup JSON (${built.keyCount} keys)` : 'Clipboard copy unavailable',
            { level: ok ? 'info' : 'warn', durationMs: 2400 }
          );
        },
      },
      'Copy JSON'
    );

    const downloadBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-primary',
        disabled: noneSelected,
        onClick: () => {
          const built = buildCurrentBackup();
          triggerJsonDownload(built.filename, built.json);
          this.ui.toast(`Downloaded ${built.filename}`, { level: 'info', durationMs: 2600 });
        },
      },
      'Download Backup (.json)'
    );

    foot.append(
      h(
        'span',
        { className: 'aispp-backup-foot-summary' },
        `${selectedCats.length}/${this.exportCategories.length} selected • ${formatBytes(selectedBytes)}`
      ),
      h('div', { className: 'aispp-backup-foot-actions' }, copyBtn, downloadBtn)
    );
  }

  private handleLoadRawJson(raw: string, sourceName: string): void {
    this.importError = null;
    this.importSuccess = null;

    const parsed = parseBackupBundle(raw, this.getPluginMeta());
    if (!parsed.ok) {
      this.importParsed = null;
      this.importSelected.clear();
      this.importError = parsed.error;
      this.render();
      return;
    }

    if (parsed.totalKeys === 0 || parsed.categories.length === 0) {
      this.importParsed = null;
      this.importSelected.clear();
      this.importError = 'This backup file contains no restorable AI Studio Powerpack data.';
      this.render();
      return;
    }

    this.importParsed = {
      bundle: parsed.bundle,
      categories: parsed.categories,
      totalKeys: parsed.totalKeys,
      sizeBytes: parsed.sizeBytes,
      strippedKeys: parsed.strippedKeys,
      sourceName,
    };
    this.importSelected = new Set(parsed.categories.map((c) => c.id));
    this.render();
  }

  private async handleFileSelected(file: File | null | undefined): Promise<void> {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      this.handleLoadRawJson(text, file.name);
    } catch (err) {
      this.importParsed = null;
      this.importSelected.clear();
      this.importError = `Could not read file: ${err instanceof Error ? err.message : String(err)}`;
      this.render();
    }
  }

  private async handleRestoreSelected(): Promise<void> {
    if (!this.importParsed || this.importSelected.size === 0 || this.importBusy) return;
    const storage = this.manager.getStorage();
    if (!storage.isAvailable()) {
      this.importError = 'Extension context was reloaded — please refresh AI Studio before importing.';
      this.render();
      return;
    }

    this.importBusy = true;
    this.importError = null;
    this.importSuccess = null;
    this.render();

    const selectedIds = Array.from(this.importSelected);
    try {
      const result = await applyBackupImport(storage, this.importParsed.bundle, selectedIds, {
        pluginMeta: this.getPluginMeta(),
      });
      this.importBusy = false;
      if (!storage.isAvailable()) {
        this.importError = 'Extension context was invalidated during restore — refresh AI Studio and retry.';
        this.render();
        return;
      }
      this.importSuccess = {
        writtenKeys: result.writtenKeys,
        removedKeys: result.removedKeys,
        categoryCount: selectedIds.length,
      };
      this.ui.toast(
        `Restored ${result.writtenKeys} ${result.writtenKeys === 1 ? 'key' : 'keys'} across ${selectedIds.length} ${selectedIds.length === 1 ? 'category' : 'categories'}.`,
        { level: 'info', durationMs: 3200 }
      );
      this.render();
    } catch (err) {
      this.importBusy = false;
      this.importError = `Restore failed: ${err instanceof Error ? err.message : String(err)}`;
      this.render();
    }
  }

  private renderImportTab(body: HTMLElement, foot: HTMLElement): void {
    if (this.importSuccess) {
      const { writtenKeys, categoryCount } = this.importSuccess;
      const keyWord = writtenKeys === 1 ? 'key' : 'keys';
      const catWord = categoryCount === 1 ? 'category' : 'categories';
      body.appendChild(
        h(
          'div',
          { className: 'aispp-backup-success', role: 'status' },
          h('span', {}, `Restored ${writtenKeys} ${keyWord} across ${categoryCount} ${catWord}.`),
          h(
            'button',
            {
              type: 'button',
              className: 'aispp-btn aispp-btn-sm aispp-btn-primary',
              onClick: () => window.location.reload(),
            },
            'Reload AI Studio'
          )
        )
      );
    }

    if (this.importError) {
      body.appendChild(h('div', { className: 'aispp-backup-error', role: 'alert' }, this.importError));
    }

    if (!this.importParsed) {
      const fileInput = h('input', {
        type: 'file',
        accept: '.json,application/json',
        style: { display: 'none' },
        onChange: (e: Event) => {
          const input = e.target as HTMLInputElement;
          const file = input.files?.[0];
          input.value = '';
          void this.handleFileSelected(file);
        },
      });

      const dropzone = h(
        'div',
        {
          className: 'aispp-backup-dropzone',
          role: 'button',
          tabIndex: 0,
          'aria-label': 'Drop a backup JSON file here or click to browse',
          onClick: () => fileInput.click(),
          onKeydown: (e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInput.click();
            }
          },
          onDragover: (e: DragEvent) => {
            e.preventDefault();
            dropzone.classList.add('is-dragover');
          },
          onDragleave: () => {
            dropzone.classList.remove('is-dragover');
          },
          onDrop: (e: DragEvent) => {
            e.preventDefault();
            dropzone.classList.remove('is-dragover');
            const file = e.dataTransfer?.files?.[0];
            void this.handleFileSelected(file);
          },
        },
        h('div', { className: 'aispp-backup-dropzone-title' }, 'Drop Backup .json file here'),
        h('div', { className: 'aispp-backup-dropzone-sub' }, 'or click to select an exported Powerpack JSON file'),
        h(
          'span',
          { className: 'aispp-btn aispp-btn-sm' },
          'Choose Backup File'
        )
      );

      const pasteTextarea = h('textarea', {
        className: 'aispp-backup-paste-textarea',
        placeholder: 'Paste exported AI Studio Powerpack JSON here…',
        value: this.pasteDraft,
        'aria-label': 'Paste Backup JSON',
        onInput: (e: Event) => {
          this.pasteDraft = (e.target as HTMLTextAreaElement).value;
        },
      });

      const pasteDetails = h(
        'details',
        {
          className: 'aispp-backup-paste',
          open: this.pasteOpen,
          onToggle: (e: Event) => {
            this.pasteOpen = (e.target as HTMLDetailsElement).open;
          },
        },
        h('summary', { className: 'aispp-backup-paste-summary' }, 'Or paste Backup JSON'),
        h(
          'div',
          { className: 'aispp-backup-paste-body' },
          pasteTextarea,
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'flex-end' } },
            h(
              'button',
              {
                type: 'button',
                className: 'aispp-btn aispp-btn-sm aispp-btn-primary',
                onClick: () => {
                  this.handleLoadRawJson(this.pasteDraft, 'Pasted JSON');
                },
              },
              'Load Pasted JSON'
            )
          )
        )
      );

      body.append(fileInput, dropzone, pasteDetails);
      foot.append(
        h('span', { className: 'aispp-backup-foot-summary' }, 'No backup loaded yet'),
        h(
          'div',
          { className: 'aispp-backup-foot-actions' },
          h(
            'button',
            { type: 'button', className: 'aispp-btn aispp-btn-primary', disabled: true },
            'Restore Selected Data'
          )
        )
      );
      return;
    }

    const parsed = this.importParsed;
    const metaCard = h(
      'div',
      { className: 'aispp-backup-meta-card' },
      h(
        'div',
        { className: 'aispp-backup-meta-grid' },
        h('span', {}, 'Exported: ', h('span', { className: 'aispp-backup-meta-val' }, formatExportDate(parsed.bundle.exportedAt))),
        h('span', {}, 'Version: ', h('span', { className: 'aispp-backup-meta-val' }, `v${parsed.bundle.extensionVersion}`)),
        h('span', {}, 'Preset: ', h('span', { className: 'aispp-backup-meta-val' }, formatPresetLabel(parsed.bundle.preset))),
        h('span', {}, 'Size: ', h('span', { className: 'aispp-backup-meta-val' }, formatBytes(parsed.sizeBytes)))
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm',
          onClick: () => {
            this.importParsed = null;
            this.importSelected.clear();
            this.importError = null;
            this.importSuccess = null;
            this.render();
          },
        },
        'Load Different File'
      )
    );

    const allInFileActive = this.isFullSelection(parsed.categories, this.importSelected);
    const portableCats = parsed.categories.filter((c) => c.portable);
    const settingsOnlyInFileActive =
      portableCats.length > 0 &&
      this.importSelected.size === portableCats.length &&
      portableCats.every((c) => this.importSelected.has(c.id)) &&
      parsed.categories.some((c) => !c.portable);

    const presets = h(
      'div',
      { className: 'aispp-backup-presets' },
      h(
        'button',
        {
          type: 'button',
          className: `aispp-backup-preset-btn ${allInFileActive ? 'is-active' : ''}`,
          onClick: () => {
            this.importSelected = new Set(parsed.categories.map((c) => c.id));
            this.render();
          },
        },
        h('span', { className: 'aispp-backup-preset-title' }, 'Select All in File'),
        h('span', { className: 'aispp-backup-preset-sub' }, 'Restore every category included in this backup')
      ),
      h(
        'button',
        {
          type: 'button',
          className: `aispp-backup-preset-btn ${settingsOnlyInFileActive ? 'is-active' : ''}`,
          disabled: portableCats.length === 0,
          onClick: () => {
            this.importSelected = new Set(portableCats.map((c) => c.id));
            this.render();
          },
        },
        h('span', { className: 'aispp-backup-preset-title' }, 'Settings Only'),
        h('span', { className: 'aispp-backup-preset-sub' }, 'Skip account history when moving to a new account')
      )
    );

    const checklist = this.renderCategoryChecklist(
      parsed.categories,
      this.importSelected,
      (catId, checked) => {
        if (checked) this.importSelected.add(catId);
        else this.importSelected.delete(catId);
        this.render();
      }
    );

    const replaceNote = h(
      'div',
      { className: 'aispp-backup-note' },
      'Only checked categories will be replaced. Unchecked local data stays untouched.'
    );

    body.append(metaCard, presets, checklist, replaceNote);

    if (parsed.strippedKeys > 0) {
      body.appendChild(
        h(
          'div',
          { className: 'aispp-backup-note' },
          `Ignored ${parsed.strippedKeys} excluded or non-Powerpack ${parsed.strippedKeys === 1 ? 'key' : 'keys'} during validation.`
        )
      );
    }

    const selectedCats = parsed.categories.filter((c) => this.importSelected.has(c.id));
    const selectedKeys = selectedCats.reduce((sum, c) => sum + c.keyCount, 0);

    const restoreBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-primary',
        disabled: selectedCats.length === 0 || this.importBusy,
        onClick: () => {
          void this.handleRestoreSelected();
        },
      },
      this.importBusy ? 'Restoring…' : 'Restore Selected Data'
    );

    foot.append(
      h(
        'span',
        { className: 'aispp-backup-foot-summary' },
        `${selectedCats.length}/${parsed.categories.length} selected • ${selectedKeys} ${selectedKeys === 1 ? 'key' : 'keys'}`
      ),
      h('div', { className: 'aispp-backup-foot-actions' }, restoreBtn)
    );
  }
}
