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
}

export interface EvaluateStaleParams {
  stored: ChatRevisionRecord | undefined;
  localBaseline: LocalBaseline | null;
  currentDomTurnCount: number;
  myTabId: string;
}

export const DEFAULT_MAX_REVISION_ENTRIES = 200;

/**
 * Pure immutable mutation recorder with monotonic revision increments and LRU pruning.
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
  const highestTurnCount = Math.max(existing?.turnCount ?? 0, normalizedTurnCount);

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
    turnCount: highestTurnCount,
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
 * Pure stale-tab evaluator with strict anti-false-positive invariants:
 * - Never flags a tab when no stored revision exists or when this tab was the last writer.
 * - Flags `'newer-revision'` whenever another tab bumped `stored.revision` past `localBaseline.revision`.
 * - Flags `'more-turns-remotely'` whenever another tab recorded strictly more turns than this tab currently renders.
 */
export function evaluateStaleStatus(params: EvaluateStaleParams): StaleEvaluation {
  const { stored, localBaseline, currentDomTurnCount, myTabId } = params;

  if (!stored || stored.lastWriterTabId === myTabId) {
    return { isStale: false };
  }

  const safeDomTurns = Math.max(0, Math.floor(Number(currentDomTurnCount) || 0));
  const refLocalTurns = safeDomTurns > 0 ? safeDomTurns : Math.max(0, localBaseline?.turnCount ?? 0);
  const missingTurns = Math.max(0, stored.turnCount - refLocalTurns);

  if (localBaseline !== null && stored.revision > localBaseline.revision) {
    return {
      isStale: true,
      reason: 'newer-revision',
      stored,
      missingTurns,
    };
  }

  if (safeDomTurns > 0 && stored.turnCount > safeDomTurns) {
    return {
      isStale: true,
      reason: 'more-turns-remotely',
      stored,
      missingTurns: stored.turnCount - safeDomTurns,
    };
  }

  return { isStale: false };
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
 */
export function formatStaleSummary(
  evalResult: StaleEvaluation,
  currentDomTurnCount: number,
  now = Date.now()
): string {
  const stored = evalResult.stored;
  if (!stored) {
    return 'This tab is out of date with another tab. Reload to avoid overwriting newer history.';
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
  const lead = `Updated in another tab ${age}${detailSuffix}.`;

  if (stored.turnCount > safeLocalTurns && safeLocalTurns > 0) {
    return `${lead} This tab only has ${safeLocalTurns} ${safeLocalTurns === 1 ? 'turn' : 'turns'} in memory.`;
  }
  if (stored.turnCount > 0 && safeLocalTurns === 0) {
    return `${lead} This tab has 0 turns loaded in memory.`;
  }
  return `${lead} This tab is viewing an older revision in memory.`;
}
