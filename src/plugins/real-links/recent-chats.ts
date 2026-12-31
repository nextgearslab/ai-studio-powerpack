import { normalizeChatStatsMap } from '../handoff-workflow/chat-stats';
import {
  flattenChainSteps,
  getLineageChains,
  isPlaceholderTitle,
  normalizeLineageStore,
  stripTransferPrefix,
  type LineageStore,
} from '../handoff-workflow/lineage';
import {
  buildPromptHref,
  isChatPinned,
  normalizePinnedChats,
  type PinnedChat,
} from './pins';

export const RECENTS_DATA_KEY = 'recents';
export const MAX_RECENT_CHATS = 30;
export const DEFAULT_RECENT_DROPDOWN_LIMIT = 8;

const MAX_RECENT_TITLE_CHARS = 120;

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const RESERVED_PROMPT_SLUGS = new Set([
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

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface RecentChatEntry {
  promptId: string;
  title: string;
  updatedAt: number; // epoch ms
}

export interface UpsertRecentChatOptions {
  /** When true, explicitly updates `updatedAt` to `entry.updatedAt` (when valid) even if older than stored. */
  touch?: boolean;
}

export interface RecentDropdownItem {
  promptId: string;
  title: string;
  href: string;
  updatedAt: number;
  chainCount: number;
  chainRootId: string | null;
  memberIds: string[];
  isActive: boolean;
  isPinned: boolean;
}

export interface BuildRecentDropdownOptions {
  recents: readonly RecentChatEntry[];
  lineage?: LineageStore | null;
  pins?: readonly PinnedChat[] | null;
  activePromptId?: string | null;
  limit?: number;
}

export function isValidRecentPromptId(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (FORBIDDEN_KEYS.has(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('session:')) return false;
  if (RESERVED_PROMPT_SLUGS.has(lower)) return false;
  return true;
}

export function isGenericRecentTitle(
  title: string | null | undefined,
  promptId?: string
): boolean {
  return isPlaceholderTitle(title, promptId);
}

function sanitizeRecentTitle(raw: unknown, promptId: string): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_RECENT_TITLE_CHARS);
  if (!cleaned || isGenericRecentTitle(cleaned, promptId)) {
    return '';
  }
  return cleaned;
}

function sanitizeTimestamp(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return 0;
  }
  return Math.round(raw);
}

function clampMaxEntries(maxEntries: number): number {
  if (!Number.isFinite(maxEntries) || maxEntries < 1) {
    return MAX_RECENT_CHATS;
  }
  return Math.floor(maxEntries);
}

function mergeSingleEntry(
  existing: RecentChatEntry | undefined,
  promptId: string,
  incomingTitle: string,
  incomingTs: number,
  touch = false
): RecentChatEntry {
  if (!existing) {
    return {
      promptId,
      title: incomingTitle,
      updatedAt: incomingTs,
    };
  }

  const existingRealTitle = sanitizeRecentTitle(existing.title, promptId);
  const nextTitle = incomingTitle || existingRealTitle;
  const nextUpdatedAt =
    touch && incomingTs > 0 ? incomingTs : Math.max(existing.updatedAt, incomingTs);

  return {
    promptId,
    title: nextTitle,
    updatedAt: nextUpdatedAt,
  };
}

function sortAndTrimRecents(
  entries: readonly RecentChatEntry[],
  maxEntries: number
): RecentChatEntry[] {
  const cap = clampMaxEntries(maxEntries);
  const decorated = entries.map((entry, idx) => ({ entry, idx }));
  decorated.sort((a, b) => {
    if (b.entry.updatedAt !== a.entry.updatedAt) {
      return b.entry.updatedAt - a.entry.updatedAt;
    }
    return a.idx - b.idx;
  });
  return decorated.slice(0, cap).map((d) => d.entry);
}

/**
 * Safely normalizes persisted or untrusted storage data into a bounded,
 * deduplicated, newest-first array of `RecentChatEntry` items.
 */
export function normalizeRecentChats(
  raw: unknown,
  maxEntries: number = MAX_RECENT_CHATS
): RecentChatEntry[] {
  if (!Array.isArray(raw)) return [];

  const byId = new Map<string, RecentChatEntry>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Partial<RecentChatEntry>;
    if (!isValidRecentPromptId(rec.promptId)) continue;
    const promptId = rec.promptId.trim();
    const title = sanitizeRecentTitle(rec.title, promptId);
    const updatedAt = sanitizeTimestamp(rec.updatedAt);
    byId.set(promptId, mergeSingleEntry(byId.get(promptId), promptId, title, updatedAt, false));
  }

  return sortAndTrimRecents(Array.from(byId.values()), maxEntries);
}

/**
 * Inserts or updates a single recent chat entry:
 * - Prefers newer timestamps (or explicitly updates when `options.touch` is true).
 * - Preserves an existing real title rather than overwriting it with empty/generic strings.
 * - Sorts newest-first and trims to `maxEntries`.
 */
export function upsertRecentChat(
  list: readonly RecentChatEntry[],
  entry: Partial<RecentChatEntry> & { promptId: string },
  maxEntries: number = MAX_RECENT_CHATS,
  options?: UpsertRecentChatOptions
): RecentChatEntry[] {
  const normalized = normalizeRecentChats(list, Math.max(clampMaxEntries(maxEntries), list.length || 1));
  if (!entry || typeof entry !== 'object' || !isValidRecentPromptId(entry.promptId)) {
    return sortAndTrimRecents(normalized, maxEntries);
  }

  const promptId = entry.promptId.trim();
  const incomingTitle = sanitizeRecentTitle(entry.title, promptId);
  const incomingTs = sanitizeTimestamp(entry.updatedAt);
  const touch = Boolean(options?.touch);

  const byId = new Map<string, RecentChatEntry>();
  for (const item of normalized) {
    byId.set(item.promptId, item);
  }

  const merged = mergeSingleEntry(byId.get(promptId), promptId, incomingTitle, incomingTs, touch);
  // Delete and re-insert at front for stable tie-breaking favoring the freshly upserted chat
  byId.delete(promptId);
  const ordered = [merged, ...Array.from(byId.values())];
  return sortAndTrimRecents(ordered, maxEntries);
}

/**
 * Batch-merges incoming recent entries (e.g. from `/library` scrapes or `chatStats` bootstrap)
 * into an existing list, preserving newer timestamps and real titles, sorted newest-first.
 */
export function mergeRecentChats(
  existing: readonly RecentChatEntry[],
  incoming: readonly RecentChatEntry[],
  maxEntries: number = MAX_RECENT_CHATS
): RecentChatEntry[] {
  const cap = clampMaxEntries(maxEntries);
  const byId = new Map<string, RecentChatEntry>();

  for (const item of normalizeRecentChats(existing, Math.max(cap, existing.length || 1))) {
    byId.set(item.promptId, item);
  }

  if (Array.isArray(incoming)) {
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object' || !isValidRecentPromptId(raw.promptId)) continue;
      const promptId = raw.promptId.trim();
      const incomingTitle = sanitizeRecentTitle(raw.title, promptId);
      const incomingTs = sanitizeTimestamp(raw.updatedAt);
      byId.set(
        promptId,
        mergeSingleEntry(byId.get(promptId), promptId, incomingTitle, incomingTs, false)
      );
    }
  }

  return sortAndTrimRecents(Array.from(byId.values()), cap);
}

/**
 * Defensively converts a read-only `handoff-workflow:chatStats` snapshot into
 * `RecentChatEntry[]`, enriching titles from optional `lineage` and `pins` stores.
 */
export function extractRecentChatsFromChatStats(
  rawChatStats: unknown,
  lineage?: LineageStore | null,
  pins?: readonly PinnedChat[] | null,
  maxEntries: number = MAX_RECENT_CHATS
): RecentChatEntry[] {
  const statsMap = normalizeChatStatsMap(rawChatStats);
  const normalizedLineage = lineage ? normalizeLineageStore(lineage) : null;
  const normalizedPins = pins ? normalizePinnedChats(pins) : [];
  const pinTitleById = new Map<string, string>();
  for (const pin of normalizedPins) {
    const candidate = sanitizeRecentTitle(pin.customLabel || pin.title, pin.id);
    if (candidate) {
      pinTitleById.set(pin.id, candidate);
    }
  }

  const extracted: RecentChatEntry[] = [];
  for (const stats of Object.values(statsMap)) {
    if (!isValidRecentPromptId(stats.promptId)) continue;
    const promptId = stats.promptId.trim();
    const updatedAt = sanitizeTimestamp(stats.lastActiveAt || stats.firstSeenAt);
    if (updatedAt <= 0) continue;

    const lineageTitle = normalizedLineage?.nodes?.[promptId]?.title;
    const cleanLineageTitle = lineageTitle
      ? sanitizeRecentTitle(stripTransferPrefix(lineageTitle) || lineageTitle, promptId)
      : '';
    const title = cleanLineageTitle || pinTitleById.get(promptId) || '';

    extracted.push({ promptId, title, updatedAt });
  }

  return sortAndTrimRecents(extracted, maxEntries);
}

export function areRecentChatListsEqual(
  a: readonly RecentChatEntry[],
  b: readonly RecentChatEntry[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].promptId !== b[i].promptId ||
      a[i].title !== b[i].title ||
      a[i].updatedAt !== b[i].updatedAt
    ) {
      return false;
    }
  }
  return true;
}

interface ChainLookupEntry {
  rootId: string;
  latestNodeId: string;
  memberIds: string[];
  chainCount: number;
}

function resolveDisplayTitle(
  promptId: string,
  entryTitle: string,
  lineage: LineageStore | null,
  pinById: Map<string, PinnedChat>
): string {
  const cleanEntry = sanitizeRecentTitle(entryTitle, promptId);
  if (cleanEntry) return cleanEntry;

  const nodeTitle = lineage?.nodes?.[promptId]?.title;
  if (nodeTitle) {
    const cleanNode = sanitizeRecentTitle(stripTransferPrefix(nodeTitle) || nodeTitle, promptId);
    if (cleanNode) return cleanNode;
  }

  const pin = pinById.get(promptId);
  if (pin) {
    const cleanPin = sanitizeRecentTitle(pin.customLabel || pin.title, promptId);
    if (cleanPin) return cleanPin;
  }

  return promptId;
}

/**
 * Builds the sidebar History dropdown view model:
 * - Deduplicates chats sharing a lineage chain into ONE row representing the latest chat
 *   in that chain (by highest `updatedAt`, falling back to lineage head).
 * - Preserves chronological newest-first order (keeping pinned chats in order with `isPinned`).
 * - Flags `isActive` and lineage-aware `isPinned`, and slices to `limit`.
 */
export function buildRecentDropdownItems(
  options: BuildRecentDropdownOptions
): RecentDropdownItem[] {
  const limit =
    typeof options.limit === 'number' && Number.isFinite(options.limit)
      ? Math.max(0, Math.floor(options.limit))
      : DEFAULT_RECENT_DROPDOWN_LIMIT;
  if (limit === 0) return [];

  const normalizedRecents = normalizeRecentChats(
    options.recents,
    Math.max(MAX_RECENT_CHATS, options.recents?.length ?? 0)
  );
  if (normalizedRecents.length === 0) return [];

  const normalizedLineage = options.lineage ? normalizeLineageStore(options.lineage) : null;
  const normalizedPins = options.pins ? normalizePinnedChats(options.pins) : [];
  const activeId = typeof options.activePromptId === 'string' ? options.activePromptId.trim() : '';

  const pinById = new Map<string, PinnedChat>();
  for (const pin of normalizedPins) {
    pinById.set(pin.id, pin);
  }

  // Index multi-chat lineage chains by member promptId
  const chainByMemberId = new Map<string, ChainLookupEntry>();
  if (normalizedLineage && normalizedLineage.edges.length > 0) {
    const chains = getLineageChains(normalizedLineage);
    for (const chain of chains) {
      if (chain.nodeIds.length <= 1) continue;
      const orderedSteps = flattenChainSteps(chain);
      const memberIds =
        orderedSteps.length > 0 ? orderedSteps.map((s) => s.node.id) : [...chain.nodeIds];
      const info: ChainLookupEntry = {
        rootId: chain.rootNode.id,
        latestNodeId: chain.latestNodeId,
        memberIds,
        chainCount: memberIds.length,
      };
      for (const memberId of memberIds) {
        chainByMemberId.set(memberId, info);
      }
    }
  }

  // Group recents by chain (or standalone promptId)
  const grouped = new Map<
    string,
    { chain: ChainLookupEntry | null; entries: RecentChatEntry[]; firstIndex: number }
  >();

  normalizedRecents.forEach((entry, idx) => {
    const chain = chainByMemberId.get(entry.promptId) ?? null;
    const key = chain ? `chain:${chain.rootId}` : `single:${entry.promptId}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.entries.push(entry);
    } else {
      grouped.set(key, { chain, entries: [entry], firstIndex: idx });
    }
  });

  const items: Array<{ item: RecentDropdownItem; firstIndex: number }> = [];

  for (const group of grouped.values()) {
    const { chain, entries, firstIndex } = group;

    if (!chain) {
      const entry = entries[0];
      const title = resolveDisplayTitle(entry.promptId, entry.title, normalizedLineage, pinById);
      const isPinned =
        pinById.has(entry.promptId) ||
        isChatPinned(normalizedPins, entry.promptId, normalizedLineage);
      items.push({
        firstIndex,
        item: {
          promptId: entry.promptId,
          title,
          href: buildPromptHref(entry.promptId),
          updatedAt: entry.updatedAt,
          chainCount: 1,
          chainRootId: null,
          memberIds: [entry.promptId],
          isActive: Boolean(activeId && entry.promptId === activeId),
          isPinned,
        },
      });
      continue;
    }

    // Pick latest chat in this chain: highest updatedAt, falling back to lineage head
    const sortedMembers = [...entries].sort((a, b) => {
      if (b.updatedAt !== a.updatedAt) {
        return b.updatedAt - a.updatedAt;
      }
      const aIsHead = a.promptId === chain.latestNodeId ? 1 : 0;
      const bIsHead = b.promptId === chain.latestNodeId ? 1 : 0;
      if (bIsHead !== aIsHead) {
        return bIsHead - aIsHead;
      }
      return chain.memberIds.indexOf(b.promptId) - chain.memberIds.indexOf(a.promptId);
    });

    const winner = sortedMembers[0];
    const useHeadFallback =
      winner.updatedAt <= 0 &&
      Boolean(chain.latestNodeId) &&
      Boolean(normalizedLineage?.nodes?.[chain.latestNodeId]);
    const repPromptId = useHeadFallback ? chain.latestNodeId : winner.promptId;
    const repEntry = entries.find((e) => e.promptId === repPromptId) ?? winner;
    const title = resolveDisplayTitle(repPromptId, repEntry.title, normalizedLineage, pinById);
    const isActive = Boolean(
      activeId && (repPromptId === activeId || chain.memberIds.includes(activeId))
    );
    const isPinned =
      chain.memberIds.some((id) => pinById.has(id)) ||
      isChatPinned(normalizedPins, repPromptId, normalizedLineage);

    items.push({
      firstIndex,
      item: {
        promptId: repPromptId,
        title,
        href: buildPromptHref(repPromptId),
        updatedAt: winner.updatedAt,
        chainCount: chain.chainCount,
        chainRootId: chain.rootId,
        memberIds: [...chain.memberIds],
        isActive,
        isPinned,
      },
    });
  }

  items.sort((a, b) => {
    if (b.item.updatedAt !== a.item.updatedAt) {
      return b.item.updatedAt - a.item.updatedAt;
    }
    return a.firstIndex - b.firstIndex;
  });

  return items.slice(0, limit).map((d) => d.item);
}

/**
 * Formats a compact relative age for sidebar recent-chat rows:
 * `now`, `4m`, `2h`, `3d`, or `Dec 29`.
 */
export function formatCompactAge(
  timestampMs: number,
  nowMs: number = Date.now()
): string {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return '';
  }
  const now = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  const diffMs = now - timestampMs;

  if (diffMs < 60_000) {
    return 'now';
  }
  if (diffMs < 3_600_000) {
    return `${Math.floor(diffMs / 60_000)}m`;
  }
  if (diffMs < 86_400_000) {
    return `${Math.floor(diffMs / 3_600_000)}h`;
  }
  if (diffMs < 7 * 86_400_000) {
    return `${Math.floor(diffMs / 86_400_000)}d`;
  }

  const d = new Date(timestampMs);
  return `${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}`;
}
