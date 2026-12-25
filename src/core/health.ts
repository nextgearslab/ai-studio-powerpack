import type {
  DiagnosticReportMeta,
  HealthAnomaly,
  HealthAnomalyInput,
  HealthCategory,
  HealthCheckDefinition,
  HealthCheckResult,
  HealthCheckSnapshot,
  HealthMonitorApi,
  HealthSeverity,
  HealthSummary,
} from './types';

export const DEFAULT_MAX_ANOMALIES = 40;
export const DEFAULT_DOM_RETRY_DELAY_MS = 2000;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PROMPT_ID_PATH_RE =
  /\/prompts\/(?!new_chat\b|library\b|history\b|shared\b|gallery\b|templates\b|create\b|import\b|redacted\b)[A-Za-z0-9_-]{6,}/gi;
const WINDOWS_USER_PATH_RE = /[A-Za-z]:\\Users\\[^\\\s"'`<>|]+(?:\\[^\s"'`<>|]*)?/gi;
const WINDOWS_USER_FWD_PATH_RE = /[A-Za-z]:\/Users\/[^/\s"'`<>|]+(?:\/[^\s"'`<>|]*)?/gi;
const POSIX_HOME_PATH_RE = /(?:\/Users\/|\/home\/)[^/\s"'`<>|]+(?:\/[^\s"'`<>|]*)?/g;
const CHROME_EXT_ORIGIN_RE = /chrome-extension:\/\/[a-z]{32}\//gi;

/**
 * Strictly redacts PII, real prompt IDs, email addresses, and local user filesystem paths
 * from any diagnostic text before it can enter a copyable report.
 */
export function sanitizeDiagnosticText(input: string | null | undefined): string {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(EMAIL_RE, '<redacted-email>')
    .replace(PROMPT_ID_PATH_RE, '/prompts/<redacted>')
    .replace(WINDOWS_USER_PATH_RE, '<redacted-path>')
    .replace(WINDOWS_USER_FWD_PATH_RE, '<redacted-path>')
    .replace(POSIX_HOME_PATH_RE, '<redacted-path>')
    .replace(CHROME_EXT_ORIGIN_RE, 'ext://');
}

export function formatDiagnosticError(err: unknown): { message: string; details?: string } {
  if (err instanceof Error) {
    const message = sanitizeDiagnosticText(err.message || err.name || 'Unknown error');
    const stackLines = (err.stack || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 4)
      .map((l) => sanitizeDiagnosticText(l));
    return {
      message,
      details: stackLines.length > 0 ? stackLines.join(' | ') : undefined,
    };
  }
  return {
    message: sanitizeDiagnosticText(String(err ?? 'Unknown error')),
  };
}

export interface HealthMonitorOptions {
  /** Delay before retrying a failing DOM check to eliminate transient hydration flakes. Defaults to 2000ms. */
  retryDelayMs?: number;
  /** Maximum number of deduplicated anomalies kept in the ring buffer. Defaults to 40. */
  maxAnomalies?: number;
  /** Clock provider for deterministic testing. */
  now?: () => number;
  /** Delay provider for deterministic testing. */
  delay?: (ms: number) => Promise<void>;
}

function defaultDelay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function statusEmoji(status: HealthCheckSnapshot['status']): string {
  if (status === 'ok') return '✅';
  if (status === 'warn') return '⚠️';
  if (status === 'error') return '❌';
  return '⏭';
}

function severityOrder(status: HealthSeverity): number {
  if (status === 'error') return 2;
  if (status === 'warn') return 1;
  return 0;
}

const CATEGORY_ORDER: HealthCategory[] = ['core', 'dom', 'network', 'plugin'];

export class HealthMonitor implements HealthMonitorApi {
  private readonly checks = new Map<string, HealthCheckDefinition>();
  private readonly snapshots = new Map<string, HealthCheckSnapshot>();
  private readonly anomalies: HealthAnomaly[] = [];
  private readonly dismissed = new Set<string>();
  private readonly listeners = new Set<(summary: HealthSummary) => void>();

  private readonly retryDelayMs: number;
  private readonly maxAnomalies: number;
  private readonly now: () => number;
  private readonly delay: (ms: number) => Promise<void>;

  private lastRunAt: number | null = null;
  private running = false;
  private runSeq = 0;

  constructor(opts: HealthMonitorOptions = {}) {
    this.retryDelayMs = Math.max(0, opts.retryDelayMs ?? DEFAULT_DOM_RETRY_DELAY_MS);
    this.maxAnomalies = Math.max(1, opts.maxAnomalies ?? DEFAULT_MAX_ANOMALIES);
    this.now = opts.now ?? (() => Date.now());
    this.delay = opts.delay ?? defaultDelay;
  }

  registerCheck(def: HealthCheckDefinition): () => void {
    this.checks.set(def.id, def);
    return () => {
      const current = this.checks.get(def.id);
      if (current === def) {
        this.checks.delete(def.id);
        const hadSnapshot = this.snapshots.delete(def.id);
        if (hadSnapshot) {
          this.notify();
        }
      }
    };
  }

  reportAnomaly(input: HealthAnomalyInput): HealthAnomaly {
    const ts = this.now();
    const sanitizedMessage = sanitizeDiagnosticText(input.message);
    const sanitizedDetails =
      input.details !== undefined ? sanitizeDiagnosticText(input.details) : undefined;
    const sanitizedHint =
      input.hint !== undefined ? sanitizeDiagnosticText(input.hint) : undefined;

    const existingIdx = this.anomalies.findIndex((a) => a.id === input.id);
    let record: HealthAnomaly;

    if (existingIdx >= 0) {
      const existing = this.anomalies[existingIdx];
      record = {
        ...existing,
        source: input.source,
        category: input.category,
        severity:
          severityOrder(input.severity) >= severityOrder(existing.severity)
            ? input.severity
            : existing.severity,
        message: sanitizedMessage,
        details: sanitizedDetails ?? existing.details,
        hint: sanitizedHint ?? existing.hint,
        ts,
        count: existing.count + 1,
      };
      this.anomalies.splice(existingIdx, 1);
      this.anomalies.push(record);
    } else {
      record = {
        id: input.id,
        source: input.source,
        category: input.category,
        severity: input.severity,
        message: sanitizedMessage,
        details: sanitizedDetails,
        hint: sanitizedHint,
        ts,
        count: 1,
      };
      this.anomalies.push(record);
      while (this.anomalies.length > this.maxAnomalies) {
        this.anomalies.shift();
      }
    }

    this.notify();
    return { ...record };
  }

  clearAnomaly(id: string): void {
    const idx = this.anomalies.findIndex((a) => a.id === id);
    if (idx < 0) return;
    this.anomalies.splice(idx, 1);
    this.notify();
  }

  clearAllAnomalies(): void {
    if (this.anomalies.length === 0) return;
    this.anomalies.length = 0;
    this.notify();
  }

  dismissIssue(id: string): void {
    if (!id || this.dismissed.has(id)) return;
    this.dismissed.add(id);
    this.notify();
  }

  undismissAll(): void {
    if (this.dismissed.size === 0) return;
    this.dismissed.clear();
    this.notify();
  }

  async runAllChecks(): Promise<HealthSummary> {
    const seq = ++this.runSeq;
    this.running = true;
    this.notify();

    const definitions = Array.from(this.checks.values());
    const pendingSnapshots = new Map<string, HealthCheckSnapshot>();
    const domRetryQueue: HealthCheckDefinition[] = [];

    const executeSingle = async (
      def: HealthCheckDefinition
    ): Promise<HealthCheckSnapshot> => {
      const ts = this.now();
      let applicable = true;
      if (typeof def.applies === 'function') {
        try {
          applicable = Boolean(def.applies());
        } catch (err) {
          const formatted = formatDiagnosticError(err);
          return {
            id: def.id,
            name: def.name,
            category: def.category,
            status: 'error',
            details: `Probe predicate failed: ${formatted.message}`,
            ts,
          };
        }
      }

      if (!applicable) {
        return {
          id: def.id,
          name: def.name,
          category: def.category,
          status: 'skipped',
          details: 'Not applicable on current view',
          ts,
        };
      }

      try {
        const res: HealthCheckResult = await def.run();
        return {
          id: def.id,
          name: def.name,
          category: def.category,
          status: res.status,
          details: res.details !== undefined ? sanitizeDiagnosticText(res.details) : undefined,
          hint: res.hint !== undefined ? sanitizeDiagnosticText(res.hint) : undefined,
          ts: this.now(),
        };
      } catch (err) {
        const formatted = formatDiagnosticError(err);
        return {
          id: def.id,
          name: def.name,
          category: def.category,
          status: 'error',
          details: formatted.message,
          hint: formatted.details,
          ts: this.now(),
        };
      }
    };

    const firstPass = await Promise.all(definitions.map((def) => executeSingle(def)));

    for (let i = 0; i < definitions.length; i++) {
      const def = definitions[i];
      const snap = firstPass[i];
      pendingSnapshots.set(def.id, snap);
      if (def.category === 'dom' && (snap.status === 'warn' || snap.status === 'error')) {
        domRetryQueue.push(def);
      }
    }

    // Retry failing DOM probes once after retryDelayMs before escalating to an active warning/error
    if (domRetryQueue.length > 0) {
      if (this.retryDelayMs > 0) {
        await this.delay(this.retryDelayMs);
      }
      if (seq !== this.runSeq) {
        return this.getSummary();
      }
      const retriedResults = await Promise.all(
        domRetryQueue.map(async (def) => {
          if (!this.checks.has(def.id)) return null;
          const snap = await executeSingle(def);
          return { ...snap, retried: true };
        })
      );
      for (const snap of retriedResults) {
        if (snap) {
          pendingSnapshots.set(snap.id, snap);
        }
      }
    }

    if (seq !== this.runSeq) {
      return this.getSummary();
    }

    // Commit snapshots only for still-registered checks
    for (const [id, snap] of pendingSnapshots.entries()) {
      if (this.checks.has(id)) {
        this.snapshots.set(id, snap);
      }
    }
    for (const id of Array.from(this.snapshots.keys())) {
      if (!this.checks.has(id)) {
        this.snapshots.delete(id);
      }
    }

    this.lastRunAt = this.now();
    this.running = false;
    this.notify();
    return this.getSummary();
  }

  getSummary(): HealthSummary {
    const checks: HealthCheckSnapshot[] = [];
    for (const def of this.checks.values()) {
      const snap = this.snapshots.get(def.id);
      if (snap) {
        checks.push({ ...snap });
      }
    }

    // Return newest anomalies first for display convenience
    const anomalies = [...this.anomalies].reverse().map((a) => ({ ...a }));
    const dismissedIds = Array.from(this.dismissed);

    let activeIssueCount = 0;
    let overall: HealthSeverity = 'ok';

    for (const check of checks) {
      if (check.status === 'ok' || check.status === 'skipped') continue;
      if (this.dismissed.has(check.id)) continue;
      activeIssueCount++;
      if (severityOrder(check.status) > severityOrder(overall)) {
        overall = check.status;
      }
    }

    for (const anomaly of anomalies) {
      if (this.dismissed.has(anomaly.id)) continue;
      activeIssueCount++;
      if (severityOrder(anomaly.severity) > severityOrder(overall)) {
        overall = anomaly.severity;
      }
    }

    return {
      overall,
      activeIssueCount,
      checks,
      anomalies,
      dismissedIds,
      lastRunAt: this.lastRunAt,
      running: this.running,
    };
  }

  subscribe(listener: (summary: HealthSummary) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  buildDiagnosticReport(meta: DiagnosticReportMeta): string {
    const summary = this.getSummary();
    const dismissedSet = new Set(summary.dismissedIds);
    const timestamp = (meta.now ?? new Date(this.now())).toISOString();
    const routePattern = sanitizeDiagnosticText(meta.routePattern || '/');
    const plugins = [...meta.enabledPlugins].sort();

    const lines: string[] = [
      '# AI Studio Powerpack Diagnostic Report',
      '',
      `- **Version:** ${meta.version || 'unknown'}`,
      `- **Timestamp:** ${timestamp}`,
      `- **Route:** \`${routePattern}\``,
      `- **Overall Health:** \`${summary.overall}\` (${summary.activeIssueCount} active issue${summary.activeIssueCount === 1 ? '' : 's'})`,
      `- **Enabled Plugins (${plugins.length}):** ${plugins.length > 0 ? plugins.map((p) => `\`${p}\``).join(', ') : 'none'}`,
      '',
      '## Checks',
    ];

    const issueChecks = summary.checks.filter(
      (c) => c.status === 'warn' || c.status === 'error'
    );
    const passedChecks = summary.checks.filter((c) => c.status === 'ok');
    const skippedChecks = summary.checks.filter((c) => c.status === 'skipped');

    if (issueChecks.length === 0) {
      lines.push(
        `All applicable checks passing (${passedChecks.length} passed, ${skippedChecks.length} skipped).`
      );
    } else {
      const sortedIssues = [...issueChecks].sort(
        (a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category)
      );
      for (const check of sortedIssues) {
        const dismissedTag = dismissedSet.has(check.id) ? ' *(dismissed)*' : '';
        lines.push(
          `- ${statusEmoji(check.status)} **[${check.category}] \`${check.id}\` — ${check.name}**${dismissedTag}`
        );
        if (check.details) {
          lines.push(`  - Details: ${check.details}`);
        }
        if (check.hint) {
          lines.push(`  - Hint: ${check.hint}`);
        }
      }
      lines.push('');
      lines.push(
        `Summary: ${passedChecks.length} passed, ${issueChecks.length} failing/warning, ${skippedChecks.length} skipped.`
      );
    }

    if (passedChecks.length > 0) {
      lines.push(`- Passed: ${passedChecks.map((c) => `\`${c.id}\``).join(', ')}`);
    }
    if (skippedChecks.length > 0) {
      lines.push(`- Skipped: ${skippedChecks.map((c) => `\`${c.id}\``).join(', ')}`);
    }

    lines.push('', '## Recent Anomalies & Plugin Errors');
    if (summary.anomalies.length === 0) {
      lines.push('None.');
    } else {
      for (const anomaly of summary.anomalies) {
        const icon = anomaly.severity === 'error' ? '❌' : '⚠️';
        const countTag = anomaly.count > 1 ? ` (×${anomaly.count})` : '';
        const dismissedTag = dismissedSet.has(anomaly.id) ? ' *(dismissed)*' : '';
        const at = new Date(anomaly.ts).toISOString();
        lines.push(
          `- ${icon} **[${anomaly.category}/${anomaly.source}] \`${anomaly.id}\`**${countTag}${dismissedTag} @ ${at}: ${anomaly.message}`
        );
        if (anomaly.details) {
          lines.push(`  - Details: ${anomaly.details}`);
        }
        if (anomaly.hint) {
          lines.push(`  - Hint: ${anomaly.hint}`);
        }
      }
    }

    if (meta.domSnapshot && meta.domSnapshot.trim().length > 0) {
      lines.push(
        '',
        '## Sanitized AI Studio Structural DOM Snapshot',
        '```text',
        meta.domSnapshot.trim(),
        '```'
      );
    }

    lines.push(
      '',
      '_Privacy: structural tags & error details only — zero chat text, titles, emails, or prompt IDs._'
    );

    return sanitizeDiagnosticText(lines.join('\n'));
  }

  private notify(): void {
    if (this.listeners.size === 0) return;
    const summary = this.getSummary();
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(summary);
      } catch (err) {
        console.error('[AI Studio Powerpack] HealthMonitor listener error:', err);
      }
    }
  }
}
