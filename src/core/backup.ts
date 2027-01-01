import type { StorageManager } from './storage';
import { STORAGE_KEYS, type DataPortability, type PluginRegistryEntry } from './types';

export const BACKUP_FORMAT = 'ai-studio-powerpack-backup' as const;
export const BACKUP_VERSION = 1 as const;
export const SETTINGS_CATEGORY_ID = 'settings' as const;

export type BackupPreset = 'full' | 'settings-only' | 'custom';

export interface BackupBundleV1 {
  format: 'ai-studio-powerpack-backup';
  version: 1;
  exportedAt: string;
  extensionVersion: string;
  preset: BackupPreset;
  categories: string[];
  data: Record<string, unknown>;
}

export interface BackupPluginMeta {
  id: string;
  name: string;
  icon?: string;
  order?: number;
  dataPortability?: DataPortability;
  dataKeyPortability?: Record<string, DataPortability>;
}

export interface BackupCategorySummary {
  id: string;
  label: string;
  icon: string;
  description: string;
  portable: boolean;
  pluginId?: string;
  keys: string[];
  keyCount: number;
  sizeBytes: number;
  detailSummary: string;
}

export interface CreateBackupOptions {
  extensionVersion?: string;
  pluginMeta?: readonly BackupPluginMeta[];
  preset?: BackupPreset;
  now?: Date;
}

export interface CreatedBackupResult {
  bundle: BackupBundleV1;
  filename: string;
  json: string;
  sizeBytes: number;
  keyCount: number;
}

export type ParseBackupResult =
  | {
      ok: true;
      bundle: BackupBundleV1;
      categories: BackupCategorySummary[];
      totalKeys: number;
      sizeBytes: number;
      strippedKeys: number;
    }
  | {
      ok: false;
      error: string;
    };

export interface ApplyBackupImportOptions {
  pluginMeta?: readonly BackupPluginMeta[];
}

export interface ApplyBackupImportResult {
  writtenKeys: number;
  removedKeys: number;
}

const AISPP_PREFIX = 'aispp:';
const DATA_PREFIX = 'aispp:data:';
const SETTINGS_PREFIX = 'aispp:settings:';
const SAFETY_BACKUP_RE = /_backup_\d+$/;
const TRANSIENT_SUFFIXES = [':pendingHandoff', ':pendingLink', ':modalDrafts'] as const;
const TRANSIENT_EXACT_KEYS = new Set<string>([STORAGE_KEYS.HEALTH_HISTORY]);
const ACCOUNT_SCOPED_DATA_SUBKEYS = new Set(['pins', 'chatStats', 'tags', 'externalLinks']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Returns true for keys that must NEVER be exported or imported:
 * - Non-`aispp:` keys
 * - Transient workflow handoff/link markers and temporary unsent modal drafts
 * - Timestamped corruption-recovery safety backups (`_backup_<digits>`)
 */
export function isExcludedBackupKey(key: string): boolean {
  if (typeof key !== 'string' || !key.startsWith(AISPP_PREFIX)) return true;
  if (FORBIDDEN_KEYS.has(key)) return true;
  if (TRANSIENT_EXACT_KEYS.has(key)) return true;
  if (SAFETY_BACKUP_RE.test(key)) return true;
  for (const suffix of TRANSIENT_SUFFIXES) {
    if (key.endsWith(suffix)) return true;
  }
  return false;
}

export function formatPluginIdLabel(pluginId: string): string {
  const formatted = pluginId
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  return formatted || pluginId;
}

export function measureJsonBytes(value: unknown): number {
  try {
    const serialized = JSON.stringify(value);
    if (!serialized) return 0;
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(serialized).byteLength;
    }
    return serialized.length;
  } catch {
    return 0;
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 KB';
  if (bytes < 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

export function getExtensionVersion(): string {
  try {
    const version = globalThis.chrome?.runtime?.getManifest?.()?.version;
    if (typeof version === 'string' && version.trim()) return version.trim();
  } catch {
    // Ignore outside extension context
  }
  return '1.0.0';
}

function buildPluginMetaMap(
  sources: Array<unknown>,
  explicitMeta?: readonly BackupPluginMeta[]
): Map<string, BackupPluginMeta> {
  const map = new Map<string, BackupPluginMeta>();

  for (const src of sources) {
    if (!Array.isArray(src)) continue;
    for (const raw of src) {
      if (!isPlainObject(raw)) continue;
      const entry = raw as Partial<PluginRegistryEntry>;
      if (typeof entry.id !== 'string' || !entry.id.trim()) continue;
      map.set(entry.id, {
        id: entry.id,
        name: typeof entry.name === 'string' && entry.name.trim() ? entry.name : formatPluginIdLabel(entry.id),
        icon: typeof entry.icon === 'string' ? entry.icon : undefined,
        order: typeof entry.order === 'number' && Number.isFinite(entry.order) ? entry.order : undefined,
        dataPortability:
          entry.dataPortability === 'portable' || entry.dataPortability === 'account'
            ? entry.dataPortability
            : undefined,
        dataKeyPortability: normalizeKeyPortabilityMap(entry.dataKeyPortability),
      });
    }
  }

  if (explicitMeta) {
    for (const meta of explicitMeta) {
      if (!meta || typeof meta.id !== 'string' || !meta.id.trim()) continue;
      const prev = map.get(meta.id);
      const mergedKeyPortability = {
        ...(prev?.dataKeyPortability ?? {}),
        ...(normalizeKeyPortabilityMap(meta.dataKeyPortability) ?? {}),
      };
      map.set(meta.id, {
        id: meta.id,
        name: meta.name || prev?.name || formatPluginIdLabel(meta.id),
        icon: meta.icon ?? prev?.icon,
        order: meta.order ?? prev?.order,
        dataPortability: meta.dataPortability ?? prev?.dataPortability,
        ...(Object.keys(mergedKeyPortability).length > 0
          ? { dataKeyPortability: mergedKeyPortability }
          : {}),
      });
    }
  }

  return map;
}

function normalizeKeyPortabilityMap(raw: unknown): Record<string, DataPortability> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, DataPortability> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === 'portable' || v === 'account') {
      out[k] = v;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function extractDataPluginId(key: string): string | null {
  if (!key.startsWith(DATA_PREFIX)) return null;
  const rest = key.slice(DATA_PREFIX.length);
  const colonIdx = rest.indexOf(':');
  const pluginId = colonIdx > 0 ? rest.slice(0, colonIdx) : rest;
  return pluginId.trim() || null;
}

function extractDataSubKey(key: string): string | null {
  if (!key.startsWith(DATA_PREFIX)) return null;
  const rest = key.slice(DATA_PREFIX.length);
  const colonIdx = rest.indexOf(':');
  if (colonIdx <= 0) return null;
  const subKey = rest.slice(colonIdx + 1).trim();
  return subKey || null;
}

function classifyBackupKey(key: string, metaMap: Map<string, BackupPluginMeta>): string | null {
  if (isExcludedBackupKey(key)) return null;
  if (key.startsWith(DATA_PREFIX)) {
    const pluginId = extractDataPluginId(key);
    if (!pluginId) return SETTINGS_CATEGORY_ID;
    const subKey = extractDataSubKey(key);
    const meta = metaMap.get(pluginId);
    const keyOverride = subKey ? meta?.dataKeyPortability?.[subKey] : undefined;
    const portability =
      keyOverride ??
      (subKey && ACCOUNT_SCOPED_DATA_SUBKEYS.has(subKey)
        ? 'account'
        : meta?.dataPortability ?? 'account');
    return portability === 'portable' ? SETTINGS_CATEGORY_ID : `data:${pluginId}`;
  }
  return SETTINGS_CATEGORY_ID;
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function summarizeCategoryEntries(
  categoryId: string,
  entries: Array<[string, unknown]>
): string {
  if (categoryId === SETTINGS_CATEGORY_ID) {
    let pluginSettingsCount = 0;
    let portableDataCount = 0;
    for (const [k] of entries) {
      if (k.startsWith(SETTINGS_PREFIX)) pluginSettingsCount++;
      else if (k.startsWith(DATA_PREFIX)) portableDataCount++;
    }
    const parts: string[] = [];
    if (pluginSettingsCount > 0) parts.push(pluralize(pluginSettingsCount, 'plugin config'));
    if (portableDataCount > 0) parts.push(pluralize(portableDataCount, 'saved preset'));
    parts.push(pluralize(entries.length, 'key'));
    return parts.join(' • ');
  }

  const parts: string[] = [];
  for (const [key, value] of entries) {
    try {
      if (isPlainObject(value)) {
        if (Array.isArray(value.turns)) {
          parts.push(pluralize(value.turns.length, 'turn'));
        }
        if (Array.isArray(value.lockouts)) {
          parts.push(pluralize(value.lockouts.length, 'lockout'));
        }
        if (isPlainObject(value.nodes)) {
          parts.push(pluralize(Object.keys(value.nodes).length, 'chat'));
        }
        if (Array.isArray(value.edges)) {
          parts.push(pluralize(value.edges.length, 'link'));
        }
        if (isPlainObject(value.byChat)) {
          parts.push(pluralize(Object.keys(value.byChat).length, 'draft'));
        } else if (Array.isArray(value.drafts)) {
          parts.push(pluralize(value.drafts.length, 'draft'));
        }
        if (key.endsWith(':chatStats')) {
          const statCount = Object.keys(value).length;
          if (statCount > 0) parts.push(pluralize(statCount, 'chat stat'));
        }
        if (key.endsWith(':tags') && Array.isArray(value.tags)) {
          const tagCount = value.tags.length;
          if (tagCount > 0) parts.push(pluralize(tagCount, 'tag'));
        }
        if (key.endsWith(':externalLinks') && isPlainObject(value.links)) {
          const extCount = Object.keys(value.links).length;
          if (extCount > 0) parts.push(pluralize(extCount, 'external link'));
        }
      } else if (Array.isArray(value)) {
        const subkey = key.split(':').pop() ?? '';
        if (subkey === 'history') {
          parts.push(pluralize(value.length, 'saved brief'));
        } else if (subkey === 'pins') {
          parts.push(pluralize(value.length, 'pinned chat'));
        } else {
          parts.push(pluralize(value.length, 'item'));
        }
      }
    } catch {
      // Defensive guard: never throw on malformed values
    }
  }

  if (parts.length > 0) return parts.join(' • ');
  return pluralize(entries.length, 'key');
}

/**
 * Dynamically categorizes a storage snapshot into:
 * - `'settings'` (portable core settings, UI positions, plugin configs, and `dataPortability: 'portable'` plugin stores)
 * - `'data:<pluginId>'` (account-bound plugin history/records discovered dynamically)
 */
export function categorizeStorageSnapshot(
  allData: Record<string, unknown>,
  pluginMeta?: readonly BackupPluginMeta[]
): BackupCategorySummary[] {
  if (!isPlainObject(allData)) return [];

  const metaMap = buildPluginMetaMap([allData[STORAGE_KEYS.REGISTRY]], pluginMeta);
  const grouped = new Map<string, Array<[string, unknown]>>();

  for (const [key, value] of Object.entries(allData)) {
    if (value === undefined) continue;
    const catId = classifyBackupKey(key, metaMap);
    if (!catId) continue;
    let bucket = grouped.get(catId);
    if (!bucket) {
      bucket = [];
      grouped.set(catId, bucket);
    }
    bucket.push([key, value]);
  }

  const categories: BackupCategorySummary[] = [];

  for (const [catId, rawEntries] of grouped.entries()) {
    const entries = [...rawEntries].sort((a, b) => a[0].localeCompare(b[0]));
    const keys = entries.map(([k]) => k);
    let sizeBytes = 0;
    for (const [k, v] of entries) {
      sizeBytes += measureJsonBytes(k) + measureJsonBytes(v);
    }

    if (catId === SETTINGS_CATEGORY_ID) {
      categories.push({
        id: SETTINGS_CATEGORY_ID,
        label: 'Settings & Preferences',
        icon: '⚙️',
        description: 'Plugin toggles, preferences, UI layout & portable configs',
        portable: true,
        keys,
        keyCount: keys.length,
        sizeBytes,
        detailSummary: summarizeCategoryEntries(catId, entries),
      });
    } else {
      const pluginId = catId.slice('data:'.length);
      const meta = metaMap.get(pluginId);
      categories.push({
        id: catId,
        label: meta?.name || formatPluginIdLabel(pluginId),
        icon: meta?.icon || '📦',
        description: 'Account-specific history & local records',
        portable: false,
        pluginId,
        keys,
        keyCount: keys.length,
        sizeBytes,
        detailSummary: summarizeCategoryEntries(catId, entries),
      });
    }
  }

  categories.sort((a, b) => {
    if (a.id === SETTINGS_CATEGORY_ID) return -1;
    if (b.id === SETTINGS_CATEGORY_ID) return 1;
    const orderA = a.pluginId ? (metaMap.get(a.pluginId)?.order ?? 100) : 100;
    const orderB = b.pluginId ? (metaMap.get(b.pluginId)?.order ?? 100) : 100;
    if (orderA !== orderB) return orderA - orderB;
    return a.label.localeCompare(b.label);
  });

  return categories;
}

function resolveBackupPreset(
  allCategories: BackupCategorySummary[],
  selectedCategories: BackupCategorySummary[],
  explicitPreset?: BackupPreset
): BackupPreset {
  const allIds = new Set(allCategories.map((c) => c.id));
  const selectedIds = new Set(selectedCategories.map((c) => c.id));
  const portableCategories = allCategories.filter((c) => c.portable);
  const hasAccountCategories = allCategories.some((c) => !c.portable);

  const allSelected =
    allCategories.length > 0 &&
    selectedCategories.length === allCategories.length &&
    allCategories.every((c) => selectedIds.has(c.id));

  const onlyPortableSelected =
    portableCategories.length > 0 &&
    selectedCategories.length === portableCategories.length &&
    selectedCategories.every((c) => c.portable && allIds.has(c.id));

  if (allSelected) {
    if (explicitPreset === 'settings-only' && !hasAccountCategories) {
      return 'settings-only';
    }
    return 'full';
  }
  if (onlyPortableSelected) {
    return 'settings-only';
  }
  return 'custom';
}

export function createBackupBundle(
  allData: Record<string, unknown>,
  selectedCategoryIds: readonly string[],
  opts: CreateBackupOptions = {}
): CreatedBackupResult {
  const now = opts.now ?? new Date();
  const allCategories = categorizeStorageSnapshot(allData, opts.pluginMeta);
  const selectedSet = new Set(selectedCategoryIds);
  const includedCategories = allCategories.filter((cat) => selectedSet.has(cat.id));

  const allowedKeys = new Set<string>();
  for (const cat of includedCategories) {
    for (const key of cat.keys) {
      if (!isExcludedBackupKey(key)) {
        allowedKeys.add(key);
      }
    }
  }

  const sortedKeys = Array.from(allowedKeys).sort((a, b) => a.localeCompare(b));
  const data: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    const val = allData[key];
    if (val !== undefined) {
      data[key] = val;
    }
  }

  const preset = resolveBackupPreset(allCategories, includedCategories, opts.preset);
  const bundle: BackupBundleV1 = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    extensionVersion: opts.extensionVersion ?? getExtensionVersion(),
    preset,
    categories: includedCategories.map((c) => c.id),
    data,
  };

  const datePart = now.toISOString().slice(0, 10);
  const presetSlug = preset === 'settings-only' ? 'settings' : preset;
  const filename = `ai-studio-powerpack-${presetSlug}-${datePart}.json`;
  const json = JSON.stringify(bundle, null, 2);
  const sizeBytes =
    typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(json).byteLength : json.length;

  return {
    bundle,
    filename,
    json,
    sizeBytes,
    keyCount: sortedKeys.length,
  };
}

export function parseBackupBundle(
  rawJson: string,
  pluginMeta?: readonly BackupPluginMeta[]
): ParseBackupResult {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return { ok: false, error: 'Backup file is empty.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'Invalid JSON file: could not parse backup syntax.' };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Invalid backup file: expected a top-level JSON object.' };
  }

  if (parsed.format !== BACKUP_FORMAT) {
    return {
      ok: false,
      error: 'Unrecognized backup file format. Expected an AI Studio Powerpack backup.',
    };
  }

  if (parsed.version !== BACKUP_VERSION) {
    return {
      ok: false,
      error:
        typeof parsed.version === 'number'
          ? `Unsupported backup version (v${parsed.version}). Only v${BACKUP_VERSION} backups are supported.`
          : 'Missing or invalid backup version.',
    };
  }

  if (!isPlainObject(parsed.data)) {
    return { ok: false, error: 'Backup file is missing a valid "data" object.' };
  }

  const cleanData: Record<string, unknown> = {};
  let strippedKeys = 0;

  for (const [key, value] of Object.entries(parsed.data)) {
    if (isExcludedBackupKey(key) || value === undefined) {
      strippedKeys++;
      continue;
    }
    cleanData[key] = value;
  }

  const categories = categorizeStorageSnapshot(cleanData, pluginMeta);
  const totalKeys = Object.keys(cleanData).length;
  const preset: BackupPreset =
    parsed.preset === 'full' || parsed.preset === 'settings-only' || parsed.preset === 'custom'
      ? parsed.preset
      : 'custom';

  const bundle: BackupBundleV1 = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
    extensionVersion:
      typeof parsed.extensionVersion === 'string' && parsed.extensionVersion.trim()
        ? parsed.extensionVersion.trim()
        : 'unknown',
    preset,
    categories: categories.map((c) => c.id),
    data: cleanData,
  };

  const sizeBytes = categories.reduce((sum, cat) => sum + cat.sizeBytes, 0);

  return {
    ok: true,
    bundle,
    categories,
    totalKeys,
    sizeBytes,
    strippedKeys,
  };
}

/**
 * Selectively restores only keys belonging to `selectedCategoryIds`.
 * Unchecked local categories, non-`aispp:` keys, transient keys, and `_backup_<ts>` keys
 * are guaranteed to remain untouched.
 */
export async function applyBackupImport(
  storage: StorageManager,
  bundle: BackupBundleV1,
  selectedCategoryIds: readonly string[],
  opts: ApplyBackupImportOptions = {}
): Promise<ApplyBackupImportResult> {
  if (!storage.isAvailable()) {
    return { writtenKeys: 0, removedKeys: 0 };
  }

  const selectedSet = new Set(selectedCategoryIds);
  if (selectedSet.size === 0) {
    return { writtenKeys: 0, removedKeys: 0 };
  }

  const existingAll = await storage.getAll();
  if (!storage.isAvailable()) {
    return { writtenKeys: 0, removedKeys: 0 };
  }

  const metaMap = buildPluginMetaMap(
    [existingAll[STORAGE_KEYS.REGISTRY], bundle.data[STORAGE_KEYS.REGISTRY]],
    opts.pluginMeta
  );

  const toWrite: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(bundle.data)) {
    if (isExcludedBackupKey(key) || value === undefined) continue;
    const catId = classifyBackupKey(key, metaMap);
    if (catId && selectedSet.has(catId)) {
      toWrite[key] = value;
    }
  }

  const keysToRemove: string[] = [];
  for (const existingKey of Object.keys(existingAll)) {
    if (isExcludedBackupKey(existingKey)) continue;
    // Never delete the one-time legacy migration sentinel if absent from a partial settings backup
    if (existingKey === STORAGE_KEYS.MIGRATED_V1) continue;
    const catId = classifyBackupKey(existingKey, metaMap);
    if (catId && selectedSet.has(catId) && !Object.prototype.hasOwnProperty.call(toWrite, existingKey)) {
      keysToRemove.push(existingKey);
    }
  }

  const writeCount = Object.keys(toWrite).length;
  if (writeCount > 0) {
    await storage.setMany(toWrite);
    if (!storage.isAvailable()) {
      return { writtenKeys: 0, removedKeys: 0 };
    }
  }

  if (keysToRemove.length > 0) {
    await storage.removeMany(keysToRemove);
    if (!storage.isAvailable()) {
      return { writtenKeys: writeCount, removedKeys: 0 };
    }
  }

  return {
    writtenKeys: writeCount,
    removedKeys: keysToRemove.length,
  };
}
