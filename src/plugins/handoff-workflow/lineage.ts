import {
  mergeChatTelemetryStats,
  normalizeChatTelemetryStats,
  type ChatTelemetryStats,
} from './chat-stats';

export const LINEAGE_DATA_KEY = 'lineage';
export const PENDING_LINEAGE_KEY = 'pendingLink';
export const PENDING_LINEAGE_TTL_MS = 20 * 60 * 1000;

export interface ChatNode {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  note?: string;
  stats?: ChatTelemetryStats;
}

export type LineageNode = ChatNode;

export interface LineageEdge {
  id: string;
  fromId: string;
  toId: string;
  createdAt: number;
  template?: string;
  charCount?: number;
  briefPreview?: string;
  historyId?: string;
}

export interface PendingLineageLink {
  fromId: string;
  fromTitle: string;
  createdAt: number;
  expiresAt: number;
  template?: string;
  charCount?: number;
  briefPreview?: string;
  promptFingerprint?: string;
  historyId?: string;
  note?: string;
  fromStats?: ChatTelemetryStats;
}

export interface LineageStore {
  version: 1;
  nodes: Record<string, ChatNode>;
  edges: LineageEdge[];
  chainNames?: Record<string, string>;
}

export type LineageGraph = LineageStore;

export interface AddLineageLinkParams {
  fromId: string;
  toId: string;
  fromTitle?: string;
  toTitle?: string;
  createdAt?: number;
  template?: string;
  charCount?: number;
  briefPreview?: string;
  historyId?: string;
  note?: string;
  fromStats?: ChatTelemetryStats;
  toStats?: ChatTelemetryStats;
}

export interface AddLineageLinkResult {
  store: LineageStore;
  added: boolean;
  reason?: 'self-loop' | 'cycle';
}

export interface ChatLineagePosition {
  inLineage: boolean;
  node: ChatNode | null;
  rootId: string | null;
  rootNode: ChatNode | null;
  parents: ChatNode[];
  children: ChatNode[];
  parentEdges: LineageEdge[];
  childEdges: LineageEdge[];
  depth: number;
  chainTotal: number;
  maxDepth: number;
  latestDescendant: ChatNode | null;
  isRoot: boolean;
  isLatest: boolean;
  hasChildren: boolean;
  badgeText: string;
  badgeTone: 'neutral' | 'accent';
}

export interface LineageTreeNode {
  node: ChatNode;
  edgeFromParent: LineageEdge | null;
  children: LineageTreeNode[];
  depth: number;
  isRoot: boolean;
  isLatestInChain: boolean;
}

export interface LineageChain {
  rootNode: ChatNode;
  tree: LineageTreeNode;
  roots: LineageTreeNode[];
  totalNodes: number;
  branchCount: number;
  latestActivity: number;
  latestNodeId: string;
  nodeIds: string[];
}

export interface OrderedChainStep {
  stepNumber: number;
  node: ChatNode;
  edgeFromParent: LineageEdge | null;
  depth: number;
  isRoot: boolean;
  isLatestInChain: boolean;
  hasChildren: boolean;
}

export interface ChainSearchMatchInfo {
  matched: boolean;
  matchedBrief: boolean;
  matchedNodeIds: Set<string>;
  briefMatchedNodeIds: Set<string>;
}

export type PromptBriefLookup = Map<string, string> | Record<string, string>;

const RESERVED_PROMPT_SLUGS = new Set([
  'new_chat',
  'new-chat',
  'new',
  'library',
  'history',
  'create',
  'shared',
  'settings',
  'prompts',
]);

const PLACEHOLDER_TITLES = new Set([
  'untitled prompt',
  'untitled chat',
  'untitled',
  'google ai studio',
  'ai studio',
  'new chat',
  'new prompt',
]);

const VALID_PROMPT_ID_RE = /^[A-Za-z0-9_-]{6,160}$/;

function normalizeNote(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.replace(/\r?\n+/g, ' ').trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeChainNames(
  raw: unknown,
  validNodeIds?: Set<string>
): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [rootId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!rootId || typeof value !== 'string') continue;
    if (validNodeIds && !validNodeIds.has(rootId)) continue;
    const trimmed = value.replace(/\r?\n+/g, ' ').trim();
    if (!trimmed) continue;
    out[rootId] = trimmed;
    count++;
  }
  return count > 0 ? out : undefined;
}

function buildStore(
  nodes: Record<string, ChatNode>,
  edges: LineageEdge[],
  chainNames?: Record<string, string>
): LineageStore {
  const cleanNames = normalizeChainNames(chainNames);
  return cleanNames
    ? { version: 1, nodes, edges, chainNames: cleanNames }
    : { version: 1, nodes, edges };
}

export function createEmptyLineageStore(): LineageStore {
  return { version: 1, nodes: {}, edges: [] };
}

export function normalizeLineageStore(raw: unknown): LineageStore {
  if (!raw || typeof raw !== 'object') {
    return createEmptyLineageStore();
  }
  const src = raw as Partial<LineageStore>;
  const nodes: Record<string, ChatNode> = {};
  if (src.nodes && typeof src.nodes === 'object') {
    for (const [id, node] of Object.entries(src.nodes)) {
      if (!id || !node || typeof node !== 'object') continue;
      const rec = node as Partial<ChatNode>;
      const now = Date.now();
      const note = normalizeNote(rec.note);
      const nodeId = typeof rec.id === 'string' && rec.id ? rec.id : id;
      const stats = normalizeChatTelemetryStats(rec.stats, nodeId);
      nodes[id] = {
        id: nodeId,
        title: typeof rec.title === 'string' ? rec.title : 'Untitled prompt',
        createdAt:
          typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : now,
        updatedAt:
          typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : now,
        ...(note ? { note } : {}),
        ...(stats ? { stats } : {}),
      };
    }
  }

  const edges: LineageEdge[] = [];
  if (Array.isArray(src.edges)) {
    for (const edge of src.edges) {
      if (!edge || typeof edge !== 'object') continue;
      const rec = edge as Partial<LineageEdge>;
      if (typeof rec.fromId !== 'string' || typeof rec.toId !== 'string') continue;
      if (!rec.fromId || !rec.toId || rec.fromId === rec.toId) continue;
      edges.push({
        id: typeof rec.id === 'string' && rec.id ? rec.id : `${rec.fromId}->${rec.toId}`,
        fromId: rec.fromId,
        toId: rec.toId,
        createdAt:
          typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
            ? rec.createdAt
            : Date.now(),
        ...(typeof rec.template === 'string' && rec.template ? { template: rec.template } : {}),
        ...(typeof rec.charCount === 'number' && Number.isFinite(rec.charCount)
          ? { charCount: rec.charCount }
          : {}),
        ...(typeof rec.briefPreview === 'string' && rec.briefPreview
          ? { briefPreview: rec.briefPreview }
          : {}),
        ...(typeof rec.historyId === 'string' && rec.historyId ? { historyId: rec.historyId } : {}),
      });
    }
  }

  return buildStore(nodes, edges, src.chainNames);
}

export function extractPromptIdFromUrl(url: string): string | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  let pathname = trimmed;
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      pathname = new URL(trimmed).pathname;
    } else {
      pathname = new URL(trimmed, 'https://aistudio.google.com').pathname;
    }
  } catch {
    pathname = trimmed.split(/[?#]/)[0];
  }

  const normalized = pathname.replace(/\/+$/, '');
  const match = normalized.match(/(?:^|\/)prompts\/([^/?#]+)$/i);
  if (!match) return null;

  let candidate = match[1];
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    // Keep raw segment if percent-decoding fails
  }
  candidate = candidate.trim();
  if (candidate.length < 6) return null;
  if (RESERVED_PROMPT_SLUGS.has(candidate.toLowerCase())) return null;
  if (!VALID_PROMPT_ID_RE.test(candidate)) return null;
  return candidate;
}

/**
 * Parses either a full AI Studio URL/pathname or a bare prompt ID for manual linking UI.
 */
export function parsePromptIdInput(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.includes('/') || trimmed.includes('://') || trimmed.includes('?')) {
    return extractPromptIdFromUrl(trimmed);
  }

  if (trimmed.length < 6) return null;
  if (RESERVED_PROMPT_SLUGS.has(trimmed.toLowerCase())) return null;
  if (!VALID_PROMPT_ID_RE.test(trimmed)) return null;
  return trimmed;
}

export function stripTransferPrefix(title: string, prefix?: string): string {
  let out = (title ?? '').trim();
  if (!out) return '';

  const prefixesToStrip: string[] = ['[TRANSFERRED]'];
  if (prefix && prefix.trim()) {
    const customTrimmed = prefix.trim();
    if (!prefixesToStrip.some((p) => p.toLowerCase() === customTrimmed.toLowerCase())) {
      prefixesToStrip.unshift(customTrimmed);
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const p of prefixesToStrip) {
      if (out.toLowerCase().startsWith(p.toLowerCase())) {
        out = out.slice(p.length).trim();
        changed = true;
      }
    }
  }

  return out;
}

export function cleanDisplayTitle(title: string, transferPrefix?: string): string {
  return stripTransferPrefix(title, transferPrefix);
}

export function computePromptFingerprint(text: string): string {
  return (text ?? '').replace(/\s+/g, '').slice(0, 80);
}

export function isPlaceholderTitle(title: string | null | undefined, chatId?: string): boolean {
  const trimmed = (title ?? '').trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (PLACEHOLDER_TITLES.has(lower)) return true;
  if (lower.startsWith('session:')) return true;
  if (chatId && trimmed === chatId) return true;
  return false;
}

export function isReachable(store: LineageStore, startId: string, targetId: string): boolean {
  if (startId === targetId) return true;
  const outgoing = new Map<string, string[]>();
  for (const edge of store.edges) {
    const list = outgoing.get(edge.fromId);
    if (list) list.push(edge.toId);
    else outgoing.set(edge.fromId, [edge.toId]);
  }

  const visited = new Set<string>([startId]);
  const queue: string[] = [startId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const nexts = outgoing.get(cur);
    if (!nexts) continue;
    for (const next of nexts) {
      if (next === targetId) return true;
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

function upsertNode(
  nodes: Record<string, ChatNode>,
  id: string,
  rawTitle: string | undefined,
  now: number,
  rawNote?: string,
  incomingStats?: ChatTelemetryStats
): void {
  const trimmed = (rawTitle ?? '').trim();
  const isReal = !isPlaceholderTitle(trimmed, id);
  const existing = nodes[id];
  const nextNote = normalizeNote(rawNote);
  const normalizedIncoming = incomingStats
    ? normalizeChatTelemetryStats(incomingStats, id) ?? undefined
    : undefined;

  if (existing) {
    const existingIsReal = !isPlaceholderTitle(existing.title, id);
    const nextTitle = isReal
      ? trimmed
      : existingIsReal
        ? existing.title
        : existing.title || 'Untitled prompt';
    const resolvedNote = nextNote ?? existing.note;
    const mergedStats = mergeChatTelemetryStats(existing.stats, normalizedIncoming) ?? undefined;
    nodes[id] = {
      ...existing,
      title: nextTitle,
      updatedAt: Math.max(existing.updatedAt, now),
      ...(resolvedNote ? { note: resolvedNote } : {}),
      ...(mergedStats ? { stats: mergedStats } : {}),
    };
  } else {
    nodes[id] = {
      id,
      title: isReal ? trimmed : 'Untitled prompt',
      createdAt: now,
      updatedAt: now,
      ...(nextNote ? { note: nextNote } : {}),
      ...(normalizedIncoming ? { stats: normalizedIncoming } : {}),
    };
  }
}

export function addLineageLink(
  store: LineageStore,
  params: AddLineageLinkParams
): AddLineageLinkResult {
  const fromId = (params.fromId ?? '').trim();
  const toId = (params.toId ?? '').trim();

  if (!fromId || !toId || fromId === toId) {
    return { store, added: false, reason: 'self-loop' };
  }

  if (isReachable(store, toId, fromId)) {
    return { store, added: false, reason: 'cycle' };
  }

  const now = params.createdAt ?? Date.now();
  const nextNodes: Record<string, ChatNode> = { ...store.nodes };
  upsertNode(nextNodes, fromId, params.fromTitle, now, undefined, params.fromStats);
  upsertNode(nextNodes, toId, params.toTitle, now, params.note, params.toStats);

  const existingIdx = store.edges.findIndex((e) => e.fromId === fromId && e.toId === toId);
  if (existingIdx !== -1) {
    const prev = store.edges[existingIdx];
    const updatedEdge: LineageEdge = {
      ...prev,
      ...(params.template !== undefined ? { template: params.template } : {}),
      ...(params.charCount !== undefined ? { charCount: params.charCount } : {}),
      ...(params.briefPreview !== undefined ? { briefPreview: params.briefPreview } : {}),
      ...(params.historyId !== undefined ? { historyId: params.historyId } : {}),
    };
    const nextEdges = store.edges.slice();
    nextEdges[existingIdx] = updatedEdge;
    return {
      store: buildStore(nextNodes, nextEdges, store.chainNames),
      added: false,
    };
  }

  const edge: LineageEdge = {
    id: `${fromId}->${toId}`,
    fromId,
    toId,
    createdAt: now,
    ...(params.template ? { template: params.template } : {}),
    ...(typeof params.charCount === 'number' ? { charCount: params.charCount } : {}),
    ...(params.briefPreview ? { briefPreview: params.briefPreview } : {}),
    ...(params.historyId ? { historyId: params.historyId } : {}),
  };

  return {
    store: buildStore(nextNodes, [...store.edges, edge], store.chainNames),
    added: true,
  };
}

export function syncNodeTitle(
  graph: LineageStore,
  promptId: string,
  liveTitle: string,
  now: number = Date.now()
): { store: LineageStore; changed: boolean } {
  const existing = graph.nodes[promptId];
  if (!existing) return { store: graph, changed: false };

  const trimmed = (liveTitle ?? '').trim();
  if (isPlaceholderTitle(trimmed, promptId)) {
    return { store: graph, changed: false };
  }
  if (existing.title === trimmed) {
    return { store: graph, changed: false };
  }

  return {
    store: buildStore(
      {
        ...graph.nodes,
        [promptId]: {
          ...existing,
          title: trimmed,
          updatedAt: Math.max(existing.updatedAt, now),
        },
      },
      graph.edges,
      graph.chainNames
    ),
    changed: true,
  };
}

export function updateNodeTitle(
  store: LineageStore,
  chatId: string,
  rawTitle: string,
  now: number = Date.now()
): { store: LineageStore; changed: boolean } {
  return syncNodeTitle(store, chatId, rawTitle, now);
}

export function setChainName(graph: LineageStore, rootId: string, name: string): LineageStore {
  const id = (rootId ?? '').trim();
  if (!id) return graph;
  const trimmed = (name ?? '').replace(/\r?\n+/g, ' ').trim();
  const nextNames: Record<string, string> = { ...(graph.chainNames ?? {}) };
  if (!trimmed) {
    if (!(id in nextNames)) return graph;
    delete nextNames[id];
  } else {
    if (nextNames[id] === trimmed) return graph;
    nextNames[id] = trimmed;
  }
  return buildStore(graph.nodes, graph.edges, nextNames);
}

export function setNodeNote(graph: LineageStore, promptId: string, note: string): LineageStore {
  const existing = graph.nodes[promptId];
  if (!existing) return graph;
  const trimmed = normalizeNote(note);
  if (existing.note === trimmed) return graph;

  const updatedNode: ChatNode = {
    id: existing.id,
    title: existing.title,
    createdAt: existing.createdAt,
    updatedAt: existing.updatedAt,
    ...(trimmed ? { note: trimmed } : {}),
    ...(existing.stats ? { stats: existing.stats } : {}),
  };

  return buildStore(
    {
      ...graph.nodes,
      [promptId]: updatedNode,
    },
    graph.edges,
    graph.chainNames
  );
}

export function stampNodeStats(
  graph: LineageStore,
  promptId: string,
  stats: ChatTelemetryStats
): LineageStore {
  const existing = graph.nodes[promptId];
  if (!existing) return graph;
  const normalized = normalizeChatTelemetryStats(stats, promptId);
  if (!normalized) return graph;
  const merged = mergeChatTelemetryStats(existing.stats, normalized);
  if (!merged) return graph;

  return buildStore(
    {
      ...graph.nodes,
      [promptId]: {
        ...existing,
        stats: merged,
      },
    },
    graph.edges,
    graph.chainNames
  );
}

interface GraphIndex {
  nodeMap: Map<string, ChatNode>;
  outgoing: Map<string, LineageEdge[]>;
  incoming: Map<string, LineageEdge[]>;
}

function buildGraphIndex(store: LineageStore): GraphIndex {
  const nodeMap = new Map<string, ChatNode>();
  for (const [id, node] of Object.entries(store.nodes)) {
    nodeMap.set(id, node);
  }

  const outgoing = new Map<string, LineageEdge[]>();
  const incoming = new Map<string, LineageEdge[]>();

  const ensureNode = (id: string, fallbackTs: number): void => {
    if (!nodeMap.has(id)) {
      nodeMap.set(id, {
        id,
        title: 'Untitled prompt',
        createdAt: fallbackTs,
        updatedAt: fallbackTs,
      });
    }
  };

  for (const edge of store.edges) {
    if (!edge.fromId || !edge.toId || edge.fromId === edge.toId) continue;
    ensureNode(edge.fromId, edge.createdAt);
    ensureNode(edge.toId, edge.createdAt);

    const out = outgoing.get(edge.fromId);
    if (out) out.push(edge);
    else outgoing.set(edge.fromId, [edge]);

    const inc = incoming.get(edge.toId);
    if (inc) inc.push(edge);
    else incoming.set(edge.toId, [edge]);
  }

  for (const list of outgoing.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt);
  }
  for (const list of incoming.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt);
  }

  return { nodeMap, outgoing, incoming };
}

function getNodeActivity(nodeId: string, index: GraphIndex): number {
  const node = index.nodeMap.get(nodeId);
  let latest = node ? Math.max(node.updatedAt, node.createdAt) : 0;
  for (const e of index.incoming.get(nodeId) ?? []) {
    if (e.createdAt > latest) latest = e.createdAt;
  }
  return latest;
}

function getConnectedComponent(startId: string, index: GraphIndex): Set<string> {
  const visited = new Set<string>([startId]);
  const queue: string[] = [startId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const e of index.outgoing.get(cur) ?? []) {
      if (!visited.has(e.toId)) {
        visited.add(e.toId);
        queue.push(e.toId);
      }
    }
    for (const e of index.incoming.get(cur) ?? []) {
      if (!visited.has(e.fromId)) {
        visited.add(e.fromId);
        queue.push(e.fromId);
      }
    }
  }
  return visited;
}

function findComponentRoots(componentIds: Set<string>, index: GraphIndex): string[] {
  const roots: string[] = [];
  for (const id of componentIds) {
    const inc = index.incoming.get(id) ?? [];
    if (inc.length === 0) {
      roots.push(id);
    }
  }
  if (roots.length > 0) {
    roots.sort((a, b) => {
      const na = index.nodeMap.get(a);
      const nb = index.nodeMap.get(b);
      return (na?.createdAt ?? 0) - (nb?.createdAt ?? 0);
    });
    return roots;
  }

  // Fallback for corrupted cyclic data: pick earliest createdAt node in component
  const sorted = Array.from(componentIds).sort((a, b) => {
    const na = index.nodeMap.get(a);
    const nb = index.nodeMap.get(b);
    return (na?.createdAt ?? 0) - (nb?.createdAt ?? 0);
  });
  return sorted.length > 0 ? [sorted[0]] : [];
}

function computeDepthsFromRoots(roots: string[], index: GraphIndex): Map<string, number> {
  const depths = new Map<string, number>();
  const queue: Array<{ id: string; depth: number }> = [];

  for (const r of roots) {
    depths.set(r, 1);
    queue.push({ id: r, depth: 1 });
  }

  while (queue.length > 0) {
    const { id, depth } = queue.shift()!;
    for (const e of index.outgoing.get(id) ?? []) {
      const prev = depths.get(e.toId);
      if (prev === undefined) {
        depths.set(e.toId, depth + 1);
        queue.push({ id: e.toId, depth: depth + 1 });
      }
    }
  }
  return depths;
}

function findPrimaryRootForNode(
  chatId: string,
  componentIds: Set<string>,
  index: GraphIndex
): string {
  const visited = new Set<string>([chatId]);
  const queue: Array<{ id: string; dist: number }> = [{ id: chatId, dist: 0 }];
  const ancestorRoots: Array<{ id: string; dist: number; createdAt: number }> = [];

  while (queue.length > 0) {
    const { id, dist } = queue.shift()!;
    const inc = index.incoming.get(id) ?? [];
    if (inc.length === 0) {
      ancestorRoots.push({
        id,
        dist,
        createdAt: index.nodeMap.get(id)?.createdAt ?? 0,
      });
      continue;
    }
    for (const e of inc) {
      if (!visited.has(e.fromId)) {
        visited.add(e.fromId);
        queue.push({ id: e.fromId, dist: dist + 1 });
      }
    }
  }

  if (ancestorRoots.length > 0) {
    ancestorRoots.sort((a, b) => {
      if (b.dist !== a.dist) return b.dist - a.dist;
      return a.createdAt - b.createdAt;
    });
    return ancestorRoots[0].id;
  }

  return findComponentRoots(componentIds, index)[0] ?? chatId;
}

function findLatestDescendant(chatId: string, index: GraphIndex): ChatNode | null {
  const directChildren = index.outgoing.get(chatId) ?? [];
  if (directChildren.length === 0) return null;

  const visited = new Set<string>([chatId]);
  const queue: string[] = [];
  const descendants: string[] = [];

  for (const e of directChildren) {
    if (!visited.has(e.toId)) {
      visited.add(e.toId);
      queue.push(e.toId);
      descendants.push(e.toId);
    }
  }

  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const e of index.outgoing.get(cur) ?? []) {
      if (!visited.has(e.toId)) {
        visited.add(e.toId);
        queue.push(e.toId);
        descendants.push(e.toId);
      }
    }
  }

  if (descendants.length === 0) return null;

  const leaves = descendants.filter((id) => (index.outgoing.get(id)?.length ?? 0) === 0);
  const pool = leaves.length > 0 ? leaves : descendants;

  let bestId = pool[0];
  let bestTs = getNodeActivity(bestId, index);
  for (let i = 1; i < pool.length; i++) {
    const id = pool[i];
    const ts = getNodeActivity(id, index);
    if (ts > bestTs) {
      bestTs = ts;
      bestId = id;
    }
  }

  return index.nodeMap.get(bestId) ?? null;
}

export function getChatLineagePosition(store: LineageStore, chatId: string): ChatLineagePosition {
  const empty: ChatLineagePosition = {
    inLineage: false,
    node: store.nodes[chatId] ?? null,
    rootId: null,
    rootNode: null,
    parents: [],
    children: [],
    parentEdges: [],
    childEdges: [],
    depth: 0,
    chainTotal: 0,
    maxDepth: 0,
    latestDescendant: null,
    isRoot: false,
    isLatest: false,
    hasChildren: false,
    badgeText: '',
    badgeTone: 'neutral',
  };

  if (!chatId) return empty;
  const index = buildGraphIndex(store);
  const parentEdges = index.incoming.get(chatId) ?? [];
  const childEdges = index.outgoing.get(chatId) ?? [];
  if (parentEdges.length === 0 && childEdges.length === 0) {
    return empty;
  }

  const node = index.nodeMap.get(chatId) ?? null;
  const componentIds = getConnectedComponent(chatId, index);
  const componentRoots = findComponentRoots(componentIds, index);
  const rootId = findPrimaryRootForNode(chatId, componentIds, index);
  const rootNode = index.nodeMap.get(rootId) ?? null;

  const depths = computeDepthsFromRoots(componentRoots, index);
  const depth = depths.get(chatId) ?? 1;
  let maxDepth = depth;
  for (const d of depths.values()) {
    if (d > maxDepth) maxDepth = d;
  }

  const parents = parentEdges
    .map((e) => index.nodeMap.get(e.fromId))
    .filter((n): n is ChatNode => Boolean(n));
  const children = childEdges
    .map((e) => index.nodeMap.get(e.toId))
    .filter((n): n is ChatNode => Boolean(n));

  const chainTotal = componentIds.size;
  const hasChildren = children.length > 0;
  const isRoot = parents.length === 0;
  const isLatest = !hasChildren && parents.length > 0;
  const latestDescendant = hasChildren ? findLatestDescendant(chatId, index) : null;

  let badgeText: string;
  let badgeTone: 'neutral' | 'accent';
  if (children.length === 1) {
    badgeText = `⛓ ${depth}/${chainTotal} →`;
    badgeTone = 'accent';
  } else if (children.length >= 2) {
    badgeText = `⛓ ${depth}/${chainTotal} →${children.length}`;
    badgeTone = 'accent';
  } else {
    badgeText = `⛓ ${depth}/${chainTotal}`;
    badgeTone = 'neutral';
  }

  return {
    inLineage: true,
    node,
    rootId,
    rootNode,
    parents,
    children,
    parentEdges,
    childEdges,
    depth,
    chainTotal,
    maxDepth,
    latestDescendant,
    isRoot,
    isLatest,
    hasChildren,
    badgeText,
    badgeTone,
  };
}

export function getLineageChains(store: LineageStore): LineageChain[] {
  const index = buildGraphIndex(store);
  const seenComponents = new Set<string>();
  const chains: LineageChain[] = [];

  for (const id of index.nodeMap.keys()) {
    if (seenComponents.has(id)) continue;
    const hasEdges =
      (index.incoming.get(id)?.length ?? 0) > 0 || (index.outgoing.get(id)?.length ?? 0) > 0;
    if (!hasEdges) continue;

    const componentIds = getConnectedComponent(id, index);
    for (const cid of componentIds) {
      seenComponents.add(cid);
    }

    const rootIds = findComponentRoots(componentIds, index);
    if (rootIds.length === 0) continue;

    const componentNodeIds = Array.from(componentIds);
    const leaves = componentNodeIds.filter((cid) => (index.outgoing.get(cid)?.length ?? 0) === 0);
    const leafPool = leaves.length > 0 ? leaves : componentNodeIds;

    let latestNodeId = leafPool[0];
    let latestLeafActivity = getNodeActivity(latestNodeId, index);
    for (let i = 1; i < leafPool.length; i++) {
      const cid = leafPool[i];
      const act = getNodeActivity(cid, index);
      if (act > latestLeafActivity) {
        latestLeafActivity = act;
        latestNodeId = cid;
      }
    }

    let latestActivity = 0;
    for (const cid of componentNodeIds) {
      const act = getNodeActivity(cid, index);
      if (act > latestActivity) latestActivity = act;
      for (const e of index.outgoing.get(cid) ?? []) {
        if (e.createdAt > latestActivity) latestActivity = e.createdAt;
      }
    }

    const branchCount = leaves.length > 1 ? leaves.length : 0;

    const buildTreeNode = (
      nodeId: string,
      edgeFromParent: LineageEdge | null,
      depth: number,
      pathVisited: Set<string>
    ): LineageTreeNode => {
      const node = index.nodeMap.get(nodeId) ?? {
        id: nodeId,
        title: 'Untitled prompt',
        createdAt: 0,
        updatedAt: 0,
      };
      const nextPath = new Set(pathVisited);
      nextPath.add(nodeId);

      const childTrees: LineageTreeNode[] = [];
      for (const edge of index.outgoing.get(nodeId) ?? []) {
        if (nextPath.has(edge.toId)) continue; // cycle safety
        childTrees.push(buildTreeNode(edge.toId, edge, depth + 1, nextPath));
      }

      return {
        node,
        edgeFromParent,
        children: childTrees,
        depth,
        isRoot: depth === 1 && edgeFromParent === null,
        isLatestInChain: nodeId === latestNodeId,
      };
    };

    const roots = rootIds.map((rid) => buildTreeNode(rid, null, 1, new Set()));
    const primaryTree = roots[0];

    chains.push({
      rootNode: primaryTree.node,
      tree: primaryTree,
      roots,
      totalNodes: componentIds.size,
      branchCount,
      latestActivity,
      latestNodeId,
      nodeIds: componentNodeIds,
    });
  }

  chains.sort((a, b) => {
    if (b.latestActivity !== a.latestActivity) return b.latestActivity - a.latestActivity;
    return b.rootNode.createdAt - a.rootNode.createdAt;
  });

  return chains;
}

function pruneOrphanNodes(
  nodes: Record<string, ChatNode>,
  edges: LineageEdge[]
): Record<string, ChatNode> {
  const connected = new Set<string>();
  for (const edge of edges) {
    connected.add(edge.fromId);
    connected.add(edge.toId);
  }
  const pruned: Record<string, ChatNode> = {};
  for (const [id, node] of Object.entries(nodes)) {
    if (connected.has(id)) {
      pruned[id] = node;
    }
  }
  return pruned;
}

export function removeEdge(store: LineageStore, fromId: string, toId: string): LineageStore {
  const nextEdges = store.edges.filter((e) => !(e.fromId === fromId && e.toId === toId));
  const nextNodes = pruneOrphanNodes(store.nodes, nextEdges);
  const validIds = new Set(Object.keys(nextNodes));
  return buildStore(nextNodes, nextEdges, normalizeChainNames(store.chainNames, validIds));
}

export function removeNode(store: LineageStore, chatId: string): LineageStore {
  const nextEdges = store.edges.filter((e) => e.fromId !== chatId && e.toId !== chatId);
  const nextNodes = pruneOrphanNodes(store.nodes, nextEdges);
  delete nextNodes[chatId];
  const validIds = new Set(Object.keys(nextNodes));
  return buildStore(nextNodes, nextEdges, normalizeChainNames(store.chainNames, validIds));
}

export function getChainDisplayTitle(
  chain: LineageChain,
  graph: LineageStore,
  transferPrefix?: string
): string {
  const customName = graph.chainNames?.[chain.rootNode.id]?.trim();
  if (customName) {
    return customName;
  }

  const latestNode = graph.nodes[chain.latestNodeId];
  if (latestNode) {
    const latestClean = cleanDisplayTitle(latestNode.title, transferPrefix);
    if (latestClean && !isPlaceholderTitle(latestClean, latestNode.id)) {
      return latestClean;
    }
  }

  const rootClean = cleanDisplayTitle(chain.rootNode.title, transferPrefix);
  if (rootClean && !isPlaceholderTitle(rootClean, chain.rootNode.id)) {
    return rootClean;
  }

  const latestFallback = latestNode ? cleanDisplayTitle(latestNode.title, transferPrefix) : '';
  return latestFallback || rootClean || chain.rootNode.title || chain.rootNode.id;
}

export function flattenChainSteps(chain: LineageChain): OrderedChainStep[] {
  const steps: OrderedChainStep[] = [];
  const seen = new Set<string>();

  const walk = (treeNode: LineageTreeNode): void => {
    if (seen.has(treeNode.node.id)) return;
    seen.add(treeNode.node.id);
    steps.push({
      stepNumber: steps.length + 1,
      node: treeNode.node,
      edgeFromParent: treeNode.edgeFromParent,
      depth: treeNode.depth,
      isRoot: treeNode.isRoot,
      isLatestInChain: treeNode.isLatestInChain,
      hasChildren: treeNode.children.length > 0,
    });
    for (const child of treeNode.children) {
      walk(child);
    }
  };

  for (const root of chain.roots) {
    walk(root);
  }

  return steps;
}

function readBriefFromLookup(
  lookup: PromptBriefLookup | undefined,
  key: string | undefined
): string {
  if (!lookup || !key) return '';
  if (lookup instanceof Map) {
    return lookup.get(key) ?? '';
  }
  const val = lookup[key];
  return typeof val === 'string' ? val : '';
}

function templateSearchText(template?: string): string {
  if (!template) return '';
  const lower = template.toLowerCase();
  if (lower === 'coding') return 'coding coding / repo repo';
  if (lower === 'universal') return 'universal';
  if (lower === 'custom') return 'custom';
  if (lower === 'manual') return 'manual';
  return lower;
}

export function analyzeChainSearchMatch(
  chain: LineageChain,
  graph: LineageStore,
  query: string,
  historyByPromptId?: PromptBriefLookup,
  transferPrefix?: string
): ChainSearchMatchInfo {
  const q = (query ?? '').trim().toLowerCase();
  const matchedNodeIds = new Set<string>();
  const briefMatchedNodeIds = new Set<string>();

  if (!q) {
    return { matched: true, matchedBrief: false, matchedNodeIds, briefMatchedNodeIds };
  }

  let matched = false;
  let matchedBrief = false;

  const customName = graph.chainNames?.[chain.rootNode.id];
  if (customName && customName.toLowerCase().includes(q)) {
    matched = true;
  }

  const nodeIdSet = new Set(chain.nodeIds);
  const incomingEdgeByToId = new Map<string, LineageEdge[]>();
  for (const edge of graph.edges) {
    if (!nodeIdSet.has(edge.fromId) && !nodeIdSet.has(edge.toId)) continue;
    const list = incomingEdgeByToId.get(edge.toId);
    if (list) list.push(edge);
    else incomingEdgeByToId.set(edge.toId, [edge]);
  }

  for (const id of chain.nodeIds) {
    const node = graph.nodes[id];
    let nodeMatched = id.toLowerCase().includes(q);
    if (node) {
      const cleanTitle = cleanDisplayTitle(node.title, transferPrefix).toLowerCase();
      if (
        node.title.toLowerCase().includes(q) ||
        cleanTitle.includes(q) ||
        (node.note && node.note.toLowerCase().includes(q))
      ) {
        nodeMatched = true;
      }
    }

    let nodeBriefMatched = false;
    const directBrief = readBriefFromLookup(historyByPromptId, id);
    if (directBrief && directBrief.toLowerCase().includes(q)) {
      nodeBriefMatched = true;
    }

    for (const edge of incomingEdgeByToId.get(id) ?? []) {
      if (templateSearchText(edge.template).includes(q)) {
        nodeMatched = true;
      }
      if (edge.briefPreview && edge.briefPreview.toLowerCase().includes(q)) {
        nodeBriefMatched = true;
      }
      if (edge.historyId) {
        const byHist = readBriefFromLookup(historyByPromptId, edge.historyId);
        if (byHist && byHist.toLowerCase().includes(q)) {
          nodeBriefMatched = true;
        }
      }
    }

    if (nodeBriefMatched) {
      matchedBrief = true;
      briefMatchedNodeIds.add(id);
      nodeMatched = true;
    }
    if (nodeMatched) {
      matched = true;
      matchedNodeIds.add(id);
    }
  }

  return { matched, matchedBrief, matchedNodeIds, briefMatchedNodeIds };
}

export function filterChains(
  chains: LineageChain[],
  graph: LineageStore,
  query: string,
  historyByPromptId?: PromptBriefLookup,
  transferPrefix?: string
): LineageChain[] {
  const q = (query ?? '').trim();
  if (!q) return chains;
  return chains.filter(
    (chain) => analyzeChainSearchMatch(chain, graph, q, historyByPromptId, transferPrefix).matched
  );
}
