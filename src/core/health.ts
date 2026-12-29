import { BUILD_COMMIT, BUILD_TIME, BUILD_VERSION, resolveExtensionVersion } from './build-info';
import {
  HEALTH_HISTORY_DEDUPE_WINDOW_MS,
  buildHealthFingerprint,
  formatHistoryReport,
  formatSingleIncidentReport,
  mergePersistedHealthHistories,
  normalizePersistedHealthHistory,
  recordHealthHistoryEvent,
  scrubHealthRoute,
  scrubHealthTrace,
  type RecordHealthHistoryInput,
} from './health-history';
import type { StorageManager } from './storage';
import {
  STORAGE_KEYS,
  type DiagnosticReportMeta,
  type HealthAnomaly,
  type HealthAnomalyInput,
  type HealthCategory,
  type HealthCheckDefinition,
  type HealthCheckResult,
  type HealthCheckSnapshot,
  type HealthMonitorApi,
  type HealthSeverity,
  type HealthSummary,
  type PersistedHealthEvent,
  type PersistedHealthEventKind,
} from './types';

export const DEFAULT_MAX_ANOMALIES = 40;
export const DEFAULT_DOM_RETRY_DELAY_MS = 2000;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PROMPT_ID_PATH_RE =
  /\/prompts\/(?!new_chat\b|library\b|history\b|shared\b|gallery\b|templates\b|create\b|import\b|redacted\b)[A-Za-z0-9_-]{6,}/gi;
const WINDOWS_USER_PATH_RE = /[A-Za-z]:\\Users\\[^\\\s"'`<>|]+(?:\\[^\s"'`<>|]*)?/gi;
const WINDOWS_USER_FWD_PATH_RE = /[A-Za-z]:\/Users\/[^/\s"'`<>|]+(?:\/[^\s"'`<>|]*)?/gi;
const POSIX_HOME_PATH_RE = /(?:\/Users\/|\/home\/)[^/\s"'`<>|]+(?:\/[^\s"'`<>|]*)?/g;
const EXT_ORIGIN_RE = /(?:chrome-extension|moz-extension):\/\/[a-z0-9-]+\/?/gi;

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
    .replace(EXT_ORIGIN_RE, 'ext://');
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
  /** Optional StorageManager for persisting PII-safe issue history across reloads. */
  storage?: StorageManager;
  /** Optional extension version provider for persisted issue history records. */
  getVersion?: () => string;
  /** Optional sanitized route provider for persisted issue history records. */
  getRoute?: () => string;
  /** Optional structural DOM snapshot collector invoked at failure time. */
  collectDomSnapshot?: () => string | undefined;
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
  private readonly storage: StorageManager | null;
  private readonly getVersion: () => string;
  private readonly getRoute: () => string;
  private readonly collectDomSnapshot: (() => string | undefined) | null;

  private history: PersistedHealthEvent[] = [];
  private historyLoaded = false;
  private historyLoadPromise: Promise<PersistedHealthEvent[]> | null = null;
  private historyPersistQueue: Promise<void> = Promise.resolve();
  private unsubHistoryStorage: (() => void) | null = null;

  private lastRunAt: number | null = null;
  private running = false;
  private runSeq = 0;

  constructor(opts: HealthMonitorOptions = {}) {
    this.retryDelayMs = Math.max(0, opts.retryDelayMs ?? DEFAULT_DOM_RETRY_DELAY_MS);
    this.maxAnomalies = Math.max(1, opts.maxAnomalies ?? DEFAULT_MAX_ANOMALIES);
    this.now = opts.now ?? (() => Date.now());
    this.delay = opts.delay ?? defaultDelay;
    this.storage = opts.storage ?? null;
    this.getVersion = opts.getVersion ?? (() => resolveExtensionVersion());
    this.getRoute =
      opts.getRoute ??
      (() => {
        try {
          return typeof location !== 'undefined' ? location.pathname : '/';
        } catch {
          return '/';
        }
      });
    this.collectDomSnapshot = opts.collectDomSnapshot ?? null;

    if (this.storage) {
      this.unsubHistoryStorage = this.storage.onKeyChange<unknown>(
        STORAGE_KEYS.HEALTH_HISTORY,
        (next) => {
          this.history = normalizePersistedHealthHistory(next);
          this.historyLoaded = true;
          this.notify();
        }
      );
      void this.loadHistory();
    } else {
      this.historyLoaded = true;
    }
  }

  /**
   * Loads persisted PII-safe issue history from chrome.storage.local (if configured).
   * Safe to call multiple times; gracefully tolerates unavailable or invalidated storage.
   */
  async loadHistory(): Promise<PersistedHealthEvent[]> {
    if (!this.storage) {
      this.historyLoaded = true;
      return this.getHistory();
    }
    if (this.historyLoaded) {
      return this.getHistory();
    }
    if (this.historyLoadPromise) {
      return await this.historyLoadPromise;
    }

    this.historyLoadPromise = (async () => {
      try {
        if (!this.storage || !this.storage.isAvailable()) {
          this.historyLoaded = true;
          return this.getHistory();
        }
        const read = await this.storage.getWithStatus<unknown>(STORAGE_KEYS.HEALTH_HISTORY);
        if (read.status === 'ok') {
          const stored = read.found ? normalizePersistedHealthHistory(read.value) : [];
          if (this.history.length > 0) {
            this.history = mergePersistedHealthHistories(this.history, stored);
            this.scheduleHistoryPersist();
          } else {
            this.history = stored;
          }
        }
      } catch {
        // Gracefully tolerate storage errors or invalidated extension context
      } finally {
        this.historyLoaded = true;
        this.historyLoadPromise = null;
        this.notify();
      }
      return this.getHistory();
    })();

    return await this.historyLoadPromise;
  }

  /** Waits for any pending persisted history reads/writes to settle (useful in tests). */
  async flushHistory(): Promise<void> {
    if (this.historyLoadPromise) {
      await this.historyLoadPromise;
    }
    await this.historyPersistQueue;
  }

  dispose(): void {
    this.unsubHistoryStorage?.();
    this.unsubHistoryStorage = null;
    this.listeners.clear();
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
    return this.recordLiveAnomaly(input, 'anomaly');
  }

  reportError(
    sourceId: string,
    err: unknown,
    opts: { label?: string; category?: HealthCategory } = {}
  ): HealthAnomaly {
    const formatted = formatDiagnosticError(err);
    const category: HealthCategory = opts.category ?? 'plugin';
    const label = opts.label || `${sourceId} error`;
    return this.recordLiveAnomaly(
      {
        id: `${category}:${sourceId}:error`,
        source: sourceId,
        category,
        severity: 'error',
        message: formatted.message,
        details: formatted.details,
      },
      'error',
      label
    );
  }

  private recordLiveAnomaly(
    input: HealthAnomalyInput,
    historyKind: PersistedHealthEventKind,
    historyLabel?: string
  ): HealthAnomaly {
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

    // Avoid self-referential persistence loops if storage read/write of healthHistory itself failed
    if (!input.id.includes(STORAGE_KEYS.HEALTH_HISTORY)) {
      const route = this.safeGetRoute();
      const shouldSnapshot =
        (input.category === 'dom' || input.category === 'plugin' || input.category === 'network') &&
        this.needsDomSnapshotForIncident(historyKind, input.id, sanitizedMessage, route, ts);
      const domSnapshot = shouldSnapshot ? this.safeCollectDomSnapshot() : undefined;
      this.appendHistoryEvent({
        kind: historyKind,
        sourceId: input.id,
        label: historyLabel ?? `${input.source} (${input.category})`,
        category: input.category,
        severity: input.severity === 'error' ? 'fail' : 'warn',
        message: sanitizedMessage,
        details: [sanitizedDetails, sanitizedHint].filter(Boolean).join(' | ') || undefined,
        route,
        version: this.safeGetVersion(),
        buildCommit: BUILD_COMMIT,
        buildTime: BUILD_TIME || undefined,
        now: ts,
        domSnapshot,
      });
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
          trace: res.trace !== undefined ? scrubHealthTrace(res.trace) : undefined,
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
    const issueSnapshots: HealthCheckSnapshot[] = [];
    for (const [id, snap] of pendingSnapshots.entries()) {
      if (this.checks.has(id)) {
        this.snapshots.set(id, snap);
        if (snap.status === 'warn' || snap.status === 'error') {
          issueSnapshots.push(snap);
        }
      }
    }
    for (const id of Array.from(this.snapshots.keys())) {
      if (!this.checks.has(id)) {
        this.snapshots.delete(id);
      }
    }

    // Persist failing/warning checks AFTER the anti-flake retry pass completes
    if (issueSnapshots.length > 0) {
      const route = this.safeGetRoute();
      const version = this.safeGetVersion();
      const recordedAt = this.now();
      const needsDomSnapshot = issueSnapshots.some(
        (s) =>
          (s.category === 'dom' || s.category === 'plugin') &&
          this.needsDomSnapshotForIncident(
            s.status === 'error' ? 'check-fail' : 'check-warn',
            s.id,
            s.details || `${s.name} reported ${s.status}`,
            route,
            recordedAt
          )
      );
      const capturedDomSnapshot = needsDomSnapshot ? this.safeCollectDomSnapshot() : undefined;

      for (const snap of issueSnapshots) {
        const isFail = snap.status === 'error';
        this.appendHistoryEvent(
          {
            kind: isFail ? 'check-fail' : 'check-warn',
            sourceId: snap.id,
            label: snap.name,
            category: snap.category,
            severity: isFail ? 'fail' : 'warn',
            message: snap.details || `${snap.name} reported ${snap.status}`,
            details: snap.hint,
            trace: snap.trace,
            route,
            version,
            buildCommit: BUILD_COMMIT,
            buildTime: BUILD_TIME || undefined,
            now: recordedAt,
            domSnapshot:
              snap.category === 'dom' || snap.category === 'plugin'
                ? capturedDomSnapshot
                : undefined,
          },
          false
        );
      }
      this.scheduleHistoryPersist();
    }

    this.lastRunAt = this.now();
    this.running = false;
    this.notify();
    return this.getSummary();
  }

  getHistory(): PersistedHealthEvent[] {
    return this.history.map((item) => ({ ...item }));
  }

  async clearHistory(): Promise<void> {
    this.history = [];
    this.notify();
    if (this.storage && this.storage.isAvailable()) {
      this.historyPersistQueue = this.historyPersistQueue
        .catch(() => undefined)
        .then(async () => {
          try {
            if (this.storage?.isAvailable()) {
              await this.storage.set(STORAGE_KEYS.HEALTH_HISTORY, []);
            }
          } catch {
            // Gracefully tolerate storage unavailability / invalidated context
          }
        });
      await this.historyPersistQueue;
    }
  }

  buildIncidentReport(eventId: string): string {
    const found = this.history.find((item) => item.id === eventId);
    if (!found) return '';
    return formatSingleIncidentReport(found);
  }

  buildHistoryReport(): string {
    return formatHistoryReport(
      this.history,
      this.safeGetVersion(),
      new Date(this.now()),
      BUILD_COMMIT,
      BUILD_TIME
    );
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

    const buildCommit = (meta.buildCommit ?? BUILD_COMMIT).trim() || 'unknown';
    const buildTime = (meta.buildTime ?? BUILD_TIME).trim();
    const buildLine = buildTime
      ? `- **Build:** \`${buildCommit}\` (${buildTime})`
      : `- **Build:** \`${buildCommit}\``;

    const version = (meta.version || '').trim() || BUILD_VERSION || 'unknown';
    const lines: string[] = [
      '# AI Studio Powerpack Diagnostic Report',
      '',
      `- **Version:** ${version}`,
      buildLine,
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
        if (check.trace) {
          lines.push(`  - Trace: \`${check.trace.replace(/`/g, "'")}\``);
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

    if (this.history.length > 0) {
      const recentHistory = this.history.slice(0, 5);
      lines.push('', '## Persisted Issue History (Last 5)');
      for (const ev of recentHistory) {
        const icon = ev.severity === 'fail' ? '❌' : '⚠️';
        const countTag = ev.count > 1 ? ` (×${ev.count})` : '';
        const at = new Date(ev.lastSeenAt).toISOString();
        lines.push(
          `- ${icon} **${ev.label}** (\`${ev.sourceId}\` · \`${ev.kind}\`)${countTag} @ ${at} on \`${ev.route}\`: ${ev.message}`
        );
        if (ev.trace) {
          lines.push(`  - Trace: \`${ev.trace.replace(/`/g, "'")}\``);
        }
      }
    }

    lines.push(
      '',
      '_Privacy: structural tags & error details only — zero chat text, titles, emails, or prompt IDs._'
    );

    return sanitizeDiagnosticText(lines.join('\n'));
  }

  private appendHistoryEvent(input: RecordHealthHistoryInput, persistNow = true): void {
    const res = recordHealthHistoryEvent(this.history, input);
    this.history = res.next;
    if (persistNow) {
      this.scheduleHistoryPersist();
    }
  }

  private scheduleHistoryPersist(): void {
    if (!this.storage || !this.storage.isAvailable()) return;
    this.historyPersistQueue = this.historyPersistQueue
      .catch(() => undefined)
      .then(async () => {
        if (this.historyLoadPromise) {
          await this.historyLoadPromise;
        }
        if (!this.storage || !this.storage.isAvailable()) return;
        try {
          await this.storage.set(STORAGE_KEYS.HEALTH_HISTORY, this.history);
        } catch {
          // Gracefully tolerate storage errors or invalidated extension context
        }
      });
  }

  private safeGetVersion(): string {
    try {
      const v = this.getVersion();
      if (typeof v === 'string' && v.trim() && v.trim().toLowerCase() !== 'unknown') {
        return v.trim();
      }
    } catch {
      // Fall through to build-time version
    }
    return BUILD_VERSION || 'unknown';
  }

  private safeGetRoute(): string {
    try {
      return scrubHealthRoute(this.getRoute());
    } catch {
      return '/';
    }
  }

  private needsDomSnapshotForIncident(
    kind: PersistedHealthEventKind,
    sourceId: string,
    message: string,
    route: string,
    now: number
  ): boolean {
    const fingerprint = buildHealthFingerprint(kind, sourceId, message);
    const existing = this.history.find(
      (entry) =>
        entry.fingerprint === fingerprint &&
        entry.route === route &&
        Math.abs(now - entry.lastSeenAt) <= HEALTH_HISTORY_DEDUPE_WINDOW_MS
    );
    // Only run the full structural DOM scan for a NEW incident (or one missing a snapshot)
    return !existing || !existing.domSnapshot;
  }

  private safeCollectDomSnapshot(): string | undefined {
    if (!this.collectDomSnapshot) return undefined;
    try {
      return this.collectDomSnapshot();
    } catch {
      return undefined;
    }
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
