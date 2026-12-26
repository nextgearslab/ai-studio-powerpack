import type { ScopedPluginStorage } from '../../core/types';
import {
  getFactoryTemplate,
  type HandoffTemplateId,
  type TemplateOverrides,
} from './templates';

export const DEFAULT_RENAME_PREFIX = '[TRANSFERRED] ';

export interface HandoffWorkflowSettings extends Record<string, unknown> {
  defaultTemplate: HandoffTemplateId;
  autoSend: boolean;
  renameCurrentChat: boolean;
  renamePrefix: string;
  customTemplate: string;
  templateOverrides: TemplateOverrides;
  timeoutSeconds: number;
  organizeHistoryPage: boolean;
  historyGroupChains: boolean;
  historyCompactView: boolean;
}

export const DEFAULT_HANDOFF_SETTINGS: HandoffWorkflowSettings = {
  defaultTemplate: 'universal',
  autoSend: false,
  renameCurrentChat: false,
  renamePrefix: DEFAULT_RENAME_PREFIX,
  customTemplate: '',
  templateOverrides: {},
  timeoutSeconds: 180,
  organizeHistoryPage: true,
  historyGroupChains: true,
  historyCompactView: false,
};

export function resolveEffectiveRenamePrefix(raw: unknown): {
  prefix: string;
  usedFallback: boolean;
} {
  if (typeof raw !== 'string') {
    return { prefix: DEFAULT_RENAME_PREFIX, usedFallback: true };
  }
  if (raw.trim().length === 0) {
    return { prefix: DEFAULT_RENAME_PREFIX, usedFallback: true };
  }
  const hasTrailingSpace = /\s$/.test(raw);
  const trimmed = raw.trim();
  return {
    prefix: hasTrailingSpace ? `${trimmed} ` : trimmed,
    usedFallback: false,
  };
}

export interface PendingHandoff {
  text: string;
  autoSend: boolean;
  createdAt: number;
  sourceTitle: string;
}

export interface HandoffHistoryEntry {
  id: string;
  text: string;
  createdAt: number;
  sourceTitle: string;
  templateId: HandoffTemplateId;
}

export const PENDING_HANDOFF_KEY = 'pendingHandoff';
export const HISTORY_DATA_KEY = 'history';
export const MAX_HANDOFF_HISTORY = 5;
export const PENDING_HANDOFF_TTL_MS = 2 * 60 * 1000;
export const MIN_HANDOFF_LENGTH = 80;
/** Minimum continuous idle + unchanged DOM text hold before stream is declared complete (with footer). */
export const STREAM_SETTLE_MS = 1500;
/** Generous continuous idle + unchanged DOM text fallback if AI Studio alters footer DOM. */
export const STREAM_FOOTER_FALLBACK_MS = 5000;
/** Final post-extraction stability check window before committing extracted brief. */
export const POST_EXTRACT_VERIFY_MS = 400;
/** Wait past draft-guard's initial restore (350ms) + re-verify (650ms) window. */
export const DRAFT_GUARD_SETTLE_MS = 1050;
/** Max time to wait for AI Studio's Drive autosave (UpdatePrompt) before navigating anyway. */
export const SAVE_WAIT_TIMEOUT_MS = 5000;
/** Max time to wait for the rename's own UpdatePrompt save before navigating anyway. */
export const RENAME_SAVE_WAIT_TIMEOUT_MS = 2500;
/** Brief settle window after UpdatePrompt completes so Drive state flushes cleanly. */
export const SAVE_SETTLE_MS = 300;

const DURATION_UNIT_PART =
  '\\d+(?:\\.\\d+)?\\s*(?:h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|seconds)';
const COMPOUND_DURATION_PART = `${DURATION_UNIT_PART}(?:\\s+${DURATION_UNIT_PART})*`;

const TIMESTAMP_ONLY_RE = new RegExp(
  `^\\d{1,2}:\\d{2}(?::\\d{2})?\\s*(?:am|pm)?(?:[\\s·•\\-–—|]+${COMPOUND_DURATION_PART})?$`,
  'i'
);
const DURATION_OR_LABEL_ONLY_RE = new RegExp(
  `^(?:(?:thought for\\s+)?${COMPOUND_DURATION_PART}|(?:<>\\s*)?(?:markdown|md|text|txt|copy|content_copy|download|model|thought|thoughts))$`,
  'i'
);

export type HandoffValidationResult =
  | { ok: true }
  | { ok: false; reason: 'empty' | 'timestamp' | 'too_short' };

export function validateHandoffBrief(text: string): HandoffValidationResult {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return { ok: false, reason: 'empty' };

  const nonEmptyLines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (
    nonEmptyLines.length === 0 ||
    nonEmptyLines.every((line) => TIMESTAMP_ONLY_RE.test(line) || DURATION_OR_LABEL_ONLY_RE.test(line))
  ) {
    return { ok: false, reason: 'timestamp' };
  }

  if (trimmed.length < MIN_HANDOFF_LENGTH) {
    return { ok: false, reason: 'too_short' };
  }

  return { ok: true };
}

export function isPendingHandoffValid(
  pending: unknown,
  now: number = Date.now(),
  ttlMs: number = PENDING_HANDOFF_TTL_MS
): pending is PendingHandoff {
  if (!pending || typeof pending !== 'object') return false;
  const rec = pending as Partial<PendingHandoff>;
  if (typeof rec.text !== 'string' || rec.text.trim().length === 0) return false;
  if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt)) return false;
  const age = now - rec.createdAt;
  return age >= -5000 && age <= ttlMs;
}

export async function consumePendingHandoff(
  storage: ScopedPluginStorage<HandoffWorkflowSettings>,
  now: number = Date.now(),
  ttlMs: number = PENDING_HANDOFF_TTL_MS
): Promise<PendingHandoff | null> {
  const peek = await storage.getData<PendingHandoff | null>(PENDING_HANDOFF_KEY, null);
  if (!peek) return null;

  let consumed: PendingHandoff | null = null;
  await storage.mutateData<PendingHandoff | null>(PENDING_HANDOFF_KEY, null, (current) => {
    if (isPendingHandoffValid(current, now, ttlMs)) {
      consumed = current;
    }
    return null;
  });
  return consumed;
}

export async function appendHandoffHistory(
  storage: ScopedPluginStorage<HandoffWorkflowSettings>,
  entry: HandoffHistoryEntry
): Promise<HandoffHistoryEntry[]> {
  return await storage.mutateData<HandoffHistoryEntry[]>(HISTORY_DATA_KEY, [], (current) => {
    const list = Array.isArray(current) ? current : [];
    const next = [entry, ...list.filter((item) => item && item.id !== entry.id)];
    return next.slice(0, MAX_HANDOFF_HISTORY);
  });
}

export async function loadHandoffHistory(
  storage: ScopedPluginStorage<HandoffWorkflowSettings>
): Promise<HandoffHistoryEntry[]> {
  const raw = await storage.getData<HandoffHistoryEntry[]>(HISTORY_DATA_KEY, []);
  return Array.isArray(raw) ? raw.slice(0, MAX_HANDOFF_HISTORY) : [];
}

export function normalizeTemplateOverrides(raw: unknown): TemplateOverrides {
  if (!raw || typeof raw !== 'object') return {};
  const src = raw as Record<string, unknown>;
  const out: TemplateOverrides = {};
  for (const key of ['universal', 'coding', 'custom'] as const) {
    if (typeof src[key] === 'string' && src[key].trim().length > 0) {
      out[key] = src[key].trim();
    }
  }
  return out;
}

export async function saveTemplateOverride(
  storage: ScopedPluginStorage<HandoffWorkflowSettings>,
  templateId: HandoffTemplateId,
  text: string
): Promise<HandoffWorkflowSettings> {
  const trimmed = text.trim();
  const factory = getFactoryTemplate(templateId).trim();
  const current = await storage.getSettings();
  const nextOverrides = normalizeTemplateOverrides(current.templateOverrides);

  // Smoothly migrate legacy customTemplate if present without an override entry
  if (!nextOverrides.custom && current.customTemplate.trim().length > 0) {
    nextOverrides.custom = current.customTemplate.trim();
  }

  const partial: Partial<HandoffWorkflowSettings> = {};
  if (templateId === 'custom') {
    if (trimmed.length > 0) {
      nextOverrides.custom = trimmed;
      partial.customTemplate = trimmed;
    } else {
      delete nextOverrides.custom;
      partial.customTemplate = '';
    }
  } else if (trimmed.length === 0 || trimmed === factory) {
    delete nextOverrides[templateId];
  } else {
    nextOverrides[templateId] = trimmed;
  }

  partial.templateOverrides = nextOverrides;
  return await storage.setSettings(partial);
}

export async function resetTemplateOverride(
  storage: ScopedPluginStorage<HandoffWorkflowSettings>,
  templateId: HandoffTemplateId
): Promise<HandoffWorkflowSettings> {
  const current = await storage.getSettings();
  const nextOverrides = normalizeTemplateOverrides(current.templateOverrides);
  if (!nextOverrides.custom && current.customTemplate.trim().length > 0) {
    nextOverrides.custom = current.customTemplate.trim();
  }
  delete nextOverrides[templateId];

  const partial: Partial<HandoffWorkflowSettings> = {
    templateOverrides: nextOverrides,
  };
  if (templateId === 'custom') {
    partial.customTemplate = '';
  }
  return await storage.setSettings(partial);
}
