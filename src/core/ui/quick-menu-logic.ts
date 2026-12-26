import type { QuickActionDef, QuickActionGroup, QuickMenuPrefs } from '../types';

export const COMMAND_PALETTE_ACTION_ID = '__core:command-palette';

export const QUICK_MENU_GROUP_ORDER: readonly QuickActionGroup[] = [
  'navigation',
  'workflow',
  'writing',
  'view',
  'other',
];

export const QUICK_MENU_GROUP_LABELS: Record<QuickActionGroup, string> = {
  navigation: 'Chats & Navigation',
  workflow: 'Handoff & Export',
  writing: 'Prompts & Writing',
  view: 'View & Audio',
  other: 'Tools',
};

export interface QuickMenuSection<T extends QuickActionDef = QuickActionDef> {
  id: QuickActionGroup;
  label: string;
  items: T[];
}

export interface QuickMenuModel<T extends QuickActionDef = QuickActionDef> {
  commandPalette: T | null;
  pinned: T[];
  sections: QuickMenuSection<T>[];
  hiddenCount: number;
}

export interface CustomizeMenuItem<T extends QuickActionDef = QuickActionDef> {
  action: T;
  pinned: boolean;
  hidden: boolean;
}

export interface CustomizeMenuSection<T extends QuickActionDef = QuickActionDef> {
  id: 'pinned' | QuickActionGroup;
  label: string;
  items: CustomizeMenuItem<T>[];
}

export function resetQuickMenuPrefs(): QuickMenuPrefs {
  return {
    pinnedIds: [],
    hiddenIds: [],
    customOrder: [],
  };
}

function dedupeStringIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function normalizeQuickMenuPrefs(raw: unknown): QuickMenuPrefs {
  if (!raw || typeof raw !== 'object') {
    return resetQuickMenuPrefs();
  }
  const obj = raw as Partial<QuickMenuPrefs>;
  const pinnedIds = dedupeStringIds(obj.pinnedIds).filter((id) => id !== COMMAND_PALETTE_ACTION_ID);
  const hiddenIds = dedupeStringIds(obj.hiddenIds).filter((id) => id !== COMMAND_PALETTE_ACTION_ID);
  const customOrder = dedupeStringIds(obj.customOrder).filter(
    (id) => id !== COMMAND_PALETTE_ACTION_ID
  );
  return { pinnedIds, hiddenIds, customOrder };
}

/**
 * Strips duplicate trailing shortcut text like " (Alt+J)" from a quick-action label
 * so shortcuts always render uniformly as a right-aligned `<kbd>` badge.
 */
export function normalizeQuickActionLabel(label: string, shortcut?: string): string {
  const trimmed = (label || '').trim();
  if (!shortcut) return trimmed;
  const suffix = ` (${shortcut.trim()})`;
  if (trimmed.toLowerCase().endsWith(suffix.toLowerCase())) {
    return trimmed.slice(0, -suffix.length).trimEnd();
  }
  return trimmed;
}

export function resolveQuickActionGroup(group?: QuickActionGroup): QuickActionGroup {
  if (group && QUICK_MENU_GROUP_ORDER.includes(group)) {
    return group;
  }
  return 'other';
}

function normalizeAction<T extends QuickActionDef>(action: T): T {
  const normalizedLabel = normalizeQuickActionLabel(action.label, action.shortcut);
  if (normalizedLabel === action.label) return action;
  return { ...action, label: normalizedLabel };
}

function sortGroupItems<T extends QuickActionDef>(
  items: readonly T[],
  customOrder: readonly string[]
): T[] {
  if (items.length <= 1 || customOrder.length === 0) {
    return [...items];
  }
  const orderIndex = new Map<string, number>();
  customOrder.forEach((id, idx) => orderIndex.set(id, idx));

  return items
    .map((item, originalIdx) => ({
      item,
      originalIdx,
      rank: orderIndex.has(item.id) ? orderIndex.get(item.id)! : Number.MAX_SAFE_INTEGER,
    }))
    .sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.originalIdx - b.originalIdx;
    })
    .map((entry) => entry.item);
}

/**
 * Builds the structured model for the `⋮` quick-actions popover:
 * - Keeps Command Palette at the very top (never hideable)
 * - Groups pinned items into a top "Pinned" section in user order
 * - Organizes remaining visible actions into semantic groups, omitting empty groups
 * - Tracks `hiddenCount` across registered menu-eligible actions
 */
export function buildQuickMenuModel<T extends QuickActionDef>(
  actions: readonly T[],
  rawPrefs?: QuickMenuPrefs | null,
  commandPaletteAction?: T | null
): QuickMenuModel<T> {
  const prefs = normalizeQuickMenuPrefs(rawPrefs);
  const hiddenSet = new Set(prefs.hiddenIds);
  const pinnedSet = new Set(prefs.pinnedIds);

  let commandPalette: T | null = commandPaletteAction ? normalizeAction(commandPaletteAction) : null;
  const eligible: T[] = [];

  for (const raw of actions) {
    if (raw.id === COMMAND_PALETTE_ACTION_ID) {
      if (!commandPalette) {
        commandPalette = normalizeAction(raw);
      }
      continue;
    }
    if (raw.paletteOnly) continue;
    eligible.push(normalizeAction(raw));
  }

  let hiddenCount = 0;
  const byId = new Map<string, T>();
  for (const item of eligible) {
    byId.set(item.id, item);
    if (hiddenSet.has(item.id)) {
      hiddenCount++;
    }
  }

  const pinned: T[] = [];
  for (const id of prefs.pinnedIds) {
    if (hiddenSet.has(id)) continue;
    const found = byId.get(id);
    if (found) {
      pinned.push(found);
    }
  }

  const grouped = new Map<QuickActionGroup, T[]>();
  for (const group of QUICK_MENU_GROUP_ORDER) {
    grouped.set(group, []);
  }

  for (const item of eligible) {
    if (hiddenSet.has(item.id) || pinnedSet.has(item.id)) continue;
    const group = resolveQuickActionGroup(item.group);
    grouped.get(group)!.push(item);
  }

  const sections: QuickMenuSection<T>[] = [];
  for (const group of QUICK_MENU_GROUP_ORDER) {
    const rawItems = grouped.get(group)!;
    if (rawItems.length === 0) continue;
    sections.push({
      id: group,
      label: QUICK_MENU_GROUP_LABELS[group],
      items: sortGroupItems(rawItems, prefs.customOrder),
    });
  }

  return {
    commandPalette,
    pinned,
    sections,
    hiddenCount,
  };
}

/**
 * Builds the grouped list for Customize Mode (includes hidden actions so users can unhide,
 * pin/unpin, or reorder every registered menu-eligible action).
 */
export function buildCustomizeMenuSections<T extends QuickActionDef>(
  actions: readonly T[],
  rawPrefs?: QuickMenuPrefs | null
): CustomizeMenuSection<T>[] {
  const prefs = normalizeQuickMenuPrefs(rawPrefs);
  const hiddenSet = new Set(prefs.hiddenIds);
  const pinnedSet = new Set(prefs.pinnedIds);

  const eligible: T[] = [];
  const byId = new Map<string, T>();
  for (const raw of actions) {
    if (raw.id === COMMAND_PALETTE_ACTION_ID || raw.paletteOnly) continue;
    const normalized = normalizeAction(raw);
    eligible.push(normalized);
    byId.set(normalized.id, normalized);
  }

  const sections: CustomizeMenuSection<T>[] = [];

  const pinnedItems: CustomizeMenuItem<T>[] = [];
  for (const id of prefs.pinnedIds) {
    const action = byId.get(id);
    if (action) {
      pinnedItems.push({ action, pinned: true, hidden: hiddenSet.has(id) });
    }
  }
  if (pinnedItems.length > 0) {
    sections.push({
      id: 'pinned',
      label: 'Pinned',
      items: pinnedItems,
    });
  }

  const grouped = new Map<QuickActionGroup, T[]>();
  for (const group of QUICK_MENU_GROUP_ORDER) {
    grouped.set(group, []);
  }
  for (const item of eligible) {
    if (pinnedSet.has(item.id)) continue;
    grouped.get(resolveQuickActionGroup(item.group))!.push(item);
  }

  for (const group of QUICK_MENU_GROUP_ORDER) {
    const sorted = sortGroupItems(grouped.get(group)!, prefs.customOrder);
    if (sorted.length === 0) continue;
    sections.push({
      id: group,
      label: QUICK_MENU_GROUP_LABELS[group],
      items: sorted.map((action) => ({
        action,
        pinned: false,
        hidden: hiddenSet.has(action.id),
      })),
    });
  }

  return sections;
}

export function togglePinAction(rawPrefs: QuickMenuPrefs, actionId: string): QuickMenuPrefs {
  const prefs = normalizeQuickMenuPrefs(rawPrefs);
  if (!actionId || actionId === COMMAND_PALETTE_ACTION_ID) return prefs;

  const isPinned = prefs.pinnedIds.includes(actionId);
  if (isPinned) {
    return {
      ...prefs,
      pinnedIds: prefs.pinnedIds.filter((id) => id !== actionId),
    };
  }

  return {
    ...prefs,
    pinnedIds: [...prefs.pinnedIds, actionId],
    hiddenIds: prefs.hiddenIds.filter((id) => id !== actionId),
  };
}

export function toggleHideAction(rawPrefs: QuickMenuPrefs, actionId: string): QuickMenuPrefs {
  const prefs = normalizeQuickMenuPrefs(rawPrefs);
  if (!actionId || actionId === COMMAND_PALETTE_ACTION_ID) return prefs;

  const isHidden = prefs.hiddenIds.includes(actionId);
  if (isHidden) {
    return {
      ...prefs,
      hiddenIds: prefs.hiddenIds.filter((id) => id !== actionId),
    };
  }

  return {
    ...prefs,
    hiddenIds: [...prefs.hiddenIds, actionId],
  };
}

/**
 * Reorders an action up or down within its current list:
 * - If pinned, reorders within `pinnedIds`.
 * - Otherwise, reorders within its semantic group via `customOrder` while preserving
 *   custom ordering of all other groups.
 */
export function moveAction(
  rawPrefs: QuickMenuPrefs,
  actionId: string,
  direction: 'up' | 'down',
  groupActionIds?: readonly string[]
): QuickMenuPrefs {
  const prefs = normalizeQuickMenuPrefs(rawPrefs);
  if (!actionId || actionId === COMMAND_PALETTE_ACTION_ID) return prefs;

  const delta = direction === 'up' ? -1 : 1;

  if (prefs.pinnedIds.includes(actionId)) {
    const activeOrder =
      groupActionIds && groupActionIds.length > 0
        ? groupActionIds.filter((id) => prefs.pinnedIds.includes(id))
        : [...prefs.pinnedIds];
    const idx = activeOrder.indexOf(actionId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= activeOrder.length) {
      return prefs;
    }

    const swapped = [...activeOrder];
    const neighborId = swapped[targetIdx];
    swapped[targetIdx] = swapped[idx];
    swapped[idx] = neighborId;

    const activeSet = new Set(swapped);
    const remainingPinned = prefs.pinnedIds.filter((id) => !activeSet.has(id));
    return {
      ...prefs,
      pinnedIds: [...swapped, ...remainingPinned],
    };
  }

  const baseList =
    groupActionIds && groupActionIds.length > 0
      ? dedupeStringIds(groupActionIds).filter((id) => id !== COMMAND_PALETTE_ACTION_ID)
      : [...prefs.customOrder];

  const idx = baseList.indexOf(actionId);
  const targetIdx = idx + delta;
  if (idx < 0 || targetIdx < 0 || targetIdx >= baseList.length) {
    return prefs;
  }

  const swapped = [...baseList];
  const neighborId = swapped[targetIdx];
  swapped[targetIdx] = swapped[idx];
  swapped[idx] = neighborId;

  const groupSet = new Set(swapped);
  const otherCustom = prefs.customOrder.filter((id) => !groupSet.has(id));
  return {
    ...prefs,
    customOrder: [...otherCustom, ...swapped],
  };
}
