import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDayBreakdown,
  buildModelBreakdown,
  buildWeekBreakdown,
  formatHourPstLabel,
} from '../../src/plugins/usage-meter/drilldown';
import { UsageMeterDashboard } from '../../src/plugins/usage-meter/dashboard';
import { createEmptyMeterState } from '../../src/plugins/usage-meter/pricing';
import {
  buildDayDrilldownMarkdown,
  buildScopedDrilldownMarkdown,
  buildWeekDrilldownMarkdown,
} from '../../src/plugins/usage-meter/report-md';
import { resolveChatMetadataFromSources } from '../../src/plugins/usage-meter/turn-inspector';
import type { TurnRecord, UsageMeterState } from '../../src/plugins/usage-meter/types';

function makeTurn(overrides: Partial<TurnRecord> & { id: string; pstDay: string }): TurnRecord {
  return {
    ts: Date.parse(`${overrides.pstDay}T22:00:00Z`), // 14:00 PST (2 PM PST) in fixed_pst
    isWeekend: false,
    model: 'gemini-4-neon',
    chatId: 'chat_default',
    inTok: 100_000,
    outTok: 10_000,
    thinkTok: 5_000,
    status: 'ok',
    source: 'usage_metadata',
    note: '',
    ...overrides,
  };
}

function buildSeededDrilldownState(): UsageMeterState {
  const state = createEmptyMeterState();
  state.settings.plan = 'PRO';
  state.settings.billingStart = '2026-12-01';
  state.settings.timezoneMode = 'fixed_pst';

  state.turns = [
    // 2026-12-23 (Wed, 2026-W52): multi-model day with peak hour at 2 PM PST (22:00 UTC), canceled, safety, 5xx, rate_limited
    makeTurn({
      id: 't_23_1',
      pstDay: '2026-12-23',
      ts: Date.parse('2026-12-23T17:10:00Z'), // 9 AM PST
      model: 'gemini-helium',
      chatId: 'prompt_secret_alpha',
      promptId: 'prompt_secret_alpha',
      chatTitle: 'Top Secret Roadmap Alpha',
      inTok: 200_000,
      outTok: 20_000,
      thinkTok: 10_000,
      status: 'ok',
      note: 'private_note_1',
    }),
    makeTurn({
      id: 't_23_2',
      pstDay: '2026-12-23',
      ts: Date.parse('2026-12-23T22:05:00Z'), // 2 PM PST
      model: 'gemini-4-neon',
      chatId: 'prompt_secret_alpha',
      promptId: 'prompt_secret_alpha',
      chatTitle: 'Top Secret Roadmap Alpha',
      inTok: 600_000,
      outTok: 50_000,
      thinkTok: 50_000,
      status: 'ok',
    }),
    makeTurn({
      id: 't_23_3',
      pstDay: '2026-12-23',
      ts: Date.parse('2026-12-23T22:25:00Z'), // 2 PM PST
      model: 'gemini-4-neon',
      chatId: 'prompt_secret_beta',
      promptId: 'prompt_secret_beta',
      chatTitle: 'Confidential Client Pitch',
      inTok: 300_000,
      outTok: 10_000,
      thinkTok: 10_000,
      status: 'canceled',
    }),
    makeTurn({
      id: 't_23_4',
      pstDay: '2026-12-23',
      ts: Date.parse('2026-12-23T23:30:00Z'), // 3 PM PST
      model: 'gemini-helium',
      chatId: 'prompt_secret_beta',
      promptId: 'prompt_secret_beta',
      inTok: 150_000,
      outTok: 0,
      thinkTok: 0,
      status: 'safety_block',
    }),
    makeTurn({
      id: 't_23_5',
      pstDay: '2026-12-23',
      ts: Date.parse('2026-12-23T23:45:00Z'), // 3 PM PST
      model: 'gemini-4-neon',
      chatId: 'prompt_secret_beta',
      promptId: 'prompt_secret_beta',
      inTok: 500_000,
      outTok: 0,
      thinkTok: 0,
      status: 'crash_5xx', // countCrashes5xx is false by default -> tracked in error5xxCount, excluded from quota totals
      note: '503',
    }),
    makeTurn({
      id: 't_23_6',
      pstDay: '2026-12-23',
      ts: Date.parse('2026-12-23T23:55:00Z'), // 3 PM PST
      model: 'gemini-4-neon',
      chatId: 'prompt_secret_beta',
      promptId: 'prompt_secret_beta',
      inTok: 999_999,
      outTok: 0,
      thinkTok: 0,
      status: 'rate_limited', // excluded from quota totals, still listed in turns
      note: '429',
    }),

    // 2026-12-24 (Thu, 2026-W52): smaller day in same week + unknown turn
    makeTurn({
      id: 't_24_1',
      pstDay: '2026-12-24',
      ts: Date.parse('2026-12-24T19:00:00Z'), // 11 AM PST
      model: 'gemini-4-neon',
      chatId: 'prompt_secret_gamma',
      promptId: 'prompt_secret_gamma',
      inTok: 400_000,
      outTok: 30_000,
      thinkTok: 20_000,
      status: 'ok',
    }),
    makeTurn({
      id: 't_24_unk',
      pstDay: '2026-12-24',
      ts: Date.parse('2026-12-24T20:00:00Z'), // 12 PM PST
      model: 'unknown',
      chatId: 'prompt_secret_unk',
      promptId: 'prompt_secret_unk',
      inTok: 50_000,
      outTok: 5_000,
      thinkTok: 0,
      status: 'ok',
      source: 'dom_fallback',
    }),

    // 2026-12-29 (Tue, 2026-W53): different ISO week
    makeTurn({
      id: 't_29_1',
      pstDay: '2026-12-29',
      ts: Date.parse('2026-12-29T18:00:00Z'), // 10 AM PST
      model: 'gemini-helium',
      chatId: 'prompt_secret_delta',
      promptId: 'prompt_secret_delta',
      inTok: 1_000_000,
      outTok: 40_000,
      thinkTok: 10_000,
      status: 'ok',
    }),
  ];

  state.lockouts = [
    {
      id: 'lo_1',
      ts: Date.parse('2026-12-23T23:55:00Z'),
      pstDay: '2026-12-23',
      dayOfWeek: 'Wed',
      isWeekend: false,
      plan: 'PRO',
      model: 'gemini-4-neon',
      chats: 2,
      turns: 4,
      safetyBlocks: 1,
      crashes: 1,
      inTok: 900_000,
      outTok: 60_000,
      thinkTok: 60_000,
      rawTok: 1_020_000,
      w5Tok: 1_500_000,
      attemptedInTok: 999_999,
      triggerSource: 'rpc_daily_limit',
      reasonText: 'Secret lockout https://aistudio.google.com/prompts/prompt_secret_beta',
      ignored: false,
    },
    {
      id: 'lo_ignored',
      ts: Date.parse('2026-12-23T23:56:00Z'),
      pstDay: '2026-12-23',
      dayOfWeek: 'Wed',
      isWeekend: false,
      plan: 'PRO',
      model: 'gemini-4-neon',
      chats: 2,
      turns: 4,
      safetyBlocks: 0,
      crashes: 0,
      inTok: 900_000,
      outTok: 60_000,
      thinkTok: 60_000,
      rawTok: 1_020_000,
      w5Tok: 1_500_000,
      attemptedInTok: 0,
      triggerSource: 'manual',
      reasonText: '',
      ignored: true,
    },
  ];

  return state;
}

describe('Usage Meter pure drill-down aggregation helpers', () => {
  it('formats 24h hours into clean PST labels', () => {
    expect(formatHourPstLabel(0)).toBe('12 AM PST');
    expect(formatHourPstLabel(9)).toBe('9 AM PST');
    expect(formatHourPstLabel(12)).toBe('12 PM PST');
    expect(formatHourPstLabel(14)).toBe('2 PM PST');
    expect(formatHourPstLabel(23)).toBe('11 PM PST');
  });

  it('buildDayBreakdown computes per-model shares, peak hour, status/lockout counts, custom pricing, and newest-first turns', () => {
    const state = buildSeededDrilldownState();
    const bd = buildDayBreakdown(state, '2026-12-23');

    expect(bd.dateKey).toBe('2026-12-23');
    expect(bd.dayLabel).toBe('Wed');
    expect(bd.inCycle).toBe(true);

    // Counted turns on 2026-12-23: t_23_1 (230k), t_23_2 (700k), t_23_3 canceled (320k), t_23_4 safety (150k) -> 4 turns, 1,400,000 raw
    expect(bd.totals.turns).toBe(4);
    expect(bd.totals.chats).toBe(2);
    expect(bd.totals.rawTokens).toBe(1_400_000);
    expect(bd.avgTokensPerTurn).toBe(350_000);

    // Highlights
    expect(bd.lockoutCount).toBe(1); // ignored lockout excluded
    expect(bd.canceledCount).toBe(1);
    expect(bd.safetyCount).toBe(1);
    expect(bd.error5xxCount).toBe(1);
    expect(bd.peakHour).toBe(14);
    expect(bd.peakHourLabel).toBe('2 PM PST');

    // Per-model sorted by rawTokens descending: neon (1,020,000) then helium (380,000)
    expect(bd.models).toHaveLength(2);
    expect(bd.models[0].model).toBe('gemini-4-neon');
    expect(bd.models[0].turns).toBe(2);
    expect(bd.models[0].rawTokens).toBe(1_020_000);
    expect(bd.models[0].sharePct).toBeCloseTo((1_020_000 / 1_400_000) * 100, 4);

    expect(bd.models[1].model).toBe('gemini-helium');
    expect(bd.models[1].turns).toBe(2);
    expect(bd.models[1].rawTokens).toBe(380_000);
    expect(bd.models[1].sharePct).toBeCloseTo((380_000 / 1_400_000) * 100, 4);
    expect(bd.models[0].sharePct + bd.models[1].sharePct).toBeCloseTo(100, 4);

    // All 6 raw turns (including crash_5xx and rate_limited) sorted newest first
    expect(bd.turns.map((t) => t.id)).toEqual([
      't_23_6',
      't_23_5',
      't_23_4',
      't_23_3',
      't_23_2',
      't_23_1',
    ]);

    // Explicit pricing override parameter works
    const customBd = buildDayBreakdown(state, '2026-12-23', {
      'gemini-4-neon': { inputPer1M: 10, outputPer1M: 50 },
    });
    expect(customBd.models[0].apiNoCache).toBeCloseTo(
      (900_000 * 10 + 120_000 * 50) / 1_000_000,
      6
    );
  });

  it('buildDayBreakdown handles empty dates cleanly without NaN', () => {
    const state = buildSeededDrilldownState();
    const empty = buildDayBreakdown(state, '2026-01-01');
    expect(empty.totals.turns).toBe(0);
    expect(empty.totals.rawTokens).toBe(0);
    expect(empty.models).toEqual([]);
    expect(empty.turns).toEqual([]);
    expect(empty.peakHour).toBeNull();
    expect(empty.peakHourLabel).toBeNull();
    expect(empty.avgTokensPerTurn).toBe(0);
    expect(empty.lockoutCount).toBe(0);
  });

  it('buildWeekBreakdown aggregates ISO week models, per-day summaries, active days, averages, and peak day', () => {
    const state = buildSeededDrilldownState();
    const wb = buildWeekBreakdown(state, '2026-W52');

    // 2026-W52 contains 2026-12-23 (1.40M, 4 turns) + 2026-12-24 (505k, 2 turns) = 1.905M, 6 turns
    expect(wb.weekKey).toBe('2026-W52');
    expect(wb.activeDays).toBe(2);
    expect(wb.totals.turns).toBe(6);
    expect(wb.totals.rawTokens).toBe(1_905_000);
    expect(wb.avgTokensPerActiveDay).toBe(Math.round(1_905_000 / 2));
    expect(wb.lockoutCount).toBe(1);

    // Days newest-first: Dec 24, Dec 23
    expect(wb.days.map((d) => d.dateKey)).toEqual(['2026-12-24', '2026-12-23']);
    expect(wb.days[0].dayLabel).toBe('Thu');
    expect(wb.days[1].dayLabel).toBe('Wed');
    expect(wb.days[0].sharePct + wb.days[1].sharePct).toBeCloseTo(100, 4);

    // Peak day is 2026-12-23
    expect(wb.peakDay?.dateKey).toBe('2026-12-23');
    expect(wb.peakDay?.rawTokens).toBe(1_400_000);

    // Models sorted by rawTokens desc: neon (1,470,000), helium (380,000), unknown (55,000)
    expect(wb.models.map((m) => m.model)).toEqual(['gemini-4-neon', 'gemini-helium', 'unknown']);

    // Empty week edge case
    const emptyWk = buildWeekBreakdown(state, '2026-W01');
    expect(emptyWk.activeDays).toBe(0);
    expect(emptyWk.peakDay).toBeNull();
    expect(emptyWk.models).toEqual([]);
    expect(emptyWk.days).toEqual([]);
    expect(emptyWk.avgTokensPerActiveDay).toBe(0);
  });

  it('buildModelBreakdown computes per-day history, lockouts, avg/turn, and handles unknown models', () => {
    const state = buildSeededDrilldownState();

    // Alias normalization ('gemini-neon' -> 'gemini-4-neon')
    const neon = buildModelBreakdown(state, 'gemini-neon');
    expect(neon.model).toBe('gemini-4-neon');
    expect(neon.activeDays).toBe(2);
    expect(neon.totals.turns).toBe(3); // t_23_2, t_23_3, t_24_1
    expect(neon.totals.rawTokens).toBe(1_470_000);
    expect(neon.avgTokensPerTurn).toBe(490_000);
    expect(neon.lockoutCount).toBe(1);
    expect(neon.days.map((d) => d.dateKey)).toEqual(['2026-12-24', '2026-12-23']);
    // Includes crash_5xx and rate_limited in turns list (5 total turns for neon)
    expect(neon.turns).toHaveLength(5);
    expect(neon.turns[0].id).toBe('t_24_1');

    // Unknown model
    const unk = buildModelBreakdown(state, 'unknown');
    expect(unk.model).toBe('unknown');
    expect(unk.activeDays).toBe(1);
    expect(unk.totals.turns).toBe(1);
    expect(unk.turns).toHaveLength(1);
    expect(unk.turns[0].id).toBe('t_24_unk');

    // Unused model edge case
    const unused = buildModelBreakdown(state, 'gemini-4-carbon');
    expect(unused.activeDays).toBe(0);
    expect(unused.totals.turns).toBe(0);
    expect(unused.avgTokensPerTurn).toBe(0);
    expect(unused.days).toEqual([]);
    expect(unused.turns).toEqual([]);
  });

  it('day and week drill-down Markdown exports are strictly PII-free and accurate', () => {
    const state = buildSeededDrilldownState();
    const fixedNow = new Date('2026-12-29T18:15:30Z');

    const dayRep = buildDayDrilldownMarkdown(state, '2026-12-23', fixedNow);
    expect(dayRep.filename).toBe('ai-studio-usage-day-2026-12-23.md');
    expect(dayRep.stats.days).toBe(1);
    expect(dayRep.stats.turns).toBe(4);
    expect(dayRep.markdown).toContain('# AI Studio Daily Usage — 2026-12-23 (Wed)');
    expect(dayRep.markdown).toContain('Peak hour: 2 PM PST');
    expect(dayRep.markdown).toContain('gemini-4-neon');
    expect(dayRep.markdown).toContain('gemini-helium');
    expect(dayRep.markdown).not.toMatch(/\bNaN\b|\bInfinity\b/);

    const weekRep = buildWeekDrilldownMarkdown(state, '2026-W52', fixedNow);
    expect(weekRep.filename).toBe('ai-studio-usage-week-2026-W52.md');
    expect(weekRep.stats.days).toBe(2);
    expect(weekRep.stats.turns).toBe(6);
    expect(weekRep.markdown).toContain('# AI Studio Weekly Usage — 2026-W52');
    expect(weekRep.markdown).toContain('**Peak Day:** 2026-12-23 (Wed)');
    expect(weekRep.markdown).toContain('## Daily Breakdown');
    expect(weekRep.markdown).not.toMatch(/\bNaN\b|\bInfinity\b/);

    const viaDispatcher = buildScopedDrilldownMarkdown({
      state,
      kind: 'day',
      dateKey: '2026-12-23',
      now: fixedNow,
    });
    expect(viaDispatcher.markdown).toBe(dayRep.markdown);

    // Strictly zero promptIds, chatIds, chatTitles, URLs, notes, or lockout reasonText
    for (const md of [dayRep.markdown, weekRep.markdown]) {
      expect(md).not.toContain('prompt_secret_alpha');
      expect(md).not.toContain('prompt_secret_beta');
      expect(md).not.toContain('prompt_secret_gamma');
      expect(md).not.toContain('prompt_secret_unk');
      expect(md).not.toContain('Top Secret Roadmap Alpha');
      expect(md).not.toContain('Confidential Client Pitch');
      expect(md).not.toContain('private_note_1');
      expect(md).not.toContain('Secret lockout');
      expect(md).not.toContain('https://aistudio.google.com');
    }
  });
});

describe('History & Billing Audit interactive expandable drill-down UI', () => {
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
    const resolveTurnChatMetadata = vi.fn(async (promptId: string | null) =>
      resolveChatMetadataFromSources(promptId, {
        lineageData: {
          nodes: {
            prompt_secret_alpha: { id: 'prompt_secret_alpha', title: 'Top Secret Roadmap Alpha' },
            prompt_secret_beta: { id: 'prompt_secret_beta', title: 'Confidential Client Pitch' },
          },
          edges: [],
        },
      })
    );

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
      resolveTurnChatMetadata,
    });

    const dlg = dashboard.getDialog();
    if (typeof dlg.showModal !== 'function') {
      dlg.showModal = () => dlg.setAttribute('open', '');
    }
    if (typeof dlg.close !== 'function') {
      dlg.close = () => dlg.removeAttribute('open');
    }
    document.body.appendChild(dlg);
    return { dashboard, dlg, toast, resolveTurnChatMetadata };
  }

  it('expands Daily Usage row with model bars, Copy Day (.md), anonymous Per-Turn Log, model filter pills, Turn Inspector, and preserves expanded state on delete', async () => {
    const state = buildSeededDrilldownState();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const { dashboard, dlg, resolveTurnChatMetadata } = createDashboardForTest(state);
    dashboard.open('history');

    // Header hint present & default rows collapsed
    const dailyCard = dlg.querySelector('[data-section="history-daily"]');
    expect(dailyCard?.textContent).toContain('Click any row to inspect');
    expect(dlg.querySelectorAll('.asum-detail-row')).toHaveLength(0);

    const dayRow = dlg.querySelector<HTMLTableRowElement>('tr[data-day-row="2026-12-23"]');
    expect(dayRow).toBeTruthy();
    expect(dayRow?.getAttribute('aria-expanded')).toBe('false');
    expect(dayRow?.querySelector('.asum-chevron')?.textContent).toBe('▸');

    // Expand 2026-12-23
    dayRow?.click();
    expect(dayRow?.getAttribute('aria-expanded')).toBe('true');
    expect(dayRow?.querySelector('.asum-chevron')?.textContent).toBe('▾');

    const detailRow = dlg.querySelector<HTMLTableRowElement>('tr[data-day-detail="2026-12-23"]');
    expect(detailRow).toBeTruthy();
    expect(detailRow?.textContent).toContain('Peak: 2 PM PST');
    expect(detailRow?.textContent).toContain('Avg: 350.0K/turn');
    expect(detailRow?.textContent).toContain('Canceled: 1');
    expect(detailRow?.textContent).toContain('Safety: 1');
    expect(detailRow?.textContent).toContain('1 Lockout');

    // Per-model share bars present
    const modelBars = detailRow?.querySelectorAll('[data-drill-model]');
    expect(modelBars).toHaveLength(2);
    expect(modelBars?.[0].getAttribute('data-drill-model')).toBe('gemini-4-neon');
    expect(modelBars?.[1].getAttribute('data-drill-model')).toBe('gemini-helium');

    // Copy Day (.md) button works and stays PII-free
    const copyDayBtn = detailRow?.querySelector<HTMLButtonElement>('[data-asum-copy-day="2026-12-23"]');
    expect(copyDayBtn?.textContent).toContain('Copy Day (.md)');
    copyDayBtn?.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledTimes(1);
    const copiedDayMd = String((writeText.mock.calls as unknown[][])[0]?.[0] ?? '');
    expect(copiedDayMd).toContain('# AI Studio Daily Usage — 2026-12-23 (Wed)');
    expect(copiedDayMd).not.toContain('prompt_secret_alpha');
    expect(copyDayBtn?.textContent).toBe('✓ Copied!');

    // Toggle View 6 turns
    const toggleTurnsBtn = detailRow?.querySelector<HTMLButtonElement>(
      '[data-asum-toggle-day-turns="2026-12-23"]'
    );
    expect(toggleTurnsBtn?.textContent).toContain('View 6 turns');
    toggleTurnsBtn?.click();

    const turnRows = detailRow?.querySelectorAll<HTMLTableRowElement>('tr[data-turn-id]');
    expect(turnRows).toHaveLength(6);

    // Strictly anonymous table cells: zero promptIds or chat titles
    expect(detailRow?.textContent).not.toContain('prompt_secret_alpha');
    expect(detailRow?.textContent).not.toContain('prompt_secret_beta');
    expect(detailRow?.textContent).not.toContain('Top Secret Roadmap Alpha');
    expect(detailRow?.textContent).not.toContain('Confidential Client Pitch');
    expect(resolveTurnChatMetadata).not.toHaveBeenCalled();

    // Model filter pills filter turns
    const heliumPill = detailRow?.querySelector<HTMLButtonElement>(
      'button[data-filter-model="gemini-helium"]'
    );
    expect(heliumPill).toBeTruthy();
    heliumPill?.click();
    expect(detailRow?.querySelectorAll('tr[data-turn-id]')).toHaveLength(2);

    const allPill = detailRow?.querySelector<HTMLButtonElement>('button[data-filter-model="all"]');
    allPill?.click();
    expect(detailRow?.querySelectorAll('tr[data-turn-id]')).toHaveLength(6);

    // Click ⋯ Turn Inspector button inside expanded day table
    const targetTurnRow = detailRow?.querySelector<HTMLTableRowElement>('tr[data-turn-id="t_23_2"]');
    const inspectBtn = targetTurnRow?.querySelector<HTMLButtonElement>('button.asum-inspect-btn');
    expect(inspectBtn).toBeTruthy();
    inspectBtn?.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(resolveTurnChatMetadata).toHaveBeenCalledWith('prompt_secret_alpha');
    const pop = dlg.querySelector<HTMLDivElement>('.asum-turn-popover');
    expect(pop).toBeTruthy();
    expect(pop?.textContent).toContain('Top Secret Roadmap Alpha');
    expect(pop?.textContent).toContain('2 turns (this day) in this chat');

    // Highlight chat's turns works inside expanded day table
    const highlightBtn = pop?.querySelector<HTMLButtonElement>('[data-asum-highlight-toggle]');
    highlightBtn?.click();
    expect(detailRow?.querySelectorAll('tr.asum-row-highlighted')).toHaveLength(2);

    // Delete a turn inside the expanded day -> preserves expanded day + open turns log!
    const deleteBtn = targetTurnRow?.querySelector<HTMLButtonElement>('button[title="Delete turn"]');
    deleteBtn?.click();
    await Promise.resolve();

    const updatedDayRow = dlg.querySelector<HTMLTableRowElement>('tr[data-day-row="2026-12-23"]');
    const updatedDetail = dlg.querySelector<HTMLTableRowElement>('tr[data-day-detail="2026-12-23"]');
    expect(updatedDayRow?.getAttribute('aria-expanded')).toBe('true');
    expect(updatedDetail).toBeTruthy();
    expect(updatedDetail?.querySelectorAll('tr[data-turn-id]')).toHaveLength(5);
    expect(updatedDetail?.querySelector('tr[data-turn-id="t_23_2"]')).toBeNull();

    dashboard.close();
  });

  it('caps large day turn logs at 30 rows with a Show all N turns button', () => {
    const state = createEmptyMeterState();
    state.settings.timezoneMode = 'fixed_pst';
    for (let i = 0; i < 35; i++) {
      state.turns.push(
        makeTurn({
          id: `t_bulk_${i}`,
          pstDay: '2026-12-23',
          ts: Date.parse('2026-12-23T18:00:00Z') + i * 1000,
          model: 'gemini-4-neon',
          chatId: 'c_bulk',
        })
      );
    }

    const { dashboard, dlg } = createDashboardForTest(state);
    dashboard.open('history');

    dlg.querySelector<HTMLTableRowElement>('tr[data-day-row="2026-12-23"]')?.click();
    dlg.querySelector<HTMLButtonElement>('[data-asum-toggle-day-turns="2026-12-23"]')?.click();

    const detail = dlg.querySelector('tr[data-day-detail="2026-12-23"]');
    expect(detail?.querySelectorAll('tr[data-turn-id]')).toHaveLength(30);

    const showAllBtn = detail?.querySelector<HTMLButtonElement>(
      '[data-asum-show-all-day-turns="2026-12-23"]'
    );
    expect(showAllBtn?.textContent).toBe('Show all 35 turns');
    showAllBtn?.click();
    expect(detail?.querySelectorAll('tr[data-turn-id]')).toHaveLength(35);

    dashboard.close();
  });

  it('expands Weekly Usage row, copies PII-free week Markdown, and clicking a day pill jumps to and expands that day in Daily Usage', async () => {
    const state = buildSeededDrilldownState();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const { dashboard, dlg } = createDashboardForTest(state);
    dashboard.open('history');

    const weekRow = dlg.querySelector<HTMLTableRowElement>('tr[data-week-row="2026-W52"]');
    expect(weekRow).toBeTruthy();
    expect(weekRow?.getAttribute('aria-expanded')).toBe('false');
    weekRow?.click();
    expect(weekRow?.getAttribute('aria-expanded')).toBe('true');

    const weekDetail = dlg.querySelector<HTMLTableRowElement>('tr[data-week-detail="2026-W52"]');
    expect(weekDetail).toBeTruthy();
    expect(weekDetail?.textContent).toContain('2 active days');
    expect(weekDetail?.textContent).toContain('Peak: 2026-12-23 (Wed)');

    // Copy Week (.md)
    const copyWeekBtn = weekDetail?.querySelector<HTMLButtonElement>('[data-asum-copy-week="2026-W52"]');
    copyWeekBtn?.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledTimes(1);
    const copiedWeekMd = String((writeText.mock.calls as unknown[][])[0]?.[0] ?? '');
    expect(copiedWeekMd).toContain('# AI Studio Weekly Usage — 2026-W52');
    expect(copiedWeekMd).not.toContain('prompt_secret_alpha');
    expect(copyWeekBtn?.textContent).toBe('✓ Copied!');

    // Clicking a day inside the expanded week scrolls to & expands that day in Daily Usage
    const dailyRow = dlg.querySelector<HTMLTableRowElement>('tr[data-day-row="2026-12-24"]');
    expect(dailyRow?.getAttribute('aria-expanded')).toBe('false');
    const scrollSpy = vi.fn();
    if (dailyRow) dailyRow.scrollIntoView = scrollSpy;

    const jumpBtn = weekDetail?.querySelector<HTMLButtonElement>('button[data-jump-day="2026-12-24"]');
    expect(jumpBtn).toBeTruthy();
    jumpBtn?.click();

    expect(dailyRow?.getAttribute('aria-expanded')).toBe('true');
    expect(dlg.querySelector('tr[data-day-detail="2026-12-24"]')).toBeTruthy();
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'nearest' });

    dashboard.close();
  });

  it('expands All-Time Model Breakdown row (including unknown) with daily history pagination and anonymous turns log', () => {
    const state = buildSeededDrilldownState();
    // Add 12 distinct days for gemini-helium to test 10-day pagination
    for (let d = 1; d <= 12; d++) {
      const day = `2026-12-${String(d).padStart(2, '0')}`;
      state.turns.push(
        makeTurn({
          id: `t_h_day_${d}`,
          pstDay: day,
          model: 'gemini-helium',
          chatId: `prompt_secret_h_${d}`,
          promptId: `prompt_secret_h_${d}`,
        })
      );
    }

    const { dashboard, dlg } = createDashboardForTest(state);
    dashboard.open('history');

    // Expand gemini-helium -> daily history capped at 10 with Show all button
    const heliumRow = dlg.querySelector<HTMLTableRowElement>('tr[data-model-row="gemini-helium"]');
    expect(heliumRow).toBeTruthy();
    heliumRow?.click();
    expect(heliumRow?.getAttribute('aria-expanded')).toBe('true');

    const heliumDetail = dlg.querySelector<HTMLTableRowElement>(
      'tr[data-model-detail="gemini-helium"]'
    );
    expect(heliumDetail).toBeTruthy();
    expect(heliumDetail?.querySelectorAll('tr[data-model-day]')).toHaveLength(10);

    const showAllDaysBtn = heliumDetail?.querySelector<HTMLButtonElement>(
      '[data-asum-show-all-model-days="gemini-helium"]'
    );
    expect(showAllDaysBtn?.textContent).toBe('Show all 14 days');
    showAllDaysBtn?.click();
    expect(heliumDetail?.querySelectorAll('tr[data-model-day]')).toHaveLength(14);

    // Expand unknown model row -> inspect & delete anonymous turns
    const unkRow = dlg.querySelector<HTMLTableRowElement>('tr[data-model-row="unknown"]');
    expect(unkRow).toBeTruthy();
    unkRow?.click();

    const unkDetail = dlg.querySelector<HTMLTableRowElement>('tr[data-model-detail="unknown"]');
    expect(unkDetail).toBeTruthy();
    expect(unkDetail?.textContent).toContain('1 active day');
    expect(unkDetail?.textContent).toContain('Lockouts: 0');

    const toggleUnkTurns = unkDetail?.querySelector<HTMLButtonElement>(
      '[data-asum-toggle-model-turns="unknown"]'
    );
    expect(toggleUnkTurns?.textContent).toBe('View 1 turn');
    toggleUnkTurns?.click();

    const unkTurnRows = unkDetail?.querySelectorAll<HTMLTableRowElement>('tr[data-turn-id]');
    expect(unkTurnRows).toHaveLength(1);
    expect(unkTurnRows?.[0].querySelector('button.asum-inspect-btn')).toBeTruthy();
    expect(unkTurnRows?.[0].querySelector('button[title="Delete turn"]')).toBeTruthy();
    expect(unkDetail?.textContent).not.toContain('prompt_secret_unk');

    dashboard.close();
  });
});
