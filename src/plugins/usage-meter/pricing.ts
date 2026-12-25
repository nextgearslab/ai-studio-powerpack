import { normalizeModelId } from '../../adapters/aistudio/selectors';
import type {
  ModelPricingRate,
  PlanCapConfig,
  PlanTier,
  UsageMeterSettings,
  UsageMeterState,
} from './types';

export const CORE_PRICING_MODELS: readonly string[] = [
  'gemini-4-neon',
  'gemini-4-hydrogen',
  'gemini-4-carbon',
  'gemini-4-argon',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
];

export interface ResolvedModelPricing {
  inputPer1M: number;
  cachedInputPer1M: number;
  outputPer1M: number;
  isCustom: boolean;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isValidRate(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0;
}

export function sanitizeCustomPricing(raw: unknown): Record<string, ModelPricingRate> {
  const out: Record<string, ModelPricingRate> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;

  for (const [rawKey, rawVal] of Object.entries(raw as Record<string, unknown>)) {
    if (!rawKey || FORBIDDEN_KEYS.has(rawKey)) continue;
    const canonical = normalizeModel(rawKey);
    if (!canonical || canonical === 'unknown' || FORBIDDEN_KEYS.has(canonical)) continue;
    if (!rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue;

    const rec = rawVal as Record<string, unknown>;
    if (!isValidRate(rec.inputPer1M) || !isValidRate(rec.outputPer1M)) continue;

    const entry: ModelPricingRate = {
      inputPer1M: rec.inputPer1M,
      outputPer1M: rec.outputPer1M,
    };
    if (isValidRate(rec.cachedInputPer1M)) {
      entry.cachedInputPer1M = rec.cachedInputPer1M;
    }

    // Explicit canonical keys take precedence over alias keys
    const isExactCanonical = rawKey.trim().toLowerCase() === canonical;
    if (isExactCanonical || !Object.prototype.hasOwnProperty.call(out, canonical)) {
      out[canonical] = entry;
    }
  }
  return out;
}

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
  customPricing: {},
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
  base.settings.customPricing = sanitizeCustomPricing(obj.settings?.customPricing);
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
  return normalizeModelId(modelId);
}

export function getDefaultModelPricing(modelId: string): {
  inputPer1M: number;
  cachedInputPer1M: number;
  outputPer1M: number;
} {
  const m = normalizeModel(modelId);
  if (m.includes('carbon') || m.includes('argon')) {
    return { inputPer1M: 4.0, cachedInputPer1M: 0.2, outputPer1M: 20.0 };
  }
  if (m.includes('neon')) {
    return { inputPer1M: 3.0, cachedInputPer1M: 0.15, outputPer1M: 15.0 };
  }
  if (m.includes('hydrogen')) {
    return { inputPer1M: 1.5, cachedInputPer1M: 0.075, outputPer1M: 7.5 };
  }
  if (m.includes('flash-lite')) {
    return { inputPer1M: 0.3, cachedInputPer1M: 0.03, outputPer1M: 2.5 };
  }
  if (m.includes('flash')) {
    return { inputPer1M: 0.75, cachedInputPer1M: 0.075, outputPer1M: 3.75 };
  }
  if (m.includes('pro')) {
    return { inputPer1M: 2.0, cachedInputPer1M: 0.2, outputPer1M: 12.0 };
  }
  return { inputPer1M: 3.0, cachedInputPer1M: 0.15, outputPer1M: 15.0 };
}

function lookupCustomPricing(
  canonicalModel: string,
  customPricing?: Record<string, ModelPricingRate>
): ModelPricingRate | null {
  if (!customPricing || typeof customPricing !== 'object') return null;
  if (canonicalModel === 'unknown') return null;

  if (Object.prototype.hasOwnProperty.call(customPricing, canonicalModel)) {
    const direct = customPricing[canonicalModel];
    if (direct && isValidRate(direct.inputPer1M) && isValidRate(direct.outputPer1M)) {
      return direct;
    }
  }

  // Fallback scan in case caller passed an unsanitized map with an alias key (e.g. "gemini-neon")
  for (const [k, v] of Object.entries(customPricing)) {
    if (normalizeModel(k) === canonicalModel && v && isValidRate(v.inputPer1M) && isValidRate(v.outputPer1M)) {
      return v;
    }
  }
  return null;
}

export function getModelPricing(
  modelId: string,
  customPricing?: Record<string, ModelPricingRate>
): ResolvedModelPricing {
  const m = normalizeModel(modelId);
  const def = getDefaultModelPricing(m);
  const custom = lookupCustomPricing(m, customPricing);

  if (custom) {
    const defaultCacheRatio = def.inputPer1M > 0 ? def.cachedInputPer1M / def.inputPer1M : 0.05;
    const cachedInputPer1M = isValidRate(custom.cachedInputPer1M)
      ? custom.cachedInputPer1M
      : custom.inputPer1M * defaultCacheRatio;
    return {
      inputPer1M: custom.inputPer1M,
      cachedInputPer1M,
      outputPer1M: custom.outputPer1M,
      isCustom: true,
    };
  }

  return {
    inputPer1M: def.inputPer1M,
    cachedInputPer1M: def.cachedInputPer1M,
    outputPer1M: def.outputPer1M,
    isCustom: false,
  };
}

export function getModelRates(
  modelId: string,
  customPricing?: Record<string, ModelPricingRate>
): [number, number, number] {
  const pricing = getModelPricing(modelId, customPricing);
  return [pricing.inputPer1M, pricing.cachedInputPer1M, pricing.outputPer1M];
}

export function computeCosts(
  modelId: string,
  inTok: number,
  outTok: number,
  thinkTok: number,
  customPricing?: Record<string, ModelPricingRate>
): { costUncached: number; costCached75: number } {
  const [inRate, cacheRate, outRate] = getModelRates(modelId, customPricing);
  const outTotal = (outTok || 0) + (thinkTok || 0);
  const uncachedIn = (inTok * inRate) / 1_000_000;
  const cachedIn = (inTok * 0.25 * inRate + inTok * 0.75 * cacheRate) / 1_000_000;
  const outCost = (outTotal * outRate) / 1_000_000;
  return {
    costUncached: uncachedIn + outCost,
    costCached75: cachedIn + outCost,
  };
}
