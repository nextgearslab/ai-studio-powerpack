import type { PlanCapConfig, PlanTier, UsageMeterSettings, UsageMeterState } from './types';

export const DEFAULT_PLAN_CAPS: Record<PlanTier, PlanCapConfig> = {
  FREE: { raw: 4_500_000, weighted: 5_100_000, monthlyUsd: 0.0 },
  PRO: { raw: 12_500_000, weighted: 15_000_000, monthlyUsd: 19.99 },
  ULTRA: { raw: 25_800_000, weighted: 31_700_000, monthlyUsd: 99.99 },
};

export const DEFAULT_METER_SETTINGS: UsageMeterSettings = {
  plan: 'FREE',
  planSource: 'auto',
  detectedPlan: null,
  billingStart: '2026-11-12',
  primaryMetric: 'raw',
  timezoneMode: 'pacific',
  countSafetyBlocks: true,
  countCrashes5xx: false,
  autoSaveLockout: true,
  planCaps: JSON.parse(JSON.stringify(DEFAULT_PLAN_CAPS)) as Record<PlanTier, PlanCapConfig>,
  hudPos: null,
  hudCollapsed: false,
};

export function createEmptyMeterState(): UsageMeterState {
  return {
    version: 1,
    settings: JSON.parse(JSON.stringify(DEFAULT_METER_SETTINGS)) as UsageMeterSettings,
    turns: [],
    lockouts: [],
    customCaps: {},
    learnedCaps: {},
  };
}

export function normalizeMeterState(raw: unknown): UsageMeterState {
  const base = createEmptyMeterState();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Partial<UsageMeterState>;
  if (obj.settings && typeof obj.settings === 'object') {
    const {
      activeModel: _activeModel,
      lastModel: _lastModel,
      selectedModel: _selectedModel,
      ...restSettings
    } = obj.settings as UsageMeterSettings & Record<string, unknown>;
    base.settings = Object.assign({}, base.settings, restSettings);
  }
  if (!obj.settings || !obj.settings.planSource) {
    base.settings.planSource = 'auto';
  }
  base.settings.planCaps = Object.assign(
    JSON.parse(JSON.stringify(DEFAULT_PLAN_CAPS)) as Record<PlanTier, PlanCapConfig>,
    obj.settings?.planCaps || {}
  );
  base.turns = Array.isArray(obj.turns) ? obj.turns : [];
  base.lockouts = Array.isArray(obj.lockouts) ? obj.lockouts : [];
  base.customCaps =
    obj.customCaps && typeof obj.customCaps === 'object' ? obj.customCaps : {};
  base.learnedCaps =
    obj.learnedCaps && typeof obj.learnedCaps === 'object' ? obj.learnedCaps : {};
  return base;
}

export function normalizeModel(modelId: string | null | undefined): string {
  if (!modelId || typeof modelId !== 'string') return 'unknown';
  const cleaned = modelId
    .trim()
    .toLowerCase()
    .replace(/^models\//, '')
    .replace(/^publishers\/google\/models\//, '');
  return cleaned || 'unknown';
}

export function getModelRates(modelId: string): [number, number, number] {
  const m = normalizeModel(modelId);
  if (m.includes('carbon') || m.includes('argon')) return [4.0, 0.2, 20.0];
  if (m.includes('neon')) return [3.0, 0.15, 15.0];
  if (m.includes('hydrogen')) return [1.5, 0.075, 7.5];
  if (m.includes('flash-lite')) return [0.3, 0.03, 2.5];
  if (m.includes('flash')) return [0.75, 0.075, 3.75];
  if (m.includes('pro')) return [2.0, 0.2, 12.0];
  return [3.0, 0.15, 15.0];
}

export function computeCosts(
  modelId: string,
  inTok: number,
  outTok: number,
  thinkTok: number
): { costUncached: number; costCached75: number } {
  const [inRate, cacheRate, outRate] = getModelRates(modelId);
  const outTotal = (outTok || 0) + (thinkTok || 0);
  const uncachedIn = (inTok * inRate) / 1_000_000;
  const cachedIn = (inTok * 0.25 * inRate + inTok * 0.75 * cacheRate) / 1_000_000;
  const outCost = (outTotal * outRate) / 1_000_000;
  return {
    costUncached: uncachedIn + outCost,
    costCached75: cachedIn + outCost,
  };
}
