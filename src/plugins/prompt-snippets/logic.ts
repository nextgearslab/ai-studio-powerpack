export interface PromptSnippet {
  id: string;
  trigger: string;
  title: string;
  content: string;
  updatedAt: number;
}

export interface SlashCommandMatch {
  query: string;
  start: number;
  end: number;
}

export interface ExpandedSnippet {
  text: string;
  cursorOffset: number;
}

export const CURSOR_TOKEN = '{{cursor}}';

export const DEFAULT_SNIPPETS: readonly PromptSnippet[] = [
  {
    id: 'default-concise',
    trigger: 'concise',
    title: 'Concise Answer',
    content:
      'Answer concisely in bullet points. Skip preamble and lead directly with the key points:\n\n{{cursor}}',
    updatedAt: 1,
  },
  {
    id: 'default-bugfix',
    trigger: 'bugfix',
    title: 'Debug & Fix',
    content:
      'Find the root cause of this bug, briefly explain why it happens, and provide the minimal clean fix:\n\n{{cursor}}',
    updatedAt: 1,
  },
  {
    id: 'default-review',
    trigger: 'review',
    title: 'Code Review',
    content:
      'Review the following code for bugs, edge cases, security risks, and clarity improvements. Prioritize actionable findings:\n\n{{cursor}}',
    updatedAt: 1,
  },
  {
    id: 'default-explain',
    trigger: 'explain',
    title: 'Step-by-Step Explanation',
    content:
      'Explain how this works step by step, including a short concrete example:\n\n{{cursor}}',
    updatedAt: 1,
  },
];

export function cloneDefaultSnippets(now = Date.now()): PromptSnippet[] {
  return DEFAULT_SNIPPETS.map((s) => ({ ...s, updatedAt: now }));
}

/**
 * Normalizes a slash-command trigger string (strips leading `/`, lowercases,
 * converts spaces to hyphens, and removes unsupported characters).
 */
export function normalizeTrigger(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/^\/+/, '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9_-]+/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

function isWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11 || code === 160;
}

function isTriggerCharCode(code: number): boolean {
  return (
    (code >= 97 && code <= 122) || // a-z
    (code >= 65 && code <= 90) || // A-Z
    (code >= 48 && code <= 57) || // 0-9
    code === 45 || // -
    code === 95 // _
  );
}

/**
 * Detects a slash command (`/<alnum-dash-underscore>`) immediately before `caretIndex`,
 * strictly when preceded by start-of-string or whitespace/newline and not immediately
 * followed by a non-whitespace character (so URLs, paths, and mid-word slashes never trigger).
 *
 * Uses a bounded backward character scan (O(token length), zero full-string slicing or regex
 * on non-slash keystrokes) so typing in very large prompts stays instantaneous.
 */
export function detectSlashCommand(value: string, caretIndex: number): SlashCommandMatch | null {
  if (typeof value !== 'string' || !Number.isInteger(caretIndex)) return null;
  if (caretIndex < 1 || caretIndex > value.length) return null;

  // Never trigger when cursor sits inside a longer token/path (e.g. "/src/core" with caret at 4)
  if (caretIndex < value.length && !isWhitespaceCode(value.charCodeAt(caretIndex))) {
    return null;
  }

  // Scan backwards over valid trigger characters [a-zA-Z0-9_-] until we hit '/' or a boundary
  let idx = caretIndex - 1;
  while (idx >= 0 && isTriggerCharCode(value.charCodeAt(idx))) {
    idx--;
  }

  // Fast-path reject: not preceded by '/' (99% of keystrokes exit here with 0 allocations)
  if (idx < 0 || value.charCodeAt(idx) !== 47 /* '/' */) {
    return null;
  }

  // Must be preceded by start-of-string or whitespace (rejects URLs, file paths, //comments)
  if (idx > 0 && !isWhitespaceCode(value.charCodeAt(idx - 1))) {
    return null;
  }

  return {
    query: value.slice(idx + 1, caretIndex),
    start: idx,
    end: caretIndex,
  };
}

/**
 * Filters and ranks snippets for a slash-command query:
 * 1. Exact trigger match
 * 2. Trigger prefix match
 * 3. Trigger substring match
 * 4. Title substring match
 */
export function filterSnippets(
  snippets: readonly PromptSnippet[],
  query: string
): PromptSnippet[] {
  const q = normalizeTrigger(query) || query.trim().replace(/^\/+/, '').toLowerCase();
  if (!q) {
    return [...snippets];
  }

  const ranked: Array<{ snippet: PromptSnippet; rank: number; idx: number }> = [];

  for (let i = 0; i < snippets.length; i++) {
    const snippet = snippets[i];
    const trig = snippet.trigger.toLowerCase();
    const title = snippet.title.toLowerCase();

    let rank = 0;
    if (trig === q) {
      rank = 400;
    } else if (trig.startsWith(q)) {
      rank = 300;
    } else if (trig.includes(q)) {
      rank = 200;
    } else if (title.includes(q)) {
      rank = 100;
    }

    if (rank > 0) {
      ranked.push({ snippet, rank, idx: i });
    }
  }

  ranked.sort((a, b) => (b.rank !== a.rank ? b.rank - a.rank : a.idx - b.idx));
  return ranked.map((entry) => entry.snippet);
}

/**
 * Expands snippet content and resolves the optional `{{cursor}}` placement token.
 */
export function expandSnippetContent(content: string): ExpandedSnippet {
  const raw = typeof content === 'string' ? content : '';
  const idx = raw.indexOf(CURSOR_TOKEN);
  if (idx === -1) {
    return { text: raw, cursorOffset: raw.length };
  }

  const text = raw.split(CURSOR_TOKEN).join('');
  return {
    text,
    cursorOffset: Math.max(0, Math.min(text.length, idx)),
  };
}

/**
 * Validates and normalizes persisted snippets from storage.
 */
export function normalizeStoredSnippets(raw: unknown): PromptSnippet[] | null {
  if (!Array.isArray(raw)) return null;
  const seenTriggers = new Set<string>();
  const result: PromptSnippet[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<PromptSnippet>;
    const trigger = normalizeTrigger(typeof rec.trigger === 'string' ? rec.trigger : '');
    const content = typeof rec.content === 'string' ? rec.content : '';
    if (!trigger || !content.trim() || seenTriggers.has(trigger)) continue;
    seenTriggers.add(trigger);
    result.push({
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `snip-${trigger}`,
      trigger,
      title:
        typeof rec.title === 'string' && rec.title.trim()
          ? rec.title.trim().slice(0, 80)
          : trigger,
      content,
      updatedAt:
        typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt)
          ? rec.updatedAt
          : Date.now(),
    });
  }

  return result;
}

/**
 * Restores any missing starter snippets while preserving all existing custom snippets.
 */
export function restoreMissingDefaultSnippets(
  existing: readonly PromptSnippet[],
  now = Date.now()
): { next: PromptSnippet[]; addedCount: number } {
  const existingTriggers = new Set(existing.map((s) => s.trigger.toLowerCase()));
  const toAdd: PromptSnippet[] = [];
  for (const def of DEFAULT_SNIPPETS) {
    if (!existingTriggers.has(def.trigger)) {
      toAdd.push({ ...def, updatedAt: now });
    }
  }
  return {
    next: [...existing, ...toAdd],
    addedCount: toAdd.length,
  };
}
