import type {
  DiagnosticReportMeta,
  HealthAnomaly,
  HealthCategory,
  HealthCheckSnapshot,
  HealthMonitorApi,
  HealthSummary,
} from '../types';
import { clearChildren, h } from './dom';
import type { ShadowHostManager } from './shadow-host';

const HEALTH_DIALOG_ID = '__core:health-modal';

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

function statusIconForCheck(status: HealthCheckSnapshot['status']): string {
  if (status === 'ok') return '✅';
  if (status === 'warn') return '⚠️';
  if (status === 'error') return '❌';
  return '⏭';
}

export class HealthDiagnosticsModal {
  private readonly health: HealthMonitorApi;
  private readonly ui: ShadowHostManager;
  private readonly getReportMeta: (includeDomSnapshot: boolean) => DiagnosticReportMeta;

  private dialogEl: HTMLDialogElement | null = null;
  private statusBadgeEl: HTMLSpanElement | null = null;
  private runBtn: HTMLButtonElement | null = null;
  private copyBtn: HTMLButtonElement | null = null;
  private bodyEl: HTMLDivElement | null = null;
  private unsubHealth: (() => void) | null = null;
  private copyResetTimerId: number | null = null;
  private copiedFeedback = false;

  constructor(opts: HealthModalOptions) {
    this.health = opts.health;
    this.ui = opts.ui;
    this.getReportMeta = opts.getReportMeta;

    this.unsubHealth = this.health.subscribe((summary) => {
      if (this.dialogEl?.open) {
        this.render(summary);
      }
    });
  }

  isOpen(): boolean {
    return Boolean(this.dialogEl?.open);
  }

  open(): void {
    this.ensureDialog();
    if (!this.dialogEl) return;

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
    this.unsubHealth?.();
    this.unsubHealth = null;
    if (this.copyResetTimerId !== null) {
      window.clearTimeout(this.copyResetTimerId);
      this.copyResetTimerId = null;
    }
    this.ui.unmountDialog(HEALTH_DIALOG_ID);
    this.dialogEl = null;
    this.statusBadgeEl = null;
    this.runBtn = null;
    this.copyBtn = null;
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
        this.statusBadgeEl
      ),
      h('div', { className: 'aispp-health-head-actions' }, this.runBtn, this.copyBtn, closeBtn)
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

  private render(summary: HealthSummary): void {
    if (!this.bodyEl || !this.statusBadgeEl || !this.runBtn) return;

    // Update overall header badge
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

    clearChildren(this.bodyEl);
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
        check.hint ? h('div', { className: 'aispp-health-row-hint' }, check.hint) : null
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
