import type { CommandPaletteSnippetPart } from '../../core/types';
import {
  getPinDisplayLabel,
  normalizePinnedChats,
  resolvePinTarget,
  type PinnedChat,
} from '../real-links/pins';
import {
  normalizeChatStatsMap,
  type ChatStatsMap,
  type ChatTelemetryStats,
} from './chat-stats';
import {
  cleanDisplayTitle,
  flattenChainSteps,
  getLineageChains,
  isPlaceholderTitle,
  normalizeLineageStore,
  type LineageEdge,
  type LineageStore,
} from './lineage';
import type { HandoffHistoryEntry } from './state';
import {
  createEmptyTagsStore,
  getEffectiveTags,
  normalizeTagQuery,
  normalizeTagsStore,
  type ChatTag,
  type ChatTagsStore,
} from './tags';

export type SnippetPart = CommandPaletteSnippetPart;

export interface LocalChatSearchHistoryEntry extends HandoffHistoryEntry {
  sourcePromptId?: string;
  targetPromptId?: string;
  title?: string;
}

export interface LocalChatStatsRecord extends ChatTelemetryStats {
  title?: string;
}

export interface LocalChatSearchSourceData {
  lineage?: LineageStore | null;
  history?: readonly LocalChatSearchHistoryEntry[] | null;
  chatStats?: Record<string, LocalChatStatsRecord> | ChatStatsMap | null;
  pins?: readonly PinnedChat[] | null;
  tags?: ChatTagsStore | null;
  renamePrefix?: string;
}

export interface LocalSearchEntry {
  entryId: string;
  kind: 'chat' | 'brief';
  promptId: string | null;
  title: string;
  rawTitle: string;
  altTitles: string[];
  note: string;
  briefText: string;
  hasFullBrief: boolean;
  templateId?: string;
  lineageStep?: number;
  lineageTotal?: number;
  lineageRootId?: string;
  isLineageRoot?: boolean;
  isLineageLatest?: boolean;
  isPinned: boolean;
  matchedPinIds: string[];
  tags: ChatTag[];
  timestamp: number;
  /** Precomputed lowercase search fields for fast in-memory querying. */
  _titleLower: string;
  _rawTitleLower: string;
  _altTitlesLower: string[];
  _noteLower: string;
  _briefLower: string;
  _tagNamesLower: string[];
}

export interface LocalChatSearchOptions {
  limit?: number;
  now?: number;
  snippetMaxLen?: number;
}

export interface LocalChatSearchHit {
  entry: LocalSearchEntry;
  score: number;
  matchedFields: {
    title: boolean;
    note: boolean;
    brief: boolean;
    tag?: boolean;
  };
  matchedTags: ChatTag[];
  snippetParts: SnippetPart[];
  snippetSource: 'note' | 'brief' | null;
  badges: string[];
}

const DEFAULT_MAX_RESULTS = 12;
const DEFAULT_SNIPPET_MAX_LEN = 110;
const DAY_MS = 86_400_000;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

interface MutableChatAcc {
  promptId: string;
  title: string;
  rawTitle: string;
  altTitles: Set<string>;
  notes: string[];
  briefFullParts: string[];
  briefPreviewParts: string[];
  templateId?: string;
  lineageStep?: number;
  lineageTotal?: number;
  lineageRootId?: string;
  isLineageRoot?: boolean;
  isLineageLatest?: boolean;
  isPinned: boolean;
  matchedPinIds: Set<string>;
  timestamp: number;
}

function sanitizePositiveTs(val: unknown): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return 0;
  return Math.round(val);
}

function extractValidId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || FORBIDDEN_KEYS.has(trimmed)) return null;
  return trimmed;
}

function addUniqueText(list: string[], raw: string | undefined): void {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return;
  if (!list.includes(trimmed)) {
    list.push(trimmed);
  }
}

function addAltTitle(acc: MutableChatAcc, raw: string | undefined, renamePrefix?: string): void {
  const trimmed = (raw ?? '').trim();
  if (!trimmed || isPlaceholderTitle(trimmed, acc.promptId)) return;
  const clean = cleanDisplayTitle(trimmed, renamePrefix) || trimmed;
  if (clean && clean.toLowerCase() !== acc.title.toLowerCase()) {
    acc.altTitles.add(clean);
  }
  if (trimmed.toLowerCase() !== acc.title.toLowerCase() && trimmed.toLowerCase() !== acc.rawTitle.toLowerCase()) {
    acc.altTitles.add(trimmed);
  }
}

function getOrCreateChatAcc(
  map: Map<string, MutableChatAcc>,
  promptId: string,
  rawTitle: string | undefined,
  renamePrefix?: string
): MutableChatAcc {
  const existing = map.get(promptId);
  const trimmedRaw = (rawTitle ?? '').trim();
  const clean = cleanDisplayTitle(trimmedRaw, renamePrefix) || trimmedRaw;

  if (existing) {
    if (
      clean &&
      !isPlaceholderTitle(clean, promptId) &&
      isPlaceholderTitle(existing.title, promptId)
    ) {
      existing.title = clean;
      if (trimmedRaw) existing.rawTitle = trimmedRaw;
    } else if (trimmedRaw) {
      addAltTitle(existing, trimmedRaw, renamePrefix);
    }
    return existing;
  }

  const resolvedTitle =
    clean && !isPlaceholderTitle(clean, promptId)
      ? clean
      : trimmedRaw || promptId;
  const acc: MutableChatAcc = {
    promptId,
    title: resolvedTitle,
    rawTitle: trimmedRaw || resolvedTitle,
    altTitles: new Set<string>(),
    notes: [],
    briefFullParts: [],
    briefPreviewParts: [],
    isPinned: false,
    matchedPinIds: new Set<string>(),
    timestamp: 0,
  };
  map.set(promptId, acc);
  return acc;
}

function finalizeEntry(params: {
  entryId: string;
  kind: 'chat' | 'brief';
  promptId: string | null;
  title: string;
  rawTitle: string;
  altTitles: string[];
  note: string;
  briefText: string;
  hasFullBrief: boolean;
  templateId?: string;
  lineageStep?: number;
  lineageTotal?: number;
  lineageRootId?: string;
  isLineageRoot?: boolean;
  isLineageLatest?: boolean;
  isPinned: boolean;
  matchedPinIds: string[];
  tags: ChatTag[];
  timestamp: number;
}): LocalSearchEntry {
  return {
    ...params,
    _titleLower: params.title.toLowerCase(),
    _rawTitleLower: params.rawTitle.toLowerCase(),
    _altTitlesLower: params.altTitles.map((t) => t.toLowerCase()),
    _noteLower: params.note.toLowerCase(),
    _briefLower: params.briefText.toLowerCase(),
    _tagNamesLower: params.tags.map((t) => t.name.toLowerCase()),
  };
}

/**
 * Builds a deduplicated, read-only in-memory search index from existing local storage data
 * (`lineage`, `history`, `chatStats`, and `pins`). Performs zero storage reads/writes.
 */
export function buildLocalChatSearchIndex(data: LocalChatSearchSourceData): LocalSearchEntry[] {
  const renamePrefix = data.renamePrefix;
  const lineage = normalizeLineageStore(data.lineage);
  const history = Array.isArray(data.history) ? data.history : [];
  const normalizedStats = normalizeChatStatsMap(data.chatStats);
  const pins = normalizePinnedChats(data.pins);
  const tagsStore = data.tags ? normalizeTagsStore(data.tags) : createEmptyTagsStore();

  // Extract optional raw `title` from chatStats before normalization strips unknown fields
  const rawStatsTitleById = new Map<string, string>();
  if (data.chatStats && typeof data.chatStats === 'object' && !Array.isArray(data.chatStats)) {
    for (const [key, val] of Object.entries(data.chatStats as Record<string, unknown>)) {
      if (!key || FORBIDDEN_KEYS.has(key) || !val || typeof val !== 'object') continue;
      const rec = val as { promptId?: unknown; title?: unknown };
      const pid = extractValidId(rec.promptId) ?? extractValidId(key);
      if (pid && typeof rec.title === 'string' && rec.title.trim()) {
        rawStatsTitleById.set(pid, rec.title.trim());
      }
    }
  }

  const historyById = new Map<string, LocalChatSearchHistoryEntry>();
  for (const item of history) {
    if (!item || typeof item !== 'object') continue;
    const id = extractValidId(item.id);
    if (!id || typeof item.text !== 'string' || !item.text.trim()) continue;
    historyById.set(id, item);
  }

  // Compute lineage chain positions once
  const chainInfoByPromptId = new Map<
    string,
    {
      step: number;
      total: number;
      rootId: string;
      chainName?: string;
      isRoot: boolean;
      isLatest: boolean;
    }
  >();
  const chainMemberIdsByRoot = new Map<string, string[]>();
  for (const chain of getLineageChains(lineage)) {
    const steps = flattenChainSteps(chain);
    const total = steps.length;
    const rootId = chain.rootNode.id;
    chainMemberIdsByRoot.set(rootId, chain.nodeIds);
    const chainName = lineage.chainNames?.[rootId]?.trim() || undefined;
    for (const step of steps) {
      chainInfoByPromptId.set(step.node.id, {
        step: step.stepNumber,
        total,
        rootId,
        chainName,
        isRoot: step.isRoot,
        isLatest: step.isLatestInChain,
      });
    }
  }

  // Index incoming lineage edges by target promptId
  const incomingEdgesByToId = new Map<string, LineageEdge[]>();
  const allLineageIds = new Set<string>(Object.keys(lineage.nodes));
  for (const edge of lineage.edges) {
    if (!edge.fromId || !edge.toId || edge.fromId === edge.toId) continue;
    allLineageIds.add(edge.fromId);
    allLineageIds.add(edge.toId);
    const list = incomingEdgesByToId.get(edge.toId);
    if (list) list.push(edge);
    else incomingEdgesByToId.set(edge.toId, [edge]);
  }

  const byPromptId = new Map<string, MutableChatAcc>();
  const consumedHistoryIds = new Set<string>();

  // 1. Lineage nodes + attached incoming edge briefs
  for (const promptId of allLineageIds) {
    if (FORBIDDEN_KEYS.has(promptId)) continue;
    const node = lineage.nodes[promptId];
    const acc = getOrCreateChatAcc(byPromptId, promptId, node?.title, renamePrefix);

    if (node) {
      addUniqueText(acc.notes, node.note);
      acc.timestamp = Math.max(
        acc.timestamp,
        sanitizePositiveTs(node.stats?.lastActiveAt),
        sanitizePositiveTs(node.updatedAt),
        sanitizePositiveTs(node.createdAt)
      );
    }

    const chainInfo = chainInfoByPromptId.get(promptId);
    if (chainInfo) {
      acc.lineageStep = chainInfo.step;
      acc.lineageTotal = chainInfo.total;
      acc.lineageRootId = chainInfo.rootId;
      acc.isLineageRoot = chainInfo.isRoot;
      acc.isLineageLatest = chainInfo.isLatest;
      if (chainInfo.chainName) {
        addAltTitle(acc, chainInfo.chainName, renamePrefix);
      }
    }

    for (const edge of incomingEdgesByToId.get(promptId) ?? []) {
      acc.timestamp = Math.max(acc.timestamp, sanitizePositiveTs(edge.createdAt));
      if (!acc.templateId && edge.template) {
        acc.templateId = edge.template;
      }
      if (edge.historyId && historyById.has(edge.historyId)) {
        const hist = historyById.get(edge.historyId)!;
        addUniqueText(acc.briefFullParts, hist.text);
        consumedHistoryIds.add(hist.id);
        acc.templateId = hist.templateId || acc.templateId;
        acc.timestamp = Math.max(acc.timestamp, sanitizePositiveTs(hist.createdAt));
      } else if (edge.briefPreview) {
        addUniqueText(acc.briefPreviewParts, edge.briefPreview);
      }
    }
  }

  // 2. Handoff briefs not already linked via LineageEdge.historyId
  const standaloneBriefs: LocalSearchEntry[] = [];
  const seenBriefIds = new Set<string>();

  for (const item of history) {
    if (!item || typeof item !== 'object') continue;
    const id = extractValidId(item.id);
    if (!id || seenBriefIds.has(id) || consumedHistoryIds.has(id)) continue;
    const text = typeof item.text === 'string' ? item.text.trim() : '';
    if (!text) continue;
    seenBriefIds.add(id);

    const linkedPromptId =
      extractValidId(item.targetPromptId) ?? extractValidId(item.sourcePromptId);
    const rawBriefTitle =
      (typeof item.title === 'string' && item.title.trim()) ||
      (typeof item.sourceTitle === 'string' && item.sourceTitle.trim()) ||
      '';

    if (linkedPromptId) {
      const acc = getOrCreateChatAcc(byPromptId, linkedPromptId, rawBriefTitle, renamePrefix);
      addUniqueText(acc.briefFullParts, text);
      if (item.templateId) {
        acc.templateId = item.templateId;
      }
      acc.timestamp = Math.max(acc.timestamp, sanitizePositiveTs(item.createdAt));
    } else {
      const cleanTitle =
        cleanDisplayTitle(rawBriefTitle, renamePrefix) || rawBriefTitle || 'Handoff Brief';
      standaloneBriefs.push(
        finalizeEntry({
          entryId: `brief:${id}`,
          kind: 'brief',
          promptId: null,
          title: cleanTitle,
          rawTitle: rawBriefTitle || cleanTitle,
          altTitles: [],
          note: '',
          briefText: text,
          hasFullBrief: true,
          templateId: item.templateId,
          isPinned: false,
          matchedPinIds: [],
          tags: [],
          timestamp: sanitizePositiveTs(item.createdAt),
        })
      );
    }
  }

  // 3. Pinned chats (enrich existing entries with Pinned status + index standalone pins)
  for (const pin of pins) {
    const resolved = resolvePinTarget(pin, lineage);
    const displayLabel = getPinDisplayLabel(pin, resolved);

    const targetAcc = getOrCreateChatAcc(
      byPromptId,
      resolved.targetId,
      displayLabel,
      renamePrefix
    );
    targetAcc.isPinned = true;
    targetAcc.matchedPinIds.add(pin.id);
    addAltTitle(targetAcc, pin.customLabel, renamePrefix);
    addAltTitle(targetAcc, pin.title, renamePrefix);
    targetAcc.timestamp = Math.max(targetAcc.timestamp, sanitizePositiveTs(pin.pinnedAt));

    if (pin.id !== resolved.targetId && byPromptId.has(pin.id)) {
      const origAcc = byPromptId.get(pin.id)!;
      origAcc.isPinned = true;
      origAcc.matchedPinIds.add(pin.id);
      addAltTitle(origAcc, pin.customLabel, renamePrefix);
    }

    if (pin.followLineage !== false) {
      for (const memberId of resolved.chainPromptIds) {
        const memberAcc = byPromptId.get(memberId);
        if (memberAcc) {
          memberAcc.matchedPinIds.add(pin.id);
        }
      }
    }
  }

  // 4. Chat stats (enrich timestamps + index any titled chatStats not already covered)
  for (const [promptId, stat] of Object.entries(normalizedStats)) {
    const statTs = Math.max(
      sanitizePositiveTs(stat.lastActiveAt),
      sanitizePositiveTs(stat.firstSeenAt)
    );
    const rawTitle = rawStatsTitleById.get(promptId);

    const existing = byPromptId.get(promptId);
    if (existing) {
      existing.timestamp = Math.max(existing.timestamp, statTs);
      if (rawTitle) {
        const clean = cleanDisplayTitle(rawTitle, renamePrefix) || rawTitle;
        if (
          clean &&
          !isPlaceholderTitle(clean, promptId) &&
          isPlaceholderTitle(existing.title, promptId)
        ) {
          existing.title = clean;
          existing.rawTitle = rawTitle;
        } else {
          addAltTitle(existing, rawTitle, renamePrefix);
        }
      }
    } else if (rawTitle && !isPlaceholderTitle(rawTitle, promptId)) {
      const acc = getOrCreateChatAcc(byPromptId, promptId, rawTitle, renamePrefix);
      acc.timestamp = Math.max(acc.timestamp, statTs);
    }
  }

  // 5. Tagged chats (ensure any tagged promptId is searchable by #tag even if not in lineage/pins)
  for (const [promptId, tagIds] of Object.entries(tagsStore.assignments)) {
    if (!tagIds || tagIds.length === 0 || FORBIDDEN_KEYS.has(promptId)) continue;
    if (!byPromptId.has(promptId)) {
      const rawTitle = rawStatsTitleById.get(promptId);
      const stat = normalizedStats[promptId];
      const acc = getOrCreateChatAcc(byPromptId, promptId, rawTitle, renamePrefix);
      if (stat) {
        acc.timestamp = Math.max(
          acc.timestamp,
          sanitizePositiveTs(stat.lastActiveAt),
          sanitizePositiveTs(stat.firstSeenAt)
        );
      }
    }
  }

  const entries: LocalSearchEntry[] = [];
  for (const acc of byPromptId.values()) {
    const hasFullBrief = acc.briefFullParts.length > 0;
    const briefText = hasFullBrief
      ? acc.briefFullParts.join('\n\n')
      : acc.briefPreviewParts.join('\n\n');

    const chainMembers = acc.lineageRootId
      ? (chainMemberIdsByRoot.get(acc.lineageRootId) ?? [acc.promptId])
      : [acc.promptId];
    const memberIds = chainMembers.includes(acc.promptId)
      ? chainMembers
      : [acc.promptId, ...chainMembers];
    const entryTags = getEffectiveTags(tagsStore, memberIds);

    entries.push(
      finalizeEntry({
        entryId: `chat:${acc.promptId}`,
        kind: 'chat',
        promptId: acc.promptId,
        title: acc.title,
        rawTitle: acc.rawTitle,
        altTitles: Array.from(acc.altTitles),
        note: acc.notes.join(' · '),
        briefText,
        hasFullBrief,
        templateId: acc.templateId,
        lineageStep: acc.lineageStep,
        lineageTotal: acc.lineageTotal,
        lineageRootId: acc.lineageRootId,
        isLineageRoot: acc.isLineageRoot,
        isLineageLatest: acc.isLineageLatest,
        isPinned: acc.isPinned,
        matchedPinIds: Array.from(acc.matchedPinIds),
        tags: entryTags,
        timestamp: acc.timestamp,
      })
    );
  }

  entries.push(...standaloneBriefs);
  return entries;
}

function isWordBoundaryChar(code: number): boolean {
  // Space, punctuation, markdown symbols
  return !(
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) // a-z
  );
}

function hasWordStartMatch(haystackLower: string, needleLower: string): boolean {
  if (!haystackLower || !needleLower) return false;
  let from = 0;
  while (from <= haystackLower.length - needleLower.length) {
    const idx = haystackLower.indexOf(needleLower, from);
    if (idx === -1) return false;
    if (idx === 0 || isWordBoundaryChar(haystackLower.charCodeAt(idx - 1))) {
      return true;
    }
    from = idx + 1;
  }
  return false;
}

function countOccurrences(haystackLower: string, needleLower: string, cap = 5): number {
  if (!haystackLower || !needleLower) return 0;
  let count = 0;
  let from = 0;
  while (count < cap && from <= haystackLower.length - needleLower.length) {
    const idx = haystackLower.indexOf(needleLower, from);
    if (idx === -1) break;
    count++;
    from = idx + needleLower.length;
  }
  return count;
}

function matchesMarkdownHeading(rawText: string, needleLower: string): boolean {
  if (!rawText || !needleLower) return false;
  const lines = rawText.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('#')) {
      const headingBody = trimmed.replace(/^#{1,6}\s*/, '').toLowerCase();
      if (headingBody.includes(needleLower)) {
        return true;
      }
    }
  }
  return false;
}

function scoreTitleToken(targetsLower: readonly string[], tokenLower: string): number {
  let best = 0;
  for (const target of targetsLower) {
    if (!target) continue;
    if (target === tokenLower) {
      best = Math.max(best, 400);
    } else if (target.startsWith(tokenLower)) {
      best = Math.max(best, 340);
    } else if (hasWordStartMatch(target, tokenLower)) {
      best = Math.max(best, 280);
    } else if (target.includes(tokenLower)) {
      best = Math.max(best, 230);
    }
  }
  return best;
}

function scoreTitlePhraseBonus(targetsLower: readonly string[], phraseLower: string): number {
  let best = 0;
  for (const target of targetsLower) {
    if (!target) continue;
    if (target === phraseLower) {
      best = Math.max(best, 400);
    } else if (target.startsWith(phraseLower)) {
      best = Math.max(best, 250);
    } else if (hasWordStartMatch(target, phraseLower)) {
      best = Math.max(best, 140);
    } else if (target.includes(phraseLower)) {
      best = Math.max(best, 80);
    }
  }
  return best;
}

/**
 * Strips raw markdown noise (code fences, leading `#` heading hashes, excess whitespace)
 * so snippet previews render cleanly in compact UI rows.
 */
export function cleanMarkdownForSnippet(text: string): string {
  if (!text) return '';
  return text
    .replace(/```[^\r\n]*\r?\n?/g, ' ')
    .replace(/~~~[^\r\n]*\r?\n?/g, ' ')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface MatchSpan {
  start: number;
  end: number;
  tokenIndex: number;
}

function findTokenSpans(textLower: string, tokensLower: readonly string[]): MatchSpan[] {
  const spans: MatchSpan[] = [];
  for (let ti = 0; ti < tokensLower.length; ti++) {
    const tok = tokensLower[ti];
    if (!tok) continue;
    let from = 0;
    while (from <= textLower.length - tok.length) {
      const idx = textLower.indexOf(tok, from);
      if (idx === -1) break;
      spans.push({ start: idx, end: idx + tok.length, tokenIndex: ti });
      from = idx + tok.length;
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  return spans;
}

function mergeOverlappingSpans(spans: readonly MatchSpan[]): Array<{ start: number; end: number }> {
  if (spans.length === 0) return [];
  const merged: Array<{ start: number; end: number }> = [
    { start: spans[0].start, end: spans[0].end },
  ];
  for (let i = 1; i < spans.length; i++) {
    const cur = spans[i];
    const last = merged[merged.length - 1];
    if (cur.start <= last.end) {
      if (cur.end > last.end) last.end = cur.end;
    } else {
      merged.push({ start: cur.start, end: cur.end });
    }
  }
  return merged;
}

/**
 * Extracts a compact, markdown-cleaned snippet window centered on the densest cluster
 * of matched query tokens, trimmed near word boundaries with `…` ellipses, and split into
 * `{ text, match }[]` segments suitable for pure DOM `<mark>` highlighting.
 */
export function extractSnippetParts(
  text: string,
  tokens: readonly string[],
  maxLen: number = DEFAULT_SNIPPET_MAX_LEN
): SnippetPart[] {
  const cleaned = cleanMarkdownForSnippet(text);
  if (!cleaned) return [];

  const safeMaxLen = Math.max(24, Math.floor(maxLen));
  const uniqueTokens = Array.from(
    new Set(
      tokens
        .map((t) => t.trim().toLowerCase())
        .filter((t) => t.length > 0)
    )
  ).sort((a, b) => b.length - a.length);

  if (uniqueTokens.length === 0) {
    if (cleaned.length <= safeMaxLen) {
      return [{ text: cleaned, match: false }];
    }
    let cut = safeMaxLen;
    const spaceIdx = cleaned.lastIndexOf(' ', safeMaxLen);
    if (spaceIdx > Math.floor(safeMaxLen * 0.6)) {
      cut = spaceIdx;
    }
    return [{ text: `${cleaned.slice(0, cut).trimEnd()}…`, match: false }];
  }

  const cleanedLower = cleaned.toLowerCase();
  const spans = findTokenSpans(cleanedLower, uniqueTokens);

  if (spans.length === 0) {
    if (cleaned.length <= safeMaxLen) {
      return [{ text: cleaned, match: false }];
    }
    let cut = safeMaxLen;
    const spaceIdx = cleaned.lastIndexOf(' ', safeMaxLen);
    if (spaceIdx > Math.floor(safeMaxLen * 0.6)) {
      cut = spaceIdx;
    }
    return [{ text: `${cleaned.slice(0, cut).trimEnd()}…`, match: false }];
  }

  let winStart = 0;
  let winEnd = cleaned.length;

  if (cleaned.length > safeMaxLen) {
    const lead = Math.floor(safeMaxLen * 0.28);
    let bestStart = 0;
    let bestDistinct = -1;
    let bestCount = -1;

    for (const span of spans) {
      const candidateStart = Math.max(
        0,
        Math.min(cleaned.length - safeMaxLen, span.start - lead)
      );
      const candidateEnd = candidateStart + safeMaxLen;

      const distinct = new Set<number>();
      let count = 0;
      for (const s of spans) {
        if (s.end > candidateStart && s.start < candidateEnd) {
          distinct.add(s.tokenIndex);
          count++;
        }
      }

      if (
        distinct.size > bestDistinct ||
        (distinct.size === bestDistinct && count > bestCount)
      ) {
        bestDistinct = distinct.size;
        bestCount = count;
        bestStart = candidateStart;
      }
    }

    winStart = bestStart;
    winEnd = Math.min(cleaned.length, bestStart + safeMaxLen);

    // Find first & last match inside the chosen window so word-boundary trimming never clips matches
    let firstMatchInWin = winEnd;
    let lastMatchEndInWin = winStart;
    for (const s of spans) {
      if (s.start >= winStart && s.start < winEnd) {
        if (s.start < firstMatchInWin) firstMatchInWin = s.start;
        if (s.end <= winEnd && s.end > lastMatchEndInWin) lastMatchEndInWin = s.end;
      }
    }

    // Snap winStart forward to next word boundary when mid-word
    if (winStart > 0 && !isWordBoundaryChar(cleaned.charCodeAt(winStart - 1))) {
      const nextSpace = cleaned.indexOf(' ', winStart);
      if (
        nextSpace !== -1 &&
        nextSpace - winStart <= 18 &&
        nextSpace + 1 <= firstMatchInWin
      ) {
        winStart = nextSpace + 1;
      }
    }

    // Snap winEnd backward to previous word boundary when mid-word
    if (winEnd < cleaned.length && !isWordBoundaryChar(cleaned.charCodeAt(winEnd))) {
      const prevSpace = cleaned.lastIndexOf(' ', winEnd);
      if (
        prevSpace !== -1 &&
        winEnd - prevSpace <= 18 &&
        prevSpace >= lastMatchEndInWin &&
        prevSpace > winStart
      ) {
        winEnd = prevSpace;
      }
    }

    // Trim any outer whitespace inside slice
    while (winStart < winEnd && cleaned[winStart] === ' ') winStart++;
    while (winEnd > winStart && cleaned[winEnd - 1] === ' ') winEnd--;
  }

  const slice = cleaned.slice(winStart, winEnd);
  if (!slice) return [];

  const hasLeadingEllipsis = winStart > 0;
  const hasTrailingEllipsis = winEnd < cleaned.length;

  const sliceSpans = mergeOverlappingSpans(findTokenSpans(slice.toLowerCase(), uniqueTokens));
  const parts: SnippetPart[] = [];

  let cursor = 0;
  for (const span of sliceSpans) {
    if (span.start > cursor) {
      parts.push({ text: slice.slice(cursor, span.start), match: false });
    }
    if (span.end > span.start) {
      parts.push({ text: slice.slice(span.start, span.end), match: true });
    }
    cursor = span.end;
  }
  if (cursor < slice.length) {
    parts.push({ text: slice.slice(cursor), match: false });
  }

  if (hasLeadingEllipsis) {
    if (parts.length > 0 && !parts[0].match) {
      parts[0] = { text: `…${parts[0].text}`, match: false };
    } else {
      parts.unshift({ text: '…', match: false });
    }
  }

  if (hasTrailingEllipsis) {
    const lastIdx = parts.length - 1;
    if (lastIdx >= 0 && !parts[lastIdx].match) {
      parts[lastIdx] = { text: `${parts[lastIdx].text}…`, match: false };
    } else {
      parts.push({ text: '…', match: false });
    }
  }

  return parts.filter((p) => p.text.length > 0);
}

function matchTagsForToken(
  tags: readonly ChatTag[],
  tagNamesLower: readonly string[],
  needleLower: string,
  weights: { exact: number; prefix: number; wordStart: number; substring: number }
): { score: number; matched: ChatTag[] } {
  if (!needleLower || tags.length === 0) return { score: 0, matched: [] };
  let best = 0;
  const matched: ChatTag[] = [];

  for (let i = 0; i < tags.length; i++) {
    const nameLower = tagNamesLower[i];
    if (!nameLower) continue;
    let s = 0;
    if (nameLower === needleLower) {
      s = weights.exact;
    } else if (nameLower.startsWith(needleLower)) {
      s = weights.prefix;
    } else if (hasWordStartMatch(nameLower, needleLower)) {
      s = weights.wordStart;
    } else if (nameLower.includes(needleLower)) {
      s = weights.substring;
    }
    if (s > 0) {
      matched.push(tags[i]);
      if (s > best) best = s;
    }
  }
  return { score: best, matched };
}

function appendTagBadges(
  badges: string[],
  tagsToShow: readonly ChatTag[],
  maxChips = 3
): void {
  const unique: ChatTag[] = [];
  const seen = new Set<string>();
  for (const t of tagsToShow) {
    if (!seen.has(t.id)) {
      seen.add(t.id);
      unique.push(t);
    }
  }
  const visible = unique.slice(0, maxChips);
  for (const tag of visible) {
    badges.push(`#${tag.name}`);
  }
  if (unique.length > maxChips) {
    badges.push(`+${unique.length - maxChips}`);
  }
}

/**
 * Runs multi-term AND search across local chat titles, user notes, handoff briefs, and `#tag` filters,
 * ranking by field relevance with smooth recency & pinned tie-breakers.
 */
export function searchLocalChats(
  entries: readonly LocalSearchEntry[],
  query: string,
  options: LocalChatSearchOptions = {}
): LocalChatSearchHit[] {
  const trimmed = (query ?? '').trim();
  const isHashTagQuery = trimmed.startsWith('#');
  if (!isHashTagQuery && trimmed.length < 2) {
    return [];
  }

  const limit =
    typeof options.limit === 'number' && options.limit > 0
      ? Math.floor(options.limit)
      : DEFAULT_MAX_RESULTS;
  const now = typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now();
  const snippetMaxLen = options.snippetMaxLen ?? DEFAULT_SNIPPET_MAX_LEN;

  const hits: LocalChatSearchHit[] = [];

  if (isHashTagQuery) {
    const tagQuery = normalizeTagQuery(trimmed);

    for (const entry of entries) {
      if (entry.tags.length === 0) continue;

      let score = 0;
      let matchedTags: ChatTag[] = [];
      let matchedTitle = false;
      let matchedNote = false;
      let matchedBrief = false;
      let snippetSource: 'note' | 'brief' | null = null;
      let snippetParts: SnippetPart[] = [];

      if (tagQuery === '') {
        score = 220 + Math.min(12, entry.tags.length * 2);
        matchedTags = entry.tags;
      } else {
        const fullMatch = matchTagsForToken(entry.tags, entry._tagNamesLower, tagQuery, {
          exact: 460,
          prefix: 380,
          wordStart: 320,
          substring: 260,
        });

        if (fullMatch.score > 0) {
          score = fullMatch.score;
          matchedTags = fullMatch.matched;
        } else if (tagQuery.includes(' ')) {
          const parts = tagQuery.split(/\s+/).filter(Boolean);
          const firstTagTok = parts[0];
          const restTokens = parts.slice(1);
          const tagHit = matchTagsForToken(entry.tags, entry._tagNamesLower, firstTagTok, {
            exact: 380,
            prefix: 320,
            wordStart: 270,
            substring: 220,
          });
          if (tagHit.score <= 0) continue;

          const titleTargets = [entry._titleLower, entry._rawTitleLower, ...entry._altTitlesLower].filter(
            Boolean
          );
          let allRestMatched = true;
          let extraScore = 0;

          for (const tok of restTokens) {
            const tScore = scoreTitleToken(titleTargets, tok);
            const nScore = entry._noteLower && entry._noteLower.includes(tok) ? 130 : 0;
            const bScore = entry._briefLower && entry._briefLower.includes(tok) ? 70 : 0;
            const tgHit = matchTagsForToken(entry.tags, entry._tagNamesLower, tok, {
              exact: 200,
              prefix: 160,
              wordStart: 130,
              substring: 110,
            });
            const best = Math.max(tScore, nScore, bScore, tgHit.score);
            if (best <= 0) {
              allRestMatched = false;
              break;
            }
            if (tScore > 0) matchedTitle = true;
            if (nScore > 0) matchedNote = true;
            if (bScore > 0) matchedBrief = true;
            if (tgHit.matched.length > 0) {
              matchedTags = [...matchedTags, ...tgHit.matched];
            }
            extraScore += best;
          }

          if (!allRestMatched) continue;
          matchedTags = [...tagHit.matched, ...matchedTags];
          score = tagHit.score + extraScore / Math.max(1, restTokens.length);
          if (matchedNote) {
            snippetSource = 'note';
            snippetParts = extractSnippetParts(entry.note, restTokens, snippetMaxLen);
          } else if (matchedBrief) {
            snippetSource = 'brief';
            snippetParts = extractSnippetParts(entry.briefText, restTokens, snippetMaxLen);
          }
        } else {
          continue;
        }
      }

      if (entry.timestamp > 0) {
        const ageDays = Math.max(0, (now - entry.timestamp) / DAY_MS);
        score += 12 / (1 + ageDays / 7);
      }
      if (entry.isPinned) {
        score += 5;
      }

      const badges: string[] = [];
      appendTagBadges(badges, matchedTags.length > 0 ? matchedTags : entry.tags, 3);
      if (entry.isPinned) {
        badges.push('Pinned');
      }
      if (entry.lineageStep && entry.lineageTotal && entry.lineageTotal > 1) {
        badges.push(`Lineage #${entry.lineageStep}/${entry.lineageTotal}`);
      }

      hits.push({
        entry,
        score: Math.round(score * 100) / 100,
        matchedFields: {
          title: matchedTitle,
          note: matchedNote,
          brief: matchedBrief,
          tag: true,
        },
        matchedTags,
        snippetParts,
        snippetSource,
        badges,
      });
    }

    hits.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.entry.timestamp !== a.entry.timestamp) return b.entry.timestamp - a.entry.timestamp;
      return a.entry.title.localeCompare(b.entry.title);
    });

    return hits.slice(0, limit);
  }

  const rawTokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  if (rawTokens.length === 0) {
    return [];
  }

  const tokens = Array.from(new Set(rawTokens));
  const normalizedPhrase = rawTokens.join(' ');

  for (const entry of entries) {
    const titleTargets = [entry._titleLower, entry._rawTitleLower, ...entry._altTitlesLower].filter(
      Boolean
    );

    let allTokensMatched = true;
    let tokenScoreSum = 0;
    let titleMatchCount = 0;
    let noteMatchCount = 0;
    let briefMatchCount = 0;
    let tagMatchCount = 0;
    const matchedTagMap = new Map<string, ChatTag>();

    for (const tok of tokens) {
      const titleScore = scoreTitleToken(titleTargets, tok);

      let noteScore = 0;
      if (entry._noteLower && entry._noteLower.includes(tok)) {
        noteScore = hasWordStartMatch(entry._noteLower, tok) ? 150 : 125;
      }

      let briefScore = 0;
      if (entry._briefLower && entry._briefLower.includes(tok)) {
        const inHeading = matchesMarkdownHeading(entry.briefText, tok);
        const baseBrief = inHeading
          ? 95
          : hasWordStartMatch(entry._briefLower, tok)
            ? 75
            : 60;
        const occCount = countOccurrences(entry._briefLower, tok, 4);
        const multiBonus = occCount > 1 ? Math.min(18, (occCount - 1) * 6) : 0;
        briefScore = baseBrief + multiBonus;
      }

      const tagMatch = matchTagsForToken(entry.tags, entry._tagNamesLower, tok, {
        exact: 175,
        prefix: 145,
        wordStart: 125,
        substring: 105,
      });
      const tagScore = tagMatch.score;

      const bestTokScore = Math.max(titleScore, noteScore, briefScore, tagScore);
      if (bestTokScore <= 0) {
        allTokensMatched = false;
        break;
      }

      if (titleScore > 0) titleMatchCount++;
      if (noteScore > 0) noteMatchCount++;
      if (briefScore > 0) briefMatchCount++;
      if (tagScore > 0) {
        tagMatchCount++;
        for (const t of tagMatch.matched) {
          matchedTagMap.set(t.id, t);
        }
      }

      // Mild synergy if the same token hits multiple fields
      const fieldsHit =
        (titleScore > 0 ? 1 : 0) +
        (noteScore > 0 ? 1 : 0) +
        (briefScore > 0 ? 1 : 0) +
        (tagScore > 0 ? 1 : 0);
      tokenScoreSum += bestTokScore + (fieldsHit > 1 ? 8 : 0);
    }

    if (!allTokensMatched) continue;

    let score = tokenScoreSum / tokens.length;

    // Full-phrase bonuses keep exact/prefix/word-start title matches cleanly tiered above note & brief matches
    const titlePhraseBonus = scoreTitlePhraseBonus(titleTargets, normalizedPhrase);
    if (titlePhraseBonus > 0) {
      score += titlePhraseBonus;
    } else if (entry._noteLower && entry._noteLower.includes(normalizedPhrase)) {
      score += 35;
    } else if (entry._briefLower && entry._briefLower.includes(normalizedPhrase)) {
      score += 20;
    }

    // Small bounded tie-break bonuses for recency (0..12) and pinned (+5)
    if (entry.timestamp > 0) {
      const ageDays = Math.max(0, (now - entry.timestamp) / DAY_MS);
      score += 12 / (1 + ageDays / 7);
    }
    if (entry.isPinned) {
      score += 5;
    }

    const matchedTitle = titleMatchCount > 0;
    const matchedNote = noteMatchCount > 0;
    const matchedBrief = briefMatchCount > 0;
    const matchedTag = tagMatchCount > 0;
    const matchedTags = Array.from(matchedTagMap.values());

    let snippetSource: 'note' | 'brief' | null = null;
    let snippetParts: SnippetPart[] = [];

    if (matchedNote && noteMatchCount >= briefMatchCount) {
      snippetSource = 'note';
      snippetParts = extractSnippetParts(entry.note, tokens, snippetMaxLen);
    } else if (matchedBrief) {
      snippetSource = 'brief';
      snippetParts = extractSnippetParts(entry.briefText, tokens, snippetMaxLen);
    } else if (matchedNote) {
      snippetSource = 'note';
      snippetParts = extractSnippetParts(entry.note, tokens, snippetMaxLen);
    }

    const badges: string[] = [];
    if (entry.isPinned) {
      badges.push('Pinned');
    }
    if (entry.lineageStep && entry.lineageTotal && entry.lineageTotal > 1) {
      badges.push(`Lineage #${entry.lineageStep}/${entry.lineageTotal}`);
    }
    if (matchedTags.length > 0) {
      appendTagBadges(badges, matchedTags, 2);
    }
    if (matchedNote) {
      badges.push('Note');
    }
    if (matchedBrief || entry.kind === 'brief') {
      badges.push('Brief');
    }

    hits.push({
      entry,
      score: Math.round(score * 100) / 100,
      matchedFields: {
        title: matchedTitle,
        note: matchedNote,
        brief: matchedBrief,
        ...(matchedTag ? { tag: true } : {}),
      },
      matchedTags,
      snippetParts,
      snippetSource,
      badges,
    });
  }

  hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.entry.timestamp !== a.entry.timestamp) return b.entry.timestamp - a.entry.timestamp;
    return a.entry.title.localeCompare(b.entry.title);
  });

  return hits.slice(0, limit);
}
