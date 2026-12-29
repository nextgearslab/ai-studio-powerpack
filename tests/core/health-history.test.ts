import { afterEach, describe, expect, it, vi } from 'vitest';
import { HealthMonitor } from '../../src/core/health';
import {
  HEALTH_HISTORY_DEDUPE_WINDOW_MS,
  MAX_EVENT_DOM_SNAPSHOT_CHARS,
  MAX_HEALTH_HISTORY_ENTRIES,
  formatHistoryReport,
  formatSingleIncidentReport,
  recordHealthHistoryEvent,
  scrubHealthRoute,
  scrubHealthText,
} from '../../src/core/health-history';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import { STORAGE_KEYS, type PersistedHealthEvent } from '../../src/core/types';
import { HealthDiagnosticsModal } from '../../src/core/ui/health-modal';
import { ShadowHostManager } from '../../src/core/ui/shadow-host';

function createMemoryBackend(): StorageBackend {
  const store = new Map<string, unknown>();
  const listeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
  >();

  return {
    async get(keys) {
      const out: Record<string, unknown> = {};
      if (keys === null) {
        for (const [k, v] of store.entries()) out[k] = structuredClone(v);
        return out;
      }
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        if (store.has(k)) out[k] = structuredClone(store.get(k));
      }
      return out;
    },
    async set(items) {
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: store.get(k), newValue: structuredClone(v) };
        store.set(k, structuredClone(v));
      }
      for (const fn of listeners) fn(changes);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const k of list) {
        if (store.has(k)) {
          changes[k] = { oldValue: store.get(k), newValue: undefined };
          store.delete(k);
        }
      }
      for (const fn of listeners) fn(changes);
    },
    addChangeListener(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

describe('health-history pure helpers', () => {
  it('strictly scrubs prompt IDs, /app/prompts IDs, query params, emails, and local paths', () => {
    expect(scrubHealthRoute('/prompts/1AbCdEfGhIjKlMnOpQrStUvWx?model=gemini-2.5-pro&tab=1')).toBe(
      '/prompts/<redacted>'
    );
    expect(scrubHealthRoute('/app/prompts/9XyZ1234567890AbCdEf?foo=bar')).toBe(
      '/app/prompts/<redacted>'
    );
    expect(scrubHealthRoute('/prompts/new_chat?model=gemini-2.5-pro')).toBe('/prompts/new_chat');
    expect(scrubHealthRoute('/prompts/library')).toBe('/prompts/library');

    const raw =
      'Failed for sample.user@example.test at https://aistudio.google.com/app/prompts/1AbCdEfGhIjKlMnOp?key=secret123&token=xyz from C:\\Users\\sampledev\\repo\\file.ts and /Users/sampledev/notes.txt';
    const scrubbed = scrubHealthText(raw);

    expect(scrubbed).toContain('<redacted-email>');
    expect(scrubbed).toContain('/app/prompts/<redacted>');
    expect(scrubbed).toContain('<redacted-query>');
    expect(scrubbed).toContain('<redacted-path>');
    expect(scrubbed).not.toContain('sample.user@example.test');
    expect(scrubbed).not.toContain('1AbCdEfGhIjKlMnOp');
    expect(scrubbed).not.toContain('secret123');
    expect(scrubbed).not.toContain('sampledev');
  });

  it('deduplicates matching (fingerprint, route) within 30 minutes and creates a new record after 30 minutes', () => {
    const t0 = 1_700_000_000_000;
    const first = recordHealthHistoryEvent([], {
      kind: 'check-warn',
      sourceId: 'dom:turn-footer',
      label: 'Model Turn Action Footer',
      category: 'dom',
      severity: 'warn',
      message: '0/3 model turns expose action footer',
      route: '/prompts/1AbCdEfGhIjKlMnOpQr',
      version: '1.1.0',
      now: t0,
      domSnapshot: 'route: /prompts/1AbCdEfGhIjKlMnOpQr\nms-elements: ms-chat-turn (3)',
    });

    expect(first.next).toHaveLength(1);
    expect(first.event.count).toBe(1);
    expect(first.event.route).toBe('/prompts/<redacted>');
    expect(first.event.domSnapshot).toContain('/prompts/<redacted>');
    expect(first.event.domSnapshot).not.toContain('1AbCdEfGhIjKlMnOpQr');

    // Same issue 10 minutes later on same redacted route -> merges into existing record
    const t10 = t0 + 10 * 60 * 1000;
    const second = recordHealthHistoryEvent(first.next, {
      kind: 'check-warn',
      sourceId: 'dom:turn-footer',
      label: 'Model Turn Action Footer',
      category: 'dom',
      severity: 'warn',
      message: '0/5 model turns expose action footer',
      route: '/prompts/9ZyXwVuTsRqPoNmLkJi',
      version: '1.1.0',
      now: t10,
    });

    expect(second.next).toHaveLength(1);
    expect(second.event.count).toBe(2);
    expect(second.event.firstSeenAt).toBe(t0);
    expect(second.event.lastSeenAt).toBe(t10);
    // Preserves previously captured DOM snapshot
    expect(second.event.domSnapshot).toContain('ms-chat-turn (3)');

    // Same issue 31 minutes after lastSeenAt -> creates a distinct record
    const t41 = t10 + HEALTH_HISTORY_DEDUPE_WINDOW_MS + 60_000;
    const third = recordHealthHistoryEvent(second.next, {
      kind: 'check-warn',
      sourceId: 'dom:turn-footer',
      label: 'Model Turn Action Footer',
      category: 'dom',
      severity: 'warn',
      message: '0/5 model turns expose action footer',
      route: '/prompts/9ZyXwVuTsRqPoNmLkJi',
      version: '1.1.0',
      now: t41,
    });

    expect(third.next).toHaveLength(2);
    expect(third.next[0].lastSeenAt).toBe(t41);
    expect(third.next[0].count).toBe(1);
    expect(third.next[1].count).toBe(2);
  });

  it('enforces the 75-entry ring buffer cap (newest first) and truncates DOM snapshots <= 1800 chars', () => {
    let list: PersistedHealthEvent[] = [];
    const base = 1_700_000_000_000;

    for (let i = 0; i < 90; i++) {
      const res = recordHealthHistoryEvent(list, {
        kind: 'anomaly',
        sourceId: `src:item-${i}`,
        label: `Incident ${i}`,
        severity: 'warn',
        message: `Unique failure event ${i}`,
        route: '/prompts/new_chat',
        version: '1.1.0',
        now: base + i * 1000,
        domSnapshot: i === 89 ? 'x'.repeat(2500) : undefined,
      });
      list = res.next;
    }

    expect(list).toHaveLength(MAX_HEALTH_HISTORY_ENTRIES);
    expect(list[0].sourceId).toBe('src:item-89');
    expect(list[list.length - 1].sourceId).toBe('src:item-15');
    expect(list[0].domSnapshot!.length).toBeLessThanOrEqual(MAX_EVENT_DOM_SNAPSHOT_CHARS);
  });

  it('formats single-incident and full-history Markdown reports cleanly', () => {
    const { event, next } = recordHealthHistoryEvent([], {
      kind: 'error',
      sourceId: 'plugin:sample:error',
      label: 'Sample Plugin Error',
      category: 'plugin',
      severity: 'fail',
      message: 'Failed for dev@example.test',
      details: 'at C:\\Users\\devuser\\ext\\plugin.ts:12',
      route: '/prompts/1AbCdEfGhIjKlMnOp',
      version: '1.2.0',
      buildCommit: 'a1b2c3d',
      buildTime: '2026-12-26T16:30:00.000Z',
      now: Date.UTC(2026, 3, 15, 10, 30, 0),
      domSnapshot: 'route: /prompts/<redacted>\nms-elements (1 distinct): ms-chat-turn (2)',
    });

    const single = formatSingleIncidentReport(event);
    expect(single).toContain('# AI Studio Powerpack Incident Report');
    expect(single).toContain('`ERROR`');
    expect(single).toContain('`plugin:sample:error`');
    expect(single).toContain('- **Build:** `a1b2c3d` (2026-12-26T16:30:00.000Z)');
    expect(single).toContain('## Captured Structural DOM Snapshot (at Failure Time)');
    expect(single).toContain('ms-chat-turn (2)');
    expect(single).not.toContain('dev@example.test');
    expect(single).not.toContain('devuser');

    const full = formatHistoryReport(
      next,
      '1.2.0',
      new Date(Date.UTC(2026, 3, 15, 11, 0, 0)),
      'a1b2c3d',
      '2026-12-26T16:30:00.000Z'
    );
    expect(full).toContain('# AI Studio Powerpack Persisted Issue History');
    expect(full).toContain('- **Build:** `a1b2c3d` (2026-12-26T16:30:00.000Z)');
    expect(full).toContain('build a1b2c3d');
    expect(full).toContain('Recorded Incidents:** 1');
    expect(full).toContain('Sample Plugin Error');
    expect(full).toContain('DOM Snapshot: captured');
  });

  it('redacts PII/extension origins in trace, updates missing trace on 30-min dedupe, and preserves trace in Diagnostic Report after route change', async () => {
    const t0 = 1_700_000_000_000;

    // 1. Initial entry without trace, then duplicate within 30 min WITH trace -> updates trace & scrubs PII
    const first = recordHealthHistoryEvent([], {
      kind: 'check-warn',
      sourceId: 'dom:turn-footer',
      label: 'Model Turn Action Footer',
      category: 'dom',
      severity: 'warn',
      message: '0/2 model turns expose footer',
      route: '/prompts/1AbCdEfGhIjKlMnOpQr',
      version: '1.2.0',
      now: t0,
    });
    expect(first.event.trace).toBeUndefined();

    const second = recordHealthHistoryEvent(first.next, {
      kind: 'check-warn',
      sourceId: 'dom:turn-footer',
      label: 'Model Turn Action Footer',
      category: 'dom',
      severity: 'warn',
      message: '0/2 model turns expose footer',
      trace:
        'btns=button aria="Rate" icon=thumb_up in=div.bar > ms-chat-turn-options src=chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef/content.js moz-extension://1234-abcd/bg.js https://aistudio.google.com/prompts/9XyZ1234567890Ab?token=secret dev@example.test',
      route: '/prompts/9ZyXwVuTsRqPoNmLkJi',
      version: '1.2.0',
      now: t0 + 5 * 60 * 1000,
    });
    expect(second.next).toHaveLength(1);
    expect(second.event.count).toBe(2);
    expect(second.event.trace).toContain('in=div.bar > ms-chat-turn-options');
    expect(second.event.trace).toContain('ext://content.js');
    expect(second.event.trace).toContain('ext://bg.js');
    expect(second.event.trace).toContain('/prompts/<redacted>');
    expect(second.event.trace).toContain('<redacted-email>');
    expect(second.event.trace).not.toContain('chrome-extension://');
    expect(second.event.trace).not.toContain('moz-extension://');
    expect(second.event.trace).not.toContain('9XyZ1234567890Ab');
    expect(second.event.trace).not.toContain('token=secret');
    expect(second.event.trace).not.toContain('dev@example.test');

    // Duplicate without trace preserves existing trace
    const third = recordHealthHistoryEvent(second.next, {
      kind: 'check-warn',
      sourceId: 'dom:turn-footer',
      label: 'Model Turn Action Footer',
      category: 'dom',
      severity: 'warn',
      message: '0/2 model turns expose footer',
      route: '/prompts/9ZyXwVuTsRqPoNmLkJi',
      version: '1.2.0',
      now: t0 + 10 * 60 * 1000,
    });
    expect(third.event.count).toBe(3);
    expect(third.event.trace).toBe(second.event.trace);

    // 2. End-to-end HealthMonitor: warning fires on chat route, user navigates away to /prompts/new_chat,
    //    and Markdown Diagnostic Report STILL contains the persisted trace under Persisted Issue History!
    const backend = createMemoryBackend();
    const storage = new StorageManager(backend);
    let currentRoute = '/prompts/1AbCdEfGhIjKlMnOpQr';
    const health = new HealthMonitor({
      retryDelayMs: 0,
      storage,
      getVersion: () => '1.2.0',
      getRoute: () => currentRoute,
    });
    await health.loadHistory();

    let onChat = true;
    health.registerCheck({
      id: 'dom:turn-footer',
      name: 'Model Turn Action Footer',
      category: 'dom',
      applies: () => onChat,
      run: () => ({
        status: 'warn',
        details: '0/1 model turn exposes footer',
        trace: 'turns=1 withBtn=1 | btns=button aria="Feedback" icon=spark in=div.new-bar > ms-chat-turn-options',
      }),
    });

    await health.runAllChecks();
    await health.flushHistory();

    // User navigates away to /prompts/new_chat where dom:turn-footer is now skipped
    onChat = false;
    currentRoute = '/prompts/new_chat';
    await health.runAllChecks();

    const reportAfterNav = health.buildDiagnosticReport({
      version: '1.2.0',
      routePattern: '/prompts/new_chat',
      enabledPlugins: ['read-aloud'],
    });

    expect(reportAfterNav).toContain('## Persisted Issue History (Last 5)');
    expect(reportAfterNav).toContain('dom:turn-footer');
    expect(reportAfterNav).toContain(
      'Trace: `turns=1 withBtn=1 | btns=button aria="Feedback" icon=spark in=div.new-bar > ms-chat-turn-options`'
    );

    health.dispose();
    storage.dispose();
  });
});

describe('HealthMonitor persistence across reloads & Diagnostics modal history tab', () => {
  afterEach(() => {
    document.getElementById('aispp-shadow-host')?.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('persists post-retry check failures, anomalies, and errors across simulated page reloads while keeping live pill clean', async () => {
    const backend = createMemoryBackend();
    const storage1 = new StorageManager(backend);
    let clock = 1_700_000_000_000;

    // Session 1: transient DOM check recovers on retry (must NOT be logged); persistent DOM check warns (MUST be logged)
    let transientRuns = 0;
    const health1 = new HealthMonitor({
      retryDelayMs: 0,
      now: () => (clock += 1000),
      storage: storage1,
      getVersion: () => '1.1.0',
      getRoute: () => '/prompts/1AbCdEfGhIjKlMnOpQr?foo=bar',
      collectDomSnapshot: () => 'route: /prompts/<redacted>\nms-elements (1 distinct): ms-token-status (3)',
    });
    await health1.loadHistory();

    health1.registerCheck({
      id: 'dom:flaky-ok',
      name: 'Transient Hydration',
      category: 'dom',
      run: () => {
        transientRuns++;
        return transientRuns === 1
          ? { status: 'warn', details: 'Hydrating...' }
          : { status: 'ok', details: 'Hydrated' };
      },
    });
    health1.registerCheck({
      id: 'dom:real-drift',
      name: 'Persistent Drift',
      category: 'dom',
      run: () => ({ status: 'warn', details: 'Missing selector for user@example.test' }),
    });

    await health1.runAllChecks();
    health1.reportError('sample-plugin', new Error('Boom at C:\\Users\\sample\\app.ts'));
    await health1.flushHistory();

    const history1 = health1.getHistory();
    expect(history1.some((e) => e.sourceId === 'dom:flaky-ok')).toBe(false);
    expect(history1.some((e) => e.sourceId === 'dom:real-drift')).toBe(true);
    expect(history1.some((e) => e.kind === 'error')).toBe(true);
    const driftEvent = history1.find((e) => e.sourceId === 'dom:real-drift')!;
    expect(driftEvent.domSnapshot).toContain('ms-token-status (3)');
    expect(driftEvent.buildCommit).toBeTruthy();
    expect(driftEvent.message).not.toContain('user@example.test');
    expect(driftEvent.route).toBe('/prompts/<redacted>');

    // Verify stored under aispp:data:core:healthHistory
    const rawStored = await storage1.get<unknown[]>(STORAGE_KEYS.HEALTH_HISTORY, []);
    expect(rawStored).toHaveLength(2);

    health1.dispose();
    storage1.dispose();

    // Session 2 (simulated page reload): fresh StorageManager & HealthMonitor on same backend
    const storage2 = new StorageManager(backend);
    const health2 = new HealthMonitor({
      retryDelayMs: 0,
      now: () => (clock += 1000),
      storage: storage2,
      getVersion: () => '1.1.0',
      getRoute: () => '/prompts/new_chat',
    });
    await health2.loadHistory();

    // Live status is healthy (pill does NOT nag for resolved past history)
    expect(health2.getSummary().overall).toBe('ok');
    expect(health2.getSummary().activeIssueCount).toBe(0);

    // Persisted history survived the reload intact
    const reloadedHistory = health2.getHistory();
    expect(reloadedHistory).toHaveLength(2);
    expect(health2.buildIncidentReport(driftEvent.id)).toContain('ms-token-status (3)');

    // Diagnostic report appends compact Persisted Issue History (Last 5)
    const fullReport = health2.buildDiagnosticReport({
      version: '1.1.0',
      buildCommit: 'c0ffee1',
      buildTime: '2026-12-26T16:30:00.000Z',
      routePattern: '/prompts/new_chat',
      enabledPlugins: ['usage-meter'],
    });
    expect(fullReport).toContain('- **Build:** `c0ffee1` (2026-12-26T16:30:00.000Z)');
    expect(fullReport).toContain('## Persisted Issue History (Last 5)');
    expect(fullReport).toContain('dom:real-drift');

    // Open Diagnostics modal and inspect Issue History tab
    const ui = new ShadowHostManager(storage2);
    await ui.mount();
    const modal = new HealthDiagnosticsModal({
      health: health2,
      ui,
      getReportMeta: () => ({
        version: '1.1.0',
        buildCommit: 'c0ffee1',
        buildTime: '2026-12-26T16:30:00.000Z',
        routePattern: '/prompts/new_chat',
        enabledPlugins: [],
      }),
    });
    modal.open();

    const shadow = document.getElementById('aispp-shadow-host')?.shadowRoot;
    expect(shadow?.querySelector('.aispp-health-build-meta')?.textContent).toBe(
      'v1.1.0 · build c0ffee1'
    );
    const historyTab = shadow?.querySelector<HTMLButtonElement>('button[data-tab="history"]');
    expect(historyTab?.textContent).toBe('Issue History (2)');
    historyTab?.click();

    const modalBody = shadow?.querySelector('.aispp-health-body');
    expect(modalBody?.textContent).toContain('Persistent Drift');
    expect(modalBody?.textContent).toContain('Past');
    expect(modalBody?.textContent).toContain(`build ${driftEvent.buildCommit}`);
    expect(modalBody?.querySelector('details.aispp-health-snapshot-details')?.textContent).toContain(
      'ms-token-status (3)'
    );

    // Manual Clear History wipes both memory and storage
    await health2.clearHistory();
    expect(health2.getHistory()).toHaveLength(0);
    expect(await storage2.get<unknown[]>(STORAGE_KEYS.HEALTH_HISTORY, [])).toEqual([]);
    expect(historyTab?.textContent).toBe('Issue History (0)');
    expect(modalBody?.textContent).toContain('No past warnings or errors recorded.');

    modal.dispose();
    health2.dispose();
    storage2.dispose();
  });
});
