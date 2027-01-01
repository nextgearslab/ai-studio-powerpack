import {
  normalizePinnedChats,
  resolvePinTarget,
  type PinnedChat,
} from '../real-links/pins';
import {
  computeChainTelemetryRollup,
  formatBriefTokensEstimate,
  formatCompactTokens,
  formatDuration,
  formatShortModel,
  formatUsdCost,
  mergeChatTelemetryStats,
  type ChatStatsMap,
  type ChatTelemetryStats,
} from './chat-stats';
import {
  cleanDisplayTitle,
  flattenChainSteps,
  getChainDisplayTitle,
  getLineageChains,
  isPlaceholderTitle,
  normalizeLineageStore,
  stripTransferPrefix,
  type LineageChain,
  type LineageStore,
  type OrderedChainStep,
} from './lineage';
import {
  CONTEXT_SIZE_TOOLTIP,
  DAY_MS,
  SHORT_MONTHS,
  buildChainSpanTitle,
  buildChainTotalSizeTitle,
  buildPromptHref,
  buildTokenBreakdownTitle,
  findHistoryBrief,
  formatCompactAge,
  formatDateWithAge,
  formatTime12h,
  formatTooltipDateTime,
  resolveStepTimestampMs,
  startOfLocalDay,
} from './lineage-ui';
export { resolveStepTimestampMs };
import { DEFAULT_RENAME_PREFIX, type HandoffHistoryEntry } from './state';
import {
  createEmptyExternalLinksStore,
  getEffectiveExternalLink,
  type ExternalContinuation,
  type ExternalLinksStore,
} from './external-links';
import {
  countTaggedEntities,
  createEmptyTagsStore,
  getEffectiveTags,
  matchesTagFilter,
  type ChatTag,
  type ChatTagsStore,
  type TagEntityCounts,
  type TagFilter,
} from './tags';

export type HistoryFilter = 'all' | 'active' | 'chains' | 'pinned' | 'transferred';

export interface HistoryRowInput {
  index: number;
  title: string;
  promptId: string | null;
  updatedText: string;
  updatedTimestampRaw?: string | null;
}

export type HistoryTimestampSource = 'chat_stats' | 'dom_attr' | 'dom_date_text' | 'fuzzy' | 'none';
export type HistoryTimestampGranularity =
  | 'exact'
  | 'exact_date'
  | 'minute'
  | 'hour'
  | 'day'
  | 'week'
  | 'month'
  | 'year'
  | 'none';

export interface ResolvedHistoryTimestamp {
  timestampMs: number | null;
  source: HistoryTimestampSource;
  isEstimated: boolean;
  granularity: HistoryTimestampGranularity;
  hasTime: boolean;
  approxCount: number | null;
  /**
   * When the native AI Studio Updated cell is strictly newer than the local browser's
   * `chatStats.lastActiveAt` (e.g. continued on mobile/another device), records the stale
   * local timestamp so tooltips can explain both without downgrading the row date/bucket.
   */
  staleLocalLastActiveAt?: number | null;
  /** True when a fresher native AI Studio date overrode a stale local browser timestamp. */
  overrodeStaleLocal?: boolean;
  /** Raw native AI Studio Updated text that resolved this timestamp. */
  nativeLabel?: string | null;
}

export interface ParsedNativeUpdatedDate {
  resolved: ResolvedHistoryTimestamp;
  nativeBucket: HistoryTimeBucket | null;
  /**
   * Earliest plausible real-world timestamp (ms) that could legitimately produce this
   * native AI Studio Updated text/attribute. Any local `lastActiveAt` strictly older
   * than this lower bound is stale (the chat was updated more recently elsewhere).
   */
  nativeLowerBoundMs: number;
  rawText: string;
}

export interface HistoryRowUpdatedDisplay {
  primaryText: string;
  subText: string | null;
  tooltip: string;
  isEstimated: boolean;
  timestampMs: number | null;
  source: HistoryTimestampSource;
}

export interface HistoryTimeBucket {
  key: string;
  label: string;
}

export interface HistoryBucketJumpTarget {
  bucketKey: string;
  label: string;
  rowIndex: number;
  promptId: string | null;
}

export interface HistoryRowMetaItem {
  kind: 'turns' | 'size' | 'model' | 'note';
  text: string;
  tooltip?: string;
}

export interface HistoryFoldedMember {
  rowIndex: number;
  promptId: string | null;
  title: string;
  updatedText: string;
  isTransferred: boolean;
}

export interface HistoryRowPillInfo {
  mode: 'grouped' | 'flat';
  label: string;
  tone: 'grouped' | 'og' | 'latest' | 'step';
  stepCount: number;
  stepNumber: number | null;
  turnsLabel: string | null;
  customChainTitle: string | null;
  tooltip: string;
}

export interface HistoryRowViewModel {
  rowIndex: number;
  visible: boolean;
  isTransferred: boolean;
  isPinned: boolean;
  /** True when this row or (for a grouped chain head) a follow-lineage member of its chain is pinned. */
  isChainPinned: boolean;
  /** Exact promptId to toggle when clicking the row's 1-click Pin/Unpin button, or null if unavailable. */
  pinTargetId: string | null;
  /** Display title to pass when pinning `pinTargetId`. */
  pinTargetTitle: string | null;
  chainId: string | null;
  chainRole: 'head' | 'member' | 'none';
  foldedIntoRowIndex: number | null;
  foldedMembers: HistoryFoldedMember[];
  resolvedPromptId: string | null;
  chainRootId: string | null;
  chainStepNumber: number | null;
  chainTotalSteps: number;
  isChainRoot: boolean;
  isChainLatest: boolean;
  chainPill: HistoryRowPillInfo | null;
  updatedDisplay: HistoryRowUpdatedDisplay | null;
  bucketKey: string | null;
  bucketHeader: string | null;
  isFirstVisibleBucket: boolean;
  singleChatMeta: HistoryRowMetaItem[];
  /** All promptIds represented by this row (single chat ID, or full chain member IDs when grouped). */
  memberPromptIds: string[];
  /** True when this row represents a grouped multi-chat chain head. */
  isGroupedChainRow: boolean;
  /** Effective deduped tags across `memberPromptIds`. */
  effectiveTags: ChatTag[];
  /** Effective external cross-account continuation link across `memberPromptIds`, if any. */
  externalLink: ExternalContinuation | null;
}

export interface HistoryPopoverSummaryChip {
  kind: 'total-size' | 'quota' | 'active' | 'cost';
  label: string;
  tooltip?: string;
}

export interface HistoryPopoverStepModel {
  stepNumber: number;
  promptId: string;
  href: string;
  rawTitle: string;
  displayTitle: string;
  depth: number;
  isRoot: boolean;
  isLatest: boolean;
  isTransferred: boolean;
  isPinned: boolean;
  turns: number;
  peakContextTokens: number;
  statsSummary: string;
  statsTooltip?: string;
  timestampMs: number | null;
  relativeTime: string;
  timeTooltip?: string;
  note: string | null;
  briefText: string | null;
  briefSizeLabel: string | null;
}

export interface HistoryChainPopoverModel {
  chainRootId: string;
  headerTitle: string;
  isCustomTitle: boolean;
  ogSubtitle: string | null;
  countBadgeText: string;
  totalChats: number;
  totalTurns: number;
  branchCount: number;
  summaryChips: HistoryPopoverSummaryChip[];
  steps: HistoryPopoverStepModel[];
}

export interface BuildHistoryPopoverOptions {
  chainRootId: string;
  lineage: LineageStore;
  chatStats?: ChatStatsMap;
  history?: readonly HandoffHistoryEntry[];
  pins?: readonly PinnedChat[];
  rows?: readonly HistoryRowInput[];
  renamePrefix?: string;
  now?: number;
}

export interface HistoryFilterCounts {
  total: number;
  active: number;
  chains: number;
  pinned: number;
  transferred: number;
  foldedCount: number;
}

export interface OrganizeHistoryOptions {
  rows: readonly HistoryRowInput[];
  lineage: LineageStore;
  pins: readonly PinnedChat[];
  filter: HistoryFilter;
  groupChains: boolean;
  searchQuery: string;
  renamePrefix?: string;
  chatStats?: ChatStatsMap;
  tagsStore?: ChatTagsStore | null;
  tagFilter?: TagFilter;
  externalLinksStore?: ExternalLinksStore | null;
  now?: number;
}

export interface OrganizeHistoryResult {
  viewModels: HistoryRowViewModel[];
  counts: HistoryFilterCounts;
  searchBypassActive: boolean;
  bucketTargets: HistoryBucketJumpTarget[];
  tagCounts: TagEntityCounts;
}

/**
 * Extracts the ordered, deduplicated list of visible time-bucket jump targets
 * from organized history row view models. Hidden/filtered rows are excluded,
 * and each bucket maps to its first visible row index & resolved prompt ID.
 */
export function extractVisibleBucketJumpTargets(
  viewModels: readonly Pick<
    HistoryRowViewModel,
    'rowIndex' | 'visible' | 'bucketKey' | 'bucketHeader' | 'resolvedPromptId'
  >[]
): HistoryBucketJumpTarget[] {
  const targets: HistoryBucketJumpTarget[] = [];
  const seenKeys = new Set<string>();

  for (const vm of viewModels) {
    if (!vm.visible) continue;
    const label = vm.bucketHeader?.trim() ?? '';
    if (!label) continue;
    const key = vm.bucketKey?.trim() || label.toLowerCase();
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    targets.push({
      bucketKey: key,
      label,
      rowIndex: vm.rowIndex,
      promptId: vm.resolvedPromptId ?? null,
    });
  }

  return targets;
}

export function normalizeHistoryTitle(raw: string): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function isTransferredTitle(title: string, renamePrefix?: string): boolean {
  const trimmed = (title ?? '').trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();

  const prefixes: string[] = ['[transferred]'];
  const effectiveDefault = DEFAULT_RENAME_PREFIX.trim().toLowerCase();
  if (effectiveDefault && !prefixes.includes(effectiveDefault)) {
    prefixes.push(effectiveDefault);
  }
  if (renamePrefix && renamePrefix.trim()) {
    const custom = renamePrefix.trim().toLowerCase();
    if (!prefixes.includes(custom)) {
      prefixes.push(custom);
    }
  }

  return prefixes.some((prefix) => lower.startsWith(prefix));
}

function getNormalizedBaseTitle(title: string, renamePrefix?: string): string {
  return normalizeHistoryTitle(stripTransferPrefix(title, renamePrefix));
}

export function formatGroupedChainPillLabel(count: number): string {
  const safe = Math.max(1, Math.floor(count));
  return `${safe} ${safe === 1 ? 'chat' : 'chats'}`;
}

export function formatFlatChainPillLabel(
  stepNumber: number,
  totalSteps: number,
  isRoot: boolean,
  isLatest: boolean
): { label: string; tone: 'og' | 'latest' | 'step' } {
  const safeTotal = Math.max(1, Math.floor(totalSteps));
  const safeStep = Math.min(safeTotal, Math.max(1, Math.floor(stepNumber)));

  if (safeTotal <= 1) {
    return {
      label: `1/${safeTotal}`,
      tone: isLatest ? 'latest' : isRoot ? 'og' : 'step',
    };
  }
  if (isRoot && isLatest) {
    return { label: 'OG · Latest', tone: 'latest' };
  }
  if (isRoot) {
    return { label: `OG · ${safeStep}/${safeTotal}`, tone: 'og' };
  }
  if (isLatest) {
    return { label: `Latest · ${safeStep}/${safeTotal}`, tone: 'latest' };
  }
  return { label: `#${safeStep} · ${safeStep}/${safeTotal}`, tone: 'step' };
}

/**
 * Formats a step title for display in the history chain popover:
 * strips a redundant leading `[TRANSFERRED] ` (case-insensitive) or custom rename prefix
 * ONLY when the `Transferred` pill is shown, while preserving the exact raw title for tooltips.
 */
export function formatHistoryStepTitle(
  rawTitle: string,
  showTransferredPill: boolean,
  renamePrefix?: string,
  fallbackId = 'Untitled prompt'
): { displayTitle: string; rawTitle: string } {
  const trimmedRaw = (rawTitle ?? '').trim();
  const effectiveRaw = trimmedRaw || fallbackId;
  if (!showTransferredPill) {
    return { displayTitle: effectiveRaw, rawTitle: effectiveRaw };
  }
  const stripped = stripTransferPrefix(effectiveRaw, renamePrefix);
  return {
    displayTitle: stripped || effectiveRaw,
    rawTitle: effectiveRaw,
  };
}

const FULL_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const MIN_PLAUSIBLE_YEAR = 2020;
const MAX_PLAUSIBLE_YEAR = 2100;

const RELATIVE_TIME_WORD_RE = /\b(?:ago|just now|today|yesterday|moments?)\b/i;
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const US_SLASH_DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/;
const MONTH_NAME_DATE_RE =
  /^(?:(?:sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)[a-z]*,?\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/i;
const HAS_CLOCK_TIME_RE = /\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\b|T\d{2}:\d{2}/i;

const MONTH_INDEX_BY_ABBR: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  sept: 8,
  oct: 9,
  nov: 10,
  dec: 11,
};

function isPlausibleTimestamp(ts: number): boolean {
  if (!Number.isFinite(ts) || ts <= 0) return false;
  const year = new Date(ts).getFullYear();
  return year >= MIN_PLAUSIBLE_YEAR && year <= MAX_PLAUSIBLE_YEAR;
}

function formatFullExactTooltip(ts: number, hasTime: boolean): string {
  const d = new Date(ts);
  const dateStr = `${SHORT_DAYS[d.getDay()]}, ${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  return hasTime ? `${dateStr}, ${formatTime12h(ts)}` : dateStr;
}

function parseExplicitCalendarDate(
  raw: string,
  now: number
): { timestampMs: number; hasTime: boolean } | null {
  const trimmed = raw.trim();
  if (!trimmed || RELATIVE_TIME_WORD_RE.test(trimmed)) return null;

  const isoDate = trimmed.match(ISO_DATE_ONLY_RE);
  if (isoDate) {
    const year = Number(isoDate[1]);
    const month = Number(isoDate[2]) - 1;
    const day = Number(isoDate[3]);
    const d = new Date(year, month, day, 12, 0, 0);
    if (
      d.getFullYear() === year &&
      d.getMonth() === month &&
      d.getDate() === day &&
      isPlausibleTimestamp(d.getTime())
    ) {
      return { timestampMs: d.getTime(), hasTime: false };
    }
    return null;
  }

  const slashDate = trimmed.match(US_SLASH_DATE_RE);
  if (slashDate) {
    const month = Number(slashDate[1]) - 1;
    const day = Number(slashDate[2]);
    let year = Number(slashDate[3]);
    if (year < 100) year += 2000;
    const d = new Date(year, month, day, 12, 0, 0);
    if (
      d.getFullYear() === year &&
      d.getMonth() === month &&
      d.getDate() === day &&
      isPlausibleTimestamp(d.getTime())
    ) {
      return { timestampMs: d.getTime(), hasTime: false };
    }
    return null;
  }

  const monthName = trimmed.match(MONTH_NAME_DATE_RE);
  if (monthName) {
    const month = MONTH_INDEX_BY_ABBR[monthName[1].toLowerCase()];
    const day = Number(monthName[2]);
    if (month === undefined || !Number.isFinite(day) || day < 1 || day > 31) return null;
    const nowDate = new Date(now);
    let year = monthName[3] ? Number(monthName[3]) : nowDate.getFullYear();
    let d = new Date(year, month, day, 12, 0, 0);
    if (!monthName[3] && d.getTime() > now + DAY_MS) {
      year -= 1;
      d = new Date(year, month, day, 12, 0, 0);
    }
    if (d.getMonth() === month && d.getDate() === day && isPlausibleTimestamp(d.getTime())) {
      return { timestampMs: d.getTime(), hasTime: false };
    }
    return null;
  }

  // Full timestamp (ISO with time, RFC date, or locale date+time)
  const parsed = Date.parse(trimmed);
  if (isPlausibleTimestamp(parsed)) {
    return {
      timestampMs: parsed,
      hasTime: HAS_CLOCK_TIME_RE.test(trimmed),
    };
  }
  return null;
}

/**
 * Parses an exact timestamp from a DOM attribute (ISO-8601, epoch ms/sec, or locale date/time).
 * Rejects fuzzy relative phrases like "2 weeks ago" or "Yesterday".
 */
export function parseDomTimestampAttribute(
  raw: string | null | undefined,
  now: number = Date.now()
): { timestampMs: number; hasTime: boolean } | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .replace(/^(?:last\s+)?(?:updated|modified)\s*(?:on|at|:)?\s*/i, '')
    .trim();
  if (!cleaned || RELATIVE_TIME_WORD_RE.test(cleaned)) return null;

  if (/^\d{13}$/.test(cleaned)) {
    const ms = Number(cleaned);
    return isPlausibleTimestamp(ms) ? { timestampMs: ms, hasTime: true } : null;
  }
  if (/^\d{10}$/.test(cleaned)) {
    const ms = Number(cleaned) * 1000;
    return isPlausibleTimestamp(ms) ? { timestampMs: ms, hasTime: true } : null;
  }

  return parseExplicitCalendarDate(cleaned, now);
}

/**
 * Parses AI Studio's fuzzy relative updated text ("4 minutes ago", "Yesterday",
 * "2 weeks ago", "1 month ago", etc.) or an explicit date string in the cell.
 */
export function parseFuzzyRelativeUpdatedText(
  rawText: string | null | undefined,
  now: number = Date.now()
): ResolvedHistoryTimestamp | null {
  if (!rawText || typeof rawText !== 'string') return null;
  const cleaned = rawText.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();

  if (
    lower === 'just now' ||
    lower === 'now' ||
    lower === 'a moment ago' ||
    lower === 'moments ago' ||
    lower === 'a few seconds ago' ||
    lower === 'less than a minute ago'
  ) {
    return {
      timestampMs: now,
      source: 'fuzzy',
      isEstimated: true,
      granularity: 'minute',
      hasTime: true,
      approxCount: 0,
    };
  }

  if (lower === 'today') {
    return {
      timestampMs: startOfLocalDay(now) + 12 * 3_600_000,
      source: 'fuzzy',
      isEstimated: true,
      granularity: 'day',
      hasTime: false,
      approxCount: 0,
    };
  }

  if (lower === 'yesterday') {
    return {
      timestampMs: startOfLocalDay(now) - DAY_MS + 12 * 3_600_000,
      source: 'fuzzy',
      isEstimated: true,
      granularity: 'day',
      hasTime: false,
      approxCount: 1,
    };
  }

  const relMatch = lower.match(
    /^(?:about\s+|over\s+|almost\s+)?(an?|one|\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|mos|month|months|y|yr|yrs|year|years)\s+ago$/
  );
  if (relMatch) {
    const rawNum = relMatch[1];
    const count = rawNum === 'a' || rawNum === 'an' || rawNum === 'one' ? 1 : Number(rawNum);
    const unit = relMatch[2];
    if (!Number.isFinite(count) || count < 0) return null;

    const nowDate = new Date(now);
    const todayNoon = startOfLocalDay(now) + 12 * 3_600_000;

    if (unit === 's' || unit.startsWith('sec')) {
      return {
        timestampMs: now - count * 1000,
        source: 'fuzzy',
        isEstimated: true,
        granularity: 'minute',
        hasTime: true,
        approxCount: 0,
      };
    }
    if (unit === 'm' || unit.startsWith('min')) {
      return {
        timestampMs: now - count * 60_000,
        source: 'fuzzy',
        isEstimated: true,
        granularity: 'minute',
        hasTime: true,
        approxCount: count,
      };
    }
    if (unit === 'h' || unit.startsWith('hr') || unit.startsWith('hour')) {
      return {
        timestampMs: now - count * 3_600_000,
        source: 'fuzzy',
        isEstimated: true,
        granularity: 'hour',
        hasTime: true,
        approxCount: count,
      };
    }
    if (unit === 'd' || unit.startsWith('day')) {
      return {
        timestampMs: todayNoon - count * DAY_MS,
        source: 'fuzzy',
        isEstimated: true,
        granularity: 'day',
        hasTime: false,
        approxCount: count,
      };
    }
    if (unit === 'w' || unit.startsWith('wk') || unit.startsWith('week')) {
      return {
        timestampMs: todayNoon - count * 7 * DAY_MS,
        source: 'fuzzy',
        isEstimated: true,
        granularity: 'week',
        hasTime: false,
        approxCount: count,
      };
    }
    if (unit === 'mo' || unit === 'mos' || unit.startsWith('month')) {
      const targetDay = Math.min(nowDate.getDate(), 28);
      const ts = new Date(nowDate.getFullYear(), nowDate.getMonth() - count, targetDay, 12, 0, 0).getTime();
      return {
        timestampMs: ts,
        source: 'fuzzy',
        isEstimated: true,
        granularity: 'month',
        hasTime: false,
        approxCount: count,
      };
    }
    if (unit === 'y' || unit.startsWith('yr') || unit.startsWith('year')) {
      const targetDay = Math.min(nowDate.getDate(), 28);
      const ts = new Date(nowDate.getFullYear() - count, nowDate.getMonth(), targetDay, 12, 0, 0).getTime();
      return {
        timestampMs: ts,
        source: 'fuzzy',
        isEstimated: true,
        granularity: 'year',
        hasTime: false,
        approxCount: count,
      };
    }
  }

  // Fallback: explicit date rendered directly in the Updated column (e.g. "Dec 20, 2026")
  const explicit = parseExplicitCalendarDate(cleaned, now);
  if (explicit) {
    return {
      timestampMs: explicit.timestampMs,
      source: 'dom_date_text',
      isEstimated: false,
      granularity: explicit.hasTime ? 'exact' : 'exact_date',
      hasTime: explicit.hasTime,
      approxCount: null,
    };
  }

  return null;
}

function computeNativeLowerBoundMs(
  resolved: ResolvedHistoryTimestamp,
  now: number
): number {
  if (resolved.timestampMs === null) return -Infinity;
  const ts = resolved.timestampMs;
  const tsDayStart = startOfLocalDay(ts);
  const todayStart = startOfLocalDay(now);

  if (resolved.source === 'dom_attr' || resolved.source === 'dom_date_text') {
    return tsDayStart;
  }

  const count = resolved.approxCount ?? 0;
  switch (resolved.granularity) {
    case 'minute': {
      // Allow a small tolerance across midnight rollover while rejecting yesterday/older local stats
      const marginMs = count > 0 ? (count + 2) * 60_000 : 5 * 60_000;
      return Math.min(tsDayStart, now - marginMs);
    }
    case 'hour': {
      // Allow 1h rounding tolerance across midnight while preserving same-day local exact times
      return Math.min(tsDayStart, now - (count + 1) * 3_600_000);
    }
    case 'day': {
      // "Today" strictly starts at local midnight today (never allow yesterday's local stats to override)
      if (count === 0) {
        return todayStart;
      }
      // "Yesterday" / "N days ago": AI Studio may emit rolling 24h..48h "Yesterday" or calendar Yesterday
      return Math.min(todayStart - count * DAY_MS, now - (count + 1) * DAY_MS);
    }
    case 'week': {
      return Math.min(todayStart - count * 7 * DAY_MS, now - (count + 1) * 7 * DAY_MS);
    }
    case 'month': {
      const nowDate = new Date(now);
      const lowerMonth = new Date(
        nowDate.getFullYear(),
        nowDate.getMonth() - (count + 1),
        nowDate.getDate(),
        0,
        0,
        0
      ).getTime();
      return Math.min(tsDayStart, lowerMonth);
    }
    case 'year': {
      const nowDate = new Date(now);
      const lowerYear = new Date(
        nowDate.getFullYear() - (count + 1),
        nowDate.getMonth(),
        nowDate.getDate(),
        0,
        0,
        0
      ).getTime();
      return Math.min(tsDayStart, lowerYear);
    }
    default:
      return tsDayStart;
  }
}

/**
 * Parses AI Studio's native `Updated` DOM attribute / visible cell text into a structured
 * timestamp, rolling bucket, and lower-bound epoch for "Freshest Truth Wins" comparison.
 */
export function parseNativeLibraryUpdatedDate(options: {
  updatedTimestampRaw?: string | null;
  updatedText?: string | null;
  now?: number;
}): ParsedNativeUpdatedDate | null {
  const now = options.now ?? Date.now();
  const rawText = (options.updatedText ?? '').replace(/\s+/g, ' ').trim();

  const domAttr = parseDomTimestampAttribute(options.updatedTimestampRaw, now);
  if (domAttr) {
    const resolved: ResolvedHistoryTimestamp = {
      timestampMs: domAttr.timestampMs,
      source: 'dom_attr',
      isEstimated: false,
      granularity: domAttr.hasTime ? 'exact' : 'exact_date',
      hasTime: domAttr.hasTime,
      approxCount: null,
      nativeLabel: rawText || null,
    };
    return {
      resolved,
      nativeBucket: resolveHistoryTimeBucket(resolved, now),
      nativeLowerBoundMs: computeNativeLowerBoundMs(resolved, now),
      rawText,
    };
  }

  const parsedText = parseFuzzyRelativeUpdatedText(rawText, now);
  if (!parsedText || parsedText.timestampMs === null) {
    return null;
  }

  const resolved: ResolvedHistoryTimestamp = {
    ...parsedText,
    nativeLabel: rawText || null,
  };
  return {
    resolved,
    nativeBucket: resolveHistoryTimeBucket(resolved, now),
    nativeLowerBoundMs: computeNativeLowerBoundMs(resolved, now),
    rawText,
  };
}

function pickFresherNativeDate(
  a: ParsedNativeUpdatedDate | null,
  b: ParsedNativeUpdatedDate | null
): ParsedNativeUpdatedDate | null {
  if (!a) return b;
  if (!b) return a;

  if (b.nativeLowerBoundMs !== a.nativeLowerBoundMs) {
    return b.nativeLowerBoundMs > a.nativeLowerBoundMs ? b : a;
  }
  if (a.resolved.hasTime !== b.resolved.hasTime) {
    return b.resolved.hasTime ? b : a;
  }
  if (a.resolved.isEstimated !== b.resolved.isEstimated) {
    return a.resolved.isEstimated ? b : a;
  }
  const tsA = a.resolved.timestampMs ?? -Infinity;
  const tsB = b.resolved.timestampMs ?? -Infinity;
  if (tsB !== tsA) {
    return tsB > tsA ? b : a;
  }
  return a;
}

/**
 * Resolves the best timestamp for a `/library` row using "Freshest Truth Wins":
 * 1. Parse AI Studio's native `Updated` cell (DOM timestamp attr > visible native text,
 *    plus any folded chain member candidates).
 * 2. If local `chatStats.lastActiveAt` is present AND consistent with or newer than the
 *    native AI Studio date (`lastActiveAt >= nativeLowerBoundMs`), prefer exact local stats.
 * 3. If the native AI Studio date is strictly newer than `lastActiveAt` (e.g. continued on
 *    mobile or another device), NEVER downgrade to stale local stats — trust the fresher
 *    native date and retain `staleLocalLastActiveAt` for the explanatory tooltip.
 */
export function resolveHistoryRowTimestamp(options: {
  lastActiveAt?: number | null;
  updatedTimestampRaw?: string | null;
  updatedText?: string | null;
  extraNativeCandidates?: ReadonlyArray<{
    updatedTimestampRaw?: string | null;
    updatedText?: string | null;
  }>;
  now?: number;
}): ResolvedHistoryTimestamp {
  const now = options.now ?? Date.now();

  let freshestNative = parseNativeLibraryUpdatedDate({
    updatedTimestampRaw: options.updatedTimestampRaw,
    updatedText: options.updatedText,
    now,
  });

  if (options.extraNativeCandidates && options.extraNativeCandidates.length > 0) {
    for (const cand of options.extraNativeCandidates) {
      const parsed = parseNativeLibraryUpdatedDate({
        updatedTimestampRaw: cand.updatedTimestampRaw,
        updatedText: cand.updatedText,
        now,
      });
      freshestNative = pickFresherNativeDate(freshestNative, parsed);
    }
  }

  if (
    typeof options.lastActiveAt === 'number' &&
    isPlausibleTimestamp(options.lastActiveAt)
  ) {
    const localTs = options.lastActiveAt;
    if (freshestNative && localTs < freshestNative.nativeLowerBoundMs) {
      return {
        ...freshestNative.resolved,
        staleLocalLastActiveAt: localTs,
        overrodeStaleLocal: true,
        nativeLabel: freshestNative.rawText || freshestNative.resolved.nativeLabel || null,
      };
    }

    return {
      timestampMs: localTs,
      source: 'chat_stats',
      isEstimated: false,
      granularity: 'exact',
      hasTime: true,
      approxCount: null,
    };
  }

  if (freshestNative) {
    return freshestNative.resolved;
  }

  return {
    timestampMs: null,
    source: 'none',
    isEstimated: true,
    granularity: 'none',
    hasTime: false,
    approxCount: null,
  };
}

function formatClampedEstimatedDisplay(
  clampedTs: number,
  rawUpdatedText: string,
  bucketLabel: string,
  now: number
): HistoryRowUpdatedDisplay {
  const d = new Date(clampedTs);
  const nowDate = new Date(now);
  const sameYear = d.getFullYear() === nowDate.getFullYear();
  const shortMonth = SHORT_MONTHS[d.getMonth()];
  const dayNum = d.getDate();
  const year = d.getFullYear();
  const primaryText = sameYear ? `~${shortMonth} ${dayNum}` : `~${shortMonth} ${dayNum}, ${year}`;
  const rawTrimmed = (rawUpdatedText ?? '').trim();
  const tooltip = rawTrimmed
    ? `Estimated from AI Studio: "${rawTrimmed}" · Positioned in ${bucketLabel}`
    : `Estimated date positioned in ${bucketLabel}`;

  return {
    primaryText,
    subText: null,
    tooltip,
    isEstimated: true,
    timestampMs: clampedTs,
    source: 'fuzzy',
  };
}

function formatLocalBrowserTimestamp(ts: number, now: number): string {
  const d = new Date(ts);
  const nowDate = new Date(now);
  const sameYear = d.getFullYear() === nowDate.getFullYear();
  const datePart = sameYear
    ? `${SHORT_DAYS[d.getDay()]}, ${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}`
    : `${SHORT_DAYS[d.getDay()]}, ${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  return `${datePart}, ${formatTime12h(ts)}`;
}

/**
 * Formats a resolved `/library` row timestamp for the concise 2-line `Updated` column,
 * preserving the original DOM text in the tooltip.
 */
export function formatHistoryUpdatedDisplay(
  resolved: ResolvedHistoryTimestamp,
  rawUpdatedText: string,
  now: number = Date.now()
): HistoryRowUpdatedDisplay | null {
  const rawTrimmed = (resolved.nativeLabel ?? rawUpdatedText ?? '').trim();
  if (resolved.timestampMs === null) {
    return null;
  }

  const ts = resolved.timestampMs;
  const d = new Date(ts);
  const nowDate = new Date(now);
  const dayDiff = Math.round((startOfLocalDay(now) - startOfLocalDay(ts)) / DAY_MS);
  const diffMs = Math.max(0, now - ts);
  const sameYear = d.getFullYear() === nowDate.getFullYear();

  const shortMonth = SHORT_MONTHS[d.getMonth()];
  const shortDay = SHORT_DAYS[d.getDay()];
  const dayNum = d.getDate();
  const year = d.getFullYear();

  const isStaleOverride =
    Boolean(resolved.overrodeStaleLocal) &&
    typeof resolved.staleLocalLastActiveAt === 'number' &&
    isPlausibleTimestamp(resolved.staleLocalLastActiveAt);

  let primaryText = '';
  let subText: string | null = null;

  if (dayDiff <= 0) {
    if (isStaleOverride) {
      if (resolved.source === 'dom_attr' || resolved.source === 'dom_date_text') {
        primaryText = 'Today';
        subText = resolved.hasTime ? formatTime12h(ts) : 'Other device';
      } else if (resolved.granularity === 'minute' && (resolved.approxCount ?? 0) === 0) {
        primaryText = 'Just now';
        subText = 'Other device';
      } else if (resolved.granularity === 'minute' && resolved.approxCount) {
        primaryText = 'Today';
        subText = `${resolved.approxCount}m ago`;
      } else if (resolved.granularity === 'hour' && resolved.approxCount) {
        primaryText = 'Today';
        subText = `${resolved.approxCount}h ago`;
      } else {
        primaryText = 'Today';
        subText = 'Other device';
      }
    } else if (resolved.hasTime) {
      const timeStr = formatTime12h(ts);
      const timeToken = resolved.isEstimated ? `~${timeStr}` : timeStr;
      if (diffMs < 60_000) {
        primaryText = 'Just now';
      } else if (diffMs < 3_600_000) {
        const mins = Math.floor(diffMs / 60_000);
        primaryText = `${mins}m ago`;
      } else {
        primaryText = 'Today';
      }
      subText = timeToken;
    } else {
      primaryText = 'Today';
    }
  } else if (dayDiff === 1) {
    if (!resolved.isEstimated) {
      primaryText = `${shortDay}, ${shortMonth} ${dayNum}`;
      subText = resolved.hasTime
        ? formatTime12h(ts)
        : isStaleOverride
          ? 'Other device'
          : '1d ago';
    } else {
      primaryText = 'Yesterday';
      subText = isStaleOverride
        ? resolved.granularity === 'hour' && resolved.approxCount
          ? `${resolved.approxCount}h ago`
          : 'Other device'
        : `~${shortMonth} ${dayNum}`;
    }
  } else if (dayDiff <= 6) {
    const label = `${shortDay}, ${shortMonth} ${dayNum}`;
    primaryText = resolved.isEstimated ? `~${label}` : label;
    // Always compute age from exact calendar days so fuzzy AI Studio "Yesterday" never contradicts the date
    subText = `${dayDiff}d ago`;
  } else if (sameYear) {
    if (!resolved.isEstimated) {
      primaryText = `${shortMonth} ${dayNum}`;
      subText = formatCompactAge(dayDiff);
    } else if (resolved.granularity === 'month' || resolved.granularity === 'year') {
      primaryText = `~${shortMonth} ${year}`;
      subText = rawTrimmed && rawTrimmed.toLowerCase() !== primaryText.toLowerCase()
        ? rawTrimmed
        : formatCompactAge(dayDiff);
    } else {
      primaryText = `~${shortMonth} ${dayNum}`;
      subText = rawTrimmed && rawTrimmed.toLowerCase() !== primaryText.toLowerCase()
        ? rawTrimmed
        : formatCompactAge(dayDiff);
    }
  } else {
    if (!resolved.isEstimated) {
      primaryText = `${shortMonth} ${dayNum}, ${year}`;
      subText = formatCompactAge(dayDiff);
    } else if (resolved.granularity === 'month' || resolved.granularity === 'year') {
      primaryText = `~${shortMonth} ${year}`;
      subText = rawTrimmed && rawTrimmed.toLowerCase() !== primaryText.toLowerCase()
        ? rawTrimmed
        : formatCompactAge(dayDiff);
    } else {
      primaryText = `~${shortMonth} ${dayNum}, ${year}`;
      subText = rawTrimmed && rawTrimmed.toLowerCase() !== primaryText.toLowerCase()
        ? rawTrimmed
        : formatCompactAge(dayDiff);
    }
  }

  let tooltip: string;
  if (isStaleOverride) {
    const localLabel = formatLocalBrowserTimestamp(resolved.staleLocalLastActiveAt as number, now);
    let nativeSummary: string;
    if (dayDiff <= 0) {
      nativeSummary =
        !rawTrimmed || rawTrimmed.toLowerCase() === 'today'
          ? 'Updated today (another device/session)'
          : `Updated today (${rawTrimmed}, another device/session)`;
    } else if (dayDiff === 1) {
      nativeSummary =
        !rawTrimmed || rawTrimmed.toLowerCase() === 'yesterday'
          ? 'Updated yesterday (another device/session)'
          : `Updated yesterday (${rawTrimmed}, another device/session)`;
    } else {
      nativeSummary = `Updated ${rawTrimmed || primaryText} (another device/session)`;
    }
    tooltip = `${nativeSummary} · Last tracked on this browser: ${localLabel}`;
  } else if (!resolved.isEstimated) {
    const exactLabel = formatFullExactTooltip(ts, resolved.hasTime);
    tooltip = rawTrimmed && rawTrimmed.toLowerCase() !== exactLabel.toLowerCase()
      ? `${exactLabel} · AI Studio: ${rawTrimmed}`
      : exactLabel;
  } else if (rawTrimmed) {
    tooltip = `Estimated from AI Studio: "${rawTrimmed}"`;
  } else {
    tooltip = primaryText;
  }

  return {
    primaryText,
    subText,
    tooltip,
    isEstimated: resolved.isEstimated,
    timestampMs: ts,
    source: resolved.source,
  };
}

/**
 * Classifies a resolved timestamp into a rolling `/library` time bucket:
 * 0 -> Today, 1 -> Yesterday, 2..6 -> Past 7 Days, 7..13 -> Last Week, >=14 -> Month Year.
 */
export function resolveHistoryTimeBucket(
  resolved: ResolvedHistoryTimestamp,
  now: number = Date.now()
): HistoryTimeBucket | null {
  if (resolved.timestampMs === null) return null;

  const ts = resolved.timestampMs;
  const d = new Date(ts);
  const todayStart = startOfLocalDay(now);
  const tsDayStart = startOfLocalDay(ts);
  const dayDiff = Math.round((todayStart - tsDayStart) / DAY_MS);

  if (dayDiff <= 0) {
    return { key: 'today', label: 'Today' };
  }
  if (dayDiff === 1) {
    return { key: 'yesterday', label: 'Yesterday' };
  }
  if (dayDiff <= 6) {
    return { key: 'past-7-days', label: 'Past 7 Days' };
  }
  if (dayDiff <= 13) {
    return { key: 'last-week', label: 'Last Week' };
  }

  const monthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  return {
    key: `month:${monthKey}`,
    label: `${FULL_MONTHS[d.getMonth()]} ${d.getFullYear()}`,
  };
}

/**
 * Returns a strictly increasing rank from newest bucket (0 = Today) to oldest bucket
 * (`Today` < `Yesterday` < `Past 7 Days` < `Last Week` < `month:2026-12` < `month:2026-11` < ...).
 */
export function getHistoryBucketRank(bucketKey: string | null | undefined): number | null {
  if (!bucketKey) return null;
  switch (bucketKey) {
    case 'today':
      return 0;
    case 'yesterday':
      return 1;
    case 'past-7-days':
      return 2;
    case 'last-week':
      return 3;
    default: {
      const m = bucketKey.match(/^month:(\d{4})-(\d{2})$/);
      if (!m) return null;
      const year = Number(m[1]);
      const monthIdx = Number(m[2]) - 1;
      if (!Number.isFinite(year) || monthIdx < 0 || monthIdx > 11) return null;
      return 10 + (3000 - year) * 12 + (11 - monthIdx);
    }
  }
}

/**
 * Builds subtle plain-English inline metadata chips for tracked non-chain single rows.
 */
export function buildSingleChatMetaItems(
  stats: ChatTelemetryStats | null | undefined,
  note?: string | null
): HistoryRowMetaItem[] {
  const items: HistoryRowMetaItem[] = [];
  if (stats) {
    if (stats.turns > 0) {
      items.push({
        kind: 'turns',
        text: `${stats.turns} ${stats.turns === 1 ? 'turn' : 'turns'}`,
        tooltip: 'Tracked turns in this chat',
      });
    }
    if (stats.peakContextTokens > 0) {
      items.push({
        kind: 'size',
        text: `${formatCompactTokens(stats.peakContextTokens)} size`,
        tooltip: CONTEXT_SIZE_TOOLTIP,
      });
    }
    if (stats.modelsUsed.length > 0) {
      const latestModel = stats.modelsUsed[stats.modelsUsed.length - 1];
      const shortName = formatShortModel(latestModel);
      if (shortName && shortName !== 'unknown') {
        items.push({
          kind: 'model',
          text: shortName,
          tooltip: `Last tracked model: ${latestModel}`,
        });
      }
    }
  }
  const cleanNote = note?.trim();
  if (cleanNote) {
    items.push({
      kind: 'note',
      text: `📝 ${cleanNote}`,
      tooltip: cleanNote,
    });
  }
  return items;
}

export function buildHistoryChainPopoverModel(
  options: BuildHistoryPopoverOptions
): HistoryChainPopoverModel | null {
  const lineage = normalizeLineageStore(options.lineage);
  const chains = getLineageChains(lineage);
  const chain: LineageChain | undefined =
    chains.find((c) => c.rootNode.id === options.chainRootId) ??
    chains.find((c) => c.nodeIds.includes(options.chainRootId));
  if (!chain) return null;

  const chatStats = options.chatStats ?? {};
  const history = options.history ?? [];
  const pins = normalizePinnedChats(options.pins ?? []);
  const renamePrefix = options.renamePrefix;
  const now = options.now ?? Date.now();

  const pinnedIds = new Set<string>();
  for (const pin of pins) {
    if (!pin.id) continue;
    const resolved = resolvePinTarget(pin, lineage);
    pinnedIds.add(resolved.targetId);
  }

  const rowByPromptId = new Map<string, HistoryRowInput>();
  for (const row of options.rows ?? []) {
    if (row.promptId && !rowByPromptId.has(row.promptId)) {
      rowByPromptId.set(row.promptId, row);
    }
  }

  const orderedSteps = flattenChainSteps(chain);
  const chainNodes = chain.nodeIds.map((id) => lineage.nodes[id] ?? { id });
  const rollup = computeChainTelemetryRollup(chainNodes, chatStats);

  const customName = lineage.chainNames?.[chain.rootNode.id]?.trim() || '';
  let headerTitle = getChainDisplayTitle(chain, lineage, renamePrefix);
  if (!customName && isPlaceholderTitle(headerTitle, chain.latestNodeId)) {
    const latestRow = rowByPromptId.get(chain.latestNodeId);
    const cleanedRowTitle = latestRow ? cleanDisplayTitle(latestRow.title, renamePrefix) : '';
    if (cleanedRowTitle && !isPlaceholderTitle(cleanedRowTitle, chain.latestNodeId)) {
      headerTitle = cleanedRowTitle;
    }
  }

  const rootRow = rowByPromptId.get(chain.rootNode.id);
  const rawRootTitle = !isPlaceholderTitle(chain.rootNode.title, chain.rootNode.id)
    ? chain.rootNode.title
    : (rootRow?.title ?? chain.rootNode.title);
  const ogClean = cleanDisplayTitle(rawRootTitle, renamePrefix);
  const ogSubtitle =
    Boolean(ogClean) &&
    !isPlaceholderTitle(ogClean, chain.rootNode.id) &&
    ogClean.toLowerCase() !== headerTitle.toLowerCase()
      ? `OG: ${ogClean}`
      : null;

  const totalChats = orderedSteps.length;
  const chatPart = formatGroupedChainPillLabel(totalChats);
  const countBadgeText =
    rollup.totalTurns > 0
      ? `${chatPart} · ${rollup.totalTurns} ${rollup.totalTurns === 1 ? 'turn' : 'turns'}`
      : chatPart;

  const summaryChips: HistoryPopoverSummaryChip[] = [];
  if (rollup.totalContextTokens > 0) {
    summaryChips.push({
      kind: 'total-size',
      label: `${formatCompactTokens(rollup.totalContextTokens)} total size`,
      tooltip: buildChainTotalSizeTitle(rollup.chatCount, rollup.maxContextTokens),
    });
  }
  if (rollup.totalTokens > 0) {
    summaryChips.push({
      kind: 'quota',
      label: `${formatCompactTokens(rollup.totalTokens)} quota`,
      tooltip: buildTokenBreakdownTitle(
        rollup.totalInputTokens,
        rollup.totalOutputTokens,
        rollup.totalThinkingTokens
      ),
    });
  }
  if (rollup.totalActiveMs > 0) {
    const spanTitle = buildChainSpanTitle(rollup);
    summaryChips.push({
      kind: 'active',
      label: `Active ${formatDuration(rollup.totalActiveMs)}`,
      tooltip: spanTitle || undefined,
    });
  }
  const costStr = formatUsdCost(rollup.estimatedCostUsd);
  if (costStr) {
    summaryChips.push({
      kind: 'cost',
      label: costStr,
      tooltip: 'Estimated API-equivalent cost across tracked turns in this chain',
    });
  }

  const steps: HistoryPopoverStepModel[] = orderedSteps.map((step) => {
    const row = rowByPromptId.get(step.node.id);
    const candidateRowTitle = row?.title?.trim() ?? '';
    const rawTitleSource =
      candidateRowTitle && !isPlaceholderTitle(candidateRowTitle, step.node.id)
        ? candidateRowTitle
        : step.node.title?.trim() || step.node.id;

    const isTransferred =
      step.hasChildren || isTransferredTitle(rawTitleSource, renamePrefix);
    const { displayTitle, rawTitle } = formatHistoryStepTitle(
      rawTitleSource,
      isTransferred,
      renamePrefix,
      step.node.id
    );

    const stepStats = mergeChatTelemetryStats(step.node.stats, chatStats[step.node.id]);
    const turns = stepStats?.turns ?? 0;
    const peakContextTokens = stepStats?.peakContextTokens ?? 0;

    const statParts: string[] = [];
    if (turns > 0) {
      statParts.push(`${turns} ${turns === 1 ? 'turn' : 'turns'}`);
    }
    if (peakContextTokens > 0) {
      statParts.push(`${formatCompactTokens(peakContextTokens)} size`);
    }
    const statsSummary = statParts.join(' · ');
    const statsTooltip = peakContextTokens > 0 ? CONTEXT_SIZE_TOOLTIP : undefined;

    const timestampMs = resolveStepTimestampMs(stepStats, step.edgeFromParent, step.node);
    const relativeTime =
      timestampMs !== null
        ? formatDateWithAge(timestampMs, now)
        : (row?.updatedText?.trim() ?? '');
    const timeTooltip =
      timestampMs !== null ? formatTooltipDateTime(timestampMs) || undefined : undefined;

    const savedBrief = findHistoryBrief(history, step.edgeFromParent);
    const briefText = savedBrief?.text || null;
    const briefSizeLabel = briefText
      ? formatBriefTokensEstimate(briefText.length) || null
      : null;

    return {
      stepNumber: step.stepNumber,
      promptId: step.node.id,
      href: buildPromptHref(step.node.id),
      rawTitle,
      displayTitle,
      depth: step.depth,
      isRoot: step.isRoot,
      isLatest: step.isLatestInChain,
      isTransferred,
      isPinned: pinnedIds.has(step.node.id),
      turns,
      peakContextTokens,
      statsSummary,
      statsTooltip,
      timestampMs,
      relativeTime,
      timeTooltip,
      note: step.node.note?.trim() || null,
      briefText,
      briefSizeLabel,
    };
  });

  return {
    chainRootId: chain.rootNode.id,
    headerTitle,
    isCustomTitle: Boolean(customName),
    ogSubtitle,
    countBadgeText,
    totalChats,
    totalTurns: rollup.totalTurns,
    branchCount: chain.branchCount,
    summaryChips,
    steps,
  };
}

interface MatchedRowState {
  input: HistoryRowInput;
  isTransferred: boolean;
  isPinned: boolean;
  chainId: string | null;
  matchedNodeId: string | null;
}

export interface LibraryRowPinTarget {
  targetId: string;
  title: string;
  isPinned: boolean;
}

/**
 * Resolves the exact target promptId, title, and effective pin state for a `/library` row's
 * 1-click Pin / Unpin button. For grouped chain head rows, pins target the chain's active/latest
 * promptId (matching `real-links` lineage-aware pins), and unpinning targets the active pin record
 * (including a folded `followLineage: true` ancestor pin so duplicate pins are never created).
 */
export function resolveLibraryRowPinTarget(
  row: Pick<HistoryRowInput, 'promptId' | 'title'>,
  vm: Pick<
    HistoryRowViewModel,
    'resolvedPromptId' | 'chainId' | 'chainRole' | 'foldedMembers' | 'isPinned' | 'pinTargetId' | 'pinTargetTitle' | 'isChainPinned'
  >,
  lineage: LineageStore,
  pins: readonly PinnedChat[]
): LibraryRowPinTarget | null {
  if (vm.pinTargetId) {
    return {
      targetId: vm.pinTargetId,
      title: vm.pinTargetTitle ?? row.title,
      isPinned: Boolean(vm.isChainPinned ?? vm.isPinned),
    };
  }

  const normalizedLineage = normalizeLineageStore(lineage);
  const normalizedPins = normalizePinnedChats(pins);
  const effectiveId = vm.resolvedPromptId ?? row.promptId ?? null;
  const isGroupedHead = vm.chainId !== null && vm.chainRole === 'head' && vm.foldedMembers.length > 0;

  if (vm.isPinned && effectiveId) {
    return {
      targetId: effectiveId,
      title: row.title,
      isPinned: true,
    };
  }

  if (vm.chainId !== null) {
    const pinsById = new Map<string, PinnedChat>();
    for (const p of normalizedPins) pinsById.set(p.id, p);

    const chains = getLineageChains(normalizedLineage);
    const chain = chains.find((c) => c.rootNode.id === vm.chainId);
    if (chain) {
      for (const nodeId of chain.nodeIds) {
        const candidate = pinsById.get(nodeId);
        if (candidate && candidate.followLineage !== false) {
          return {
            targetId: candidate.id,
            title: candidate.title || row.title,
            isPinned: true,
          };
        }
      }
    }

    if (isGroupedHead) {
      for (const member of vm.foldedMembers) {
        if (!member.promptId) continue;
        const memberPin = pinsById.get(member.promptId);
        if (memberPin && memberPin.followLineage !== false) {
          return {
            targetId: memberPin.id,
            title: memberPin.title || member.title || row.title,
            isPinned: true,
          };
        }
      }

      const targetId = chain?.latestNodeId ?? effectiveId;
      if (!targetId) return null;
      const nodeTitle = normalizedLineage.nodes[targetId]?.title;
      const title =
        targetId !== effectiveId && nodeTitle && !isPlaceholderTitle(nodeTitle, targetId)
          ? nodeTitle
          : row.title;
      return {
        targetId,
        title,
        isPinned: Boolean(pinsById.has(targetId)),
      };
    }
  }

  if (!effectiveId) return null;
  return {
    targetId: effectiveId,
    title: row.title,
    isPinned: Boolean(vm.isPinned),
  };
}

/**
 * Pure O(N) history organizer & chain consolidation engine for AI Studio's `/library` table.
 * Zero DOM dependencies — safe for 500+ rows in < 5ms.
 */
export function organizeHistoryRows(options: OrganizeHistoryOptions): OrganizeHistoryResult {
  const rows = options.rows;
  const lineage = normalizeLineageStore(options.lineage);
  const pins = normalizePinnedChats(options.pins);
  const filter = options.filter;
  const groupChains = Boolean(options.groupChains);
  const searchBypassActive = (options.searchQuery ?? '').trim().length > 0;
  const renamePrefix = options.renamePrefix;
  const tagsStore = options.tagsStore ?? createEmptyTagsStore();
  const tagFilter: TagFilter = options.tagFilter ?? null;
  const externalLinksStore = options.externalLinksStore ?? createEmptyExternalLinksStore();
  const now = options.now ?? Date.now();

  // 1. Index lineage chains & node metadata in O(V + E)
  const chains = getLineageChains(lineage);
  const chatStats = options.chatStats ?? {};
  const nodeToChainId = new Map<string, string>();
  const chainLatestNodeId = new Map<string, string>();
  const chainNodeIdsById = new Map<string, string[]>();
  const chainTotalStepsById = new Map<string, number>();
  const chainTotalTurnsById = new Map<string, number>();
  const chainMaxLastActiveById = new Map<string, number>();
  const stepByNodeId = new Map<string, OrderedChainStep>();
  const hasOutgoing = new Set<string>();

  for (const edge of lineage.edges) {
    if (edge.fromId && edge.toId && edge.fromId !== edge.toId) {
      hasOutgoing.add(edge.fromId);
    }
  }

  const exactTitleToNodes = new Map<string, string[]>();
  const baseTitleToNodes = new Map<string, string[]>();

  const pushMap = (map: Map<string, string[]>, key: string, nodeId: string): void => {
    if (!key) return;
    const list = map.get(key);
    if (list) list.push(nodeId);
    else map.set(key, [nodeId]);
  };

  for (const chain of chains) {
    const cid = chain.rootNode.id;
    chainLatestNodeId.set(cid, chain.latestNodeId);
    chainNodeIdsById.set(cid, chain.nodeIds);
    const orderedSteps = flattenChainSteps(chain);
    chainTotalStepsById.set(cid, orderedSteps.length);
    for (const step of orderedSteps) {
      stepByNodeId.set(step.node.id, step);
    }
    const chainNodes = chain.nodeIds.map((id) => lineage.nodes[id] ?? { id });
    const rollup = computeChainTelemetryRollup(chainNodes, chatStats);
    chainTotalTurnsById.set(cid, rollup.totalTurns);
    let maxLastActive = rollup.lastActiveAt ?? 0;
    for (const nodeId of chain.nodeIds) {
      const mergedStat = mergeChatTelemetryStats(lineage.nodes[nodeId]?.stats, chatStats[nodeId]);
      if (mergedStat && mergedStat.lastActiveAt > maxLastActive) {
        maxLastActive = mergedStat.lastActiveAt;
      }
    }
    if (maxLastActive > 0) {
      chainMaxLastActiveById.set(cid, maxLastActive);
    }

    for (const nodeId of chain.nodeIds) {
      nodeToChainId.set(nodeId, cid);
      const node = lineage.nodes[nodeId];
      if (!node || isPlaceholderTitle(node.title, nodeId)) continue;
      const fullKey = normalizeHistoryTitle(node.title);
      const baseKey = getNormalizedBaseTitle(node.title, renamePrefix);
      pushMap(exactTitleToNodes, fullKey, nodeId);
      if (baseKey && !isPlaceholderTitle(baseKey, nodeId)) {
        pushMap(baseTitleToNodes, baseKey, nodeId);
      }
    }
  }

  // 2. Index pins in O(P) — including lineage-level followLineage pins
  const pinnedIds = new Set<string>();
  const pinnedById = new Map<string, PinnedChat>();
  const pinnedByTitle = new Map<string, PinnedChat>();
  const pinnedTitles = new Set<string>();
  const lineagePinByChainId = new Map<string, PinnedChat>();
  for (const pin of pins) {
    if (pin.id) {
      pinnedIds.add(pin.id);
      pinnedById.set(pin.id, pin);
      if (pin.followLineage !== false) {
        const cid = nodeToChainId.get(pin.id);
        if (cid && !lineagePinByChainId.has(cid)) {
          lineagePinByChainId.set(cid, pin);
        }
      }
    }
    if (pin.title && !isPlaceholderTitle(pin.title, pin.id)) {
      const fullNorm = normalizeHistoryTitle(pin.title);
      pinnedTitles.add(fullNorm);
      if (!pinnedByTitle.has(fullNorm)) pinnedByTitle.set(fullNorm, pin);
      const base = getNormalizedBaseTitle(pin.title, renamePrefix);
      if (base && !isPlaceholderTitle(base, pin.id)) {
        pinnedTitles.add(base);
        if (!pinnedByTitle.has(base)) pinnedByTitle.set(base, pin);
      }
    }
    if (pin.customLabel && !isPlaceholderTitle(pin.customLabel, pin.id)) {
      const customNorm = normalizeHistoryTitle(pin.customLabel);
      pinnedTitles.add(customNorm);
      if (!pinnedByTitle.has(customNorm)) pinnedByTitle.set(customNorm, pin);
    }
  }

  // 3. First claim exact promptId matches so fallback title matching never steals an already-claimed node
  const claimedNodeIds = new Set<string>();
  const preMatchedNodeIds: Array<string | null> = new Array(rows.length).fill(null);

  for (let i = 0; i < rows.length; i++) {
    const pid = rows[i].promptId;
    if (pid && nodeToChainId.has(pid)) {
      preMatchedNodeIds[i] = pid;
      claimedNodeIds.add(pid);
    }
  }

  const pickSafeUnclaimedNode = (
    candidates: string[] | undefined,
    preferTransferredAncestor: boolean
  ): string | null => {
    if (!candidates || candidates.length === 0) return null;

    // Ensure every candidate belongs to a single unambiguous chain to prevent false merges
    let singleChainId: string | null = null;
    for (const id of candidates) {
      const cid = nodeToChainId.get(id) ?? null;
      if (!cid) continue;
      if (singleChainId === null) {
        singleChainId = cid;
      } else if (singleChainId !== cid) {
        return null;
      }
    }
    if (!singleChainId) return null;

    const unclaimed = candidates.filter((id) => !claimedNodeIds.has(id));
    if (unclaimed.length === 0) return null;
    if (unclaimed.length === 1) return unclaimed[0];

    // Prefer ancestor node for [TRANSFERRED] rows, leaf node for non-transferred rows
    const preferred = unclaimed.find((id) =>
      preferTransferredAncestor ? hasOutgoing.has(id) : !hasOutgoing.has(id)
    );
    return preferred ?? unclaimed[0];
  };

  // 4. Resolve per-row metadata & group rows by chainId in O(N)
  const states: MatchedRowState[] = new Array(rows.length);
  const chainRowBuckets = new Map<string, number[]>();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const isTransferred = isTransferredTitle(row.title, renamePrefix);
    let matchedNodeId = preMatchedNodeIds[i];

    // Safe normalized-title fallback ONLY when /library row does not expose a promptId
    if (!matchedNodeId && !row.promptId && !isPlaceholderTitle(row.title)) {
      const fullKey = normalizeHistoryTitle(row.title);
      const baseKey = getNormalizedBaseTitle(row.title, renamePrefix);

      matchedNodeId =
        pickSafeUnclaimedNode(exactTitleToNodes.get(fullKey), isTransferred) ??
        (baseKey && !isPlaceholderTitle(baseKey)
          ? pickSafeUnclaimedNode(baseTitleToNodes.get(baseKey), isTransferred)
          : null);

      if (matchedNodeId) {
        claimedNodeIds.add(matchedNodeId);
      }
    }

    const chainId = matchedNodeId ? (nodeToChainId.get(matchedNodeId) ?? null) : null;
    const effectiveId = row.promptId ?? matchedNodeId;

    let isPinned = false;
    if (effectiveId && pinnedIds.has(effectiveId)) {
      isPinned = true;
    } else if (!row.promptId && !isPlaceholderTitle(row.title)) {
      const fullKey = normalizeHistoryTitle(row.title);
      const baseKey = getNormalizedBaseTitle(row.title, renamePrefix);
      if (pinnedTitles.has(fullKey) || (baseKey && pinnedTitles.has(baseKey))) {
        isPinned = true;
      }
    }

    states[i] = {
      input: row,
      isTransferred,
      isPinned,
      chainId,
      matchedNodeId,
    };

    if (chainId) {
      const bucket = chainRowBuckets.get(chainId);
      if (bucket) bucket.push(i);
      else chainRowBuckets.set(chainId, [i]);
    }
  }

  // 5. Select head row for each chain present in the table and compute folding
  const shouldFold =
    groupChains &&
    !searchBypassActive &&
    (filter === 'all' || filter === 'active' || filter === 'chains');

  const chainHeadPos = new Map<string, number>();
  const foldedIntoByPos = new Map<number, number>();
  const foldedMembersByPos = new Map<number, HistoryFoldedMember[]>();

  for (const [cid, positions] of chainRowBuckets.entries()) {
    const latestId = chainLatestNodeId.get(cid) ?? null;

    let bestPos = positions[0];
    for (let k = 1; k < positions.length; k++) {
      const candidatePos = positions[k];
      if (isBetterChainHead(states[candidatePos], states[bestPos], hasOutgoing, latestId)) {
        bestPos = candidatePos;
      }
    }
    chainHeadPos.set(cid, bestPos);

    if (shouldFold && positions.length >= 2) {
      const headRowIndex = states[bestPos].input.index;
      const members: HistoryFoldedMember[] = [];
      for (const pos of positions) {
        if (pos === bestPos) continue;
        foldedIntoByPos.set(pos, headRowIndex);
        const st = states[pos];
        members.push({
          rowIndex: st.input.index,
          promptId: st.input.promptId ?? st.matchedNodeId,
          title: st.input.title,
          updatedText: st.input.updatedText,
          isTransferred: st.isTransferred,
        });
      }
      // Order folded members newest -> oldest (ascending rowIndex)
      members.sort((a, b) => a.rowIndex - b.rowIndex);
      foldedMembersByPos.set(bestPos, members);
    }
  }

  // 6. Assemble view models & filter counts in O(N)
  const viewModels: HistoryRowViewModel[] = new Array(rows.length);
  const bucketLabels: Array<string | null> = new Array(rows.length).fill(null);
  const tabEntityMemberLists: string[][] = [];
  let activeCount = 0;
  let pinnedCount = 0;
  let transferredCount = 0;
  let chainRowCount = 0;
  let foldedCount = 0;

  for (let i = 0; i < states.length; i++) {
    const st = states[i];
    if (!st.isTransferred) activeCount++;
    if (st.isTransferred) transferredCount++;
    if (st.chainId !== null) chainRowCount++;

    const foldedIntoRowIndex = foldedIntoByPos.get(i) ?? null;
    if (foldedIntoRowIndex !== null) foldedCount++;

    const chainRole: 'head' | 'member' | 'none' =
      st.chainId === null
        ? 'none'
        : chainHeadPos.get(st.chainId) === i
          ? 'head'
          : 'member';

    const resolvedPromptId = st.input.promptId ?? st.matchedNodeId;
    const exactPin = resolvedPromptId ? (pinnedById.get(resolvedPromptId) ?? null) : null;
    const hasExactFixedPin = Boolean(exactPin && exactPin.followLineage === false);
    const chainLineagePin =
      st.chainId !== null ? (lineagePinByChainId.get(st.chainId) ?? null) : null;

    // Lineage-first Pinned filter membership:
    // - A follow-lineage pin on ANY chat in a chain surfaces on the chain's resolved latest/head row
    //   (in both Group Chains ON and Group Chains OFF), counted once in `counts.pinned`.
    // - Fixed pins (followLineage: false) and standalone pins surface on their exact row.
    const matchesPinnedFilter =
      (chainRole === 'head' && chainLineagePin !== null) ||
      hasExactFixedPin ||
      (st.isPinned && (!chainLineagePin || chainRole === 'head'));

    if (matchesPinnedFilter) pinnedCount++;

    const foldedMembers = foldedMembersByPos.get(i) ?? [];
    const isGroupedChainHead = groupChains && st.chainId !== null && chainRole === 'head';
    const memberSet = new Set<string>();
    if (resolvedPromptId) memberSet.add(resolvedPromptId);
    if (isGroupedChainHead && st.chainId !== null) {
      for (const cidNode of chainNodeIdsById.get(st.chainId) ?? []) {
        memberSet.add(cidNode);
      }
      for (const fm of foldedMembers) {
        if (fm.promptId) memberSet.add(fm.promptId);
      }
    }
    const memberPromptIds = Array.from(memberSet);
    const isGroupedChainRow = isGroupedChainHead && memberPromptIds.length > 1;
    const effectiveTags = getEffectiveTags(tagsStore, memberPromptIds);
    const externalLink = getEffectiveExternalLink(externalLinksStore, memberPromptIds);

    let matchesTab = true;
    switch (filter) {
      case 'all':
        matchesTab = true;
        break;
      case 'active':
        matchesTab = !st.isTransferred;
        break;
      case 'chains':
        matchesTab = st.chainId !== null;
        break;
      case 'pinned':
        matchesTab = matchesPinnedFilter;
        break;
      case 'transferred':
        matchesTab = st.isTransferred;
        break;
    }

    if (foldedIntoRowIndex === null && matchesTab) {
      tabEntityMemberLists.push(memberPromptIds);
    }

    const matchesTag = matchesTagFilter(tagsStore, memberPromptIds, tagFilter);

    let visible = true;
    if (!searchBypassActive) {
      visible = foldedIntoRowIndex === null && matchesTab && matchesTag;
    }

    const matchedStep = st.matchedNodeId ? (stepByNodeId.get(st.matchedNodeId) ?? null) : null;
    const chainTotalSteps = st.chainId !== null ? (chainTotalStepsById.get(st.chainId) ?? 0) : 0;
    const chainStepNumber = matchedStep?.stepNumber ?? null;
    const isChainRoot = Boolean(matchedStep?.isRoot);
    const isChainLatest = Boolean(matchedStep?.isLatestInChain);

    let chainPill: HistoryRowPillInfo | null = null;
    if (st.chainId !== null && foldedIntoRowIndex === null && chainTotalSteps > 0) {
      const hasFolded = chainRole === 'head' && foldedMembers.length > 0;
      const rawCustomName = lineage.chainNames?.[st.chainId]?.trim() || '';
      const cleanRowTitle = cleanDisplayTitle(st.input.title, renamePrefix) || st.input.title.trim();
      const customChainTitle =
        rawCustomName && rawCustomName.toLowerCase() !== cleanRowTitle.toLowerCase()
          ? rawCustomName
          : null;

      if (hasFolded) {
        const count = Math.max(1 + foldedMembers.length, chainTotalSteps);
        const totalTurns = chainTotalTurnsById.get(st.chainId) ?? 0;
        const turnsLabel =
          totalTurns > 0 ? `${totalTurns} ${totalTurns === 1 ? 'turn' : 'turns'}` : null;
        chainPill = {
          mode: 'grouped',
          label: formatGroupedChainPillLabel(count),
          tone: 'grouped',
          stepCount: count,
          stepNumber: chainStepNumber,
          turnsLabel,
          customChainTitle,
          tooltip: customChainTitle
            ? `Chain: ${customChainTitle} · View all ${count} chats in this lineage chain`
            : `View all ${count} chats in this lineage chain`,
        };
      } else {
        const flat = formatFlatChainPillLabel(
          chainStepNumber ?? 1,
          chainTotalSteps,
          isChainRoot,
          isChainLatest
        );
        chainPill = {
          mode: 'flat',
          label: flat.label,
          tone: flat.tone,
          stepCount: chainTotalSteps,
          stepNumber: chainStepNumber,
          turnsLabel: null,
          customChainTitle: null,
          tooltip: customChainTitle
            ? `Step ${chainStepNumber ?? 1} of ${chainTotalSteps} in "${customChainTitle}" · Click to view chain timeline`
            : `Step ${chainStepNumber ?? 1} of ${chainTotalSteps} · Click to view chain timeline`,
        };
      }
    }

    const isGroupedHead = st.chainId !== null && chainRole === 'head' && foldedMembers.length > 0;

    // Resolve lineage-aware pin target & visual pin state without double-counting `counts.pinned`
    let isChainPinned = st.isPinned;
    let pinTargetId: string | null = resolvedPromptId;
    let pinTargetTitle: string | null = resolvedPromptId ? st.input.title : null;

    if (hasExactFixedPin && exactPin) {
      isChainPinned = true;
      pinTargetId = exactPin.id;
      pinTargetTitle = exactPin.title || st.input.title;
    } else if (chainLineagePin !== null) {
      // Any row in a follow-lineage pinned chain targets the existing lineage pin so
      // clicking Pin cleanly unpins it (never duplicating), and head row always shows gold pin
      // in both Group Chains ON and Group Chains OFF.
      isChainPinned = true;
      pinTargetId = chainLineagePin.id;
      pinTargetTitle = chainLineagePin.title || st.input.title;
    } else if (st.isPinned) {
      if (exactPin) {
        pinTargetId = exactPin.id;
        pinTargetTitle = exactPin.title || st.input.title;
      } else {
        const fullKey = normalizeHistoryTitle(st.input.title);
        const baseKey = getNormalizedBaseTitle(st.input.title, renamePrefix);
        const matchedPin =
          pinnedByTitle.get(fullKey) ?? (baseKey ? pinnedByTitle.get(baseKey) : undefined);
        if (matchedPin) {
          pinTargetId = matchedPin.id;
          pinTargetTitle = matchedPin.title || st.input.title;
        }
      }
    } else if (isGroupedHead && st.chainId !== null) {
      const latestId = chainLatestNodeId.get(st.chainId) ?? resolvedPromptId;
      pinTargetId = latestId ?? null;
      if (latestId) {
        const latestTitle = lineage.nodes[latestId]?.title;
        pinTargetTitle =
          latestId !== resolvedPromptId &&
          latestTitle &&
          !isPlaceholderTitle(latestTitle, latestId)
            ? latestTitle
            : st.input.title;
      } else {
        pinTargetTitle = null;
      }
    }

    // Resolve exact or estimated row timestamp ("Freshest Truth Wins":
    // local chatStats.lastActiveAt / chain max vs. native AI Studio Updated date across row & folded chain members)
    const rowMergedStats = resolvedPromptId
      ? mergeChatTelemetryStats(lineage.nodes[resolvedPromptId]?.stats, chatStats[resolvedPromptId])
      : null;
    const rowLastActiveAt =
      isGroupedHead && st.chainId !== null
        ? Math.max(rowMergedStats?.lastActiveAt ?? 0, chainMaxLastActiveById.get(st.chainId) ?? 0)
        : (rowMergedStats?.lastActiveAt ?? 0);

    const extraNativeCandidates =
      isGroupedHead && st.chainId !== null
        ? (chainRowBuckets.get(st.chainId) ?? [])
            .filter((pos) => pos !== i)
            .map((pos) => ({
              updatedTimestampRaw: states[pos].input.updatedTimestampRaw,
              updatedText: states[pos].input.updatedText,
            }))
        : undefined;

    const resolvedTs = resolveHistoryRowTimestamp({
      lastActiveAt: rowLastActiveAt > 0 ? rowLastActiveAt : null,
      updatedTimestampRaw: st.input.updatedTimestampRaw,
      updatedText: st.input.updatedText,
      extraNativeCandidates,
      now,
    });
    const updatedDisplay = formatHistoryUpdatedDisplay(
      resolvedTs,
      resolvedTs.nativeLabel ?? st.input.updatedText,
      now
    );
    const bucket = resolveHistoryTimeBucket(resolvedTs, now);
    bucketLabels[i] = bucket?.label ?? null;

    // Tracked non-chain single-row inline metadata (turns · size · model · note)
    const singleChatMeta =
      st.chainId === null && resolvedPromptId
        ? buildSingleChatMetaItems(rowMergedStats, lineage.nodes[resolvedPromptId]?.note)
        : [];

    viewModels[i] = {
      rowIndex: st.input.index,
      visible,
      isTransferred: st.isTransferred,
      isPinned: st.isPinned,
      isChainPinned,
      pinTargetId,
      pinTargetTitle,
      chainId: st.chainId,
      chainRole,
      foldedIntoRowIndex,
      foldedMembers,
      resolvedPromptId,
      chainRootId: st.chainId,
      chainStepNumber,
      chainTotalSteps,
      isChainRoot,
      isChainLatest,
      chainPill,
      updatedDisplay,
      bucketKey: bucket?.key ?? null,
      bucketHeader: null,
      isFirstVisibleBucket: false,
      singleChatMeta,
      memberPromptIds,
      isGroupedChainRow,
      effectiveTags,
      externalLink,
    };
  }

  // 7. Assign strictly monotonic time-bucket section dividers on visible rows only
  let highestSeenRank = -1;
  let currentBucketKey: string | null = null;
  let currentBucketLabel: string | null = null;
  let lastVisibleTimestampMs: number | null = null;
  let assignedAnyBucket = false;
  for (let i = 0; i < viewModels.length; i++) {
    const vm = viewModels[i];
    if (!vm.visible || !vm.bucketKey || !bucketLabels[i]) continue;
    const rank = getHistoryBucketRank(vm.bucketKey);

    if (rank !== null && highestSeenRank !== -1 && rank < highestSeenRank && currentBucketKey && currentBucketLabel) {
      // Clamp backwards row to the active bucket so headers never bounce backwards or repeat
      vm.bucketKey = currentBucketKey;
      vm.bucketHeader = null;
      if (vm.updatedDisplay?.isEstimated) {
        const rawTs = vm.updatedDisplay.timestampMs;
        const clampedTs =
          lastVisibleTimestampMs !== null && rawTs !== null
            ? Math.min(rawTs, lastVisibleTimestampMs)
            : (lastVisibleTimestampMs ?? rawTs);
        if (clampedTs !== null) {
          vm.updatedDisplay = formatClampedEstimatedDisplay(
            clampedTs,
            rows[i].updatedText,
            currentBucketLabel,
            now
          );
        }
      }
      continue;
    }

    if (vm.bucketKey !== currentBucketKey) {
      vm.bucketHeader = bucketLabels[i];
      vm.isFirstVisibleBucket = !assignedAnyBucket;
      assignedAnyBucket = true;
      currentBucketKey = vm.bucketKey;
      currentBucketLabel = bucketLabels[i];
      if (rank !== null && rank > highestSeenRank) {
        highestSeenRank = rank;
      }
    }

    const ts = vm.updatedDisplay?.timestampMs ?? null;
    if (ts !== null) {
      lastVisibleTimestampMs =
        lastVisibleTimestampMs === null ? ts : Math.min(lastVisibleTimestampMs, ts);
    }
  }

  const bucketTargets = extractVisibleBucketJumpTargets(viewModels);
  const tagCounts = countTaggedEntities(tagsStore, tabEntityMemberLists);

  return {
    viewModels,
    counts: {
      total: rows.length,
      active: activeCount,
      chains: groupChains ? chainRowBuckets.size : chainRowCount,
      pinned: pinnedCount,
      transferred: transferredCount,
      foldedCount,
    },
    searchBypassActive,
    bucketTargets,
    tagCounts,
  };
}

function isBetterChainHead(
  candidate: MatchedRowState,
  currentBest: MatchedRowState,
  hasOutgoing: Set<string>,
  latestNodeId: string | null
): boolean {
  // 1. Prefer non-transferred over transferred
  if (candidate.isTransferred !== currentBest.isTransferred) {
    return !candidate.isTransferred;
  }

  // 2. Prefer leaf node in lineage graph over ancestor node
  const candLeaf = candidate.matchedNodeId ? !hasOutgoing.has(candidate.matchedNodeId) : false;
  const bestLeaf = currentBest.matchedNodeId ? !hasOutgoing.has(currentBest.matchedNodeId) : false;
  if (candLeaf !== bestLeaf) {
    return candLeaf;
  }

  // 3. Prefer lineage's latestNodeId
  const candLatest = Boolean(latestNodeId && candidate.matchedNodeId === latestNodeId);
  const bestLatest = Boolean(latestNodeId && currentBest.matchedNodeId === latestNodeId);
  if (candLatest !== bestLatest) {
    return candLatest;
  }

  // 4. Break ties by smallest rowIndex (History is sorted newest-first)
  return candidate.input.index < currentBest.input.index;
}
