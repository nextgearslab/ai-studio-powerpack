import { normalizePinnedChats, type PinnedChat } from '../real-links/pins';
import {
  computeChainTelemetryRollup,
  formatBriefTokensEstimate,
  formatCompactTokens,
  formatDuration,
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
  CHAIN_MAX_SIZE_TOOLTIP,
  CONTEXT_SIZE_TOOLTIP,
  buildChainSpanTitle,
  buildPromptHref,
  buildTokenBreakdownTitle,
  findHistoryBrief,
  formatRelativeTime,
  formatTooltipDateTime,
} from './lineage-ui';
import { DEFAULT_RENAME_PREFIX, type HandoffHistoryEntry } from './state';

export type HistoryFilter = 'all' | 'active' | 'chains' | 'pinned' | 'transferred';

export interface HistoryRowInput {
  index: number;
  title: string;
  promptId: string | null;
  updatedText: string;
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
}

export interface HistoryPopoverSummaryChip {
  kind: 'max-size' | 'quota' | 'active' | 'cost';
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
}

export interface OrganizeHistoryResult {
  viewModels: HistoryRowViewModel[];
  counts: HistoryFilterCounts;
  searchBypassActive: boolean;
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

/**
 * Resolves the best display timestamp (epoch ms) for a chain step, preferring
 * `chatStats.lastActiveAt` and falling back to lineage edge/node timestamps.
 */
export function resolveStepTimestampMs(
  stats: ChatTelemetryStats | null | undefined,
  edgeFromParent: { createdAt?: number } | null | undefined,
  node: { updatedAt?: number; createdAt?: number }
): number | null {
  if (
    stats &&
    typeof stats.lastActiveAt === 'number' &&
    Number.isFinite(stats.lastActiveAt) &&
    stats.lastActiveAt > 0
  ) {
    return stats.lastActiveAt;
  }
  if (
    edgeFromParent &&
    typeof edgeFromParent.createdAt === 'number' &&
    Number.isFinite(edgeFromParent.createdAt) &&
    edgeFromParent.createdAt > 0
  ) {
    return edgeFromParent.createdAt;
  }
  if (typeof node.updatedAt === 'number' && Number.isFinite(node.updatedAt) && node.updatedAt > 0) {
    return node.updatedAt;
  }
  if (typeof node.createdAt === 'number' && Number.isFinite(node.createdAt) && node.createdAt > 0) {
    return node.createdAt;
  }
  return null;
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
    if (pin.id) pinnedIds.add(pin.id);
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
  if (rollup.peakContextTokens > 0) {
    summaryChips.push({
      kind: 'max-size',
      label: `${formatCompactTokens(rollup.peakContextTokens)} max size`,
      tooltip: CHAIN_MAX_SIZE_TOOLTIP,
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
        ? formatRelativeTime(timestampMs, now)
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

  // 1. Index lineage chains & node metadata in O(V + E)
  const chains = getLineageChains(lineage);
  const chatStats = options.chatStats ?? {};
  const nodeToChainId = new Map<string, string>();
  const chainLatestNodeId = new Map<string, string>();
  const chainTotalStepsById = new Map<string, number>();
  const chainTotalTurnsById = new Map<string, number>();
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
    const orderedSteps = flattenChainSteps(chain);
    chainTotalStepsById.set(cid, orderedSteps.length);
    for (const step of orderedSteps) {
      stepByNodeId.set(step.node.id, step);
    }
    const chainNodes = chain.nodeIds.map((id) => lineage.nodes[id] ?? { id });
    const rollup = computeChainTelemetryRollup(chainNodes, chatStats);
    chainTotalTurnsById.set(cid, rollup.totalTurns);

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

  // 2. Index pins in O(P)
  const pinnedIds = new Set<string>();
  const pinnedTitles = new Set<string>();
  for (const pin of pins) {
    if (pin.id) pinnedIds.add(pin.id);
    if (pin.title && !isPlaceholderTitle(pin.title, pin.id)) {
      pinnedTitles.add(normalizeHistoryTitle(pin.title));
      const base = getNormalizedBaseTitle(pin.title, renamePrefix);
      if (base && !isPlaceholderTitle(base, pin.id)) {
        pinnedTitles.add(base);
      }
    }
    if (pin.customLabel && !isPlaceholderTitle(pin.customLabel, pin.id)) {
      pinnedTitles.add(normalizeHistoryTitle(pin.customLabel));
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
  let activeCount = 0;
  let pinnedCount = 0;
  let transferredCount = 0;
  let chainRowCount = 0;
  let foldedCount = 0;

  for (let i = 0; i < states.length; i++) {
    const st = states[i];
    if (!st.isTransferred) activeCount++;
    if (st.isPinned) pinnedCount++;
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

    let visible = true;
    if (!searchBypassActive) {
      if (foldedIntoRowIndex !== null) {
        visible = false;
      } else {
        switch (filter) {
          case 'all':
            visible = true;
            break;
          case 'active':
            visible = !st.isTransferred;
            break;
          case 'chains':
            visible = st.chainId !== null;
            break;
          case 'pinned':
            visible = st.isPinned;
            break;
          case 'transferred':
            visible = st.isTransferred;
            break;
        }
      }
    }

    const foldedMembers = foldedMembersByPos.get(i) ?? [];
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

    viewModels[i] = {
      rowIndex: st.input.index,
      visible,
      isTransferred: st.isTransferred,
      isPinned: st.isPinned,
      chainId: st.chainId,
      chainRole,
      foldedIntoRowIndex,
      foldedMembers,
      resolvedPromptId: st.input.promptId ?? st.matchedNodeId,
      chainRootId: st.chainId,
      chainStepNumber,
      chainTotalSteps,
      isChainRoot,
      isChainLatest,
      chainPill,
    };
  }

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
