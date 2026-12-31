import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeAnalytics, recomputeLearnedCapsFromLockouts } from '../../src/plugins/usage-meter/analytics';
import { UsageMeterDashboard } from '../../src/plugins/usage-meter/dashboard';
import { createEmptyMeterState } from '../../src/plugins/usage-meter/pricing';
import {
  buildDayDrilldownMarkdown,
  buildUsageMarkdownReport,
  type UsageReportScope,
} from '../../src/plugins/usage-meter/report-md';
import { fmtUsd, getResetCountdown } from '../../src/plugins/usage-meter/timezone';
import type { TurnRecord, UsageMeterState } from '../../src/plugins/usage-meter/types';

function makeTurn(overrides: Partial<TurnRecord> & { id: string; pstDay: string }): TurnRecord {
  return {
    ts: Date.parse(`${overrides.pstDay}T18:00:00Z`),
    isWeekend: false,
    model: 'gemini-4-neon',
    chatId: 'chat_1',
    inTok: 1_000_000,
    outTok: 100_000,
    thinkTok: 50_000,
    status: 'ok',
    source: 'usage_metadata',
    note: '',
    ...overrides,
  };
}

function buildSeededState(): UsageMeterState {
  const state = createEmptyMeterState();
  state.settings.plan = 'PRO';
  state.settings.billingStart = '2026-12-01';
  state.settings.timezoneMode = 'fixed_pst';

  // Fixed "now" = 2026-12-29 10:15:30 PST (18:15:30 UTC)
  state.turns = [
    // Pre-cycle (>30d ago): 2026-11-20
    makeTurn({
      id: 't_pre',
      pstDay: '2026-11-20',
      model: 'gemini-helium',
      chatId: 'c_pre',
      inTok: 2_000_000,
      outTok: 100_000,
      thinkTok: 0,
    }),
    // In cycle, >7d ago, inside 30d: 2026-12-10
    makeTurn({
      id: 't_dec10',
      pstDay: '2026-12-10',
      model: 'gemini-4-neon',
      chatId: 'c_1',
      inTok: 4_000_000,
      outTok: 200_000,
      thinkTok: 100_000,
    }),
    // Inside 7d (2026-12-23..2026-12-29): 2026-12-26 (Sat)
    makeTurn({
      id: 't_dec26_a',
      pstDay: '2026-12-26',
      isWeekend: true,
      model: 'gemini-4-neon',
      chatId: 'c_2',
      inTok: 6_000_000,
      outTok: 300_000,
      thinkTok: 200_000,
    }),
    makeTurn({
      id: 't_dec26_b',
      pstDay: '2026-12-26',
      isWeekend: true,
      model: 'gemini-helium',
      chatId: 'c_3',
      inTok: 2_000_000,
      outTok: 100_000,
      thinkTok: 50_000,
      status: 'canceled',
    }),
    // Rate-limited turn on 2026-12-26 must NOT count toward quota totals
    makeTurn({
      id: 't_dec26_rl',
      pstDay: '2026-12-26',
      isWeekend: true,
      model: 'gemini-4-neon',
      chatId: 'c_3',
      inTok: 9_999_999,
      outTok: 0,
      thinkTok: 0,
      status: 'rate_limited',
    }),
    // Today: 2026-12-29
    makeTurn({
      id: 't_today',
      pstDay: '2026-12-29',
      model: 'gemini-4-hydrogen',
      chatId: 'c_4',
      inTok: 1_500_000,
      outTok: 50_000,
      thinkTok: 50_000,
    }),
  ];

  state.lockouts = [
    {
      id: 'lo_wkday',
      ts: Date.parse('2026-12-10T22:00:00Z'),
      pstDay: '2026-12-10',
      dayOfWeek: 'Thu',
      isWeekend: false,
      plan: 'PRO',
      model: 'gemini-4-neon',
      chats: 5,
      turns: 40,
      safetyBlocks: 0,
      crashes: 0,
      inTok: 10_000_000,
      outTok: 500_000,
      thinkTok: 500_000,
      rawTok: 11_000_000,
      w5Tok: 15_000_000,
      attemptedInTok: 200_000,
      triggerSource: 'rpc_daily_limit',
      reasonText: 'Daily limit reached',
      ignored: false,
    },
  ];
  recomputeLearnedCapsFromLockouts(state);

  return state;
}

describe('Usage Meter AI-ready Markdown Report generator', () => {
  const fixedNow = new Date('2026-12-29T18:15:30Z'); // 2026-12-29 10:15:30 PST

  it('generates accurate reports across all scopes (all, cycle, 30d, 7d, today) matching analytics math', () => {
    const state = buildSeededState();
    const an = computeAnalytics(state, fixedNow);

    // 1. Full Report ('all')
    const allRep = buildUsageMarkdownReport({ state, scope: 'all', now: fixedNow });
    expect(allRep.filename).toBe('ai-studio-usage-report-2026-12-29-all.md');
    expect(allRep.stats.days).toBe(4);
    expect(allRep.stats.turns).toBe(5); // rate_limited excluded, canceled included
    expect(allRep.stats.chats).toBe(5);
    expect(allRep.stats.chars).toBe(allRep.markdown.length);

    expect(allRep.markdown).toContain('# AI Studio Usage Report');
    expect(allRep.markdown).toContain('**Plan:** PRO ($19.99/mo)');
    expect(allRep.markdown).toContain('**Billing Cycle:** Since 2026-12-01 (Day 29/30, 3 active days)');
    expect(allRep.markdown).toContain('## Executive Summary');
    expect(allRep.markdown).toContain('## Model Breakdown');
    expect(allRep.markdown).toContain('## Learned Quota Caps & Lockouts');
    expect(allRep.markdown).toContain('## Weekly Rollup');
    expect(allRep.markdown).toContain('## Daily Usage (Pacific Time)');
    expect(allRep.markdown).toContain('## Metric Notes');

    // Learned cap row
    expect(allRep.markdown).toContain('| gemini-4-neon | Weekday | 11.00M raw / 15.00M 5x | 1 lockout · n=1 · last 2026-12-10 |');
    // Peak usage day = 2026-12-26 (highest tokens & cost)
    expect(allRep.markdown).toContain('**Peak Usage Day:** 2026-12-26 (Sat)');
    // Today snapshot
    expect(allRep.markdown).toContain("**Today's Snapshot (2026-12-29 Tue):**");
    // Pre-cycle day marked No, in-cycle days marked Yes (*)
    expect(allRep.markdown).toContain('| 2026-11-20 (Fri) | No |');
    expect(allRep.markdown).toContain('| 2026-12-29 (Tue) | Yes (*) |');
    // ROI included for paid PRO plan
    expect(allRep.markdown).toContain('**ROI vs Plan ($19.99/mo):**');
    // Zero NaN or Infinity
    expect(allRep.markdown).not.toMatch(/\bNaN\b|\bInfinity\b/);

    // 2. Current Billing Cycle ('cycle') — must match History & Billing Audit inCycle numbers 100%
    const cycleRep = buildUsageMarkdownReport({ state, scope: 'cycle', now: fixedNow });
    expect(cycleRep.filename).toBe('ai-studio-usage-report-2026-12-29-cycle.md');
    expect(cycleRep.stats.days).toBe(3);
    expect(cycleRep.stats.turns).toBe(an.inCycle.turns);
    expect(cycleRep.stats.chats).toBe(an.inCycle.chats.size);
    const expectedCycleProjNoC = fmtUsd((an.inCycle.costUncached / an.daysElapsed) * 30);
    const expectedCycleProj75C = fmtUsd((an.inCycle.costCached75 / an.daysElapsed) * 30);
    expect(cycleRep.markdown).toContain(
      `**Estimated API Value:** ${fmtUsd(an.inCycle.costUncached)} (Uncached) · ${fmtUsd(an.inCycle.costCached75)} (~75% Cache)`
    );
    expect(cycleRep.markdown).toContain(
      `**30-Day Projected Pace:** ${expectedCycleProjNoC}/mo (Uncached) · ${expectedCycleProj75C}/mo (~75% Cache)`
    );
    expect(cycleRep.markdown).not.toContain('2026-11-20');
    expect(cycleRep.markdown).toContain('2026-12-10');

    // 3. Last 30 Days ('30d'): 2026-11-30..2026-12-29 -> excludes 2026-11-20, includes Dec 10, Dec 26, Dec 29
    const rep30 = buildUsageMarkdownReport({ state, scope: '30d', now: fixedNow });
    expect(rep30.filename).toBe('ai-studio-usage-report-2026-12-29-30d.md');
    expect(rep30.stats.days).toBe(3);
    expect(rep30.stats.turns).toBe(4);
    expect(rep30.markdown).not.toContain('2026-11-20');
    expect(rep30.markdown).toContain('2026-12-10');

    // 4. Last 7 Days ('7d'): 2026-12-23..2026-12-29 -> excludes Dec 10, includes Dec 26 & Dec 29
    const rep7 = buildUsageMarkdownReport({ state, scope: '7d', now: fixedNow });
    expect(rep7.filename).toBe('ai-studio-usage-report-2026-12-29-7d.md');
    expect(rep7.stats.days).toBe(2);
    expect(rep7.stats.turns).toBe(3);
    expect(rep7.markdown).not.toContain('2026-12-10 (Thu)');
    expect(rep7.markdown).toContain('2026-12-26 (Sat)');
    expect(rep7.markdown).toContain('2026-12-29 (Tue)');
    expect(rep7.markdown).toContain('## Weekly Rollup');

    // 5. Today Only ('today'): only 2026-12-29, omits Weekly Rollup
    const repToday = buildUsageMarkdownReport({ state, scope: 'today', now: fixedNow });
    expect(repToday.filename).toBe('ai-studio-usage-report-2026-12-29-today.md');
    expect(repToday.stats.days).toBe(1);
    expect(repToday.stats.turns).toBe(1);
    expect(repToday.markdown).toContain('gemini-4-hydrogen');
    expect(repToday.markdown).toContain('100.0%');
    expect(repToday.markdown).not.toContain('## Weekly Rollup');
    expect(repToday.markdown).not.toContain('2026-12-26');
  });

  it('strictly omits all promptIds, chatIds, chat titles, URLs, and notes across every scope', () => {
    const state = buildSeededState();
    state.turns.push(
      makeTurn({
        id: 't_pii',
        pstDay: '2026-12-29',
        model: 'gemini-4-neon',
        chatId: 'prompt_secret_999',
        promptId: 'prompt_secret_999',
        chatTitle: 'Confidential Merger Plan https://aistudio.google.com/prompts/prompt_secret_999',
        note: 'private_note_leak_check',
      })
    );
    state.lockouts.push({
      ...state.lockouts[0],
      id: 'lo_pii',
      pstDay: '2026-12-29',
      reasonText: 'Secret reason https://aistudio.google.com/prompts/prompt_secret_999',
    });

    const scopes: UsageReportScope[] = ['all', 'cycle', '30d', '7d', 'today'];
    for (const scope of scopes) {
      const { markdown } = buildUsageMarkdownReport({ state, scope, now: fixedNow });
      expect(markdown).not.toContain('prompt_secret_999');
      expect(markdown).not.toContain('Confidential Merger Plan');
      expect(markdown).not.toContain('https://aistudio.google.com');
      expect(markdown).not.toContain('private_note_leak_check');
      expect(markdown).not.toContain('Secret reason');
      expect(markdown).not.toContain('c_pre');
      expect(markdown).not.toContain('c_4');
    }
  });

  it('handles empty state, zero-turn scopes, and FREE ($0/mo) plans cleanly without NaN or Infinity', () => {
    const empty = createEmptyMeterState();
    empty.settings.plan = 'FREE';
    empty.settings.timezoneMode = 'fixed_pst';

    const emptyRep = buildUsageMarkdownReport({ state: empty, scope: 'all', now: fixedNow });
    expect(emptyRep.filename).toBe('ai-studio-usage-report-2026-12-29-all.md');
    expect(emptyRep.stats).toEqual({
      days: 0,
      turns: 0,
      chats: 0,
      chars: emptyRep.markdown.length,
    });
    expect(emptyRep.markdown).toContain('No counted turns recorded in this report range.');
    expect(emptyRep.markdown).not.toContain('## Model Breakdown');
    expect(emptyRep.markdown).not.toContain('## Weekly Rollup');
    expect(emptyRep.markdown).not.toContain('## Daily Usage');
    expect(emptyRep.markdown).not.toContain('## Learned Quota Caps');
    expect(emptyRep.markdown).not.toContain('ROI vs Plan');
    expect(emptyRep.markdown).not.toMatch(/\bNaN\b|\bInfinity\b/);

    // Populated state where 'today' has zero turns + FREE plan
    const freeState = buildSeededState();
    freeState.settings.plan = 'FREE';
    freeState.turns = freeState.turns.filter((t) => t.pstDay !== '2026-12-29');

    const zeroToday = buildUsageMarkdownReport({ state: freeState, scope: 'today', now: fixedNow });
    expect(zeroToday.stats.turns).toBe(0);
    expect(zeroToday.stats.days).toBe(0);
    expect(zeroToday.markdown).toContain('No counted turns recorded in this report range.');
    expect(zeroToday.markdown).not.toMatch(/\bNaN\b|\bInfinity\b/);

    const freeAll = buildUsageMarkdownReport({ state: freeState, scope: 'all', now: fixedNow });
    expect(freeAll.markdown).not.toContain('ROI vs Plan');
    expect(freeAll.markdown).not.toMatch(/\bNaN\b|\bInfinity\b/);
  });

  it('reflects today resumed quota status with quotaHitsToday and postLockOkCount in reports without leaking PII', () => {
    const state = buildSeededState();
    const hit1Ts = Date.parse('2026-12-29T16:00:00Z');
    const hit2Ts = Date.parse('2026-12-29T17:00:00Z');

    state.turns.push(
      makeTurn({
        id: 't_q1',
        pstDay: '2026-12-29',
        ts: hit1Ts,
        model: 'gemini-helium',
        chatId: 'prompt_secret_resumed',
        promptId: 'prompt_secret_resumed',
        chatTitle: 'Secret Resumed Chat',
        inTok: 15_000,
        outTok: 0,
        thinkTok: 0,
        status: 'rate_limited',
        note: 'quota',
      }),
      makeTurn({
        id: 't_q2',
        pstDay: '2026-12-29',
        ts: hit2Ts,
        model: 'gemini-helium',
        chatId: 'prompt_secret_resumed',
        promptId: 'prompt_secret_resumed',
        inTok: 20_000,
        outTok: 0,
        thinkTok: 0,
        status: 'rate_limited',
        note: 'quota',
      }),
      makeTurn({
        id: 't_post_1',
        pstDay: '2026-12-29',
        ts: hit2Ts + 60_000,
        model: 'gemini-helium',
        chatId: 'prompt_secret_resumed',
        promptId: 'prompt_secret_resumed',
        inTok: 50_000,
        outTok: 5_000,
        thinkTok: 0,
        status: 'ok',
      }),
      makeTurn({
        id: 't_post_2',
        pstDay: '2026-12-29',
        ts: hit2Ts + 120_000,
        model: 'gemini-helium',
        chatId: 'prompt_secret_resumed',
        promptId: 'prompt_secret_resumed',
        inTok: 60_000,
        outTok: 5_000,
        thinkTok: 0,
        status: 'ok',
      })
    );
    state.lockouts.push({
      ...state.lockouts[0],
      id: 'lo_today_helium',
      ts: hit2Ts,
      pstDay: '2026-12-29',
      dayOfWeek: 'Tue',
      isWeekend: false,
      model: 'gemini-helium',
      rawTok: 3_550_000,
      w5Tok: 4_200_000,
      firstQuotaAt: hit1Ts,
      firstQuotaRaw: 3_310_000,
      quotaHitCount: 2,
    });
    recomputeLearnedCapsFromLockouts(state);

    const rep = buildUsageMarkdownReport({ state, scope: 'today', now: fixedNow });
    expect(rep.markdown).toContain(
      "**Today's Quota Status:** gemini-helium: resumed (2 quota hits, +2 ok since)"
    );
    expect(rep.markdown).toContain('today: resumed (2 quota hits, +2 ok since)');
    expect(rep.markdown).not.toContain('prompt_secret_resumed');
    expect(rep.markdown).not.toContain('Secret Resumed Chat');

    const dayRep = buildDayDrilldownMarkdown(state, '2026-12-29', fixedNow);
    expect(dayRep.markdown).toContain(
      '**Quota Status:** gemini-helium: resumed (2 quota hits, +2 ok since)'
    );
    expect(dayRep.markdown).not.toContain('prompt_secret_resumed');
    expect(dayRep.markdown).not.toContain('Secret Resumed Chat');
  });
});

describe('Usage Meter Dashboard Markdown Report UI', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.textContent = '';
  });

  afterEach(() => {
    document.body.textContent = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function createDashboardForTest(state: UsageMeterState) {
    const toast = vi.fn();
    const dashboard = new UsageMeterDashboard({
      getState: () => state,
      getDebugLog: () => [],
      getHookStats: () => ({
        fetchCalls: 0,
        xhrCalls: 0,
        responseStreams: 0,
        responseMethods: 0,
        matchedGen: 0,
        matchedCount: 0,
        matchedUpdate: 0,
        domFallbacks: 0,
        errors: 0,
      }),
      mutateState: async (fn) => {
        fn(state);
        dashboard.render();
        return state;
      },
      recordManualLockout: vi.fn(),
      syncPlanFromDom: () => null,
      getDomDiagnostics: () => ({
        plan: 'PRO',
        model: 'gemini-4-neon',
        tokens: 1000,
        chatId: 'session:new',
      }),
      requestMainStats: vi.fn(),
      toast,
    });

    const dlg = dashboard.getDialog();
    if (typeof dlg.showModal !== 'function') {
      dlg.showModal = () => dlg.setAttribute('open', '');
    }
    if (typeof dlg.close !== 'function') {
      dlg.close = () => dlg.removeAttribute('open');
    }
    document.body.appendChild(dlg);
    return { dashboard, dlg, toast };
  }

  it('renders report bar in History & Billing Audit and separated Reports section in Import / Export & Debug with copy and download feedback', async () => {
    const state = buildSeededState();
    const today = getResetCountdown(state.settings.timezoneMode).todayStr;
    state.turns.push(
      makeTurn({
        id: 't_ui_today',
        pstDay: today,
        chatId: 'prompt_secret_ui_123',
        promptId: 'prompt_secret_ui_123',
        model: 'gemini-4-neon',
      })
    );

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const createObjectURL = vi.fn(() => 'blob:mock-report');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    const { dashboard, dlg, toast } = createDashboardForTest(state);

    // 1. Open History & Billing Audit tab
    dashboard.open('history');
    const historyBar = dlg.querySelector('[data-section="history-ai-report-bar"]');
    expect(historyBar).toBeTruthy();

    const scopeSelect = historyBar?.querySelector<HTMLSelectElement>('[data-asum-report-scope]');
    const copyBtn = historyBar?.querySelector<HTMLButtonElement>('[data-asum-copy-report]');
    const dlBtn = historyBar?.querySelector<HTMLButtonElement>('[data-asum-download-report]');

    expect(scopeSelect?.value).toBe('all');
    expect(Array.from(scopeSelect?.options ?? []).map((o) => o.value)).toEqual([
      'all',
      'cycle',
      '30d',
      '7d',
      'today',
    ]);
    expect(copyBtn?.textContent).toContain('Copy AI Report (.md)');
    expect(copyBtn?.querySelector('svg')).toBeTruthy();
    expect(dlBtn?.textContent).toContain('Download .md');
    expect(dlBtn?.querySelector('svg')).toBeTruthy();

    // Click Copy AI Report (.md)
    copyBtn?.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(writeText).toHaveBeenCalledTimes(1);
    const copiedMd = String((writeText.mock.calls as unknown[][])[0]?.[0] ?? '');
    expect(copiedMd).toContain('# AI Studio Usage Report');
    expect(copiedMd).not.toContain('prompt_secret_ui_123');
    expect(copyBtn?.textContent).toBe('✓ Copied!');
    expect(copyBtn?.classList.contains('asum-btn-success')).toBe(true);
    expect(toast).toHaveBeenCalledWith(
      expect.stringMatching(/^Copied AI Report \(\.md\) · \d+ days? · [\d,]+ turns? \(.+\)$/),
      expect.objectContaining({ level: 'info' })
    );

    // Button reverts cleanly after ~2.5s
    await vi.advanceTimersByTimeAsync(2600);
    expect(copyBtn?.textContent).toContain('Copy AI Report (.md)');
    expect(copyBtn?.classList.contains('asum-btn-success')).toBe(false);

    // Change scope to 7d and switch to Import / Export & Debug tab
    if (scopeSelect) {
      scopeSelect.value = '7d';
      scopeSelect.dispatchEvent(new Event('change'));
    }

    const toolsTabBtn = Array.from(dlg.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => b.textContent === 'Import / Export & Debug'
    );
    expect(toolsTabBtn).toBeTruthy();
    toolsTabBtn?.click();

    const reportsCard = dlg.querySelector('[data-section="ai-reports"]');
    const backupCard = dlg.querySelector('[data-section="data-backup"]');
    expect(reportsCard).toBeTruthy();
    expect(backupCard).toBeTruthy();
    expect(reportsCard?.textContent).toContain('AI & Human Reports');
    expect(reportsCard?.textContent).toContain(
      'Clean, privacy-safe Markdown summary ready to paste into any AI chat.'
    );
    expect(backupCard?.textContent).toContain('Data Backup & Raw CSV');
    expect(backupCard?.textContent).toContain('Import Drive Prompt JSONs');
    expect(backupCard?.textContent).toContain('Export Daily CSV');

    const toolsScope = reportsCard?.querySelector<HTMLSelectElement>('[data-asum-report-scope]');
    const toolsCopyBtn = reportsCard?.querySelector<HTMLButtonElement>('[data-asum-copy-report]');
    const toolsDlBtn = reportsCard?.querySelector<HTMLButtonElement>('[data-asum-download-report]');

    // Persisted scope selection across tabs
    expect(toolsScope?.value).toBe('7d');
    expect(toolsCopyBtn?.textContent).toContain('Copy AI Report (.md)');
    expect(toolsDlBtn?.textContent).toContain('Download Report (.md)');

    // Click Download Report (.md)
    toolsDlBtn?.click();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(toolsDlBtn?.textContent).toBe('✓ Downloaded!');
    expect(toolsDlBtn?.classList.contains('asum-btn-success')).toBe(true);
    expect(toast).toHaveBeenCalledWith(
      expect.stringContaining(`Downloaded ai-studio-usage-report-${today}-7d.md`),
      expect.objectContaining({ level: 'info' })
    );

    await vi.advanceTimersByTimeAsync(2600);
    expect(toolsDlBtn?.textContent).toContain('Download Report (.md)');
    expect(toolsDlBtn?.classList.contains('asum-btn-success')).toBe(false);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-report');

    dashboard.close();
  });
});
