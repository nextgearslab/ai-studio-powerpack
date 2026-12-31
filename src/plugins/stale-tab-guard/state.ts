export interface ChatRevisionRecord {
  chatId: string;
  revision: number;          // Monotonic counter bumped on real mutations
  turnCount: number;         // Highest observed turn count for this revision
  tokenCount: number | null; // Optional header/usage token snapshot
  lastWrittenAt: number;     // Timestamp of last mutation
  lastWriterTabId: string;   // Runtime UUID of tab that wrote this revision
  title?: string;            // Optional chat title for display
}

export type RevisionMap = Record<string, ChatRevisionRecord>;

export interface RecordMutationParams {
  chatId: string;
  tabId: string;
  turnCount: number;
  tokenCount?: number | null;
  title?: string;
  now?: number;
  /** When true, always persist `turnCount` verbatim (even 0 or lower than prior). */
  forceTurnCount?: boolean;
}

export interface LocalBaseline {
  revision: number;
  turnCount: number;
}

export type StaleReason = 'newer-revision' | 'more-turns-remotely';

export interface StaleEvaluation {
  isStale: boolean;
  reason?: StaleReason;
  stored?: ChatRevisionRecord;
  missingTurns?: number;
  isDifferentTab?: boolean;
  shouldRebaseline?: boolean;
}

export interface EvaluateStaleParams {
  stored: ChatRevisionRecord | undefined;
  localBaseline: LocalBaseline | null;
  currentDomTurnCount: number;
  myTabId: string;
  /** True when evaluating a newly loaded/navigated page rather than an already-open tab. */
  isFreshLoad?: boolean;
  /** True when BroadcastChannel presence confirms another live tab holds this chat open. */
  hasActivePeerTab?: boolean;
  now?: number;
  recentWriteWindowMs?: number;
}

export interface ReloadBypassPayload {
  promptId: string;
  at: number;
}

export type SessionStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const DEFAULT_MAX_REVISION_ENTRIES = 200;
export const FRESH_LOAD_RECENT_WRITE_MS = 5 * 60 * 1000;
export const RELOAD_BYPASS_TTL_MS = 30_000;
export const TAB_ID_STORAGE_KEY = 'aispp:stg:tab-id';
export const RELOAD_BYPASS_STORAGE_KEY = 'aispp:stg:reload-bypass';

function getDefaultSessionStorage(): SessionStorageLike | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function createTabId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fallback below
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getOrCreateSessionTabId(
  storage: SessionStorageLike | null = getDefaultSessionStorage()
): string {
  if (storage) {
    try {
      const existing = storage.getItem(TAB_ID_STORAGE_KEY);
      if (existing && existing.trim()) {
        return existing.trim();
      }
      const fresh = createTabId();
      storage.setItem(TAB_ID_STORAGE_KEY, fresh);
      return fresh;
    } catch {
      // fall through to ephemeral ID
    }
  }
  return createTabId();
}

export function regenerateSessionTabId(
  storage: SessionStorageLike | null = getDefaultSessionStorage()
): string {
  const fresh = createTabId();
  if (storage) {
    try {
      storage.setItem(TAB_ID_STORAGE_KEY, fresh);
    } catch {
      // ignore storage errors
    }
  }
  return fresh;
}

export function writeReloadBypass(
  promptId: string,
  now = Date.now(),
  storage: SessionStorageLike | null = getDefaultSessionStorage()
): void {
  if (!promptId || !storage) return;
  try {
    const payload: ReloadBypassPayload = { promptId, at: now };
    storage.setItem(RELOAD_BYPASS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

export function consumeReloadBypass(
  promptId: string,
  now = Date.now(),
  ttlMs = RELOAD_BYPASS_TTL_MS,
  storage: SessionStorageLike | null = getDefaultSessionStorage()
): boolean {
  if (!promptId || !storage) return false;
  try {
    const raw = storage.getItem(RELOAD_BYPASS_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<ReloadBypassPayload> | null;
    if (!parsed || typeof parsed.promptId !== 'string' || typeof parsed.at !== 'number') {
      storage.removeItem(RELOAD_BYPASS_STORAGE_KEY);
      return false;
    }
    const ageMs = now - parsed.at;
    if (ageMs > ttlMs || ageMs < -5_000) {
      storage.removeItem(RELOAD_BYPASS_STORAGE_KEY);
      return false;
    }
    if (parsed.promptId !== promptId) {
      return false;
    }
    storage.removeItem(RELOAD_BYPASS_STORAGE_KEY);
    return true;
  } catch {
    try {
      storage.removeItem(RELOAD_BYPASS_STORAGE_KEY);
    } catch {
      // ignore
    }
    return false;
  }
}

/**
 * Pure immutable mutation recorder with monotonic revision increments and LRU pruning.
 * Allows turn counts to shrink on delete/edit/rerun when a positive turn count is observed,
 * while ignoring transient 0-turn snapshots unless `forceTurnCount` is set.
 */
export function recordMutation(
  map: RevisionMap,
  params: RecordMutationParams,
  maxEntries = DEFAULT_MAX_REVISION_ENTRIES
): { map: RevisionMap; record: ChatRevisionRecord } {
  const safeMap: RevisionMap = map && typeof map === 'object' ? map : {};
  const existing = safeMap[params.chatId];
  const now = typeof params.now === 'number' && Number.isFinite(params.now) ? params.now : Date.now();
  const normalizedTurnCount = Math.max(0, Math.floor(Number(params.turnCount) || 0));
  const nextTurnCount = params.forceTurnCount
    ? normalizedTurnCount
    : normalizedTurnCount > 0
      ? normalizedTurnCount
      : (existing?.turnCount ?? 0);

  const tokenCount =
    params.tokenCount !== undefined
      ? params.tokenCount
      : (existing?.tokenCount ?? null);

  const cleanTitle = typeof params.title === 'string' && params.title.trim()
    ? params.title.trim().slice(0, 80)
    : existing?.title;

  const record: ChatRevisionRecord = {
    chatId: params.chatId,
    revision: (existing?.revision ?? 0) + 1,
    turnCount: nextTurnCount,
    tokenCount,
    lastWrittenAt: now,
    lastWriterTabId: params.tabId,
    ...(cleanTitle ? { title: cleanTitle } : {}),
  };

  const nextMap: RevisionMap = {
    ...safeMap,
    [params.chatId]: record,
  };

  const limit = Math.max(1, Math.floor(maxEntries));
  const keys = Object.keys(nextMap);
  if (keys.length > limit) {
    const sorted = keys.sort((a, b) => {
      if (a === params.chatId) return -1;
      if (b === params.chatId) return 1;
      const ta = nextMap[a]?.lastWrittenAt ?? 0;
      const tb = nextMap[b]?.lastWrittenAt ?? 0;
      return tb - ta;
    });

    const pruned: RevisionMap = {};
    for (const key of sorted.slice(0, limit)) {
      pruned[key] = nextMap[key];
    }
    return { map: pruned, record };
  }

  return { map: nextMap, record };
}

/**
 * Overwrites/re-baselines a chat's revision watermark to the current tab's exact state.
 */
export function rebaselineRevision(
  map: RevisionMap,
  params: Omit<RecordMutationParams, 'forceTurnCount'>,
  maxEntries = DEFAULT_MAX_REVISION_ENTRIES
): { map: RevisionMap; record: ChatRevisionRecord } {
  return recordMutation(map, { ...params, forceTurnCount: true }, maxEntries);
}

/**
 * Pure stale-tab evaluator with strict anti-false-positive invariants:
 * - Never locks when no stored revision exists or when this tab was the last writer.
 * - Flags `'newer-revision'` whenever another tab bumped `stored.revision` past `localBaseline.revision`.
 * - Flags `'more-turns-remotely'` whenever another tab recorded strictly more turns than this tab renders,
 *   EXCEPT on a fresh single-tab load against an old historical watermark (no recent competing write and
 *   no live peer tab), in which case it requests a clean re-baseline instead of deadlocking.
 */
export function evaluateStaleStatus(params: EvaluateStaleParams): StaleEvaluation {
  const {
    stored,
    localBaseline,
    currentDomTurnCount,
    myTabId,
    isFreshLoad = false,
    hasActivePeerTab = false,
    now = Date.now(),
    recentWriteWindowMs = FRESH_LOAD_RECENT_WRITE_MS,
  } = params;

  if (!stored) {
    return { isStale: false };
  }

  const safeDomTurns = Math.max(0, Math.floor(Number(currentDomTurnCount) || 0));
  const isDifferentTab = stored.lastWriterTabId !== myTabId;

  if (!isDifferentTab) {
    const shouldRebaseline = isFreshLoad && safeDomTurns > 0 && stored.turnCount > safeDomTurns;
    return {
      isStale: false,
      isDifferentTab: false,
      ...(shouldRebaseline ? { shouldRebaseline: true, stored } : {}),
    };
  }

  const refLocalTurns = safeDomTurns > 0 ? safeDomTurns : Math.max(0, localBaseline?.turnCount ?? 0);
  const missingTurns = Math.max(0, stored.turnCount - refLocalTurns);

  if (localBaseline !== null && stored.revision > localBaseline.revision) {
    return {
      isStale: true,
      reason: 'newer-revision',
      stored,
      missingTurns,
      isDifferentTab: true,
    };
  }

  if (safeDomTurns > 0 && stored.turnCount > safeDomTurns) {
    if (isFreshLoad) {
      const ageMs = Math.max(0, now - stored.lastWrittenAt);
      const isRecentRemoteWrite = ageMs <= recentWriteWindowMs;
      if (!isRecentRemoteWrite && !hasActivePeerTab) {
        return {
          isStale: false,
          shouldRebaseline: true,
          stored,
          isDifferentTab: true,
        };
      }
    }

    return {
      isStale: true,
      reason: 'more-turns-remotely',
      stored,
      missingTurns: stored.turnCount - safeDomTurns,
      isDifferentTab: true,
    };
  }

  return { isStale: false, isDifferentTab: true };
}

function formatRelativeAge(lastWrittenAt: number, now: number): string {
  const diffMs = Math.max(0, now - lastWrittenAt);
  const secs = Math.floor(diffMs / 1000);
  if (secs < 10) return 'just now';
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M tokens`;
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1).replace(/\.0$/, '')}K tokens`;
  }
  return `${tokens} tokens`;
}

/**
 * Formats concise human-readable proof text for the Stale Tab Shield card.
 * Uses "Updated in another tab..." only when the stored writer tab differs from `myTabId`.
 */
export function formatStaleSummary(
  evalResult: StaleEvaluation,
  currentDomTurnCount: number,
  now = Date.now(),
  myTabId?: string
): string {
  const stored = evalResult.stored;
  const isDifferentTab =
    typeof myTabId === 'string' && myTabId.length > 0 && stored
      ? stored.lastWriterTabId !== myTabId
      : evalResult.isDifferentTab !== false;

  if (!stored) {
    return isDifferentTab
      ? 'This tab is out of date with another tab. Reload to avoid overwriting newer history.'
      : 'Saved snapshot differs from this tab. Reload to sync with the latest version.';
  }

  const age = formatRelativeAge(stored.lastWrittenAt, now);
  const safeLocalTurns = Math.max(0, Math.floor(Number(currentDomTurnCount) || 0));

  const detailParts: string[] = [];
  if (stored.turnCount > 0) {
    detailParts.push(`${stored.turnCount} ${stored.turnCount === 1 ? 'turn' : 'turns'}`);
  }
  if (stored.tokenCount !== null && stored.tokenCount > 0) {
    detailParts.push(formatCompactTokens(stored.tokenCount));
  }

  const detailSuffix = detailParts.length > 0 ? ` (${detailParts.join(' · ')})` : '';
  const lead = isDifferentTab
    ? `Updated in another tab ${age}${detailSuffix}.`
    : `Saved snapshot differs from this tab (${[age, ...detailParts].join(' · ')}).`;

  if (stored.turnCount > safeLocalTurns && safeLocalTurns > 0) {
    return `${lead} This tab only has ${safeLocalTurns} ${safeLocalTurns === 1 ? 'turn' : 'turns'} in memory.`;
  }
  if (stored.turnCount > 0 && safeLocalTurns === 0) {
    return `${lead} This tab has 0 turns loaded in memory.`;
  }
  return `${lead} This tab is viewing an older revision in memory.`;
}
