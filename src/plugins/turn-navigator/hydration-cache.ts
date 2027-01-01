import { hasFencedCodeBlock } from '../../adapters/aistudio/extraction';
import type { TranscriptTurn } from '../../adapters/aistudio/types';

export const HYDRATION_CACHE_MAX_CHATS = 5;
export const HYDRATION_CACHE_TTL_MS = 15 * 60 * 1000;

export interface CachedTurnEntry {
  /** Stable DOM turn ID when available, otherwise `<index>:<role>`. */
  turnKey: string;
  domId?: string;
  index: number;
  role: 'user' | 'model';
  text: string;
  /** Always captured during hydration so toggling Include Thoughts never forces a rescan. */
  thoughts?: string;
  /** Always captured during hydration so toggling Include Timestamps never forces a rescan. */
  timestamp?: string;
  hasCode: boolean;
  hasAttachment?: boolean;
  /** True only when the turn was actually observed on-screen (not an empty off-screen placeholder). */
  complete: boolean;
  hydratedAt: number;
}

export interface ChatHydrationCacheEntry {
  promptId: string;
  turns: CachedTurnEntry[];
  byDomId: Record<string, CachedTurnEntry>;
  turnCountAtLastHydration: number;
  /** True once explicit hydration (Index chat or Export .md) has populated this entry. */
  hasExplicitHydration: boolean;
  /** Total turn count when this chat last achieved full explicit index coverage. */
  lastFullIndexTurnCount: number;
  updatedAt: number;
}

export interface LiveTurnSnapshot {
  index: number;
  domId?: string;
  turnKey?: string;
  role: 'user' | 'model';
  isRenderedOnScreen: boolean;
  liveText: string;
  livePreview?: string;
  thoughts?: string;
  timestamp?: string;
  hasCode: boolean;
  hasAttachment?: boolean;
  element?: HTMLElement;
}

export type CacheInvalidationReason =
  | 'no-cache'
  | 'expired'
  | 'shrunk-incompatible'
  | 'order-mismatch';

export interface IncrementalHydrationPlan {
  /**
   * Ordered list matching `liveTurns`. Ready turns (either refreshed on-screen or reused from cache)
   * have `virtualized: false`; turns still needing scroll-hydration have `virtualized: true`.
   */
  mergedTurns: TranscriptTurn[];
  /** Sorted 0-based indices of turns that must be scroll-hydrated. */
  turnsToHydrate: number[];
  /** Number of off-screen turns satisfied directly from the cache without scrolling. */
  reusedFromCacheCount: number;
  /** Number of currently rendered on-screen turns refreshed for free from the DOM. */
  refreshedOnScreenCount: number;
  /** True if cache was absent, expired, or partially/fully invalidated by structural changes. */
  cacheInvalidated: boolean;
  invalidationReason?: CacheInvalidationReason;
}

export interface ChatIndexCoverage {
  totalTurns: number;
  indexedCount: number;
  missingCount: number;
  /** Sorted 0-based indices of turns still needing hydration. */
  missingIndices: number[];
  /** True when this chat was previously indexed and new unindexed turns have appeared. */
  isUpdate: boolean;
  /** Action button label when `missingCount > 0` ("Index chat" or "Update index (+N)"). */
  actionLabel: string;
  plan: IncrementalHydrationPlan;
}

export function buildTurnKey(index: number, role: 'user' | 'model', domId?: string): string {
  const cleanId = domId?.trim();
  return cleanId ? cleanId : `${index}:${role}`;
}

export function toLiveTurnSnapshot(turn: TranscriptTurn): LiveTurnSnapshot {
  const domId = turn.domId?.trim() || undefined;
  return {
    index: turn.index,
    ...(domId ? { domId } : {}),
    turnKey: buildTurnKey(turn.index, turn.role, domId),
    role: turn.role,
    isRenderedOnScreen: !turn.virtualized,
    liveText: turn.text,
    livePreview: turn.text ? turn.text.slice(0, 140) : '',
    ...(turn.thought ? { thoughts: turn.thought } : {}),
    ...(turn.timestamp ? { timestamp: turn.timestamp } : {}),
    hasCode: turn.hasCode,
    ...(turn.hasAttachment ? { hasAttachment: true } : {}),
    ...(turn.element ? { element: turn.element } : {}),
  };
}

function normalizeComparableText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function isLiveTurnCompleteOnScreen(live: LiveTurnSnapshot): boolean {
  if (!live.isRenderedOnScreen) return false;
  return (
    live.liveText.trim().length > 0 ||
    Boolean(live.thoughts && live.thoughts.trim().length > 0) ||
    Boolean(live.hasAttachment)
  );
}

function buildTurnFromLive(live: LiveTurnSnapshot, virtualized: boolean): TranscriptTurn {
  return {
    index: live.index,
    ...(live.domId ? { domId: live.domId } : {}),
    role: live.role,
    text: live.liveText,
    ...(live.thoughts ? { thought: live.thoughts } : {}),
    ...(live.timestamp ? { timestamp: live.timestamp } : {}),
    hasCode: virtualized ? false : live.hasCode || hasFencedCodeBlock(live.liveText),
    ...(live.hasAttachment && !virtualized ? { hasAttachment: true } : {}),
    virtualized,
    ...(live.element ? { element: live.element } : {}),
  };
}

function buildTurnFromCache(live: LiveTurnSnapshot, cached: CachedTurnEntry): TranscriptTurn {
  const domId = live.domId ?? cached.domId;
  return {
    index: live.index,
    ...(domId ? { domId } : {}),
    role: live.role,
    text: cached.text,
    ...(cached.thoughts ? { thought: cached.thoughts } : {}),
    ...(cached.timestamp ? { timestamp: cached.timestamp } : {}),
    hasCode: cached.hasCode || hasFencedCodeBlock(cached.text),
    ...(cached.hasAttachment ? { hasAttachment: true } : {}),
    virtualized: false,
    ...(live.element ? { element: live.element } : {}),
  };
}

function isCachedTurnReusable(
  cached: CachedTurnEntry | undefined,
  role: 'user' | 'model'
): cached is CachedTurnEntry {
  if (!cached) return false;
  if (!cached.complete) return false;
  if (cached.role !== role) return false;
  return true;
}

/**
 * Pure incremental hydration planner.
 *
 * Compares the live DOM turn list against a per-chat cache entry:
 * - On-screen rendered turns with complete content are refreshed directly from the DOM for free.
 * - Off-screen turns matching an unexpired, compatible cached entry are reused without scrolling.
 * - Only genuinely missing, newly added, or structurally mismatched off-screen turns are queued
 *   for scroll-hydration.
 */
export function planIncrementalHydration(
  liveTurns: readonly LiveTurnSnapshot[],
  cacheEntry: ChatHydrationCacheEntry | null | undefined,
  nowMs: number = Date.now(),
  ttlMs: number = HYDRATION_CACHE_TTL_MS
): IncrementalHydrationPlan {
  if (liveTurns.length === 0) {
    return {
      mergedTurns: [],
      turnsToHydrate: [],
      reusedFromCacheCount: 0,
      refreshedOnScreenCount: 0,
      cacheInvalidated: false,
    };
  }

  const noCacheOrExpiredReason: CacheInvalidationReason | null = !cacheEntry
    ? 'no-cache'
    : nowMs - cacheEntry.updatedAt >= ttlMs
      ? 'expired'
      : null;

  if (noCacheOrExpiredReason) {
    const mergedTurns: TranscriptTurn[] = [];
    const turnsToHydrate: number[] = [];
    let refreshedOnScreenCount = 0;

    for (const live of liveTurns) {
      if (isLiveTurnCompleteOnScreen(live)) {
        mergedTurns.push(buildTurnFromLive(live, false));
        refreshedOnScreenCount++;
      } else {
        mergedTurns.push(buildTurnFromLive(live, true));
        turnsToHydrate.push(live.index);
      }
    }

    return {
      mergedTurns,
      turnsToHydrate,
      reusedFromCacheCount: 0,
      refreshedOnScreenCount,
      cacheInvalidated: true,
      invalidationReason: noCacheOrExpiredReason,
    };
  }

  const entry = cacheEntry!;
  const cachedTurns = entry.turns;
  const cachedByDomId = entry.byDomId;
  const countShrank = liveTurns.length < entry.turnCountAtLastHydration;

  // Determine earliest positional invalidation index for turns that lack a DOM turn ID.
  let positionalInvalidFrom = Infinity;
  let invalidationReason: CacheInvalidationReason | undefined;

  const overlapLen = Math.min(liveTurns.length, cachedTurns.length);
  for (let i = 0; i < overlapLen; i++) {
    const live = liveTurns[i];
    const cached = cachedTurns[i];
    if (!cached) continue;

    // Role divergence at index i means positional entries from i onward cannot be trusted
    if (live.role !== cached.role) {
      positionalInvalidFrom = Math.min(positionalInvalidFrom, i);
      invalidationReason = 'order-mismatch';
      break;
    }

    // If both carry DOM IDs and they differ at index i, positional order shifted from i onward
    if (live.domId && cached.domId && live.domId !== cached.domId) {
      positionalInvalidFrom = Math.min(positionalInvalidFrom, i);
      invalidationReason = 'order-mismatch';
      break;
    }
  }

  // When total turn count shrank, verify positional alignment for non-domId turns using
  // on-screen content anchors so deletions in the middle never silently serve shifted turns.
  if (countShrank) {
    let lastVerifiedPositionalAnchor = -1;
    let detectedIndexShift = false;

    for (let i = 0; i < liveTurns.length; i++) {
      const live = liveTurns[i];
      if (!isLiveTurnCompleteOnScreen(live)) continue;
      if (live.domId) continue;

      const cached = cachedTurns[i];
      const liveNorm = normalizeComparableText(live.liveText);
      const cachedNorm = cached ? normalizeComparableText(cached.text) : '';

      if (cached && cached.role === live.role && liveNorm && liveNorm === cachedNorm) {
        lastVerifiedPositionalAnchor = i;
      } else if (liveNorm) {
        // Check whether this live text matches a *later* cached turn (proof of earlier deletion)
        const shiftedFromLater = cachedTurns.some(
          (c, cIdx) =>
            cIdx > i &&
            c.role === live.role &&
            normalizeComparableText(c.text) === liveNorm
        );
        if (shiftedFromLater) {
          detectedIndexShift = true;
          break;
        }
        // User edited turn i and truncated subsequent turns: anything after i is invalid
        positionalInvalidFrom = Math.min(positionalInvalidFrom, i + 1);
        invalidationReason = invalidationReason ?? 'shrunk-incompatible';
      }
    }

    if (detectedIndexShift) {
      positionalInvalidFrom = 0;
      invalidationReason = 'shrunk-incompatible';
    } else {
      // Any off-screen positional turn after the last verified on-screen anchor cannot be proven unshifted
      const unverifiedStart = lastVerifiedPositionalAnchor + 1;
      if (unverifiedStart < liveTurns.length) {
        const hasUnanchoredPositionalOffscreen = liveTurns
          .slice(unverifiedStart)
          .some((t) => !t.domId && !isLiveTurnCompleteOnScreen(t));
        if (hasUnanchoredPositionalOffscreen) {
          positionalInvalidFrom = Math.min(positionalInvalidFrom, unverifiedStart);
          invalidationReason = invalidationReason ?? 'shrunk-incompatible';
        }
      }
    }
  }

  const mergedTurns: TranscriptTurn[] = [];
  const turnsToHydrate: number[] = [];
  let reusedFromCacheCount = 0;
  let refreshedOnScreenCount = 0;
  let hadDomIdMismatch = false;

  for (let i = 0; i < liveTurns.length; i++) {
    const live = liveTurns[i];

    // 1. On-screen complete turns are always refreshed directly from the DOM for free.
    if (isLiveTurnCompleteOnScreen(live)) {
      mergedTurns.push(buildTurnFromLive(live, false));
      refreshedOnScreenCount++;
      continue;
    }

    // 2. Off-screen turn with a DOM ID: match strictly by DOM ID first.
    if (live.domId) {
      const byId = cachedByDomId[live.domId];
      if (isCachedTurnReusable(byId, live.role)) {
        mergedTurns.push(buildTurnFromCache(live, byId));
        reusedFromCacheCount++;
        continue;
      }
      if (cachedTurns[i]?.domId && cachedTurns[i].domId !== live.domId) {
        hadDomIdMismatch = true;
      }
      mergedTurns.push(buildTurnFromLive(live, true));
      turnsToHydrate.push(live.index);
      continue;
    }

    // 3. Off-screen turn without a DOM ID: match positionally by index + role when order is intact.
    if (i < positionalInvalidFrom) {
      const positional = cachedTurns[i];
      if (
        positional &&
        !positional.domId &&
        isCachedTurnReusable(positional, live.role)
      ) {
        mergedTurns.push(buildTurnFromCache(live, positional));
        reusedFromCacheCount++;
        continue;
      }
    }

    mergedTurns.push(buildTurnFromLive(live, true));
    turnsToHydrate.push(live.index);
  }

  if (hadDomIdMismatch && !invalidationReason) {
    invalidationReason = 'order-mismatch';
  }

  return {
    mergedTurns,
    turnsToHydrate,
    reusedFromCacheCount,
    refreshedOnScreenCount,
    cacheInvalidated: Boolean(invalidationReason),
    ...(invalidationReason ? { invalidationReason } : {}),
  };
}

/**
 * Computes search-index coverage stats for the current chat against its in-memory
 * cache entry, distinguishing first-time indexing (`Index chat`) from incremental
 * updates after new turns arrive (`Update index (+N)`).
 */
export function computeIndexCoverage(
  liveTurns: readonly LiveTurnSnapshot[],
  cacheEntry: ChatHydrationCacheEntry | null | undefined,
  nowMs: number = Date.now(),
  ttlMs: number = HYDRATION_CACHE_TTL_MS
): ChatIndexCoverage {
  const plan = planIncrementalHydration(liveTurns, cacheEntry, nowMs, ttlMs);
  const totalTurns = liveTurns.length;
  const missingIndices = plan.turnsToHydrate;
  const missingCount = missingIndices.length;
  const indexedCount = Math.max(0, totalTurns - missingCount);

  const isUpdate =
    missingCount > 0 &&
    Boolean(cacheEntry) &&
    !plan.cacheInvalidated &&
    cacheEntry!.hasExplicitHydration &&
    cacheEntry!.lastFullIndexTurnCount > 0 &&
    totalTurns > cacheEntry!.lastFullIndexTurnCount;

  const actionLabel =
    missingCount === 0
      ? ''
      : isUpdate
        ? `Update index (+${missingCount})`
        : 'Index chat';

  return {
    totalTurns,
    indexedCount,
    missingCount,
    missingIndices,
    isUpdate,
    actionLabel,
    plan,
  };
}

/**
 * Merges newly scroll-hydrated turns on top of an existing plan's merged turns so cached turns,
 * freshly hydrated turns, and live on-screen turns combine into one complete ordered list.
 */
export function mergeHydratedTurns(
  plannedTurns: readonly TranscriptTurn[],
  hydratedSnapshot: readonly TranscriptTurn[]
): TranscriptTurn[] {
  const total = Math.max(plannedTurns.length, hydratedSnapshot.length);
  const out: TranscriptTurn[] = [];
  for (let i = 0; i < total; i++) {
    const planned = plannedTurns[i];
    const fresh = hydratedSnapshot[i];

    if (fresh && !fresh.virtualized) {
      const hasAttachment = Boolean(fresh.hasAttachment || planned?.hasAttachment);
      out.push({
        ...fresh,
        index: i,
        thought: fresh.thought ?? planned?.thought,
        timestamp: fresh.timestamp ?? planned?.timestamp,
        ...(hasAttachment ? { hasAttachment: true } : {}),
        hasCode: fresh.hasCode || hasFencedCodeBlock(fresh.text),
      });
    } else if (planned && !planned.virtualized) {
      out.push({
        ...planned,
        index: i,
        hasCode: planned.hasCode || hasFencedCodeBlock(planned.text),
        element: fresh?.element ?? planned.element,
      });
    } else if (fresh) {
      out.push({ ...fresh, index: i, hasCode: false });
    } else if (planned) {
      out.push({ ...planned, index: i, hasCode: false });
    }
  }
  return out;
}

/**
 * In-memory per-chat LRU hydration cache (max 5 chats, 15-minute TTL by default).
 * Isolated cleanly per `promptId`.
 */
export class ChatHydrationCache {
  private readonly maxChats: number;
  private readonly ttlMs: number;
  private readonly entries = new Map<string, ChatHydrationCacheEntry>();

  constructor(opts: { maxChats?: number; ttlMs?: number } = {}) {
    this.maxChats = Math.max(1, opts.maxChats ?? HYDRATION_CACHE_MAX_CHATS);
    this.ttlMs = Math.max(1, opts.ttlMs ?? HYDRATION_CACHE_TTL_MS);
  }

  getTtlMs(): number {
    return this.ttlMs;
  }

  size(): number {
    return this.entries.size;
  }

  keys(): string[] {
    return Array.from(this.entries.keys());
  }

  peek(promptId: string, nowMs: number = Date.now()): ChatHydrationCacheEntry | null {
    const entry = this.entries.get(promptId);
    if (!entry) return null;
    if (nowMs - entry.updatedAt >= this.ttlMs) {
      this.entries.delete(promptId);
      return null;
    }
    return entry;
  }

  get(promptId: string, nowMs: number = Date.now()): ChatHydrationCacheEntry | null {
    const entry = this.peek(promptId, nowMs);
    if (!entry) return null;
    // Refresh LRU recency
    this.entries.delete(promptId);
    this.entries.set(promptId, entry);
    return entry;
  }

  hasValidCache(promptId: string, nowMs: number = Date.now()): boolean {
    return this.peek(promptId, nowMs) !== null;
  }

  setFromTurns(
    promptId: string,
    turns: readonly TranscriptTurn[],
    nowMs: number = Date.now(),
    opts: { explicit?: boolean } = {}
  ): ChatHydrationCacheEntry {
    const prev = this.peek(promptId, nowMs);
    const explicit = opts.explicit ?? true;
    const cachedTurns: CachedTurnEntry[] = [];
    const byDomId: Record<string, CachedTurnEntry> = {};

    for (let i = 0; i < turns.length; i++) {
      const turn = turns[i];
      const domId = turn.domId?.trim() || undefined;
      const turnKey = buildTurnKey(i, turn.role, domId);
      const complete = !turn.virtualized;

      const prevMatch =
        (domId ? prev?.byDomId[domId] : undefined) ??
        (prev?.turns[i]?.turnKey === turnKey ? prev.turns[i] : undefined);

      const unchanged =
        Boolean(prevMatch) &&
        prevMatch!.complete === complete &&
        prevMatch!.text === turn.text &&
        prevMatch!.thoughts === turn.thought &&
        prevMatch!.timestamp === turn.timestamp &&
        Boolean(prevMatch!.hasAttachment) === Boolean(turn.hasAttachment);

      const item: CachedTurnEntry = {
        turnKey,
        ...(domId ? { domId } : {}),
        index: i,
        role: turn.role,
        text: turn.text,
        ...(turn.thought ? { thoughts: turn.thought } : {}),
        ...(turn.timestamp ? { timestamp: turn.timestamp } : {}),
        hasCode: complete ? turn.hasCode || hasFencedCodeBlock(turn.text) : false,
        ...(complete && turn.hasAttachment ? { hasAttachment: true } : {}),
        complete,
        hydratedAt: unchanged && prevMatch ? prevMatch.hydratedAt : nowMs,
      };
      cachedTurns.push(item);
      if (domId) {
        byDomId[domId] = item;
      }
    }

    const hasExplicitHydration = explicit || Boolean(prev?.hasExplicitHydration);
    const allComplete = cachedTurns.length > 0 && cachedTurns.every((t) => t.complete);
    let lastFullIndexTurnCount = 0;
    if (allComplete && hasExplicitHydration) {
      lastFullIndexTurnCount = cachedTurns.length;
    } else if (
      prev &&
      prev.lastFullIndexTurnCount > 0 &&
      cachedTurns.length >= prev.lastFullIndexTurnCount
    ) {
      lastFullIndexTurnCount = prev.lastFullIndexTurnCount;
    }

    const entry: ChatHydrationCacheEntry = {
      promptId,
      turns: cachedTurns,
      byDomId,
      turnCountAtLastHydration: turns.length,
      hasExplicitHydration,
      lastFullIndexTurnCount,
      updatedAt: nowMs,
    };

    this.entries.delete(promptId);
    this.entries.set(promptId, entry);

    while (this.entries.size > this.maxChats) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }

    return entry;
  }

  /**
   * Passively records currently rendered on-screen turns into the in-memory LRU cache
   * without triggering scrolling or marking the chat as explicitly full-indexed.
   */
  observeRenderedTurns(
    promptId: string,
    mergedTurns: readonly TranscriptTurn[],
    nowMs: number = Date.now()
  ): ChatHydrationCacheEntry | null {
    if (!mergedTurns.some((t) => !t.virtualized)) {
      return this.peek(promptId, nowMs);
    }
    return this.setFromTurns(promptId, mergedTurns, nowMs, { explicit: false });
  }

  invalidate(promptId: string): void {
    this.entries.delete(promptId);
  }

  clear(): void {
    this.entries.clear();
  }
}

/**
 * Formats byte size of a UTF-8 string cleanly (e.g. `142.8 KB`, `840 B`, `1.24 MB`).
 */
export function formatMarkdownByteSize(text: string): string {
  const bytes =
    typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).length : text.length;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
