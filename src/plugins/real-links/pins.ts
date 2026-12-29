import type { ChatStatsMap } from '../handoff-workflow/chat-stats';
import {
  flattenChainSteps,
  getLineageChains,
  isPlaceholderTitle,
  isReachable,
  normalizeLineageStore,
  stripTransferPrefix,
  type LineageChain,
  type LineageStore,
} from '../handoff-workflow/lineage';

export const PINS_DATA_KEY = 'pins';
export const HANDOFF_PLUGIN_ID = 'handoff-workflow';
export const HANDOFF_LINEAGE_KEY = 'lineage';
export const HANDOFF_CHAT_STATS_KEY = 'chatStats';
export const PROMPT_BASE_URL = 'https://aistudio.google.com/prompts';

export type PinSortMode = 'recent' | 'title-asc' | 'title-desc' | 'chain-size';
export type PinAutoSortMode = 'manual' | PinSortMode;

export const PIN_SORT_MODE_LABELS: Record<PinAutoSortMode, string> = {
  manual: 'Manual order',
  recent: 'Recently active',
  'title-asc': 'Name (A → Z)',
  'title-desc': 'Name (Z → A)',
  'chain-size': 'Largest lineage',
};

export function normalizePinAutoSortMode(raw: unknown): PinAutoSortMode {
  if (
    raw === 'manual' ||
    raw === 'recent' ||
    raw === 'title-asc' ||
    raw === 'title-desc' ||
    raw === 'chain-size'
  ) {
    return raw;
  }
  return 'manual';
}

export interface PinSortContext {
  lineageStore?: LineageStore | null;
  chatStats?: ChatStatsMap | null;
}

export interface PinnedChat {
  id: string;
  title: string;
  pinnedAt: number;
  followLineage: boolean;
  customLabel?: string;
}

export interface ResolvedPinTarget {
  targetId: string;
  targetTitle: string;
  originalId: string;
  movedToChild: boolean;
  depthLabel?: string;
  /** True when the pinned chat belongs to a multi-chat lineage (chainLength > 1). */
  inLineage: boolean;
  /** Root promptId of the lineage chain, or null if standalone. */
  rootId: string | null;
  /** Resolved latest promptId across the connected lineage graph (or pin.id if standalone/cyclic). */
  latestPromptId: string;
  /** Clean title of the resolved latest chat (transfer prefix stripped). */
  latestTitle: string;
  /** Total number of chats in the connected lineage (1 when standalone). */
  chainLength: number;
  /** 1-based step position of the originally pinned chat within the lineage (1 when standalone). */
  pinStepNumber: number;
  /** 1-based step position of targetId within the lineage (1 when standalone). */
  targetStepNumber: number;
  /** Ordered list of all promptIds in the connected lineage ([pin.id] when standalone). */
  chainPromptIds: string[];
  /** Effective followLineage state (defaults to true when omitted). */
  followLineage: boolean;
}

export interface TogglePinInput {
  id: string;
  title?: string;
  followLineage?: boolean;
  customLabel?: string;
}

export function buildPromptHref(chatId: string): string {
  return `/prompts/${encodeURIComponent(chatId)}`;
}

export function isPlaceholderPinTitle(title: string | null | undefined, chatId?: string): boolean {
  return isPlaceholderTitle(title, chatId);
}

function cleanPinTitle(raw: string | null | undefined, chatId: string): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || isPlaceholderPinTitle(trimmed, chatId)) return '';
  const stripped = stripTransferPrefix(trimmed);
  return stripped || trimmed;
}

export function normalizePinnedChats(raw: unknown): PinnedChat[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: PinnedChat[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<PinnedChat>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const rawTitle = typeof rec.title === 'string' ? rec.title.trim() : '';
    const rawCustom = typeof rec.customLabel === 'string' ? rec.customLabel.trim() : '';
    const pinnedAt =
      typeof rec.pinnedAt === 'number' && Number.isFinite(rec.pinnedAt)
        ? rec.pinnedAt
        : Date.now();
    const followLineage = typeof rec.followLineage === 'boolean' ? rec.followLineage : true;

    out.push({
      id,
      title: rawTitle || id,
      pinnedAt,
      followLineage,
      ...(rawCustom ? { customLabel: rawCustom } : {}),
    });
  }

  return out;
}

function findChainContainingPrompt(
  normalized: LineageStore,
  chatId: string
): LineageChain | null {
  if (!chatId || normalized.edges.length === 0) return null;
  const chains = getLineageChains(normalized);
  return chains.find((c) => c.nodeIds.includes(chatId)) ?? null;
}

export function isChatPinned(
  pins: readonly PinnedChat[],
  chatId: string | null | undefined,
  lineageStore?: LineageStore | null
): boolean {
  return findMatchingPinForChat(pins, chatId, lineageStore) !== null;
}

/**
 * Finds the pin record covering `chatId`:
 * 1. Exact `pin.id === chatId` match (regardless of `followLineage`).
 * 2. When `lineageStore` is provided, any pin in the same connected lineage chain
 *    whose `followLineage !== false`.
 */
export function findMatchingPinForChat(
  pins: readonly PinnedChat[],
  chatId: string | null | undefined,
  lineageStore?: LineageStore | null
): PinnedChat | null {
  if (!chatId) return null;
  const trimmed = chatId.trim();
  if (!trimmed) return null;

  const exact = pins.find((p) => p.id === trimmed);
  if (exact) return exact;

  if (!lineageStore) return null;
  const normalized = normalizeLineageStore(lineageStore);
  const chain = findChainContainingPrompt(normalized, trimmed);
  if (!chain) return null;

  const memberSet = new Set(chain.nodeIds);
  for (const pin of pins) {
    if (pin.followLineage !== false && memberSet.has(pin.id)) {
      return pin;
    }
  }
  return null;
}

export function isPinActiveForChat(
  pin: PinnedChat,
  resolved: ResolvedPinTarget,
  currentChatId: string | null | undefined
): boolean {
  if (!currentChatId) return false;
  const trimmed = currentChatId.trim();
  if (!trimmed) return false;
  if (trimmed === pin.id || trimmed === resolved.targetId) {
    return true;
  }
  if (pin.followLineage !== false) {
    return resolved.chainPromptIds.includes(trimmed);
  }
  return false;
}

/**
 * Returns the 1-based step number of `chatId` within `resolved.chainPromptIds`, or null if absent.
 */
export function getStepNumberInResolvedPin(
  resolved: ResolvedPinTarget,
  chatId: string | null | undefined
): number | null {
  if (!chatId || !resolved.inLineage) return null;
  const idx = resolved.chainPromptIds.indexOf(chatId.trim());
  return idx === -1 ? null : idx + 1;
}

export function togglePin(
  pins: readonly PinnedChat[],
  chat: TogglePinInput,
  now: number = Date.now(),
  lineageStore?: LineageStore | null
): { pins: PinnedChat[]; pinned: boolean; matchedPinId?: string } {
  const id = (chat.id ?? '').trim();
  if (!id) {
    return { pins: [...pins], pinned: false };
  }

  // 1. Exact ID already pinned -> unpin it
  const existingExact = pins.find((p) => p.id === id);
  if (existingExact) {
    return {
      pins: pins.filter((p) => p.id !== id),
      pinned: false,
      matchedPinId: existingExact.id,
    };
  }

  // 2. Lineage-wide deduplication: if any chat in the same lineage is already pinned
  //    with followLineage !== false, cleanly unpin that lineage pin instead of duplicating.
  const wantFollow = chat.followLineage ?? true;
  if (wantFollow && lineageStore) {
    const existingLineagePin = findMatchingPinForChat(pins, id, lineageStore);
    if (existingLineagePin) {
      return {
        pins: pins.filter((p) => p.id !== existingLineagePin.id),
        pinned: false,
        matchedPinId: existingLineagePin.id,
      };
    }
  }

  const rawTitle = (chat.title ?? '').trim();
  const cleanTitle = !isPlaceholderPinTitle(rawTitle, id)
    ? stripTransferPrefix(rawTitle) || rawTitle
    : id;
  const customLabel = (chat.customLabel ?? '').trim();

  const nextPin: PinnedChat = {
    id,
    title: cleanTitle,
    pinnedAt: now,
    followLineage: wantFollow,
    ...(customLabel ? { customLabel } : {}),
  };

  return {
    pins: [nextPin, ...pins],
    pinned: true,
    matchedPinId: nextPin.id,
  };
}

export function renamePin(
  pins: readonly PinnedChat[],
  id: string,
  customLabel: string
): PinnedChat[] {
  const trimmedId = (id ?? '').trim();
  const trimmedLabel = (customLabel ?? '').trim();
  if (!trimmedId) return [...pins];

  return pins.map((pin) => {
    if (pin.id !== trimmedId) return pin;
    if (!trimmedLabel) {
      const { customLabel: _removed, ...rest } = pin;
      return rest;
    }
    return { ...pin, customLabel: trimmedLabel };
  });
}

export function setPinFollowLineage(
  pins: readonly PinnedChat[],
  id: string,
  followLineage: boolean
): PinnedChat[] {
  const trimmedId = (id ?? '').trim();
  if (!trimmedId) return [...pins];
  return pins.map((pin) => (pin.id === trimmedId ? { ...pin, followLineage } : pin));
}

export function syncPinTitle(
  pins: readonly PinnedChat[],
  chatId: string,
  rawTitle: string
): { pins: PinnedChat[]; changed: boolean } {
  const trimmedId = (chatId ?? '').trim();
  const trimmedTitle = (rawTitle ?? '').trim();
  if (!trimmedId || isPlaceholderPinTitle(trimmedTitle, trimmedId)) {
    return { pins: [...pins], changed: false };
  }

  const cleanTitle = stripTransferPrefix(trimmedTitle) || trimmedTitle;
  let changed = false;
  const next = pins.map((pin) => {
    if (pin.id !== trimmedId) return pin;
    if (pin.title === cleanTitle) return pin;
    changed = true;
    return { ...pin, title: cleanTitle };
  });

  return { pins: next, changed };
}

/**
 * Walks the full connected lineage graph in `handoff-workflow` (up to root and across
 * all descendants/branches, supporting 2+ and multi-hop chains) to resolve the latest
 * chat, chain length, step positions, and full member list.
 *
 * When `pin.followLineage !== false`, `targetId` always points to `latestPromptId`
 * (with cycle-safe fallback to `pin.id` if corrupted cyclic edges are encountered).
 * When `pin.followLineage === false`, `targetId` stays fixed to `pin.id` while still
 * reporting full lineage metadata so UI surfaces can display `Fixed to #k of N` and
 * open the lineage inspector popover.
 */
export function resolvePinTarget(
  pin: PinnedChat,
  lineageStore?: LineageStore | null
): ResolvedPinTarget {
  const follow = pin.followLineage !== false;
  const fallbackTitle = cleanPinTitle(pin.title, pin.id) || pin.title || pin.id;
  const standalone: ResolvedPinTarget = {
    targetId: pin.id,
    targetTitle: fallbackTitle,
    originalId: pin.id,
    movedToChild: false,
    inLineage: false,
    rootId: null,
    latestPromptId: pin.id,
    latestTitle: fallbackTitle,
    chainLength: 1,
    pinStepNumber: 1,
    targetStepNumber: 1,
    chainPromptIds: [pin.id],
    followLineage: follow,
  };

  if (!lineageStore) {
    return standalone;
  }

  const normalized = normalizeLineageStore(lineageStore);
  if (normalized.edges.length === 0) {
    return standalone;
  }

  const chain = findChainContainingPrompt(normalized, pin.id);
  if (!chain || chain.nodeIds.length <= 1) {
    return standalone;
  }

  const orderedSteps = flattenChainSteps(chain);
  const chainPromptIds = orderedSteps.map((s) => s.node.id);
  const chainLength = orderedSteps.length;

  const pinStepIdx = orderedSteps.findIndex((s) => s.node.id === pin.id);
  const pinStepNumber = pinStepIdx !== -1 ? pinStepIdx + 1 : 1;

  // Cycle-safety guard: detect corrupted cyclic components (no leaves, or mutual reachability with latest)
  const hasOutgoing = new Set<string>();
  for (const edge of normalized.edges) {
    if (edge.fromId && edge.toId && edge.fromId !== edge.toId) {
      hasOutgoing.add(edge.fromId);
    }
  }
  const leaves = chain.nodeIds.filter((id) => !hasOutgoing.has(id));
  const candidateLatestId = chain.latestNodeId;
  const isCyclic =
    leaves.length === 0 ||
    (candidateLatestId !== pin.id &&
      isReachable(normalized, candidateLatestId, pin.id) &&
      isReachable(normalized, pin.id, candidateLatestId));

  if (isCyclic) {
    return standalone;
  }

  const latestPromptId = candidateLatestId;
  const latestStepIdx = orderedSteps.findIndex((s) => s.node.id === latestPromptId);
  const latestStepNumber = latestStepIdx !== -1 ? latestStepIdx + 1 : chainLength;

  const pinNode = normalized.nodes[pin.id];
  const latestNode = normalized.nodes[latestPromptId];
  const pinNodeTitle = cleanPinTitle(pinNode?.title, pin.id) || fallbackTitle;
  const latestNodeTitle = cleanPinTitle(latestNode?.title, latestPromptId) || fallbackTitle;

  const targetId = follow ? latestPromptId : pin.id;
  const targetStepNumber = follow ? latestStepNumber : pinStepNumber;
  const targetTitle = follow ? latestNodeTitle : pinNodeTitle;
  const movedToChild = follow && targetId !== pin.id;

  return {
    targetId,
    targetTitle,
    originalId: pin.id,
    movedToChild,
    depthLabel: `${targetStepNumber}/${chainLength}`,
    inLineage: chainLength > 1,
    rootId: chain.rootNode.id,
    latestPromptId,
    latestTitle: latestNodeTitle,
    chainLength,
    pinStepNumber,
    targetStepNumber,
    chainPromptIds,
    followLineage: follow,
  };
}

export const resolvePinnedTarget = resolvePinTarget;

/**
 * Computes the display label for a pinned chat:
 * - Preserves explicit user `customLabel` (set via Rename).
 * - Otherwise, when `followLineage !== false`, dynamically displays the resolved latest chat's
 *   clean title (with transfer prefix stripped), falling back cleanly to `pin.title` or ID.
 */
export function getPinDisplayLabel(pin: PinnedChat, resolved: ResolvedPinTarget): string {
  const custom = pin.customLabel?.trim();
  if (custom) return custom;

  const resolvedClean = cleanPinTitle(resolved.targetTitle, resolved.targetId);
  if (resolvedClean) {
    return resolvedClean;
  }

  const originalClean = cleanPinTitle(pin.title, pin.id);
  if (originalClean) {
    return originalClean;
  }

  return resolved.targetId || pin.id;
}

/**
 * Moves a pinned chat up (`delta = -1`) or down (`delta = 1`) by one slot.
 * Safely clamps at bounds and returns an unchanged copy for unknown IDs.
 */
export function movePinByDelta(
  pins: readonly PinnedChat[],
  pinId: string,
  delta: -1 | 1
): PinnedChat[] {
  const id = (pinId ?? '').trim();
  if (!id || pins.length < 2) return [...pins];

  const idx = pins.findIndex((p) => p.id === id);
  if (idx === -1) return [...pins];

  const targetIdx = idx + delta;
  if (targetIdx < 0 || targetIdx >= pins.length) {
    return [...pins];
  }

  const next = [...pins];
  const temp = next[idx];
  next[idx] = next[targetIdx];
  next[targetIdx] = temp;
  return next;
}

/**
 * Moves `sourcePinId` before or after `targetPinId` without duplicating or dropping items.
 * Safely returns an unchanged copy if either ID is missing or identical.
 */
export function reorderPin(
  pins: readonly PinnedChat[],
  sourcePinId: string,
  targetPinId: string,
  position: 'before' | 'after' = 'before'
): PinnedChat[] {
  const sourceId = (sourcePinId ?? '').trim();
  const targetId = (targetPinId ?? '').trim();
  if (!sourceId || !targetId || sourceId === targetId || pins.length < 2) {
    return [...pins];
  }

  const srcIdx = pins.findIndex((p) => p.id === sourceId);
  const tgtIdx = pins.findIndex((p) => p.id === targetId);
  if (srcIdx === -1 || tgtIdx === -1) {
    return [...pins];
  }

  const next = [...pins];
  const [moved] = next.splice(srcIdx, 1);
  const newTargetIdx = next.findIndex((p) => p.id === targetId);
  if (newTargetIdx === -1) {
    return [...pins];
  }

  const insertIdx = position === 'after' ? newTargetIdx + 1 : newTargetIdx;
  next.splice(insertIdx, 0, moved);
  return next;
}

function finitePosNum(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
}

function getChatActivityTimestamp(
  chatId: string,
  lineageStore: LineageStore | null | undefined,
  chatStats: ChatStatsMap | null | undefined
): number {
  let best = 0;
  const statTs = finitePosNum(chatStats?.[chatId]?.lastActiveAt);
  if (statTs > best) best = statTs;

  const node = lineageStore?.nodes?.[chatId];
  if (node) {
    const nodeStatTs = finitePosNum(node.stats?.lastActiveAt);
    const updatedTs = finitePosNum(node.updatedAt);
    const createdTs = finitePosNum(node.createdAt);
    best = Math.max(best, nodeStatTs, updatedTs, createdTs);
  }
  return best;
}

export function getPinRecentActivityTimestamp(
  pin: PinnedChat,
  resolved: ResolvedPinTarget,
  context?: PinSortContext
): number {
  const lineage = context?.lineageStore ?? null;
  const stats = context?.chatStats ?? null;

  const targetActivity = getChatActivityTimestamp(resolved.targetId, lineage, stats);
  if (targetActivity > 0) {
    return targetActivity;
  }

  if (resolved.targetId !== pin.id) {
    const originalActivity = getChatActivityTimestamp(pin.id, lineage, stats);
    if (originalActivity > 0) {
      return originalActivity;
    }
  }

  return finitePosNum(pin.pinnedAt);
}

/**
 * Sorts pinned chats into a new array according to `mode`, using resolved lineage
 * metadata and optional chat telemetry stats, with stable tie-breaking.
 */
export function sortPins(
  pins: readonly PinnedChat[],
  mode: PinSortMode,
  resolveContext?: PinSortContext
): PinnedChat[] {
  if (pins.length < 2) return [...pins];

  const normalizedLineage = resolveContext?.lineageStore
    ? normalizeLineageStore(resolveContext.lineageStore)
    : null;
  const ctx: PinSortContext = {
    lineageStore: normalizedLineage,
    chatStats: resolveContext?.chatStats ?? null,
  };

  const decorated = pins.map((pin, index) => {
    const resolved = resolvePinTarget(pin, normalizedLineage);
    const displayTitle = getPinDisplayLabel(pin, resolved);
    const recentTs = getPinRecentActivityTimestamp(pin, resolved, ctx);
    return {
      pin,
      index,
      displayTitle,
      recentTs,
      chainLength: resolved.chainLength,
    };
  });

  const compareTitle = (a: string, b: string): number =>
    a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

  decorated.sort((a, b) => {
    switch (mode) {
      case 'recent': {
        if (b.recentTs !== a.recentTs) return b.recentTs - a.recentTs;
        return a.index - b.index;
      }
      case 'title-asc': {
        const cmp = compareTitle(a.displayTitle, b.displayTitle);
        return cmp !== 0 ? cmp : a.index - b.index;
      }
      case 'title-desc': {
        const cmp = compareTitle(b.displayTitle, a.displayTitle);
        return cmp !== 0 ? cmp : a.index - b.index;
      }
      case 'chain-size': {
        if (b.chainLength !== a.chainLength) return b.chainLength - a.chainLength;
        if (b.recentTs !== a.recentTs) return b.recentTs - a.recentTs;
        const cmp = compareTitle(a.displayTitle, b.displayTitle);
        return cmp !== 0 ? cmp : a.index - b.index;
      }
      default:
        return a.index - b.index;
    }
  });

  return decorated.map((entry) => entry.pin);
}
