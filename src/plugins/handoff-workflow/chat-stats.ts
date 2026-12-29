export const CHAT_STATS_DATA_KEY = 'chatStats';
export const MAX_CHAT_STATS_ENTRIES = 500;
export const DEFAULT_IDLE_CAP_MS = 10 * 60 * 1000;

export interface ChatTelemetryStats {
  promptId: string;
  firstSeenAt: number;
  lastActiveAt: number;
  transferredAt?: number;
  activeDurationMs: number;
  turns: number;
  peakContextTokens: number;
  totalTokens: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalThinkingTokens: number;
  estimatedCostUsd: number;
  modelsUsed: string[];
  canceledTurns: number;
  safetyTurns: number;
}

export type ChatStatsMap = Record<string, ChatTelemetryStats>;

export interface RecordChatVisitInput {
  promptId: string;
  now: number;
  model?: string | null;
  headerTokens?: number | null;
  domTurnCount?: number | null;
  idleCapMs?: number;
}

export interface TurnTelemetryInput {
  promptId: string;
  model?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  totalTokens?: number;
  status?: string;
  timestamp?: number;
  estimatedCostUsd?: number;
}

export interface UsageHistoryTurnLike {
  id?: string;
  ts?: number;
  model?: string;
  chatId?: string;
  promptId?: string;
  inTok?: number;
  outTok?: number;
  thinkTok?: number;
  status?: string;
  estimatedCostUsd?: number;
}

export interface ChainTelemetryNodeLike {
  id: string;
  stats?: ChatTelemetryStats;
}

export interface ChainTelemetryRollup {
  chatCount: number;
  trackedChatCount: number;
  totalTurns: number;
  peakContextTokens: number;
  maxContextTokens: number;
  totalContextTokens: number;
  totalTokens: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalThinkingTokens: number;
  estimatedCostUsd: number;
  totalActiveMs: number;
  firstSeenAt: number | null;
  lastActiveAt: number | null;
  spanMs: number;
  modelsUsed: string[];
  hasAnyStats: boolean;
}

const CANONICAL_MODEL_ALIASES: Record<string, string> = {
  'gemini-neon': 'gemini-4-neon',
  'gemini-helium': 'gemini-4-helium',
  'gemini-hydrogen': 'gemini-4-hydrogen',
  'gemini-carbon': 'gemini-4-carbon',
  'gemini-argon': 'gemini-4-argon',
};

const NON_PROMPT_SEGMENTS = new Set([
  'unknown',
  'new_chat',
  'new-chat',
  'new',
  'library',
  'history',
  'shared',
  'gallery',
  'templates',
  'create',
  'import',
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeNonNegInt(val: unknown): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return 0;
  return Math.round(val);
}

function sanitizeNonNegFloat(val: unknown): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return 0;
  return val;
}

function roundUsd(val: number): number {
  if (!Number.isFinite(val) || val <= 0) return 0;
  return Math.round(val * 1_000_000) / 1_000_000;
}

function sanitizeTimestamp(val: unknown, fallback = 0): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return fallback;
  return Math.round(val);
}

export function normalizeTelemetryModelId(modelId: string | null | undefined): string {
  if (!modelId || typeof modelId !== 'string') return 'unknown';
  let cleaned = modelId
    .trim()
    .toLowerCase()
    .replace(/^models\//, '')
    .replace(/^publishers\/google\/models\//, '');
  if (!cleaned) return 'unknown';
  if (/\s/.test(cleaned)) {
    cleaned = cleaned.replace(/\s+/g, '-');
  }
  return CANONICAL_MODEL_ALIASES[cleaned] ?? cleaned;
}

function extractValidPromptId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^prompts\//i, '');
  if (!cleaned || cleaned.length < 6) return null;
  if (cleaned.startsWith('session:')) return null;
  if (FORBIDDEN_KEYS.has(cleaned)) return null;
  if (NON_PROMPT_SEGMENTS.has(cleaned.toLowerCase())) return null;
  return cleaned;
}

function appendUniqueModel(models: readonly string[], rawModel: string | null | undefined): string[] {
  const canonical = normalizeTelemetryModelId(rawModel);
  if (!canonical || canonical === 'unknown') {
    return models.slice();
  }
  if (models.includes(canonical)) {
    return models.slice();
  }
  return [...models, canonical];
}

function mergeModelsUsed(a: readonly string[], b: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of [...a, ...b]) {
    const canonical = normalizeTelemetryModelId(raw);
    if (canonical && canonical !== 'unknown' && !out.includes(canonical)) {
      out.push(canonical);
    }
  }
  return out;
}

function estimateDefaultTurnCostUsd(
  modelId: string,
  inTok: number,
  outTok: number,
  thinkTok: number
): number {
  const m = normalizeTelemetryModelId(modelId);
  let inputPer1M = 3.0;
  let outputPer1M = 15.0;
  if (m.includes('carbon') || m.includes('argon')) {
    inputPer1M = 4.0;
    outputPer1M = 20.0;
  } else if (m.includes('neon')) {
    inputPer1M = 3.0;
    outputPer1M = 15.0;
  } else if (m.includes('hydrogen') || m.includes('helium')) {
    inputPer1M = 1.5;
    outputPer1M = 7.5;
  } else if (m.includes('omni') && m.includes('flash')) {
    inputPer1M = 1.5;
    outputPer1M = 9.0;
  } else if (m.includes('flash-lite')) {
    inputPer1M = 0.1;
    outputPer1M = 0.4;
  } else if (m.includes('2.5-flash')) {
    inputPer1M = 0.3;
    outputPer1M = 2.5;
  } else if (m.includes('flash')) {
    inputPer1M = 0.75;
    outputPer1M = 3.75;
  } else if (m.includes('pro')) {
    inputPer1M = 1.25;
    outputPer1M = 10.0;
  }
  const outTotal = Math.max(0, outTok) + Math.max(0, thinkTok);
  return roundUsd((Math.max(0, inTok) * inputPer1M + outTotal * outputPer1M) / 1_000_000);
}

export function createEmptyChatTelemetryStats(
  promptId: string,
  now: number
): ChatTelemetryStats {
  const ts = sanitizeTimestamp(now, 0);
  return {
    promptId,
    firstSeenAt: ts,
    lastActiveAt: ts,
    activeDurationMs: 0,
    turns: 0,
    peakContextTokens: 0,
    totalTokens: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalThinkingTokens: 0,
    estimatedCostUsd: 0,
    modelsUsed: [],
    canceledTurns: 0,
    safetyTurns: 0,
  };
}

export function normalizeChatTelemetryStats(
  raw: unknown,
  fallbackPromptId?: string
): ChatTelemetryStats | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Partial<ChatTelemetryStats>;
  const promptId =
    (typeof rec.promptId === 'string' && rec.promptId.trim()) ||
    (typeof fallbackPromptId === 'string' && fallbackPromptId.trim()) ||
    '';
  if (!promptId || FORBIDDEN_KEYS.has(promptId)) return null;

  const firstSeenAt = sanitizeTimestamp(rec.firstSeenAt, 0);
  const lastActiveAt = sanitizeTimestamp(rec.lastActiveAt, firstSeenAt);
  const transferredAt = sanitizeTimestamp(rec.transferredAt, 0);
  const modelsUsed = Array.isArray(rec.modelsUsed)
    ? mergeModelsUsed(
        rec.modelsUsed.filter((m): m is string => typeof m === 'string'),
        []
      )
    : [];

  return {
    promptId,
    firstSeenAt: firstSeenAt > 0 ? firstSeenAt : lastActiveAt,
    lastActiveAt: Math.max(firstSeenAt, lastActiveAt),
    ...(transferredAt > 0 ? { transferredAt } : {}),
    activeDurationMs: sanitizeNonNegInt(rec.activeDurationMs),
    turns: sanitizeNonNegInt(rec.turns),
    peakContextTokens: sanitizeNonNegInt(rec.peakContextTokens),
    totalTokens: sanitizeNonNegInt(rec.totalTokens),
    totalInputTokens: sanitizeNonNegInt(rec.totalInputTokens),
    totalOutputTokens: sanitizeNonNegInt(rec.totalOutputTokens),
    totalThinkingTokens: sanitizeNonNegInt(rec.totalThinkingTokens),
    estimatedCostUsd: roundUsd(sanitizeNonNegFloat(rec.estimatedCostUsd)),
    modelsUsed,
    canceledTurns: sanitizeNonNegInt(rec.canceledTurns),
    safetyTurns: sanitizeNonNegInt(rec.safetyTurns),
  };
}

export function normalizeChatStatsMap(raw: unknown): ChatStatsMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: ChatStatsMap = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || FORBIDDEN_KEYS.has(key)) continue;
    const normalized = normalizeChatTelemetryStats(val, key);
    if (normalized) {
      out[normalized.promptId] = normalized;
    }
  }
  return out;
}

export function hasDisplayableStats(stats: ChatTelemetryStats | null | undefined): boolean {
  if (!stats) return false;
  return (
    stats.turns > 0 ||
    stats.peakContextTokens > 0 ||
    stats.totalTokens > 0 ||
    stats.activeDurationMs > 0 ||
    stats.estimatedCostUsd > 0 ||
    stats.modelsUsed.length > 0
  );
}

/**
 * Merges two snapshots of the SAME chat without double-counting cumulative metrics.
 */
export function mergeChatTelemetryStats(
  primary: ChatTelemetryStats | null | undefined,
  secondary: ChatTelemetryStats | null | undefined
): ChatTelemetryStats | null {
  if (!primary && !secondary) return null;
  if (!primary) return secondary ? { ...secondary, modelsUsed: [...secondary.modelsUsed] } : null;
  if (!secondary) return { ...primary, modelsUsed: [...primary.modelsUsed] };

  const firstCandidates = [primary.firstSeenAt, secondary.firstSeenAt].filter((t) => t > 0);
  const firstSeenAt = firstCandidates.length > 0 ? Math.min(...firstCandidates) : 0;
  const lastActiveAt = Math.max(primary.lastActiveAt || 0, secondary.lastActiveAt || 0, firstSeenAt);
  const transferredCandidates = [primary.transferredAt, secondary.transferredAt].filter(
    (t): t is number => typeof t === 'number' && Number.isFinite(t) && t > 0
  );
  const transferredAt =
    transferredCandidates.length > 0 ? Math.max(...transferredCandidates) : undefined;

  const totalInputTokens = Math.max(primary.totalInputTokens, secondary.totalInputTokens);
  const totalOutputTokens = Math.max(primary.totalOutputTokens, secondary.totalOutputTokens);
  const totalThinkingTokens = Math.max(primary.totalThinkingTokens, secondary.totalThinkingTokens);
  const totalTokens = Math.max(
    primary.totalTokens,
    secondary.totalTokens,
    totalInputTokens + totalOutputTokens + totalThinkingTokens
  );

  return {
    promptId: primary.promptId || secondary.promptId,
    firstSeenAt,
    lastActiveAt,
    ...(transferredAt !== undefined ? { transferredAt } : {}),
    activeDurationMs: Math.max(primary.activeDurationMs, secondary.activeDurationMs),
    turns: Math.max(primary.turns, secondary.turns),
    peakContextTokens: Math.max(primary.peakContextTokens, secondary.peakContextTokens),
    totalTokens,
    totalInputTokens,
    totalOutputTokens,
    totalThinkingTokens,
    estimatedCostUsd: roundUsd(Math.max(primary.estimatedCostUsd, secondary.estimatedCostUsd)),
    modelsUsed: mergeModelsUsed(primary.modelsUsed, secondary.modelsUsed),
    canceledTurns: Math.max(primary.canceledTurns, secondary.canceledTurns),
    safetyTurns: Math.max(primary.safetyTurns, secondary.safetyTurns),
  };
}

export function recordActiveHeartbeat(
  existing: ChatTelemetryStats,
  now: number,
  idleCapMs: number = DEFAULT_IDLE_CAP_MS
): ChatTelemetryStats {
  const ts = sanitizeTimestamp(now, existing.lastActiveAt);
  const cap = Math.max(0, idleCapMs);
  const gap = ts - existing.lastActiveAt;

  if (gap <= 0) {
    return existing;
  }

  const addedMs = gap <= cap ? gap : 0;
  return {
    ...existing,
    firstSeenAt: existing.firstSeenAt > 0 ? Math.min(existing.firstSeenAt, ts) : ts,
    lastActiveAt: ts,
    activeDurationMs: existing.activeDurationMs + addedMs,
    modelsUsed: [...existing.modelsUsed],
  };
}

export function recordChatVisit(
  existing: ChatTelemetryStats | undefined | null,
  input: RecordChatVisitInput
): ChatTelemetryStats {
  const ts = sanitizeTimestamp(input.now, Date.now());
  const headerTok = sanitizeNonNegInt(input.headerTokens);
  const domTurns = sanitizeNonNegInt(input.domTurnCount);

  if (!existing) {
    const base = createEmptyChatTelemetryStats(input.promptId, ts);
    return {
      ...base,
      turns: domTurns,
      peakContextTokens: headerTok,
      modelsUsed: appendUniqueModel([], input.model),
    };
  }

  const nextPromptId = existing.promptId || input.promptId;
  const nextFirstSeen =
    existing.firstSeenAt > 0 ? Math.min(existing.firstSeenAt, ts) : ts;
  // Never advance lastActiveAt or activeDurationMs on read-only visits of existing/transferred chats;
  // only brand-new chat records or real turn activity (recordTurnTelemetry) should advance lastActiveAt.
  const nextLastActive =
    existing.lastActiveAt > 0 ? existing.lastActiveAt : nextFirstSeen;
  const nextTurns = Math.max(existing.turns, domTurns);
  const nextPeak = Math.max(existing.peakContextTokens, headerTok);
  const nextModels = appendUniqueModel(existing.modelsUsed, input.model);

  if (
    nextPromptId === existing.promptId &&
    nextFirstSeen === existing.firstSeenAt &&
    nextLastActive === existing.lastActiveAt &&
    nextTurns === existing.turns &&
    nextPeak === existing.peakContextTokens &&
    nextModels.length === existing.modelsUsed.length
  ) {
    return existing;
  }

  return {
    ...existing,
    promptId: nextPromptId,
    firstSeenAt: nextFirstSeen,
    lastActiveAt: nextLastActive,
    turns: nextTurns,
    peakContextTokens: nextPeak,
    modelsUsed: nextModels,
  };
}

export function recordTurnTelemetry(
  existing: ChatTelemetryStats | undefined | null,
  turnEvent: TurnTelemetryInput,
  idleCapMs: number = DEFAULT_IDLE_CAP_MS
): ChatTelemetryStats {
  const ts = sanitizeTimestamp(turnEvent.timestamp, Date.now());
  const base = existing
    ? { ...existing, modelsUsed: [...existing.modelsUsed] }
    : createEmptyChatTelemetryStats(turnEvent.promptId, ts);

  const modelsUsed = appendUniqueModel(base.modelsUsed, turnEvent.model);
  const status = (turnEvent.status || 'ok').toLowerCase();

  // Rate-limited attempts did not complete a turn; advance timestamp/model without inflating counters
  if (status === 'rate_limited') {
    const gap = existing ? ts - existing.lastActiveAt : 0;
    const addedMs = gap > 0 && gap <= idleCapMs ? gap : 0;
    return {
      ...base,
      firstSeenAt: base.firstSeenAt > 0 ? Math.min(base.firstSeenAt, ts) : ts,
      lastActiveAt: Math.max(base.lastActiveAt, ts),
      activeDurationMs: base.activeDurationMs + addedMs,
      modelsUsed,
    };
  }

  const inTok = sanitizeNonNegInt(turnEvent.inputTokens);
  const outTok = sanitizeNonNegInt(turnEvent.outputTokens);
  const thinkTok = sanitizeNonNegInt(turnEvent.thinkingTokens);
  const turnTotal =
    typeof turnEvent.totalTokens === 'number' && Number.isFinite(turnEvent.totalTokens)
      ? sanitizeNonNegInt(turnEvent.totalTokens)
      : inTok + outTok + thinkTok;
  const costUsd = sanitizeNonNegFloat(turnEvent.estimatedCostUsd);

  const gap = existing ? ts - existing.lastActiveAt : 0;
  const addedMs = gap > 0 && gap <= idleCapMs ? gap : 0;
  const nextFirstSeen = base.firstSeenAt > 0 ? Math.min(base.firstSeenAt, ts) : ts;

  return {
    ...base,
    promptId: base.promptId || turnEvent.promptId,
    firstSeenAt: nextFirstSeen,
    lastActiveAt: Math.max(base.lastActiveAt, ts),
    activeDurationMs: base.activeDurationMs + addedMs,
    turns: base.turns + 1,
    peakContextTokens: Math.max(base.peakContextTokens, inTok),
    totalTokens: base.totalTokens + turnTotal,
    totalInputTokens: base.totalInputTokens + inTok,
    totalOutputTokens: base.totalOutputTokens + outTok,
    totalThinkingTokens: base.totalThinkingTokens + thinkTok,
    estimatedCostUsd: roundUsd(base.estimatedCostUsd + costUsd),
    modelsUsed,
    canceledTurns: base.canceledTurns + (status === 'canceled' ? 1 : 0),
    safetyTurns: base.safetyTurns + (status === 'safety_block' ? 1 : 0),
  };
}

export function stampTransferredStats(
  existing: ChatTelemetryStats | undefined | null,
  promptId: string,
  transferredAt: number
): ChatTelemetryStats {
  const ts = sanitizeTimestamp(transferredAt, Date.now());
  if (!existing) {
    return {
      ...createEmptyChatTelemetryStats(promptId, ts),
      transferredAt: ts,
    };
  }
  const stepped = recordActiveHeartbeat(existing, ts);
  return {
    ...stepped,
    transferredAt: ts,
  };
}

export function pruneChatStatsMap(
  statsMap: ChatStatsMap,
  maxEntries: number = MAX_CHAT_STATS_ENTRIES
): ChatStatsMap {
  const cap = Math.max(1, Math.floor(maxEntries));
  const entries = Object.entries(statsMap).filter(
    ([k, v]) => Boolean(k) && !FORBIDDEN_KEYS.has(k) && Boolean(v)
  );
  if (entries.length <= cap) {
    const copy: ChatStatsMap = {};
    for (const [k, v] of entries) {
      copy[k] = v;
    }
    return copy;
  }

  entries.sort(([, a], [, b]) => {
    if (b.lastActiveAt !== a.lastActiveAt) return b.lastActiveAt - a.lastActiveAt;
    return b.firstSeenAt - a.firstSeenAt;
  });

  const pruned: ChatStatsMap = {};
  for (let i = 0; i < cap; i++) {
    const [k, v] = entries[i];
    pruned[k] = v;
  }
  return pruned;
}

export function computeChainTelemetryRollup(
  nodes: readonly ChainTelemetryNodeLike[],
  statsByPromptId: ChatStatsMap = {}
): ChainTelemetryRollup {
  let trackedChatCount = 0;
  let totalTurns = 0;
  let peakContextTokens = 0;
  let totalContextTokens = 0;
  let totalTokens = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalThinkingTokens = 0;
  let estimatedCostUsd = 0;
  let totalActiveMs = 0;
  let firstSeenAt: number | null = null;
  let lastActiveAt: number | null = null;
  let modelsUsed: string[] = [];

  for (const node of nodes) {
    const merged = mergeChatTelemetryStats(node.stats, statsByPromptId[node.id]);
    if (!merged || !hasDisplayableStats(merged)) continue;
    trackedChatCount++;
    totalTurns += merged.turns;
    if (merged.peakContextTokens > peakContextTokens) {
      peakContextTokens = merged.peakContextTokens;
    }
    totalContextTokens += merged.peakContextTokens;
    totalTokens += merged.totalTokens;
    totalInputTokens += merged.totalInputTokens;
    totalOutputTokens += merged.totalOutputTokens;
    totalThinkingTokens += merged.totalThinkingTokens;
    estimatedCostUsd += merged.estimatedCostUsd;
    totalActiveMs += merged.activeDurationMs;
    if (merged.firstSeenAt > 0) {
      firstSeenAt = firstSeenAt === null ? merged.firstSeenAt : Math.min(firstSeenAt, merged.firstSeenAt);
    }
    if (merged.lastActiveAt > 0) {
      lastActiveAt = lastActiveAt === null ? merged.lastActiveAt : Math.max(lastActiveAt, merged.lastActiveAt);
    }
    modelsUsed = mergeModelsUsed(modelsUsed, merged.modelsUsed);
  }

  const spanMs =
    firstSeenAt !== null && lastActiveAt !== null && lastActiveAt >= firstSeenAt
      ? lastActiveAt - firstSeenAt
      : 0;
  const roundedCost = roundUsd(estimatedCostUsd);
  const hasAnyStats =
    totalTurns > 0 ||
    peakContextTokens > 0 ||
    totalContextTokens > 0 ||
    totalTokens > 0 ||
    totalActiveMs > 0 ||
    roundedCost > 0 ||
    modelsUsed.length > 0;

  return {
    chatCount: nodes.length,
    trackedChatCount,
    totalTurns,
    peakContextTokens,
    maxContextTokens: peakContextTokens,
    totalContextTokens,
    totalTokens,
    totalInputTokens,
    totalOutputTokens,
    totalThinkingTokens,
    estimatedCostUsd: roundedCost,
    totalActiveMs,
    firstSeenAt,
    lastActiveAt,
    spanMs,
    modelsUsed,
    hasAnyStats,
  };
}

/**
 * Opportunistically backfills/enriches ChatTelemetryStats from historical `usage-meter` turns
 * carrying a valid `promptId` (or persistent `chatId`).
 * Idempotent & non-destructive: rebuilds per-chat aggregates from history and merges via Math.max
 * so existing live stats are never double-counted.
 */
export function backfillStatsFromUsageHistory(
  usageTurns: readonly UsageHistoryTurnLike[],
  existingStatsMap: ChatStatsMap,
  idleCapMs: number = DEFAULT_IDLE_CAP_MS
): ChatStatsMap {
  const result: ChatStatsMap = { ...existingStatsMap };
  if (!Array.isArray(usageTurns) || usageTurns.length === 0) {
    return result;
  }

  const byPrompt = new Map<string, UsageHistoryTurnLike[]>();
  for (const turn of usageTurns) {
    if (!turn || typeof turn !== 'object') continue;
    const promptId = extractValidPromptId(turn.promptId) ?? extractValidPromptId(turn.chatId);
    if (!promptId) continue;
    let list = byPrompt.get(promptId);
    if (!list) {
      list = [];
      byPrompt.set(promptId, list);
    }
    list.push(turn);
  }

  for (const [promptId, turns] of byPrompt.entries()) {
    turns.sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
    let derived: ChatTelemetryStats | null = null;
    for (const t of turns) {
      const inTok = sanitizeNonNegInt(t.inTok);
      const outTok = sanitizeNonNegInt(t.outTok);
      const thinkTok = sanitizeNonNegInt(t.thinkTok);
      const costUsd =
        typeof t.estimatedCostUsd === 'number' && Number.isFinite(t.estimatedCostUsd)
          ? t.estimatedCostUsd
          : estimateDefaultTurnCostUsd(t.model || 'unknown', inTok, outTok, thinkTok);
      derived = recordTurnTelemetry(
        derived,
        {
          promptId,
          model: t.model,
          inputTokens: inTok,
          outputTokens: outTok,
          thinkingTokens: thinkTok,
          totalTokens: inTok + outTok + thinkTok,
          status: t.status || 'ok',
          timestamp: t.ts,
          estimatedCostUsd: costUsd,
        },
        idleCapMs
      );
    }
    if (derived) {
      const merged = mergeChatTelemetryStats(result[promptId], derived);
      if (merged) {
        result[promptId] = merged;
      }
    }
  }

  return pruneChatStatsMap(result);
}

export function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 999_950) {
    return `${(n / 1_000_000).toFixed(2)}M`;
  }
  if (n >= 1000) {
    return `${(n / 1000).toFixed(1)}K`;
  }
  return String(Math.round(n));
}

export function formatBriefTokensEstimate(chars: number): string {
  if (!Number.isFinite(chars) || chars <= 0) return '';
  const estTokens = Math.max(1, Math.round(chars / 4));
  return `~${formatCompactTokens(estTokens)} tok brief`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '<1m';
  const totalMin = Math.floor(ms / 60_000);
  if (totalMin < 1) return '<1m';
  if (totalMin < 60) return `${totalMin}m`;
  const totalHours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (totalHours < 24) {
    return remMin > 0 ? `${totalHours}h ${remMin}m` : `${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function formatShortModel(modelId: string): string {
  const canonical = normalizeTelemetryModelId(modelId);
  if (!canonical || canonical === 'unknown') return 'unknown';

  const namedTier = canonical.match(/^gemini-(?:\d+(?:\.\d+)?-)?(neon|helium|hydrogen|carbon|argon)(?:-|$)/);
  if (namedTier) {
    return namedTier[1];
  }

  let slug = canonical.replace(/^gemini-/, '');
  slug = slug.replace(/-(?:preview|exp|experimental)(?:-\d{2}-\d{2,4})?$/, '');
  slug = slug.replace(/-latest$/, '');
  return slug || canonical;
}

export function formatUsdCost(usd: number): string | null {
  if (!Number.isFinite(usd) || usd <= 0) return null;
  if (usd < 0.005) return '~<$0.01';
  return `~$${usd.toFixed(2)}`;
}
