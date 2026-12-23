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

export type MeterStateParseResult =
  | { ok: true; empty: boolean; state: UsageMeterState }
  | { ok: false; reason: string; raw: unknown };

const KNOWN_STATE_KEYS = [
  'version',
  'settings',
  'turns',
  'lockouts',
  'customCaps',
  'learnedCaps',
] as const;

export function parseAndValidateMeterState(raw: unknown): MeterStateParseResult {
  if (raw === null || raw === undefined) {
    return { ok: true, empty: true, state: createEmptyMeterState() };
  }

  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) {
      return { ok: false, reason: 'Stored state is an empty string', raw };
    }
    try {
      candidate = JSON.parse(raw);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? 'parse error');
      return { ok: false, reason: `Failed to parse stored state JSON: ${msg}`, raw };
    }
  }

  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { ok: false, reason: 'Stored state is not a plain object', raw };
  }

  const obj = candidate as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length > 0 && !KNOWN_STATE_KEYS.some((k) => Object.prototype.hasOwnProperty.call(obj, k))) {
    return { ok: false, reason: 'Stored state has unrecognized schema keys', raw };
  }

  if (
    obj.version !== undefined &&
    (typeof obj.version !== 'number' || !Number.isFinite(obj.version))
  ) {
    return { ok: false, reason: 'Stored state has invalid version field', raw };
  }
  if (
    obj.settings !== undefined &&
    (typeof obj.settings !== 'object' || obj.settings === null || Array.isArray(obj.settings))
  ) {
    return { ok: false, reason: 'Stored state has invalid settings field', raw };
  }
  if (obj.turns !== undefined && !Array.isArray(obj.turns)) {
    return { ok: false, reason: 'Stored state has non-array turns field', raw };
  }
  if (obj.lockouts !== undefined && !Array.isArray(obj.lockouts)) {
    return { ok: false, reason: 'Stored state has non-array lockouts field', raw };
  }
  if (
    obj.customCaps !== undefined &&
    (typeof obj.customCaps !== 'object' || obj.customCaps === null || Array.isArray(obj.customCaps))
  ) {
    return { ok: false, reason: 'Stored state has invalid customCaps field', raw };
  }
  if (
    obj.learnedCaps !== undefined &&
    (typeof obj.learnedCaps !== 'object' ||
      obj.learnedCaps === null ||
      Array.isArray(obj.learnedCaps))
  ) {
    return { ok: false, reason: 'Stored state has invalid learnedCaps field', raw };
  }

  return { ok: true, empty: false, state: normalizeMeterState(obj) };
}

export function normalizeMeterState(raw: unknown): UsageMeterState {
  const base = createEmptyMeterState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const obj = raw as Partial<UsageMeterState>;
  if (obj.settings && typeof obj.settings === 'object' && !Array.isArray(obj.settings)) {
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
    obj.settings?.planCaps && typeof obj.settings.planCaps === 'object'
      ? obj.settings.planCaps
      : {}
  );
  base.turns = Array.isArray(obj.turns) ? obj.turns : [];
  base.lockouts = Array.isArray(obj.lockouts) ? obj.lockouts : [];
  base.customCaps =
    obj.customCaps && typeof obj.customCaps === 'object' && !Array.isArray(obj.customCaps)
      ? obj.customCaps
      : {};
  base.learnedCaps =
    obj.learnedCaps && typeof obj.learnedCaps === 'object' && !Array.isArray(obj.learnedCaps)
      ? obj.learnedCaps
      : {};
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
