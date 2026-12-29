import { addTurnToBucket, newBucket, turnCountsTowardQuota } from './analytics';
import { normalizeModel } from './pricing';
import { getIsoWeek, getPacificParts, weekdayLabelFromDayStr } from './timezone';
import type { ModelPricingRate, TurnRecord, UsageBucket, UsageMeterState } from './types';

export interface DrilldownTotals {
  turns: number;
  chats: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  rawTokens: number;
  w5Tokens: number;
  apiNoCache: number;
  apiCached75: number;
}

export interface DrilldownModelRow {
  model: string;
  turns: number;
  chats: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  rawTokens: number;
  sharePct: number;
  apiNoCache: number;
  apiCached75: number;
}

export interface DrilldownDaySummaryRow {
  dateKey: string;
  dayLabel: string;
  chats: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  rawTokens: number;
  apiNoCache: number;
  apiCached75: number;
  sharePct: number;
}

export interface DayBreakdown {
  dateKey: string;
  dayLabel: string;
  inCycle: boolean;
  totals: DrilldownTotals;
  models: DrilldownModelRow[];
  lockoutCount: number;
  canceledCount: number;
  safetyCount: number;
  error5xxCount: number;
  peakHour: number | null;
  peakHourLabel: string | null;
  avgTokensPerTurn: number;
  turns: TurnRecord[];
}

export interface WeekBreakdown {
  weekKey: string;
  totals: DrilldownTotals;
  models: DrilldownModelRow[];
  days: DrilldownDaySummaryRow[];
  activeDays: number;
  avgTokensPerActiveDay: number;
  avgCostPerActiveDay: number;
  avgTurnsPerActiveDay: number;
  peakDay: DrilldownDaySummaryRow | null;
  lockoutCount: number;
  canceledCount: number;
  safetyCount: number;
  error5xxCount: number;
}

export interface ModelBreakdown {
  model: string;
  totals: DrilldownTotals;
  days: DrilldownDaySummaryRow[];
  activeDays: number;
  avgTokensPerTurn: number;
  lockoutCount: number;
  canceledCount: number;
  safetyCount: number;
  error5xxCount: number;
  turns: TurnRecord[];
}

function bucketToTotals(b: UsageBucket): DrilldownTotals {
  return {
    turns: b.turns,
    chats: b.chats.size,
    inputTokens: b.inTok,
    outputTokens: b.outTok,
    thinkingTokens: b.thinkTok,
    rawTokens: b.rawTok,
    w5Tokens: b.w5Tok,
    apiNoCache: b.costUncached,
    apiCached75: b.costCached75,
  };
}

function computeSharePct(
  partRaw: number,
  totalRaw: number,
  partTurns: number,
  totalTurns: number
): number {
  if (totalRaw > 0) return (partRaw / totalRaw) * 100;
  if (totalTurns > 0) return (partTurns / totalTurns) * 100;
  return 0;
}

function buildSortedModelRows(
  byModel: Record<string, UsageBucket>,
  parentBucket: UsageBucket
): DrilldownModelRow[] {
  return Object.entries(byModel)
    .filter(([, b]) => b.turns > 0)
    .map(([model, b]) => ({
      model,
      turns: b.turns,
      chats: b.chats.size,
      inputTokens: b.inTok,
      outputTokens: b.outTok,
      thinkingTokens: b.thinkTok,
      rawTokens: b.rawTok,
      sharePct: computeSharePct(b.rawTok, parentBucket.rawTok, b.turns, parentBucket.turns),
      apiNoCache: b.costUncached,
      apiCached75: b.costCached75,
    }))
    .sort((a, b) => {
      const rawDiff = b.rawTokens - a.rawTokens;
      if (rawDiff !== 0) return rawDiff;
      const turnDiff = b.turns - a.turns;
      if (turnDiff !== 0) return turnDiff;
      return a.model.localeCompare(b.model);
    });
}

function buildSortedDayRows(
  byDay: Record<string, UsageBucket>,
  parentBucket: UsageBucket
): DrilldownDaySummaryRow[] {
  return Object.entries(byDay)
    .filter(([, b]) => b.turns > 0)
    .map(([dateKey, b]) => ({
      dateKey,
      dayLabel: weekdayLabelFromDayStr(dateKey).name,
      chats: b.chats.size,
      turns: b.turns,
      inputTokens: b.inTok,
      outputTokens: b.outTok,
      thinkingTokens: b.thinkTok,
      rawTokens: b.rawTok,
      apiNoCache: b.costUncached,
      apiCached75: b.costCached75,
      sharePct: computeSharePct(b.rawTok, parentBucket.rawTok, b.turns, parentBucket.turns),
    }))
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));
}

export function formatHourPstLabel(hour24: number): string {
  const normalized = ((Math.floor(hour24) % 24) + 24) % 24;
  const suffix = normalized >= 12 ? 'PM' : 'AM';
  const hour12 = normalized % 12 === 0 ? 12 : normalized % 12;
  return `${hour12} ${suffix} PST`;
}

function resolveTurnDayKey(turn: TurnRecord, state: UsageMeterState): string {
  return turn.pstDay || getPacificParts(turn.ts, state.settings.timezoneMode).dayStr;
}

export function buildDayBreakdown(
  state: UsageMeterState,
  dateKeyPST: string,
  pricing?: Record<string, ModelPricingRate>
): DayBreakdown {
  const effectivePricing = pricing ?? state.settings.customPricing;
  const settings = state.settings;
  const dayBucket = newBucket();
  const byModel: Record<string, UsageBucket> = {};
  const matchedTurns: TurnRecord[] = [];
  const countedTurnsWithTs: TurnRecord[] = [];
  const allTurnsWithTs: TurnRecord[] = [];

  for (const t of state.turns) {
    if (resolveTurnDayKey(t, state) !== dateKeyPST) continue;
    matchedTurns.push(t);

    const counts = turnCountsTowardQuota(t, settings);
    const model = normalizeModel(t.model);
    if (!byModel[model]) byModel[model] = newBucket();

    addTurnToBucket(dayBucket, t, counts, effectivePricing);
    addTurnToBucket(byModel[model], t, counts, effectivePricing);

    if (Number.isFinite(t.ts) && t.ts > 0) {
      allTurnsWithTs.push(t);
      if (counts) countedTurnsWithTs.push(t);
    }
  }

  let peakHour: number | null = null;
  let peakHourLabel: string | null = null;
  const peakPool = countedTurnsWithTs.length > 0 ? countedTurnsWithTs : allTurnsWithTs;
  if (peakPool.length > 0) {
    const byHour = new Map<number, { rawTok: number; turns: number }>();
    for (const t of peakPool) {
      const hr = getPacificParts(t.ts, settings.timezoneMode).hour;
      const raw = (t.inTok || 0) + (t.outTok || 0) + (t.thinkTok || 0);
      const prev = byHour.get(hr) ?? { rawTok: 0, turns: 0 };
      prev.rawTok += raw;
      prev.turns += 1;
      byHour.set(hr, prev);
    }

    let bestHour = -1;
    let bestRaw = -1;
    let bestTurns = -1;
    for (const [hr, stat] of byHour.entries()) {
      if (
        bestHour === -1 ||
        stat.rawTok > bestRaw ||
        (stat.rawTok === bestRaw && stat.turns > bestTurns) ||
        (stat.rawTok === bestRaw && stat.turns === bestTurns && hr < bestHour)
      ) {
        bestHour = hr;
        bestRaw = stat.rawTok;
        bestTurns = stat.turns;
      }
    }
    if (bestHour >= 0) {
      peakHour = bestHour;
      peakHourLabel = formatHourPstLabel(bestHour);
    }
  }

  let lockoutCount = 0;
  for (const lo of state.lockouts) {
    if (!lo.ignored && lo.pstDay === dateKeyPST) lockoutCount += 1;
  }

  const totals = bucketToTotals(dayBucket);
  const sortedTurns = matchedTurns.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));

  return {
    dateKey: dateKeyPST,
    dayLabel: weekdayLabelFromDayStr(dateKeyPST).name,
    inCycle: dateKeyPST >= settings.billingStart,
    totals,
    models: buildSortedModelRows(byModel, dayBucket),
    lockoutCount,
    canceledCount: dayBucket.canceledCount,
    safetyCount: dayBucket.safetyBlocks,
    error5xxCount: dayBucket.crashes,
    peakHour,
    peakHourLabel,
    avgTokensPerTurn: totals.turns > 0 ? Math.round(totals.rawTokens / totals.turns) : 0,
    turns: sortedTurns,
  };
}

export function buildWeekBreakdown(
  state: UsageMeterState,
  weekKey: string,
  pricing?: Record<string, ModelPricingRate>
): WeekBreakdown {
  const effectivePricing = pricing ?? state.settings.customPricing;
  const settings = state.settings;
  const weekBucket = newBucket();
  const byModel: Record<string, UsageBucket> = {};
  const byDay: Record<string, UsageBucket> = {};

  for (const t of state.turns) {
    const day = resolveTurnDayKey(t, state);
    if (getIsoWeek(day) !== weekKey) continue;

    const counts = turnCountsTowardQuota(t, settings);
    const model = normalizeModel(t.model);
    if (!byModel[model]) byModel[model] = newBucket();
    if (!byDay[day]) byDay[day] = newBucket();

    addTurnToBucket(weekBucket, t, counts, effectivePricing);
    addTurnToBucket(byModel[model], t, counts, effectivePricing);
    addTurnToBucket(byDay[day], t, counts, effectivePricing);
  }

  let lockoutCount = 0;
  for (const lo of state.lockouts) {
    if (!lo.ignored && getIsoWeek(lo.pstDay) === weekKey) lockoutCount += 1;
  }

  const totals = bucketToTotals(weekBucket);
  const days = buildSortedDayRows(byDay, weekBucket);
  const activeDays = days.length;

  let peakDay: DrilldownDaySummaryRow | null = null;
  for (const d of days) {
    if (
      !peakDay ||
      d.rawTokens > peakDay.rawTokens ||
      (d.rawTokens === peakDay.rawTokens && d.apiNoCache > peakDay.apiNoCache) ||
      (d.rawTokens === peakDay.rawTokens &&
        d.apiNoCache === peakDay.apiNoCache &&
        d.turns > peakDay.turns) ||
      (d.rawTokens === peakDay.rawTokens &&
        d.apiNoCache === peakDay.apiNoCache &&
        d.turns === peakDay.turns &&
        d.dateKey > peakDay.dateKey)
    ) {
      peakDay = d;
    }
  }

  return {
    weekKey,
    totals,
    models: buildSortedModelRows(byModel, weekBucket),
    days,
    activeDays,
    avgTokensPerActiveDay: activeDays > 0 ? Math.round(totals.rawTokens / activeDays) : 0,
    avgCostPerActiveDay: activeDays > 0 ? totals.apiNoCache / activeDays : 0,
    avgTurnsPerActiveDay: activeDays > 0 ? totals.turns / activeDays : 0,
    peakDay,
    lockoutCount,
    canceledCount: weekBucket.canceledCount,
    safetyCount: weekBucket.safetyBlocks,
    error5xxCount: weekBucket.crashes,
  };
}

export function buildModelBreakdown(
  state: UsageMeterState,
  modelId: string,
  pricing?: Record<string, ModelPricingRate>
): ModelBreakdown {
  const effectivePricing = pricing ?? state.settings.customPricing;
  const settings = state.settings;
  const targetModel = normalizeModel(modelId);
  const modelBucket = newBucket();
  const byDay: Record<string, UsageBucket> = {};
  const matchedTurns: TurnRecord[] = [];

  for (const t of state.turns) {
    if (normalizeModel(t.model) !== targetModel) continue;
    matchedTurns.push(t);

    const day = resolveTurnDayKey(t, state);
    const counts = turnCountsTowardQuota(t, settings);
    if (!byDay[day]) byDay[day] = newBucket();

    addTurnToBucket(modelBucket, t, counts, effectivePricing);
    addTurnToBucket(byDay[day], t, counts, effectivePricing);
  }

  let lockoutCount = 0;
  for (const lo of state.lockouts) {
    if (!lo.ignored && normalizeModel(lo.model) === targetModel) lockoutCount += 1;
  }

  const totals = bucketToTotals(modelBucket);
  const days = buildSortedDayRows(byDay, modelBucket);
  const sortedTurns = matchedTurns.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));

  return {
    model: targetModel,
    totals,
    days,
    activeDays: days.length,
    avgTokensPerTurn: totals.turns > 0 ? Math.round(totals.rawTokens / totals.turns) : 0,
    lockoutCount,
    canceledCount: modelBucket.canceledCount,
    safetyCount: modelBucket.safetyBlocks,
    error5xxCount: modelBucket.crashes,
    turns: sortedTurns,
  };
}
