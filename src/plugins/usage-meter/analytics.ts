import { computeCosts, DEFAULT_PLAN_CAPS, normalizeModel } from './pricing';
import { fmtM, getIsoWeek, getPacificParts, getResetCountdown } from './timezone';
import type {
  AnalyticsSnapshot,
  LearnedCapEntry,
  LockoutRecord,
  ModelLockStatus,
  ModelPricingRate,
  ModelQuotaState,
  PlanTier,
  ResolvedCap,
  TurnRecord,
  UsageBucket,
  UsageMeterSettings,
  UsageMeterState,
} from './types';

export const RESUMED_AFTER_QUOTA_TOOLTIP =
  'A turn succeeded after hitting quota today — Google may be throttling or rolling capacity rather than enforcing a hard daily lock.';

export function newBucket(): UsageBucket {
  return {
    chats: new Set<string>(),
    turns: 0,
    safetyBlocks: 0,
    crashes: 0,
    canceledCount: 0,
    inTok: 0,
    outTok: 0,
    thinkTok: 0,
    rawTok: 0,
    w5Tok: 0,
    costUncached: 0,
    costCached75: 0,
  };
}

export function turnCountsTowardQuota(turn: TurnRecord, settings: UsageMeterSettings): boolean {
  if (turn.status === 'rate_limited') return false;
  if (turn.status === 'safety_block') return Boolean(settings.countSafetyBlocks);
  if (turn.status === 'crash_5xx') return Boolean(settings.countCrashes5xx);
  return true;
}

export function resolveCapForModel(
  state: UsageMeterState,
  plan: string,
  model: string,
  isWeekend: boolean
): ResolvedCap {
  const p = (plan || state.settings.plan || 'ULTRA').toUpperCase() as PlanTier;
  const m = normalizeModel(model);
  const customKey = `${p}::${m}`;

  if (state.customCaps[customKey] && state.customCaps[customKey].raw > 0) {
    return {
      raw: state.customCaps[customKey].raw,
      weighted:
        state.customCaps[customKey].weighted ||
        Math.round(state.customCaps[customKey].raw * 1.2),
      source: 'Custom',
    };
  }

  const dayType = isWeekend ? 'wkend' : 'wkday';
  const exactKey = `${p}::${m}::${dayType}`;
  const otherKey = `${p}::${m}::${isWeekend ? 'wkday' : 'wkend'}`;

  if (state.learnedCaps[exactKey] && state.learnedCaps[exactKey].raw > 0) {
    const lc = state.learnedCaps[exactKey];
    return {
      raw: lc.raw,
      weighted: lc.weighted,
      source: `Learned (${isWeekend ? 'Wkend' : 'Wkday'} • n=${lc.samples || 1})`,
    };
  }

  if (state.learnedCaps[otherKey] && state.learnedCaps[otherKey].raw > 0) {
    const lc = state.learnedCaps[otherKey];
    return {
      raw: lc.raw,
      weighted: lc.weighted,
      source: `Learned (${isWeekend ? 'Wkday' : 'Wkend'} fallback)`,
    };
  }

  const planCap = state.settings.planCaps[p] || DEFAULT_PLAN_CAPS.ULTRA;
  return {
    raw: planCap.raw,
    weighted: planCap.weighted,
    source: `${p} Baseline`,
  };
}

export function isQuotaTurn(turn: TurnRecord): boolean {
  if (turn.status !== 'rate_limited') return false;
  const note = (turn.note || '').trim().toLowerCase();
  return note === '' || note === 'quota' || note.includes('quota') || note.includes('daily');
}

export function computeModelQuotaStateForDay(
  state: UsageMeterState,
  model: string,
  dayStr: string
): ModelQuotaState {
  const settings = state.settings;
  const targetModel = normalizeModel(model);

  const activeLockouts = state.lockouts
    .filter(
      (lo) => !lo.ignored && lo.pstDay === dayStr && normalizeModel(lo.model) === targetModel
    )
    .sort((a, b) => (a.ts || 0) - (b.ts || 0) || (a.rawTok || 0) - (b.rawTok || 0));

  const dayTurns = state.turns
    .map((turn, index) => ({ turn, index }))
    .filter(({ turn }) => {
      const day = turn.pstDay || getPacificParts(turn.ts, settings.timezoneMode).dayStr;
      return day === dayStr && normalizeModel(turn.model) === targetModel;
    })
    .sort((a, b) => (a.turn.ts || 0) - (b.turn.ts || 0) || a.index - b.index);

  let runningRaw = 0;
  const quotaTurnEvents: Array<{ ts: number; rawAtHit: number; index: number }> = [];
  for (const { turn, index } of dayTurns) {
    if (turnCountsTowardQuota(turn, settings)) {
      runningRaw += (turn.inTok || 0) + (turn.outTok || 0) + (turn.thinkTok || 0);
    }
    if (isQuotaTurn(turn)) {
      quotaTurnEvents.push({ ts: turn.ts || 0, rawAtHit: runningRaw, index });
    }
  }

  const firstQuotaTurn = quotaTurnEvents[0];
  const lastQuotaTurn = quotaTurnEvents[quotaTurnEvents.length - 1];

  if (activeLockouts.length === 0) {
    return {
      status: 'ok',
      quotaHitsToday: quotaTurnEvents.length,
      ...(firstQuotaTurn
        ? { firstQuotaAt: firstQuotaTurn.ts, firstQuotaRaw: firstQuotaTurn.rawAtHit }
        : {}),
      ...(lastQuotaTurn ? { lastQuotaRaw: lastQuotaTurn.rawAtHit } : {}),
      postLockOkCount: 0,
    };
  }

  const latestLockout = activeLockouts[activeLockouts.length - 1];
  const nonManualLockouts = activeLockouts.filter(
    (lo) => lo.triggerSource !== 'manual' || (lo.quotaHitCount ?? 0) > 0
  );
  const lockoutQuotaHits =
    nonManualLockouts.length === 0
      ? 0
      : nonManualLockouts.length === 1
        ? (nonManualLockouts[0].quotaHitCount ?? 1)
        : nonManualLockouts.reduce((sum, lo) => sum + (lo.quotaHitCount ?? 1), 0);

  const quotaHitsToday = Math.max(quotaTurnEvents.length, lockoutQuotaHits);

  let firstQuotaAt: number | undefined;
  let firstQuotaRaw: number | undefined;
  let lastQuotaRaw: number | undefined;

  if (quotaHitsToday > 0) {
    const earliestNonManual = nonManualLockouts[0];
    const earliestLoAt = earliestNonManual
      ? (earliestNonManual.firstQuotaAt ?? earliestNonManual.ts)
      : undefined;
    const earliestLoRaw = earliestNonManual
      ? (earliestNonManual.firstQuotaRaw ?? earliestNonManual.rawTok)
      : undefined;

    if (firstQuotaTurn && earliestNonManual && earliestLoAt !== undefined) {
      if (earliestLoAt < firstQuotaTurn.ts - 5_000) {
        firstQuotaAt = earliestLoAt;
        firstQuotaRaw = earliestLoRaw;
      } else {
        firstQuotaAt = firstQuotaTurn.ts;
        firstQuotaRaw =
          firstQuotaTurn.rawAtHit > 0 ? firstQuotaTurn.rawAtHit : (earliestLoRaw ?? 0);
      }
    } else if (firstQuotaTurn) {
      firstQuotaAt = firstQuotaTurn.ts;
      firstQuotaRaw = firstQuotaTurn.rawAtHit;
    } else if (earliestNonManual) {
      firstQuotaAt = earliestLoAt;
      firstQuotaRaw = earliestLoRaw;
    }

    const latestNonManual = nonManualLockouts[nonManualLockouts.length - 1];
    const latestNonManualDirect =
      latestNonManual && latestNonManual.triggerSource !== 'manual'
        ? latestNonManual
        : undefined;

    if (lastQuotaTurn && latestNonManualDirect) {
      if ((latestNonManualDirect.ts || 0) > lastQuotaTurn.ts + 5_000) {
        lastQuotaRaw = latestNonManualDirect.rawTok;
      } else {
        lastQuotaRaw =
          lastQuotaTurn.rawAtHit > 0
            ? lastQuotaTurn.rawAtHit
            : latestNonManualDirect.rawTok;
      }
    } else if (lastQuotaTurn) {
      lastQuotaRaw = lastQuotaTurn.rawAtHit;
    } else if (latestNonManualDirect) {
      lastQuotaRaw = latestNonManualDirect.rawTok;
    } else if (latestNonManual) {
      lastQuotaRaw = latestNonManual.firstQuotaRaw ?? latestNonManual.rawTok;
    }
  }

  const lastLockoutTs = latestLockout.ts || 0;
  const lastLockFromQuotaTurn = Boolean(lastQuotaTurn && lastQuotaTurn.ts >= lastLockoutTs);
  const lastLockAt = lastQuotaTurn ? Math.max(lastLockoutTs, lastQuotaTurn.ts) : lastLockoutTs;

  let postLockOkCount = 0;
  for (const { turn, index } of dayTurns) {
    if (turn.status !== 'ok') continue;
    const ts = turn.ts || 0;
    if (ts > lastLockAt) {
      postLockOkCount++;
    } else if (
      lastLockFromQuotaTurn &&
      lastQuotaTurn &&
      ts === lastLockAt &&
      index > lastQuotaTurn.index
    ) {
      postLockOkCount++;
    }
  }

  const status: ModelLockStatus = postLockOkCount > 0 ? 'resumed' : 'locked';

  return {
    status,
    quotaHitsToday,
    ...(firstQuotaAt !== undefined ? { firstQuotaAt } : {}),
    ...(firstQuotaRaw !== undefined ? { firstQuotaRaw } : {}),
    lastLockAt,
    ...(lastQuotaRaw !== undefined ? { lastQuotaRaw } : {}),
    postLockOkCount,
  };
}

export function computeModelQuotaState(
  state: UsageMeterState,
  model: string,
  now: Date = new Date()
): ModelQuotaState {
  const today = getResetCountdown(state.settings.timezoneMode, now).todayStr;
  return computeModelQuotaStateForDay(state, model, today);
}

export function formatResumedCardSubtitle(quota: ModelQuotaState, currentRawTok: number): string {
  const okPart = `+${quota.postLockOkCount} ok since`;
  const nowPart = `Now ${fmtM(currentRawTok)} raw`;

  if (quota.quotaHitsToday >= 2) {
    const first = quota.firstQuotaRaw;
    const last = quota.lastQuotaRaw;
    let range = '';
    if (first !== undefined && last !== undefined) {
      const fStr = fmtM(first);
      const lStr = fmtM(last);
      range = fStr !== lStr ? ` (${fStr} → ${lStr})` : ` (${lStr})`;
    }
    return `Hit quota ${quota.quotaHitsToday}× today${range} • ${okPart} • ${nowPart}`;
  }

  if (quota.quotaHitsToday === 1) {
    const hitRaw = quota.lastQuotaRaw ?? quota.firstQuotaRaw;
    const hitPart = hitRaw !== undefined ? `Hit quota at ${fmtM(hitRaw)}` : 'Hit quota today';
    return `${hitPart} • ${okPart} • ${nowPart}`;
  }

  return currentRawTok > 0
    ? `Manual lock • ${okPart} • ${nowPart}`
    : `Manual lock • ${okPart}`;
}

export function formatResumedHudSubtitle(quota: ModelQuotaState): string {
  const okPart = `+${quota.postLockOkCount} ok since`;
  if (quota.quotaHitsToday >= 2) {
    return `Quota ×${quota.quotaHitsToday} • ${okPart}`;
  }
  if (quota.quotaHitsToday === 1) {
    return `Quota hit • ${okPart}`;
  }
  return `Manual lock • ${okPart}`;
}

export interface ModelMeterDisplay {
  used: number;
  limit: number;
  rawPct: number;
  w5Pct: number;
  displayPct: number;
  barWidthPct: number;
  remRaw: number;
  remW5: number;
  isLocked: boolean;
  status: ModelLockStatus;
}

export function computeModelMeterDisplay(
  bucket: UsageBucket,
  cap: ResolvedCap,
  primaryMetric: 'raw' | 'w5',
  lockStatus: ModelLockStatus | boolean
): ModelMeterDisplay {
  const status: ModelLockStatus =
    typeof lockStatus === 'boolean' ? (lockStatus ? 'locked' : 'ok') : lockStatus;
  const isLocked = status === 'locked';
  const isResumed = status === 'resumed';
  const useW5 = primaryMetric === 'w5';
  const used = useW5 ? bucket.w5Tok : bucket.rawTok;
  const limit = useW5 ? cap.weighted : cap.raw;
  const rawPct = cap.raw > 0 ? (bucket.rawTok / cap.raw) * 100 : 0;
  const w5Pct = cap.weighted > 0 ? (bucket.w5Tok / cap.weighted) * 100 : 0;
  const rawDisplayPct = limit > 0 ? (used / limit) * 100 : 0;
  const displayPct = isLocked ? 100 : rawDisplayPct;
  const barWidthPct = isLocked || isResumed ? 100 : Math.min(rawDisplayPct, 100);
  const remRaw = isLocked ? 0 : Math.max(cap.raw - bucket.rawTok, 0);
  const remW5 = isLocked ? 0 : Math.max(cap.weighted - bucket.w5Tok, 0);

  return {
    used,
    limit,
    rawPct,
    w5Pct,
    displayPct,
    barWidthPct,
    remRaw,
    remW5,
    isLocked,
    status,
  };
}

export function upsertSameDayLockout(
  state: UsageMeterState,
  lockout: LockoutRecord
): { replaced: LockoutRecord[] } {
  const targetModel = normalizeModel(lockout.model);
  const replaced: LockoutRecord[] = [];
  let insertIndex = -1;
  const next: LockoutRecord[] = [];

  for (let i = 0; i < state.lockouts.length; i++) {
    const existing = state.lockouts[i];
    if (
      !existing.ignored &&
      existing.pstDay === lockout.pstDay &&
      normalizeModel(existing.model) === targetModel
    ) {
      replaced.push(existing);
      if (insertIndex === -1) {
        insertIndex = next.length;
        next.push(lockout);
      }
      continue;
    }
    next.push(existing);
  }

  const prevNonManual = replaced
    .filter((lo) => lo.triggerSource !== 'manual' || (lo.quotaHitCount ?? 0) > 0)
    .sort((a, b) => (a.firstQuotaAt ?? a.ts ?? 0) - (b.firstQuotaAt ?? b.ts ?? 0));

  if (lockout.triggerSource !== 'manual') {
    if (prevNonManual.length > 0) {
      const earliest = prevNonManual[0];
      const prevCount = prevNonManual.reduce(
        (sum, lo) => sum + (lo.triggerSource !== 'manual' ? (lo.quotaHitCount ?? 1) : (lo.quotaHitCount ?? 0)),
        0
      );
      lockout.firstQuotaAt = earliest.firstQuotaAt ?? earliest.ts;
      lockout.firstQuotaRaw = earliest.firstQuotaRaw ?? earliest.rawTok;
      lockout.quotaHitCount = Math.max(prevCount, 1) + 1;
    } else {
      lockout.firstQuotaAt = lockout.firstQuotaAt ?? lockout.ts;
      lockout.firstQuotaRaw = lockout.firstQuotaRaw ?? lockout.rawTok;
      lockout.quotaHitCount = lockout.quotaHitCount ?? 1;
    }
  } else if (prevNonManual.length > 0) {
    const earliest = prevNonManual[0];
    const prevCount = prevNonManual.reduce(
      (sum, lo) => sum + (lo.triggerSource !== 'manual' ? (lo.quotaHitCount ?? 1) : (lo.quotaHitCount ?? 0)),
      0
    );
    lockout.firstQuotaAt = earliest.firstQuotaAt ?? earliest.ts;
    lockout.firstQuotaRaw = earliest.firstQuotaRaw ?? earliest.rawTok;
    lockout.quotaHitCount = prevCount;
  }

  if (insertIndex === -1) {
    next.push(lockout);
  }

  state.lockouts = next;
  return { replaced };
}

export function recomputeLearnedCapsFromLockouts(state: UsageMeterState): void {
  // Deduplicate active lockouts to at most 1 sample per (plan, model, Pacific day)
  // so multiple lockouts on the same day never double-weight n in learned caps.
  const latestByDay = new Map<string, LockoutRecord>();
  for (const lo of state.lockouts) {
    if (lo.ignored) continue;
    if (!Number.isFinite(lo.rawTok) || lo.rawTok <= 0) continue;
    const plan = lo.plan.toUpperCase();
    const model = normalizeModel(lo.model);
    const dayKey = `${plan}::${model}::${lo.pstDay}`;
    const prev = latestByDay.get(dayKey);
    if (
      !prev ||
      (lo.ts || 0) > (prev.ts || 0) ||
      ((lo.ts || 0) === (prev.ts || 0) && lo.rawTok >= prev.rawTok)
    ) {
      latestByDay.set(dayKey, lo);
    }
  }

  const groups: Record<string, LockoutRecord[]> = {};
  for (const lo of latestByDay.values()) {
    const dayType = lo.isWeekend ? 'wkend' : 'wkday';
    const key = `${lo.plan.toUpperCase()}::${normalizeModel(lo.model)}::${dayType}`;
    if (!groups[key]) groups[key] = [];
    groups[key].push(lo);
  }

  const nextLearned: Record<string, LearnedCapEntry> = {};
  for (const [key, items] of Object.entries(groups)) {
    items.sort((a, b) => (a.ts || 0) - (b.ts || 0));
    const raws = items.map((x) => x.rawTok).sort((a, b) => a - b);
    const w5s = items.map((x) => x.w5Tok).sort((a, b) => a - b);
    const mid = Math.floor(raws.length / 2);
    const medRaw = raws.length % 2 ? raws[mid] : Math.round((raws[mid - 1] + raws[mid]) / 2);
    const medW5 = w5s.length % 2 ? w5s[mid] : Math.round((w5s[mid - 1] + w5s[mid]) / 2);
    const latest = items[items.length - 1];
    nextLearned[key] = {
      raw: medRaw,
      weighted: medW5,
      samples: items.length,
      lastDate: latest.pstDay,
      lastLockoutId: latest.id,
    };
  }

  state.learnedCaps = nextLearned;
}

/**
 * Safe, idempotent cleanup that normalizes alias model IDs (e.g. "gemini-neon" -> "gemini-4-neon")
 * across turns, lockouts, customCaps, and learnedCaps:
 * - Removes bogus 0-turn / 0-token lockouts recorded under a non-canonical alias (such as
 *   "gemini-neon" or "Gemini Neon") while preserving genuine 0-token canonical lockouts.
 * - Rewrites any real turns or real (>0 turn or >0 token) lockouts to their canonical model ID
 *   without losing turns, lockouts, custom caps, or learned caps.
 */
export function canonicalizeMeterStateAliases(state: UsageMeterState): boolean {
  let changed = false;
  let positiveLockoutRenamed = false;

  for (const t of state.turns) {
    const canonical = normalizeModel(t.model);
    if (canonical !== 'unknown' && t.model !== canonical) {
      t.model = canonical;
      changed = true;
    }
  }

  const nextLockouts: LockoutRecord[] = [];
  for (const lo of state.lockouts) {
    const rawStripped =
      typeof lo.model === 'string'
        ? lo.model
            .trim()
            .toLowerCase()
            .replace(/^models\//, '')
            .replace(/^publishers\/google\/models\//, '')
        : '';
    const canonical = normalizeModel(lo.model);
    const isAlias = Boolean(canonical !== 'unknown' && rawStripped && rawStripped !== canonical);

    if (isAlias && (lo.turns || 0) === 0 && (lo.rawTok || 0) === 0) {
      changed = true;
      continue;
    }

    if (canonical !== 'unknown' && lo.model !== canonical) {
      lo.model = canonical;
      changed = true;
      if ((lo.rawTok || 0) > 0 && !lo.ignored) {
        positiveLockoutRenamed = true;
      }
    }
    nextLockouts.push(lo);
  }
  if (nextLockouts.length !== state.lockouts.length) {
    state.lockouts = nextLockouts;
  }

  for (const key of Object.keys(state.customCaps)) {
    const parts = key.split('::');
    if (parts.length !== 2) continue;
    const [plan, rawModel] = parts;
    const canonical = normalizeModel(rawModel);
    const canonicalKey = `${plan}::${canonical}`;
    if (canonical !== 'unknown' && canonicalKey !== key) {
      if (!state.customCaps[canonicalKey]) {
        state.customCaps[canonicalKey] = state.customCaps[key];
      }
      delete state.customCaps[key];
      changed = true;
    }
  }

  for (const key of Object.keys(state.learnedCaps)) {
    const parts = key.split('::');
    if (parts.length !== 3) continue;
    const [plan, rawModel, dayType] = parts;
    const canonical = normalizeModel(rawModel);
    const canonicalKey = `${plan}::${canonical}::${dayType}`;
    if (canonical !== 'unknown' && canonicalKey !== key) {
      if (!state.learnedCaps[canonicalKey]) {
        state.learnedCaps[canonicalKey] = state.learnedCaps[key];
      }
      delete state.learnedCaps[key];
      changed = true;
    }
  }

  if (state.settings.customPricing && typeof state.settings.customPricing === 'object') {
    for (const key of Object.keys(state.settings.customPricing)) {
      const canonical = normalizeModel(key);
      if (canonical !== 'unknown' && canonical !== key) {
        if (!state.settings.customPricing[canonical]) {
          state.settings.customPricing[canonical] = state.settings.customPricing[key];
        }
        delete state.settings.customPricing[key];
        changed = true;
      }
    }
  }

  if (positiveLockoutRenamed) {
    recomputeLearnedCapsFromLockouts(state);
  }

  return changed;
}

export function addTurnToBucket(
  b: UsageBucket,
  t: TurnRecord,
  countsForQuota: boolean,
  customPricing?: Record<string, ModelPricingRate>
): void {
  if (t.chatId) b.chats.add(t.chatId);
  if (t.status === 'safety_block') b.safetyBlocks += 1;
  if (t.status === 'crash_5xx') b.crashes += 1;
  if (t.status === 'canceled') b.canceledCount += 1;
  if (!countsForQuota) return;

  const inT = t.inTok || 0;
  const outT = t.outTok || 0;
  const thT = t.thinkTok || 0;
  const raw = inT + outT + thT;
  const w5 = inT + 5 * (outT + thT);
  const costs = computeCosts(t.model, inT, outT, thT, customPricing);

  b.turns += 1;
  b.inTok += inT;
  b.outTok += outT;
  b.thinkTok += thT;
  b.rawTok += raw;
  b.w5Tok += w5;
  b.costUncached += costs.costUncached;
  b.costCached75 += costs.costCached75;
}

export function computeAnalytics(
  state: UsageMeterState,
  now: Date = new Date()
): AnalyticsSnapshot {
  const settings = state.settings;
  const reset = getResetCountdown(settings.timezoneMode, now);
  const today = reset.todayStr;

  const todayByModel: Record<string, UsageBucket> = {};
  const todayCombined = newBucket();
  const todayTurns: TurnRecord[] = [];
  const daily: Record<string, UsageBucket> = {};
  const weekly: Record<string, UsageBucket> = {};
  const byModel: Record<string, UsageBucket> = {};
  const inCycle = newBucket();
  const preCycle = newBucket();
  const activeCycleDays = new Set<string>();

  const customPricing = settings.customPricing;

  for (const t of state.turns) {
    const counts = turnCountsTowardQuota(t, settings);
    const day = t.pstDay || getPacificParts(t.ts, settings.timezoneMode).dayStr;
    const model = normalizeModel(t.model);
    const wk = getIsoWeek(day);

    if (!daily[day]) daily[day] = newBucket();
    if (!weekly[wk]) weekly[wk] = newBucket();
    if (!byModel[model]) byModel[model] = newBucket();

    addTurnToBucket(daily[day], t, counts, customPricing);
    addTurnToBucket(weekly[wk], t, counts, customPricing);
    addTurnToBucket(byModel[model], t, counts, customPricing);

    if (day >= settings.billingStart) {
      addTurnToBucket(inCycle, t, counts, customPricing);
      if (counts) activeCycleDays.add(day);
    } else {
      addTurnToBucket(preCycle, t, counts, customPricing);
    }

    if (day === today) {
      todayTurns.push(t);
      if (!todayByModel[model]) todayByModel[model] = newBucket();
      addTurnToBucket(todayByModel[model], t, counts, customPricing);
      addTurnToBucket(todayCombined, t, counts, customPricing);
    }
  }

  const [sy, sm, sd] = (settings.billingStart || today).split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  const startUtc = Date.UTC(sy || 2026, (sm || 1) - 1, sd || 1);
  const todayUtc = Date.UTC(ty || 2026, (tm || 1) - 1, td || 1);
  const daysElapsed = Math.max(Math.floor((todayUtc - startUtc) / 86400000) + 1, 1);

  const lockedToday = new Set<string>();
  for (const lo of state.lockouts) {
    if (!lo.ignored && lo.pstDay === today) lockedToday.add(normalizeModel(lo.model));
  }

  const todayQuotaStateByModel: Record<string, ModelQuotaState> = {};
  const todayModelSet = new Set<string>([...Object.keys(todayByModel), ...lockedToday]);
  for (const m of todayModelSet) {
    todayQuotaStateByModel[m] = computeModelQuotaStateForDay(state, m, today);
  }

  return {
    reset,
    today,
    todayByModel,
    todayCombined,
    todayTurns: todayTurns.sort((a, b) => (b.ts || 0) - (a.ts || 0)),
    lockedToday,
    todayQuotaStateByModel,
    daily,
    weekly,
    byModel,
    inCycle,
    preCycle,
    activeCycleDays: activeCycleDays.size,
    daysElapsed,
  };
}

export {
  buildDayBreakdown,
  buildModelBreakdown,
  buildWeekBreakdown,
  formatHourPstLabel,
  type DayBreakdown,
  type DrilldownDaySummaryRow,
  type DrilldownModelRow,
  type DrilldownTotals,
  type ModelBreakdown,
  type WeekBreakdown,
} from './drilldown';
