import { BUILD_COMMIT, BUILD_TIME, formatCompactBuildTag, formatVersionWithBuild } from '../build-info';
import type {
  DiagnosticReportMeta,
  DomPickerResult,
  HealthAnomaly,
  HealthCategory,
  HealthCheckSnapshot,
  HealthMonitorApi,
  HealthSummary,
  PersistedHealthEvent,
} from '../types';
import { clearChildren, h } from './dom';
import type { ShadowHostManager } from './shadow-host';

const HEALTH_DIALOG_ID = '__core:health-modal';

type HealthModalTab = 'live' | 'history';

const CATEGORY_GROUPS: Array<{ key: HealthCategory; title: string }> = [
  { key: 'core', title: 'Core & Bridge' },
  { key: 'dom', title: 'AI Studio DOM' },
  { key: 'network', title: 'Network & Capture' },
  { key: 'plugin', title: 'Plugins' },
];

export interface HealthModalOptions {
  health: HealthMonitorApi;
  ui: ShadowHostManager;
  getReportMeta: (includeDomSnapshot: boolean) => DiagnosticReportMeta;
  /** Optional 1-click sanitized DOM element picker callback injected by the entrypoint. */
  onPickElement?: () => Promise<DomPickerResult>;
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

function formatClockTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return new Date(ts).toISOString().slice(11, 19);
  }
}

function formatDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return new Date(ts).toISOString().slice(0, 16).replace('T', ' ');
  }
}

function statusIconForCheck(status: HealthCheckSnapshot['status']): string {
  if (status === 'ok') return '✅';
  if (status === 'warn') return '⚠️';
  if (status === 'error') return '❌';
  return '⏭';
}

function severityBadgeLabel(event: PersistedHealthEvent): string {
  if (event.kind === 'error') return 'ERROR';
  return event.severity === 'fail' ? 'FAIL' : 'WARN';
}

function severityRowClass(event: PersistedHealthEvent): string {
  return event.severity === 'fail' ? 'is-error' : 'is-warn';
}

function isEventActiveInSummary(event: PersistedHealthEvent, summary: HealthSummary): boolean {
  const dismissedSet = new Set(summary.dismissedIds);
  if (event.kind === 'check-warn' || event.kind === 'check-fail') {
    return summary.checks.some(
      (c) =>
        c.id === event.sourceId &&
        (c.status === 'warn' || c.status === 'error') &&
        !dismissedSet.has(c.id)
    );
  }
  return summary.anomalies.some(
    (a) => a.id === event.sourceId && !dismissedSet.has(a.id)
  );
}

export class HealthDiagnosticsModal {
  private readonly health: HealthMonitorApi;
  private readonly ui: ShadowHostManager;
  private readonly getReportMeta: (includeDomSnapshot: boolean) => DiagnosticReportMeta;
  private readonly onPickElement: (() => Promise<DomPickerResult>) | null;

  private dialogEl: HTMLDialogElement | null = null;
  private statusBadgeEl: HTMLSpanElement | null = null;
  private buildMetaEl: HTMLSpanElement | null = null;
  private pickBtn: HTMLButtonElement | null = null;
  private runBtn: HTMLButtonElement | null = null;
  private copyBtn: HTMLButtonElement | null = null;
  private liveTabBtn: HTMLButtonElement | null = null;
  private historyTabBtn: HTMLButtonElement | null = null;
  private bodyEl: HTMLDivElement | null = null;
  private unsubHealth: (() => void) | null = null;
  private copyResetTimerId: number | null = null;
  private copiedFeedback = false;
  private picking = false;
  private disposed = false;
  private activeTab: HealthModalTab = 'live';

  constructor(opts: HealthModalOptions) {
    this.health = opts.health;
    this.ui = opts.ui;
    this.getReportMeta = opts.getReportMeta;
    this.onPickElement = opts.onPickElement ?? null;

    this.unsubHealth = this.health.subscribe((summary) => {
      if (this.dialogEl?.open) {
        this.render(summary);
      }
    });
  }

  isOpen(): boolean {
    return Boolean(this.dialogEl?.open);
  }

  open(initialTab?: HealthModalTab): void {
    this.ensureDialog();
    if (!this.dialogEl) return;

    if (initialTab) {
      this.activeTab = initialTab;
    }

    if (!this.dialogEl.open) {
      if (typeof this.dialogEl.showModal === 'function') {
        this.dialogEl.showModal();
      } else {
        this.dialogEl.setAttribute('open', '');
      }
    }

    const summary = this.health.getSummary();
    this.render(summary);

    if (summary.lastRunAt === null && !summary.running) {
      void this.health.runAllChecks();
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
    this.disposed = true;
    this.unsubHealth?.();
    this.unsubHealth = null;
    if (this.copyResetTimerId !== null) {
      window.clearTimeout(this.copyResetTimerId);
      this.copyResetTimerId = null;
    }
    this.ui.unmountDialog(HEALTH_DIALOG_ID);
    this.dialogEl = null;
    this.statusBadgeEl = null;
    this.buildMetaEl = null;
    this.pickBtn = null;
    this.runBtn = null;
    this.copyBtn = null;
    this.liveTabBtn = null;
    this.historyTabBtn = null;
    this.bodyEl = null;
  }

  private ensureDialog(): void {
    if (this.dialogEl) return;

    const titleId = 'aispp-health-modal-title';

    this.statusBadgeEl = h(
      'span',
      { className: 'aispp-health-status-pill is-ok' },
      'All Systems Healthy'
    );

    this.buildMetaEl = h('span', { className: 'aispp-health-build-meta' }, '');
    this.syncBuildMeta();

    this.pickBtn = this.onPickElement
      ? h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-sm',
            dataset: { action: 'pick-element' },
            title: 'Click any page element to copy its sanitized DOM structure',
            onClick: () => {
              void this.handlePickElement();
            },
          },
          '🎯 Pick Element'
        )
      : null;

    this.runBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        onClick: () => {
          void this.health.runAllChecks();
        },
      },
      'Run Checks Now'
    );

    this.copyBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-btn-primary',
        onClick: () => {
          void this.handleCopyReport();
        },
      },
      '📋 Copy AI Fix Report'
    );

    const closeBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-icon-btn',
        'aria-label': 'Close Diagnostics',
        autofocus: true,
        onClick: () => this.close(),
      },
      '✕'
    );

    const header = h(
      'div',
      { className: 'aispp-health-head' },
      h(
        'div',
        { className: 'aispp-health-head-left' },
        h(
          'h2',
          { id: titleId, className: 'aispp-health-title' },
          h('span', { 'aria-hidden': 'true' }, '🩺'),
          h('span', {}, 'Diagnostics')
        ),
        this.buildMetaEl,
        this.statusBadgeEl
      ),
      h(
        'div',
        { className: 'aispp-health-head-actions' },
        this.pickBtn,
        this.runBtn,
        this.copyBtn,
        closeBtn
      )
    );

    this.liveTabBtn = h(
      'button',
      {
        type: 'button',
        role: 'tab',
        className: 'aispp-health-tab is-active',
        'aria-selected': 'true',
        dataset: { tab: 'live' },
        onClick: () => this.switchTab('live'),
      },
      'Live Status'
    );

    this.historyTabBtn = h(
      'button',
      {
        type: 'button',
        role: 'tab',
        className: 'aispp-health-tab',
        'aria-selected': 'false',
        dataset: { tab: 'history' },
        onClick: () => this.switchTab('history'),
      },
      'Issue History (0)'
    );

    const tabs = h(
      'div',
      { className: 'aispp-health-tabs', role: 'tablist', 'aria-label': 'Diagnostics views' },
      this.liveTabBtn,
      this.historyTabBtn
    );

    this.bodyEl = h('div', { className: 'aispp-health-body' });

    const footer = h(
      'div',
      { className: 'aispp-health-foot' },
      h(
        'span',
        { className: 'aispp-health-privacy' },
        'Diagnostic reports include structural tags & error details only — zero chat text, emails, or prompt IDs.'
      )
    );

    const dialog = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-health-dialog',
        'aria-labelledby': titleId,
        closedby: 'any',
      },
      header,
      tabs,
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
    this.ui.mountDialog(HEALTH_DIALOG_ID, dialog);
  }

  private syncBuildMeta(): void {
    if (!this.buildMetaEl) return;
    let version = 'unknown';
    let commit = BUILD_COMMIT;
    let builtAt = BUILD_TIME;
    try {
      const meta = this.getReportMeta(false);
      if (meta.version) version = meta.version;
      if (meta.buildCommit) commit = meta.buildCommit;
      if (meta.buildTime) builtAt = meta.buildTime;
    } catch {
      // Fallback to module-level build info
    }
    const tag = formatCompactBuildTag(commit);
    this.buildMetaEl.textContent = tag ? `v${version} · build ${tag}` : `v${version}`;
    this.buildMetaEl.title = formatVersionWithBuild(version, commit, builtAt);
  }

  private switchTab(tab: HealthModalTab): void {
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    this.render(this.health.getSummary());
  }

  private async handlePickElement(): Promise<void> {
    if (!this.onPickElement || this.picking) return;
    this.picking = true;
    const wasOpen = this.isOpen();
    const prevTab = this.activeTab;

    if (wasOpen) {
      this.close();
    }

    try {
      const result = await this.onPickElement();
      if (this.disposed) return;

      if (!result.canceled && result.payloadJson) {
        const copied = await copyTextToClipboard(result.payloadJson);
        if (copied) {
          const levels = result.levels ?? 0;
          this.ui.toast(`Copied sanitized DOM structure (${levels} levels)`, {
            level: 'info',
            durationMs: 2800,
          });
        } else {
          this.ui.toast('Clipboard copy unavailable in this browser context', {
            level: 'warn',
            durationMs: 2600,
          });
        }
      }
    } catch {
      if (!this.disposed) {
        this.ui.toast('Element picker could not inspect target', {
          level: 'warn',
          durationMs: 2600,
        });
      }
    } finally {
      this.picking = false;
      if (!this.disposed && wasOpen && this.dialogEl) {
        this.open(prevTab);
        this.pickBtn?.focus();
      }
    }
  }

  private async handleCopyReport(): Promise<void> {
    const meta = this.getReportMeta(true);
    const report = this.health.buildDiagnosticReport(meta);
    const ok = await copyTextToClipboard(report);

    if (ok) {
      this.copiedFeedback = true;
      if (this.copyBtn) {
        this.copyBtn.textContent = '✓ Copied!';
      }
      if (this.copyResetTimerId !== null) {
        window.clearTimeout(this.copyResetTimerId);
      }
      this.copyResetTimerId = window.setTimeout(() => {
        this.copyResetTimerId = null;
        this.copiedFeedback = false;
        if (this.copyBtn) {
          this.copyBtn.textContent = '📋 Copy AI Fix Report';
        }
      }, 2000);
      this.ui.toast('Copied PII-safe AI Fix Report to clipboard', {
        level: 'info',
        durationMs: 2400,
      });
    } else {
      this.ui.toast('Clipboard copy unavailable in this browser context', {
        level: 'warn',
        durationMs: 2600,
      });
    }
  }

  private async copyWithButtonFeedback(
    btn: HTMLButtonElement,
    originalLabel: string,
    text: string,
    toastMessage: string
  ): Promise<void> {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      btn.textContent = '✓ Copied!';
      window.setTimeout(() => {
        if (btn.isConnected) {
          btn.textContent = originalLabel;
        }
      }, 1800);
      this.ui.toast(toastMessage, { level: 'info', durationMs: 2200 });
    } else {
      this.ui.toast('Clipboard copy unavailable in this browser context', {
        level: 'warn',
        durationMs: 2600,
      });
    }
  }

  private render(summary: HealthSummary): void {
    if (!this.bodyEl || !this.statusBadgeEl || !this.runBtn) return;

    this.syncBuildMeta();
    const history = this.health.getHistory();

    // Update overall header badge (always reflects live status only)
    if (summary.overall === 'error') {
      this.statusBadgeEl.className = 'aispp-health-status-pill is-error';
      this.statusBadgeEl.textContent = `${summary.activeIssueCount} Error${summary.activeIssueCount === 1 ? '' : 's'}`;
    } else if (summary.overall === 'warn') {
      this.statusBadgeEl.className = 'aispp-health-status-pill is-warn';
      this.statusBadgeEl.textContent = `${summary.activeIssueCount} Drift Warning${summary.activeIssueCount === 1 ? '' : 's'}`;
    } else {
      this.statusBadgeEl.className = 'aispp-health-status-pill is-ok';
      this.statusBadgeEl.textContent = 'All Systems Healthy';
    }

    this.runBtn.disabled = summary.running;
    this.runBtn.textContent = summary.running ? 'Running…' : 'Run Checks Now';
    if (this.copyBtn && !this.copiedFeedback) {
      this.copyBtn.textContent = '📋 Copy AI Fix Report';
    }

    if (this.liveTabBtn && this.historyTabBtn) {
      const liveActive = this.activeTab === 'live';
      this.liveTabBtn.classList.toggle('is-active', liveActive);
      this.liveTabBtn.setAttribute('aria-selected', String(liveActive));

      this.historyTabBtn.classList.toggle('is-active', !liveActive);
      this.historyTabBtn.setAttribute('aria-selected', String(!liveActive));
      this.historyTabBtn.textContent = `Issue History (${history.length})`;
    }

    clearChildren(this.bodyEl);

    if (this.activeTab === 'history') {
      this.renderHistoryTab(history, summary);
    } else {
      this.renderLiveTab(summary);
    }
  }

  private renderLiveTab(summary: HealthSummary): void {
    if (!this.bodyEl) return;
    const dismissedSet = new Set(summary.dismissedIds);

    // Top meta bar (last checked time + restore dismissed button)
    const metaRow = h(
      'div',
      { className: 'aispp-health-meta-bar' },
      h(
        'span',
        { className: 'aispp-health-meta-text' },
        summary.running
          ? 'Running live probes…'
          : summary.lastRunAt
            ? `Last checked at ${formatClockTime(summary.lastRunAt)}`
            : 'Checks not yet run'
      ),
      summary.dismissedIds.length > 0
        ? h(
            'button',
            {
              type: 'button',
              className: 'aispp-btn aispp-btn-sm',
              onClick: () => this.health.undismissAll(),
            },
            `Restore Dismissed (${summary.dismissedIds.length})`
          )
        : null
    );
    this.bodyEl.appendChild(metaRow);

    // Checks grouped by category
    const hasAnyChecks = summary.checks.length > 0;
    if (!hasAnyChecks) {
      this.bodyEl.appendChild(
        h(
          'div',
          { className: 'aispp-health-empty' },
          summary.running
            ? 'Running runtime checks…'
            : 'Click "Run Checks Now" to verify AI Studio contracts.'
        )
      );
    } else {
      for (const group of CATEGORY_GROUPS) {
        const items = summary.checks.filter((c) => c.category === group.key);
        if (items.length === 0) continue;

        const list = h(
          'div',
          { className: 'aispp-health-list' },
          items.map((check) => this.renderCheckRow(check, dismissedSet.has(check.id)))
        );

        this.bodyEl.appendChild(
          h(
            'section',
            { className: 'aispp-health-section' },
            h('h3', { className: 'aispp-health-section-title' }, group.title),
            list
          )
        );
      }
    }

    // Anomalies & Error Log section
    const anomalySectionHead = h(
      'div',
      { className: 'aispp-health-section-head' },
      h(
        'h3',
        { className: 'aispp-health-section-title' },
        `Anomalies & Error Log (${summary.anomalies.length})`
      ),
      summary.anomalies.length > 0
        ? h(
            'button',
            {
              type: 'button',
              className: 'aispp-btn aispp-btn-sm',
              onClick: () => this.health.clearAllAnomalies(),
            },
            'Clear Log'
          )
        : null
    );

    const anomalyBody =
      summary.anomalies.length === 0
        ? h(
            'div',
            { className: 'aispp-health-empty' },
            'No runtime anomalies or plugin errors recorded in this session.'
          )
        : h(
            'div',
            { className: 'aispp-health-list' },
            summary.anomalies.map((item) =>
              this.renderAnomalyRow(item, dismissedSet.has(item.id))
            )
          );

    this.bodyEl.appendChild(
      h('section', { className: 'aispp-health-section' }, anomalySectionHead, anomalyBody)
    );
  }

  private renderHistoryTab(history: PersistedHealthEvent[], summary: HealthSummary): void {
    if (!this.bodyEl) return;

    const copyFullBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        disabled: history.length === 0,
        onClick: () => {
          void this.copyWithButtonFeedback(
            copyFullBtn,
            'Copy Full History',
            this.health.buildHistoryReport(),
            'Copied persisted issue history to clipboard'
          );
        },
      },
      'Copy Full History'
    );

    const clearHistoryBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-btn-danger',
        disabled: history.length === 0,
        onClick: () => {
          void this.health.clearHistory().then(() => {
            this.ui.toast('Cleared persisted issue history', { level: 'info', durationMs: 2000 });
          });
        },
      },
      'Clear History'
    );

    const toolbar = h(
      'div',
      { className: 'aispp-health-history-bar' },
      h(
        'span',
        { className: 'aispp-health-history-note' },
        'Saved locally across page reloads (PII-scrubbed, max 75). Reloading never clears this log.'
      ),
      h('div', { className: 'aispp-health-history-actions' }, copyFullBtn, clearHistoryBtn)
    );
    this.bodyEl.appendChild(toolbar);

    if (history.length === 0) {
      this.bodyEl.appendChild(
        h('div', { className: 'aispp-health-empty' }, 'No past warnings or errors recorded.')
      );
      return;
    }

    const list = h(
      'div',
      { className: 'aispp-health-list' },
      history.map((event) => this.renderHistoryCard(event, isEventActiveInSummary(event, summary)))
    );
    this.bodyEl.appendChild(list);
  }

  private renderHistoryCard(event: PersistedHealthEvent, isActiveNow: boolean): HTMLElement {
    const severityText = severityBadgeLabel(event);
    const severityPillCls =
      event.severity === 'fail'
        ? 'aispp-health-sev-pill is-error'
        : 'aispp-health-sev-pill is-warn';

    const copyCardBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        onClick: () => {
          const report = this.health.buildIncidentReport(event.id);
          void this.copyWithButtonFeedback(
            copyCardBtn,
            'Copy',
            report,
            'Copied incident report to clipboard'
          );
        },
      },
      'Copy'
    );

    const metaParts: string[] = [`Last: ${formatDateTime(event.lastSeenAt)}`];
    if (event.count > 1) {
      metaParts.push(`First: ${formatDateTime(event.firstSeenAt)}`);
    }
    metaParts.push(`Route: ${event.route}`);
    metaParts.push(`v${event.version}`);
    const buildTag = formatCompactBuildTag(event.buildCommit ?? '');
    if (buildTag) {
      metaParts.push(`build ${buildTag}`);
    }

    const traceDetails = event.trace
      ? h(
          'details',
          { className: 'aispp-health-snapshot-details' },
          h('summary', { className: 'aispp-health-snapshot-summary' }, 'Structural Trace'),
          h('pre', { className: 'aispp-health-snapshot-pre' }, event.trace)
        )
      : null;

    const snapshotDetails = event.domSnapshot
      ? h(
          'details',
          { className: 'aispp-health-snapshot-details' },
          h('summary', { className: 'aispp-health-snapshot-summary' }, 'Captured DOM Snapshot'),
          h('pre', { className: 'aispp-health-snapshot-pre' }, event.domSnapshot)
        )
      : null;

    return h(
      'div',
      {
        className: `aispp-health-row aispp-health-history-card ${severityRowClass(event)}`,
        dataset: { eventId: event.id },
      },
      h(
        'div',
        { className: 'aispp-health-row-main' },
        h(
          'div',
          { className: 'aispp-health-row-top' },
          h('span', { className: severityPillCls }, severityText),
          h('span', { className: 'aispp-health-row-name' }, event.label),
          h('span', { className: 'aispp-health-source-id' }, event.sourceId),
          event.count > 1
            ? h('span', { className: 'aispp-health-count-pill' }, `×${event.count}`)
            : null,
          h(
            'span',
            {
              className: `aispp-health-state-chip ${isActiveNow ? 'is-active' : 'is-past'}`,
            },
            isActiveNow ? 'Active' : 'Past'
          )
        ),
        h('div', { className: 'aispp-health-row-detail' }, event.message),
        event.details
          ? h('div', { className: 'aispp-health-row-hint' }, event.details)
          : null,
        h('div', { className: 'aispp-health-row-meta' }, metaParts.join(' • ')),
        traceDetails,
        snapshotDetails
      ),
      copyCardBtn
    );
  }

  private renderCheckRow(check: HealthCheckSnapshot, isDismissed: boolean): HTMLElement {
    const isIssue = check.status === 'warn' || check.status === 'error';
    const rowCls = [
      'aispp-health-row',
      `is-${check.status}`,
      isDismissed ? 'is-dismissed' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return h(
      'div',
      { className: rowCls },
      h(
        'span',
        { className: 'aispp-health-row-icon', 'aria-hidden': 'true' },
        statusIconForCheck(check.status)
      ),
      h(
        'div',
        { className: 'aispp-health-row-main' },
        h(
          'div',
          { className: 'aispp-health-row-top' },
          h('span', { className: 'aispp-health-row-name' }, check.name),
          check.status === 'skipped'
            ? h('span', { className: 'aispp-health-tag' }, 'Skipped')
            : null,
          isDismissed ? h('span', { className: 'aispp-health-tag' }, 'Dismissed') : null
        ),
        check.details
          ? h('div', { className: 'aispp-health-row-detail' }, check.details)
          : null,
        check.hint ? h('div', { className: 'aispp-health-row-hint' }, check.hint) : null,
        check.trace
          ? h(
              'details',
              { className: 'aispp-health-snapshot-details' },
              h('summary', { className: 'aispp-health-snapshot-summary' }, 'Structural Trace'),
              h('pre', { className: 'aispp-health-snapshot-pre' }, check.trace)
            )
          : null
      ),
      isIssue && !isDismissed
        ? h(
            'button',
            {
              type: 'button',
              className: 'aispp-btn aispp-btn-sm',
              onClick: () => this.health.dismissIssue(check.id),
            },
            'Dismiss'
          )
        : null
    );
  }

  private renderAnomalyRow(anomaly: HealthAnomaly, isDismissed: boolean): HTMLElement {
    const rowCls = [
      'aispp-health-row',
      `is-${anomaly.severity}`,
      isDismissed ? 'is-dismissed' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return h(
      'div',
      { className: rowCls },
      h(
        'span',
        { className: 'aispp-health-row-icon', 'aria-hidden': 'true' },
        anomaly.severity === 'error' ? '❌' : '⚠️'
      ),
      h(
        'div',
        { className: 'aispp-health-row-main' },
        h(
          'div',
          { className: 'aispp-health-row-top' },
          h('span', { className: 'aispp-health-row-name' }, anomaly.message),
          anomaly.count > 1
            ? h('span', { className: 'aispp-health-count-pill' }, `×${anomaly.count}`)
            : null,
          isDismissed ? h('span', { className: 'aispp-health-tag' }, 'Dismissed') : null
        ),
        h(
          'div',
          { className: 'aispp-health-row-meta' },
          `${anomaly.source} • ${anomaly.category} • ${formatClockTime(anomaly.ts)}`
        ),
        anomaly.details
          ? h('div', { className: 'aispp-health-row-detail' }, anomaly.details)
          : null,
        anomaly.hint ? h('div', { className: 'aispp-health-row-hint' }, anomaly.hint) : null
      ),
      !isDismissed
        ? h(
            'button',
            {
              type: 'button',
              className: 'aispp-btn aispp-btn-sm',
              onClick: () => this.health.dismissIssue(anomaly.id),
            },
            'Dismiss'
          )
        : null
    );
  }
}
