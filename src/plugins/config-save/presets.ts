export const PRESETS_DATA_KEY = 'presets';

export interface SystemInstructionPreset {
  id: string;
  name: string;
  content: string;
  updatedAt: number;
}

export interface SystemInstructionPresetStore {
  presets: SystemInstructionPreset[];
  defaultPresetId: string | null;
  autoApplyDefaultPreset: boolean;
}

export const DEFAULT_PRESET_STORE: SystemInstructionPresetStore = {
  presets: [],
  defaultPresetId: null,
  autoApplyDefaultPreset: false,
};

export interface UpsertPresetInput {
  id?: string;
  name: string;
  content: string;
}

export type UpsertPresetResult =
  | { ok: true; store: SystemInstructionPresetStore; preset: SystemInstructionPreset }
  | { ok: false; error: string };

export interface ResolvePresetOptions {
  presetId?: string | null;
  forAutoApply?: boolean;
  isNewChat?: boolean;
  currentValue?: string | null;
}

function generatePresetId(now: number, existingIds: Set<string>): string {
  const base = `preset-${now.toString(36)}`;
  if (!existingIds.has(base)) return base;
  for (let i = 1; i < 10_000; i++) {
    const candidate = `${base}-${i}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `${base}-${Math.random().toString(36).slice(2, 7)}`;
}

export function normalizePresetStore(raw: unknown): SystemInstructionPresetStore {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PRESET_STORE, presets: [] };
  }

  const src = raw as Partial<SystemInstructionPresetStore>;
  const presets: SystemInstructionPreset[] = [];
  const seenIds = new Set<string>();

  if (Array.isArray(src.presets)) {
    for (const item of src.presets) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<SystemInstructionPreset>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      const name = typeof rec.name === 'string' ? rec.name.trim() : '';
      const content = typeof rec.content === 'string' ? rec.content : '';
      if (!id || !name || !content.trim() || seenIds.has(id)) continue;
      seenIds.add(id);
      const updatedAt =
        typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt)
          ? rec.updatedAt
          : Date.now();
      presets.push({ id, name, content, updatedAt });
    }
  }

  const rawDefaultId = typeof src.defaultPresetId === 'string' ? src.defaultPresetId.trim() : null;
  const defaultPresetId = rawDefaultId && seenIds.has(rawDefaultId) ? rawDefaultId : null;
  const autoApplyDefaultPreset =
    typeof src.autoApplyDefaultPreset === 'boolean' ? src.autoApplyDefaultPreset : false;

  return {
    presets,
    defaultPresetId,
    autoApplyDefaultPreset,
  };
}

export function upsertPreset(
  store: SystemInstructionPresetStore,
  input: UpsertPresetInput,
  now: number = Date.now()
): UpsertPresetResult {
  const name = (input.name ?? '').trim();
  const content = (input.content ?? '').trim();

  if (!name) {
    return { ok: false, error: 'Preset name is required.' };
  }
  if (!content) {
    return { ok: false, error: 'System instructions content cannot be empty.' };
  }

  const targetId = (input.id ?? '').trim();
  const duplicateName = store.presets.find(
    (p) => p.name.toLowerCase() === name.toLowerCase() && p.id !== targetId
  );
  if (duplicateName) {
    return { ok: false, error: `A preset named "${duplicateName.name}" already exists.` };
  }

  const existingIdx = targetId ? store.presets.findIndex((p) => p.id === targetId) : -1;
  if (existingIdx !== -1) {
    const updated: SystemInstructionPreset = {
      id: targetId,
      name,
      content: input.content.trim(),
      updatedAt: now,
    };
    const nextPresets = store.presets.slice();
    nextPresets[existingIdx] = updated;
    return {
      ok: true,
      store: { ...store, presets: nextPresets },
      preset: updated,
    };
  }

  const existingIds = new Set(store.presets.map((p) => p.id));
  const newPreset: SystemInstructionPreset = {
    id: targetId && !existingIds.has(targetId) ? targetId : generatePresetId(now, existingIds),
    name,
    content: input.content.trim(),
    updatedAt: now,
  };

  return {
    ok: true,
    store: {
      ...store,
      presets: [newPreset, ...store.presets],
    },
    preset: newPreset,
  };
}

export function deletePreset(
  store: SystemInstructionPresetStore,
  id: string
): SystemInstructionPresetStore {
  const trimmedId = (id ?? '').trim();
  if (!trimmedId) return store;
  const nextPresets = store.presets.filter((p) => p.id !== trimmedId);
  const nextDefaultId = store.defaultPresetId === trimmedId ? null : store.defaultPresetId;
  return {
    ...store,
    presets: nextPresets,
    defaultPresetId: nextDefaultId,
  };
}

export function setDefaultPreset(
  store: SystemInstructionPresetStore,
  id: string | null
): SystemInstructionPresetStore {
  if (id === null) {
    return { ...store, defaultPresetId: null };
  }
  const trimmedId = id.trim();
  if (!trimmedId || !store.presets.some((p) => p.id === trimmedId)) {
    return store;
  }
  return { ...store, defaultPresetId: trimmedId };
}

export function setAutoApplyDefaultPreset(
  store: SystemInstructionPresetStore,
  enabled: boolean
): SystemInstructionPresetStore {
  return { ...store, autoApplyDefaultPreset: Boolean(enabled) };
}

export function getDefaultPreset(
  store: SystemInstructionPresetStore
): SystemInstructionPreset | null {
  if (!store.defaultPresetId) return null;
  return store.presets.find((p) => p.id === store.defaultPresetId) ?? null;
}

/**
 * Resolves which preset (if any) should be applied.
 * When `forAutoApply` is true, requires `autoApplyDefaultPreset === true`, `isNewChat === true`,
 * a valid default preset, and an EMPTY `currentValue` (never overwrites user-entered text).
 */
export function resolvePresetToApply(
  store: SystemInstructionPresetStore,
  opts: ResolvePresetOptions = {}
): SystemInstructionPreset | null {
  if (opts.presetId) {
    return store.presets.find((p) => p.id === opts.presetId) ?? null;
  }

  if (opts.forAutoApply) {
    if (!store.autoApplyDefaultPreset) return null;
    if (!opts.isNewChat) return null;
    if (typeof opts.currentValue === 'string' && opts.currentValue.trim().length > 0) {
      return null;
    }
    return getDefaultPreset(store);
  }

  return getDefaultPreset(store);
}
