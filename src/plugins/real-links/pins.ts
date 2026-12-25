import {
  getChatLineagePosition,
  isPlaceholderTitle,
  isReachable,
  normalizeLineageStore,
  stripTransferPrefix,
  type LineageStore,
} from '../handoff-workflow/lineage';

export const PINS_DATA_KEY = 'pins';
export const HANDOFF_PLUGIN_ID = 'handoff-workflow';
export const HANDOFF_LINEAGE_KEY = 'lineage';
export const PROMPT_BASE_URL = 'https://aistudio.google.com/prompts';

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
}

export interface TogglePinInput {
  id: string;
  title?: string;
  followLineage?: boolean;
  customLabel?: string;
}

export function buildPromptHref(chatId: string): string {
  return `${PROMPT_BASE_URL}/${encodeURIComponent(chatId)}`;
}

export function isPlaceholderPinTitle(title: string | null | undefined, chatId?: string): boolean {
  return isPlaceholderTitle(title, chatId);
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

export function isChatPinned(pins: readonly PinnedChat[], chatId: string | null | undefined): boolean {
  if (!chatId) return false;
  const trimmed = chatId.trim();
  if (!trimmed) return false;
  return pins.some((p) => p.id === trimmed);
}

export function togglePin(
  pins: readonly PinnedChat[],
  chat: TogglePinInput,
  now: number = Date.now()
): { pins: PinnedChat[]; pinned: boolean } {
  const id = (chat.id ?? '').trim();
  if (!id) {
    return { pins: [...pins], pinned: false };
  }

  const existingIdx = pins.findIndex((p) => p.id === id);
  if (existingIdx !== -1) {
    return {
      pins: pins.filter((p) => p.id !== id),
      pinned: false,
    };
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
    followLineage: chat.followLineage ?? true,
    ...(customLabel ? { customLabel } : {}),
  };

  return {
    pins: [nextPin, ...pins],
    pinned: true,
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
 * Resolves a pinned chat to its latest descendant in `handoff-workflow` lineage
 * when `pin.followLineage` is enabled. Gracefully falls back to `pin.id` if
 * lineage is absent, disabled, has no children, or contains a corrupted cycle.
 */
export function resolvePinTarget(
  pin: PinnedChat,
  lineageStore?: LineageStore | null
): ResolvedPinTarget {
  const fallbackTitle = pin.title || pin.id;
  const fallback: ResolvedPinTarget = {
    targetId: pin.id,
    targetTitle: fallbackTitle,
    originalId: pin.id,
    movedToChild: false,
  };

  if (!pin.followLineage || !lineageStore) {
    return fallback;
  }

  const normalized = normalizeLineageStore(lineageStore);
  if (normalized.edges.length === 0) {
    return fallback;
  }

  const pos = getChatLineagePosition(normalized, pin.id);
  if (!pos.inLineage) {
    return fallback;
  }

  const latest = pos.latestDescendant;
  if (!latest || latest.id === pin.id) {
    const ownTitle =
      pos.node && !isPlaceholderPinTitle(pos.node.title, pin.id)
        ? stripTransferPrefix(pos.node.title) || pos.node.title
        : fallbackTitle;
    return {
      targetId: pin.id,
      targetTitle: ownTitle,
      originalId: pin.id,
      movedToChild: false,
      depthLabel: `${pos.depth}/${pos.chainTotal}`,
    };
  }

  // Cycle-safe fallback: if the resolved descendant can reach back to pin.id, abort hop
  if (isReachable(normalized, latest.id, pin.id)) {
    return fallback;
  }

  const targetPos = getChatLineagePosition(normalized, latest.id);
  const resolvedTitle = !isPlaceholderPinTitle(latest.title, latest.id)
    ? stripTransferPrefix(latest.title) || latest.title
    : fallbackTitle;

  return {
    targetId: latest.id,
    targetTitle: resolvedTitle,
    originalId: pin.id,
    movedToChild: true,
    depthLabel: targetPos.inLineage
      ? `${targetPos.depth}/${targetPos.chainTotal}`
      : `${pos.maxDepth}/${pos.chainTotal}`,
  };
}

export function getPinDisplayLabel(pin: PinnedChat, resolved: ResolvedPinTarget): string {
  const custom = pin.customLabel?.trim();
  if (custom) return custom;
  if (!isPlaceholderPinTitle(pin.title, pin.id)) {
    return pin.title;
  }
  if (!isPlaceholderPinTitle(resolved.targetTitle, resolved.targetId)) {
    return resolved.targetTitle;
  }
  return pin.id;
}
