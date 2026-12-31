import type { TranscriptTurn } from '../../adapters/aistudio/types';

export interface HighlightSegment {
  text: string;
  match: boolean;
}

export interface SnippetOptions {
  maxLength?: number;
  leadingContext?: number;
}

export interface SearchTurnsOptions {
  includeThoughts?: boolean;
  maxSnippetLength?: number;
  leadingContext?: number;
}

export interface TurnSearchResult {
  turn: TranscriptTurn;
  matchedBy: 'all' | 'number' | 'text' | 'thought' | 'meta';
  /** Focused excerpt centered around the first match when matched by text/thought. */
  snippet?: string;
  /** True when the matched excerpt was extracted from the model's thought text. */
  snippetFromThought?: boolean;
}

const PURE_HASH_NUMBER_RE = /^#(\d+)$/;
const PLAIN_NUMBER_RE = /^(\d+)$/;

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * True only for explicit `#<number>` jump queries (e.g. `#4`, `#12`).
 */
export function isPureTurnNumberJump(rawQuery: string): boolean {
  return PURE_HASH_NUMBER_RE.test(rawQuery.trim());
}

/**
 * Parses a 1-based turn number from `#N` or `N`, or returns `null`.
 */
export function parseTurnNumberQuery(rawQuery: string): number | null {
  const trimmed = rawQuery.trim();
  const hashMatch = PURE_HASH_NUMBER_RE.exec(trimmed);
  if (hashMatch) {
    const n = Number(hashMatch[1]);
    return Number.isSafeInteger(n) && n >= 1 ? n : null;
  }
  const plainMatch = PLAIN_NUMBER_RE.exec(trimmed);
  if (plainMatch) {
    const n = Number(plainMatch[1]);
    return Number.isSafeInteger(n) && n >= 1 ? n : null;
  }
  return null;
}

/**
 * Extracts a focused single-line excerpt centered around the first case-insensitive
 * match of `rawQuery` inside `sourceText`, adding leading/trailing `…` as needed.
 * Returns `null` when `sourceText` does not match `rawQuery`.
 */
export function extractMatchSnippet(
  sourceText: string,
  rawQuery: string,
  opts: SnippetOptions = {}
): string | null {
  const query = normalizeWhitespace(rawQuery);
  if (!sourceText || !query) return null;

  const flat = normalizeWhitespace(sourceText);
  if (!flat) return null;

  const matchRe = new RegExp(escapeRegExp(query), 'i');
  const match = matchRe.exec(flat);
  if (!match) return null;

  const matchStart = match.index;
  const matchLen = match[0].length;
  const matchEnd = matchStart + matchLen;

  const maxLength = Math.max(matchLen + 20, opts.maxLength ?? 150);
  const leadingContext = Math.max(12, opts.leadingContext ?? 48);

  if (flat.length <= maxLength) {
    return flat;
  }

  let start = Math.max(0, matchStart - leadingContext);
  let end = Math.min(flat.length, start + maxLength);

  if (end < matchEnd) {
    end = Math.min(flat.length, matchEnd + 24);
    start = Math.max(0, end - maxLength);
  } else if (end === flat.length && end - start < maxLength) {
    start = Math.max(0, end - maxLength);
  }

  // Gently snap start forward to a word boundary when safe
  if (start > 0) {
    const nextSpace = flat.indexOf(' ', start);
    if (nextSpace > start && nextSpace < matchStart && nextSpace - start <= 14) {
      start = nextSpace + 1;
    }
  }

  // Gently snap end backward to a word boundary when safe
  if (end < flat.length) {
    const prevSpace = flat.lastIndexOf(' ', end);
    if (prevSpace > matchEnd && end - prevSpace <= 14) {
      end = prevSpace;
    }
  }

  const prefix = start > 0 ? '…' : '';
  const suffix = end < flat.length ? '…' : '';
  return `${prefix}${flat.slice(start, end).trim()}${suffix}`;
}

/**
 * Splits `text` into safe non-HTML segments indicating case-insensitive matches of `rawQuery`,
 * suitable for rendering `<mark>` elements with pure DOM creation (`h()`).
 */
export function splitHighlightSegments(
  text: string,
  rawQuery: string
): HighlightSegment[] {
  if (!text) return [];
  const query = normalizeWhitespace(rawQuery);
  if (!query) return [{ text, match: false }];

  const re = new RegExp(escapeRegExp(query), 'gi');
  const segments: HighlightSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    if (match.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, match.index), match: false });
    }
    segments.push({ text: match[0], match: true });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), match: false });
  }

  return segments.length > 0 ? segments : [{ text, match: false }];
}

/**
 * Filters turns against `rawQuery`, supporting:
 * - `#number` exact turn jumps
 * - Full-text search across visible & cached turn text (including code blocks)
 * - Optional model thought text search when `includeThoughts` is true
 * - Focused excerpt snippets around matched substrings
 */
export function searchTurns(
  turns: readonly TranscriptTurn[],
  rawQuery: string,
  opts: SearchTurnsOptions = {}
): TurnSearchResult[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return turns.map((turn) => ({ turn, matchedBy: 'all' }));
  }

  const includeThoughts = Boolean(opts.includeThoughts);
  const snippetOpts: SnippetOptions = {
    maxLength: opts.maxSnippetLength,
    leadingContext: opts.leadingContext,
  };

  if (isPureTurnNumberJump(trimmed)) {
    const targetNum = parseTurnNumberQuery(trimmed);
    if (targetNum === null) return [];
    const results: TurnSearchResult[] = [];
    for (const turn of turns) {
      if (turn.index + 1 === targetNum) {
        results.push({ turn, matchedBy: 'number' });
      }
    }
    return results;
  }

  const normalizedQuery = normalizeWhitespace(trimmed);
  const lowerQuery = normalizedQuery.toLowerCase();
  const numericTarget = parseTurnNumberQuery(trimmed);
  const results: TurnSearchResult[] = [];

  for (const turn of turns) {
    const isNumberMatch = numericTarget !== null && turn.index + 1 === numericTarget;

    if (turn.virtualized) {
      if (isNumberMatch) {
        results.push({ turn, matchedBy: 'number' });
      }
      continue;
    }

    const textSnippet = extractMatchSnippet(turn.text, normalizedQuery, snippetOpts);
    if (textSnippet !== null) {
      results.push({ turn, matchedBy: 'text', snippet: textSnippet });
      continue;
    }

    if (includeThoughts && turn.thought) {
      const thoughtSnippet = extractMatchSnippet(turn.thought, normalizedQuery, snippetOpts);
      if (thoughtSnippet !== null) {
        results.push({
          turn,
          matchedBy: 'thought',
          snippet: thoughtSnippet,
          snippetFromThought: true,
        });
        continue;
      }
    }

    if (isNumberMatch) {
      results.push({ turn, matchedBy: 'number' });
      continue;
    }

    const roleMeta = turn.role === 'user' ? 'you user' : 'model assistant';
    const metaHaystack = turn.timestamp ? `${roleMeta} ${turn.timestamp.toLowerCase()}` : roleMeta;
    if (metaHaystack.includes(lowerQuery)) {
      results.push({ turn, matchedBy: 'meta' });
    }
  }

  return results;
}
