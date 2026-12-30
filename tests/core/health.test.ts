import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  aistudioAdapter,
  collectSanitizedDomHints,
  getHeaderTokenCount,
  getHeaderTokenCounterStatus,
  getSanitizedRoutePattern,
  registerAiStudioHealthProbes,
} from '../../src/adapters/aistudio';
import { BUILD_VERSION } from '../../src/core/build-info';
import { IsolatedBridgeClient, MainBridgeHost } from '../../src/core/bridge';
import { EventBus } from '../../src/core/event-bus';
import {
  DEFAULT_MAX_ANOMALIES,
  HealthMonitor,
  sanitizeDiagnosticText,
} from '../../src/core/health';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, PowerpackPlugin } from '../../src/core/types';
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
        for (const [k, v] of store.entries()) out[k] = v;
        return out;
      }
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        if (store.has(k)) out[k] = store.get(k);
      }
      return out;
    },
    async set(items) {
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: store.get(k), newValue: v };
        store.set(k, v);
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

const mockBridge: MainBridgeClient = {
  setFlag: vi.fn(),
  setFlags: vi.fn(),
  requestStats: vi.fn(),
};

describe('HealthMonitor core engine', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('supports check registration, applies() skipping, and clean disposal', async () => {
    const health = new HealthMonitor({ retryDelayMs: 0 });
    let onChatRoute = false;

    const unsub1 = health.registerCheck({
      id: 'core:ok',
      name: 'Core OK',
      category: 'core',
      run: () => ({ status: 'ok', details: 'Healthy' }),
    });

    health.registerCheck({
      id: 'dom:chat-only',
      name: 'Chat Only Probe',
      category: 'dom',
      applies: () => onChatRoute,
      run: () => ({ status: 'ok', details: 'Chat matched' }),
    });

    const first = await health.runAllChecks();
    expect(first.overall).toBe('ok');
    expect(first.activeIssueCount).toBe(0);
    expect(first.checks.find((c) => c.id === 'core:ok')?.status).toBe('ok');
    expect(first.checks.find((c) => c.id === 'dom:chat-only')?.status).toBe('skipped');

    onChatRoute = true;
    const second = await health.runAllChecks();
    expect(second.checks.find((c) => c.id === 'dom:chat-only')?.status).toBe('ok');

    // Disposing a registered check removes it and its snapshot cleanly
    unsub1();
    const afterDispose = health.getSummary();
    expect(afterDispose.checks.map((c) => c.id)).toEqual(['dom:chat-only']);
  });

  it('retries failing DOM probes once after 2s: transient failure stays healthy, persistent failure escalates', async () => {
    vi.useFakeTimers();

    const health = new HealthMonitor({ retryDelayMs: 2000 });
    let transientCalls = 0;
    let persistentCalls = 0;

    health.registerCheck({
      id: 'dom:transient',
      name: 'Transient Hydration Probe',
      category: 'dom',
      run: () => {
        transientCalls++;
        if (transientCalls === 1) {
          return { status: 'error', details: 'Not hydrated yet' };
        }
        return { status: 'ok', details: 'Hydrated on retry' };
      },
    });

    health.registerCheck({
      id: 'dom:persistent',
      name: 'Broken Selector Probe',
      category: 'dom',
      run: () => {
        persistentCalls++;
        return { status: 'error', details: 'Selector permanently missing' };
      },
    });

    const observedSummaries: Array<{ running: boolean; overall: string; issues: number }> = [];
    health.subscribe((s) => {
      observedSummaries.push({ running: s.running, overall: s.overall, issues: s.activeIssueCount });
    });

    const runPromise = health.runAllChecks();

    // Let first pass finish and enter the 2s retry delay
    await vi.advanceTimersByTimeAsync(1000);
    expect(transientCalls).toBe(1);
    expect(persistentCalls).toBe(1);
    // Must NOT have escalated to an active issue before the 2s retry completes
    expect(health.getSummary().activeIssueCount).toBe(0);
    expect(health.getSummary().overall).toBe('ok');

    // Advance past 2000ms retry window
    await vi.advanceTimersByTimeAsync(1100);
    const summary = await runPromise;

    expect(transientCalls).toBe(2);
    expect(persistentCalls).toBe(2);

    const transientSnap = summary.checks.find((c) => c.id === 'dom:transient');
    const persistentSnap = summary.checks.find((c) => c.id === 'dom:persistent');

    expect(transientSnap?.status).toBe('ok');
    expect(transientSnap?.retried).toBe(true);
    expect(persistentSnap?.status).toBe('error');
    expect(persistentSnap?.retried).toBe(true);

    // Only the persistent failure escalates
    expect(summary.activeIssueCount).toBe(1);
    expect(summary.overall).toBe('error');
    expect(observedSummaries[observedSummaries.length - 1]).toEqual({
      running: false,
      overall: 'error',
      issues: 1,
    });
  });

  it('deduplicates anomalies with count/ts updates, caps ring buffer at 40, and supports dismiss/undismiss', async () => {
    let clock = 1000;
    const health = new HealthMonitor({ now: () => (clock += 100) });

    const first = health.reportAnomaly({
      id: 'net:drift',
      source: 'usage-meter',
      category: 'network',
      severity: 'warn',
      message: 'Network capture missed 2+ turns',
    });
    expect(first.count).toBe(1);
    const firstTs = first.ts;

    const second = health.reportAnomaly({
      id: 'net:drift',
      source: 'usage-meter',
      category: 'network',
      severity: 'warn',
      message: 'Network capture missed 2+ turns',
    });
    expect(second.count).toBe(2);
    expect(second.ts).toBeGreaterThan(firstTs);
    expect(health.getSummary().anomalies).toHaveLength(1);
    expect(health.getSummary().activeIssueCount).toBe(1);
    expect(health.getSummary().overall).toBe('warn');

    // Dismiss hides from active count and returns overall to ok
    health.dismissIssue('net:drift');
    expect(health.getSummary().activeIssueCount).toBe(0);
    expect(health.getSummary().overall).toBe('ok');
    expect(health.getSummary().dismissedIds).toContain('net:drift');

    // Undismiss restores it
    health.undismissAll();
    expect(health.getSummary().activeIssueCount).toBe(1);
    expect(health.getSummary().overall).toBe('warn');

    // Ring buffer caps cleanly at DEFAULT_MAX_ANOMALIES (40)
    for (let i = 0; i < 55; i++) {
      health.reportAnomaly({
        id: `ring:item-${i}`,
        source: 'test',
        category: 'plugin',
        severity: 'warn',
        message: `Anomaly ${i}`,
      });
    }
    const summary = health.getSummary();
    expect(summary.anomalies).toHaveLength(DEFAULT_MAX_ANOMALIES);
    // Newest kept, oldest evicted
    expect(summary.anomalies[0].id).toBe('ring:item-54');
    expect(summary.anomalies.some((a) => a.id === 'net:drift')).toBe(false);
    expect(summary.anomalies.some((a) => a.id === 'ring:item-0')).toBe(false);

    // clearAnomaly removes a single item; clearAllAnomalies empties the log
    health.clearAnomaly('ring:item-54');
    expect(health.getSummary().anomalies).toHaveLength(DEFAULT_MAX_ANOMALIES - 1);
    health.clearAllAnomalies();
    expect(health.getSummary().anomalies).toHaveLength(0);
  });

  it('strictly scrubs emails, real prompt IDs, and local Windows/POSIX paths in sanitizeDiagnosticText and buildDiagnosticReport', async () => {
    const raw = [
      'Contact jane.doe+work@example.com about https://aistudio.google.com/prompts/1AbCdEfGhIjKlMnOpQrStUvWx',
      'Static routes /prompts/new_chat and /prompts/library must stay readable',
      'Stack: at C:\\Users\\itsne\\Documents\\Code\\secret-project\\src\\app.ts:42:10',
      'Also C:/Users/alice/Desktop/private.txt and /Users/bob/notes.md',
    ].join('\n');

    const scrubbed = sanitizeDiagnosticText(raw);
    expect(scrubbed).not.toContain('jane.doe+work@example.com');
    expect(scrubbed).toContain('<redacted-email>');
    expect(scrubbed).not.toContain('1AbCdEfGhIjKlMnOpQrStUvWx');
    expect(scrubbed).toContain('/prompts/<redacted>');
    expect(scrubbed).toContain('/prompts/new_chat');
    expect(scrubbed).toContain('/prompts/library');
    expect(scrubbed).not.toContain('C:\\Users\\itsne');
    expect(scrubbed).not.toContain('C:/Users/alice');
    expect(scrubbed).not.toContain('/Users/bob');
    expect(scrubbed).toContain('<redacted-path>');

    const health = new HealthMonitor({ retryDelayMs: 0 });
    health.registerCheck({
      id: 'dom:test-fail',
      name: 'Test Probe',
      category: 'dom',
      run: () => ({
        status: 'error',
        details: 'Failed for user@secret.org on /prompts/9z8y7x6w5v4u3t2s',
        hint: 'Source C:\\Users\\developer\\repo\\file.ts',
      }),
    });
    await health.runAllChecks();
    health.reportAnomaly({
      id: 'plugin:leaky-err',
      source: 'demo',
      category: 'plugin',
      severity: 'error',
      message: 'Crash for admin@private.io at C:\\Users\\private\\ext\\index.js',
    });

    const report = health.buildDiagnosticReport({
      version: '1.1.0',
      routePattern: '/prompts/1AbCdEfGhIjKlMnOpQrStUvWx',
      enabledPlugins: ['usage-meter', 'wide-chat'],
      domSnapshot: 'route: /prompts/1AbCdEfGhIjKlMnOpQrStUvWx\nms-elements (1 distinct): ms-chat-turn (2)',
      now: new Date('2026-01-15T12:00:00.000Z'),
    });

    expect(report).toContain('# AI Studio Powerpack Diagnostic Report');
    expect(report).toContain('1.1.0');
    expect(report).toContain('/prompts/<redacted>');
    expect(report).toContain('<redacted-email>');
    expect(report).toContain('<redacted-path>');
    expect(report).not.toContain('user@secret.org');
    expect(report).not.toContain('admin@private.io');
    expect(report).not.toContain('1AbCdEfGhIjKlMnOpQrStUvWx');
    expect(report).not.toContain('9z8y7x6w5v4u3t2s');
    expect(report).not.toContain('C:\\Users\\developer');
    expect(report).not.toContain('C:\\Users\\private');
  });
});

describe('AI Studio sanitized DOM hints & route-aware probes', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('collectSanitizedDomHints captures ms-* tags, aria-labels, and Material icons while NEVER capturing chat prose, titles, prompts, or emails', () => {
    const header = document.createElement('ms-prompt-header');
    const titleInput = document.createElement('input');
    titleInput.value = 'CONFIDENTIAL Q4 ACQUISITION STRATEGY';
    const accountBtn = document.createElement('button');
    accountBtn.setAttribute('aria-label', 'Google Account: Secret Person (ceo@secretcorp.com)');
    const shareBtn = document.createElement('button');
    shareBtn.setAttribute('aria-label', 'Share prompt');
    const shareIcon = document.createElement('mat-icon');
    shareIcon.textContent = 'share';
    shareBtn.appendChild(shareIcon);
    header.append(titleInput, accountBtn, shareBtn);

    const turn = document.createElement('ms-chat-turn');
    const modelWrap = document.createElement('div');
    modelWrap.setAttribute('data-turn-role', 'Model');
    const p = document.createElement('p');
    p.textContent = 'TOP SECRET MEDICAL RECORD AND PRIVATE PASSWORD 998877';
    const footer = document.createElement('div');
    footer.className = 'turn-footer';

    const thumbUpBtn = document.createElement('button');
    thumbUpBtn.setAttribute('aria-label', 'Good response');
    const thumbUpIcon = document.createElement('mat-icon');
    thumbUpIcon.textContent = 'thumb_up';
    thumbUpBtn.appendChild(thumbUpIcon);

    const copyBtn = document.createElement('button');
    copyBtn.setAttribute('aria-label', 'Copy');
    const copyIcon = document.createElement('span');
    copyIcon.className = 'material-symbols-outlined';
    copyIcon.textContent = 'content_copy';
    copyBtn.appendChild(copyIcon);

    footer.append(thumbUpBtn, copyBtn);
    modelWrap.append(p, footer);
    turn.appendChild(modelWrap);

    const composer = document.createElement('ms-prompt-box');
    const ta = document.createElement('textarea');
    ta.setAttribute('placeholder', 'Type something');
    ta.value = 'MY PRIVATE UNSENT USER PROMPT WITH SSN 123-45-6789';
    const runBtn = document.createElement('button');
    runBtn.setAttribute('aria-label', 'Run');
    const runIcon = document.createElement('mat-icon');
    runIcon.textContent = 'arrow_upward';
    runBtn.appendChild(runIcon);
    composer.append(ta, runBtn);

    document.body.append(header, turn, composer);

    const snapshot = collectSanitizedDomHints(document, '/prompts/1z9y8x7w6v5u4t3s2r1q');

    // Structural metadata IS captured
    expect(snapshot).toContain('route: /prompts/<redacted>');
    expect(snapshot).toContain('right-panel: open=false panels=0');
    expect(snapshot).toContain('ms-chat-turn (1)');
    expect(snapshot).toContain('ms-prompt-box (1)');
    expect(snapshot).toContain('ms-prompt-header (1)');
    expect(snapshot).toContain('aria="Share prompt" icon=share');
    expect(snapshot).toContain('aria="Google Account"');
    expect(snapshot).toContain('aria="Good response" icon=thumb_up');
    expect(snapshot).toContain('aria="Copy" icon=content_copy');
    expect(snapshot).toContain('aria="Run" icon=arrow_upward');

    // Zero PII / chat text / titles / prompts / emails / prompt IDs
    expect(snapshot).not.toContain('TOP SECRET MEDICAL RECORD');
    expect(snapshot).not.toContain('PRIVATE PASSWORD');
    expect(snapshot).not.toContain('CONFIDENTIAL Q4 ACQUISITION');
    expect(snapshot).not.toContain('MY PRIVATE UNSENT USER PROMPT');
    expect(snapshot).not.toContain('123-45-6789');
    expect(snapshot).not.toContain('ceo@secretcorp.com');
    expect(snapshot).not.toContain('Secret Person');
    expect(snapshot).not.toContain('1z9y8x7w6v5u4t3s2r1q');
  });

  it('sanitizes routes properly and skips chat-turn probes on /prompts/new_chat', async () => {
    expect(getSanitizedRoutePattern('/prompts/new_chat')).toBe('/prompts/new_chat');
    expect(getSanitizedRoutePattern('/prompts/abc123XYZ789')).toBe('/prompts/<redacted>');
    expect(getSanitizedRoutePattern('/history')).toBe('/history');

    const health = new HealthMonitor({ retryDelayMs: 0 });
    const dispose = registerAiStudioHealthProbes(health, {
      doc: document,
      getPathname: () => '/prompts/new_chat',
      getHref: () => 'https://aistudio.google.com/prompts/new_chat',
    });

    const summary = await health.runAllChecks();
    expect(summary.checks.find((c) => c.id === 'dom:model-turns')?.status).toBe('skipped');
    expect(summary.checks.find((c) => c.id === 'dom:turn-footer')?.status).toBe('skipped');
    expect(summary.checks.find((c) => c.id === 'dom:chat-title-and-tokens')?.status).toBe('skipped');
    // Core prompt input check DOES apply on /prompts/new_chat
    expect(summary.checks.find((c) => c.id === 'dom:prompt-input')?.status).toBe('error');

    dispose();
  });

  it('dom:turn-footer returns ok when off-screen older turns are virtualized (1/10 with footer on latest) or when an earlier turn exposes a footer, and warns when 0/N rendered turns match', async () => {
    const createModelTurn = (withFooter: boolean): HTMLElement => {
      const turn = document.createElement('ms-chat-turn');
      const inner = document.createElement('div');
      inner.setAttribute('data-turn-role', 'Model');
      const p = document.createElement('p');
      p.textContent = 'Model response content';
      inner.appendChild(p);

      if (withFooter) {
        const footer = document.createElement('div');
        footer.className = 'turn-footer';
        const thumbUp = document.createElement('button');
        thumbUp.setAttribute('aria-label', 'Good response');
        thumbUp.textContent = 'thumb_up';
        const copy = document.createElement('button');
        copy.setAttribute('aria-label', 'Copy');
        copy.textContent = 'content_copy';
        footer.append(thumbUp, copy);
        inner.appendChild(footer);
      }

      turn.appendChild(inner);
      return turn;
    };

    const opts = {
      doc: document,
      getPathname: () => '/prompts/1AbCdEfGhIjKlMnOpQr',
      getHref: () => 'https://aistudio.google.com/prompts/1AbCdEfGhIjKlMnOpQr',
    };

    // Case 1: 10 turns rendered, 9 older scrolled-off turns virtualized (no footer), latest turn has footer -> ok
    for (let i = 0; i < 9; i++) {
      document.body.appendChild(createModelTurn(false));
    }
    document.body.appendChild(createModelTurn(true));

    const health = new HealthMonitor({ retryDelayMs: 0 });
    const dispose = registerAiStudioHealthProbes(health, opts);

    const okSummary = await health.runAllChecks();
    const okCheck = okSummary.checks.find((c) => c.id === 'dom:turn-footer');
    expect(okCheck?.status).toBe('ok');
    expect(okCheck?.details).toContain('1/10 mounted in viewport');

    // Case 2: Older turn has footer while the very last turn is an unmounted/multi-chunk turn without footer -> ok (no false warn)
    document.body.appendChild(createModelTurn(false));
    const multiChunkSummary = await health.runAllChecks();
    const multiChunkCheck = multiChunkSummary.checks.find((c) => c.id === 'dom:turn-footer');
    expect(multiChunkCheck?.status).toBe('ok');
    expect(multiChunkCheck?.details).toContain('1/11 model turn(s) expose action footer');

    // Case 3: 0/3 rendered turns have a footer -> warn
    document.body.innerHTML = '';
    for (let i = 0; i < 3; i++) {
      document.body.appendChild(createModelTurn(false));
    }
    const noneSummary = await health.runAllChecks();
    const noneCheck = noneSummary.checks.find((c) => c.id === 'dom:turn-footer');
    expect(noneCheck?.status).toBe('warn');
    expect(noneCheck?.details).toContain('0/3');
    expect(noneCheck?.details).toContain('div.turn-action-strip');
    expect(noneCheck?.details).toContain('copy');
    expect(noneCheck?.details).toContain('more_vert');
    expect(noneCheck?.details).toContain('rerun');

    dispose();
  });

  it('recognizes real AI Studio div.turn-action-strip markup (Edit, Rerun this turn, Copy, Open options, zero thumb_up/thumb_down) as a valid model turn footer', async () => {
    const createRealTurnActionStripModelTurn = (withStrip: boolean): HTMLElement => {
      const turn = document.createElement('ms-chat-turn');
      const container = document.createElement('div');
      container.className = 'chat-turn-container code-block-aligner model';
      container.setAttribute('data-turn-role', 'Model');

      const body = document.createElement('div');
      body.className = 'turn-content';
      const p = document.createElement('p');
      p.textContent = 'Model answer with real AI Studio turn-action-strip markup.';
      body.appendChild(p);
      container.appendChild(body);

      if (withStrip) {
        const strip = document.createElement('div');
        strip.className = 'turn-action-strip';

        const editBtn = document.createElement('button');
        editBtn.className = 'toggle-edit-button';
        editBtn.setAttribute('aria-label', 'Edit');
        const editIcon = document.createElement('span');
        editIcon.className = 'material-symbols-outlined';
        editIcon.textContent = 'edit';
        editBtn.appendChild(editIcon);

        const rerunBtn = document.createElement('button');
        rerunBtn.className = 'rerun-button';
        rerunBtn.setAttribute('aria-label', 'Rerun this turn');
        const rerunIcon = document.createElement('span');
        rerunIcon.className = 'material-symbols-outlined';
        rerunIcon.textContent = 'refresh';
        rerunBtn.appendChild(rerunIcon);

        const copyBtn = document.createElement('button');
        copyBtn.className = 'copy-turn-button';
        copyBtn.setAttribute('aria-label', 'Copy');
        const copyIcon = document.createElement('span');
        copyIcon.className = 'material-symbols-outlined';
        copyIcon.textContent = 'content_copy';
        copyBtn.appendChild(copyIcon);

        const turnOptions = document.createElement('ms-chat-turn-options');
        const optionsBtn = document.createElement('button');
        optionsBtn.setAttribute('aria-label', 'Open options');
        const optionsIcon = document.createElement('span');
        optionsIcon.className = 'material-symbols-outlined';
        optionsIcon.textContent = 'more_vert';
        optionsBtn.appendChild(optionsIcon);
        turnOptions.appendChild(optionsBtn);

        strip.append(editBtn, rerunBtn, copyBtn, turnOptions);
        container.appendChild(strip);
      }

      turn.appendChild(container);
      return turn;
    };

    const turn = createRealTurnActionStripModelTurn(true);
    document.body.appendChild(turn);

    const bar = aistudioAdapter.selectors.findModelTurnActionBar(turn);
    expect(bar).not.toBeNull();
    expect(bar?.classList.contains('turn-action-strip')).toBe(true);
    expect(aistudioAdapter.selectors.hasCompletedModelTurnFooter(turn)).toBe(true);

    const health = new HealthMonitor({ retryDelayMs: 0 });
    const dispose = registerAiStudioHealthProbes(health, {
      doc: document,
      getPathname: () => '/prompts/1AbCdEfGhIjKlMnOpQr',
      getHref: () => 'https://aistudio.google.com/prompts/1AbCdEfGhIjKlMnOpQr',
    });

    const summary = await health.runAllChecks();
    const check = summary.checks.find((c) => c.id === 'dom:turn-footer');
    expect(check?.status).toBe('ok');
    expect(check?.details).toContain('1/1 mounted');

    dispose();
  });

  it('dom:turn-footer passes without false warning on multi-chunk / ms-agent-activity-steps chats where the very last turn skips its footer while earlier model turns expose div.turn-action-strip', async () => {
    const createStripTurn = (): HTMLElement => {
      const turn = document.createElement('ms-chat-turn');
      const container = document.createElement('div');
      container.className = 'chat-turn-container code-block-aligner model';
      container.setAttribute('data-turn-role', 'Model');
      const p = document.createElement('p');
      p.textContent = 'Completed model response.';
      const strip = document.createElement('div');
      strip.className = 'turn-action-strip';
      const copyBtn = document.createElement('button');
      copyBtn.className = 'copy-turn-button';
      copyBtn.setAttribute('aria-label', 'Copy');
      const copyIcon = document.createElement('span');
      copyIcon.className = 'material-symbols-outlined';
      copyIcon.textContent = 'content_copy';
      copyBtn.appendChild(copyIcon);
      const opts = document.createElement('ms-chat-turn-options');
      const moreBtn = document.createElement('button');
      moreBtn.setAttribute('aria-label', 'Open options');
      const moreIcon = document.createElement('span');
      moreIcon.className = 'material-symbols-outlined';
      moreIcon.textContent = 'more_vert';
      moreBtn.appendChild(moreIcon);
      opts.appendChild(moreBtn);
      strip.append(copyBtn, opts);
      container.append(p, strip);
      turn.appendChild(container);
      return turn;
    };

    const createAgentStepTurnWithoutFooter = (): HTMLElement => {
      const turn = document.createElement('ms-chat-turn');
      turn.className = 'agent-turn';
      const container = document.createElement('div');
      container.className = 'chat-turn-container code-block-aligner model';
      container.setAttribute('data-turn-role', 'Model');
      const steps = document.createElement('ms-agent-activity-steps');
      const p = document.createElement('p');
      p.textContent = 'Intermediate agent step chunk.';
      container.append(steps, p);
      turn.appendChild(container);
      return turn;
    };

    // 6 earlier completed model turns with div.turn-action-strip + 4 trailing agent-step chunks without footers
    for (let i = 0; i < 6; i++) {
      document.body.appendChild(createStripTurn());
    }
    for (let i = 0; i < 4; i++) {
      document.body.appendChild(createAgentStepTurnWithoutFooter());
    }

    const health = new HealthMonitor({ retryDelayMs: 0 });
    const dispose = registerAiStudioHealthProbes(health, {
      doc: document,
      getPathname: () => '/prompts/1AbCdEfGhIjKlMnOpQr',
      getHref: () => 'https://aistudio.google.com/prompts/1AbCdEfGhIjKlMnOpQr',
    });

    const summary = await health.runAllChecks();
    const check = summary.checks.find((c) => c.id === 'dom:turn-footer');
    expect(check?.status).toBe('ok');
    expect(check?.details).toContain('6/10 model turn(s) expose action footer');
    expect(check?.details).toContain('agent-step / multi-chunk turns skip footers');
    expect(check?.trace).toBeUndefined();

    dispose();
  });

  it('dom:turn-footer emits a PII-free structural trace with real button aria, icon, cls, parent, and grandparent when expected footer selectors miss', async () => {
    const turn = document.createElement('ms-chat-turn');
    turn.className = 'model-turn _nghost-abc-1';
    const roleWrap = document.createElement('div');
    roleWrap.setAttribute('data-turn-role', 'Model');
    roleWrap.className = 'chat-turn-container model _ngcontent-abc-1';

    const secretPara = document.createElement('p');
    secretPara.textContent = 'SUPER CONFIDENTIAL CLIENT CONTRACT NUMBER 55443322';

    const optsHost = document.createElement('ms-chat-turn-options');
    optsHost.className = 'options-tray _ngcontent-abc-1';
    const actionsRow = document.createElement('div');
    actionsRow.className = 'drifted-actions-bar _ngcontent-abc-1';

    const rateBtn = document.createElement('button');
    rateBtn.className = 'mdc-icon-button _ngcontent-abc-1';
    rateBtn.setAttribute('aria-label', 'Rate answer');
    const rateIcon = document.createElement('span');
    rateIcon.className = 'google-symbols';
    rateIcon.textContent = 'sentiment_satisfied';
    const arbitraryLabel = document.createElement('span');
    arbitraryLabel.textContent = 'PRIVATE_BUTTON_PROSE_DO_NOT_LEAK';
    rateBtn.append(rateIcon, arbitraryLabel);

    const exportBtn = document.createElement('button');
    exportBtn.className = 'export-btn _ngcontent-abc-1';
    exportBtn.setAttribute('aria-label', 'Export snippet');
    const exportIcon = document.createElement('span');
    exportIcon.className = 'material-symbols-outlined';
    exportIcon.textContent = 'ios_share';
    exportBtn.appendChild(exportIcon);

    actionsRow.append(rateBtn, exportBtn);
    optsHost.appendChild(actionsRow);
    roleWrap.append(secretPara, optsHost);
    turn.appendChild(roleWrap);

    const activitySteps = document.createElement('ms-agent-activity-steps');
    turn.appendChild(activitySteps);
    document.body.appendChild(turn);

    const health = new HealthMonitor({ retryDelayMs: 0 });
    const dispose = registerAiStudioHealthProbes(health, {
      doc: document,
      getPathname: () => '/prompts/1AbCdEfGhIjKlMnOpQr',
      getHref: () => 'https://aistudio.google.com/prompts/1AbCdEfGhIjKlMnOpQr',
    });

    const summary = await health.runAllChecks();
    const check = summary.checks.find((c) => c.id === 'dom:turn-footer');
    expect(check?.status).toBe('warn');
    expect(check?.details).toContain('0/1');
    expect(check?.details).toContain('div.turn-action-strip');
    expect(check?.trace).toBeTruthy();
    expect(check!.trace!.length).toBeLessThanOrEqual(600);
    expect(check?.trace).toContain('aria="Rate answer"');
    expect(check?.trace).toContain('icon=sentiment_satisfied');
    expect(check?.trace).toContain('aria="Export snippet"');
    expect(check?.trace).toContain('icon=ios_share');
    expect(check?.trace).toContain('in=div.drifted-actions-bar > ms-chat-turn-options.options-tray');
    expect(check?.trace).toContain('opts=1');
    expect(check?.trace).toContain('steps=1');
    expect(check?.trace).not.toContain('_ngcontent');
    expect(check?.trace).not.toContain('_nghost');
    expect(check?.trace).not.toContain('SUPER CONFIDENTIAL CLIENT CONTRACT');
    expect(check?.trace).not.toContain('PRIVATE_BUTTON_PROSE_DO_NOT_LEAK');

    // collectSanitizedDomHints also reports turn stats & button descriptors (never dead-ending at none)
    const snapshot = collectSanitizedDomHints(document, '/prompts/1AbCdEfGhIjKlMnOpQr');
    expect(snapshot).toContain(
      'turn-stats: total=1 rendered=1 withButtons=1 modelTurns=1 options=1 activitySteps=1 lastModelRole=Model lastModelCls="model-turn"'
    );
    expect(snapshot).toContain('aria="Rate answer" icon=sentiment_satisfied');
    expect(snapshot).toContain('in=div.drifted-actions-bar > ms-chat-turn-options.options-tray');
    expect(snapshot).not.toContain('SUPER CONFIDENTIAL CLIENT CONTRACT');
    expect(snapshot).not.toContain('PRIVATE_BUTTON_PROSE_DO_NOT_LEAK');

    dispose();
  });

  it('dom:sidebar-nav recognizes native <a> links and current AI Studio nav labels cleanly', async () => {
    const nav = document.createElement('nav');
    vi.spyOn(nav, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 220,
      bottom: 800,
      width: 220,
      height: 800,
      toJSON: () => ({}),
    });

    const addNavLink = (href: string, iconName: string, labelText: string) => {
      const a = document.createElement('a');
      a.setAttribute('href', href);
      const icon = document.createElement('mat-icon');
      icon.textContent = iconName;
      const span = document.createElement('span');
      span.textContent = labelText;
      a.append(icon, span);
      nav.appendChild(a);
    };

    addNavLink('/prompts/new_chat', 'chat', 'Playground');
    addNavLink('/library', 'history', 'History');
    addNavLink('/usage', 'bar_chart', 'Dashboard');
    addNavLink('/generate-image', 'image', 'Images');
    addNavLink('/generate-video', 'videocam', 'Video');
    addNavLink('/generate-speech', 'graphic_eq', 'Audio');
    addNavLink('/docs', 'description', 'Documentation');
    document.body.appendChild(nav);

    const health = new HealthMonitor({ retryDelayMs: 0 });
    const dispose = registerAiStudioHealthProbes(health, {
      doc: document,
      getPathname: () => '/prompts/new_chat',
      getHref: () => 'https://aistudio.google.com/prompts/new_chat',
    });

    const summary = await health.runAllChecks();
    const sidebarCheck = summary.checks.find((c) => c.id === 'dom:sidebar-nav');
    expect(sidebarCheck?.status).toBe('ok');
    expect(sidebarCheck?.details).toContain('7 recognized nav labels');

    dispose();
  });

  it('dom:sidebar-nav passes when left sidebar is collapsed with Open navigation menu button or Zen Mode, and warns when neither exists', async () => {
    const health = new HealthMonitor({ retryDelayMs: 0 });
    const dispose = registerAiStudioHealthProbes(health, {
      doc: document,
      getPathname: () => '/prompts/prompt_alpha_01',
      getHref: () => 'https://aistudio.google.com/prompts/prompt_alpha_01',
    });

    // Case 1: Left sidebar unmounted/collapsed, header shows "Open navigation menu" button -> ok
    document.body.innerHTML = '';
    const header = document.createElement('ms-header');
    const menuBtn = document.createElement('button');
    menuBtn.setAttribute('aria-label', 'Open navigation menu');
    const icon = document.createElement('mat-icon');
    icon.textContent = 'menu';
    menuBtn.appendChild(icon);
    header.appendChild(menuBtn);
    document.body.appendChild(header);

    const collapsedOk = (await health.runAllChecks()).checks.find(
      (c) => c.id === 'dom:sidebar-nav'
    );
    expect(collapsedOk?.status).toBe('ok');
    expect(collapsedOk?.details).toBe(
      'Left sidebar is collapsed (navigation menu button present)'
    );

    // Case 2: Zen Mode active (no sidebar, no menu button, data-aispp-zen-hide="true" present) -> ok
    document.body.innerHTML = '';
    const hiddenRail = document.createElement('div');
    hiddenRail.setAttribute('data-aispp-zen-hide', 'true');
    document.body.appendChild(hiddenRail);

    const zenOk = (await health.runAllChecks()).checks.find(
      (c) => c.id === 'dom:sidebar-nav'
    );
    expect(zenOk?.status).toBe('ok');
    expect(zenOk?.details).toContain('Zen Mode');

    // Case 3: Neither expanded sidebar nor collapsed navigation menu toggle exists -> warn
    document.body.innerHTML = '';
    const emptyHeader = document.createElement('ms-header');
    const unrelatedBtn = document.createElement('button');
    unrelatedBtn.setAttribute('aria-label', 'Share prompt');
    emptyHeader.appendChild(unrelatedBtn);
    document.body.appendChild(emptyHeader);

    const missingWarn = (await health.runAllChecks()).checks.find(
      (c) => c.id === 'dom:sidebar-nav'
    );
    expect(missingWarn?.status).toBe('warn');
    expect(missingWarn?.details).toContain(
      'Left sidebar container did not match expected navigation selectors'
    );

    dispose();
  });

  it('dom:chat-title-and-tokens passes for ms-token-status and collapsed Run Settings panel, and warns when panel is open without token counter', async () => {
    const makeBaseChatDom = () => {
      document.body.innerHTML = '';
      const header = document.createElement('ms-prompt-header');
      const titleInput = document.createElement('input');
      titleInput.value = 'Sample Chat Title';
      header.appendChild(titleInput);

      const turn = document.createElement('ms-chat-turn');
      const model = document.createElement('div');
      model.setAttribute('data-turn-role', 'Model');
      model.textContent = 'Model output';
      turn.appendChild(model);

      document.body.append(header, turn);
    };

    const opts = {
      doc: document,
      getPathname: () => '/prompts/1AbCdEfGhIjKlMnOpQr',
      getHref: () => 'https://aistudio.google.com/prompts/1AbCdEfGhIjKlMnOpQr',
    };

    const health = new HealthMonitor({ retryDelayMs: 0 });
    const dispose = registerAiStudioHealthProbes(health, opts);

    // Case 1: ms-token-status renders visible token text -> ok
    makeBaseChatDom();
    const tokenStatus = document.createElement('ms-token-status');
    tokenStatus.textContent = '12,345 / 1,048,576';
    document.body.appendChild(tokenStatus);

    const statusOk = (await health.runAllChecks()).checks.find(
      (c) => c.id === 'dom:chat-title-and-tokens'
    );
    expect(statusOk?.status).toBe('ok');
    expect(statusOk?.details).toContain('token counter');

    // Case 2: Run Settings panel is collapsed (ms-sliding-right-panel mounted but closed/collapsed, ms-token-status hidden/empty) -> ok (no false positive!)
    makeBaseChatDom();
    const collapsedPanel = document.createElement('ms-sliding-right-panel');
    collapsedPanel.className = 'sliding-panel-closed';
    const hiddenToken = document.createElement('ms-token-status');
    hiddenToken.setAttribute('hidden', '');
    hiddenToken.textContent = '12,345 / 1,048,576';
    collapsedPanel.appendChild(hiddenToken);
    document.body.appendChild(collapsedPanel);

    const collapsedOk = (await health.runAllChecks()).checks.find(
      (c) => c.id === 'dom:chat-title-and-tokens'
    );
    expect(collapsedOk?.status).toBe('ok');
    expect(collapsedOk?.details).toContain('panel collapsed');

    // Case 3: Zen Mode hides panels (data-aispp-zen-hide="true") -> ok
    makeBaseChatDom();
    const zenPanel = document.createElement('ms-run-settings');
    zenPanel.setAttribute('data-aispp-zen-hide', 'true');
    document.body.appendChild(zenPanel);

    const zenOk = (await health.runAllChecks()).checks.find(
      (c) => c.id === 'dom:chat-title-and-tokens'
    );
    expect(zenOk?.status).toBe('ok');
    expect(zenOk?.details).toContain('panel collapsed');

    // Case 4: Run Settings panel IS open/visible and NO token counter matches -> warn!
    makeBaseChatDom();
    const openPanel = document.createElement('ms-run-settings');
    openPanel.textContent = 'Run settings Thinking level';
    document.body.appendChild(openPanel);

    const openWarn = (await health.runAllChecks()).checks.find(
      (c) => c.id === 'dom:chat-title-and-tokens'
    );
    expect(openWarn?.status).toBe('warn');
    expect(openWarn?.details).toContain('token counter was not found');

    // Case 5: Chat title missing even when panel is collapsed -> warn!
    document.body.innerHTML = '';
    const turnOnly = document.createElement('ms-chat-turn');
    turnOnly.textContent = 'Turn';
    const collapsedOnly = document.createElement('ms-sliding-right-panel');
    collapsedOnly.className = 'collapsed';
    document.body.append(turnOnly, collapsedOnly);

    const missingTitleWarn = (await health.runAllChecks()).checks.find(
      (c) => c.id === 'dom:chat-title-and-tokens'
    );
    expect(missingTitleWarn?.status).toBe('warn');

    // Case 6: Real browser layout — ms-sliding-right-panel mounted with width 0 (collapsed) -> ok!
    const origInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 1400, configurable: true });
    try {
      makeBaseChatDom();
      const zeroWidthPanel = document.createElement('ms-sliding-right-panel');
      zeroWidthPanel.textContent = 'Run settings Thinking level';
      const slideToggle = document.createElement('ms-run-settings-slide-toggle');
      zeroWidthPanel.appendChild(slideToggle);
      vi.spyOn(zeroWidthPanel, 'getBoundingClientRect').mockReturnValue({
        x: 1400,
        y: 0,
        top: 0,
        left: 1400,
        right: 1400,
        bottom: 800,
        width: 0,
        height: 800,
        toJSON: () => ({}),
      });
      document.body.appendChild(zeroWidthPanel);

      const zeroWidthOk = (await health.runAllChecks()).checks.find(
        (c) => c.id === 'dom:chat-title-and-tokens'
      );
      expect(zeroWidthOk?.status).toBe('ok');
      expect(zeroWidthOk?.details).toContain('panel collapsed');
      expect(collectSanitizedDomHints(document, '/prompts/1AbCdEfGhIjKlMnOpQr')).toContain(
        'right-panel: open=false panels=1'
      );

      // Case 7: Real browser layout — ms-sliding-right-panel shifted off-screen (left >= innerWidth) -> ok!
      makeBaseChatDom();
      const offscreenPanel = document.createElement('ms-sliding-right-panel');
      offscreenPanel.textContent = 'Run settings Thinking level';
      vi.spyOn(offscreenPanel, 'getBoundingClientRect').mockReturnValue({
        x: 1420,
        y: 0,
        top: 0,
        left: 1420,
        right: 1740,
        bottom: 800,
        width: 320,
        height: 800,
        toJSON: () => ({}),
      });
      document.body.appendChild(offscreenPanel);

      const offscreenOk = (await health.runAllChecks()).checks.find(
        (c) => c.id === 'dom:chat-title-and-tokens'
      );
      expect(offscreenOk?.status).toBe('ok');
      expect(offscreenOk?.details).toContain('panel collapsed');
      expect(collectSanitizedDomHints(document, '/prompts/1AbCdEfGhIjKlMnOpQr')).toContain(
        'right-panel: open=false panels=1'
      );

      // Case 8: Real browser layout — ms-sliding-right-panel visibly open on screen (width 320, left 1000, innerWidth 1400) with missing token counter -> warn!
      makeBaseChatDom();
      const visibleOpenPanel = document.createElement('ms-sliding-right-panel');
      visibleOpenPanel.textContent = 'Run settings Thinking level';
      vi.spyOn(visibleOpenPanel, 'getBoundingClientRect').mockReturnValue({
        x: 1000,
        y: 0,
        top: 0,
        left: 1000,
        right: 1320,
        bottom: 800,
        width: 320,
        height: 800,
        toJSON: () => ({}),
      });
      document.body.appendChild(visibleOpenPanel);

      const visibleOpenWarn = (await health.runAllChecks()).checks.find(
        (c) => c.id === 'dom:chat-title-and-tokens'
      );
      expect(visibleOpenWarn?.status).toBe('warn');
      expect(visibleOpenWarn?.details).toContain('token counter was not found');
      expect(collectSanitizedDomHints(document, '/prompts/1AbCdEfGhIjKlMnOpQr')).toContain(
        'right-panel: open=true panels=1'
      );

      // Case 9: Real browser layout — visible panel with opacity: 0 or inert -> ok (collapsed)!
      makeBaseChatDom();
      const hiddenOpacityPanel = document.createElement('ms-sliding-right-panel');
      hiddenOpacityPanel.style.opacity = '0';
      hiddenOpacityPanel.textContent = 'Run settings';
      vi.spyOn(hiddenOpacityPanel, 'getBoundingClientRect').mockReturnValue({
        x: 1000,
        y: 0,
        top: 0,
        left: 1000,
        right: 1320,
        bottom: 800,
        width: 320,
        height: 800,
        toJSON: () => ({}),
      });
      document.body.appendChild(hiddenOpacityPanel);

      const opacityOk = (await health.runAllChecks()).checks.find(
        (c) => c.id === 'dom:chat-title-and-tokens'
      );
      expect(opacityOk?.status).toBe('ok');
      expect(opacityOk?.details).toContain('panel collapsed');
    } finally {
      Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true });
    }

    dispose();
  });

  it('dom:chat-title-and-tokens passes for numeric header tokens and recalculating [skeleton] tokens without breaking getHeaderTokenCount()', async () => {
    const opts = {
      doc: document,
      getPathname: () => '/prompts/prompt_alpha_01',
      getHref: () => 'https://aistudio.google.com/prompts/prompt_alpha_01',
    };

    const health = new HealthMonitor({ retryDelayMs: 0 });
    const dispose = registerAiStudioHealthProbes(health, opts);

    const mountHeaderAndTurn = (headerContent: HTMLElement) => {
      document.body.innerHTML = '';
      const turn = document.createElement('ms-chat-turn');
      const model = document.createElement('div');
      model.setAttribute('data-turn-role', 'Model');
      model.textContent = 'Model reply';
      turn.appendChild(model);
      document.body.append(headerContent, turn);
    };

    // 1. Numeric token count in ms-header -> ok + numeric count returned
    const headerNumeric = document.createElement('ms-header');
    const titleInput1 = document.createElement('input');
    titleInput1.value = 'Project Alpha';
    const titleWrap1 = document.createElement('ms-prompt-header');
    titleWrap1.appendChild(titleInput1);
    const tokenEl1 = document.createElement('span');
    tokenEl1.textContent = '41,230 tokens';
    headerNumeric.append(titleWrap1, tokenEl1);
    mountHeaderAndTurn(headerNumeric);

    expect(getHeaderTokenCount(document)).toBe(41230);
    expect(getHeaderTokenCounterStatus(document)).toEqual({
      found: true,
      loading: false,
      count: 41230,
    });
    const numericCheck = (await health.runAllChecks()).checks.find(
      (c) => c.id === 'dom:chat-title-and-tokens'
    );
    expect(numericCheck?.status).toBe('ok');
    expect(numericCheck?.details).toBe('Chat title element and header token counter are readable');

    // 2. Recalculating skeleton shimmer next to literal "tokens" (no digits) -> ok, while getHeaderTokenCount() stays null!
    const headerRecalc = document.createElement('ms-header');
    const titleWrap2 = document.createElement('ms-prompt-header');
    const h1 = document.createElement('h1');
    h1.textContent = 'Project Alpha';
    titleWrap2.appendChild(h1);
    const tokenContainer = document.createElement('div');
    tokenContainer.className = 'header-token-counter';
    const shimmer = document.createElement('div');
    shimmer.className = 'loading-skeleton-shimmer';
    const label = document.createElement('span');
    label.textContent = 'tokens';
    tokenContainer.append(shimmer, label);
    headerRecalc.append(titleWrap2, tokenContainer);
    mountHeaderAndTurn(headerRecalc);

    expect(getHeaderTokenCount(document)).toBeNull();
    expect(getHeaderTokenCounterStatus(document)).toEqual({
      found: true,
      loading: true,
      count: null,
    });
    const recalcCheck = (await health.runAllChecks()).checks.find(
      (c) => c.id === 'dom:chat-title-and-tokens'
    );
    expect(recalcCheck?.status).toBe('ok');
    expect(recalcCheck?.details).toBe(
      'Chat title matched; header token counter is currently recalculating'
    );

    // 3. Dedicated ms-token-count host with skeleton child (no text yet) -> loading: true -> ok
    const headerHostSkeleton = document.createElement('ms-header');
    const titleWrap3 = document.createElement('ms-prompt-header');
    const titleInput3 = document.createElement('input');
    titleInput3.value = 'Project Beta';
    titleWrap3.appendChild(titleInput3);
    const tokenHost = document.createElement('ms-token-count');
    const bar = document.createElement('span');
    bar.className = 'token-shimmer';
    tokenHost.appendChild(bar);
    headerHostSkeleton.append(titleWrap3, tokenHost);
    mountHeaderAndTurn(headerHostSkeleton);

    expect(getHeaderTokenCount(document)).toBeNull();
    expect(getHeaderTokenCounterStatus(document)).toEqual({
      found: true,
      loading: true,
      count: null,
    });
    const hostSkeletonCheck = (await health.runAllChecks()).checks.find(
      (c) => c.id === 'dom:chat-title-and-tokens'
    );
    expect(hostSkeletonCheck?.status).toBe('ok');

    // 4. Header with neither numeric nor recalculating token counter (even if chat title is literally "tokens") -> warn
    const headerMissing = document.createElement('ms-header');
    const titleWrap4 = document.createElement('ms-prompt-header');
    const tokensTitleH1 = document.createElement('h1');
    tokensTitleH1.textContent = 'tokens';
    titleWrap4.appendChild(tokensTitleH1);
    headerMissing.appendChild(titleWrap4);
    mountHeaderAndTurn(headerMissing);

    expect(getHeaderTokenCount(document)).toBeNull();
    expect(getHeaderTokenCounterStatus(document)).toEqual({
      found: false,
      loading: false,
      count: null,
    });
    const missingCheck = (await health.runAllChecks()).checks.find(
      (c) => c.id === 'dom:chat-title-and-tokens'
    );
    expect(missingCheck?.status).toBe('warn');
    expect(missingCheck?.details).toContain('token counter was not found');

    dispose();
  });
});

describe('Bridge ping/pong heartbeat & PluginManager/Modal integration', () => {
  afterEach(() => {
    document.getElementById('aispp-shadow-host')?.remove();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('completes aispp:ping -> aispp:pong handshake reporting all 4 hooks', async () => {
    // In jsdom, window.postMessage delivers MessageEvent with source: null and origin: '';
    // bridge it to match real Chrome same-window MAIN <-> ISOLATED postMessage semantics.
    vi.spyOn(window, 'postMessage').mockImplementation((data: unknown) => {
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data,
            source: window,
            origin: window.location.origin,
          })
        );
      });
    });

    const bus = new EventBus();
    const host = new MainBridgeHost({
      initialFlags: { noIdleMatchMedia: true, noIdleKeepAlive: true, usageMeterNet: true },
      onFlagsChange: () => {},
      onStatsRequest: () => ({
        fetchCalls: 0,
        xhrCalls: 0,
        responseStreams: 0,
        responseMethods: 0,
        matchedGen: 0,
        matchedCount: 0,
        matchedUpdate: 0,
        errors: 0,
      }),
      onPing: () => ({
        ok: true,
        hooks: { fetch: true, xhr: true, history: true, matchMedia: true },
        ts: Date.now(),
      }),
    });

    const client = new IsolatedBridgeClient(bus);
    const pong = await client.ping(400);

    expect(host).toBeTruthy();
    expect(pong).not.toBeNull();
    expect(pong?.ok).toBe(true);
    expect(pong?.hooks).toEqual({
      fetch: true,
      xhr: true,
      history: true,
      matchMedia: true,
    });

    client.dispose();
  });

  it('reports plugin init errors and storage backup warnings into HealthMonitor and renders Diagnostics dialog', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const health = new HealthMonitor({ retryDelayMs: 0 });
    const ui = new ShadowHostManager(storage);
    await ui.mount();

    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
      health,
    });

    const broken: PowerpackPlugin = {
      id: 'broken-demo',
      name: 'Broken Demo',
      description: 'Crashes on init',
      defaultEnabled: true,
      defaultSettings: {},
      settingsSchema: [],
      init() {
        throw new Error('Failed for dev@example.com');
      },
      dispose() {},
    };

    manager.register(broken);
    await manager.boot();

    // Backup-key write triggers a core storage warning
    await storage.set('aispp:data:usage-meter:state_backup_123', { raw: true });

    const summary = health.getSummary();
    expect(summary.overall).toBe('error');
    expect(summary.activeIssueCount).toBe(2);
    expect(summary.anomalies.some((a) => a.id === 'plugin:broken-demo:lifecycle-error')).toBe(true);
    expect(
      summary.anomalies.find((a) => a.id === 'plugin:broken-demo:lifecycle-error')?.message
    ).not.toContain('dev@example.com');
    expect(summary.anomalies.some((a) => a.id.startsWith('core:storage-backup:'))).toBe(true);

    // Open Diagnostics modal and verify pure DOM rendering
    const modal = new HealthDiagnosticsModal({
      health,
      ui,
      getReportMeta: () => ({
        version: '1.1.0',
        routePattern: '/prompts/new_chat',
        enabledPlugins: [],
      }),
    });
    modal.open();

    const shadow = document.getElementById('aispp-shadow-host')?.shadowRoot;
    const dialog = shadow?.querySelector('dialog.aispp-health-dialog');
    expect(dialog).toBeTruthy();
    expect(dialog?.textContent).toContain('Diagnostics');
    expect(dialog?.textContent).toContain('Copy AI Fix Report');
    expect(dialog?.textContent).toContain(
      'Diagnostic reports include structural tags & error details only — zero chat text, emails, or prompt IDs.'
    );

    modal.dispose();
    await manager.disposeAll();
    storage.dispose();
    errSpy.mockRestore();
  });

  it('renders Pick Element button in HealthDiagnosticsModal, invokes injected callback, copies JSON, and restores modal state', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const health = new HealthMonitor({ retryDelayMs: 0 });
    const ui = new ShadowHostManager(storage);
    await ui.mount();

    const writeTextSpy = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextSpy },
    });
    const toastSpy = vi.spyOn(ui, 'toast');

    let resolvePick: ((res: { canceled: boolean; levels?: number; payloadJson?: string }) => void) | null =
      null;
    const onPickElement = vi.fn(
      () =>
        new Promise<{ canceled: boolean; levels?: number; payloadJson?: string }>((resolve) => {
          resolvePick = resolve;
        })
    );

    const modal = new HealthDiagnosticsModal({
      health,
      ui,
      getReportMeta: () => ({
        version: '1.2.0',
        routePattern: '/prompts/new_chat',
        enabledPlugins: [],
      }),
      onPickElement,
    });

    modal.open();
    expect(modal.isOpen()).toBe(true);

    const shadow = document.getElementById('aispp-shadow-host')?.shadowRoot;
    const pickBtn = shadow?.querySelector<HTMLButtonElement>('button[data-action="pick-element"]');
    expect(pickBtn).toBeTruthy();
    expect(pickBtn?.textContent).toContain('Pick Element');

    // Clicking Pick Element closes modal during pick mode and invokes injected callback
    pickBtn?.click();
    expect(onPickElement).toHaveBeenCalledTimes(1);
    expect(modal.isOpen()).toBe(false);

    // Resolving pick copies JSON, shows toast, and reopens modal
    const sampleJson = JSON.stringify({ route: '/prompts/new_chat', levels: 4, chain: [] });
    resolvePick!({ canceled: false, levels: 4, payloadJson: sampleJson });
    await vi.waitFor(() => {
      expect(modal.isOpen()).toBe(true);
    });
    expect(writeTextSpy).toHaveBeenCalledWith(sampleJson);
    expect(toastSpy).toHaveBeenCalledWith(
      'Copied sanitized DOM structure (4 levels)',
      expect.objectContaining({ level: 'info' })
    );

    // Canceling pick does not write to clipboard, still cleanly restores modal
    writeTextSpy.mockClear();
    pickBtn?.click();
    expect(modal.isOpen()).toBe(false);
    resolvePick!({ canceled: true });
    await vi.waitFor(() => {
      expect(modal.isOpen()).toBe(true);
    });
    expect(writeTextSpy).not.toHaveBeenCalled();

    modal.dispose();
    health.dispose();
    storage.dispose();
  });

  it('falls back to injected BUILD_VERSION in default HealthMonitor version provider when chrome.runtime.getManifest is unavailable or throws', async () => {
    const origChrome = (globalThis as unknown as { chrome?: unknown }).chrome;
    try {
      // Case 1: chrome.runtime.getManifest returns undefined
      (globalThis as unknown as { chrome?: unknown }).chrome = {
        runtime: {
          getManifest: () => undefined,
        },
      };
      const healthMissing = new HealthMonitor({ retryDelayMs: 0 });
      healthMissing.reportAnomaly({
        id: 'test:version-missing-manifest',
        source: 'test',
        category: 'core',
        severity: 'warn',
        message: 'Sample warning',
      });
      const historyMissing = healthMissing.getHistory();
      expect(historyMissing).toHaveLength(1);
      expect(historyMissing[0].version).toBe(BUILD_VERSION);
      expect(historyMissing[0].version).not.toBe('unknown');
      expect(healthMissing.buildHistoryReport()).not.toContain('vunknown');

      // Case 2: chrome.runtime.getManifest throws (invalidated extension context)
      (globalThis as unknown as { chrome?: unknown }).chrome = {
        runtime: {
          getManifest: () => {
            throw new Error('Extension context invalidated');
          },
        },
      };
      const healthThrowing = new HealthMonitor({ retryDelayMs: 0 });
      healthThrowing.reportAnomaly({
        id: 'test:version-throwing-manifest',
        source: 'test',
        category: 'core',
        severity: 'warn',
        message: 'Sample warning',
      });
      const historyThrowing = healthThrowing.getHistory();
      expect(historyThrowing).toHaveLength(1);
      expect(historyThrowing[0].version).toBe(BUILD_VERSION);
      expect(historyThrowing[0].version).not.toBe('unknown');

      const report = healthThrowing.buildDiagnosticReport({
        version: '',
        routePattern: '/prompts/new_chat',
        enabledPlugins: [],
      });
      expect(report).toContain(`- **Version:** ${BUILD_VERSION}`);
      expect(report).not.toContain('Version: unknown');
    } finally {
      (globalThis as unknown as { chrome?: unknown }).chrome = origChrome;
    }
  });
});
