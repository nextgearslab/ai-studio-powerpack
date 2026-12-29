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

export type SlashTriggerMatch =
  | {
      mode: 'command';
      query: string;
      start: number;
      end: number;
    }
  | {
      mode: 'model';
      command: 'model';
      query: string;
      start: number;
      end: number;
    };

export interface BuiltinSlashAction {
  id: 'model';
  trigger: 'model';
  title: string;
  description: string;
  badge: string;
  expandTo: string;
}

export type SlashCommandEntry =
  | { kind: 'action'; action: BuiltinSlashAction }
  | { kind: 'snippet'; snippet: PromptSnippet };

export interface SlashModelCandidate {
  id: string;
  label: string;
  aliases?: string[];
}

export interface SlashModelItem {
  id: string;
  label: string;
  aliases?: string[];
  active: boolean;
}

export interface ExpandedSnippet {
  text: string;
  cursorOffset: number;
}

export const CURSOR_TOKEN = '{{cursor}}';

export const BUILTIN_SLASH_ACTIONS: readonly BuiltinSlashAction[] = [
  {
    id: 'model',
    trigger: 'model',
    title: 'Switch active model',
    description: 'Switch active model in this chat (e.g. /model neon)',
    badge: 'Action',
    expandTo: '/model ',
  },
];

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

function isHorizontalWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 160;
}

function isLineBreakCode(code: number): boolean {
  return code === 10 || code === 13;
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

const MAX_MODEL_QUERY_LOOKBACK = 96;
const MODEL_CMD = 'model';

function matchesModelTokenAt(value: string, start: number): boolean {
  if (start + MODEL_CMD.length > value.length) return false;
  for (let i = 0; i < MODEL_CMD.length; i++) {
    const c = value.charCodeAt(start + i);
    const lower = c >= 65 && c <= 90 ? c + 32 : c;
    if (lower !== MODEL_CMD.charCodeAt(i)) return false;
  }
  return true;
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
 * Upgraded two-mode slash trigger parser immediately before `caretIndex`:
 * 1. Command / Snippet mode (`/(trigger)`): matches built-in actions and user snippets.
 * 2. Model Argument mode (`/model <optional query>`): stays active across spaces on the
 *    same line until newline or selection, both at prompt start and after whitespace mid-prompt.
 *
 * Rejects URLs, file paths, and mid-word slashes with bounded O(1) lookback.
 */
export function detectSlashTrigger(value: string, caretIndex: number): SlashTriggerMatch | null {
  if (typeof value !== 'string' || !Number.isInteger(caretIndex)) return null;
  if (caretIndex < 1 || caretIndex > value.length) return null;

  if (caretIndex < value.length && !isWhitespaceCode(value.charCodeAt(caretIndex))) {
    return null;
  }

  const cmd = detectSlashCommand(value, caretIndex);
  if (cmd) {
    return {
      mode: 'command',
      query: cmd.query,
      start: cmd.start,
      end: cmd.end,
    };
  }

  // Scan backwards on the current line (bounded lookback) for `/model <query>`
  const minIdx = Math.max(0, caretIndex - MAX_MODEL_QUERY_LOOKBACK);
  for (let idx = caretIndex - 1; idx >= minIdx; idx--) {
    const code = value.charCodeAt(idx);
    if (isLineBreakCode(code)) {
      break;
    }
    if (code !== 47 /* '/' */) {
      continue;
    }
    // Must be at start of string or preceded by whitespace
    if (idx > 0 && !isWhitespaceCode(value.charCodeAt(idx - 1))) {
      continue;
    }
    const afterCmd = idx + 1 + MODEL_CMD.length;
    if (
      afterCmd < caretIndex &&
      matchesModelTokenAt(value, idx + 1) &&
      isHorizontalWhitespaceCode(value.charCodeAt(afterCmd))
    ) {
      let argStart = afterCmd + 1;
      while (argStart < caretIndex && isHorizontalWhitespaceCode(value.charCodeAt(argStart))) {
        argStart++;
      }
      return {
        mode: 'model',
        command: 'model',
        query: value.slice(argStart, caretIndex),
        start: idx,
        end: caretIndex,
      };
    }
  }

  return null;
}

/**
 * Filters and ranks built-in slash actions alongside user snippets for top-level `/` mode.
 */
export function filterSlashCommands(
  snippets: readonly PromptSnippet[],
  query: string,
  actions: readonly BuiltinSlashAction[] = BUILTIN_SLASH_ACTIONS
): SlashCommandEntry[] {
  const q = normalizeTrigger(query) || query.trim().replace(/^\/+/, '').toLowerCase();
  if (!q) {
    return [
      ...actions.map((action): SlashCommandEntry => ({ kind: 'action', action })),
      ...snippets.map((snippet): SlashCommandEntry => ({ kind: 'snippet', snippet })),
    ];
  }

  const ranked: Array<{ entry: SlashCommandEntry; rank: number; isAction: boolean; idx: number }> =
    [];

  for (let i = 0; i < actions.length; i++) {
    const action = actions[i];
    const trig = action.trigger.toLowerCase();
    const title = action.title.toLowerCase();
    const desc = action.description.toLowerCase();

    let rank = 0;
    if (trig === q) {
      rank = 400;
    } else if (trig.startsWith(q)) {
      rank = 300;
    } else if (trig.includes(q)) {
      rank = 200;
    } else if (title.includes(q) || desc.includes(q)) {
      rank = 100;
    }

    if (rank > 0) {
      ranked.push({ entry: { kind: 'action', action }, rank, isAction: true, idx: i });
    }
  }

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
      ranked.push({ entry: { kind: 'snippet', snippet }, rank, isAction: false, idx: i });
    }
  }

  ranked.sort((a, b) => {
    if (b.rank !== a.rank) return b.rank - a.rank;
    if (a.isAction !== b.isAction) return a.isAction ? -1 : 1;
    return a.idx - b.idx;
  });

  return ranked.map((r) => r.entry);
}

const SLASH_MODEL_ALIASES: Readonly<Record<string, string>> = {
  'gemini-neon': 'gemini-4-neon',
  'gemini-hydrogen': 'gemini-4-hydrogen',
  'gemini-carbon': 'gemini-4-carbon',
  'gemini-argon': 'gemini-4-argon',
};

function normalizeSlashModelId(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  let cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^models\//, '')
    .replace(/^publishers\/google\/models\//, '');
  if (!cleaned) return '';
  if (/\s/.test(cleaned)) {
    cleaned = cleaned.replace(/\s+/g, '-');
  }
  return SLASH_MODEL_ALIASES[cleaned] ?? cleaned;
}

function scoreModelTerm(
  term: string,
  idLower: string,
  labelLower: string,
  aliasesLower: readonly string[],
  words: readonly string[],
  compactId: string,
  compactLabel: string,
  acronym: string
): number {
  // 1. Exact matches (ID, label, alias, or full word token)
  if (idLower === term || labelLower === term || aliasesLower.includes(term)) {
    return 520;
  }
  if (words.includes(term)) {
    return 480;
  }

  // 2. Prefix matches (label, ID, or alias)
  if (labelLower.startsWith(term) || idLower.startsWith(term)) {
    return 430;
  }
  if (aliasesLower.some((a) => a.startsWith(term))) {
    return 410;
  }

  // 3. Word-start prefix matches
  if (words.some((w) => w.startsWith(term))) {
    return 340;
  }

  // 4. Substring matches
  if (
    labelLower.includes(term) ||
    idLower.includes(term) ||
    aliasesLower.some((a) => a.includes(term))
  ) {
    return 220;
  }

  // 5. Compact / acronym fuzzy matches (for length >= 2 to prevent noisy 1-char hits)
  const compactTerm = term.replace(/[-_\s/]+/g, '');
  if (compactTerm.length >= 2) {
    if (compactLabel.includes(compactTerm) || compactId.includes(compactTerm)) {
      return 170;
    }
    if (acronym.startsWith(compactTerm)) {
      return 130;
    }
  }

  return 0;
}

/**
 * Smart/fuzzy ranking for `/model <query>` autocomplete:
 * - Matches against display label, model ID, and short tokens/aliases.
 * - Ranks exact/prefix matches first, then word-start matches, then substring/fuzzy matches.
 * - When query is empty, returns all models preserving order with `active` clearly flagged.
 */
export function filterSlashModels(
  models: readonly SlashModelCandidate[],
  query: string,
  currentModelId?: string | null
): SlashModelItem[] {
  const normCurrent = normalizeSlashModelId(currentModelId);
  const seen = new Set<string>();
  const deduped: SlashModelItem[] = [];

  for (const model of models) {
    const id = (model.id || '').trim();
    const normId = normalizeSlashModelId(id);
    if (!normId || normId === 'unknown' || seen.has(normId)) continue;
    seen.add(normId);
    deduped.push({
      id,
      label: (model.label || id).trim(),
      ...(model.aliases && model.aliases.length > 0 ? { aliases: [...model.aliases] } : {}),
      active: Boolean(normCurrent && normCurrent !== 'unknown' && normId === normCurrent),
    });
  }

  const trimmed = (query || '').trim().toLowerCase();
  if (!trimmed) {
    return deduped;
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return deduped;
  }

  const ranked: Array<{ item: SlashModelItem; score: number; idx: number }> = [];

  for (let i = 0; i < deduped.length; i++) {
    const item = deduped[i];
    const idLower = item.id.toLowerCase();
    const labelLower = item.label.toLowerCase();
    const aliasesLower = (item.aliases ?? []).map((a) => a.toLowerCase());

    const wordSet = new Set<string>();
    for (const src of [labelLower, idLower, ...aliasesLower]) {
      for (const w of src.split(/[\s\-_/]+/)) {
        if (w) wordSet.add(w);
      }
    }
    const words = Array.from(wordSet);
    const compactId = idLower.replace(/[-_\s/]+/g, '');
    const compactLabel = labelLower.replace(/[-_\s/]+/g, '');
    const acronym = labelLower
      .split(/[\s\-_/]+/)
      .filter(Boolean)
      .map((w) => w[0])
      .join('');

    let totalScore = 0;
    let allMatched = true;
    for (const token of tokens) {
      const s = scoreModelTerm(
        token,
        idLower,
        labelLower,
        aliasesLower,
        words,
        compactId,
        compactLabel,
        acronym
      );
      if (s === 0) {
        allMatched = false;
        break;
      }
      totalScore += s;
    }

    if (!allMatched) continue;

    // Bonus for full multi-token phrase match
    if (tokens.length > 1) {
      const hyphenatedQuery = tokens.join('-');
      if (labelLower === trimmed || idLower === hyphenatedQuery || aliasesLower.includes(hyphenatedQuery)) {
        totalScore += 200;
      } else if (labelLower.startsWith(trimmed) || idLower.startsWith(hyphenatedQuery)) {
        totalScore += 120;
      } else if (labelLower.includes(trimmed) || idLower.includes(hyphenatedQuery)) {
        totalScore += 60;
      }
    }

    ranked.push({ item, score: totalScore, idx: i });
  }

  ranked.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));
  return ranked.map((r) => r.item);
}

/**
 * Strips ONLY the matched `/model <query>` span from `text`, cleaning up a single stray
 * trailing or double horizontal space without altering the rest of the prompt, and returns
 * the exact restored caret index.
 */
export function stripSlashRange(
  text: string,
  rangeStart: number,
  rangeEnd: number
): { text: string; caret: number } {
  const safeText = typeof text === 'string' ? text : '';
  const safeStart = Math.max(0, Math.min(safeText.length, Math.trunc(rangeStart)));
  const safeEnd = Math.max(safeStart, Math.min(safeText.length, Math.trunc(rangeEnd)));

  let before = safeText.slice(0, safeStart);
  let after = safeText.slice(safeEnd);

  const beforeEndsSpace = before.endsWith(' ');
  const afterStartsSpace = after.startsWith(' ');
  const beforeAtLineStart = before.length === 0 || before.endsWith('\n') || before.endsWith('\r');
  const afterAtLineEnd = after.length === 0 || after.startsWith('\n') || after.startsWith('\r');

  if (beforeEndsSpace && afterStartsSpace) {
    // Collapse double space left by removing a mid-prompt command; keep caret after `before`'s space
    after = after.slice(1);
  } else if (beforeAtLineStart && afterStartsSpace) {
    // Clean single stray space left after removing a line-leading command
    after = after.slice(1);
  } else if (afterAtLineEnd && beforeEndsSpace) {
    // Clean single stray trailing space left before a line-ending command
    before = before.slice(0, -1);
  }

  return {
    text: `${before}${after}`,
    caret: before.length,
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
