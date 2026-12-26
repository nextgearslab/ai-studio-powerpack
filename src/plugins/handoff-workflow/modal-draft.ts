import type { ScopedPluginStorage } from '../../core/types';
import type { HandoffWorkflowSettings } from './state';

export const MODAL_DRAFTS_DATA_KEY = 'modalDrafts';
export const NEW_CHAT_DRAFT_KEY = '__new_chat__';
export const MAX_MODAL_DRAFTS = 15;
export const MODAL_DRAFT_DEBOUNCE_MS = 250;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface HandoffModalDraft {
  templateId?: string;
  customNote: string;
  customTemplateText?: string;
  unsavedPreviewEdits?: Record<string, string>; // templateId -> unsaved Prompt Preview / Edit text
  updatedAt: number;
}

export type HandoffModalDraftStore = Record<string, HandoffModalDraft>;

export type HandoffModalDraftInput = Omit<HandoffModalDraft, 'updatedAt'> & {
  updatedAt?: number;
};

export interface UpsertModalDraftOptions {
  now?: number;
  maxEntries?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function resolveModalDraftChatKey(promptId: string | null | undefined): string {
  const trimmed = typeof promptId === 'string' ? promptId.trim() : '';
  if (!trimmed || FORBIDDEN_KEYS.has(trimmed)) {
    return NEW_CHAT_DRAFT_KEY;
  }
  return trimmed;
}

function sanitizeUnsavedPreviewEdits(raw: unknown): Record<string, string> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k || FORBIDDEN_KEYS.has(k)) continue;
    if (typeof v === 'string' && v.trim().length > 0) {
      out[k] = v;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function hasDraftContent(
  draft: Partial<HandoffModalDraft> | null | undefined
): boolean {
  if (!draft || typeof draft !== 'object') return false;
  if (typeof draft.customNote === 'string' && draft.customNote.trim().length > 0) {
    return true;
  }
  if (typeof draft.customTemplateText === 'string' && draft.customTemplateText.trim().length > 0) {
    return true;
  }
  if (isPlainObject(draft.unsavedPreviewEdits)) {
    for (const [k, v] of Object.entries(draft.unsavedPreviewEdits)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      if (typeof v === 'string' && v.trim().length > 0) {
        return true;
      }
    }
  }
  return false;
}

function normalizeModalDraft(raw: unknown): HandoffModalDraft | null {
  if (!isPlainObject(raw)) return null;

  const customNote = typeof raw.customNote === 'string' ? raw.customNote : '';
  const templateId =
    typeof raw.templateId === 'string' && raw.templateId.trim().length > 0
      ? raw.templateId.trim()
      : undefined;
  const customTemplateText =
    typeof raw.customTemplateText === 'string' && raw.customTemplateText.trim().length > 0
      ? raw.customTemplateText
      : undefined;
  const unsavedPreviewEdits = sanitizeUnsavedPreviewEdits(raw.unsavedPreviewEdits);
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0;

  const normalized: HandoffModalDraft = {
    ...(templateId ? { templateId } : {}),
    customNote,
    ...(customTemplateText ? { customTemplateText } : {}),
    ...(unsavedPreviewEdits ? { unsavedPreviewEdits } : {}),
    updatedAt,
  };

  return hasDraftContent(normalized) ? normalized : null;
}

export function normalizeModalDraftStore(raw: unknown): HandoffModalDraftStore {
  if (!isPlainObject(raw)) return {};
  const out: HandoffModalDraftStore = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!key || FORBIDDEN_KEYS.has(key)) continue;
    const normalized = normalizeModalDraft(value);
    if (normalized) {
      out[key] = normalized;
    }
  }
  return out;
}

export function pruneModalDrafts(
  store: HandoffModalDraftStore | null | undefined,
  maxEntries: number = MAX_MODAL_DRAFTS
): HandoffModalDraftStore {
  const normalized = normalizeModalDraftStore(store);
  if (maxEntries <= 0) return {};

  const entries = Object.entries(normalized);
  if (entries.length <= maxEntries) {
    return normalized;
  }

  entries.sort((a, b) => {
    if (b[1].updatedAt !== a[1].updatedAt) {
      return b[1].updatedAt - a[1].updatedAt;
    }
    return a[0].localeCompare(b[0]);
  });

  const kept: HandoffModalDraftStore = {};
  for (const [key, draft] of entries.slice(0, maxEntries)) {
    kept[key] = draft;
  }
  return kept;
}

export function getModalDraft(
  store: HandoffModalDraftStore | null | undefined,
  chatKey: string
): HandoffModalDraft | null {
  if (!isPlainObject(store)) return null;
  const key = resolveModalDraftChatKey(chatKey);
  if (!Object.prototype.hasOwnProperty.call(store, key)) return null;
  return normalizeModalDraft(store[key]);
}

export function clearModalDraft(
  store: HandoffModalDraftStore | null | undefined,
  chatKey: string
): HandoffModalDraftStore {
  const normalized = normalizeModalDraftStore(store);
  const key = resolveModalDraftChatKey(chatKey);
  if (!Object.prototype.hasOwnProperty.call(normalized, key)) {
    return normalized;
  }
  const next: HandoffModalDraftStore = {};
  for (const [k, v] of Object.entries(normalized)) {
    if (k !== key) next[k] = v;
  }
  return next;
}

export function upsertModalDraft(
  store: HandoffModalDraftStore | null | undefined,
  chatKey: string,
  draft: HandoffModalDraftInput,
  opts: UpsertModalDraftOptions = {}
): HandoffModalDraftStore {
  const key = resolveModalDraftChatKey(chatKey);
  const now = opts.now ?? Date.now();
  const maxEntries = opts.maxEntries ?? MAX_MODAL_DRAFTS;

  const candidate = normalizeModalDraft({
    ...draft,
    updatedAt:
      typeof draft.updatedAt === 'number' && Number.isFinite(draft.updatedAt)
        ? draft.updatedAt
        : now,
  });

  if (!candidate) {
    return clearModalDraft(store, key);
  }

  const next = normalizeModalDraftStore(store);
  next[key] = candidate;
  return pruneModalDrafts(next, maxEntries);
}

export async function loadModalDrafts(
  storage: ScopedPluginStorage<HandoffWorkflowSettings>
): Promise<HandoffModalDraftStore> {
  const raw = await storage.getData<HandoffModalDraftStore>(MODAL_DRAFTS_DATA_KEY, {});
  return normalizeModalDraftStore(raw);
}

export async function saveModalDraftForChat(
  storage: ScopedPluginStorage<HandoffWorkflowSettings>,
  chatKey: string,
  draft: HandoffModalDraftInput,
  opts: UpsertModalDraftOptions = {}
): Promise<HandoffModalDraftStore> {
  return await storage.mutateData<HandoffModalDraftStore>(
    MODAL_DRAFTS_DATA_KEY,
    {},
    (current) => upsertModalDraft(current, chatKey, draft, opts)
  );
}

export async function clearModalDraftForChat(
  storage: ScopedPluginStorage<HandoffWorkflowSettings>,
  chatKey: string
): Promise<HandoffModalDraftStore> {
  return await storage.mutateData<HandoffModalDraftStore>(
    MODAL_DRAFTS_DATA_KEY,
    {},
    (current) => clearModalDraft(current, chatKey)
  );
}
