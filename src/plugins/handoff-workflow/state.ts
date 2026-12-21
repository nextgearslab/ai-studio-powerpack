import type { ScopedPluginStorage } from '../../core/types';
import type { HandoffTemplateId } from './templates';

export interface HandoffWorkflowSettings extends Record<string, unknown> {
  defaultTemplate: HandoffTemplateId;
  autoSend: boolean;
  customTemplate: string;
  timeoutSeconds: number;
}

export const DEFAULT_HANDOFF_SETTINGS: HandoffWorkflowSettings = {
  defaultTemplate: 'universal',
  autoSend: false,
  customTemplate: '',
  timeoutSeconds: 180,
};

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
/** Wait past draft-guard's initial restore (350ms) + re-verify (650ms) window. */
export const DRAFT_GUARD_SETTLE_MS = 1050;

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
