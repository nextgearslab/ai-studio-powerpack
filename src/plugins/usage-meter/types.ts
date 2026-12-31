import type { StoredPosition } from '../../core/ui/position';

export type PlanTier = 'FREE' | 'PRO' | 'ULTRA';
export type PrimaryMetric = 'raw' | 'w5';
export type TimezoneMode = 'pacific' | 'fixed_pst';
export type TurnStatus = 'ok' | 'safety_block' | 'crash_5xx' | 'rate_limited' | 'canceled';
export type ModelLockStatus = 'ok' | 'locked' | 'resumed';

export interface ModelQuotaState {
  status: ModelLockStatus;
  quotaHitsToday: number;     // count of 'quota' turns recorded today for this model
  firstQuotaAt?: number;      // epoch ms of first quota hit today
  firstQuotaRaw?: number;     // cumulative raw tokens at first quota hit today
  lastLockAt?: number;        // epoch ms of most recent lock event (quota turn or manual lock)
  lastQuotaRaw?: number;      // cumulative raw tokens at most recent quota hit today
  postLockOkCount: number;    // count of 'ok' turns today strictly AFTER lastLockAt
}

export interface PlanCapConfig {
  raw: number;
  weighted: number;
  monthlyUsd: number;
}

export interface ModelPricingRate {
  inputPer1M: number;
  outputPer1M: number;
  cachedInputPer1M?: number;
}

export interface UsageMeterSettings {
  plan: PlanTier;
  planSource: 'auto' | 'manual';
  detectedPlan: PlanTier | null;
  billingStart: string;
  primaryMetric: PrimaryMetric;
  timezoneMode: TimezoneMode;
  countSafetyBlocks: boolean;
  countCrashes5xx: boolean;
  autoSaveLockout: boolean;
  planCaps: Record<PlanTier, PlanCapConfig>;
  customPricing?: Record<string, ModelPricingRate>;
  hudPos: StoredPosition | null;
  hudCollapsed: boolean;
}

export interface TurnRecord {
  id: string;
  ts: number;
  pstDay: string;
  isWeekend: boolean;
  model: string;
  chatId: string;
  promptId?: string;
  /** Legacy field only — never populated on new turns or included in CSV/JSON exports. */
  chatTitle?: string;
  inTok: number;
  outTok: number;
  thinkTok: number;
  status: TurnStatus;
  source: string;
  note: string;
}

export interface LockoutRecord {
  id: string;
  ts: number;
  pstDay: string;
  dayOfWeek: string;
  isWeekend: boolean;
  plan: string;
  model: string;
  chats: number;
  turns: number;
  safetyBlocks: number;
  crashes: number;
  inTok: number;
  outTok: number;
  thinkTok: number;
  rawTok: number;
  w5Tok: number;
  attemptedInTok: number;
  triggerSource: string;
  reasonText: string;
  ignored: boolean;
  /** Preserved across same-day lockout updates so first quota hit stays factual without duplicate rows. */
  firstQuotaAt?: number;
  firstQuotaRaw?: number;
  quotaHitCount?: number;
}

export interface CustomCapEntry {
  raw: number;
  weighted: number;
}

export interface LearnedCapEntry {
  raw: number;
  weighted: number;
  samples: number;
  lastDate: string;
  lastLockoutId: string;
}

export interface UsageMeterState {
  version: number;
  settings: UsageMeterSettings;
  turns: TurnRecord[];
  lockouts: LockoutRecord[];
  customCaps: Record<string, CustomCapEntry>;
  learnedCaps: Record<string, LearnedCapEntry>;
}

export interface UsageBucket {
  chats: Set<string>;
  turns: number;
  safetyBlocks: number;
  crashes: number;
  canceledCount: number;
  inTok: number;
  outTok: number;
  thinkTok: number;
  rawTok: number;
  w5Tok: number;
  costUncached: number;
  costCached75: number;
}

export interface ResolvedCap {
  raw: number;
  weighted: number;
  source: string;
}

export interface ResetCountdown {
  h: number;
  m: number;
  text: string;
  todayStr: string;
  isWeekend: boolean;
  dow: number;
}

export interface AnalyticsSnapshot {
  reset: ResetCountdown;
  today: string;
  todayByModel: Record<string, UsageBucket>;
  todayCombined: UsageBucket;
  todayTurns: TurnRecord[];
  lockedToday: Set<string>;
  todayQuotaStateByModel: Record<string, ModelQuotaState>;
  daily: Record<string, UsageBucket>;
  weekly: Record<string, UsageBucket>;
  byModel: Record<string, UsageBucket>;
  inCycle: UsageBucket;
  preCycle: UsageBucket;
  activeCycleDays: number;
  daysElapsed: number;
}

export interface DebugWireEntry {
  time: string;
  kind: string;
  model?: string;
  http?: number;
  inTok?: number;
  outTok?: number;
  thinkTok?: number;
  source?: string;
  dailyLimit?: boolean;
  rateLimit?: boolean;
  safety?: boolean;
}

export interface MeterHookStats {
  fetchCalls: number;
  xhrCalls: number;
  responseStreams: number;
  responseMethods: number;
  matchedGen: number;
  matchedCount: number;
  matchedUpdate: number;
  domFallbacks: number;
  errors: number;
}
