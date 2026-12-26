import { normalizePinnedChats, type PinnedChat } from '../real-links/pins';
import {
  getLineageChains,
  isPlaceholderTitle,
  normalizeLineageStore,
  stripTransferPrefix,
  type LineageStore,
} from './lineage';
import { DEFAULT_RENAME_PREFIX } from './state';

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
  const nodeToChainId = new Map<string, string>();
  const chainLatestNodeId = new Map<string, string>();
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

    viewModels[i] = {
      rowIndex: st.input.index,
      visible,
      isTransferred: st.isTransferred,
      isPinned: st.isPinned,
      chainId: st.chainId,
      chainRole,
      foldedIntoRowIndex,
      foldedMembers: foldedMembersByPos.get(i) ?? [],
      resolvedPromptId: st.input.promptId ?? st.matchedNodeId,
      chainRootId: st.chainId,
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
