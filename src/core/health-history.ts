import { BUILD_COMMIT, BUILD_TIME, formatCompactBuildTag } from './build-info';
import type { PersistedHealthEvent, PersistedHealthEventKind } from './types';

export const MAX_HEALTH_HISTORY_ENTRIES = 75;
export const HEALTH_HISTORY_DEDUPE_WINDOW_MS = 30 * 60 * 1000;
export const MAX_EVENT_DOM_SNAPSHOT_CHARS = 1800;
export const MAX_EVENT_TRACE_CHARS = 600;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PROMPT_ID_PATH_RE =
  /(\/app)?\/prompts\/(?!new_chat\b|library\b|history\b|shared\b|gallery\b|templates\b|create\b|import\b|redacted\b)[A-Za-z0-9_-]{6,}/gi;
const URL_QUERY_RE = /(https?:\/\/[^\s?#]+)\?[^\s#)"'<>]+/gi;
const ROUTE_QUERY_RE = /(\/(?:app\/)?[A-Za-z0-9_/-]+)\?[^\s#)"'<>]+/g;
const WINDOWS_USER_PATH_RE = /[A-Za-z]:\\Users\\[^\\\s"'`<>|]+(?:\\[^\s"'`<>|]*)?/gi;
const WINDOWS_USER_FWD_PATH_RE = /[A-Za-z]:\/Users\/[^/\s"'`<>|]+(?:\/[^\s"'`<>|]*)?/gi;
const WINDOWS_ABS_PATH_RE = /[A-Za-z]:\\(?:[^\\\s"'`<>|]+\\)+[^\s"'`<>|]*/g;
const POSIX_HOME_PATH_RE = /(?:\/Users\/|\/home\/)[^/\s"'`<>|]+(?:\/[^\s"'`<>|]*)?/g;
const EXT_ORIGIN_RE = /(?:chrome-extension|moz-extension):\/\/[a-z0-9-]+\/?/gi;
const LONG_QUOTED_TEXT_RE = /(["'`])[^"'`\n]{120,}\1/g;

const STATIC_PROMPT_SEGMENTS = new Set([
  'new_chat',
  'library',
  'history',
  'shared',
  'gallery',
  'templates',
  'create',
  'import',
  'redacted',
]);

let eventSeq = 0;

/**
 * Strictly redacts PII, emails, real prompt IDs (`/prompts/<id>` and `/app/prompts/<id>`),
 * URL query strings, local filesystem paths, and long quoted prose before persistence or export.
 */
export function scrubHealthText(
  input: string | null | undefined,
  opts: { preserveNewlines?: boolean; maxLength?: number } = {}
): string {
  if (!input || typeof input !== 'string') return '';
  const preserveNewlines = opts.preserveNewlines ?? false;
  const maxLength = opts.maxLength ?? 600;

  let text = input
    .replace(EMAIL_RE, '<redacted-email>')
    .replace(URL_QUERY_RE, '$1?<redacted-query>')
    .replace(ROUTE_QUERY_RE, '$1')
    .replace(PROMPT_ID_PATH_RE, (_m, appPrefix: string | undefined) =>
      `${appPrefix ?? ''}/prompts/<redacted>`
    )
    .replace(WINDOWS_USER_PATH_RE, '<redacted-path>')
    .replace(WINDOWS_USER_FWD_PATH_RE, '<redacted-path>')
    .replace(WINDOWS_ABS_PATH_RE, '<redacted-path>')
    .replace(POSIX_HOME_PATH_RE, '<redacted-path>')
    .replace(EXT_ORIGIN_RE, 'ext://')
    .replace(LONG_QUOTED_TEXT_RE, '"<redacted-text>"');

  if (preserveNewlines) {
    text = text
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trimEnd())
      .join('\n')
      .trim();
  } else {
    text = text.replace(/\s+/g, ' ').trim();
  }

  if (text.length > maxLength) {
    return `${text.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
  }
  return text;
}

/**
 * Strictly redacts a route path: strips query params/hashes and redacts real prompt IDs.
 */
export function scrubHealthRoute(rawRoute: string | null | undefined): string {
  if (!rawRoute || typeof rawRoute !== 'string') return '/';
  const noQuery = rawRoute.split(/[?#]/)[0].trim() || '/';

  const promptMatch = noQuery.match(/^(\/app)?\/prompts\/([^/]+)(\/.*)?$/i);
  if (promptMatch) {
    const appPrefix = promptMatch[1] ? '/app' : '';
    const seg = promptMatch[2].trim();
    const rest = promptMatch[3] || '';
    if (STATIC_PROMPT_SEGMENTS.has(seg.toLowerCase())) {
      return scrubHealthText(`${appPrefix}/prompts/${seg.toLowerCase()}${rest ? '/<redacted>' : ''}`);
    }
    return `${appPrefix}/prompts/<redacted>${rest ? '/<redacted>' : ''}`;
  }

  const segments = noQuery.split('/').map((seg) => {
    if (!seg) return '';
    if (seg.length >= 12 && /[0-9]/.test(seg) && /^[A-Za-z0-9_-]+$/.test(seg)) {
      return '<redacted>';
    }
    return seg;
  });

  return scrubHealthText(segments.join('/') || '/', { maxLength: 160 }) || '/';
}

export function scrubHealthDomSnapshot(raw: string | null | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const cleaned = scrubHealthText(raw, {
    preserveNewlines: true,
    maxLength: MAX_EVENT_DOM_SNAPSHOT_CHARS,
  });
  return cleaned.length > 0 ? cleaned : undefined;
}

export function scrubHealthTrace(raw: string | null | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const cleaned = scrubHealthText(raw, {
    preserveNewlines: false,
    maxLength: MAX_EVENT_TRACE_CHARS,
  });
  return cleaned.length > 0 ? cleaned : undefined;
}

export function buildHealthFingerprint(
  kind: PersistedHealthEventKind,
  sourceId: string,
  summary: string
): string {
  const cleanSource = scrubHealthText(sourceId, { maxLength: 80 }).toLowerCase() || 'unknown';
  const normalizedSummary = scrubHealthText(summary, { maxLength: 160 })
    .toLowerCase()
    .replace(/\b\d+(?:\.\d+)?(?:ms|s|m|h)?\b/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return `${kind}:${cleanSource}:${normalizedSummary || 'event'}`;
}

export interface RecordHealthHistoryInput {
  kind: PersistedHealthEventKind;
  sourceId: string;
  label: string;
  category?: string;
  severity: 'warn' | 'fail';
  message: string;
  details?: string;
  trace?: string;
  route: string;
  version: string;
  buildCommit?: string;
  buildTime?: string;
  now: number;
  domSnapshot?: string;
}

const VALID_KINDS = new Set<PersistedHealthEventKind>([
  'check-warn',
  'check-fail',
  'anomaly',
  'error',
]);

export function normalizePersistedHealthHistory(raw: unknown): PersistedHealthEvent[] {
  if (!Array.isArray(raw)) return [];
  const valid: PersistedHealthEvent[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Partial<PersistedHealthEvent>;
    if (typeof item.id !== 'string' || !item.id.trim()) continue;
    if (!item.kind || !VALID_KINDS.has(item.kind)) continue;
    if (typeof item.sourceId !== 'string' || !item.sourceId.trim()) continue;

    const severity: 'warn' | 'fail' = item.severity === 'fail' ? 'fail' : 'warn';
    const message = scrubHealthText(item.message ?? item.label ?? 'Unknown issue', {
      maxLength: 500,
    });
    const label = scrubHealthText(item.label ?? item.sourceId, { maxLength: 140 }) || item.sourceId;
    const route = scrubHealthRoute(item.route);
    const firstSeenAt =
      typeof item.firstSeenAt === 'number' && Number.isFinite(item.firstSeenAt)
        ? item.firstSeenAt
        : Date.now();
    const lastSeenAt =
      typeof item.lastSeenAt === 'number' && Number.isFinite(item.lastSeenAt)
        ? Math.max(firstSeenAt, item.lastSeenAt)
        : firstSeenAt;
    const count =
      typeof item.count === 'number' && Number.isFinite(item.count) && item.count >= 1
        ? Math.floor(item.count)
        : 1;

    valid.push({
      id: item.id.trim(),
      fingerprint:
        typeof item.fingerprint === 'string' && item.fingerprint.trim()
          ? item.fingerprint.trim()
          : buildHealthFingerprint(item.kind, item.sourceId, message),
      kind: item.kind,
      sourceId: scrubHealthText(item.sourceId, { maxLength: 100 }) || 'unknown',
      label,
      category: typeof item.category === 'string' ? item.category.trim() || undefined : undefined,
      severity,
      message,
      details: item.details ? scrubHealthText(item.details, { maxLength: 600 }) || undefined : undefined,
      trace: scrubHealthTrace(item.trace),
      route,
      version: typeof item.version === 'string' && item.version.trim() ? item.version.trim() : 'unknown',
      buildCommit:
        typeof item.buildCommit === 'string' && item.buildCommit.trim()
          ? item.buildCommit.trim()
          : undefined,
      buildTime:
        typeof item.buildTime === 'string' && item.buildTime.trim()
          ? item.buildTime.trim()
          : undefined,
      firstSeenAt,
      lastSeenAt,
      count,
      domSnapshot: scrubHealthDomSnapshot(item.domSnapshot),
    });
  }

  valid.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  return valid.slice(0, MAX_HEALTH_HISTORY_ENTRIES);
}

/**
 * Pure event recorder with 30-minute deduplication by `(fingerprint, route)` and a 75-entry ring buffer cap.
 */
export function recordHealthHistoryEvent(
  history: readonly PersistedHealthEvent[],
  input: RecordHealthHistoryInput
): { next: PersistedHealthEvent[]; event: PersistedHealthEvent } {
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const sourceId = scrubHealthText(input.sourceId, { maxLength: 100 }) || 'unknown';
  const label = scrubHealthText(input.label, { maxLength: 140 }) || sourceId;
  const message = scrubHealthText(input.message, { maxLength: 500 }) || label;
  const details = input.details
    ? scrubHealthText(input.details, { maxLength: 600 }) || undefined
    : undefined;
  const route = scrubHealthRoute(input.route);
  const version = input.version?.trim() || 'unknown';
  const buildCommit =
    typeof input.buildCommit === 'string' && input.buildCommit.trim()
      ? input.buildCommit.trim()
      : BUILD_COMMIT;
  const buildTime =
    typeof input.buildTime === 'string' && input.buildTime.trim()
      ? input.buildTime.trim()
      : BUILD_TIME || undefined;
  const domSnapshot = scrubHealthDomSnapshot(input.domSnapshot);
  const trace = scrubHealthTrace(input.trace);
  const fingerprint = buildHealthFingerprint(input.kind, sourceId, message);

  const list = [...history];
  const existingIdx = list.findIndex(
    (entry) =>
      entry.fingerprint === fingerprint &&
      entry.route === route &&
      Math.abs(now - entry.lastSeenAt) <= HEALTH_HISTORY_DEDUPE_WINDOW_MS
  );

  let event: PersistedHealthEvent;

  if (existingIdx >= 0) {
    const existing = list[existingIdx];
    event = {
      ...existing,
      label,
      category: input.category ?? existing.category,
      severity: input.severity === 'fail' ? 'fail' : existing.severity,
      message,
      details: details ?? existing.details,
      trace: existing.trace ?? trace,
      version,
      buildCommit,
      buildTime: buildTime ?? existing.buildTime,
      firstSeenAt: Math.min(existing.firstSeenAt, now),
      lastSeenAt: Math.max(existing.lastSeenAt, now),
      count: existing.count + 1,
      domSnapshot: existing.domSnapshot ?? domSnapshot,
    };
    list.splice(existingIdx, 1);
    list.unshift(event);
  } else {
    eventSeq = (eventSeq + 1) % 1_000_000;
    event = {
      id: `hh_${now}_${eventSeq}`,
      fingerprint,
      kind: input.kind,
      sourceId,
      label,
      category: input.category,
      severity: input.severity,
      message,
      details,
      trace,
      route,
      version,
      buildCommit,
      buildTime,
      firstSeenAt: now,
      lastSeenAt: now,
      count: 1,
      domSnapshot,
    };
    list.unshift(event);
  }

  list.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  const capped = list.slice(0, MAX_HEALTH_HISTORY_ENTRIES);
  return { next: capped, event };
}

/**
 * Merges two persisted history lists (e.g., early-boot in-memory events + loaded storage)
 * deduplicating by `id` and keeping newest 75 by `lastSeenAt`.
 */
export function mergePersistedHealthHistories(
  localEvents: readonly PersistedHealthEvent[],
  storedEvents: readonly PersistedHealthEvent[]
): PersistedHealthEvent[] {
  let merged = [...storedEvents];
  // Replay local events oldest-first so deduplication and counts stay consistent
  const oldestFirst = [...localEvents].sort((a, b) => a.lastSeenAt - b.lastSeenAt);
  for (const ev of oldestFirst) {
    if (merged.some((m) => m.id === ev.id)) continue;
    const res = recordHealthHistoryEvent(merged, {
      kind: ev.kind,
      sourceId: ev.sourceId,
      label: ev.label,
      category: ev.category,
      severity: ev.severity,
      message: ev.message,
      details: ev.details,
      trace: ev.trace,
      route: ev.route,
      version: ev.version,
      buildCommit: ev.buildCommit,
      buildTime: ev.buildTime,
      now: ev.lastSeenAt,
      domSnapshot: ev.domSnapshot,
    });
    merged = res.next;
  }
  merged.sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  return merged.slice(0, MAX_HEALTH_HISTORY_ENTRIES);
}

function eventSeverityBadge(event: PersistedHealthEvent): string {
  if (event.kind === 'error') return 'ERROR';
  return event.severity === 'fail' ? 'FAIL' : 'WARN';
}

function eventSeverityIcon(event: PersistedHealthEvent): string {
  return event.severity === 'fail' ? '❌' : '⚠️';
}

function formatBuildLine(commit?: string, builtAt?: string): string {
  const c = typeof commit === 'string' && commit.trim() ? commit.trim() : BUILD_COMMIT;
  const t = typeof builtAt === 'string' && builtAt.trim() ? builtAt.trim() : '';
  return t ? `- **Build:** \`${c}\` (${t})` : `- **Build:** \`${c}\``;
}

/**
 * Formats a clean, copy-pasteable Markdown incident report for one historical event,
 * including its captured failure-time structural DOM snapshot when present.
 */
export function formatSingleIncidentReport(event: PersistedHealthEvent): string {
  const lines: string[] = [
    '# AI Studio Powerpack Incident Report',
    '',
    `- **Severity:** ${eventSeverityIcon(event)} \`${eventSeverityBadge(event)}\` (\`${event.kind}\`)`,
    `- **Label:** ${event.label}`,
    `- **Source ID:** \`${event.sourceId}\``,
  ];

  if (event.category) {
    lines.push(`- **Category:** \`${event.category}\``);
  }

  lines.push(
    `- **Route:** \`${event.route}\``,
    `- **Version:** ${event.version}`,
    formatBuildLine(event.buildCommit, event.buildTime),
    `- **Occurrences:** ${event.count}`,
    `- **First Seen:** ${new Date(event.firstSeenAt).toISOString()}`,
    `- **Last Seen:** ${new Date(event.lastSeenAt).toISOString()}`,
    `- **Fingerprint:** \`${event.fingerprint}\``,
    '',
    '## Summary',
    event.message
  );

  if (event.details) {
    lines.push('', '## Details', event.details);
  }

  if (event.trace && event.trace.trim().length > 0) {
    lines.push(
      '',
      '## Structural Trace (at Failure Time)',
      '```text',
      event.trace.trim(),
      '```'
    );
  }

  if (event.domSnapshot && event.domSnapshot.trim().length > 0) {
    lines.push(
      '',
      '## Captured Structural DOM Snapshot (at Failure Time)',
      '```text',
      event.domSnapshot.trim(),
      '```'
    );
  }

  lines.push(
    '',
    '_Privacy: structural tags & error details only — zero chat text, titles, emails, or prompt IDs._'
  );

  return scrubHealthText(lines.join('\n'), { preserveNewlines: true, maxLength: 6000 });
}

/**
 * Formats a clean Markdown summary report of all persisted issue history entries.
 */
export function formatHistoryReport(
  events: readonly PersistedHealthEvent[],
  version: string,
  now: Date = new Date(),
  buildCommit: string = BUILD_COMMIT,
  buildTime: string = BUILD_TIME
): string {
  const lines: string[] = [
    '# AI Studio Powerpack Persisted Issue History',
    '',
    `- **Version:** ${version || 'unknown'}`,
    formatBuildLine(buildCommit, buildTime),
    `- **Exported:** ${now.toISOString()}`,
    `- **Recorded Incidents:** ${events.length} (max ${MAX_HEALTH_HISTORY_ENTRIES})`,
    '',
    '## Incidents',
  ];

  if (events.length === 0) {
    lines.push('None.');
  } else {
    for (const ev of events) {
      const countTag = ev.count > 1 ? ` (×${ev.count})` : '';
      const catTag = ev.category ? `[${ev.category}] ` : '';
      const lastIso = new Date(ev.lastSeenAt).toISOString();
      const firstIso = new Date(ev.firstSeenAt).toISOString();
      const evBuildTag = formatCompactBuildTag(ev.buildCommit ?? '');
      lines.push(
        `- ${eventSeverityIcon(ev)} **${catTag}${ev.label}** (\`${ev.sourceId}\` · \`${eventSeverityBadge(ev)}\`)${countTag}`
      );
      lines.push(`  - Message: ${ev.message}`);
      if (ev.details) {
        lines.push(`  - Details: ${ev.details}`);
      }
      if (ev.trace) {
        lines.push(`  - Trace: \`${ev.trace.replace(/`/g, "'")}\``);
      }
      lines.push(
        `  - Meta: Route \`${ev.route}\` · v${ev.version}${evBuildTag ? ` · build ${evBuildTag}` : ''} · Last ${lastIso}${ev.count > 1 ? ` · First ${firstIso}` : ''}`
      );
      if (ev.domSnapshot) {
        lines.push(`  - DOM Snapshot: captured (${ev.domSnapshot.length} chars)`);
      }
    }
  }

  lines.push(
    '',
    '_Privacy: structural tags & error details only — zero chat text, titles, emails, or prompt IDs._'
  );

  return scrubHealthText(lines.join('\n'), { preserveNewlines: true, maxLength: 32000 });
}
