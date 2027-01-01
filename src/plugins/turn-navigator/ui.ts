import type { TranscriptTurn } from '../../adapters/aistudio/types';
import { clearChildren, h } from '../../core/ui/dom';
import type { ExportOptions } from './exporter';
import {
  isPureTurnNumberJump,
  searchTurns,
  splitHighlightSegments,
  type TurnSearchResult,
} from './search';

export const TURN_NAVIGATOR_CSS = `
dialog.aispp-tn-dialog {
  margin: 0 0 0 auto;
  height: 100dvh;
  max-height: 100dvh;
  width: min(460px, 95vw);
  background: var(--aispp-bg);
  border-left: 1px solid var(--aispp-border);
  box-shadow: -14px 0 42px rgba(0, 0, 0, 0.62);
  display: none;
  flex-direction: column;
  overflow: hidden;
}

dialog.aispp-tn-dialog[open] {
  display: flex;
}

.aispp-tn-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
}

.aispp-tn-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.aispp-tn-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  white-space: nowrap;
}

.aispp-tn-count {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: #2b2d33;
  color: var(--aispp-muted);
  white-space: nowrap;
}

.aispp-tn-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.aispp-tn-export-toggle.is-open {
  background: rgba(138, 180, 248, 0.16);
  border-color: var(--aispp-accent);
  color: var(--aispp-accent);
}

.aispp-tn-search-row {
  flex-shrink: 0;
  padding: 10px 14px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1a1b1f;
  display: flex;
  align-items: center;
  gap: 8px;
}

.aispp-tn-search-input {
  width: 100%;
  padding: 7px 10px;
  font-size: 12.5px;
}

.aispp-tn-index-bar {
  flex-shrink: 0;
  padding: 6px 14px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #17181c;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 32px;
}

.aispp-tn-index-bar[hidden] {
  display: none;
}

.aispp-tn-index-bar.is-indexing {
  background: rgba(138, 180, 248, 0.08);
  border-bottom-color: rgba(138, 180, 248, 0.25);
}

.aispp-tn-index-status {
  font-size: 11.5px;
  color: var(--aispp-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-tn-index-bar.is-indexing .aispp-tn-index-status {
  color: var(--aispp-accent);
  font-weight: 500;
}

.aispp-tn-index-bar.is-complete .aispp-tn-index-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 8px;
  border-radius: 999px;
  background: rgba(129, 201, 149, 0.12);
  color: var(--aispp-green);
  font-size: 11px;
  font-weight: 500;
}

.aispp-tn-index-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.aispp-tn-index-btn {
  padding: 3px 9px;
  font-size: 11px;
}

.aispp-tn-mark {
  background: rgba(253, 214, 99, 0.28);
  color: #fff3cc;
  border-radius: 3px;
  padding: 0 2px;
}

.aispp-tn-thought-badge {
  display: inline-flex;
  align-items: center;
  margin-right: 5px;
  padding: 0 5px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  background: rgba(138, 180, 248, 0.14);
  color: var(--aispp-accent);
  vertical-align: baseline;
}

.aispp-tn-search-nudge {
  margin-top: 4px;
  padding: 8px 10px;
  border-radius: 9px;
  background: rgba(138, 180, 248, 0.08);
  border: 1px dashed rgba(138, 180, 248, 0.34);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--aispp-muted);
}

.aispp-tn-search-nudge-text {
  min-width: 0;
  line-height: 1.35;
}

.aispp-tn-nudge-btn {
  flex-shrink: 0;
}

.aispp-tn-export-panel {
  flex-shrink: 0;
  padding: 11px 14px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1c1e24;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.aispp-tn-export-panel[hidden] {
  display: none;
}

.aispp-tn-export-checks {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.aispp-tn-check-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--aispp-text);
  cursor: pointer;
  user-select: none;
}

.aispp-tn-check-label input {
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--aispp-accent-strong);
  cursor: pointer;
}

.aispp-tn-check-label[hidden] {
  display: none;
}

.aispp-tn-check-label.is-moved-only {
  color: #fdd663;
  font-weight: 600;
}

.aispp-tn-check-label.is-moved-only input {
  accent-color: #fdd663;
}

.aispp-tn-export-btns {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.aispp-tn-btn-success {
  background: rgba(129, 201, 149, 0.2) !important;
  border-color: rgba(129, 201, 149, 0.72) !important;
  color: var(--aispp-green) !important;
}

.aispp-tn-cache-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--aispp-muted);
}

.aispp-tn-cache-row[hidden] {
  display: none;
}

.aispp-tn-cache-info {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.aispp-tn-rescan-btn {
  appearance: none;
  background: transparent;
  border: none;
  padding: 2px 6px;
  border-radius: 6px;
  font-family: var(--aispp-font);
  font-size: 11px;
  font-weight: 500;
  color: var(--aispp-muted);
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}

.aispp-tn-rescan-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  color: var(--aispp-text);
}

.aispp-tn-rescan-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.aispp-tn-progress {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  background: rgba(138, 180, 248, 0.12);
  border: 1px solid rgba(138, 180, 248, 0.32);
  font-size: 11.5px;
  color: var(--aispp-accent);
}

.aispp-tn-progress[hidden] {
  display: none;
}

.aispp-tn-status {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 9px;
  font-size: 11.5px;
  line-height: 1.4;
  border: 1px solid var(--aispp-border);
  background: rgba(255, 255, 255, 0.04);
  color: var(--aispp-text);
}

.aispp-tn-status[hidden] {
  display: none;
}

.aispp-tn-status--success {
  background: rgba(129, 201, 149, 0.14);
  border-color: rgba(129, 201, 149, 0.5);
  color: #b7ebc6;
}

.aispp-tn-status--warn {
  background: rgba(253, 214, 99, 0.14);
  border-color: rgba(253, 214, 99, 0.55);
  color: #fde49b;
}

.aispp-tn-status--error {
  background: rgba(242, 139, 130, 0.14);
  border-color: rgba(242, 139, 130, 0.52);
  color: #f8b4ae;
}

.aispp-tn-status--info {
  background: rgba(138, 180, 248, 0.13);
  border-color: rgba(138, 180, 248, 0.42);
  color: var(--aispp-accent);
}

.aispp-tn-status-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.aispp-tn-status-msg {
  flex: 1;
  min-width: 0;
  word-break: break-word;
  font-weight: 500;
}

.aispp-tn-status-dismiss {
  appearance: none;
  background: transparent;
  border: none;
  color: inherit;
  opacity: 0.72;
  cursor: pointer;
  padding: 0 3px;
  font-size: 14px;
  line-height: 1.1;
  border-radius: 4px;
  flex-shrink: 0;
}

.aispp-tn-status-dismiss:hover {
  opacity: 1;
  background: rgba(255, 255, 255, 0.1);
}

.aispp-tn-status-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.aispp-tn-status-action-btn {
  background: rgba(253, 214, 99, 0.24) !important;
  border-color: rgba(253, 214, 99, 0.72) !important;
  color: #fff3cc !important;
  font-weight: 600 !important;
}

.aispp-tn-status-action-btn:hover {
  background: rgba(253, 214, 99, 0.34) !important;
}

.aispp-tn-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 10px 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.aispp-tn-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--aispp-surface);
  border: 1px solid #303238;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.aispp-tn-card:hover {
  background: var(--aispp-surface-2);
  border-color: #4b4f59;
}

.aispp-tn-card.is-active {
  background: rgba(138, 180, 248, 0.13);
  border-color: rgba(138, 180, 248, 0.6);
}

.aispp-tn-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.aispp-tn-card-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}

.aispp-tn-idx {
  font-family: var(--aispp-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--aispp-muted);
}

.aispp-tn-role {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
}

.aispp-tn-role--user {
  background: rgba(138, 180, 248, 0.16);
  color: var(--aispp-accent);
}

.aispp-tn-role--model {
  background: rgba(129, 201, 149, 0.16);
  color: var(--aispp-green);
}

.aispp-tn-code-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 6px;
  font-family: var(--aispp-mono);
  font-size: 10px;
  background: rgba(255, 255, 255, 0.06);
  color: var(--aispp-muted);
}

.aispp-tn-time {
  font-size: 10.5px;
  color: var(--aispp-muted);
  font-family: var(--aispp-mono);
}

.aispp-tn-card-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.aispp-tn-preview {
  font-size: 12px;
  line-height: 1.42;
  color: var(--aispp-text);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.aispp-tn-virtual-tag {
  font-size: 11.5px;
  font-style: italic;
  color: var(--aispp-muted);
}

.aispp-tn-moved-divider {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 4px 2px;
  user-select: none;
}

.aispp-tn-moved-divider-line {
  flex: 1 1 auto;
  height: 1px;
  background: rgba(253, 214, 99, 0.36);
}

.aispp-tn-moved-divider-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 9px;
  border-radius: 999px;
  background: rgba(253, 214, 99, 0.14);
  border: 1px solid rgba(253, 214, 99, 0.48);
  color: #fdd663;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}

.aispp-tn-empty {
  padding: 28px 14px;
  text-align: center;
  font-size: 12.5px;
  color: var(--aispp-muted);
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
  border-radius: 10px;
}

.aispp-tn-foot {
  flex-shrink: 0;
  padding: 9px 14px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--aispp-muted);
}

.aispp-tn-foot-hints {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
`;

const DOWNLOAD_BTN_DEFAULT_LABEL = '⬇ Download .md';
const COPY_BTN_DEFAULT_LABEL = '📋 Copy Markdown';
const BUTTON_SUCCESS_FLASH_MS = 2500;

export interface ExportProgressInfo {
  hydrated: number;
  pendingTotal: number;
  cachedCount: number;
  totalTurns: number;
  isIncremental: boolean;
}

export interface ExportStatusBannerAction {
  label: string;
  onClick: () => Promise<ExportActionResult | null> | ExportActionResult | null;
}

export interface ExportStatusBanner {
  tone: 'success' | 'warn' | 'error' | 'info';
  text: string;
  action?: ExportStatusBannerAction;
}

export interface ExportActionResult {
  status: 'success' | 'partial' | 'clipboard-blocked' | 'canceled' | 'empty' | 'error';
  mode: 'download' | 'copy' | 'rescan';
  banner?: ExportStatusBanner;
}

export interface CacheStatusSummary {
  hasCache: boolean;
  cachedTurnCount: number;
}

export interface IndexStatusSummary {
  totalTurns: number;
  indexedCount: number;
  missingCount: number;
  isUpdate: boolean;
  actionLabel: string;
}

export interface IndexProgressInfo {
  indexed: number;
  totalTurns: number;
}

export interface IndexActionResult {
  status: 'success' | 'canceled' | 'empty' | 'error';
  indexedCount: number;
  totalTurns: number;
}

export interface MovedChatCheckpointInfo {
  accountLabel: string;
  movedAtTurnCount: number;
}

export interface TurnExportRequestOptions
  extends Pick<ExportOptions, 'includeThoughts' | 'includeTimestamps'> {
  onlyAfterMoved?: boolean;
}

export interface TurnNavigatorUiOptions {
  readTurns: () => TranscriptTurn[];
  getCacheStatus: () => CacheStatusSummary;
  getIndexStatus: () => IndexStatusSummary;
  getMovedCheckpoint?: () => MovedChatCheckpointInfo | null;
  runIndex: (
    onProgress: (progress: IndexProgressInfo) => void,
    signal: AbortSignal
  ) => Promise<IndexActionResult>;
  jumpToTurn: (index: number) => boolean;
  copyTurnText: (turn: TranscriptTurn) => Promise<void>;
  runExport: (
    mode: 'download' | 'copy' | 'rescan',
    opts: TurnExportRequestOptions,
    onProgress: (progress: ExportProgressInfo) => void,
    signal: AbortSignal
  ) => Promise<ExportActionResult>;
  getExportDefaults: () => Pick<ExportOptions, 'includeThoughts' | 'includeTimestamps'>;
  onExportOptionChange: (
    partial: Partial<Pick<ExportOptions, 'includeThoughts' | 'includeTimestamps'>>
  ) => void;
  isOwnNode: (node: EventTarget | null) => boolean;
}

function makePreviewSnippet(text: string): string {
  const flat = text
    .replace(/```[a-z0-9_+-]*\n?/gi, '[code] ')
    .replace(/\s+/g, ' ')
    .trim();
  if (flat.length <= 180) return flat;
  return `${flat.slice(0, 177)}…`;
}

function buildHighlightedNodes(text: string, query: string): Array<string | HTMLElement> {
  return splitHighlightSegments(text, query).map((seg) =>
    seg.match ? h('mark', { className: 'aispp-tn-mark' }, seg.text) : seg.text
  );
}

export function formatHydrationProgressText(progress: ExportProgressInfo): string {
  const { hydrated, pendingTotal, cachedCount, isIncremental } = progress;
  if (isIncremental && cachedCount > 0) {
    const turnWord = pendingTotal === 1 ? 'turn' : 'turns';
    return `Hydrating ${pendingTotal} new ${turnWord} (${cachedCount} cached)… ${hydrated} / ${pendingTotal}`;
  }
  return `Hydrating virtualized turns… ${hydrated} / ${pendingTotal}`;
}

export class TurnNavigatorDialog {
  private readonly opts: TurnNavigatorUiOptions;
  private readonly dialogEl: HTMLDialogElement;
  private readonly countBadgeEl: HTMLSpanElement;
  private readonly exportToggleBtn: HTMLButtonElement;
  private readonly searchInputEl: HTMLInputElement;
  private readonly indexBarEl: HTMLDivElement;
  private readonly indexStatusEl: HTMLSpanElement;
  private readonly indexActionBtn: HTMLButtonElement;
  private readonly indexCancelBtn: HTMLButtonElement;
  private readonly exportPanelEl: HTMLDivElement;
  private readonly includeThoughtsEl: HTMLInputElement;
  private readonly includeTimestampsEl: HTMLInputElement;
  private readonly onlyAfterMovedEl: HTMLInputElement;
  private readonly onlyAfterMovedTextEl: HTMLSpanElement;
  private readonly onlyAfterMovedLabelEl: HTMLLabelElement;
  private readonly downloadBtn: HTMLButtonElement;
  private readonly copyMdBtn: HTMLButtonElement;
  private readonly cacheRowEl: HTMLDivElement;
  private readonly cacheInfoEl: HTMLSpanElement;
  private readonly rescanBtn: HTMLButtonElement;
  private readonly progressRowEl: HTMLDivElement;
  private readonly progressTextEl: HTMLSpanElement;
  private readonly statusBannerEl: HTMLDivElement;
  private readonly listEl: HTMLDivElement;

  private allTurns: TranscriptTurn[] = [];
  private filteredResults: TurnSearchResult[] = [];
  private movedCheckpoint: MovedChatCheckpointInfo | null = null;
  private lastCheckpointKey = '';
  private userToggledOnlyAfterMoved = false;
  private indexStatus: IndexStatusSummary = {
    totalTurns: 0,
    indexedCount: 0,
    missingCount: 0,
    isUpdate: false,
    actionLabel: '',
  };
  private activeIndex = 0;
  private exportExpanded = false;
  private exporting = false;
  private exportAbort: AbortController | null = null;
  private indexing = false;
  private indexAbort: AbortController | null = null;
  private previousFocusEl: HTMLElement | null = null;
  private copyFlashTimer: number | null = null;
  private downloadFlashTimer: number | null = null;

  constructor(opts: TurnNavigatorUiOptions) {
    this.opts = opts;

    this.countBadgeEl = h('span', { className: 'aispp-tn-count' }, '0 turns');

    this.exportToggleBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-tn-export-toggle',
        'aria-expanded': 'false',
        onClick: () => this.setExportExpanded(!this.exportExpanded),
      },
      '📄 Export .md'
    );

    const closeBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-icon-btn',
        title: 'Close (Esc)',
        'aria-label': 'Close Turn Navigator',
        onClick: () => this.close({ restoreFocus: true }),
      },
      '×'
    );

    const head = h(
      'div',
      { className: 'aispp-tn-head' },
      h(
        'div',
        { className: 'aispp-tn-head-left' },
        h('h2', { className: 'aispp-tn-title' }, '🧭 Turn Navigator'),
        this.countBadgeEl
      ),
      h('div', { className: 'aispp-tn-head-actions' }, this.exportToggleBtn, closeBtn)
    );

    this.searchInputEl = h('input', {
      type: 'search',
      className: 'aispp-input aispp-tn-search-input',
      placeholder: 'Search turns, code, or #number…',
      'aria-label': 'Filter conversation turns',
      autocomplete: 'off',
      spellcheck: 'false',
      onInput: () => this.applyFilter(),
      onKeydown: (e: KeyboardEvent) => this.handleKeydown(e),
    });

    const searchRow = h('div', { className: 'aispp-tn-search-row' }, this.searchInputEl);

    this.indexStatusEl = h('span', { className: 'aispp-tn-index-status' }, '');
    this.indexActionBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-tn-index-btn',
        dataset: { aisppTnAction: 'index-chat' },
        hidden: true,
        onClick: () => void this.handleIndex(),
      },
      'Index chat'
    );
    this.indexCancelBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-btn-danger aispp-tn-index-btn',
        dataset: { aisppTnAction: 'cancel-index' },
        hidden: true,
        onClick: () => this.cancelIndex(),
      },
      'Cancel'
    );
    this.indexBarEl = h(
      'div',
      {
        className: 'aispp-tn-index-bar',
        hidden: true,
        role: 'status',
        'aria-live': 'polite',
      },
      this.indexStatusEl,
      h('div', { className: 'aispp-tn-index-actions' }, this.indexActionBtn, this.indexCancelBtn)
    );

    const defaults = opts.getExportDefaults();
    this.includeThoughtsEl = h('input', {
      type: 'checkbox',
      checked: defaults.includeThoughts,
      onChange: () => {
        this.opts.onExportOptionChange({ includeThoughts: this.includeThoughtsEl.checked });
        this.applyFilter();
      },
    });

    this.includeTimestampsEl = h('input', {
      type: 'checkbox',
      checked: defaults.includeTimestamps,
      onChange: () => {
        this.opts.onExportOptionChange({ includeTimestamps: this.includeTimestampsEl.checked });
      },
    });

    this.onlyAfterMovedEl = h('input', {
      type: 'checkbox',
      checked: false,
      dataset: { aisppTnOption: 'only-after-moved' },
      onChange: () => {
        this.userToggledOnlyAfterMoved = true;
      },
    });
    this.onlyAfterMovedTextEl = h('span', {}, 'Only after moved');
    this.onlyAfterMovedLabelEl = h(
      'label',
      {
        className: 'aispp-tn-check-label is-moved-only',
        hidden: true,
        title: 'Export only turns added after the move checkpoint',
      },
      this.onlyAfterMovedEl,
      this.onlyAfterMovedTextEl
    );

    this.downloadBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-primary aispp-btn-sm',
        dataset: { aisppTnAction: 'download' },
        onClick: () => void this.handleExport('download'),
      },
      DOWNLOAD_BTN_DEFAULT_LABEL
    );

    this.copyMdBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        dataset: { aisppTnAction: 'copy' },
        onClick: () => void this.handleExport('copy'),
      },
      COPY_BTN_DEFAULT_LABEL
    );

    this.cacheInfoEl = h('span', { className: 'aispp-tn-cache-info' }, '');
    this.rescanBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-tn-rescan-btn',
        title: 'Clear cached turns for this chat and re-scan all turns from scratch',
        'aria-label': 'Rescan all turns for this chat',
        dataset: { aisppTnAction: 'rescan' },
        onClick: () => void this.handleExport('rescan'),
      },
      '↻ Rescan'
    );
    this.cacheRowEl = h(
      'div',
      { className: 'aispp-tn-cache-row', hidden: true },
      this.cacheInfoEl,
      this.rescanBtn
    );

    this.progressTextEl = h('span', {}, '');
    const cancelProgressBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-btn-danger',
        onClick: () => this.cancelExport(),
      },
      'Cancel'
    );
    this.progressRowEl = h(
      'div',
      { className: 'aispp-tn-progress', hidden: true, role: 'status', 'aria-live': 'polite' },
      this.progressTextEl,
      cancelProgressBtn
    );

    this.statusBannerEl = h('div', {
      className: 'aispp-tn-status',
      hidden: true,
      role: 'status',
      'aria-live': 'polite',
    });

    this.exportPanelEl = h(
      'div',
      { className: 'aispp-tn-export-panel', hidden: true },
      h(
        'div',
        { className: 'aispp-tn-export-checks' },
        h('label', { className: 'aispp-tn-check-label' }, this.includeThoughtsEl, 'Include Thoughts'),
        h(
          'label',
          { className: 'aispp-tn-check-label' },
          this.includeTimestampsEl,
          'Include Timestamps'
        ),
        this.onlyAfterMovedLabelEl
      ),
      h('div', { className: 'aispp-tn-export-btns' }, this.downloadBtn, this.copyMdBtn),
      this.cacheRowEl,
      this.progressRowEl,
      this.statusBannerEl
    );

    this.listEl = h('div', {
      className: 'aispp-tn-list',
      role: 'listbox',
      'aria-label': 'Conversation turns',
    });

    const foot = h(
      'div',
      { className: 'aispp-tn-foot' },
      h(
        'div',
        { className: 'aispp-tn-foot-hints' },
        h('span', {}, '↑↓ Navigate'),
        h('span', {}, '↵ Jump'),
        h('span', {}, 'Esc Close')
      ),
      h('span', {}, 'Alt+J')
    );

    this.dialogEl = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-tn-dialog',
        'aria-label': 'Turn Navigator & Markdown Export',
        closedby: 'any',
        onKeydown: (e: KeyboardEvent) => {
          if (e.target !== this.searchInputEl) {
            this.handleKeydown(e);
          }
        },
      },
      head,
      searchRow,
      this.indexBarEl,
      this.exportPanelEl,
      this.listEl,
      foot
    );

    this.dialogEl.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close({ restoreFocus: true });
    });

    // Light-dismiss fallback for Chrome < 134 without closedby support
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
        this.cancelExport();
        this.cancelIndex();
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

  open(opts: { expandExport?: boolean } = {}): void {
    const active = document.activeElement;
    this.previousFocusEl =
      active instanceof HTMLElement && !this.opts.isOwnNode(active) ? active : null;

    const defaults = this.opts.getExportDefaults();
    this.includeThoughtsEl.checked = defaults.includeThoughts;
    this.includeTimestampsEl.checked = defaults.includeTimestamps;
    this.lastCheckpointKey = '';
    this.userToggledOnlyAfterMoved = false;

    this.setExportExpanded(Boolean(opts.expandExport));
    this.searchInputEl.value = '';
    this.refreshTurns();

    if (!this.dialogEl.open) {
      if (typeof this.dialogEl.showModal === 'function') {
        this.dialogEl.showModal();
      } else {
        this.dialogEl.setAttribute('open', '');
      }
    }

    this.focusSearch();
  }

  close(opts: { restoreFocus?: boolean } = {}): void {
    this.cancelExport();
    this.cancelIndex();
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

  refreshTurns(): void {
    this.allTurns = this.opts.readTurns();
    const n = this.allTurns.length;
    this.countBadgeEl.textContent = `${n} ${n === 1 ? 'turn' : 'turns'}`;
    this.syncMovedCheckpointControl();
    this.syncCacheStatus();
    this.syncIndexBar();
    this.applyFilter();
  }

  private syncMovedCheckpointControl(): void {
    const cp = this.opts.getMovedCheckpoint?.() ?? null;
    this.movedCheckpoint =
      cp && Number.isInteger(cp.movedAtTurnCount) && cp.movedAtTurnCount > 0 ? cp : null;

    const totalTurns = this.allTurns.length;
    const newTurnCount = this.movedCheckpoint
      ? Math.max(0, totalTurns - this.movedCheckpoint.movedAtTurnCount)
      : 0;

    if (this.movedCheckpoint && newTurnCount > 0) {
      const key = `${this.movedCheckpoint.movedAtTurnCount}|${this.movedCheckpoint.accountLabel}`;
      this.onlyAfterMovedLabelEl.hidden = false;
      this.onlyAfterMovedTextEl.textContent = `Only after moved (+${newTurnCount})`;
      if (!this.userToggledOnlyAfterMoved || this.lastCheckpointKey !== key) {
        this.onlyAfterMovedEl.checked = true;
        this.lastCheckpointKey = key;
        this.userToggledOnlyAfterMoved = false;
      }
      return;
    }

    this.onlyAfterMovedLabelEl.hidden = true;
    this.onlyAfterMovedEl.checked = false;
    this.lastCheckpointKey = '';
    this.userToggledOnlyAfterMoved = false;
  }

  syncCacheStatus(): void {
    const status = this.opts.getCacheStatus();
    if (status.hasCache && status.cachedTurnCount > 0) {
      const word = status.cachedTurnCount === 1 ? 'turn' : 'turns';
      this.cacheInfoEl.textContent = `⚡ ${status.cachedTurnCount} ${word} cached`;
      this.cacheRowEl.hidden = false;
    } else {
      this.cacheInfoEl.textContent = '';
      this.cacheRowEl.hidden = true;
    }
  }

  syncIndexBar(progress?: IndexProgressInfo): void {
    if (this.indexing && progress) {
      this.indexBarEl.hidden = false;
      this.indexBarEl.classList.add('is-indexing');
      this.indexBarEl.classList.remove('is-complete');
      this.indexStatusEl.textContent = `Indexing ${progress.indexed} / ${progress.totalTurns}…`;
      this.indexActionBtn.hidden = true;
      this.indexActionBtn.disabled = true;
      this.indexCancelBtn.hidden = false;
      this.indexCancelBtn.disabled = false;
      return;
    }

    const status = this.opts.getIndexStatus();
    this.indexStatus = status;

    if (this.indexing) {
      this.indexBarEl.hidden = false;
      this.indexBarEl.classList.add('is-indexing');
      this.indexBarEl.classList.remove('is-complete');
      this.indexStatusEl.textContent = `Indexing ${status.indexedCount} / ${status.totalTurns}…`;
      this.indexActionBtn.hidden = true;
      this.indexActionBtn.disabled = true;
      this.indexCancelBtn.hidden = false;
      this.indexCancelBtn.disabled = false;
      return;
    }

    this.indexBarEl.classList.remove('is-indexing');
    this.indexCancelBtn.hidden = true;

    if (status.totalTurns === 0) {
      this.indexBarEl.hidden = true;
      this.indexBarEl.classList.remove('is-complete');
      this.indexStatusEl.textContent = '';
      this.indexActionBtn.hidden = true;
      return;
    }

    if (status.missingCount > 0) {
      this.indexBarEl.hidden = false;
      this.indexBarEl.classList.remove('is-complete');
      this.indexStatusEl.textContent = `${status.indexedCount} / ${status.totalTurns} indexed`;
      this.indexActionBtn.textContent = status.actionLabel || 'Index chat';
      this.indexActionBtn.hidden = false;
      this.indexActionBtn.disabled = this.exporting;
      return;
    }

    this.indexBarEl.hidden = false;
    this.indexBarEl.classList.add('is-complete');
    const word = status.totalTurns === 1 ? 'turn' : 'turns';
    this.indexStatusEl.textContent = `All ${status.totalTurns} ${word} indexed ✓`;
    this.indexActionBtn.hidden = true;
  }

  clearStatusBanner(): void {
    clearChildren(this.statusBannerEl);
    this.statusBannerEl.className = 'aispp-tn-status';
    this.statusBannerEl.hidden = true;
  }

  setStatusBanner(banner: ExportStatusBanner | null): void {
    if (!banner) {
      this.clearStatusBanner();
      return;
    }

    clearChildren(this.statusBannerEl);
    this.statusBannerEl.className = `aispp-tn-status aispp-tn-status--${banner.tone}`;

    const dismissBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-tn-status-dismiss',
        title: 'Dismiss',
        'aria-label': 'Dismiss status message',
        onClick: () => this.clearStatusBanner(),
      },
      '×'
    );

    const topRow = h(
      'div',
      { className: 'aispp-tn-status-top' },
      h('span', { className: 'aispp-tn-status-msg' }, banner.text),
      dismissBtn
    );

    this.statusBannerEl.appendChild(topRow);

    if (banner.action) {
      const actionDef = banner.action;
      const actionBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm aispp-tn-status-action-btn',
          dataset: { aisppTnAction: 'recovery-copy' },
          onClick: async () => {
            try {
              const nextRes = await actionDef.onClick();
              if (!nextRes) return;
              if (nextRes.status === 'success' && nextRes.mode === 'copy') {
                this.flashButtonSuccess('copy');
              }
              if (nextRes.banner) {
                this.setStatusBanner(nextRes.banner);
              }
            } catch {
              this.setStatusBanner({
                tone: 'error',
                text: 'Could not copy Markdown to clipboard. Try downloading .md instead.',
              });
            }
          },
        },
        actionDef.label
      );
      this.statusBannerEl.appendChild(
        h('div', { className: 'aispp-tn-status-actions' }, actionBtn)
      );
    }

    this.statusBannerEl.hidden = false;
  }

  setExportExpanded(expanded: boolean): void {
    this.exportExpanded = expanded;
    this.exportPanelEl.hidden = !expanded;
    this.exportToggleBtn.classList.toggle('is-open', expanded);
    this.exportToggleBtn.setAttribute('aria-expanded', String(expanded));
  }

  dispose(): void {
    this.clearButtonFlashTimers();
    this.cancelExport();
    this.cancelIndex();
    this.clearStatusBanner();
    this.close({ restoreFocus: false });
  }

  private clearButtonFlashTimers(): void {
    if (this.copyFlashTimer !== null) {
      window.clearTimeout(this.copyFlashTimer);
      this.copyFlashTimer = null;
    }
    if (this.downloadFlashTimer !== null) {
      window.clearTimeout(this.downloadFlashTimer);
      this.downloadFlashTimer = null;
    }
    this.copyMdBtn.textContent = COPY_BTN_DEFAULT_LABEL;
    this.copyMdBtn.classList.remove('aispp-tn-btn-success');
    this.downloadBtn.textContent = DOWNLOAD_BTN_DEFAULT_LABEL;
    this.downloadBtn.classList.remove('aispp-tn-btn-success');
  }

  private flashButtonSuccess(mode: 'copy' | 'download'): void {
    if (mode === 'copy') {
      if (this.copyFlashTimer !== null) {
        window.clearTimeout(this.copyFlashTimer);
      }
      this.copyMdBtn.textContent = '✓ Copied!';
      this.copyMdBtn.classList.add('aispp-tn-btn-success');
      this.copyFlashTimer = window.setTimeout(() => {
        this.copyFlashTimer = null;
        this.copyMdBtn.textContent = COPY_BTN_DEFAULT_LABEL;
        this.copyMdBtn.classList.remove('aispp-tn-btn-success');
      }, BUTTON_SUCCESS_FLASH_MS);
      return;
    }

    if (this.downloadFlashTimer !== null) {
      window.clearTimeout(this.downloadFlashTimer);
    }
    this.downloadBtn.textContent = '✓ Downloaded!';
    this.downloadBtn.classList.add('aispp-tn-btn-success');
    this.downloadFlashTimer = window.setTimeout(() => {
      this.downloadFlashTimer = null;
      this.downloadBtn.textContent = DOWNLOAD_BTN_DEFAULT_LABEL;
      this.downloadBtn.classList.remove('aispp-tn-btn-success');
    }, BUTTON_SUCCESS_FLASH_MS);
  }

  private focusSearch(): void {
    try {
      this.searchInputEl.focus();
    } catch {}
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        if (this.isOpen()) {
          try {
            this.searchInputEl.focus();
          } catch {}
        }
      });
    }
  }

  private applyFilter(): void {
    this.filteredResults = searchTurns(this.allTurns, this.searchInputEl.value, {
      includeThoughts: this.includeThoughtsEl.checked,
    });
    this.activeIndex = 0;
    this.renderList();
  }

  private renderList(): void {
    clearChildren(this.listEl);

    if (this.allTurns.length === 0) {
      this.listEl.appendChild(
        h(
          'div',
          { className: 'aispp-tn-empty' },
          'No chat turns found on this page yet.'
        )
      );
      return;
    }

    const rawQuery = this.searchInputEl.value.trim();

    if (this.filteredResults.length === 0) {
      this.listEl.appendChild(
        h('div', { className: 'aispp-tn-empty' }, 'No turns match your search.')
      );
    } else {
      const frag = document.createDocumentFragment();
      const cp = this.movedCheckpoint;
      const createMovedDivider = (info: MovedChatCheckpointInfo): HTMLElement =>
        h(
          'div',
          {
            className: 'aispp-tn-moved-divider',
            role: 'separator',
            'aria-label': `Marked moved to ${info.accountLabel} at turn #${info.movedAtTurnCount}`,
            dataset: { movedAtTurn: String(info.movedAtTurnCount) },
          },
          h('span', { className: 'aispp-tn-moved-divider-line', 'aria-hidden': 'true' }),
          h(
            'span',
            { className: 'aispp-tn-moved-divider-pill' },
            `↗ Marked moved to ${info.accountLabel}`
          ),
          h('span', { className: 'aispp-tn-moved-divider-line', 'aria-hidden': 'true' })
        );

      const hasFilteredBeforeAndAfter =
        Boolean(cp) &&
        rawQuery.length > 0 &&
        this.filteredResults.some((r) => r.turn.index < cp!.movedAtTurnCount) &&
        this.filteredResults.some((r) => r.turn.index >= cp!.movedAtTurnCount);
      let insertedFilteredDivider = false;

      this.filteredResults.forEach((result, listIdx) => {
        const turn = result.turn;

        if (
          hasFilteredBeforeAndAfter &&
          !insertedFilteredDivider &&
          cp &&
          turn.index >= cp.movedAtTurnCount
        ) {
          frag.appendChild(createMovedDivider(cp));
          insertedFilteredDivider = true;
        }

        const isActive = listIdx === this.activeIndex;
        const roleText = turn.role === 'user' ? 'You' : 'Model';
        const roleClass =
          turn.role === 'user' ? 'aispp-tn-role aispp-tn-role--user' : 'aispp-tn-role aispp-tn-role--model';

        const jumpBtn = h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-sm',
            title: `Jump to Turn #${turn.index + 1}`,
            onClick: (e: Event) => {
              e.stopPropagation();
              this.jumpToListIndex(listIdx);
            },
          },
          'Jump'
        );

        const copyBtn = h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-sm',
            title: `Copy Turn #${turn.index + 1}`,
            onClick: (e: Event) => {
              e.stopPropagation();
              void this.opts.copyTurnText(turn);
            },
          },
          'Copy'
        );

        let previewNode: HTMLElement;
        if (turn.virtualized) {
          previewNode = h(
            'div',
            { className: 'aispp-tn-virtual-tag' },
            'Off-screen turn — click to jump'
          );
        } else if (result.snippet && rawQuery) {
          previewNode = h(
            'div',
            { className: 'aispp-tn-preview aispp-tn-preview--match' },
            result.snippetFromThought
              ? h('span', { className: 'aispp-tn-thought-badge' }, 'Thought')
              : null,
            ...buildHighlightedNodes(result.snippet, rawQuery)
          );
        } else {
          previewNode = h(
            'div',
            { className: 'aispp-tn-preview' },
            turn.text ? makePreviewSnippet(turn.text) : '(Thought / attachment turn)'
          );
        }

        const card = h(
          'div',
          {
            className: `aispp-tn-card${isActive ? ' is-active' : ''}`,
            role: 'option',
            'aria-selected': String(isActive),
            dataset: { listIdx: String(listIdx) },
            onPointerenter: () => {
              if (this.activeIndex !== listIdx) {
                this.setActiveIndex(listIdx, false);
              }
            },
            onClick: () => this.jumpToListIndex(listIdx),
          },
          h(
            'div',
            { className: 'aispp-tn-card-top' },
            h(
              'div',
              { className: 'aispp-tn-card-meta' },
              h('span', { className: 'aispp-tn-idx' }, `#${turn.index + 1}`),
              h('span', { className: roleClass }, roleText),
              !turn.virtualized && turn.hasCode
                ? h('span', { className: 'aispp-tn-code-tag' }, '</>')
                : null,
              turn.timestamp ? h('span', { className: 'aispp-tn-time' }, turn.timestamp) : null
            ),
            h('div', { className: 'aispp-tn-card-actions' }, jumpBtn, copyBtn)
          ),
          previewNode
        );

        frag.appendChild(card);

        if (cp && !rawQuery && turn.index === cp.movedAtTurnCount - 1) {
          frag.appendChild(createMovedDivider(cp));
        }
      });
      this.listEl.appendChild(frag);
    }

    if (
      rawQuery.length > 0 &&
      !isPureTurnNumberJump(rawQuery) &&
      this.indexStatus.missingCount > 0
    ) {
      const missing = this.indexStatus.missingCount;
      const turnWord = missing === 1 ? 'turn' : 'turns';
      const nudgeBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm aispp-btn-primary aispp-tn-nudge-btn',
          dataset: { aisppTnAction: 'index-and-search' },
          disabled: this.indexing || this.exporting,
          onClick: () => void this.handleIndex(),
        },
        this.indexing ? 'Indexing…' : 'Index & search'
      );
      this.listEl.appendChild(
        h(
          'div',
          { className: 'aispp-tn-search-nudge', role: 'status' },
          h(
            'span',
            { className: 'aispp-tn-search-nudge-text' },
            `${missing} off-screen ${turnWord} not searched`
          ),
          nudgeBtn
        )
      );
    }
  }

  private setActiveIndex(nextIdx: number, scrollIntoView: boolean): void {
    const count = this.filteredResults.length;
    if (count === 0) return;
    const wrapped = ((nextIdx % count) + count) % count;
    this.activeIndex = wrapped;

    const cards = this.listEl.querySelectorAll<HTMLElement>('.aispp-tn-card');
    cards.forEach((card) => {
      const idx = Number(card.dataset.listIdx);
      const active = idx === wrapped;
      card.classList.toggle('is-active', active);
      card.setAttribute('aria-selected', String(active));
      if (active && scrollIntoView && typeof card.scrollIntoView === 'function') {
        card.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  private jumpToListIndex(listIdx: number): void {
    const turn = this.filteredResults[listIdx]?.turn;
    if (!turn) return;
    this.close({ restoreFocus: false });
    this.opts.jumpToTurn(turn.index);
  }

  private handleKeydown(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.setActiveIndex(this.activeIndex + 1, true);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.setActiveIndex(this.activeIndex - 1, true);
    } else if (e.key === 'Enter') {
      if (this.filteredResults.length > 0) {
        e.preventDefault();
        this.jumpToListIndex(this.activeIndex);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close({ restoreFocus: true });
    }
  }

  private setBusyControlsDisabled(disabled: boolean): void {
    this.downloadBtn.disabled = disabled;
    this.copyMdBtn.disabled = disabled;
    this.rescanBtn.disabled = disabled;
    this.indexActionBtn.disabled = disabled;
  }

  private async handleIndex(): Promise<void> {
    if (this.indexing || this.exporting) return;
    this.indexing = true;
    this.indexAbort = new AbortController();
    this.setBusyControlsDisabled(true);
    this.syncIndexBar();
    this.renderList();

    try {
      await this.opts.runIndex(
        (progress) => {
          this.syncIndexBar(progress);
        },
        this.indexAbort.signal
      );
    } finally {
      this.indexing = false;
      this.indexAbort = null;
      this.setBusyControlsDisabled(false);
      if (this.isOpen()) {
        this.refreshTurns();
      } else {
        this.syncCacheStatus();
        this.syncIndexBar();
      }
    }
  }

  private cancelIndex(): void {
    if (this.indexAbort) {
      this.indexAbort.abort();
      this.indexAbort = null;
    }
  }

  private async handleExport(mode: 'download' | 'copy' | 'rescan'): Promise<void> {
    if (this.exporting || this.indexing) return;
    this.exporting = true;
    this.exportAbort = new AbortController();
    this.setBusyControlsDisabled(true);
    this.clearStatusBanner();

    try {
      const result = await this.opts.runExport(
        mode,
        {
          includeThoughts: this.includeThoughtsEl.checked,
          includeTimestamps: this.includeTimestampsEl.checked,
          onlyAfterMoved: !this.onlyAfterMovedLabelEl.hidden && this.onlyAfterMovedEl.checked,
        },
        (progress) => {
          if (progress.pendingTotal > 0) {
            this.progressTextEl.textContent = formatHydrationProgressText(progress);
            this.progressRowEl.hidden = false;
          }
        },
        this.exportAbort.signal
      );

      if (result.status === 'success') {
        if (result.mode === 'copy') {
          this.flashButtonSuccess('copy');
        } else if (result.mode === 'download') {
          this.flashButtonSuccess('download');
        }
      }

      if (result.banner) {
        this.setStatusBanner(result.banner);
      }

      if (this.isOpen()) {
        this.refreshTurns();
      } else {
        this.syncCacheStatus();
        this.syncIndexBar();
      }
    } catch {
      this.setStatusBanner({
        tone: 'error',
        text: 'Export failed unexpectedly. Please try again.',
      });
    } finally {
      this.exporting = false;
      this.exportAbort = null;
      this.setBusyControlsDisabled(false);
      this.progressRowEl.hidden = true;
    }
  }

  private cancelExport(): void {
    if (this.exportAbort) {
      this.exportAbort.abort();
      this.exportAbort = null;
    }
  }
}
