export const TAGS_DATA_KEY = 'tags';
export const MAX_TAG_NAME_LENGTH = 28;

export const TAG_COLOR_ORDER = [
  'blue',
  'emerald',
  'amber',
  'violet',
  'cyan',
  'coral',
  'rose',
  'slate',
] as const;

export type TagColorId = (typeof TAG_COLOR_ORDER)[number];

export interface TagColorSpec {
  id: TagColorId;
  label: string;
  dot: string;
  darkText: string;
  darkBg: string;
  darkBorder: string;
  lightText: string;
  lightBg: string;
  lightBorder: string;
}

export const TAG_COLOR_PALETTE: Record<TagColorId, TagColorSpec> = {
  slate: {
    id: 'slate',
    label: 'Slate',
    dot: '#9aa0a6',
    darkText: '#cbd5e1',
    darkBg: 'rgba(148, 163, 184, 0.16)',
    darkBorder: 'rgba(148, 163, 184, 0.42)',
    lightText: '#475569',
    lightBg: 'rgba(100, 116, 139, 0.12)',
    lightBorder: 'rgba(100, 116, 139, 0.36)',
  },
  blue: {
    id: 'blue',
    label: 'Blue',
    dot: '#8ab4f8',
    darkText: '#a8c7fa',
    darkBg: 'rgba(138, 180, 248, 0.16)',
    darkBorder: 'rgba(138, 180, 248, 0.44)',
    lightText: '#1a73e8',
    lightBg: 'rgba(26, 115, 232, 0.11)',
    lightBorder: 'rgba(26, 115, 232, 0.38)',
  },
  cyan: {
    id: 'cyan',
    label: 'Cyan',
    dot: '#67e8f9',
    darkText: '#7dd3fc',
    darkBg: 'rgba(56, 189, 248, 0.15)',
    darkBorder: 'rgba(56, 189, 248, 0.42)',
    lightText: '#0e7490',
    lightBg: 'rgba(8, 145, 178, 0.11)',
    lightBorder: 'rgba(8, 145, 178, 0.36)',
  },
  emerald: {
    id: 'emerald',
    label: 'Emerald',
    dot: '#6ee7b7',
    darkText: '#81c995',
    darkBg: 'rgba(129, 201, 149, 0.15)',
    darkBorder: 'rgba(129, 201, 149, 0.42)',
    lightText: '#137333',
    lightBg: 'rgba(19, 115, 51, 0.11)',
    lightBorder: 'rgba(19, 115, 51, 0.36)',
  },
  amber: {
    id: 'amber',
    label: 'Amber',
    dot: '#fcd34d',
    darkText: '#fdd663',
    darkBg: 'rgba(253, 214, 99, 0.15)',
    darkBorder: 'rgba(253, 214, 99, 0.42)',
    lightText: '#b06000',
    lightBg: 'rgba(249, 171, 0, 0.13)',
    lightBorder: 'rgba(249, 171, 0, 0.42)',
  },
  coral: {
    id: 'coral',
    label: 'Coral',
    dot: '#fdba74',
    darkText: '#f9ab70',
    darkBg: 'rgba(251, 146, 60, 0.16)',
    darkBorder: 'rgba(251, 146, 60, 0.44)',
    lightText: '#c2410c',
    lightBg: 'rgba(234, 88, 12, 0.11)',
    lightBorder: 'rgba(234, 88, 12, 0.36)',
  },
  rose: {
    id: 'rose',
    label: 'Rose',
    dot: '#fda4af',
    darkText: '#f8a5b5',
    darkBg: 'rgba(244, 114, 182, 0.16)',
    darkBorder: 'rgba(244, 114, 182, 0.42)',
    lightText: '#be185d',
    lightBg: 'rgba(219, 39, 119, 0.11)',
    lightBorder: 'rgba(219, 39, 119, 0.36)',
  },
  violet: {
    id: 'violet',
    label: 'Violet',
    dot: '#c4b5fd',
    darkText: '#d8b4fe',
    darkBg: 'rgba(167, 139, 250, 0.16)',
    darkBorder: 'rgba(167, 139, 250, 0.44)',
    lightText: '#6d28d9',
    lightBg: 'rgba(109, 40, 217, 0.11)',
    lightBorder: 'rgba(109, 40, 217, 0.36)',
  },
};

export interface ChatTag {
  id: string;
  name: string;
  color: TagColorId;
}

export interface ChatTagsStore {
  version: 1;
  tags: ChatTag[];
  assignments: Record<string, string[]>;
}

export type TagFilter =
  | null
  | { mode: 'tag'; tagId: string }
  | { mode: 'untagged' };

export interface TagMutationResult {
  store: ChatTagsStore;
  tag: ChatTag | null;
  changed: boolean;
  error?: 'empty' | 'duplicate' | 'not-found';
}

export interface TagEntityCounts {
  total: number;
  untagged: number;
  byTagId: Record<string, number>;
}

export interface TagsStorageLike {
  getData<T>(key: string, fallback: T): Promise<T>;
  setData<T>(key: string, value: T): Promise<void>;
}

const VALID_COLOR_SET = new Set<string>(TAG_COLOR_ORDER);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isValidTagColor(raw: unknown): raw is TagColorId {
  return typeof raw === 'string' && VALID_COLOR_SET.has(raw);
}

export function getTagColorSpec(color: TagColorId | string): TagColorSpec {
  return isValidTagColor(color) ? TAG_COLOR_PALETTE[color] : TAG_COLOR_PALETTE.slate;
}

export function getNextTagColor(current: TagColorId): TagColorId {
  const idx = TAG_COLOR_ORDER.indexOf(current);
  if (idx < 0) return TAG_COLOR_ORDER[0];
  return TAG_COLOR_ORDER[(idx + 1) % TAG_COLOR_ORDER.length];
}

export function pickNextUnusedTagColor(tags: readonly ChatTag[]): TagColorId {
  const counts = new Map<TagColorId, number>();
  for (const c of TAG_COLOR_ORDER) {
    counts.set(c, 0);
  }
  for (const tag of tags) {
    if (isValidTagColor(tag.color)) {
      counts.set(tag.color, (counts.get(tag.color) ?? 0) + 1);
    }
  }
  let best: TagColorId = TAG_COLOR_ORDER[0];
  let bestCount = Number.POSITIVE_INFINITY;
  for (const c of TAG_COLOR_ORDER) {
    const n = counts.get(c) ?? 0;
    if (n < bestCount) {
      bestCount = n;
      best = c;
    }
  }
  return best;
}

export function createEmptyTagsStore(): ChatTagsStore {
  return {
    version: 1,
    tags: [],
    assignments: {},
  };
}

export function normalizeTagName(raw: string): string {
  if (typeof raw !== 'string') return '';
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.slice(0, MAX_TAG_NAME_LENGTH).trim();
}

export function normalizeTagQuery(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function isSafeKey(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return trimmed.length > 0 && !FORBIDDEN_KEYS.has(trimmed);
}

function generateStableTagId(name: string, existingIds: ReadonlySet<string>): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 16);
  const base = `t_${slug || 'tag'}`;
  if (!existingIds.has(base) && !FORBIDDEN_KEYS.has(base)) {
    return base;
  }
  let suffix = 2;
  while (existingIds.has(`${base}_${suffix}`)) {
    suffix++;
  }
  return `${base}_${suffix}`;
}

export function normalizeTagsStore(raw: unknown): ChatTagsStore {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptyTagsStore();
  }

  const src = raw as Partial<ChatTagsStore>;
  const tags: ChatTag[] = [];
  const validTagIds = new Set<string>();
  const seenNamesLower = new Set<string>();

  if (Array.isArray(src.tags)) {
    for (const item of src.tags) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<ChatTag>;
      const name = normalizeTagName(typeof rec.name === 'string' ? rec.name : '');
      if (!name) continue;
      const nameLower = name.toLowerCase();
      if (seenNamesLower.has(nameLower)) continue;

      let id = isSafeKey(rec.id) ? rec.id.trim() : '';
      if (!id || validTagIds.has(id)) {
        id = generateStableTagId(name, validTagIds);
      }

      const color: TagColorId = isValidTagColor(rec.color)
        ? rec.color
        : TAG_COLOR_ORDER[tags.length % TAG_COLOR_ORDER.length];

      validTagIds.add(id);
      seenNamesLower.add(nameLower);
      tags.push({ id, name, color });
    }
  }

  const assignments: Record<string, string[]> = {};
  if (src.assignments && typeof src.assignments === 'object' && !Array.isArray(src.assignments)) {
    for (const [rawPromptId, rawTagList] of Object.entries(src.assignments)) {
      if (!isSafeKey(rawPromptId) || !Array.isArray(rawTagList)) continue;
      const promptId = rawPromptId.trim();
      const deduped: string[] = [];
      const seen = new Set<string>();
      for (const rawTagId of rawTagList) {
        if (typeof rawTagId !== 'string') continue;
        const tid = rawTagId.trim();
        if (!tid || !validTagIds.has(tid) || seen.has(tid)) continue;
        seen.add(tid);
        deduped.push(tid);
      }
      if (deduped.length > 0) {
        assignments[promptId] = deduped;
      }
    }
  }

  return {
    version: 1,
    tags,
    assignments,
  };
}

export async function loadTagsStore(storage: TagsStorageLike): Promise<ChatTagsStore> {
  const raw = await storage.getData<unknown>(TAGS_DATA_KEY, createEmptyTagsStore());
  return normalizeTagsStore(raw);
}

export async function saveTagsStore(
  storage: TagsStorageLike,
  store: ChatTagsStore
): Promise<ChatTagsStore> {
  const clean = normalizeTagsStore(store);
  await storage.setData(TAGS_DATA_KEY, clean);
  return clean;
}

export function createTag(
  store: ChatTagsStore,
  name: string,
  color?: TagColorId
): TagMutationResult {
  const cleanName = normalizeTagName(name);
  if (!cleanName) {
    return { store, tag: null, changed: false, error: 'empty' };
  }

  const lower = cleanName.toLowerCase();
  const existing = store.tags.find((t) => t.name.toLowerCase() === lower);
  if (existing) {
    return { store, tag: existing, changed: false, error: 'duplicate' };
  }

  const existingIds = new Set(store.tags.map((t) => t.id));
  const id = generateStableTagId(cleanName, existingIds);
  const resolvedColor: TagColorId = isValidTagColor(color)
    ? color
    : pickNextUnusedTagColor(store.tags);

  const tag: ChatTag = {
    id,
    name: cleanName,
    color: resolvedColor,
  };

  return {
    store: {
      version: 1,
      tags: [...store.tags, tag],
      assignments: { ...store.assignments },
    },
    tag,
    changed: true,
  };
}

export function renameTag(
  store: ChatTagsStore,
  id: string,
  name: string
): TagMutationResult {
  const idx = store.tags.findIndex((t) => t.id === id);
  if (idx < 0) {
    return { store, tag: null, changed: false, error: 'not-found' };
  }

  const cleanName = normalizeTagName(name);
  if (!cleanName) {
    return { store, tag: null, changed: false, error: 'empty' };
  }

  const lower = cleanName.toLowerCase();
  const duplicate = store.tags.find((t) => t.id !== id && t.name.toLowerCase() === lower);
  if (duplicate) {
    return { store, tag: duplicate, changed: false, error: 'duplicate' };
  }

  const current = store.tags[idx];
  if (current.name === cleanName) {
    return { store, tag: current, changed: false };
  }

  const updated: ChatTag = { ...current, name: cleanName };
  const nextTags = store.tags.slice();
  nextTags[idx] = updated;

  return {
    store: {
      version: 1,
      tags: nextTags,
      assignments: { ...store.assignments },
    },
    tag: updated,
    changed: true,
  };
}

export function setTagColor(
  store: ChatTagsStore,
  id: string,
  color: TagColorId
): ChatTagsStore {
  if (!isValidTagColor(color)) return store;
  const idx = store.tags.findIndex((t) => t.id === id);
  if (idx < 0 || store.tags[idx].color === color) return store;

  const nextTags = store.tags.slice();
  nextTags[idx] = { ...store.tags[idx], color };
  return {
    version: 1,
    tags: nextTags,
    assignments: { ...store.assignments },
  };
}

export function deleteTag(store: ChatTagsStore, id: string): ChatTagsStore {
  const exists = store.tags.some((t) => t.id === id);
  const hasAssignmentRef = Object.values(store.assignments).some((list) => list.includes(id));
  if (!exists && !hasAssignmentRef) return store;

  const nextTags = store.tags.filter((t) => t.id !== id);
  const nextAssignments: Record<string, string[]> = {};
  for (const [promptId, tagIds] of Object.entries(store.assignments)) {
    const filtered = tagIds.filter((tid) => tid !== id);
    if (filtered.length > 0) {
      nextAssignments[promptId] = filtered;
    }
  }

  return {
    version: 1,
    tags: nextTags,
    assignments: nextAssignments,
  };
}

function cleanMemberIds(memberIds: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of memberIds) {
    if (!isSafeKey(raw)) continue;
    const id = raw.trim();
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function getChatTags(store: ChatTagsStore, promptId: string | null | undefined): ChatTag[] {
  if (!isSafeKey(promptId)) return [];
  const assigned = store.assignments[promptId.trim()];
  if (!assigned || assigned.length === 0) return [];
  const assignedSet = new Set(assigned);
  return store.tags.filter((t) => assignedSet.has(t.id));
}

export function getEffectiveTags(
  store: ChatTagsStore,
  memberIds: readonly string[]
): ChatTag[] {
  const ids = cleanMemberIds(memberIds);
  if (ids.length === 0 || store.tags.length === 0) return [];
  const unionSet = new Set<string>();
  for (const pid of ids) {
    const assigned = store.assignments[pid];
    if (!assigned) continue;
    for (const tid of assigned) {
      unionSet.add(tid);
    }
  }
  if (unionSet.size === 0) return [];
  return store.tags.filter((t) => unionSet.has(t.id));
}

export function getTagAssignmentState(
  store: ChatTagsStore,
  memberIds: readonly string[],
  tagId: string
): 'all' | 'some' | 'none' {
  const ids = cleanMemberIds(memberIds);
  if (ids.length === 0) return 'none';
  let hits = 0;
  for (const pid of ids) {
    if (store.assignments[pid]?.includes(tagId)) {
      hits++;
    }
  }
  if (hits === 0) return 'none';
  if (hits === ids.length) return 'all';
  return 'some';
}

export function toggleTagOnChats(
  store: ChatTagsStore,
  memberIds: readonly string[],
  tagId: string
): ChatTagsStore {
  const ids = cleanMemberIds(memberIds);
  if (ids.length === 0 || !store.tags.some((t) => t.id === tagId)) {
    return store;
  }

  const allHaveTag = ids.every((pid) => store.assignments[pid]?.includes(tagId));
  const nextAssignments: Record<string, string[]> = { ...store.assignments };

  if (allHaveTag) {
    for (const pid of ids) {
      const current = nextAssignments[pid] ?? [];
      const filtered = current.filter((tid) => tid !== tagId);
      if (filtered.length > 0) {
        nextAssignments[pid] = filtered;
      } else {
        delete nextAssignments[pid];
      }
    }
  } else {
    for (const pid of ids) {
      const current = nextAssignments[pid] ?? [];
      if (!current.includes(tagId)) {
        nextAssignments[pid] = [...current, tagId];
      }
    }
  }

  return {
    version: 1,
    tags: store.tags,
    assignments: nextAssignments,
  };
}

export function assignTagToChats(
  store: ChatTagsStore,
  memberIds: readonly string[],
  tagId: string
): ChatTagsStore {
  const ids = cleanMemberIds(memberIds);
  if (ids.length === 0 || !store.tags.some((t) => t.id === tagId)) {
    return store;
  }

  let changed = false;
  const nextAssignments: Record<string, string[]> = { ...store.assignments };
  for (const pid of ids) {
    const current = nextAssignments[pid] ?? [];
    if (!current.includes(tagId)) {
      nextAssignments[pid] = [...current, tagId];
      changed = true;
    }
  }
  if (!changed) return store;

  return {
    version: 1,
    tags: store.tags,
    assignments: nextAssignments,
  };
}

export function inheritTags(
  store: ChatTagsStore,
  sourcePromptId: string,
  targetPromptId: string
): ChatTagsStore {
  if (!isSafeKey(sourcePromptId) || !isSafeKey(targetPromptId)) return store;
  const srcId = sourcePromptId.trim();
  const dstId = targetPromptId.trim();
  if (srcId === dstId) return store;

  const validTagIds = new Set(store.tags.map((t) => t.id));
  const srcTags = (store.assignments[srcId] ?? []).filter((tid) => validTagIds.has(tid));
  if (srcTags.length === 0) return store;

  const existingDst = (store.assignments[dstId] ?? []).filter((tid) => validTagIds.has(tid));
  const merged = [...existingDst];
  let added = false;
  for (const tid of srcTags) {
    if (!merged.includes(tid)) {
      merged.push(tid);
      added = true;
    }
  }

  if (!added) return store;

  return {
    version: 1,
    tags: store.tags,
    assignments: {
      ...store.assignments,
      [dstId]: merged,
    },
  };
}

export function matchesTagFilter(
  store: ChatTagsStore | null | undefined,
  memberIds: readonly string[],
  filter: TagFilter | undefined
): boolean {
  if (!filter) return true;
  const safeStore = store ?? createEmptyTagsStore();
  const effective = getEffectiveTags(safeStore, memberIds);
  if (filter.mode === 'untagged') {
    return effective.length === 0;
  }
  return effective.some((t) => t.id === filter.tagId);
}

export function countTaggedEntities(
  store: ChatTagsStore | null | undefined,
  entityMemberIdLists: readonly (readonly string[])[]
): TagEntityCounts {
  const safeStore = store ?? createEmptyTagsStore();
  const byTagId: Record<string, number> = {};
  for (const tag of safeStore.tags) {
    byTagId[tag.id] = 0;
  }

  let untagged = 0;
  for (const memberIds of entityMemberIdLists) {
    const effective = getEffectiveTags(safeStore, memberIds);
    if (effective.length === 0) {
      untagged++;
    } else {
      for (const tag of effective) {
        byTagId[tag.id] = (byTagId[tag.id] ?? 0) + 1;
      }
    }
  }

  return {
    total: entityMemberIdLists.length,
    untagged,
    byTagId,
  };
}

export function formatTagChipSummary(
  tags: readonly ChatTag[],
  maxVisible = 2
): {
  visible: ChatTag[];
  overflowCount: number;
  tooltip: string;
} {
  const safeMax = Math.max(1, Math.floor(maxVisible));
  const visible = tags.slice(0, safeMax);
  const overflowCount = Math.max(0, tags.length - visible.length);
  const tooltip = tags.map((t) => `#${t.name}`).join(', ');
  return { visible, overflowCount, tooltip };
}
