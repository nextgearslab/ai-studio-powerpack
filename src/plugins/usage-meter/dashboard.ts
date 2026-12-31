import type { ToastOptions } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import {
  computeAnalytics,
  computeModelMeterDisplay,
  computeModelQuotaStateForDay,
  formatResumedCardSubtitle,
  newBucket,
  recomputeLearnedCapsFromLockouts,
  resolveCapForModel,
  RESUMED_AFTER_QUOTA_TOOLTIP,
} from './analytics';
import {
  buildLockoutMarkdownTable,
  downloadTextFile,
  exportDailyCsv,
  exportFullJsonBackup,
  exportTurnsCsv,
} from './exporter';
import {
  buildDayBreakdown,
  buildModelBreakdown,
  buildWeekBreakdown,
  type DrilldownModelRow,
} from './drilldown';
import {
  buildDayDrilldownMarkdown,
  buildUsageMarkdownReport,
  buildWeekDrilldownMarkdown,
  formatReportByteSize,
  REPORT_SCOPE_OPTIONS,
  type UsageReportScope,
} from './report-md';
import {
  buildTurnInspectorViewModel,
  isTurnInSameChat,
  normalizeInspectablePromptId,
  type TurnChatMetadata,
  type TurnInspectorViewModel,
} from './turn-inspector';
import { parseDrivePromptJson } from './parsers';
import {
  CORE_PRICING_MODELS,
  createEmptyMeterState,
  DEFAULT_PLAN_CAPS,
  getModelPricing,
  getModelRates,
  isDefaultModelRate,
  MODEL_PRICING_NOTES,
  normalizeModel,
  parseAndValidateMeterState,
  parseAndValidatePricingJson,
  serializePricingMapToJson,
} from './pricing';
import { fmtInt, fmtM, fmtUsd, getResetCountdown, weekdayLabelFromDayStr } from './timezone';
import { statusColorsForPct, type DashboardTab } from './hud';
import type {
  AnalyticsSnapshot,
  DebugWireEntry,
  MeterHookStats,
  PlanTier,
  ResolvedCap,
  TimezoneMode,
  TurnRecord,
  UsageMeterState,
} from './types';

export interface MutateStateOptions {
  allowOverwriteCorrupted?: boolean;
  immediateRender?: boolean;
}

export interface DashboardCallbacks {
  getState: () => UsageMeterState;
  getDebugLog: () => DebugWireEntry[];
  getHookStats: () => MeterHookStats;
  mutateState: (
    fn: (st: UsageMeterState) => void,
    opts?: MutateStateOptions
  ) => Promise<UsageMeterState>;
  recordManualLockout: (model: string) => void;
  syncPlanFromDom: (force: boolean) => PlanTier | null;
  getDomDiagnostics: () => {
    plan: PlanTier | null;
    model: string;
    tokens: number | null;
    chatId: string;
  };
  requestMainStats: () => void;
  toast: (msg: string, opts?: ToastOptions) => void;
  resolveTurnChatMetadata?: (promptId: string | null) => Promise<TurnChatMetadata>;
  openLineageMap?: (promptId: string, rootId?: string) => void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function createReportCopySvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'asum-btn-svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const rect = document.createElementNS(SVG_NS, 'rect');
  rect.setAttribute('x', '9');
  rect.setAttribute('y', '9');
  rect.setAttribute('width', '13');
  rect.setAttribute('height', '13');
  rect.setAttribute('rx', '2');
  rect.setAttribute('ry', '2');

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1');

  svg.append(rect, path);
  return svg;
}

function createReportDownloadSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'asum-btn-svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const tray = document.createElementNS(SVG_NS, 'path');
  tray.setAttribute('d', 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4');

  const arrow = document.createElementNS(SVG_NS, 'polyline');
  arrow.setAttribute('points', '7 10 12 15 17 10');

  const stem = document.createElementNS(SVG_NS, 'line');
  stem.setAttribute('x1', '12');
  stem.setAttribute('y1', '15');
  stem.setAttribute('x2', '12');
  stem.setAttribute('y2', '3');

  svg.append(tray, arrow, stem);
  return svg;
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
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function formatRateInput(val: number): string {
  if (!Number.isFinite(val) || val < 0) return '0.00';
  const rounded4 = Number(val.toFixed(4));
  const decimals = String(rounded4).split('.')[1]?.length ?? 0;
  return decimals > 2 ? String(rounded4) : rounded4.toFixed(2);
}

function formatRateCompact(val: number): string {
  if (!Number.isFinite(val) || val < 0) return '0';
  return String(Number(val.toFixed(4)));
}

const INITIAL_DRILLDOWN_TURN_LIMIT = 30;
const INITIAL_MODEL_DAYS_LIMIT = 10;

interface RegisteredTurnTableView {
  tbody: HTMLTableSectionElement;
  turns: TurnRecord[];
  chipSlot: HTMLSpanElement | null;
}

export class UsageMeterDashboard {
  private readonly cb: DashboardCallbacks;
  private dialogEl: HTMLDialogElement | null = null;
  private activeTab: DashboardTab = 'live';
  private lastRenderedTab: DashboardTab | null = null;
  private pricingJsonOpen = false;
  private pricingJsonDraft: string | null = null;
  private pricingJsonError: string | null = null;
  private pricingJsonStatus: string | null = null;

  private highlightedChatKey: string | null = null;
  private inspectedTurnId: string | null = null;
  private popoverEl: HTMLDivElement | null = null;
  private popoverAnchorEl: HTMLElement | null = null;
  private popoverCleanup: (() => void) | null = null;
  private inspectorRequestSeq = 0;
  private turnTableViews: RegisteredTurnTableView[] = [];
  private currentContentScrollEl: HTMLElement | null = null;
  private reportScope: UsageReportScope = 'all';
  private feedbackTimers = new Set<number>();

  private expandedDays = new Set<string>();
  private expandedDayTurns = new Set<string>();
  private dayModelFilter = new Map<string, string>();
  private dayShowAllTurns = new Set<string>();
  private expandedWeeks = new Set<string>();
  private expandedModels = new Set<string>();
  private expandedModelShowAllDays = new Set<string>();
  private expandedModelTurns = new Set<string>();
  private modelShowAllTurns = new Set<string>();
  private dailyRowElements = new Map<string, HTMLTableRowElement>();
  private dailyExpandActions = new Map<string, () => void>();

  constructor(cb: DashboardCallbacks) {
    this.cb = cb;
  }

  getDialog(): HTMLDialogElement {
    if (!this.dialogEl) {
      const dlg = h('dialog', {
        className: 'aispp-dialog asum-modal-dialog',
        'aria-labelledby': 'asum-modal-title',
        closedby: 'any',
      });

      if (!('closedBy' in HTMLDialogElement.prototype)) {
        let pressedOutside = false;
        const isOutside = (e: PointerEvent) => {
          const r = dlg.getBoundingClientRect();
          return (
            e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
          );
        };
        dlg.addEventListener('pointerdown', (e) => {
          pressedOutside = isOutside(e);
        });
        dlg.addEventListener('pointerup', (e) => {
          if (pressedOutside && isOutside(e)) dlg.close();
        });
      }

      dlg.addEventListener('cancel', (e) => {
        if (this.popoverEl) {
          e.preventDefault();
          this.closeTurnInspector();
        }
      });

      this.dialogEl = dlg;
    }
    return this.dialogEl;
  }

  isOpen(): boolean {
    return Boolean(this.dialogEl?.open);
  }

  getActiveTab(): DashboardTab {
    return this.activeTab;
  }

  open(tab: DashboardTab = 'live'): void {
    this.activeTab = tab;
    const dlg = this.getDialog();
    if (tab === 'tools') this.cb.requestMainStats();
    this.render();
    if (!dlg.open) {
      dlg.showModal();
    }
  }

  close(): void {
    this.clearFeedbackTimers();
    this.closeTurnInspector();
    this.highlightedChatKey = null;
    this.pricingJsonOpen = false;
    this.pricingJsonDraft = null;
    this.pricingJsonError = null;
    this.pricingJsonStatus = null;
    this.expandedDays.clear();
    this.expandedDayTurns.clear();
    this.dayModelFilter.clear();
    this.dayShowAllTurns.clear();
    this.expandedWeeks.clear();
    this.expandedModels.clear();
    this.expandedModelShowAllDays.clear();
    this.expandedModelTurns.clear();
    this.modelShowAllTurns.clear();
    this.dailyRowElements.clear();
    this.dailyExpandActions.clear();
    this.lastRenderedTab = null;
    if (this.dialogEl?.open) {
      this.dialogEl.close();
    }
  }

  private clearFeedbackTimers(): void {
    for (const id of this.feedbackTimers) {
      window.clearTimeout(id);
    }
    this.feedbackTimers.clear();
  }

  private flashButtonFeedback(
    btn: HTMLButtonElement,
    successText: string,
    restoreContent: () => void,
    durationMs = 2500
  ): void {
    const prevTimer = Number(btn.dataset.feedbackTimerId || 0);
    if (prevTimer) {
      window.clearTimeout(prevTimer);
      this.feedbackTimers.delete(prevTimer);
    }
    clearChildren(btn);
    btn.appendChild(document.createTextNode(successText));
    btn.classList.add('asum-btn-success');

    const timerId = window.setTimeout(() => {
      this.feedbackTimers.delete(timerId);
      delete btn.dataset.feedbackTimerId;
      if (!btn.isConnected) return;
      btn.classList.remove('asum-btn-success');
      clearChildren(btn);
      restoreContent();
    }, durationMs);
    btn.dataset.feedbackTimerId = String(timerId);
    this.feedbackTimers.add(timerId);
  }

  private buildReportControls(downloadLabel: string): HTMLElement {
    const scopeSelect = h(
      'select',
      {
        className: 'asum-select',
        'aria-label': 'Usage report scope',
        'data-asum-report-scope': '1',
        value: this.reportScope,
        onChange: (e: Event) => {
          this.reportScope = (e.target as HTMLSelectElement).value as UsageReportScope;
        },
      },
      REPORT_SCOPE_OPTIONS.map((opt) =>
        h('option', { value: opt.value, selected: this.reportScope === opt.value }, opt.label)
      )
    );

    const copyBtn = h('button', {
      type: 'button',
      className: 'asum-btn asum-btn-primary',
      'data-asum-copy-report': '1',
      title: 'Copy clean, PII-free Markdown usage report to clipboard',
    });
    const setCopyDefault = () => {
      copyBtn.append(createReportCopySvg(), document.createTextNode('Copy AI Report (.md)'));
    };
    setCopyDefault();

    copyBtn.addEventListener('click', () => {
      const report = buildUsageMarkdownReport({
        state: this.cb.getState(),
        scope: this.reportScope,
      });
      const statsSummary = `${report.stats.days} ${report.stats.days === 1 ? 'day' : 'days'} · ${fmtInt(report.stats.turns)} ${report.stats.turns === 1 ? 'turn' : 'turns'} (${formatReportByteSize(report.markdown)})`;
      void copyTextToClipboard(report.markdown).then((ok) => {
        if (ok) {
          this.flashButtonFeedback(copyBtn, '✓ Copied!', setCopyDefault);
          this.cb.toast(`Copied AI Report (.md) · ${statsSummary}`, {
            level: 'info',
            durationMs: 3500,
          });
        } else {
          this.cb.toast('Clipboard copy unavailable — use Download .md instead.', {
            level: 'warn',
            durationMs: 4000,
          });
        }
      });
    });

    const downloadBtn = h('button', {
      type: 'button',
      className: 'asum-btn',
      'data-asum-download-report': '1',
      title: 'Download clean, PII-free Markdown usage report (.md)',
    });
    const setDownloadDefault = () => {
      downloadBtn.append(createReportDownloadSvg(), document.createTextNode(downloadLabel));
    };
    setDownloadDefault();

    downloadBtn.addEventListener('click', () => {
      const report = buildUsageMarkdownReport({
        state: this.cb.getState(),
        scope: this.reportScope,
      });
      const statsSummary = `${report.stats.days} ${report.stats.days === 1 ? 'day' : 'days'} · ${fmtInt(report.stats.turns)} ${report.stats.turns === 1 ? 'turn' : 'turns'} (${formatReportByteSize(report.markdown)})`;
      downloadTextFile(report.filename, report.markdown, 'text/markdown;charset=utf-8');
      this.flashButtonFeedback(downloadBtn, '✓ Downloaded!', setDownloadDefault);
      this.cb.toast(`Downloaded ${report.filename} · ${statsSummary}`, {
        level: 'info',
        durationMs: 3500,
      });
    });

    return h('div', { className: 'asum-report-controls' }, scopeSelect, copyBtn, downloadBtn);
  }

  private closeTurnInspector(): void {
    this.inspectorRequestSeq++;
    this.popoverCleanup?.();
    this.popoverCleanup = null;
    if (this.popoverAnchorEl) {
      this.popoverAnchorEl.setAttribute('aria-expanded', 'false');
    }
    this.popoverEl?.remove();
    this.popoverEl = null;
    this.popoverAnchorEl = null;
    this.inspectedTurnId = null;
  }

  private positionTurnInspector(): void {
    const pop = this.popoverEl;
    const anchor = this.popoverAnchorEl;
    if (!pop || !anchor) return;
    if (!anchor.isConnected) {
      this.closeTurnInspector();
      return;
    }

    const margin = 12;
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const anchorRect = anchor.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const popW = popRect.width || Math.min(328, vw - margin * 2);
    const popH = popRect.height || 260;

    let left = anchorRect.right - popW;
    if (left < margin) left = margin;
    if (left + popW > vw - margin) left = Math.max(margin, vw - margin - popW);

    let top = anchorRect.bottom + 6;
    if (top + popH > vh - margin) {
      const aboveTop = anchorRect.top - popH - 6;
      top = aboveTop >= margin ? aboveTop : Math.max(margin, vh - margin - popH);
    }

    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  private syncTurnHighlightDom(): void {
    this.turnTableViews = this.turnTableViews.filter((view) => view.tbody.isConnected);
    const activeKey = this.highlightedChatKey;
    let totalMatchedCount = 0;
    const perViewMatches = new Map<RegisteredTurnTableView, number>();

    for (const view of this.turnTableViews) {
      let matchedCount = 0;
      const rows = Array.from(view.tbody.querySelectorAll<HTMLTableRowElement>('tr[data-turn-id]'));
      for (const row of rows) {
        const turnId = row.dataset.turnId;
        const turn = view.turns.find((t) => t.id === turnId);
        const matched = Boolean(activeKey && turn && isTurnInSameChat(turn, activeKey));
        row.classList.toggle('asum-row-highlighted', matched);
        if (matched) matchedCount++;
      }
      perViewMatches.set(view, matchedCount);
      totalMatchedCount += matchedCount;
    }

    if (activeKey && totalMatchedCount === 0) {
      this.highlightedChatKey = null;
    }

    for (const view of this.turnTableViews) {
      const slot = view.chipSlot;
      if (!slot) continue;
      clearChildren(slot);
      const matchedCount = perViewMatches.get(view) ?? 0;
      if (this.highlightedChatKey && matchedCount > 0) {
        const label =
          matchedCount === 1
            ? 'Highlighting 1 chat turn'
            : `Highlighting ${matchedCount} chat turns`;
        slot.appendChild(
          h(
            'button',
            {
              type: 'button',
              className: 'asum-highlight-chip',
              title: 'Clear chat turn highlight',
              onClick: () => {
                this.highlightedChatKey = null;
                this.syncTurnHighlightDom();
                this.syncPopoverHighlightButton();
              },
            },
            h('span', {}, label),
            h('span', { 'aria-hidden': 'true' }, '✕')
          )
        );
      }
    }
  }

  private syncPopoverHighlightButton(): void {
    if (!this.popoverEl) return;
    const btn = this.popoverEl.querySelector<HTMLButtonElement>('[data-asum-highlight-toggle]');
    if (!btn) return;
    const key = btn.dataset.chatMatchKey || '';
    const isHighlighted = Boolean(key && this.highlightedChatKey === key);
    btn.textContent = isHighlighted ? 'Clear highlight' : "Highlight chat's turns";
    btn.classList.toggle('asum-btn-primary', isHighlighted);
    btn.setAttribute('aria-pressed', String(isHighlighted));
  }

  private buildStatusBadge(turn: Pick<TurnRecord, 'status' | 'note'>): HTMLElement {
    return turn.status === 'rate_limited'
      ? h('span', { className: 'asum-badge asum-badge-red' }, turn.note || 'limit')
      : turn.status === 'safety_block'
        ? h('span', { className: 'asum-badge asum-badge-amber' }, 'safety')
        : turn.status === 'canceled'
          ? h('span', { className: 'asum-badge asum-badge-slate' }, 'canceled')
          : turn.status === 'crash_5xx'
            ? h('span', { className: 'asum-badge asum-badge-red' }, turn.note || '5xx')
            : h('span', { className: 'asum-badge asum-badge-green' }, 'ok');
  }

  private renderTurnInspectorContent(
    pop: HTMLDivElement,
    vm: TurnInspectorViewModel,
    contextScopeLabel = 'today'
  ): void {
    clearChildren(pop);

    const isHighlighted = Boolean(this.highlightedChatKey === vm.chatMatchKey);
    const turnCountLabel =
      contextScopeLabel === 'today'
        ? vm.todayTurnsInChat === 1
          ? '1 turn today in this chat'
          : `${vm.todayTurnsInChat} turns today in this chat`
        : vm.todayTurnsInChat === 1
          ? `1 turn (${contextScopeLabel}) in this chat`
          : `${vm.todayTurnsInChat} turns (${contextScopeLabel}) in this chat`;

    const actionsRow = h('div', { className: 'asum-turn-pop-actions' });
    if (vm.hasChatLink && vm.chatUrl) {
      actionsRow.appendChild(
        h(
          'a',
          {
            href: vm.chatUrl,
            className: 'asum-btn asum-btn-sm asum-btn-primary',
            title: 'Open chat in AI Studio (Ctrl/Middle-click for new tab)',
          },
          'Open Chat ↗'
        )
      );
    }
    if (vm.hasChatLink && vm.promptId && vm.inLineage && this.cb.openLineageMap) {
      const targetPromptId = vm.promptId;
      const targetRootId = vm.lineageRootId;
      actionsRow.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: 'asum-btn asum-btn-sm',
            onClick: () => {
              this.close();
              this.cb.openLineageMap?.(targetPromptId, targetRootId);
            },
          },
          '🗺 Open in Lineage Map'
        )
      );
    }

    pop.append(
      h(
        'div',
        { className: 'asum-turn-pop-head' },
        h(
          'div',
          {
            className: `asum-turn-pop-title ${vm.hasChatLink ? '' : 'is-muted'}`,
            title: vm.displayTitle,
          },
          vm.displayTitle
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'asum-icon-btn',
            'aria-label': 'Close turn inspector',
            onClick: () => this.closeTurnInspector(),
          },
          '✕'
        )
      ),
      h(
        'div',
        { className: 'asum-turn-pop-meta' },
        h(
          'div',
          { className: 'asum-turn-pop-row' },
          h('span', { className: 'asum-turn-pop-label' }, 'Timestamp'),
          h('span', { className: 'asum-turn-pop-val asum-mono' }, vm.timestampText)
        ),
        h(
          'div',
          { className: 'asum-turn-pop-row' },
          h('span', { className: 'asum-turn-pop-label' }, 'Model'),
          h('span', { className: 'asum-turn-pop-val asum-mono' }, vm.model)
        ),
        h(
          'div',
          { className: 'asum-turn-pop-row' },
          h('span', { className: 'asum-turn-pop-label' }, 'Est. API Cost'),
          h(
            'span',
            { className: 'asum-turn-pop-val asum-mono' },
            `${fmtUsd(vm.costUncachedUsd)} (~75% cache: ${fmtUsd(vm.costCached75Usd)})`
          )
        ),
        h(
          'div',
          { className: 'asum-turn-pop-row' },
          h('span', { className: 'asum-turn-pop-label' }, 'Status / Source'),
          h(
            'span',
            { className: 'asum-turn-pop-val asum-flex', style: { gap: '4px', justifyContent: 'flex-end' } },
            this.buildStatusBadge({ status: vm.status, note: vm.note }),
            h('span', { className: 'asum-muted asum-mono' }, vm.source)
          )
        )
      ),
      h(
        'div',
        { className: 'asum-turn-pop-tokens asum-mono' },
        h(
          'div',
          { className: 'asum-turn-pop-row' },
          h('span', { className: 'asum-muted' }, 'In / Out / Think'),
          h(
            'span',
            {},
            `${fmtInt(vm.inTok)} / ${fmtInt(vm.outTok)} / ${fmtInt(vm.thinkTok)}`
          )
        ),
        h(
          'div',
          { className: 'asum-turn-pop-row' },
          h('span', { className: 'asum-muted' }, 'Raw / 5x Weighted'),
          h('span', {}, `${fmtInt(vm.rawTok)} / ${fmtInt(vm.w5Tok)}`)
        )
      ),
      h(
        'div',
        { className: 'asum-turn-pop-context' },
        h('span', { className: 'asum-muted' }, turnCountLabel),
        h(
          'button',
          {
            type: 'button',
            className: `asum-btn asum-btn-sm ${isHighlighted ? 'asum-btn-primary' : ''}`,
            'data-asum-highlight-toggle': '1',
            'data-chat-match-key': vm.chatMatchKey,
            'aria-pressed': String(isHighlighted),
            onClick: () => {
              this.highlightedChatKey =
                this.highlightedChatKey === vm.chatMatchKey ? null : vm.chatMatchKey;
              this.syncTurnHighlightDom();
              this.syncPopoverHighlightButton();
            },
          },
          isHighlighted ? 'Clear highlight' : "Highlight chat's turns"
        )
      )
    );
    if (actionsRow.childElementCount > 0) {
      pop.appendChild(actionsRow);
    }
  }

  private toggleTurnInspector(
    turn: TurnRecord,
    contextTurns: readonly TurnRecord[],
    customPricing: UsageMeterState['settings']['customPricing'],
    anchorBtn: HTMLButtonElement,
    contextScopeLabel = 'today'
  ): void {
    if (this.inspectedTurnId === turn.id && this.popoverEl) {
      this.closeTurnInspector();
      return;
    }

    this.closeTurnInspector();
    if (!this.dialogEl) return;

    const reqSeq = ++this.inspectorRequestSeq;
    const promptId = normalizeInspectablePromptId(turn.promptId);
    const pop = h('div', {
      className: 'asum-turn-popover',
      role: 'dialog',
      'aria-label': 'Turn Inspector',
    });

    this.inspectedTurnId = turn.id;
    this.popoverAnchorEl = anchorBtn;
    this.popoverEl = pop;
    anchorBtn.setAttribute('aria-expanded', 'true');

    // Render immediate synchronous view while on-demand metadata resolves
    const initialVm = buildTurnInspectorViewModel(
      turn,
      contextTurns,
      { promptId, title: null, inLineage: false },
      customPricing
    );
    this.renderTurnInspectorContent(pop, initialVm, contextScopeLabel);
    this.dialogEl.appendChild(pop);
    this.positionTurnInspector();

    const onPointerDown = (e: Event) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
      if (
        (this.popoverEl && path.includes(this.popoverEl)) ||
        (this.popoverAnchorEl && path.includes(this.popoverAnchorEl))
      ) {
        return;
      }
      this.closeTurnInspector();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.popoverEl) {
        e.preventDefault();
        e.stopPropagation();
        this.closeTurnInspector();
      }
    };
    const onReposition = () => {
      this.positionTurnInspector();
    };

    const scrollEl = this.currentContentScrollEl;
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onReposition);
    scrollEl?.addEventListener('scroll', onReposition, { passive: true });

    this.popoverCleanup = () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onReposition);
      scrollEl?.removeEventListener('scroll', onReposition);
    };

    if (promptId && this.cb.resolveTurnChatMetadata) {
      void this.cb
        .resolveTurnChatMetadata(promptId)
        .then((meta) => {
          if (reqSeq !== this.inspectorRequestSeq || this.popoverEl !== pop) return;
          const resolvedVm = buildTurnInspectorViewModel(
            turn,
            contextTurns,
            meta,
            customPricing
          );
          this.renderTurnInspectorContent(pop, resolvedVm, contextScopeLabel);
          this.positionTurnInspector();
        })
        .catch(() => {
          // Keep fallback Chat <short-id> view cleanly on lookup failure
        });
    }
  }

  private buildAnonymousTurnTable(opts: {
    visibleTurns: TurnRecord[];
    contextTurns: readonly TurnRecord[];
    customPricing: UsageMeterState['settings']['customPricing'];
    chipSlot: HTMLSpanElement | null;
    includeDateInTime?: boolean;
    contextScopeLabel?: string;
    nested?: boolean;
  }): HTMLTableElement {
    const {
      visibleTurns,
      contextTurns,
      customPricing,
      chipSlot,
      includeDateInTime = false,
      contextScopeLabel = 'today',
      nested = false,
    } = opts;

    const tbody = h(
      'tbody',
      {},
      visibleTurns.map((t) => {
        const raw = (t.inTok || 0) + (t.outTok || 0) + (t.thinkTok || 0);
        const timePart = new Date(t.ts).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        const timeStr = includeDateInTime && t.pstDay ? `${t.pstDay} ${timePart}` : timePart;
        const stBadge = this.buildStatusBadge(t);
        const inspectBtn = h(
          'button',
          {
            type: 'button',
            className: 'asum-icon-btn asum-inspect-btn',
            title: 'Inspect turn / jump to chat',
            'aria-label': 'Inspect turn / jump to chat',
            'aria-expanded': 'false',
            onClick: (e: Event) => {
              e.stopPropagation();
              this.toggleTurnInspector(t, contextTurns, customPricing, inspectBtn, contextScopeLabel);
            },
          },
          '⋯'
        );
        const isHighlighted = Boolean(
          this.highlightedChatKey && isTurnInSameChat(t, this.highlightedChatKey)
        );
        return h(
          'tr',
          {
            className: isHighlighted ? 'asum-row-highlighted' : '',
            'data-turn-id': t.id,
          },
          h('td', { className: 'asum-mono asum-muted' }, timeStr),
          h('td', {}, t.model),
          h('td', { className: 'asum-num asum-mono' }, fmtInt(t.inTok)),
          h('td', { className: 'asum-num asum-mono' }, fmtInt(t.outTok)),
          h('td', { className: 'asum-num asum-mono' }, fmtInt(t.thinkTok)),
          h('td', { className: 'asum-num asum-mono' }, fmtInt(raw)),
          h(
            'td',
            {},
            h(
              'div',
              { className: 'asum-flex', style: { gap: '4px' } },
              stBadge,
              h('span', { className: 'asum-muted' }, t.source)
            )
          ),
          h(
            'td',
            {},
            h(
              'div',
              { className: 'asum-row-actions' },
              inspectBtn,
              h(
                'button',
                {
                  type: 'button',
                  className: 'asum-icon-btn',
                  title: 'Delete turn',
                  onClick: (e: Event) => {
                    e.stopPropagation();
                    if (this.inspectedTurnId === t.id) {
                      this.closeTurnInspector();
                    }
                    void this.cb.mutateState(
                      (st) => {
                        st.turns = st.turns.filter((x) => x.id !== t.id);
                      },
                      { immediateRender: true }
                    );
                  },
                },
                '🗑'
              )
            )
          )
        );
      })
    );

    const table = h(
      'table',
      { className: nested ? 'asum-table asum-nested-table' : 'asum-table' },
      h(
        'thead',
        {},
        h(
          'tr',
          {},
          h('th', {}, 'Time'),
          h('th', {}, 'Model'),
          h('th', { className: 'asum-num' }, 'Input'),
          h('th', { className: 'asum-num' }, 'Out'),
          h('th', { className: 'asum-num' }, 'Think'),
          h('th', { className: 'asum-num' }, 'Raw'),
          h('th', {}, 'Status / Src'),
          h('th', {}, '')
        )
      ),
      tbody
    );

    this.turnTableViews = this.turnTableViews.filter((v) => v.tbody.isConnected);
    this.turnTableViews.push({ tbody, turns: visibleTurns, chipSlot });
    return table;
  }

  private buildModelShareBars(models: DrilldownModelRow[]): HTMLElement {
    if (models.length === 0) {
      return h('div', { className: 'asum-muted' }, 'No counted model usage recorded in this range.');
    }
    return h(
      'div',
      { className: 'asum-drill-models' },
      models.map((m, idx) => {
        const barWidth = Math.min(100, Math.max(m.sharePct, m.rawTokens > 0 ? 1.5 : 0));
        const fillVariant = `asum-drill-bar-fill-${idx % 4}`;
        return h(
          'div',
          { className: 'asum-drill-model-row', 'data-drill-model': m.model },
          h(
            'div',
            { className: 'asum-drill-model-head' },
            h(
              'div',
              { className: 'asum-drill-model-left' },
              h('span', { className: 'asum-mono asum-drill-model-name' }, m.model),
              h('span', { className: 'asum-badge asum-badge-slate asum-mono' }, `${m.sharePct.toFixed(1)}%`)
            ),
            h(
              'div',
              { className: 'asum-drill-model-meta asum-mono asum-muted' },
              `${fmtM(m.rawTokens)} · ${m.turns} ${m.turns === 1 ? 'turn' : 'turns'} · ${m.chats} ${m.chats === 1 ? 'chat' : 'chats'} · NoC ${fmtUsd(m.apiNoCache)} · 75%C ${fmtUsd(m.apiCached75)}`
            )
          ),
          h(
            'div',
            { className: 'asum-drill-bar-track' },
            h('div', {
              className: `asum-drill-bar-fill ${fillVariant}`,
              style: { width: `${barWidth.toFixed(1)}%` },
            })
          )
        );
      })
    );
  }

  render(): void {
    if (!this.dialogEl) return;
    const prevScrollTop =
      this.lastRenderedTab === this.activeTab ? (this.currentContentScrollEl?.scrollTop ?? 0) : 0;

    this.clearFeedbackTimers();
    this.closeTurnInspector();
    this.turnTableViews = [];
    this.dailyRowElements.clear();
    this.dailyExpandActions.clear();
    this.currentContentScrollEl = null;

    const state = this.cb.getState();
    const an = computeAnalytics(state);
    const settings = state.settings;

    clearChildren(this.dialogEl);

    const header = h(
      'div',
      { className: 'asum-m-header' },
      h(
        'h1',
        { id: 'asum-modal-title', className: 'asum-m-title' },
        h('span', {}, 'AI Studio Usage Meter'),
        h(
          'span',
          { className: 'asum-badge' },
          `${settings.plan} • ${an.today} ${an.reset.isWeekend ? 'Wkend' : 'Wkday'}`
        ),
        h('span', { className: 'asum-muted asum-mono' }, `Resets in ${an.reset.text} (Pacific)`)
      ),
      h(
        'div',
        { className: 'asum-flex' },
        h(
          'button',
          {
            type: 'button',
            className: 'asum-btn asum-btn-sm',
            onClick: () => {
              void this.cb.mutateState((st) => {
                st.settings.primaryMetric = st.settings.primaryMetric === 'raw' ? 'w5' : 'raw';
              });
            },
          },
          settings.primaryMetric === 'raw'
            ? 'Bar: Raw Total (Switch to 5x)'
            : 'Bar: 5x Weighted (Switch to Raw)'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'asum-icon-btn',
            style: { fontSize: '18px' },
            'aria-label': 'Close Usage Meter',
            autofocus: true,
            onClick: () => this.close(),
          },
          '✕'
        )
      )
    );

    const tabDefs: Array<[DashboardTab, string]> = [
      ['live', 'Live Today Meter'],
      ['caps', `Learned Caps & Lockouts (${state.lockouts.filter((x) => !x.ignored).length})`],
      ['history', 'History & Billing Audit'],
      ['tools', 'Import / Export & Debug'],
      ['settings', 'Settings'],
    ];

    const tabsBar = h(
      'div',
      { className: 'asum-tabs', role: 'tablist' },
      tabDefs.map(([id, label]) =>
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            'aria-selected': String(this.activeTab === id),
            className: `asum-tab ${this.activeTab === id ? 'active' : ''}`,
            onClick: () => {
              this.activeTab = id;
              if (id === 'tools') this.cb.requestMainStats();
              this.render();
            },
          },
          label
        )
      )
    );

    const content = h('div', { className: 'asum-m-content' });
    this.currentContentScrollEl = content;
    if (this.activeTab === 'live') this.renderTabLive(content, state, an);
    else if (this.activeTab === 'caps') this.renderTabCaps(content, state, an);
    else if (this.activeTab === 'history') this.renderTabHistory(content, state, an);
    else if (this.activeTab === 'tools') this.renderTabTools(content, state, an);
    else this.renderTabSettings(content, state);

    this.dialogEl.append(header, tabsBar, content);
    this.lastRenderedTab = this.activeTab;
    if (prevScrollTop > 0) {
      content.scrollTop = prevScrollTop;
    }
    this.syncTurnHighlightDom();
  }

  private renderTabLive(
    container: HTMLElement,
    state: UsageMeterState,
    an: AnalyticsSnapshot
  ): void {
    const settings = state.settings;
    const useW5 = settings.primaryMetric === 'w5';
    const modelSet = new Set<string>([
      ...Object.keys(an.todayByModel),
      ...an.lockedToday,
    ]);
    const models = Array.from(modelSet).sort(
      (a, b) => (an.todayByModel[b]?.rawTok ?? 0) - (an.todayByModel[a]?.rawTok ?? 0)
    );

    container.appendChild(
      h(
        'div',
        { className: 'asum-grid-4' },
        h(
          'div',
          { className: 'asum-stat-box' },
          h('div', { className: 'asum-stat-label' }, 'Today Combined Raw'),
          h('div', { className: 'asum-stat-val asum-mono' }, fmtM(an.todayCombined.rawTok)),
          h(
            'div',
            { className: 'asum-muted asum-mono' },
            `5x Weighted: ${fmtM(an.todayCombined.w5Tok)}`
          )
        ),
        h(
          'div',
          { className: 'asum-stat-box' },
          h('div', { className: 'asum-stat-label' }, 'Today Token Split'),
          h('div', { className: 'asum-stat-val asum-mono' }, `${fmtM(an.todayCombined.inTok)} in`),
          h(
            'div',
            { className: 'asum-muted asum-mono' },
            `${fmtM(an.todayCombined.outTok)} out + ${fmtM(an.todayCombined.thinkTok)} think`
          )
        ),
        h(
          'div',
          { className: 'asum-stat-box' },
          h('div', { className: 'asum-stat-label' }, 'Activity Today'),
          h('div', { className: 'asum-stat-val asum-mono' }, `${an.todayCombined.turns} turns`),
          h(
            'div',
            { className: 'asum-muted' },
            `${an.todayCombined.chats.size} chats • ${an.todayCombined.safetyBlocks} safety • ${an.todayCombined.canceledCount} canceled • ${an.todayCombined.crashes} 5xx`
          )
        ),
        h(
          'div',
          { className: 'asum-stat-box' },
          h('div', { className: 'asum-stat-label' }, 'Est. API Value Today'),
          h('div', { className: 'asum-stat-val asum-mono' }, fmtUsd(an.todayCombined.costUncached)),
          h(
            'div',
            { className: 'asum-muted asum-mono' },
            `~75% cache: ${fmtUsd(an.todayCombined.costCached75)}`
          )
        )
      )
    );

    const metersCard = h(
      'div',
      { className: 'asum-card' },
      h(
        'div',
        { className: 'asum-card-title' },
        h('span', {}, `Per-Model Daily Usage (${an.today} Pacific • Separate Caps)`),
        h('span', { className: 'asum-muted' }, `Showing ${useW5 ? '5x Weighted' : 'Raw Total'} bars`)
      )
    );

    if (models.length === 0) {
      metersCard.appendChild(
        h(
          'div',
          { className: 'asum-muted', style: { padding: '12px 0' } },
          '0.0% used across all models so far today. Send a prompt in AI Studio and it will appear here automatically with per-turn model tracking.'
        )
      );
    } else {
      for (const m of models) {
        const s = an.todayByModel[m] ?? newBucket();
        const cap = resolveCapForModel(state, settings.plan, m, an.reset.isWeekend);
        const quotaState =
          an.todayQuotaStateByModel[m] ?? computeModelQuotaStateForDay(state, m, an.today);
        const lockStatus = quotaState.status;
        const isLocked = lockStatus === 'locked';
        const isResumed = lockStatus === 'resumed';
        const hasActiveLock = isLocked || isResumed;
        const meter = computeModelMeterDisplay(s, cap, settings.primaryMetric, lockStatus);
        const colors = statusColorsForPct(meter.displayPct, lockStatus);

        const capBadgeClass = cap.source.startsWith('Learned')
          ? 'asum-badge asum-badge-green'
          : cap.source === 'Custom'
            ? 'asum-badge asum-badge-amber'
            : 'asum-badge';

        const subtextLeft = isLocked
          ? useW5
            ? `Locked at ${fmtM(s.w5Tok)} 5x (est. avg ${fmtM(cap.weighted)}) • 0 left until reset`
            : `Locked at ${fmtM(s.rawTok)} raw (est. avg ${fmtM(cap.raw)}) • 0 left until reset`
          : isResumed
            ? formatResumedCardSubtitle(quotaState, s.rawTok)
            : `Raw: ${fmtM(s.rawTok)} / ${fmtM(cap.raw)} (${meter.rawPct.toFixed(1)}%) • ~${fmtM(meter.remRaw)} left`;

        const subtextRight = isLocked
          ? useW5
            ? `Raw: ${fmtM(s.rawTok)} (est. avg ${fmtM(cap.raw)})`
            : `5x: ${fmtM(s.w5Tok)} (est. avg ${fmtM(cap.weighted)})`
          : isResumed
            ? `5x: ${fmtM(s.w5Tok)} (est. avg ${fmtM(cap.weighted)})`
            : `5x: ${fmtM(s.w5Tok)} / ${fmtM(cap.weighted)} (${meter.w5Pct.toFixed(1)}%)`;

        const cardStateClass = isLocked ? 'locked' : isResumed ? 'resumed' : '';

        metersCard.appendChild(
          h(
            'div',
            { className: `asum-meter-item ${cardStateClass}`.trim() },
            h(
              'div',
              { className: 'asum-flex', style: { justifyContent: 'space-between', marginBottom: '4px' } },
              h(
                'div',
                { className: 'asum-flex' },
                h('strong', { style: { fontSize: '13.5px' } }, (isLocked ? '🔒 ' : isResumed ? '⚡ ' : '') + m),
                h('span', { className: capBadgeClass }, cap.source),
                isLocked
                  ? h('span', { className: 'asum-badge asum-badge-red' }, 'LOCKED TODAY')
                  : isResumed
                    ? h(
                        'span',
                        {
                          className: 'asum-badge asum-badge-amber',
                          title: RESUMED_AFTER_QUOTA_TOOLTIP,
                        },
                        'RESUMED AFTER QUOTA'
                      )
                    : null
              ),
              h(
                'div',
                { className: 'asum-flex' },
                h(
                  'span',
                  {
                    className: 'asum-mono',
                    style: isLocked
                      ? { fontWeight: '600', fontSize: '13px', color: '#f28b82' }
                      : isResumed
                        ? { fontWeight: '600', fontSize: '13px', color: '#fdd663' }
                        : { fontWeight: '600', fontSize: '13px' },
                  },
                  isLocked ? '100% · LOCKED' : isResumed ? 'RESUMED' : `${meter.displayPct.toFixed(1)}%`
                ),
                hasActiveLock
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: `asum-btn asum-btn-sm ${isResumed ? 'asum-btn-amber' : 'asum-btn-danger'}`,
                        title:
                          "Remove today's lockout entry for this model and recalculate its learned cap",
                        onClick: () => this.clearLockoutForToday(m, an.today),
                      },
                      'Clear Lock'
                    )
                  : null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'asum-btn asum-btn-sm',
                    title: "Snapshot current usage as today's learned daily lockout cap for this model",
                    onClick: () => this.cb.recordManualLockout(m),
                  },
                  '🔒 Hit Limit Now'
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'asum-btn asum-btn-sm',
                    onClick: () => this.promptEditModelCap(settings.plan, m, cap),
                  },
                  'Edit Cap'
                )
              )
            ),
            h(
              'div',
              { className: 'asum-bar-track', style: { height: '9px' } },
              h('div', {
                className: `asum-bar-fill ${colors.fill}`,
                style: { width: `${meter.barWidthPct}%` },
              })
            ),
            h(
              'div',
              {
                className: 'asum-flex asum-muted asum-mono',
                style: { justifyContent: 'space-between', marginTop: '4px' },
              },
              h('span', {}, subtextLeft),
              h('span', {}, subtextRight)
            ),
            h(
              'div',
              {
                className: 'asum-flex asum-muted asum-mono',
                style: { justifyContent: 'space-between', marginTop: '2px' },
              },
              h(
                'span',
                {},
                `In: ${fmtInt(s.inTok)} | Out: ${fmtInt(s.outTok)} | Think: ${fmtInt(s.thinkTok)}`
              ),
              h('span', {}, `${s.turns} turns • ${s.chats.size} chats • API ${fmtUsd(s.costUncached)}`)
            )
          )
        );
      }
    }
    container.appendChild(metersCard);

    const highlightChipSlot = h('span', { className: 'asum-flex', style: { gap: '6px' } });

    const turnsCard = h(
      'div',
      { className: 'asum-card' },
      h(
        'div',
        { className: 'asum-card-title' },
        h('span', {}, `Today's Per-Turn Log (${an.todayTurns.length})`),
        h(
          'div',
          { className: 'asum-flex', style: { gap: '8px' } },
          highlightChipSlot,
          h('span', { className: 'asum-muted' }, 'Exact model captured per turn')
        )
      )
    );

    if (an.todayTurns.length === 0) {
      turnsCard.appendChild(h('div', { className: 'asum-muted' }, 'No turns recorded yet today.'));
    } else {
      const visibleTurns = an.todayTurns.slice(0, 60);
      turnsCard.appendChild(
        this.buildAnonymousTurnTable({
          visibleTurns,
          contextTurns: an.todayTurns,
          customPricing: settings.customPricing,
          chipSlot: highlightChipSlot,
          includeDateInTime: false,
          contextScopeLabel: 'today',
          nested: false,
        })
      );
    }
    container.appendChild(turnsCard);
  }

  private clearLockoutForToday(model: string, today: string): void {
    const targetModel = normalizeModel(model);
    let removedCount = 0;
    void this.cb
      .mutateState(
        (st) => {
          const before = st.lockouts.length;
          st.lockouts = st.lockouts.filter(
            (lo) => !(!lo.ignored && lo.pstDay === today && normalizeModel(lo.model) === targetModel)
          );
          removedCount = before - st.lockouts.length;
          recomputeLearnedCapsFromLockouts(st);
        },
        { immediateRender: true }
      )
      .then(() => {
        if (removedCount > 0) {
          this.cb.toast(
            removedCount === 1
              ? `Cleared today's lock for ${targetModel} and recalculated learned cap.`
              : `Cleared ${removedCount} lock entries for ${targetModel} today and recalculated learned cap.`,
            { level: 'info', durationMs: 4000 }
          );
        }
      });
  }

  private promptEditModelCap(plan: string, model: string, currentCap: ResolvedCap): void {
    const rawStr = window.prompt(
      `Custom RAW daily cap for ${model} on ${plan} (in millions, e.g. 11.3 — leave blank to clear override):`,
      (currentCap.raw / 1_000_000).toFixed(2)
    );
    if (rawStr === null) return;
    const key = `${plan.toUpperCase()}::${normalizeModel(model)}`;
    if (rawStr.trim() === '') {
      void this.cb.mutateState((st) => {
        delete st.customCaps[key];
      });
      this.cb.toast(`Cleared custom override for ${model}`, { level: 'info' });
      return;
    }
    const rawM = parseFloat(rawStr);
    if (!Number.isFinite(rawM) || rawM <= 0) return;
    const w5Str = window.prompt(
      `Custom 5x WEIGHTED daily cap for ${model} on ${plan} (in millions):`,
      (rawM * 1.22).toFixed(2)
    );
    const parsedW5 = w5Str ? parseFloat(w5Str) : NaN;
    const w5M = Number.isFinite(parsedW5) && parsedW5 > 0 ? parsedW5 : rawM * 1.22;
    void this.cb.mutateState((st) => {
      st.customCaps[key] = {
        raw: Math.round(rawM * 1_000_000),
        weighted: Math.round(w5M * 1_000_000),
      };
    });
  }

  private renderTabCaps(
    container: HTMLElement,
    state: UsageMeterState,
    an: AnalyticsSnapshot
  ): void {
    const settings = state.settings;
    const modelSet = new Set<string>([
      ...Object.keys(an.byModel),
      ...Object.keys(an.todayByModel),
      ...state.lockouts.map((l) => normalizeModel(l.model)),
      ...Object.keys(state.customCaps)
        .map((k) => k.split('::')[1])
        .filter((x): x is string => Boolean(x)),
    ]);
    modelSet.delete('unknown');
    const allModels = Array.from(modelSet).sort();

    const learnedCard = h(
      'div',
      { className: 'asum-card' },
      h(
        'div',
        { className: 'asum-card-title' },
        h('span', {}, `Active & Learned Daily Caps (${settings.plan} Plan)`),
        h('span', { className: 'asum-muted' }, 'Weekday & Weekend caps are learned independently')
      )
    );

    if (allModels.length === 0) {
      learnedCard.appendChild(h('div', { className: 'asum-muted' }, 'No models tracked yet.'));
    } else {
      const p = settings.plan.toUpperCase();
      learnedCard.appendChild(
        h(
          'table',
          { className: 'asum-table' },
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              h('th', {}, 'Model'),
              h('th', {}, 'Weekday Learned'),
              h('th', {}, 'Weekend Learned'),
              h('th', {}, 'Custom Override'),
              h('th', {}, 'Active Today'),
              h('th', {}, '')
            )
          ),
          h(
            'tbody',
            {},
            allModels.map((m) => {
              const wkday = state.learnedCaps[`${p}::${m}::wkday`];
              const wkend = state.learnedCaps[`${p}::${m}::wkend`];
              const custom = state.customCaps[`${p}::${m}`];
              const active = resolveCapForModel(state, p, m, an.reset.isWeekend);
              return h(
                'tr',
                {},
                h('td', { style: { fontWeight: '500' } }, m),
                h(
                  'td',
                  { className: 'asum-mono' },
                  wkday ? `${fmtM(wkday.raw)} / ${fmtM(wkday.weighted)} 5x (n=${wkday.samples})` : '—'
                ),
                h(
                  'td',
                  { className: 'asum-mono' },
                  wkend ? `${fmtM(wkend.raw)} / ${fmtM(wkend.weighted)} 5x (n=${wkend.samples})` : '—'
                ),
                h(
                  'td',
                  { className: 'asum-mono' },
                  custom ? `${fmtM(custom.raw)} / ${fmtM(custom.weighted)} 5x` : '—'
                ),
                h('td', { className: 'asum-mono' }, `${fmtM(active.raw)} (${active.source})`),
                h(
                  'td',
                  {},
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'asum-btn asum-btn-sm',
                      onClick: () => this.promptEditModelCap(p, m, active),
                    },
                    'Set Custom'
                  )
                )
              );
            })
          )
        )
      );
    }
    container.appendChild(learnedCard);

    const activeLockouts = state.lockouts.slice().sort((a, b) => b.ts - a.ts);
    const lockCard = h(
      'div',
      { className: 'asum-card' },
      h(
        'div',
        { className: 'asum-card-title' },
        h('span', {}, `Recorded Daily Lockouts (${activeLockouts.filter((x) => !x.ignored).length})`),
        h(
          'button',
          {
            type: 'button',
            className: 'asum-btn asum-btn-sm',
            onClick: () => {
              void navigator.clipboard?.writeText(buildLockoutMarkdownTable(state));
              this.cb.toast('Copied Markdown table to clipboard!', { level: 'info', durationMs: 3000 });
            },
          },
          '📋 Copy Markdown Table'
        )
      )
    );

    if (activeLockouts.length === 0) {
      lockCard.appendChild(
        h(
          'div',
          { className: 'asum-muted' },
          'No lockouts recorded yet. Whenever AI Studio triggers a daily limit (429 / lockout dialog) or you click "Hit Limit Now", it will be logged here and used to calibrate your progress bars.'
        )
      );
    } else {
      lockCard.appendChild(
        h(
          'table',
          { className: 'asum-table' },
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              h('th', {}, 'Date (PST)'),
              h('th', {}, 'Plan'),
              h('th', {}, 'Model'),
              h('th', { className: 'asum-num' }, 'Chats / Turns'),
              h('th', { className: 'asum-num' }, 'Raw Total'),
              h('th', { className: 'asum-num' }, '5x Weighted'),
              h('th', { className: 'asum-num' }, 'Next Rejected'),
              h('th', {}, 'Trigger'),
              h('th', {}, '')
            )
          ),
          h(
            'tbody',
            {},
            activeLockouts.map((lo) =>
              h(
                'tr',
                { style: lo.ignored ? { opacity: '0.45', textDecoration: 'line-through' } : {} },
                h('td', { className: 'asum-mono' }, `${lo.pstDay} (${lo.dayOfWeek})`),
                h('td', {}, lo.plan),
                h('td', {}, lo.model),
                h('td', { className: 'asum-num asum-mono' }, `${lo.chats} / ${lo.turns}`),
                h(
                  'td',
                  {
                    className: 'asum-num asum-mono',
                    title:
                      lo.rawTok === 0
                        ? '0 tracked tokens — learned cap unchanged'
                        : undefined,
                  },
                  fmtM(lo.rawTok)
                ),
                h('td', { className: 'asum-num asum-mono' }, fmtM(lo.w5Tok)),
                h(
                  'td',
                  { className: 'asum-num asum-mono asum-muted' },
                  lo.attemptedInTok ? fmtM(lo.attemptedInTok) : '—'
                ),
                h('td', { className: 'asum-muted' }, lo.triggerSource),
                h(
                  'td',
                  {},
                  h(
                    'div',
                    { className: 'asum-flex', style: { gap: '4px' } },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'asum-btn asum-btn-sm',
                        onClick: () => {
                          void this.cb.mutateState(
                            (st) => {
                              const target = st.lockouts.find((x) => x.id === lo.id);
                              if (target) target.ignored = !target.ignored;
                              recomputeLearnedCapsFromLockouts(st);
                            },
                            { immediateRender: true }
                          );
                        },
                      },
                      lo.ignored ? 'Restore' : 'Ignore'
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'asum-icon-btn',
                        title: 'Delete',
                        onClick: () => {
                          void this.cb.mutateState(
                            (st) => {
                              st.lockouts = st.lockouts.filter((x) => x.id !== lo.id);
                              recomputeLearnedCapsFromLockouts(st);
                            },
                            { immediateRender: true }
                          );
                        },
                      },
                      '🗑'
                    )
                  )
                )
              )
            )
          )
        )
      );
    }
    container.appendChild(lockCard);
  }

  private jumpToDailyRow(dayKey: string): void {
    this.expandedDays.add(dayKey);
    const expandAction = this.dailyExpandActions.get(dayKey);
    if (expandAction) {
      expandAction();
    } else {
      this.render();
    }

    const targetRow =
      this.dailyRowElements.get(dayKey) ??
      this.dialogEl?.querySelector<HTMLTableRowElement>(`tr[data-day-row="${dayKey}"]`) ??
      null;
    if (!targetRow) return;

    if (typeof targetRow.scrollIntoView === 'function') {
      targetRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    targetRow.classList.remove('asum-jump-flash');
    void targetRow.offsetWidth;
    targetRow.classList.add('asum-jump-flash');
    const timerId = window.setTimeout(() => {
      this.feedbackTimers.delete(timerId);
      targetRow.classList.remove('asum-jump-flash');
    }, 1500);
    this.feedbackTimers.add(timerId);
  }

  private renderDayDetailContent(
    cell: HTMLTableCellElement,
    state: UsageMeterState,
    day: string
  ): void {
    clearChildren(cell);
    const bd = buildDayBreakdown(state, day, state.settings.customPricing);

    const copyBtn = h('button', {
      type: 'button',
      className: 'asum-btn asum-btn-sm',
      'data-asum-copy-day': day,
      title: `Copy PII-free Markdown breakdown for ${day}`,
    });
    const setCopyDefault = () => {
      copyBtn.append(createReportCopySvg(), document.createTextNode('Copy Day (.md)'));
    };
    setCopyDefault();
    copyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const report = buildDayDrilldownMarkdown(this.cb.getState(), day);
      void copyTextToClipboard(report.markdown).then((ok) => {
        if (ok) {
          this.flashButtonFeedback(copyBtn, '✓ Copied!', setCopyDefault);
          this.cb.toast(
            `Copied ${day} (.md) · ${fmtInt(report.stats.turns)} ${report.stats.turns === 1 ? 'turn' : 'turns'} (${formatReportByteSize(report.markdown)})`,
            { level: 'info', durationMs: 3000 }
          );
        } else {
          this.cb.toast('Clipboard copy unavailable.', { level: 'warn', durationMs: 3500 });
        }
      });
    });

    const badges: Array<HTMLElement | null> = [
      bd.peakHourLabel
        ? h('span', { className: 'asum-badge asum-badge-slate asum-mono' }, `Peak: ${bd.peakHourLabel}`)
        : null,
      bd.totals.turns > 0
        ? h(
            'span',
            { className: 'asum-badge asum-badge-slate asum-mono' },
            `Avg: ${fmtM(bd.avgTokensPerTurn)}/turn`
          )
        : null,
      bd.canceledCount > 0
        ? h('span', { className: 'asum-badge asum-badge-slate' }, `Canceled: ${bd.canceledCount}`)
        : null,
      bd.safetyCount > 0
        ? h('span', { className: 'asum-badge asum-badge-amber' }, `Safety: ${bd.safetyCount}`)
        : null,
      bd.error5xxCount > 0
        ? h('span', { className: 'asum-badge asum-badge-red' }, `5xx: ${bd.error5xxCount}`)
        : null,
      bd.lockoutCount > 0
        ? h(
            'span',
            { className: 'asum-badge asum-badge-red' },
            `${bd.lockoutCount} ${bd.lockoutCount === 1 ? 'Lockout' : 'Lockouts'}`
          )
        : null,
    ];

    const panel = h(
      'div',
      { className: 'asum-detail-panel', 'data-drill-panel': 'day' },
      h(
        'div',
        { className: 'asum-drill-header' },
        h(
          'div',
          { className: 'asum-drill-header-left' },
          h('strong', { className: 'asum-mono asum-drill-title' }, `${bd.dateKey} (${bd.dayLabel})`),
          ...badges
        ),
        copyBtn
      ),
      this.buildModelShareBars(bd.models)
    );

    const turnsOpen = this.expandedDayTurns.has(day);
    const chipSlot = h('span', { className: 'asum-flex', style: { gap: '6px' } });

    const modelCounts = new Map<string, number>();
    for (const t of bd.turns) {
      const m = normalizeModel(t.model);
      modelCounts.set(m, (modelCounts.get(m) ?? 0) + 1);
    }
    const orderedModels: string[] = [];
    for (const mRow of bd.models) {
      if (modelCounts.has(mRow.model)) orderedModels.push(mRow.model);
    }
    for (const m of modelCounts.keys()) {
      if (!orderedModels.includes(m)) orderedModels.push(m);
    }

    let selectedModel = this.dayModelFilter.get(day) ?? 'all';
    if (selectedModel !== 'all' && !modelCounts.has(selectedModel)) {
      selectedModel = 'all';
      this.dayModelFilter.set(day, 'all');
    }

    const toggleTurnsBtn = h(
      'button',
      {
        type: 'button',
        className: `asum-btn asum-btn-sm ${turnsOpen ? 'asum-btn-primary' : ''}`,
        'data-asum-toggle-day-turns': day,
        'aria-expanded': String(turnsOpen),
        onClick: (e: Event) => {
          e.stopPropagation();
          if (this.expandedDayTurns.has(day)) {
            this.expandedDayTurns.delete(day);
          } else {
            this.expandedDayTurns.add(day);
          }
          this.renderDayDetailContent(cell, this.cb.getState(), day);
          this.syncTurnHighlightDom();
        },
      },
      turnsOpen
        ? `Hide turns (${bd.turns.length})`
        : `View ${bd.turns.length} ${bd.turns.length === 1 ? 'turn' : 'turns'}`
    );

    const turnsBar = h(
      'div',
      { className: 'asum-drill-turns-bar' },
      toggleTurnsBtn,
      chipSlot
    );

    if (turnsOpen && orderedModels.length > 1) {
      const pillsWrap = h(
        'div',
        { className: 'asum-filter-pills', role: 'group', 'aria-label': 'Filter turns by model' },
        h(
          'button',
          {
            type: 'button',
            className: `asum-filter-pill ${selectedModel === 'all' ? 'is-active' : ''}`,
            'data-filter-model': 'all',
            'aria-pressed': String(selectedModel === 'all'),
            onClick: (e: Event) => {
              e.stopPropagation();
              this.dayModelFilter.set(day, 'all');
              this.renderDayDetailContent(cell, this.cb.getState(), day);
              this.syncTurnHighlightDom();
            },
          },
          `All (${bd.turns.length})`
        ),
        orderedModels.map((m) =>
          h(
            'button',
            {
              type: 'button',
              className: `asum-filter-pill asum-mono ${selectedModel === m ? 'is-active' : ''}`,
              'data-filter-model': m,
              'aria-pressed': String(selectedModel === m),
              onClick: (e: Event) => {
                e.stopPropagation();
                this.dayModelFilter.set(day, m);
                this.renderDayDetailContent(cell, this.cb.getState(), day);
                this.syncTurnHighlightDom();
              },
            },
            `${m} (${modelCounts.get(m) ?? 0})`
          )
        )
      );
      turnsBar.appendChild(pillsWrap);
    }

    if (bd.turns.length > 0) {
      panel.appendChild(turnsBar);
    }

    if (turnsOpen && bd.turns.length > 0) {
      const filteredTurns =
        selectedModel === 'all'
          ? bd.turns
          : bd.turns.filter((t) => normalizeModel(t.model) === selectedModel);
      const showAll = this.dayShowAllTurns.has(day);
      const visibleTurns = showAll
        ? filteredTurns
        : filteredTurns.slice(0, INITIAL_DRILLDOWN_TURN_LIMIT);

      panel.appendChild(
        h(
          'div',
          { className: 'asum-drill-table-wrap', tabIndex: 0 },
          this.buildAnonymousTurnTable({
            visibleTurns,
            contextTurns: bd.turns,
            customPricing: state.settings.customPricing,
            chipSlot,
            includeDateInTime: false,
            contextScopeLabel: 'this day',
            nested: true,
          })
        )
      );

      if (!showAll && filteredTurns.length > INITIAL_DRILLDOWN_TURN_LIMIT) {
        panel.appendChild(
          h(
            'div',
            { className: 'asum-drill-more-row' },
            h(
              'button',
              {
                type: 'button',
                className: 'asum-btn asum-btn-sm',
                'data-asum-show-all-day-turns': day,
                onClick: (e: Event) => {
                  e.stopPropagation();
                  this.dayShowAllTurns.add(day);
                  this.renderDayDetailContent(cell, this.cb.getState(), day);
                  this.syncTurnHighlightDom();
                },
              },
              `Show all ${filteredTurns.length} turns`
            )
          )
        );
      }
    }

    cell.appendChild(panel);
  }

  private renderWeekDetailContent(
    cell: HTMLTableCellElement,
    state: UsageMeterState,
    wk: string
  ): void {
    clearChildren(cell);
    const wb = buildWeekBreakdown(state, wk, state.settings.customPricing);

    const copyBtn = h('button', {
      type: 'button',
      className: 'asum-btn asum-btn-sm',
      'data-asum-copy-week': wk,
      title: `Copy PII-free Markdown breakdown for ${wk}`,
    });
    const setCopyDefault = () => {
      copyBtn.append(createReportCopySvg(), document.createTextNode('Copy Week (.md)'));
    };
    setCopyDefault();
    copyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const report = buildWeekDrilldownMarkdown(this.cb.getState(), wk);
      void copyTextToClipboard(report.markdown).then((ok) => {
        if (ok) {
          this.flashButtonFeedback(copyBtn, '✓ Copied!', setCopyDefault);
          this.cb.toast(
            `Copied ${wk} (.md) · ${report.stats.days} ${report.stats.days === 1 ? 'day' : 'days'} · ${fmtInt(report.stats.turns)} ${report.stats.turns === 1 ? 'turn' : 'turns'} (${formatReportByteSize(report.markdown)})`,
            { level: 'info', durationMs: 3000 }
          );
        } else {
          this.cb.toast('Clipboard copy unavailable.', { level: 'warn', durationMs: 3500 });
        }
      });
    });

    const badges: Array<HTMLElement | null> = [
      h(
        'span',
        { className: 'asum-badge asum-badge-slate asum-mono' },
        `${wb.activeDays} active ${wb.activeDays === 1 ? 'day' : 'days'}`
      ),
      wb.activeDays > 0
        ? h(
            'span',
            { className: 'asum-badge asum-badge-slate asum-mono' },
            `Avg: ${fmtM(wb.avgTokensPerActiveDay)}/day (${fmtUsd(wb.avgCostPerActiveDay)} NoC)`
          )
        : null,
      wb.peakDay
        ? h(
            'span',
            { className: 'asum-badge asum-mono' },
            `Peak: ${wb.peakDay.dateKey} (${wb.peakDay.dayLabel}) · ${fmtM(wb.peakDay.rawTokens)}`
          )
        : null,
      wb.lockoutCount > 0
        ? h(
            'span',
            { className: 'asum-badge asum-badge-red' },
            `${wb.lockoutCount} ${wb.lockoutCount === 1 ? 'Lockout' : 'Lockouts'}`
          )
        : null,
    ];

    const panel = h(
      'div',
      { className: 'asum-detail-panel', 'data-drill-panel': 'week' },
      h(
        'div',
        { className: 'asum-drill-header' },
        h(
          'div',
          { className: 'asum-drill-header-left' },
          h('strong', { className: 'asum-mono asum-drill-title' }, wb.weekKey),
          ...badges
        ),
        copyBtn
      ),
      this.buildModelShareBars(wb.models)
    );

    if (wb.days.length > 0) {
      panel.appendChild(
        h(
          'div',
          { className: 'asum-week-days-section' },
          h(
            'div',
            { className: 'asum-drill-subhead' },
            h('span', {}, `Days in ${wb.weekKey}`),
            h('span', { className: 'asum-muted' }, 'Click a day to expand in Daily Usage')
          ),
          h(
            'div',
            { className: 'asum-week-days-list' },
            wb.days.map((d) =>
              h(
                'button',
                {
                  type: 'button',
                  className: 'asum-week-day-pill',
                  'data-jump-day': d.dateKey,
                  title: `Jump to and expand ${d.dateKey} in Daily Usage`,
                  onClick: (e: Event) => {
                    e.stopPropagation();
                    this.jumpToDailyRow(d.dateKey);
                  },
                },
                h('span', { className: 'asum-mono asum-week-day-date' }, `${d.dateKey} (${d.dayLabel})`),
                h(
                  'span',
                  { className: 'asum-mono asum-muted asum-week-day-stats' },
                  `${d.turns} ${d.turns === 1 ? 'turn' : 'turns'} · ${fmtM(d.rawTokens)} · ${fmtUsd(d.apiNoCache)} · ${d.sharePct.toFixed(0)}%`
                ),
                h('span', { className: 'asum-week-day-arrow', 'aria-hidden': 'true' }, '↗')
              )
            )
          )
        )
      );
    }

    cell.appendChild(panel);
  }

  private renderModelDetailContent(
    cell: HTMLTableCellElement,
    state: UsageMeterState,
    modelId: string
  ): void {
    clearChildren(cell);
    const mb = buildModelBreakdown(state, modelId, state.settings.customPricing);

    const badges: Array<HTMLElement | null> = [
      h(
        'span',
        { className: 'asum-badge asum-badge-slate asum-mono' },
        `${mb.activeDays} active ${mb.activeDays === 1 ? 'day' : 'days'}`
      ),
      mb.totals.turns > 0
        ? h(
            'span',
            { className: 'asum-badge asum-badge-slate asum-mono' },
            `Avg: ${fmtM(mb.avgTokensPerTurn)}/turn`
          )
        : null,
      h(
        'span',
        {
          className:
            mb.lockoutCount > 0 ? 'asum-badge asum-badge-red asum-mono' : 'asum-badge asum-badge-slate asum-mono',
        },
        `Lockouts: ${mb.lockoutCount}`
      ),
      mb.canceledCount > 0
        ? h('span', { className: 'asum-badge asum-badge-slate' }, `Canceled: ${mb.canceledCount}`)
        : null,
      mb.safetyCount > 0
        ? h('span', { className: 'asum-badge asum-badge-amber' }, `Safety: ${mb.safetyCount}`)
        : null,
      mb.error5xxCount > 0
        ? h('span', { className: 'asum-badge asum-badge-red' }, `5xx: ${mb.error5xxCount}`)
        : null,
    ];

    const panel = h(
      'div',
      { className: 'asum-detail-panel', 'data-drill-panel': 'model' },
      h(
        'div',
        { className: 'asum-drill-header' },
        h(
          'div',
          { className: 'asum-drill-header-left' },
          h('strong', { className: 'asum-mono asum-drill-title' }, mb.model),
          ...badges
        )
      )
    );

    if (mb.days.length > 0) {
      const showAllDays = this.expandedModelShowAllDays.has(modelId);
      const visibleDays = showAllDays ? mb.days : mb.days.slice(0, INITIAL_MODEL_DAYS_LIMIT);

      panel.appendChild(
        h(
          'div',
          { className: 'asum-model-days-section' },
          h(
            'div',
            { className: 'asum-drill-subhead' },
            h('span', {}, `Daily History (${mb.days.length} active ${mb.days.length === 1 ? 'day' : 'days'})`),
            h('span', { className: 'asum-muted' }, 'Newest first')
          ),
          h(
            'div',
            { className: 'asum-drill-table-wrap', tabIndex: 0 },
            h(
              'table',
              { className: 'asum-table asum-nested-table' },
              h(
                'thead',
                {},
                h(
                  'tr',
                  {},
                  h('th', {}, 'Date (PST)'),
                  h('th', { className: 'asum-num' }, 'Chats'),
                  h('th', { className: 'asum-num' }, 'Turns'),
                  h('th', { className: 'asum-num' }, 'Raw Tok'),
                  h('th', { className: 'asum-num' }, 'API (NoC)'),
                  h('th', { className: 'asum-num' }, 'API (75%C)')
                )
              ),
              h(
                'tbody',
                {},
                visibleDays.map((d) =>
                  h(
                    'tr',
                    { 'data-model-day': d.dateKey },
                    h('td', { className: 'asum-mono' }, `${d.dateKey} (${d.dayLabel})`),
                    h('td', { className: 'asum-num asum-mono' }, d.chats),
                    h('td', { className: 'asum-num asum-mono' }, d.turns),
                    h('td', { className: 'asum-num asum-mono' }, fmtInt(d.rawTokens)),
                    h('td', { className: 'asum-num asum-mono' }, fmtUsd(d.apiNoCache)),
                    h('td', { className: 'asum-num asum-mono' }, fmtUsd(d.apiCached75))
                  )
                )
              )
            )
          ),
          !showAllDays && mb.days.length > INITIAL_MODEL_DAYS_LIMIT
            ? h(
                'div',
                { className: 'asum-drill-more-row' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'asum-btn asum-btn-sm',
                    'data-asum-show-all-model-days': modelId,
                    onClick: (e: Event) => {
                      e.stopPropagation();
                      this.expandedModelShowAllDays.add(modelId);
                      this.renderModelDetailContent(cell, this.cb.getState(), modelId);
                      this.syncTurnHighlightDom();
                    },
                  },
                  `Show all ${mb.days.length} days`
                )
              )
            : null
        )
      );
    }

    const turnsOpen = this.expandedModelTurns.has(modelId);
    const chipSlot = h('span', { className: 'asum-flex', style: { gap: '6px' } });

    if (mb.turns.length > 0) {
      panel.appendChild(
        h(
          'div',
          { className: 'asum-drill-turns-bar' },
          h(
            'button',
            {
              type: 'button',
              className: `asum-btn asum-btn-sm ${turnsOpen ? 'asum-btn-primary' : ''}`,
              'data-asum-toggle-model-turns': modelId,
              'aria-expanded': String(turnsOpen),
              onClick: (e: Event) => {
                e.stopPropagation();
                if (this.expandedModelTurns.has(modelId)) {
                  this.expandedModelTurns.delete(modelId);
                } else {
                  this.expandedModelTurns.add(modelId);
                }
                this.renderModelDetailContent(cell, this.cb.getState(), modelId);
                this.syncTurnHighlightDom();
              },
            },
            turnsOpen
              ? `Hide turns (${mb.turns.length})`
              : `View ${mb.turns.length} ${mb.turns.length === 1 ? 'turn' : 'turns'}`
          ),
          chipSlot
        )
      );
    }

    if (turnsOpen && mb.turns.length > 0) {
      const showAllTurns = this.modelShowAllTurns.has(modelId);
      const visibleTurns = showAllTurns
        ? mb.turns
        : mb.turns.slice(0, INITIAL_DRILLDOWN_TURN_LIMIT);

      panel.appendChild(
        h(
          'div',
          { className: 'asum-drill-table-wrap', tabIndex: 0 },
          this.buildAnonymousTurnTable({
            visibleTurns,
            contextTurns: mb.turns,
            customPricing: state.settings.customPricing,
            chipSlot,
            includeDateInTime: true,
            contextScopeLabel: 'this model',
            nested: true,
          })
        )
      );

      if (!showAllTurns && mb.turns.length > INITIAL_DRILLDOWN_TURN_LIMIT) {
        panel.appendChild(
          h(
            'div',
            { className: 'asum-drill-more-row' },
            h(
              'button',
              {
                type: 'button',
                className: 'asum-btn asum-btn-sm',
                'data-asum-show-all-model-turns': modelId,
                onClick: (e: Event) => {
                  e.stopPropagation();
                  this.modelShowAllTurns.add(modelId);
                  this.renderModelDetailContent(cell, this.cb.getState(), modelId);
                  this.syncTurnHighlightDom();
                },
              },
              `Show all ${mb.turns.length} turns`
            )
          )
        );
      }
    }

    cell.appendChild(panel);
  }

  private renderTabHistory(
    container: HTMLElement,
    state: UsageMeterState,
    an: AnalyticsSnapshot
  ): void {
    const settings = state.settings;
    const planCap = settings.planCaps[settings.plan] || DEFAULT_PLAN_CAPS.ULTRA;
    const projUncached = (an.inCycle.costUncached / an.daysElapsed) * 30;
    const projCached = (an.inCycle.costCached75 / an.daysElapsed) * 30;

    container.appendChild(
      h(
        'div',
        { className: 'asum-report-bar', 'data-section': 'history-ai-report-bar' },
        h(
          'div',
          { className: 'asum-report-bar-label' },
          h('span', { className: 'asum-report-bar-title' }, 'AI Usage Report'),
          h('span', { className: 'asum-badge asum-badge-slate' }, 'PII-free .md')
        ),
        this.buildReportControls('Download .md')
      )
    );

    container.appendChild(
      h(
        'div',
        { className: 'asum-card' },
        h(
          'div',
          { className: 'asum-card-title' },
          h('span', {}, `Billing Cycle Audit — ${settings.plan} (${fmtUsd(planCap.monthlyUsd)}/mo)`),
          h(
            'span',
            { className: 'asum-muted' },
            `Since ${settings.billingStart} (Day ${an.daysElapsed}/30 • ${an.activeCycleDays} active days)`
          )
        ),
        h(
          'div',
          { className: 'asum-grid-4', style: { marginBottom: '0' } },
          h(
            'div',
            { className: 'asum-stat-box' },
            h('div', { className: 'asum-stat-label' }, 'Cycle Combined Tokens'),
            h('div', { className: 'asum-stat-val asum-mono' }, fmtM(an.inCycle.rawTok)),
            h(
              'div',
              { className: 'asum-muted asum-mono' },
              `${an.inCycle.turns} turns • ${an.inCycle.chats.size} chats`
            )
          ),
          h(
            'div',
            { className: 'asum-stat-box' },
            h('div', { className: 'asum-stat-label' }, 'API Value (Uncached)'),
            h('div', { className: 'asum-stat-val asum-mono' }, fmtUsd(an.inCycle.costUncached)),
            h('div', { className: 'asum-muted asum-mono' }, `30d pace: ${fmtUsd(projUncached)}/mo`)
          ),
          h(
            'div',
            { className: 'asum-stat-box' },
            h('div', { className: 'asum-stat-label' }, 'API Value (~75% Cache)'),
            h('div', { className: 'asum-stat-val asum-mono' }, fmtUsd(an.inCycle.costCached75)),
            h('div', { className: 'asum-muted asum-mono' }, `30d pace: ${fmtUsd(projCached)}/mo`)
          ),
          h(
            'div',
            { className: 'asum-stat-box' },
            h('div', { className: 'asum-stat-label' }, `Pre-${settings.billingStart} History`),
            h('div', { className: 'asum-stat-val asum-mono' }, fmtUsd(an.preCycle.costUncached)),
            h(
              'div',
              { className: 'asum-muted asum-mono' },
              `${an.preCycle.turns} turns • ${fmtM(an.preCycle.rawTok)}`
            )
          )
        )
      )
    );

    const allDays = Object.keys(an.daily).sort().reverse();
    const topDays = allDays.slice(0, 60);
    const topSet = new Set(topDays);
    const extraExpandedDays = allDays.filter((d) => !topSet.has(d) && this.expandedDays.has(d));
    const sortedDays = [...topDays, ...extraExpandedDays];

    const dailyCard = h(
      'div',
      { className: 'asum-card', 'data-section': 'history-daily' },
      h(
        'div',
        { className: 'asum-card-title' },
        h('span', {}, `Daily Usage in Pacific Time (* = in billing cycle since ${settings.billingStart})`),
        h(
          'span',
          { className: 'asum-muted' },
          sortedDays.length > 0
            ? `Click any row to inspect · ${sortedDays.length} ${sortedDays.length === 1 ? 'day' : 'days'}`
            : '0 days'
        )
      )
    );
    if (sortedDays.length === 0) {
      dailyCard.appendChild(h('div', { className: 'asum-muted' }, 'No daily history yet.'));
    } else {
      const dailyTbody = h('tbody', {});
      for (const day of sortedDays) {
        const d = an.daily[day];
        const mark = day >= settings.billingStart ? '*' : '';
        const wk = weekdayLabelFromDayStr(day).name;
        const isExpanded = this.expandedDays.has(day);
        const chevronEl = h(
          'span',
          { className: 'asum-chevron', 'aria-hidden': 'true' },
          isExpanded ? '▾' : '▸'
        );

        let detailRow: HTMLTableRowElement | null = null;
        const row = h(
          'tr',
          {
            className: `asum-expandable-row${isExpanded ? ' is-expanded' : ''}`,
            'data-day-row': day,
            'aria-expanded': String(isExpanded),
            tabIndex: 0,
          },
          h('td', { className: 'asum-mono asum-expand-first-cell' }, chevronEl, `${day}${mark} (${wk})`),
          h('td', { className: 'asum-num asum-mono' }, d.chats.size),
          h('td', { className: 'asum-num asum-mono' }, d.turns),
          h('td', { className: 'asum-num asum-mono' }, fmtInt(d.inTok)),
          h('td', { className: 'asum-num asum-mono' }, fmtInt(d.outTok)),
          h('td', { className: 'asum-num asum-mono' }, fmtInt(d.thinkTok)),
          h('td', { className: 'asum-num asum-mono' }, fmtUsd(d.costUncached)),
          h('td', { className: 'asum-num asum-mono' }, fmtUsd(d.costCached75))
        );

        const mountDetailRow = () => {
          if (detailRow) return;
          const detailCell = h('td', { colSpan: 8, className: 'asum-detail-cell' });
          this.renderDayDetailContent(detailCell, this.cb.getState(), day);
          detailRow = h(
            'tr',
            { className: 'asum-detail-row', 'data-day-detail': day },
            detailCell
          );
          row.after(detailRow);
          this.syncTurnHighlightDom();
        };

        const setExpanded = (next: boolean) => {
          if (next) {
            this.expandedDays.add(day);
            row.classList.add('is-expanded');
            row.setAttribute('aria-expanded', 'true');
            chevronEl.textContent = '▾';
            mountDetailRow();
          } else {
            this.expandedDays.delete(day);
            row.classList.remove('is-expanded');
            row.setAttribute('aria-expanded', 'false');
            chevronEl.textContent = '▸';
            if (detailRow) {
              detailRow.remove();
              detailRow = null;
              this.syncTurnHighlightDom();
            }
          }
        };

        const toggle = () => setExpanded(!this.expandedDays.has(day));
        row.addEventListener('click', toggle);
        row.addEventListener('keydown', (e: KeyboardEvent) => {
          if (e.target === row && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            toggle();
          }
        });

        this.dailyRowElements.set(day, row);
        this.dailyExpandActions.set(day, () => setExpanded(true));

        dailyTbody.appendChild(row);
        if (isExpanded) {
          mountDetailRow();
        }
      }

      dailyCard.appendChild(
        h(
          'div',
          { className: 'asum-table-wrap' },
          h(
            'table',
            { className: 'asum-table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h('th', {}, 'Date (PST)'),
                h('th', { className: 'asum-num' }, 'Chats'),
                h('th', { className: 'asum-num' }, 'Turns'),
                h('th', { className: 'asum-num' }, 'Input Tok'),
                h('th', { className: 'asum-num' }, 'Out Tok'),
                h('th', { className: 'asum-num' }, 'Think Tok'),
                h('th', { className: 'asum-num' }, 'API (NoC)'),
                h('th', { className: 'asum-num' }, 'API (75%C)')
              )
            ),
            dailyTbody
          )
        )
      );
    }
    container.appendChild(dailyCard);

    const sortedWeeks = Object.keys(an.weekly).sort().reverse();
    if (sortedWeeks.length > 0) {
      const wkTbody = h('tbody', {});
      for (const wk of sortedWeeks) {
        const w = an.weekly[wk];
        const isExpanded = this.expandedWeeks.has(wk);
        const chevronEl = h(
          'span',
          { className: 'asum-chevron', 'aria-hidden': 'true' },
          isExpanded ? '▾' : '▸'
        );

        let detailRow: HTMLTableRowElement | null = null;
        const row = h(
          'tr',
          {
            className: `asum-expandable-row${isExpanded ? ' is-expanded' : ''}`,
            'data-week-row': wk,
            'aria-expanded': String(isExpanded),
            tabIndex: 0,
          },
          h('td', { className: 'asum-mono asum-expand-first-cell' }, chevronEl, wk),
          h('td', { className: 'asum-num asum-mono' }, w.chats.size),
          h('td', { className: 'asum-num asum-mono' }, w.turns),
          h('td', { className: 'asum-num asum-mono' }, fmtInt(w.inTok)),
          h('td', { className: 'asum-num asum-mono' }, fmtInt(w.outTok + w.thinkTok)),
          h('td', { className: 'asum-num asum-mono' }, fmtUsd(w.costUncached)),
          h('td', { className: 'asum-num asum-mono' }, fmtUsd(w.costCached75))
        );

        const mountDetailRow = () => {
          if (detailRow) return;
          const detailCell = h('td', { colSpan: 7, className: 'asum-detail-cell' });
          this.renderWeekDetailContent(detailCell, this.cb.getState(), wk);
          detailRow = h(
            'tr',
            { className: 'asum-detail-row', 'data-week-detail': wk },
            detailCell
          );
          row.after(detailRow);
        };

        const toggle = () => {
          if (this.expandedWeeks.has(wk)) {
            this.expandedWeeks.delete(wk);
            row.classList.remove('is-expanded');
            row.setAttribute('aria-expanded', 'false');
            chevronEl.textContent = '▸';
            if (detailRow) {
              detailRow.remove();
              detailRow = null;
            }
          } else {
            this.expandedWeeks.add(wk);
            row.classList.add('is-expanded');
            row.setAttribute('aria-expanded', 'true');
            chevronEl.textContent = '▾';
            mountDetailRow();
          }
        };

        row.addEventListener('click', toggle);
        row.addEventListener('keydown', (e: KeyboardEvent) => {
          if (e.target === row && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            toggle();
          }
        });

        wkTbody.appendChild(row);
        if (isExpanded) {
          mountDetailRow();
        }
      }

      const wkCard = h(
        'div',
        { className: 'asum-card', 'data-section': 'history-weekly' },
        h(
          'div',
          { className: 'asum-card-title' },
          h('span', {}, 'Weekly Usage'),
          h(
            'span',
            { className: 'asum-muted' },
            `Click any row to inspect · ${sortedWeeks.length} ${sortedWeeks.length === 1 ? 'week' : 'weeks'}`
          )
        ),
        h(
          'div',
          { className: 'asum-table-wrap' },
          h(
            'table',
            { className: 'asum-table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h('th', {}, 'Week'),
                h('th', { className: 'asum-num' }, 'Chats'),
                h('th', { className: 'asum-num' }, 'Turns'),
                h('th', { className: 'asum-num' }, 'Input Tok'),
                h('th', { className: 'asum-num' }, 'Out + Think'),
                h('th', { className: 'asum-num' }, 'API (NoC)'),
                h('th', { className: 'asum-num' }, 'API (75%C)')
              )
            ),
            wkTbody
          )
        )
      );
      container.appendChild(wkCard);
    }

    const modelEntries = Object.entries(an.byModel).sort(
      (a, b) => b[1].costUncached - a[1].costUncached
    );
    if (modelEntries.length > 0) {
      const modelTbody = h('tbody', {});
      for (const [m, s] of modelEntries) {
        const [ir, , or] = getModelRates(m, state.settings.customPricing);
        const isExpanded = this.expandedModels.has(m);
        const chevronEl = h(
          'span',
          { className: 'asum-chevron', 'aria-hidden': 'true' },
          isExpanded ? '▾' : '▸'
        );

        let detailRow: HTMLTableRowElement | null = null;
        const row = h(
          'tr',
          {
            className: `asum-expandable-row${isExpanded ? ' is-expanded' : ''}`,
            'data-model-row': m,
            'aria-expanded': String(isExpanded),
            tabIndex: 0,
          },
          h('td', { className: 'asum-expand-first-cell' }, chevronEl, m),
          h(
            'td',
            { className: 'asum-mono asum-muted' },
            `$${formatRateCompact(ir)}/$${formatRateCompact(or)}`
          ),
          h('td', { className: 'asum-num asum-mono' }, s.chats.size),
          h('td', { className: 'asum-num asum-mono' }, s.turns),
          h('td', { className: 'asum-num asum-mono' }, fmtInt(s.inTok)),
          h('td', { className: 'asum-num asum-mono' }, fmtInt(s.outTok + s.thinkTok)),
          h('td', { className: 'asum-num asum-mono' }, fmtUsd(s.costUncached))
        );

        const mountDetailRow = () => {
          if (detailRow) return;
          const detailCell = h('td', { colSpan: 7, className: 'asum-detail-cell' });
          this.renderModelDetailContent(detailCell, this.cb.getState(), m);
          detailRow = h(
            'tr',
            { className: 'asum-detail-row', 'data-model-detail': m },
            detailCell
          );
          row.after(detailRow);
          this.syncTurnHighlightDom();
        };

        const toggle = () => {
          if (this.expandedModels.has(m)) {
            this.expandedModels.delete(m);
            row.classList.remove('is-expanded');
            row.setAttribute('aria-expanded', 'false');
            chevronEl.textContent = '▸';
            if (detailRow) {
              detailRow.remove();
              detailRow = null;
              this.syncTurnHighlightDom();
            }
          } else {
            this.expandedModels.add(m);
            row.classList.add('is-expanded');
            row.setAttribute('aria-expanded', 'true');
            chevronEl.textContent = '▾';
            mountDetailRow();
          }
        };

        row.addEventListener('click', toggle);
        row.addEventListener('keydown', (e: KeyboardEvent) => {
          if (e.target === row && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            toggle();
          }
        });

        modelTbody.appendChild(row);
        if (isExpanded) {
          mountDetailRow();
        }
      }

      container.appendChild(
        h(
          'div',
          { className: 'asum-card', 'data-section': 'history-models' },
          h(
            'div',
            { className: 'asum-card-title' },
            h('span', {}, 'All-Time Model Breakdown'),
            h(
              'span',
              { className: 'asum-muted' },
              `Click any row to inspect · ${modelEntries.length} ${modelEntries.length === 1 ? 'model' : 'models'}`
            )
          ),
          h(
            'div',
            { className: 'asum-table-wrap' },
            h(
              'table',
              { className: 'asum-table' },
              h(
                'thead',
                {},
                h(
                  'tr',
                  {},
                  h('th', {}, 'Model'),
                  h('th', {}, '$/1M (In/Out)'),
                  h('th', { className: 'asum-num' }, 'Chats'),
                  h('th', { className: 'asum-num' }, 'Turns'),
                  h('th', { className: 'asum-num' }, 'Input Tok'),
                  h('th', { className: 'asum-num' }, 'Out + Think'),
                  h('th', { className: 'asum-num' }, 'API (NoC)')
                )
              ),
              modelTbody
            )
          )
        )
      );
    }
  }

  private renderTabTools(
    container: HTMLElement,
    state: UsageMeterState,
    an: AnalyticsSnapshot
  ): void {
    const fileInput = h('input', {
      type: 'file',
      multiple: true,
      style: { display: 'none' },
      onChange: async (e: Event) => {
        const input = e.target as HTMLInputElement;
        const files = Array.from(input.files || []);
        if (!files.length) return;
        let importedCount = 0;
        let fileCount = 0;
        const newTurns: TurnRecord[] = [];
        for (const f of files) {
          try {
            const text = await f.text();
            const parsed = parseDrivePromptJson(
              f.name,
              text,
              f.lastModified,
              state.settings.timezoneMode
            );
            if (parsed.length > 0) {
              fileCount++;
              newTurns.push(...parsed);
            }
          } catch {}
        }
        if (newTurns.length > 0) {
          await this.cb.mutateState((st) => {
            const existing = new Set(st.turns.map((t) => t.id));
            for (const t of newTurns) {
              if (!existing.has(t.id)) {
                st.turns.push(t);
                importedCount++;
              }
            }
          });
        }
        this.cb.toast(
          `Imported ${importedCount} new turns from ${fileCount} Drive prompt files (duplicates skipped).`,
          { level: 'info', durationMs: 6000 }
        );
        input.value = '';
      },
    });

    const jsonBackupInput = h('input', {
      type: 'file',
      accept: '.json,application/json',
      style: { display: 'none' },
      onChange: async (e: Event) => {
        const input = e.target as HTMLInputElement;
        const f = input.files?.[0];
        if (!f) return;
        try {
          const parsed: unknown = JSON.parse(await f.text());
          const validated = parseAndValidateMeterState(parsed);
          if (!validated.ok || validated.empty) {
            this.cb.toast(`Invalid backup file: ${validated.ok ? 'empty state' : validated.reason}`, {
              level: 'error',
            });
            input.value = '';
            return;
          }
          await this.cb.mutateState(
            (st) => {
              Object.assign(st, validated.state);
            },
            { allowOverwriteCorrupted: true, immediateRender: true }
          );
          this.cb.toast('Full backup restored!', { level: 'info' });
        } catch {
          this.cb.toast('Invalid JSON backup file.', { level: 'error' });
        }
        input.value = '';
      },
    });

    container.appendChild(
      h(
        'div',
        { className: 'asum-card', 'data-section': 'ai-reports' },
        h(
          'div',
          { className: 'asum-card-title' },
          h('span', {}, 'AI & Human Reports'),
          h('span', { className: 'asum-badge asum-badge-slate' }, 'PII-free Markdown')
        ),
        h(
          'p',
          { className: 'asum-muted', style: { marginBottom: '10px', lineHeight: '1.45' } },
          'Clean, privacy-safe Markdown summary ready to paste into any AI chat.'
        ),
        this.buildReportControls('Download Report (.md)')
      )
    );

    container.appendChild(
      h(
        'div',
        { className: 'asum-card', 'data-section': 'data-backup' },
        h('div', { className: 'asum-card-title' }, h('span', {}, 'Data Backup & Raw CSV')),
        h(
          'p',
          { className: 'asum-muted', style: { marginBottom: '10px', lineHeight: '1.45' } },
          'Backfill historical Google Drive prompt files (My Drive > Google AI Studio) or restore an existing Tampermonkey Usage Meter JSON backup — duplicates are automatically skipped.'
        ),
        h(
          'div',
          { className: 'asum-flex' },
          fileInput,
          jsonBackupInput,
          h(
            'button',
            { type: 'button', className: 'asum-btn asum-btn-primary', onClick: () => fileInput.click() },
            '📥 Import Drive Prompt JSONs'
          ),
          h(
            'button',
            { type: 'button', className: 'asum-btn', onClick: () => exportDailyCsv(state) },
            '📄 Export Daily CSV'
          ),
          h(
            'button',
            { type: 'button', className: 'asum-btn', onClick: () => exportTurnsCsv(state) },
            '📄 Export All Turns CSV'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'asum-btn',
              onClick: () => exportFullJsonBackup(state, an.today),
            },
            '💾 Export Full JSON Backup'
          ),
          h(
            'button',
            { type: 'button', className: 'asum-btn', onClick: () => jsonBackupInput.click() },
            '📂 Restore JSON Backup'
          )
        )
      )
    );

    const hookStats = this.cb.getHookStats();
    const diag = this.cb.getDomDiagnostics();

    container.appendChild(
      h(
        'div',
        { className: 'asum-card' },
        h(
          'div',
          { className: 'asum-card-title' },
          h('span', {}, 'Interceptor & DOM Diagnostics'),
          h('span', { className: 'asum-muted asum-mono' }, `MV3 Bridge • Errors: ${hookStats.errors}`)
        ),
        h(
          'div',
          { className: 'asum-grid-4', style: { marginBottom: '0' } },
          h(
            'div',
            { className: 'asum-stat-box' },
            h('div', { className: 'asum-stat-label' }, 'Network Hooks Seen'),
            h(
              'div',
              { className: 'asum-stat-val asum-mono', style: { fontSize: '14px' } },
              `fetch ${hookStats.fetchCalls} • xhr ${hookStats.xhrCalls}`
            ),
            h(
              'div',
              { className: 'asum-muted asum-mono' },
              `resp stream ${hookStats.responseStreams} • method ${hookStats.responseMethods}`
            )
          ),
          h(
            'div',
            { className: 'asum-stat-box' },
            h('div', { className: 'asum-stat-label' }, 'Matched AI Studio RPCs'),
            h(
              'div',
              { className: 'asum-stat-val asum-mono', style: { fontSize: '14px' } },
              `Gen ${hookStats.matchedGen} • Upd ${hookStats.matchedUpdate}`
            ),
            h(
              'div',
              { className: 'asum-muted asum-mono' },
              `Count ${hookStats.matchedCount} • DOM fb ${hookStats.domFallbacks}`
            )
          ),
          h(
            'div',
            { className: 'asum-stat-box' },
            h('div', { className: 'asum-stat-label' }, 'DOM Plan & Model'),
            h(
              'div',
              { className: 'asum-stat-val asum-mono', style: { fontSize: '14px' } },
              `${diag.plan || state.settings.detectedPlan || 'not visible'} (${state.settings.planSource})`
            ),
            h('div', { className: 'asum-muted asum-mono' }, diag.model)
          ),
          h(
            'div',
            { className: 'asum-stat-box' },
            h('div', { className: 'asum-stat-label' }, 'DOM Header Tokens'),
            h(
              'div',
              { className: 'asum-stat-val asum-mono', style: { fontSize: '14px' } },
              diag.tokens !== null ? `${fmtInt(diag.tokens)} tok` : 'null'
            ),
            h('div', { className: 'asum-muted asum-mono' }, diag.chatId.slice(0, 22))
          )
        )
      )
    );

    const debugLog = this.cb.getDebugLog();
    const dbgCard = h(
      'div',
      { className: 'asum-card' },
      h(
        'div',
        { className: 'asum-card-title' },
        h('span', {}, `Live Network Capture Inspector (Last ${debugLog.length} RPCs)`),
        h('span', { className: 'asum-muted' }, 'Verifies live GenerateContent / CountTokens / UpdatePrompt extraction')
      )
    );

    if (debugLog.length === 0) {
      dbgCard.appendChild(
        h(
          'div',
          { className: 'asum-muted' },
          'No AI Studio RPCs intercepted in this tab session yet. Send a message to see live captures.'
        )
      );
    } else {
      dbgCard.appendChild(
        h(
          'table',
          { className: 'asum-table' },
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              h('th', {}, 'Time'),
              h('th', {}, 'RPC'),
              h('th', {}, 'Model'),
              h('th', { className: 'asum-num' }, 'HTTP'),
              h('th', { className: 'asum-num' }, 'In / Out / Think'),
              h('th', {}, 'Source / Flags')
            )
          ),
          h(
            'tbody',
            {},
            debugLog.map((d) =>
              h(
                'tr',
                {},
                h('td', { className: 'asum-mono asum-muted' }, d.time),
                h('td', {}, d.kind),
                h('td', {}, d.model || '—'),
                h('td', { className: 'asum-num asum-mono' }, d.http || '—'),
                h(
                  'td',
                  { className: 'asum-num asum-mono' },
                  `${fmtInt(d.inTok)} / ${fmtInt(d.outTok)} / ${fmtInt(d.thinkTok)}`
                ),
                h(
                  'td',
                  { className: 'asum-muted' },
                  [
                    d.source || '',
                    d.dailyLimit ? 'DAILY_LIMIT' : '',
                    d.rateLimit ? '429' : '',
                    d.safety ? 'SAFETY' : '',
                  ]
                    .filter(Boolean)
                    .join(' • ')
                )
              )
            )
          )
        )
      );
    }
    container.appendChild(dbgCard);
  }

  private renderTabSettings(container: HTMLElement, state: UsageMeterState): void {
    const s = state.settings;
    const card = h(
      'div',
      { className: 'asum-card' },
      h('div', { className: 'asum-card-title' }, h('span', {}, 'Plan, Billing & Tracking Configuration'))
    );

    card.appendChild(
      h(
        'div',
        { className: 'asum-form-row' },
        h(
          'div',
          {},
          h('strong', {}, 'Current Plan Tier'),
          h(
            'div',
            { className: 'asum-muted' },
            s.planSource === 'auto'
              ? `Auto-detected from AI Studio UI${s.detectedPlan ? ` (${s.detectedPlan})` : ' (open left sidebar to detect)'}`
              : `Manual override${s.detectedPlan ? ` (UI badge shows ${s.detectedPlan})` : ''}`
          )
        ),
        h(
          'div',
          { className: 'asum-flex' },
          h(
            'select',
            {
              className: 'asum-select',
              value: s.plan,
              onChange: (e: Event) => {
                const val = (e.target as HTMLSelectElement).value as PlanTier;
                void this.cb.mutateState((st) => {
                  st.settings.plan = val;
                  st.settings.planSource = 'manual';
                });
              },
            },
            (['FREE', 'PRO', 'ULTRA'] as PlanTier[]).map((p) =>
              h(
                'option',
                { value: p, selected: s.plan === p },
                `${p} ($${(s.planCaps[p]?.monthlyUsd ?? 0).toFixed(2)}/mo)`
              )
            )
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'asum-btn asum-btn-sm',
              title: 'Detect plan tier from the AI Studio sidebar badge',
              onClick: () => {
                const found = this.cb.syncPlanFromDom(true);
                if (found) {
                  this.cb.toast(`Detected plan tier from AI Studio: ${found}`, {
                    level: 'info',
                    durationMs: 3500,
                  });
                } else {
                  void this.cb.mutateState((st) => {
                    st.settings.planSource = 'auto';
                  });
                  this.cb.toast(
                    'Auto-detect enabled — expand the left AI Studio sidebar if your plan badge is hidden.',
                    { level: 'warn', durationMs: 5000 }
                  );
                }
              },
            },
            'Auto-detect'
          )
        )
      )
    );

    card.appendChild(
      h(
        'div',
        { className: 'asum-form-row' },
        h(
          'div',
          {},
          h('strong', {}, 'Billing Cycle Start Date'),
          h('div', { className: 'asum-muted' }, 'Used for 30-day pace and cycle value audit')
        ),
        h('input', {
          className: 'asum-input asum-mono',
          type: 'date',
          value: s.billingStart,
          onChange: (e: Event) => {
            const val = (e.target as HTMLInputElement).value;
            if (val) {
              void this.cb.mutateState((st) => {
                st.settings.billingStart = val;
              });
            }
          },
        })
      )
    );

    card.appendChild(
      h(
        'div',
        { className: 'asum-form-row' },
        h(
          'div',
          {},
          h('strong', {}, 'Daily Reset Timezone'),
          h('div', { className: 'asum-muted' }, 'AI Studio resets daily quotas at midnight Pacific')
        ),
        h(
          'select',
          {
            className: 'asum-select',
            value: s.timezoneMode,
            onChange: (e: Event) => {
              const val = (e.target as HTMLSelectElement).value as TimezoneMode;
              void this.cb.mutateState((st) => {
                st.settings.timezoneMode = val;
              });
            },
          },
          h(
            'option',
            { value: 'pacific', selected: s.timezoneMode === 'pacific' },
            'America/Los_Angeles (Auto PST/PDT)'
          ),
          h(
            'option',
            { value: 'fixed_pst', selected: s.timezoneMode === 'fixed_pst' },
            'Fixed UTC-8 (PST year-round)'
          )
        )
      )
    );

    const addToggle = (
      title: string,
      desc: string,
      prop: 'countSafetyBlocks' | 'countCrashes5xx' | 'autoSaveLockout'
    ) => {
      card.appendChild(
        h(
          'div',
          { className: 'asum-form-row' },
          h('div', {}, h('strong', {}, title), h('div', { className: 'asum-muted' }, desc)),
          h('input', {
            type: 'checkbox',
            role: 'switch',
            className: 'aispp-switch',
            checked: Boolean(s[prop]),
            onChange: (e: Event) => {
              const checked = (e.target as HTMLInputElement).checked;
              void this.cb.mutateState((st) => {
                st.settings[prop] = checked;
              });
            },
          })
        )
      );
    };

    addToggle(
      'Count Safety Blocks toward daily cap',
      'Empirically confirmed: safety-blocked prompts still deduct input tokens from your daily ceiling.',
      'countSafetyBlocks'
    );
    addToggle(
      'Count 500/503 crashes toward daily cap',
      'Off by default (tracked separately in stats).',
      'countCrashes5xx'
    );
    addToggle(
      'Auto-learn cap on daily lockout detection',
      'Automatically saves the daily cap when a daily limit RPC or lockout modal is detected (with Undo toast).',
      'autoSaveLockout'
    );

    container.appendChild(card);

    const capsCard = h(
      'div',
      { className: 'asum-card' },
      h(
        'div',
        { className: 'asum-card-title' },
        h('span', {}, 'Baseline Plan Caps (Fallback before a model cap is learned)')
      )
    );

    for (const tier of ['FREE', 'PRO', 'ULTRA'] as PlanTier[]) {
      const pc = s.planCaps[tier] || DEFAULT_PLAN_CAPS[tier];
      capsCard.appendChild(
        h(
          'div',
          { className: 'asum-form-row' },
          h('strong', {}, tier),
          h(
            'div',
            { className: 'asum-flex' },
            h('span', { className: 'asum-muted' }, 'Raw (M):'),
            h('input', {
              className: 'asum-input asum-mono',
              type: 'number',
              step: '0.1',
              style: { width: '80px' },
              value: (pc.raw / 1_000_000).toFixed(1),
              onChange: (e: Event) => {
                const v = parseFloat((e.target as HTMLInputElement).value);
                if (v > 0) {
                  void this.cb.mutateState((st) => {
                    st.settings.planCaps[tier].raw = Math.round(v * 1_000_000);
                  });
                }
              },
            }),
            h('span', { className: 'asum-muted' }, '5x (M):'),
            h('input', {
              className: 'asum-input asum-mono',
              type: 'number',
              step: '0.1',
              style: { width: '80px' },
              value: (pc.weighted / 1_000_000).toFixed(1),
              onChange: (e: Event) => {
                const v = parseFloat((e.target as HTMLInputElement).value);
                if (v > 0) {
                  void this.cb.mutateState((st) => {
                    st.settings.planCaps[tier].weighted = Math.round(v * 1_000_000);
                  });
                }
              },
            }),
            h('span', { className: 'asum-muted' }, '$/mo:'),
            h('input', {
              className: 'asum-input asum-mono',
              type: 'number',
              step: '0.01',
              style: { width: '75px' },
              value: pc.monthlyUsd.toFixed(2),
              onChange: (e: Event) => {
                const v = parseFloat((e.target as HTMLInputElement).value);
                if (v >= 0) {
                  void this.cb.mutateState((st) => {
                    st.settings.planCaps[tier].monthlyUsd = v;
                  });
                }
              },
            })
          )
        )
      );
    }
    container.appendChild(capsCard);

    container.appendChild(this.renderModelPricingCard(state));

    container.appendChild(
      h(
        'div',
        { className: 'asum-card' },
        h('div', { className: 'asum-card-title' }, h('span', {}, 'Data Management')),
        h(
          'div',
          { className: 'asum-flex' },
          h(
            'button',
            {
              type: 'button',
              className: 'asum-btn',
              onClick: () => {
                void this.cb.mutateState((st) => {
                  st.settings.hudPos = null;
                  st.settings.hudCollapsed = false;
                });
              },
            },
            'Reset HUD Position'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'asum-btn asum-btn-danger',
              onClick: () => {
                const today = getResetCountdown(state.settings.timezoneMode).todayStr;
                if (window.confirm(`Clear all turns recorded for today (${today})?`)) {
                  void this.cb.mutateState((st) => {
                    st.turns = st.turns.filter((t) => t.pstDay !== today);
                  });
                }
              },
            },
            "Clear Today's Turns"
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'asum-btn asum-btn-danger',
              onClick: () => {
                if (
                  window.confirm(
                    'Erase ALL turns, lockout history, learned caps, and settings?'
                  )
                ) {
                  void this.cb.mutateState(
                    (st) => {
                      Object.assign(st, createEmptyMeterState());
                    },
                    { allowOverwriteCorrupted: true, immediateRender: true }
                  );
                  this.cb.syncPlanFromDom(true);
                }
              },
            },
            'Factory Reset All Data'
          )
        )
      )
    );
  }

  private renderModelPricingCard(state: UsageMeterState): HTMLElement {
    const customPricing = state.settings.customPricing ?? {};
    const customKeys = Object.keys(customPricing);

    const lastUsedTs = new Map<string, number>();
    const trackedModels = new Set<string>();
    const customModels = new Set<string>();

    const recordSeen = (rawModel: string | undefined, ts = 0): void => {
      const m = normalizeModel(rawModel);
      if (!m || m === 'unknown') return;
      trackedModels.add(m);
      if (ts > 0 && ts > (lastUsedTs.get(m) ?? 0)) {
        lastUsedTs.set(m, ts);
      }
    };

    for (const t of state.turns) recordSeen(t.model, t.ts || 0);
    for (const lo of state.lockouts) recordSeen(lo.model, lo.ts || 0);
    for (const key of Object.keys(state.customCaps)) recordSeen(key.split('::')[1]);
    for (const key of Object.keys(state.learnedCaps)) recordSeen(key.split('::')[1]);
    for (const key of customKeys) {
      const m = normalizeModel(key);
      if (m && m !== 'unknown') customModels.add(m);
    }

    const coreIndex = new Map<string, number>();
    CORE_PRICING_MODELS.forEach((m, idx) => coreIndex.set(m, idx));

    const unionModels = Array.from(
      new Set<string>([...trackedModels, ...customModels, ...CORE_PRICING_MODELS])
    );

    const modelPriority = (m: string): number => {
      if ((lastUsedTs.get(m) ?? 0) > 0) return 3;
      if (customModels.has(m)) return 2;
      if (trackedModels.has(m)) return 1;
      return 0;
    };

    unionModels.sort((a, b) => {
      const pa = modelPriority(a);
      const pb = modelPriority(b);
      if (pa !== pb) return pb - pa;
      if (pa === 3) {
        const tsDiff = (lastUsedTs.get(b) ?? 0) - (lastUsedTs.get(a) ?? 0);
        if (tsDiff !== 0) return tsDiff;
        if (customModels.has(a) !== customModels.has(b)) return customModels.has(a) ? -1 : 1;
      }
      if (pa === 0) {
        return (coreIndex.get(a) ?? 999) - (coreIndex.get(b) ?? 999);
      }
      return a.localeCompare(b);
    });

    const card = h(
      'div',
      { className: 'asum-card', 'data-section': 'model-api-pricing' },
      h(
        'div',
        { className: 'asum-card-title' },
        h('span', {}, 'Model API Pricing ($ per 1M tokens)'),
        h(
          'div',
          { className: 'asum-flex', style: { gap: '6px' } },
          h(
            'button',
            {
              type: 'button',
              className: `asum-btn asum-btn-sm${this.pricingJsonOpen ? ' asum-btn-primary' : ''}`,
              'aria-expanded': String(this.pricingJsonOpen),
              onClick: () => {
                this.pricingJsonOpen = !this.pricingJsonOpen;
                this.pricingJsonError = null;
                this.pricingJsonStatus = null;
                this.pricingJsonDraft = this.pricingJsonOpen
                  ? serializePricingMapToJson(unionModels, customPricing)
                  : null;
                this.render();
              },
            },
            'Edit JSON'
          ),
          customKeys.length > 0
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'asum-btn asum-btn-sm asum-btn-danger',
                  onClick: () => {
                    this.pricingJsonDraft = null;
                    this.pricingJsonError = null;
                    this.pricingJsonStatus = null;
                    void this.cb.mutateState(
                      (st) => {
                        st.settings.customPricing = {};
                      },
                      { immediateRender: true }
                    );
                    this.cb.toast('Reset all custom model pricing to defaults.', {
                      level: 'info',
                      durationMs: 3000,
                    });
                  },
                },
                'Reset All Pricing'
              )
            : null
        )
      ),
      h(
        'div',
        { className: 'asum-muted', style: { marginBottom: '8px', lineHeight: '1.4' } },
        'Edits update Est. API Value Today, ~75% cache estimates, and 30-day Billing Audit immediately. Out/Think applies to output and thinking tokens.'
      )
    );

    if (this.pricingJsonOpen) {
      const currentJson =
        this.pricingJsonDraft ?? serializePricingMapToJson(unionModels, customPricing);

      const errorEl = h(
        'div',
        {
          className: 'asum-pricing-json-error',
          role: 'alert',
          hidden: !this.pricingJsonError,
        },
        this.pricingJsonError ?? ''
      );

      const statusEl = h(
        'div',
        {
          className: 'asum-pricing-json-status',
          role: 'status',
          hidden: !this.pricingJsonStatus,
        },
        this.pricingJsonStatus ?? ''
      );

      const jsonTextarea = h('textarea', {
        className: 'asum-input asum-mono asum-pricing-json-textarea',
        spellcheck: false,
        rows: 10,
        'aria-label': 'Bulk model API pricing JSON',
        value: currentJson,
        onInput: (e: Event) => {
          this.pricingJsonDraft = (e.target as HTMLTextAreaElement).value;
          if (this.pricingJsonError) {
            this.pricingJsonError = null;
            errorEl.hidden = true;
            errorEl.textContent = '';
          }
        },
      });
      jsonTextarea.value = currentJson;

      const jsonPanel = h(
        'div',
        { className: 'asum-pricing-json-panel', 'data-section': 'model-pricing-json-editor' },
        h(
          'div',
          { className: 'asum-muted', style: { marginBottom: '6px', lineHeight: '1.4' } },
          'Format: { "model-id": { "input": 1.5, "output": 7.5 } } ($ per 1M tokens; inputPer1M / outputPer1M also accepted). Unchanged rates stay Default.'
        ),
        jsonTextarea,
        errorEl,
        statusEl,
        h(
          'div',
          { className: 'asum-pricing-json-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'asum-btn asum-btn-sm',
              onClick: () => {
                const textToCopy = jsonTextarea.value;
                void navigator.clipboard?.writeText(textToCopy);
                this.pricingJsonError = null;
                this.pricingJsonStatus = 'Copied JSON to clipboard';
                errorEl.hidden = true;
                errorEl.textContent = '';
                statusEl.hidden = false;
                statusEl.textContent = this.pricingJsonStatus;
                this.cb.toast('Copied model pricing JSON to clipboard.', {
                  level: 'info',
                  durationMs: 2500,
                });
              },
            },
            'Copy JSON'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'asum-btn asum-btn-primary asum-btn-sm',
              onClick: () => {
                const parsed = parseAndValidatePricingJson(jsonTextarea.value);
                if (!parsed.ok) {
                  this.pricingJsonError = parsed.error;
                  this.pricingJsonStatus = null;
                  errorEl.hidden = false;
                  errorEl.textContent = parsed.error;
                  statusEl.hidden = true;
                  statusEl.textContent = '';
                  return;
                }
                const nextCustom = parsed.customPricing;
                const statusMsg = `Applied ${parsed.totalModels} ${parsed.totalModels === 1 ? 'model' : 'models'}${parsed.customCount > 0 ? ` (${parsed.customCount} custom)` : ' (all defaults)'}`;
                this.pricingJsonError = null;
                this.pricingJsonStatus = statusMsg;
                this.pricingJsonDraft = null;
                void this.cb.mutateState(
                  (st) => {
                    st.settings.customPricing = nextCustom;
                  },
                  { immediateRender: true }
                );
                this.cb.toast(statusMsg, { level: 'info', durationMs: 3000 });
              },
            },
            'Apply JSON'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'asum-btn asum-btn-sm asum-btn-danger',
              onClick: () => {
                this.pricingJsonError = null;
                this.pricingJsonDraft = null;
                this.pricingJsonStatus = 'Reset all models to defaults';
                void this.cb.mutateState(
                  (st) => {
                    st.settings.customPricing = {};
                  },
                  { immediateRender: true }
                );
                this.cb.toast('Reset all custom model pricing to defaults.', {
                  level: 'info',
                  durationMs: 3000,
                });
              },
            },
            'Reset All to Defaults'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'asum-btn asum-btn-sm',
              onClick: () => {
                this.pricingJsonOpen = false;
                this.pricingJsonDraft = null;
                this.pricingJsonError = null;
                this.pricingJsonStatus = null;
                this.render();
              },
            },
            'Close'
          )
        )
      );

      card.appendChild(jsonPanel);
    }

    const listEl = h('div', { className: 'asum-pricing-list' });
    for (const modelId of unionModels) {
      const pricing = getModelPricing(modelId, customPricing);
      const pricingNote = MODEL_PRICING_NOTES[modelId];

      const saveRateChange = (field: 'inputPer1M' | 'outputPer1M', rawValue: string) => {
        const parsed = parseFloat(rawValue);
        if (!Number.isFinite(parsed) || parsed < 0) {
          this.render();
          return;
        }
        this.pricingJsonDraft = null;
        void this.cb.mutateState(
          (st) => {
            if (!st.settings.customPricing) st.settings.customPricing = {};
            const current = getModelPricing(modelId, st.settings.customPricing);
            const nextRate = {
              inputPer1M: field === 'inputPer1M' ? parsed : current.inputPer1M,
              outputPer1M: field === 'outputPer1M' ? parsed : current.outputPer1M,
            };
            if (isDefaultModelRate(modelId, nextRate)) {
              delete st.settings.customPricing[modelId];
            } else {
              st.settings.customPricing[modelId] = nextRate;
            }
          },
          { immediateRender: true }
        );
      };

      const inInput = h('input', {
        className: 'asum-input asum-mono asum-pricing-input',
        type: 'number',
        step: '0.01',
        min: '0',
        'aria-label': `${modelId} input price per 1M tokens`,
        value: formatRateInput(pricing.inputPer1M),
        onChange: (e: Event) => {
          saveRateChange('inputPer1M', (e.target as HTMLInputElement).value);
        },
      });

      const outInput = h('input', {
        className: 'asum-input asum-mono asum-pricing-input',
        type: 'number',
        step: '0.01',
        min: '0',
        'aria-label': `${modelId} output and thinking price per 1M tokens`,
        value: formatRateInput(pricing.outputPer1M),
        onChange: (e: Event) => {
          saveRateChange('outputPer1M', (e.target as HTMLInputElement).value);
        },
      });

      const actionSlot = h(
        'div',
        { className: 'asum-pricing-action-slot' },
        pricing.isCustom
          ? h(
              'button',
              {
                type: 'button',
                className: 'asum-btn asum-btn-sm',
                title: `Revert ${modelId} to built-in default pricing`,
                onClick: () => {
                  this.pricingJsonDraft = null;
                  void this.cb.mutateState(
                    (st) => {
                      if (st.settings.customPricing) {
                        delete st.settings.customPricing[modelId];
                      }
                    },
                    { immediateRender: true }
                  );
                  this.cb.toast(`Reverted ${modelId} pricing to default.`, {
                    level: 'info',
                    durationMs: 2500,
                  });
                },
              },
              'Reset'
            )
          : null
      );

      listEl.appendChild(
        h(
          'div',
          { className: 'asum-pricing-row', 'data-pricing-model': modelId },
          h(
            'div',
            { className: 'asum-pricing-meta' },
            h('span', { className: 'asum-mono asum-pricing-model' }, modelId),
            h(
              'span',
              {
                className: pricing.isCustom
                  ? 'asum-badge asum-badge-amber'
                  : 'asum-badge asum-badge-slate',
              },
              pricing.isCustom ? 'Custom' : 'Default'
            ),
            pricingNote
              ? h(
                  'span',
                  {
                    className: 'asum-pricing-note',
                    title: pricingNote,
                  },
                  pricingNote
                )
              : null
          ),
          h(
            'div',
            { className: 'asum-pricing-controls' },
            h(
              'label',
              { className: 'asum-pricing-field' },
              h('span', { className: 'asum-muted' }, 'In ($/1M)'),
              inInput
            ),
            h(
              'label',
              { className: 'asum-pricing-field' },
              h('span', { className: 'asum-muted' }, 'Out/Think ($/1M)'),
              outInput
            ),
            actionSlot
          )
        )
      );
    }
    card.appendChild(listEl);

    // Inline "+ Add Model" row
    const newModelInput = h('input', {
      className: 'asum-input asum-mono asum-pricing-model-input',
      type: 'text',
      placeholder: 'Model ID (e.g. gemini-5-pro)',
      'aria-label': 'Add custom pricing model ID',
    });
    const newInInput = h('input', {
      className: 'asum-input asum-mono asum-pricing-input',
      type: 'number',
      step: '0.01',
      min: '0',
      placeholder: '3.00',
      'aria-label': 'New model input price per 1M tokens',
    });
    const newOutInput = h('input', {
      className: 'asum-input asum-mono asum-pricing-input',
      type: 'number',
      step: '0.01',
      min: '0',
      placeholder: '15.00',
      'aria-label': 'New model output and thinking price per 1M tokens',
    });

    const handleAddModel = () => {
      const canonical = normalizeModel(newModelInput.value);
      if (!canonical || canonical === 'unknown') {
        this.cb.toast('Enter a valid model ID (e.g. gemini-5-pro).', {
          level: 'warn',
          durationMs: 3000,
        });
        return;
      }
      const inVal = parseFloat(newInInput.value);
      const outVal = parseFloat(newOutInput.value);
      if (!Number.isFinite(inVal) || inVal < 0 || !Number.isFinite(outVal) || outVal < 0) {
        this.cb.toast('Enter valid non-negative In and Out/Think rates.', {
          level: 'warn',
          durationMs: 3000,
        });
        return;
      }
      this.pricingJsonDraft = null;
      void this.cb.mutateState(
        (st) => {
          if (!st.settings.customPricing) st.settings.customPricing = {};
          const nextRate = {
            inputPer1M: inVal,
            outputPer1M: outVal,
          };
          if (isDefaultModelRate(canonical, nextRate)) {
            delete st.settings.customPricing[canonical];
          } else {
            st.settings.customPricing[canonical] = nextRate;
          }
        },
        { immediateRender: true }
      );
      this.cb.toast(
        `Saved custom pricing for ${canonical} ($${formatRateCompact(inVal)}/$${formatRateCompact(outVal)} per 1M).`,
        { level: 'info', durationMs: 3000 }
      );
    };

    const onAddKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleAddModel();
      }
    };
    newModelInput.addEventListener('keydown', onAddKeyDown);
    newInInput.addEventListener('keydown', onAddKeyDown);
    newOutInput.addEventListener('keydown', onAddKeyDown);

    card.appendChild(
      h(
        'div',
        { className: 'asum-pricing-add-row' },
        h(
          'div',
          { className: 'asum-pricing-meta' },
          h('span', { className: 'asum-muted', style: { fontWeight: '600' } }, '+ Add Model'),
          newModelInput
        ),
        h(
          'div',
          { className: 'asum-pricing-controls' },
          h(
            'label',
            { className: 'asum-pricing-field' },
            h('span', { className: 'asum-muted' }, 'In ($/1M)'),
            newInInput
          ),
          h(
            'label',
            { className: 'asum-pricing-field' },
            h('span', { className: 'asum-muted' }, 'Out/Think ($/1M)'),
            newOutInput
          ),
          h(
            'div',
            { className: 'asum-pricing-action-slot' },
            h(
              'button',
              {
                type: 'button',
                className: 'asum-btn asum-btn-primary asum-btn-sm',
                onClick: handleAddModel,
              },
              'Add'
            )
          )
        )
      )
    );

    return card;
  }
}
