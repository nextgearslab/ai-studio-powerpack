export const EXTERNAL_LINKS_DATA_KEY = 'externalLinks';
export const MAX_ACCOUNT_LABEL_LENGTH = 24;
export const MAX_EXTERNAL_NOTE_LENGTH = 140;
export const MAX_SAVED_CUSTOM_LABELS = 10;

export const QUICK_ACCOUNT_LABELS = ['Free', 'Pro', 'Alt', 'Work'] as const;

export type ExternalDirection = 'moved_out' | 'continued_from';

export interface QuickLabelChip {
  label: string;
  removable: boolean;
}

export interface ExternalContinuation {
  promptId: string;
  targetUrl: string;
  accountLabel: string;
  direction: ExternalDirection;
  note?: string;
  /** Total turns in the chat when marked `moved_out` (1-based last turn before move -> new turns start at `movedAtTurnCount + 1`). */
  movedAtTurnCount?: number;
  updatedAt: number;
}

export interface ExternalLinksStore {
  version: 1;
  links: Record<string, ExternalContinuation>;
  savedLabels?: string[];
}

export interface ExternalLinksStorageLike {
  getData<T>(key: string, fallback: T): Promise<T>;
  setData<T>(key: string, value: T): Promise<void>;
}

export type ValidateExternalUrlResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

export interface SetExternalLinkInput {
  promptId: string;
  targetUrl: string;
  accountLabel: string;
  direction?: ExternalDirection;
  note?: string;
  movedAtTurnCount?: number | null;
  updatedAt?: number;
}

export interface SetExternalLinkResult {
  store: ExternalLinksStore;
  entry: ExternalContinuation | null;
  error?: string;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ALLOWED_PROTOCOLS = new Set(['https:', 'http:']);
const DEFAULT_LABEL_LOWER_SET = new Set<string>(
  QUICK_ACCOUNT_LABELS.map((label) => label.toLowerCase())
);

function isSafeKey(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return trimmed.length > 0 && !FORBIDDEN_KEYS.has(trimmed);
}

function isTrackingQueryParam(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === '_gl' ||
    lower === '_ga' ||
    lower.startsWith('_ga_') ||
    lower.startsWith('utm_')
  );
}

function normalizeSavedLabels(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: string[] = [];
  const seenLower = new Set<string>();

  for (const item of raw) {
    const clean = normalizeAccountLabel(item);
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (DEFAULT_LABEL_LOWER_SET.has(lower) || seenLower.has(lower)) continue;
    seenLower.add(lower);
    out.push(clean);
    if (out.length >= MAX_SAVED_CUSTOM_LABELS) break;
  }

  return out.length > 0 ? out : undefined;
}

function buildStore(
  links: Record<string, ExternalContinuation>,
  savedLabels?: string[]
): ExternalLinksStore {
  const cleanLabels = normalizeSavedLabels(savedLabels);
  return cleanLabels
    ? { version: 1, links, savedLabels: cleanLabels }
    : { version: 1, links };
}

export function createEmptyExternalLinksStore(): ExternalLinksStore {
  return {
    version: 1,
    links: {},
  };
}

export function normalizeAccountLabel(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.slice(0, MAX_ACCOUNT_LABEL_LENGTH).trim();
}

export function normalizeExternalNote(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return undefined;
  const truncated = collapsed.slice(0, MAX_EXTERNAL_NOTE_LENGTH).trim();
  return truncated.length > 0 ? truncated : undefined;
}

export function normalizeExternalDirection(raw: unknown): ExternalDirection {
  return raw === 'continued_from' ? 'continued_from' : 'moved_out';
}

export function normalizeMovedAtTurnCount(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const floored = Math.floor(raw);
  return floored > 0 ? floored : undefined;
}

/**
 * Validates and normalizes an external continuation URL.
 * Strictly accepts only well-formed `https://` or `http://` URLs with a non-empty host.
 * Rejects empty, malformed, and dangerous schemes (`javascript:`, `data:`, `file:`, etc.).
 */
export function validateExternalUrl(raw: string): ValidateExternalUrlResult {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Enter a target chat URL.' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a target chat URL.' };
  }
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, error: 'URL cannot contain spaces or control characters.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid https:// or http:// URL.' };
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
    return { ok: false, error: 'Only https:// or http:// URLs are allowed.' };
  }

  if (!parsed.hostname || parsed.hostname.trim().length === 0) {
    return { ok: false, error: 'Enter a valid URL with a host name.' };
  }

  const keysToStrip: string[] = [];
  for (const key of parsed.searchParams.keys()) {
    if (isTrackingQueryParam(key)) {
      keysToStrip.push(key);
    }
  }
  for (const key of keysToStrip) {
    parsed.searchParams.delete(key);
  }

  return { ok: true, url: parsed.toString() };
}

export function normalizeExternalLinksStore(raw: unknown): ExternalLinksStore {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptyExternalLinksStore();
  }

  const src = raw as Partial<ExternalLinksStore>;
  const links: Record<string, ExternalContinuation> = {};

  if (src.links && typeof src.links === 'object' && !Array.isArray(src.links)) {
    for (const [rawKey, rawEntry] of Object.entries(src.links)) {
      if (!isSafeKey(rawKey) || !rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        continue;
      }
      const promptId = rawKey.trim();
      const rec = rawEntry as Partial<ExternalContinuation>;

      const urlRes = validateExternalUrl(typeof rec.targetUrl === 'string' ? rec.targetUrl : '');
      if (!urlRes.ok) continue;

      const accountLabel = normalizeAccountLabel(rec.accountLabel);
      if (!accountLabel) continue;

      const direction = normalizeExternalDirection(rec.direction);
      const note = normalizeExternalNote(rec.note);
      const movedAtTurnCount =
        direction === 'moved_out'
          ? normalizeMovedAtTurnCount(rec.movedAtTurnCount)
          : undefined;
      const updatedAt =
        typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt > 0
          ? rec.updatedAt
          : Date.now();

      links[promptId] = {
        promptId,
        targetUrl: urlRes.url,
        accountLabel,
        direction,
        ...(note ? { note } : {}),
        ...(movedAtTurnCount ? { movedAtTurnCount } : {}),
        updatedAt,
      };
    }
  }

  return buildStore(links, src.savedLabels);
}

export async function loadExternalLinks(
  storage: ExternalLinksStorageLike
): Promise<ExternalLinksStore> {
  const raw = await storage.getData<unknown>(
    EXTERNAL_LINKS_DATA_KEY,
    createEmptyExternalLinksStore()
  );
  return normalizeExternalLinksStore(raw);
}

export async function saveExternalLinks(
  storage: ExternalLinksStorageLike,
  store: ExternalLinksStore
): Promise<ExternalLinksStore> {
  const clean = normalizeExternalLinksStore(store);
  await storage.setData(EXTERNAL_LINKS_DATA_KEY, clean);
  return clean;
}

export function setExternalLink(
  store: ExternalLinksStore,
  input: SetExternalLinkInput
): SetExternalLinkResult {
  const safeStore = normalizeExternalLinksStore(store);
  if (!isSafeKey(input.promptId)) {
    return { store: safeStore, entry: null, error: 'Missing chat ID.' };
  }
  const promptId = input.promptId.trim();

  const accountLabel = normalizeAccountLabel(input.accountLabel);
  if (!accountLabel) {
    return { store: safeStore, entry: null, error: 'Enter an account or profile label.' };
  }

  const urlRes = validateExternalUrl(input.targetUrl);
  if (!urlRes.ok) {
    return { store: safeStore, entry: null, error: urlRes.error };
  }

  const direction = normalizeExternalDirection(input.direction);
  const note = normalizeExternalNote(input.note);
  const existing = Object.prototype.hasOwnProperty.call(safeStore.links, promptId)
    ? safeStore.links[promptId]
    : undefined;
  const movedAtTurnCount =
    direction === 'moved_out'
      ? input.movedAtTurnCount !== undefined
        ? normalizeMovedAtTurnCount(input.movedAtTurnCount)
        : existing?.movedAtTurnCount
      : undefined;
  const updatedAt =
    typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) && input.updatedAt > 0
      ? input.updatedAt
      : Date.now();

  const entry: ExternalContinuation = {
    promptId,
    targetUrl: urlRes.url,
    accountLabel,
    direction,
    ...(note ? { note } : {}),
    ...(movedAtTurnCount ? { movedAtTurnCount } : {}),
    updatedAt,
  };

  return {
    store: buildStore(
      {
        ...safeStore.links,
        [promptId]: entry,
      },
      safeStore.savedLabels
    ),
    entry,
  };
}

/**
 * Updates `movedAtTurnCount` on an existing `moved_out` external continuation link
 * without changing its URL, account label, or note.
 */
export function updateExternalLinkCheckpoint(
  store: ExternalLinksStore,
  promptId: string,
  movedAtTurnCount: number,
  updatedAt?: number
): SetExternalLinkResult {
  const safeStore = normalizeExternalLinksStore(store);
  if (!isSafeKey(promptId)) {
    return { store: safeStore, entry: null, error: 'Missing chat ID.' };
  }
  const id = promptId.trim();
  const existing = getExternalLink(safeStore, id);
  if (!existing) {
    return { store: safeStore, entry: null, error: 'External link not found.' };
  }
  if (existing.direction !== 'moved_out') {
    return {
      store: safeStore,
      entry: null,
      error: 'Turn checkpoint is only supported for moved-out chats.',
    };
  }
  const cleanCount = normalizeMovedAtTurnCount(movedAtTurnCount);
  if (!cleanCount) {
    return {
      store: safeStore,
      entry: null,
      error: 'Turn checkpoint must be a positive turn count.',
    };
  }

  const nextEntry: ExternalContinuation = {
    ...existing,
    movedAtTurnCount: cleanCount,
    updatedAt:
      typeof updatedAt === 'number' && Number.isFinite(updatedAt) && updatedAt > 0
        ? updatedAt
        : Date.now(),
  };

  return {
    store: buildStore(
      {
        ...safeStore.links,
        [id]: nextEntry,
      },
      safeStore.savedLabels
    ),
    entry: nextEntry,
  };
}

export function removeExternalLink(
  store: ExternalLinksStore,
  promptId: string
): ExternalLinksStore {
  const safeStore = normalizeExternalLinksStore(store);
  if (!isSafeKey(promptId)) return safeStore;
  const id = promptId.trim();
  if (!Object.prototype.hasOwnProperty.call(safeStore.links, id)) {
    return safeStore;
  }
  const nextLinks: Record<string, ExternalContinuation> = { ...safeStore.links };
  delete nextLinks[id];
  return buildStore(nextLinks, safeStore.savedLabels);
}

/**
 * Saves a custom account/profile label to the front of `store.savedLabels`.
 * Skips empty values and built-in default labels (case-insensitive), deduplicates
 * case-insensitively (moving to front & refreshing casing), and enforces max cap/length.
 */
export function saveCustomLabel(
  store: ExternalLinksStore,
  label: string
): ExternalLinksStore {
  const safeStore = normalizeExternalLinksStore(store);
  const clean = normalizeAccountLabel(label);
  if (!clean) return safeStore;

  const lower = clean.toLowerCase();
  if (DEFAULT_LABEL_LOWER_SET.has(lower)) {
    return safeStore;
  }

  const existing = safeStore.savedLabels ?? [];
  const filtered = existing.filter((item) => item.toLowerCase() !== lower);
  const nextLabels = [clean, ...filtered].slice(0, MAX_SAVED_CUSTOM_LABELS);

  return buildStore(safeStore.links, nextLabels);
}

/**
 * Removes a saved custom label (case-insensitive) without altering existing chat links.
 */
export function removeCustomLabel(
  store: ExternalLinksStore,
  label: string
): ExternalLinksStore {
  const safeStore = normalizeExternalLinksStore(store);
  const clean = normalizeAccountLabel(label);
  if (!clean || !safeStore.savedLabels || safeStore.savedLabels.length === 0) {
    return safeStore;
  }

  const lower = clean.toLowerCase();
  const nextLabels = safeStore.savedLabels.filter((item) => item.toLowerCase() !== lower);
  if (nextLabels.length === safeStore.savedLabels.length) {
    return safeStore;
  }

  return buildStore(safeStore.links, nextLabels);
}

/**
 * Returns 1-click quick label chips: user's saved custom labels first (`removable: true`),
 * followed by the built-in default presets (`removable: false`).
 */
export function getQuickLabelChips(
  store?: ExternalLinksStore | null
): QuickLabelChip[] {
  const custom = normalizeSavedLabels(store?.savedLabels) ?? [];
  const chips: QuickLabelChip[] = custom.map((label) => ({
    label,
    removable: true,
  }));
  for (const label of QUICK_ACCOUNT_LABELS) {
    chips.push({ label, removable: false });
  }
  return chips;
}

export function getExternalLink(
  store: ExternalLinksStore | null | undefined,
  promptId: string | null | undefined
): ExternalContinuation | null {
  if (!store || !store.links || !isSafeKey(promptId)) return null;
  const id = promptId.trim();
  if (!Object.prototype.hasOwnProperty.call(store.links, id)) return null;
  return store.links[id] ?? null;
}

/**
 * Resolves the most relevant external continuation link across a chat or grouped lineage chain.
 * Prefers the most recently updated `moved_out` entry; otherwise returns the most recently updated entry.
 */
export function getEffectiveExternalLink(
  store: ExternalLinksStore | null | undefined,
  memberIds: readonly string[]
): ExternalContinuation | null {
  if (!store || !store.links || !Array.isArray(memberIds) || memberIds.length === 0) {
    return null;
  }

  let bestMovedOut: ExternalContinuation | null = null;
  let bestAny: ExternalContinuation | null = null;
  const seen = new Set<string>();

  for (const rawId of memberIds) {
    if (!isSafeKey(rawId)) continue;
    const id = rawId.trim();
    if (seen.has(id)) continue;
    seen.add(id);

    const entry = getExternalLink(store, id);
    if (!entry) continue;

    if (!bestAny || entry.updatedAt > bestAny.updatedAt) {
      bestAny = entry;
    }
    if (entry.direction === 'moved_out') {
      if (!bestMovedOut || entry.updatedAt > bestMovedOut.updatedAt) {
        bestMovedOut = entry;
      }
    }
  }

  return bestMovedOut ?? bestAny;
}
