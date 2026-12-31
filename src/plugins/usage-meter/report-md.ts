import {
  addTurnToBucket,
  computeAnalytics,
  computeModelQuotaStateForDay,
  newBucket,
  turnCountsTowardQuota,
} from './analytics';
import { buildDayBreakdown, buildWeekBreakdown } from './drilldown';
import { DEFAULT_PLAN_CAPS, getModelRates, normalizeModel } from './pricing';
import {
  fmtInt,
  fmtM,
  fmtUsd,
  getIsoWeek,
  getPacificParts,
  weekdayLabelFromDayStr,
} from './timezone';
import type { ModelQuotaState, UsageBucket, UsageMeterState } from './types';

function formatQuotaStatusMd(qs: ModelQuotaState): string | null {
  if (qs.status === 'ok') return null;
  if (qs.status === 'locked') {
    if (qs.quotaHitsToday > 0) {
      return `locked (${qs.quotaHitsToday} ${qs.quotaHitsToday === 1 ? 'quota hit' : 'quota hits'})`;
    }
    return 'locked (manual lock)';
  }
  if (qs.quotaHitsToday > 0) {
    return `resumed (${qs.quotaHitsToday} ${qs.quotaHitsToday === 1 ? 'quota hit' : 'quota hits'}, +${qs.postLockOkCount} ok since)`;
  }
  return `resumed (manual lock, +${qs.postLockOkCount} ok since)`;
}

export type UsageReportScope = 'all' | 'cycle' | '30d' | '7d' | 'today';

export interface UsageReportInput {
  state: UsageMeterState;
  scope?: UsageReportScope;
  now?: Date;
}

export type ScopedDrilldownReportInput =
  | {
      state: UsageMeterState;
      kind: 'day';
      dateKey: string;
      now?: Date;
    }
  | {
      state: UsageMeterState;
      kind: 'week';
      weekKey: string;
      now?: Date;
    };

export interface UsageReportStats {
  days: number;
  turns: number;
  chats: number;
  chars: number;
}

export interface UsageMarkdownReport {
  markdown: string;
  filename: string;
  stats: UsageReportStats;
}

export const REPORT_SCOPE_OPTIONS: ReadonlyArray<{ value: UsageReportScope; label: string }> = [
  { value: 'all', label: 'Full Report' },
  { value: 'cycle', label: 'Current Billing Cycle' },
  { value: '30d', label: 'Last 30 Days' },
  { value: '7d', label: 'Last 7 Days' },
  { value: 'today', label: 'Today Only' },
];

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

function formatRateCompact(val: number): string {
  if (!Number.isFinite(val) || val < 0) return '0';
  return String(Number(val.toFixed(4)));
}

function formatPct(part: number, total: number): string {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0) return '0.0%';
  return `${((part / total) * 100).toFixed(1)}%`;
}

function shiftDayStr(dayStr: string, deltaDays: number): string {
  const [y, m, d] = dayStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + deltaDays));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function diffDaysInclusive(startDay: string, endDay: string): number {
  const [sy, sm, sd] = startDay.split('-').map(Number);
  const [ey, em, ed] = endDay.split('-').map(Number);
  const startUtc = Date.UTC(sy || 2026, (sm || 1) - 1, sd || 1);
  const endUtc = Date.UTC(ey || 2026, (em || 1) - 1, ed || 1);
  return Math.max(Math.floor((endUtc - startUtc) / 86_400_000) + 1, 1);
}

function isDayInScope(
  day: string,
  scope: UsageReportScope,
  today: string,
  billingStart: string
): boolean {
  if (scope === 'all') return true;
  if (scope === 'cycle') return day >= billingStart;
  if (scope === 'today') return day === today;
  if (scope === '7d') return day >= shiftDayStr(today, -6) && day <= today;
  return day >= shiftDayStr(today, -29) && day <= today;
}

function formatScopeLabel(
  scope: UsageReportScope,
  today: string,
  billingStart: string
): string {
  if (scope === 'all') return 'Full Report (All History)';
  if (scope === 'cycle') return `Current Billing Cycle (Since ${billingStart})`;
  if (scope === '30d') return `Last 30 Days (${shiftDayStr(today, -29)} to ${today})`;
  if (scope === '7d') return `Last 7 Days (${shiftDayStr(today, -6)} to ${today})`;
  return `Today Only (${today})`;
}

function escapeMdCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

export function formatReportByteSize(text: string): string {
  const bytes = new Blob([text]).size;
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Generates a clean, PII-free, LLM-ready Markdown usage report using the exact same
 * billing, token, pricing (NoC & 75%C), weekly, daily (Pacific Time), and learned-cap
 * calculations as History & Billing Audit and Learned Caps & Lockouts.
 *
 * Strictly omits promptId, chatId strings, chat titles, URLs, notes, and personal identifiers.
 */
export function buildUsageMarkdownReport(input: UsageReportInput): UsageMarkdownReport {
  const { state, scope = 'all', now = new Date() } = input;
  const settings = state.settings;
  const an = computeAnalytics(state, now);
  const today = an.today;
  const nowParts = getPacificParts(now, settings.timezoneMode);
  const generatedStr = `${nowParts.dayStr} ${pad2(nowParts.hour)}:${pad2(nowParts.minute)}:${pad2(nowParts.second)} PT`;
  const tzLabel =
    settings.timezoneMode === 'fixed_pst'
      ? 'America/Los_Angeles (Fixed UTC-8 / PST)'
      : 'America/Los_Angeles';

  const plan = settings.plan;
  const planCap = settings.planCaps[plan] || DEFAULT_PLAN_CAPS.ULTRA;
  const customPricing = settings.customPricing;

  // Scoped aggregation reusing analytics.ts addTurnToBucket & turnCountsTowardQuota verbatim
  const scopedCombined = newBucket();
  const scopedDaily: Record<string, UsageBucket> = {};
  const scopedWeekly: Record<string, UsageBucket> = {};
  const scopedByModel: Record<string, UsageBucket> = {};
  const scopedActiveDays = new Set<string>();

  for (const t of state.turns) {
    const day = t.pstDay || getPacificParts(t.ts, settings.timezoneMode).dayStr;
    if (!isDayInScope(day, scope, today, settings.billingStart)) continue;

    const counts = turnCountsTowardQuota(t, settings);
    const model = normalizeModel(t.model);
    const wk = getIsoWeek(day);

    if (!scopedDaily[day]) scopedDaily[day] = newBucket();
    if (!scopedWeekly[wk]) scopedWeekly[wk] = newBucket();
    if (!scopedByModel[model]) scopedByModel[model] = newBucket();

    addTurnToBucket(scopedCombined, t, counts, customPricing);
    addTurnToBucket(scopedDaily[day], t, counts, customPricing);
    addTurnToBucket(scopedWeekly[wk], t, counts, customPricing);
    addTurnToBucket(scopedByModel[model], t, counts, customPricing);

    if (counts) {
      scopedActiveDays.add(day);
    }
  }

  const sortedDays = Object.keys(scopedDaily)
    .filter((day) => scopedDaily[day].turns > 0)
    .sort()
    .reverse();
  const sortedWeeks = Object.keys(scopedWeekly)
    .filter((wk) => scopedWeekly[wk].turns > 0)
    .sort()
    .reverse();
  const modelEntries = Object.entries(scopedByModel)
    .filter(([, b]) => b.turns > 0)
    .sort((a, b) => {
      const costDiff = b[1].costUncached - a[1].costUncached;
      if (costDiff !== 0) return costDiff;
      const rawDiff = b[1].rawTok - a[1].rawTok;
      if (rawDiff !== 0) return rawDiff;
      return a[0].localeCompare(b[0]);
    });

  const activeDaysCount = scopedActiveDays.size;
  const hasTurns = scopedCombined.turns > 0;

  // Pace denominator matching History & Billing Audit for billing-cycle aligned views
  let paceDays = 1;
  if (scope === 'cycle') {
    paceDays = an.daysElapsed;
  } else if (scope === 'all') {
    if (an.preCycle.turns === 0) {
      paceDays = an.daysElapsed;
    } else if (sortedDays.length > 0) {
      const earliestDay = sortedDays[sortedDays.length - 1];
      paceDays = diffDaysInclusive(earliestDay, today);
    } else {
      paceDays = an.daysElapsed;
    }
  } else if (scope === '30d') {
    paceDays = 30;
  } else if (scope === '7d') {
    paceDays = 7;
  } else {
    paceDays = 1;
  }
  paceDays = Math.max(paceDays, 1);

  const projUncached = (scopedCombined.costUncached / paceDays) * 30;
  const projCached = (scopedCombined.costCached75 / paceDays) * 30;
  const cycleProjUncached = (an.inCycle.costUncached / an.daysElapsed) * 30;
  const cycleProjCached = (an.inCycle.costCached75 / an.daysElapsed) * 30;

  const lines: string[] = [];

  // 1. Title & Metadata
  lines.push('# AI Studio Usage Report');
  lines.push('');
  lines.push(
    `**Scope:** ${formatScopeLabel(scope, today, settings.billingStart)} | ` +
      `**Generated:** ${generatedStr} | ` +
      `**Plan:** ${plan} (${fmtUsd(planCap.monthlyUsd)}/mo) | ` +
      `**Billing Cycle:** Since ${settings.billingStart} (Day ${an.daysElapsed}/30, ${an.activeCycleDays} active ${an.activeCycleDays === 1 ? 'day' : 'days'}) | ` +
      `**Timezone:** ${tzLabel}`
  );
  lines.push('');

  // 2. Executive Summary
  lines.push('## Executive Summary');
  lines.push('');
  if (!hasTurns) {
    lines.push('No counted turns recorded in this report range.');
    lines.push('');
    lines.push('- **Combined Tokens:** 0 (0 turns · 0 chats · 0 active days)');
    lines.push('- **Estimated API Value:** $0.00 (Uncached) · $0.00 (~75% Cache)');
    lines.push('');
  } else {
    const outThinkTotal = scopedCombined.outTok + scopedCombined.thinkTok;
    const statusExtras: string[] = [];
    if (scopedCombined.safetyBlocks > 0) statusExtras.push(`${fmtInt(scopedCombined.safetyBlocks)} safety`);
    if (scopedCombined.canceledCount > 0) statusExtras.push(`${fmtInt(scopedCombined.canceledCount)} canceled`);
    if (scopedCombined.crashes > 0) statusExtras.push(`${fmtInt(scopedCombined.crashes)} 5xx`);
    const statusSuffix = statusExtras.length > 0 ? ` (${statusExtras.join(', ')})` : '';

    lines.push(
      `- **Combined Tokens:** ${fmtM(scopedCombined.rawTok)} (${fmtInt(scopedCombined.rawTok)}) — ` +
        `Input: ${fmtM(scopedCombined.inTok)} (${formatPct(scopedCombined.inTok, scopedCombined.rawTok)}), ` +
        `Output: ${fmtM(scopedCombined.outTok)} (${formatPct(scopedCombined.outTok, scopedCombined.rawTok)}), ` +
        `Thinking: ${fmtM(scopedCombined.thinkTok)} (${formatPct(scopedCombined.thinkTok, scopedCombined.rawTok)}) ` +
        `[Out + Think: ${fmtM(outThinkTotal)} (${formatPct(outThinkTotal, scopedCombined.rawTok)})]`
    );
    lines.push(
      `- **Activity:** ${fmtInt(scopedCombined.turns)} turns${statusSuffix} · ${fmtInt(scopedCombined.chats.size)} unique chats · ${activeDaysCount} active ${activeDaysCount === 1 ? 'day' : 'days'}`
    );
    lines.push(
      `- **Estimated API Value:** ${fmtUsd(scopedCombined.costUncached)} (Uncached) · ${fmtUsd(scopedCombined.costCached75)} (~75% Cache)`
    );
    lines.push(
      `- **30-Day Projected Pace:** ${fmtUsd(projUncached)}/mo (Uncached) · ${fmtUsd(projCached)}/mo (~75% Cache)`
    );

    if (scope === 'all' && an.preCycle.turns > 0) {
      lines.push(
        `- **Current Billing Cycle (Since ${settings.billingStart}):** ${fmtM(an.inCycle.rawTok)} (${fmtInt(an.inCycle.turns)} turns, ${fmtInt(an.inCycle.chats.size)} chats) · ` +
          `${fmtUsd(an.inCycle.costUncached)} NoC / ${fmtUsd(an.inCycle.costCached75)} 75%C · ` +
          `30d pace: ${fmtUsd(cycleProjUncached)}/mo NoC / ${fmtUsd(cycleProjCached)}/mo 75%C`
      );
    }

    if (planCap.monthlyUsd > 0) {
      const roiNoC = (projUncached / planCap.monthlyUsd).toFixed(1);
      const roi75C = (projCached / planCap.monthlyUsd).toFixed(1);
      lines.push(
        `- **ROI vs Plan (${fmtUsd(planCap.monthlyUsd)}/mo):** ${roiNoC}x (Uncached) · ${roi75C}x (~75% Cache) at 30-day pace`
      );
    }

    if (activeDaysCount > 0) {
      lines.push(
        `- **Average per Active Day:** ${fmtM(scopedCombined.rawTok / activeDaysCount)} tokens · ` +
          `${fmtUsd(scopedCombined.costUncached / activeDaysCount)} (NoC) · ` +
          `${fmtUsd(scopedCombined.costCached75 / activeDaysCount)} (75%C)`
      );
    }
    lines.push(
      `- **Average per Turn:** ${fmtM(scopedCombined.rawTok / scopedCombined.turns)} tokens · ` +
        `${fmtUsd(scopedCombined.costUncached / scopedCombined.turns)} (NoC) · ` +
        `${fmtUsd(scopedCombined.costCached75 / scopedCombined.turns)} (75%C)`
    );

    // Peak usage day (highest tokens & highest cost)
    let peakTokDay = sortedDays[0];
    let peakCostDay = sortedDays[0];
    for (const day of sortedDays) {
      if (scopedDaily[day].rawTok > scopedDaily[peakTokDay].rawTok) {
        peakTokDay = day;
      }
      if (scopedDaily[day].costUncached > scopedDaily[peakCostDay].costUncached) {
        peakCostDay = day;
      }
    }

    if (peakTokDay) {
      const tokB = scopedDaily[peakTokDay];
      const tokWk = weekdayLabelFromDayStr(peakTokDay).name;
      if (peakTokDay === peakCostDay) {
        lines.push(
          `- **Peak Usage Day:** ${peakTokDay} (${tokWk}) — ${fmtM(tokB.rawTok)} tokens, ${fmtInt(tokB.turns)} turns, ${fmtUsd(tokB.costUncached)} NoC / ${fmtUsd(tokB.costCached75)} 75%C`
        );
      } else {
        const costB = scopedDaily[peakCostDay];
        const costWk = weekdayLabelFromDayStr(peakCostDay).name;
        lines.push(
          `- **Peak Usage Days:** Highest Tokens: ${peakTokDay} (${tokWk}) — ${fmtM(tokB.rawTok)} tokens (${fmtInt(tokB.turns)} turns, ${fmtUsd(tokB.costUncached)} NoC) | ` +
            `Highest Cost: ${peakCostDay} (${costWk}) — ${fmtUsd(costB.costUncached)} NoC / ${fmtUsd(costB.costCached75)} 75%C (${fmtM(costB.rawTok)} tokens)`
        );
      }
    }

    if (an.todayCombined.turns > 0) {
      const todayWk = weekdayLabelFromDayStr(today).name;
      lines.push(
        `- **Today's Snapshot (${today} ${todayWk}):** ${fmtM(an.todayCombined.rawTok)} tokens (${fmtInt(an.todayCombined.turns)} turns, ${fmtInt(an.todayCombined.chats.size)} chats) · ` +
          `${fmtUsd(an.todayCombined.costUncached)} NoC / ${fmtUsd(an.todayCombined.costCached75)} 75%C`
      );
    }

    const todayStatusEntries = Object.entries(an.todayQuotaStateByModel)
      .map(([model, qs]) => {
        const text = formatQuotaStatusMd(qs);
        return text ? `${escapeMdCell(model)}: ${text}` : null;
      })
      .filter((x): x is string => x !== null)
      .sort();
    if (todayStatusEntries.length > 0) {
      lines.push(`- **Today's Quota Status:** ${todayStatusEntries.join(' · ')}`);
    }
    lines.push('');
  }

  // 3. Model Breakdown
  if (modelEntries.length > 0) {
    lines.push('## Model Breakdown');
    lines.push('');
    lines.push(
      '| Model | Rate ($/1M In/Out) | Chats | Turns | Share % | Input Tok | Out + Think Tok | API (NoC) | API (75%C) |'
    );
    lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const [model, b] of modelEntries) {
      const [ir, , or] = getModelRates(model, customPricing);
      const rateStr = `$${formatRateCompact(ir)}/$${formatRateCompact(or)}`;
      const shareStr =
        scopedCombined.rawTok > 0
          ? formatPct(b.rawTok, scopedCombined.rawTok)
          : formatPct(b.turns, scopedCombined.turns);
      lines.push(
        `| ${escapeMdCell(model)} | ${rateStr} | ${fmtInt(b.chats.size)} | ${fmtInt(b.turns)} | ${shareStr} | ${fmtInt(b.inTok)} | ${fmtInt(b.outTok + b.thinkTok)} | ${fmtUsd(b.costUncached)} | ${fmtUsd(b.costCached75)} |`
      );
    }
    lines.push('');
  }

  // 4. Learned Quota Caps & Lockouts (included when learned caps or non-ignored lockouts exist)
  const lockoutGroups = new Map<string, { count: number; lastDate: string }>();
  for (const lo of state.lockouts) {
    if (lo.ignored) continue;
    const p = (lo.plan || plan).toUpperCase();
    const m = normalizeModel(lo.model);
    const dayType = lo.isWeekend ? 'wkend' : 'wkday';
    const key = `${p}::${m}::${dayType}`;
    const prev = lockoutGroups.get(key);
    const lastDate = !prev || lo.pstDay > prev.lastDate ? lo.pstDay : prev.lastDate;
    lockoutGroups.set(key, { count: (prev?.count ?? 0) + 1, lastDate });
  }

  const capKeys = new Set<string>();
  for (const [key, lc] of Object.entries(state.learnedCaps)) {
    if (lc && lc.raw > 0) capKeys.add(key);
  }
  for (const key of lockoutGroups.keys()) {
    capKeys.add(key);
  }

  if (capKeys.size > 0) {
    const activePlanUpper = plan.toUpperCase();
    const parsedCapRows = Array.from(capKeys)
      .map((key) => {
        const parts = key.split('::');
        if (parts.length !== 3) return null;
        const [rowPlan, rawModel, dayType] = parts;
        const model = normalizeModel(rawModel);
        const lc = state.learnedCaps[key];
        const loInfo = lockoutGroups.get(key);
        const custom = state.customCaps[`${rowPlan}::${model}`];
        return {
          key,
          rowPlan: rowPlan.toUpperCase(),
          model,
          dayType: dayType === 'wkend' ? 'Weekend' : 'Weekday',
          dayTypeOrder: dayType === 'wkend' ? 1 : 0,
          lc: lc && lc.raw > 0 ? lc : null,
          loInfo: loInfo ?? null,
          custom: custom && custom.raw > 0 ? custom : null,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .sort((a, b) => {
        const aActive = a.rowPlan === activePlanUpper ? 0 : 1;
        const bActive = b.rowPlan === activePlanUpper ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        const mDiff = a.model.localeCompare(b.model);
        if (mDiff !== 0) return mDiff;
        return a.dayTypeOrder - b.dayTypeOrder;
      });

    if (parsedCapRows.length > 0) {
      lines.push('## Learned Quota Caps & Lockouts');
      lines.push('');
      lines.push('| Model | Day Type | Learned Cap | Lockouts / Notes |');
      lines.push('| --- | --- | --- | --- |');
      for (const row of parsedCapRows) {
        const capStr = row.lc
          ? `${fmtM(row.lc.raw)} raw / ${fmtM(row.lc.weighted)} 5x`
          : '—';
        const notes: string[] = [];
        if (row.rowPlan !== activePlanUpper) notes.push(`${row.rowPlan} plan`);
        if (row.loInfo) {
          notes.push(`${row.loInfo.count} ${row.loInfo.count === 1 ? 'lockout' : 'lockouts'}`);
        }
        if (row.lc) {
          notes.push(`n=${row.lc.samples}`);
          if (row.lc.lastDate) notes.push(`last ${row.lc.lastDate}`);
        } else if (row.loInfo) {
          notes.push('0 tracked tokens');
          if (row.loInfo.lastDate) notes.push(`last ${row.loInfo.lastDate}`);
        }
        if (row.custom) {
          notes.push(`custom override ${fmtM(row.custom.raw)} raw / ${fmtM(row.custom.weighted)} 5x`);
        }
        const todayDayTypeOrder = an.reset.isWeekend ? 1 : 0;
        if (row.rowPlan === activePlanUpper && row.dayTypeOrder === todayDayTypeOrder) {
          const todayQs = an.todayQuotaStateByModel[row.model];
          const todayStatusText = todayQs ? formatQuotaStatusMd(todayQs) : null;
          if (todayStatusText) {
            notes.push(`today: ${todayStatusText}`);
          }
        }
        lines.push(
          `| ${escapeMdCell(row.model)} | ${row.dayType} | ${capStr} | ${escapeMdCell(notes.join(' · ') || '—')} |`
        );
      }
      lines.push('');
    }
  }

  // 5. Weekly Rollup (included when scope spans > 1 day)
  if (scope !== 'today' && sortedWeeks.length > 0) {
    lines.push('## Weekly Rollup');
    lines.push('');
    lines.push('| Week | Chats | Turns | Input Tok | Out + Think | API (NoC) | API (75%C) |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const wk of sortedWeeks) {
      const w = scopedWeekly[wk];
      lines.push(
        `| ${wk} | ${fmtInt(w.chats.size)} | ${fmtInt(w.turns)} | ${fmtInt(w.inTok)} | ${fmtInt(w.outTok + w.thinkTok)} | ${fmtUsd(w.costUncached)} | ${fmtUsd(w.costCached75)} |`
      );
    }
    lines.push('');
  }

  // 6. Daily Usage (Pacific Time)
  if (sortedDays.length > 0) {
    lines.push('## Daily Usage (Pacific Time)');
    lines.push('');
    lines.push(
      '| Date (PST) | In Cycle | Chats | Turns | Input Tok | Out Tok | Think Tok | API (NoC) | API (75%C) |'
    );
    lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const day of sortedDays) {
      const d = scopedDaily[day];
      const wk = weekdayLabelFromDayStr(day).name;
      const inCycleMark = day >= settings.billingStart ? 'Yes (*)' : 'No';
      lines.push(
        `| ${day} (${wk}) | ${inCycleMark} | ${fmtInt(d.chats.size)} | ${fmtInt(d.turns)} | ${fmtInt(d.inTok)} | ${fmtInt(d.outTok)} | ${fmtInt(d.thinkTok)} | ${fmtUsd(d.costUncached)} | ${fmtUsd(d.costCached75)} |`
      );
    }
    lines.push('');
  }

  // 7. Metric Notes
  lines.push('## Metric Notes');
  lines.push('');
  lines.push(
    '- **API (NoC):** Estimated equivalent API value at uncached list rates (input + output/thinking).'
  );
  lines.push(
    '- **API (75%C):** Estimated API value assuming ~75% input prompt context caching.'
  );
  lines.push(
    '- **Out + Think:** Combined output and reasoning (thinking) tokens, both billed at the model output rate.'
  );
  lines.push(
    '- **Privacy:** Chat titles, prompt IDs, URLs, and personal identifiers are omitted from this report.'
  );

  const markdown = `${lines.join('\n')}\n`;
  const filename = `ai-studio-usage-report-${today}-${scope}.md`;

  return {
    markdown,
    filename,
    stats: {
      days: activeDaysCount,
      turns: scopedCombined.turns,
      chats: scopedCombined.chats.size,
      chars: markdown.length,
    },
  };
}

/**
 * Generates a strictly PII-free Markdown breakdown for a single Pacific date.
 * Never includes promptId, chatId strings, chat titles, URLs, notes, or personal identifiers.
 */
export function buildDayDrilldownMarkdown(
  state: UsageMeterState,
  dateKeyPST: string,
  now: Date = new Date()
): UsageMarkdownReport {
  const settings = state.settings;
  const plan = settings.plan;
  const planCap = settings.planCaps[plan] || DEFAULT_PLAN_CAPS.ULTRA;
  const customPricing = settings.customPricing;
  const day = buildDayBreakdown(state, dateKeyPST, customPricing);

  const nowParts = getPacificParts(now, settings.timezoneMode);
  const generatedStr = `${nowParts.dayStr} ${pad2(nowParts.hour)}:${pad2(nowParts.minute)}:${pad2(nowParts.second)} PT`;
  const tzLabel =
    settings.timezoneMode === 'fixed_pst'
      ? 'America/Los_Angeles (Fixed UTC-8 / PST)'
      : 'America/Los_Angeles';

  const lines: string[] = [];
  lines.push(`# AI Studio Daily Usage — ${day.dateKey} (${day.dayLabel})`);
  lines.push('');
  lines.push(
    `**Plan:** ${plan} (${fmtUsd(planCap.monthlyUsd)}/mo) | ` +
      `**In Billing Cycle:** ${day.inCycle ? `Yes (Since ${settings.billingStart})` : 'No'} | ` +
      `**Timezone:** ${tzLabel} | ` +
      `**Generated:** ${generatedStr}`
  );
  lines.push('');

  lines.push('## Day Summary');
  lines.push('');
  if (day.totals.turns === 0) {
    lines.push('No counted turns recorded on this date.');
    lines.push('');
    lines.push('- **Combined Tokens:** 0 (0 turns · 0 chats)');
    lines.push('- **Estimated API Value:** $0.00 (Uncached) · $0.00 (~75% Cache)');
    lines.push('');
  } else {
    const outThink = day.totals.outputTokens + day.totals.thinkingTokens;
    const statusExtras: string[] = [];
    if (day.safetyCount > 0) statusExtras.push(`${fmtInt(day.safetyCount)} safety`);
    if (day.canceledCount > 0) statusExtras.push(`${fmtInt(day.canceledCount)} canceled`);
    if (day.error5xxCount > 0) statusExtras.push(`${fmtInt(day.error5xxCount)} 5xx`);
    const statusSuffix = statusExtras.length > 0 ? ` (${statusExtras.join(', ')})` : '';

    lines.push(
      `- **Combined Tokens:** ${fmtM(day.totals.rawTokens)} (${fmtInt(day.totals.rawTokens)}) — ` +
        `Input: ${fmtM(day.totals.inputTokens)} (${formatPct(day.totals.inputTokens, day.totals.rawTokens)}), ` +
        `Output: ${fmtM(day.totals.outputTokens)} (${formatPct(day.totals.outputTokens, day.totals.rawTokens)}), ` +
        `Thinking: ${fmtM(day.totals.thinkingTokens)} (${formatPct(day.totals.thinkingTokens, day.totals.rawTokens)}) ` +
        `[Out + Think: ${fmtM(outThink)} (${formatPct(outThink, day.totals.rawTokens)})]`
    );
    lines.push(
      `- **Activity:** ${fmtInt(day.totals.turns)} turns${statusSuffix} · ${fmtInt(day.totals.chats)} unique chats · Avg ${fmtM(day.avgTokensPerTurn)}/turn` +
        (day.peakHourLabel ? ` · Peak hour: ${day.peakHourLabel}` : '') +
        (day.lockoutCount > 0
          ? ` · ${day.lockoutCount} ${day.lockoutCount === 1 ? 'lockout' : 'lockouts'}`
          : '')
    );
    lines.push(
      `- **Estimated API Value:** ${fmtUsd(day.totals.apiNoCache)} (Uncached) · ${fmtUsd(day.totals.apiCached75)} (~75% Cache)`
    );
    if (day.lockoutCount > 0) {
      const lockedModelsOnDay = Array.from(
        new Set(
          state.lockouts
            .filter((lo) => !lo.ignored && lo.pstDay === day.dateKey)
            .map((lo) => normalizeModel(lo.model))
        )
      ).sort();
      const dayStatusEntries = lockedModelsOnDay
        .map((m) => {
          const text = formatQuotaStatusMd(computeModelQuotaStateForDay(state, m, day.dateKey));
          return text ? `${escapeMdCell(m)}: ${text}` : null;
        })
        .filter((x): x is string => x !== null);
      if (dayStatusEntries.length > 0) {
        lines.push(`- **Quota Status:** ${dayStatusEntries.join(' · ')}`);
      }
    }
    lines.push('');
  }

  if (day.models.length > 0) {
    lines.push('## Per-Model Breakdown');
    lines.push('');
    lines.push(
      '| Model | Rate ($/1M In/Out) | Chats | Turns | Share % | Input Tok | Out + Think Tok | API (NoC) | API (75%C) |'
    );
    lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const m of day.models) {
      const [ir, , or] = getModelRates(m.model, customPricing);
      const rateStr = `$${formatRateCompact(ir)}/$${formatRateCompact(or)}`;
      lines.push(
        `| ${escapeMdCell(m.model)} | ${rateStr} | ${fmtInt(m.chats)} | ${fmtInt(m.turns)} | ${m.sharePct.toFixed(1)}% | ${fmtInt(m.inputTokens)} | ${fmtInt(m.outputTokens + m.thinkingTokens)} | ${fmtUsd(m.apiNoCache)} | ${fmtUsd(m.apiCached75)} |`
      );
    }
    lines.push('');
  }

  lines.push(
    '_Privacy: Chat titles, prompt IDs, URLs, and personal identifiers are omitted from this report._'
  );

  const markdown = `${lines.join('\n')}\n`;
  return {
    markdown,
    filename: `ai-studio-usage-day-${day.dateKey}.md`,
    stats: {
      days: day.totals.turns > 0 ? 1 : 0,
      turns: day.totals.turns,
      chats: day.totals.chats,
      chars: markdown.length,
    },
  };
}

/**
 * Generates a strictly PII-free Markdown breakdown for a single ISO week.
 * Never includes promptId, chatId strings, chat titles, URLs, notes, or personal identifiers.
 */
export function buildWeekDrilldownMarkdown(
  state: UsageMeterState,
  weekKey: string,
  now: Date = new Date()
): UsageMarkdownReport {
  const settings = state.settings;
  const plan = settings.plan;
  const planCap = settings.planCaps[plan] || DEFAULT_PLAN_CAPS.ULTRA;
  const customPricing = settings.customPricing;
  const wk = buildWeekBreakdown(state, weekKey, customPricing);

  const nowParts = getPacificParts(now, settings.timezoneMode);
  const generatedStr = `${nowParts.dayStr} ${pad2(nowParts.hour)}:${pad2(nowParts.minute)}:${pad2(nowParts.second)} PT`;
  const tzLabel =
    settings.timezoneMode === 'fixed_pst'
      ? 'America/Los_Angeles (Fixed UTC-8 / PST)'
      : 'America/Los_Angeles';

  const lines: string[] = [];
  lines.push(`# AI Studio Weekly Usage — ${wk.weekKey}`);
  lines.push('');
  lines.push(
    `**Plan:** ${plan} (${fmtUsd(planCap.monthlyUsd)}/mo) | ` +
      `**Active Days:** ${wk.activeDays} | ` +
      `**Timezone:** ${tzLabel} | ` +
      `**Generated:** ${generatedStr}`
  );
  lines.push('');

  lines.push('## Week Summary');
  lines.push('');
  if (wk.totals.turns === 0) {
    lines.push('No counted turns recorded in this ISO week.');
    lines.push('');
    lines.push('- **Combined Tokens:** 0 (0 turns · 0 chats · 0 active days)');
    lines.push('- **Estimated API Value:** $0.00 (Uncached) · $0.00 (~75% Cache)');
    lines.push('');
  } else {
    const outThink = wk.totals.outputTokens + wk.totals.thinkingTokens;
    const statusExtras: string[] = [];
    if (wk.safetyCount > 0) statusExtras.push(`${fmtInt(wk.safetyCount)} safety`);
    if (wk.canceledCount > 0) statusExtras.push(`${fmtInt(wk.canceledCount)} canceled`);
    if (wk.error5xxCount > 0) statusExtras.push(`${fmtInt(wk.error5xxCount)} 5xx`);
    const statusSuffix = statusExtras.length > 0 ? ` (${statusExtras.join(', ')})` : '';

    lines.push(
      `- **Combined Tokens:** ${fmtM(wk.totals.rawTokens)} (${fmtInt(wk.totals.rawTokens)}) — ` +
        `Input: ${fmtM(wk.totals.inputTokens)} (${formatPct(wk.totals.inputTokens, wk.totals.rawTokens)}), ` +
        `Output: ${fmtM(wk.totals.outputTokens)} (${formatPct(wk.totals.outputTokens, wk.totals.rawTokens)}), ` +
        `Thinking: ${fmtM(wk.totals.thinkingTokens)} (${formatPct(wk.totals.thinkingTokens, wk.totals.rawTokens)}) ` +
        `[Out + Think: ${fmtM(outThink)} (${formatPct(outThink, wk.totals.rawTokens)})]`
    );
    lines.push(
      `- **Activity:** ${fmtInt(wk.totals.turns)} turns${statusSuffix} · ${fmtInt(wk.totals.chats)} unique chats · ${wk.activeDays} active ${wk.activeDays === 1 ? 'day' : 'days'}` +
        (wk.lockoutCount > 0
          ? ` · ${wk.lockoutCount} ${wk.lockoutCount === 1 ? 'lockout' : 'lockouts'}`
          : '')
    );
    lines.push(
      `- **Estimated API Value:** ${fmtUsd(wk.totals.apiNoCache)} (Uncached) · ${fmtUsd(wk.totals.apiCached75)} (~75% Cache)`
    );
    if (wk.activeDays > 0) {
      lines.push(
        `- **Average per Active Day:** ${fmtM(wk.avgTokensPerActiveDay)} tokens · ${fmtUsd(wk.avgCostPerActiveDay)} (NoC) · ${wk.avgTurnsPerActiveDay.toFixed(1)} turns/day`
      );
    }
    if (wk.peakDay) {
      lines.push(
        `- **Peak Day:** ${wk.peakDay.dateKey} (${wk.peakDay.dayLabel}) — ${fmtM(wk.peakDay.rawTokens)} tokens (${fmtInt(wk.peakDay.turns)} turns, ${fmtUsd(wk.peakDay.apiNoCache)} NoC)`
      );
    }
    lines.push('');
  }

  if (wk.models.length > 0) {
    lines.push('## Per-Model Breakdown');
    lines.push('');
    lines.push(
      '| Model | Rate ($/1M In/Out) | Chats | Turns | Share % | Input Tok | Out + Think Tok | API (NoC) | API (75%C) |'
    );
    lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const m of wk.models) {
      const [ir, , or] = getModelRates(m.model, customPricing);
      const rateStr = `$${formatRateCompact(ir)}/$${formatRateCompact(or)}`;
      lines.push(
        `| ${escapeMdCell(m.model)} | ${rateStr} | ${fmtInt(m.chats)} | ${fmtInt(m.turns)} | ${m.sharePct.toFixed(1)}% | ${fmtInt(m.inputTokens)} | ${fmtInt(m.outputTokens + m.thinkingTokens)} | ${fmtUsd(m.apiNoCache)} | ${fmtUsd(m.apiCached75)} |`
      );
    }
    lines.push('');
  }

  if (wk.days.length > 0) {
    lines.push('## Daily Breakdown');
    lines.push('');
    lines.push('| Date (PST) | Chats | Turns | Share % | Raw Tok | API (NoC) | API (75%C) |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const d of wk.days) {
      lines.push(
        `| ${d.dateKey} (${d.dayLabel}) | ${fmtInt(d.chats)} | ${fmtInt(d.turns)} | ${d.sharePct.toFixed(1)}% | ${fmtInt(d.rawTokens)} | ${fmtUsd(d.apiNoCache)} | ${fmtUsd(d.apiCached75)} |`
      );
    }
    lines.push('');
  }

  lines.push(
    '_Privacy: Chat titles, prompt IDs, URLs, and personal identifiers are omitted from this report._'
  );

  const markdown = `${lines.join('\n')}\n`;
  return {
    markdown,
    filename: `ai-studio-usage-week-${wk.weekKey}.md`,
    stats: {
      days: wk.activeDays,
      turns: wk.totals.turns,
      chats: wk.totals.chats,
      chars: markdown.length,
    },
  };
}

export function buildScopedDrilldownMarkdown(
  input: ScopedDrilldownReportInput
): UsageMarkdownReport {
  if (input.kind === 'day') {
    return buildDayDrilldownMarkdown(input.state, input.dateKey, input.now);
  }
  return buildWeekDrilldownMarkdown(input.state, input.weekKey, input.now);
}
