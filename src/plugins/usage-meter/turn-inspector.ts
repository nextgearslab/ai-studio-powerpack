import { computeCosts } from './pricing';
import type { ModelPricingRate, TurnRecord, TurnStatus } from './types';

export const NO_CHAT_LINK_LABEL = 'No chat link recorded for this turn';

const NON_PROMPT_SLUGS = new Set([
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
  'settings',
  'prompts',
]);

const PLACEHOLDER_TITLES = new Set([
  'unknown',
  'untitled prompt',
  'untitled chat',
  'untitled',
  'google ai studio',
  'ai studio',
  'new chat',
  'new prompt',
]);

export interface LineageNodeLike {
  id?: string;
  title?: string;
}

export interface LineageEdgeLike {
  fromId?: string;
  toId?: string;
}

export interface LineageStoreLike {
  nodes?: Record<string, LineageNodeLike>;
  edges?: LineageEdgeLike[];
}

export interface HandoffHistoryLike {
  sourceId?: string | null;
  sourceTitle?: string;
}

export interface PinnedChatLike {
  id?: string;
  title?: string;
}

export interface ChatMetadataSources {
  currentPagePromptId?: string | null;
  currentPageTitle?: string | null;
  lineageData?: LineageStoreLike | null;
  handoffHistory?: readonly HandoffHistoryLike[] | null;
  pinnedChats?: readonly PinnedChatLike[] | null;
  learnedRoutes?: Record<string, string> | null;
}

export interface TurnChatMetadata {
  promptId: string | null;
  title: string | null;
  inLineage: boolean;
  lineageRootId?: string;
}

export interface TurnInspectorViewModel {
  turnId: string;
  promptId: string | null;
  chatMatchKey: string;
  displayTitle: string;
  hasChatLink: boolean;
  chatUrl: string | null;
  inLineage: boolean;
  lineageRootId?: string;
  timestampText: string;
  model: string;
  inTok: number;
  outTok: number;
  thinkTok: number;
  rawTok: number;
  w5Tok: number;
  costUncachedUsd: number;
  costCached75Usd: number;
  status: TurnStatus;
  statusLabel: string;
  source: string;
  note: string;
  todayTurnsInChat: number;
}

/**
 * Validates that a turn's `promptId` is a real persistent AI Studio prompt ID
 * (excluding `session:*`, `new_chat`, and reserved routes).
 */
export function normalizeInspectablePromptId(promptId?: string | null): string | null {
  if (!promptId || typeof promptId !== 'string') return null;
  const cleaned = promptId.trim().replace(/^prompts\//i, '');
  if (!cleaned) return null;
  if (cleaned.startsWith('session:')) return null;
  if (NON_PROMPT_SLUGS.has(cleaned.toLowerCase())) return null;
  return cleaned;
}

export function isMeaningfulChatTitle(
  rawTitle: string | null | undefined,
  promptId?: string | null
): boolean {
  if (!rawTitle || typeof rawTitle !== 'string') return false;
  const trimmed = rawTitle.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (PLACEHOLDER_TITLES.has(lower)) return false;
  if (lower.startsWith('session:')) return false;
  if (promptId && trimmed === promptId) return false;
  return true;
}

export function formatFallbackChatTitle(promptId: string): string {
  const shortId = promptId.length > 10 ? promptId.slice(0, 8) : promptId;
  return `Chat ${shortId}`;
}

export function getTurnChatMatchKey(
  turn: Pick<TurnRecord, 'id' | 'promptId' | 'chatId'>
): string {
  const pid = normalizeInspectablePromptId(turn.promptId);
  if (pid) return `prompt:${pid}`;
  const cid = typeof turn.chatId === 'string' ? turn.chatId.trim() : '';
  if (cid && cid !== 'unknown') return `chat:${cid}`;
  return `turn:${turn.id}`;
}

export function isTurnInSameChat(
  turn: Pick<TurnRecord, 'id' | 'promptId' | 'chatId'>,
  targetMatchKey: string
): boolean {
  if (!targetMatchKey) return false;
  if (getTurnChatMatchKey(turn) === targetMatchKey) return true;
  if (targetMatchKey.startsWith('prompt:')) {
    const pid = targetMatchKey.slice('prompt:'.length);
    if (turn.chatId && turn.chatId.trim() === pid) return true;
  } else if (targetMatchKey.startsWith('chat:')) {
    const cid = targetMatchKey.slice('chat:'.length);
    const pid = normalizeInspectablePromptId(turn.promptId);
    if (pid && pid === cid) return true;
  }
  return false;
}

export function countTodayTurnsInSameChat(
  targetTurn: Pick<TurnRecord, 'id' | 'promptId' | 'chatId'>,
  todayTurns: readonly Pick<TurnRecord, 'id' | 'promptId' | 'chatId'>[]
): number {
  const key = getTurnChatMatchKey(targetTurn);
  let count = 0;
  for (const t of todayTurns) {
    if (isTurnInSameChat(t, key)) count++;
  }
  return Math.max(1, count);
}

function findLineageRootId(
  promptId: string,
  edges: readonly LineageEdgeLike[]
): string {
  const incoming = new Map<string, string[]>();
  for (const edge of edges) {
    if (
      typeof edge?.fromId === 'string' &&
      typeof edge?.toId === 'string' &&
      edge.fromId &&
      edge.toId &&
      edge.fromId !== edge.toId
    ) {
      const list = incoming.get(edge.toId);
      if (list) list.push(edge.fromId);
      else incoming.set(edge.toId, [edge.fromId]);
    }
  }

  let current = promptId;
  const visited = new Set<string>([current]);
  while (true) {
    const parents = incoming.get(current);
    if (!parents || parents.length === 0) break;
    const nextParent = parents.find((p) => !visited.has(p));
    if (!nextParent) break;
    visited.add(nextParent);
    current = nextParent;
  }
  return current;
}

function findTitleInLearnedRoutes(
  promptId: string,
  learnedRoutes: Record<string, string> | null | undefined
): string | null {
  if (!learnedRoutes || typeof learnedRoutes !== 'object') return null;
  const suffix = `/prompts/${promptId}`;
  for (const [label, routePath] of Object.entries(learnedRoutes)) {
    if (typeof routePath !== 'string') continue;
    const normalizedPath = routePath.split(/[?#]/)[0].replace(/\/+$/, '');
    if (normalizedPath.endsWith(suffix) && isMeaningfulChatTitle(label, promptId)) {
      return label.trim();
    }
  }
  return null;
}

/**
 * Resolves chat title & lineage membership on-demand from decoupled read-only metadata sources
 * without ever reading or storing titles on `TurnRecord`.
 */
export function resolveChatMetadataFromSources(
  rawPromptId: string | null | undefined,
  sources: ChatMetadataSources
): TurnChatMetadata {
  const promptId = normalizeInspectablePromptId(rawPromptId);
  if (!promptId) {
    return {
      promptId: null,
      title: null,
      inLineage: false,
    };
  }

  const lineageEdges = Array.isArray(sources.lineageData?.edges)
    ? sources.lineageData.edges
    : [];
  const inLineage = lineageEdges.some(
    (e) => e && e.fromId && e.toId && e.fromId !== e.toId && (e.fromId === promptId || e.toId === promptId)
  );
  const lineageRootId = inLineage ? findLineageRootId(promptId, lineageEdges) : undefined;

  let title: string | null = null;

  const lineageNodeTitle = sources.lineageData?.nodes?.[promptId]?.title;
  if (isMeaningfulChatTitle(lineageNodeTitle, promptId)) {
    title = lineageNodeTitle!.trim();
  }

  if (!title && Array.isArray(sources.pinnedChats)) {
    const pin = sources.pinnedChats.find((p) => p && p.id === promptId);
    if (isMeaningfulChatTitle(pin?.title, promptId)) {
      title = pin!.title!.trim();
    }
  }

  if (
    !title &&
    normalizeInspectablePromptId(sources.currentPagePromptId) === promptId &&
    isMeaningfulChatTitle(sources.currentPageTitle, promptId)
  ) {
    title = sources.currentPageTitle!.trim();
  }

  if (!title && Array.isArray(sources.handoffHistory)) {
    const entry = sources.handoffHistory.find((h) => h && h.sourceId === promptId);
    if (isMeaningfulChatTitle(entry?.sourceTitle, promptId)) {
      title = entry!.sourceTitle!.trim();
    }
  }

  if (!title) {
    title = findTitleInLearnedRoutes(promptId, sources.learnedRoutes);
  }

  return {
    promptId,
    title,
    inLineage,
    ...(lineageRootId ? { lineageRootId } : {}),
  };
}

function statusLabelForTurn(turn: Pick<TurnRecord, 'status' | 'note'>): string {
  if (turn.status === 'rate_limited') return turn.note || 'limit';
  if (turn.status === 'safety_block') return 'safety';
  if (turn.status === 'canceled') return 'canceled';
  if (turn.status === 'crash_5xx') return turn.note || '5xx';
  return 'ok';
}

export function buildTurnInspectorViewModel(
  turn: TurnRecord,
  todayTurns: readonly TurnRecord[],
  metadata: TurnChatMetadata,
  customPricing?: Record<string, ModelPricingRate>
): TurnInspectorViewModel {
  const promptId = normalizeInspectablePromptId(metadata.promptId ?? turn.promptId);
  const hasChatLink = Boolean(promptId);
  const displayTitle = !promptId
    ? NO_CHAT_LINK_LABEL
    : isMeaningfulChatTitle(metadata.title, promptId)
      ? metadata.title!.trim()
      : formatFallbackChatTitle(promptId);

  const inTok = Math.max(0, Math.round(turn.inTok || 0));
  const outTok = Math.max(0, Math.round(turn.outTok || 0));
  const thinkTok = Math.max(0, Math.round(turn.thinkTok || 0));
  const rawTok = inTok + outTok + thinkTok;
  const w5Tok = inTok + 5 * (outTok + thinkTok);
  const costs = computeCosts(turn.model, inTok, outTok, thinkTok, customPricing);

  return {
    turnId: turn.id,
    promptId,
    chatMatchKey: getTurnChatMatchKey(turn),
    displayTitle,
    hasChatLink,
    chatUrl: promptId ? `/prompts/${encodeURIComponent(promptId)}` : null,
    inLineage: Boolean(promptId && metadata.inLineage),
    ...(promptId && metadata.inLineage && metadata.lineageRootId
      ? { lineageRootId: metadata.lineageRootId }
      : {}),
    timestampText: new Date(turn.ts).toLocaleString([], {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    model: turn.model || 'unknown',
    inTok,
    outTok,
    thinkTok,
    rawTok,
    w5Tok,
    costUncachedUsd: costs.costUncached,
    costCached75Usd: costs.costCached75,
    status: turn.status,
    statusLabel: statusLabelForTurn(turn),
    source: turn.source || 'unknown',
    note: turn.note || '',
    todayTurnsInChat: countTodayTurnsInSameChat(turn, todayTurns),
  };
}
