import type { DisposableTracker } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import { getViewportSize, listenViewportResize } from '../../core/ui/position';
import {
  computeChainTelemetryRollup,
  formatBriefTokensEstimate,
  formatCompactTokens,
  formatDuration,
  formatShortModel,
  formatUsdCost,
  hasDisplayableStats,
  mergeChatTelemetryStats,
  type ChatStatsMap,
  type ChatTelemetryStats,
} from './chat-stats';
import {
  analyzeChainSearchMatch,
  cleanDisplayTitle,
  extractPromptIdFromUrl,
  filterChains,
  flattenChainSteps,
  getChainDisplayTitle,
  getChatLineagePosition,
  getLineageChains,
  isPlaceholderTitle,
  parsePromptIdInput,
  type ChainSearchMatchInfo,
  type ChatLineagePosition,
  type LineageChain,
  type LineageEdge,
  type LineageStore,
  type LineageTreeNode,
} from './lineage';
import {
  getExternalLink,
  validateExternalUrl,
  type ExternalLinksStore,
} from './external-links';
import { formatExternalCompactBadge } from './external-links-ui';
import type { HandoffHistoryEntry } from './state';

export const PROMPT_BASE_URL = 'https://aistudio.google.com/prompts';

export function buildPromptHref(chatId: string): string {
  return `/prompts/${encodeURIComponent(chatId)}`;
}

export function formatTemplateLabel(template?: string): string {
  if (!template) return 'Manual';
  const lower = template.toLowerCase();
  if (lower === 'coding') return 'Coding / Repo';
  if (lower === 'universal') return 'Universal';
  if (lower === 'custom') return 'Custom';
  if (lower === 'manual') return 'Manual';
  return template;
}

export function formatBriefSize(charCount?: number): string | null {
  if (typeof charCount !== 'number' || !Number.isFinite(charCount) || charCount <= 0) {
    return null;
  }
  return formatBriefTokensEstimate(charCount) || null;
}

export const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

export const DAY_MS = 86_400_000;

export function startOfLocalDay(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function formatTime12h(ts: number): string {
  const d = new Date(ts);
  const rawHours = d.getHours();
  const suffix = rawHours >= 12 ? 'PM' : 'AM';
  const hours = rawHours % 12 || 12;
  const mins = String(d.getMinutes()).padStart(2, '0');
  return `${hours}:${mins} ${suffix}`;
}

export function formatCompactAge(dayDiff: number): string {
  if (dayDiff < 14) return `${Math.max(1, dayDiff)}d ago`;
  if (dayDiff < 30) return `${Math.floor(dayDiff / 7)}w ago`;
  if (dayDiff < 365) return `${Math.max(1, Math.floor(dayDiff / 30))}mo ago`;
  return `${Math.max(1, Math.floor(dayDiff / 365))}y ago`;
}

/**
 * Resolves the best display timestamp (epoch ms) for a chain step, preferring
 * `chatStats.lastActiveAt` and falling back to lineage edge/node timestamps.
 */
export function resolveStepTimestampMs(
  stats: { lastActiveAt?: number } | null | undefined,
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

export function formatTooltipDateTime(ts?: number): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '';
  try {
    return new Date(ts).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return new Date(ts).toISOString();
  }
}

export const CONTEXT_SIZE_TOOLTIP = 'Chat length (context window) shown at the top of AI Studio';

export function buildChainTotalSizeTitle(
  chatCount: number,
  maxContextTokens: number
): string {
  const chatLabel = `${chatCount} ${chatCount === 1 ? 'chat' : 'chats'}`;
  if (maxContextTokens > 0) {
    return `Sum of each chat's size across ${chatLabel} (largest single chat: ${formatCompactTokens(maxContextTokens)})`;
  }
  return `Sum of each chat's size across ${chatLabel}`;
}

export function buildTokenBreakdownTitle(
  inTok: number,
  outTok: number,
  thinkTok: number
): string {
  return `Cumulative tokens used across all turns (each turn re-sends prior chat history). In: ${formatCompactTokens(inTok)} · Out: ${formatCompactTokens(outTok)} · Think: ${formatCompactTokens(thinkTok)}`;
}

export function buildLifespanTitle(stats: ChatTelemetryStats): string {
  const parts: string[] = [];
  if (stats.firstSeenAt > 0) {
    parts.push(`First seen: ${formatTooltipDateTime(stats.firstSeenAt)}`);
  }
  if (stats.lastActiveAt > 0) {
    parts.push(`Last active: ${formatTooltipDateTime(stats.lastActiveAt)}`);
  }
  if (stats.transferredAt && stats.transferredAt > 0) {
    parts.push(`Transferred: ${formatTooltipDateTime(stats.transferredAt)}`);
  }
  return parts.join(' · ');
}

export function buildChainSpanTitle(rollup: {
  spanMs: number;
  firstSeenAt: number | null;
  lastActiveAt: number | null;
}): string {
  const parts: string[] = [];
  if (rollup.spanMs > 0) {
    parts.push(`Span: ${formatDuration(rollup.spanMs)}`);
  }
  if (rollup.firstSeenAt) {
    parts.push(`First seen: ${formatTooltipDateTime(rollup.firstSeenAt)}`);
  }
  if (rollup.lastActiveAt) {
    parts.push(`Last active: ${formatTooltipDateTime(rollup.lastActiveAt)}`);
  }
  return parts.join(' · ');
}

export function formatRelativeTime(ts: number, now: number = Date.now()): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '';
  const diffMs = Math.max(0, now - ts);
  if (diffMs < 60_000) return 'just now';
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const dayDiff = Math.round((startOfLocalDay(now) - startOfLocalDay(ts)) / DAY_MS);
  return formatCompactAge(Math.max(1, dayDiff));
}

/**
 * Formats a timestamp as concise `<date/time> · <age>` for lineage popovers and map surfaces:
 * - Same calendar day: `<time> · <age>` (e.g. `11:29 AM · 2m ago`, `11:29 AM · just now`)
 * - Different day, same year: `<Mon Day> · <age>` (e.g. `Dec 26 · 21h ago`, `Dec 25 · 2d ago`)
 * - Prior year: `<Mon Day, YYYY> · <age>` (e.g. `Dec 25, 2025 · 1y ago`)
 */
export function formatDateWithAge(timestampMs: number, nowMs: number = Date.now()): string {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return '';
  }
  const d = new Date(timestampMs);
  const nowDate = new Date(nowMs);
  if (Number.isNaN(d.getTime()) || Number.isNaN(nowDate.getTime())) {
    return '';
  }

  const age = formatRelativeTime(timestampMs, nowMs);
  if (!age) return '';

  const sameYear = d.getFullYear() === nowDate.getFullYear();
  const sameDay =
    sameYear &&
    d.getMonth() === nowDate.getMonth() &&
    d.getDate() === nowDate.getDate();

  if (sameDay) {
    return `${formatTime12h(timestampMs)} · ${age}`;
  }

  const datePart = sameYear
    ? `${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}`
    : `${SHORT_MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  return `${datePart} · ${age}`;
}

function getDisplayTitle(rawTitle: string, chatId: string, renamePrefix?: string): string {
  const clean = cleanDisplayTitle(rawTitle, renamePrefix);
  return clean || chatId;
}

export function isPlainLeftClick(e: MouseEvent): boolean {
  return e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
}

function defaultNavigateToPrompt(chatId: string): void {
  try {
    location.assign(buildPromptHref(chatId));
  } catch {
    // ignore in restricted environments
  }
}

function createPromptLink(
  chatId: string,
  currentChatId: string | null,
  className: string,
  titleAttr: string,
  onNavigateClose: () => void,
  onNavigate: ((chatId: string) => void) | undefined,
  ...children: Array<Node | string | null | undefined>
): HTMLAnchorElement {
  return h(
    'a',
    {
      href: buildPromptHref(chatId),
      rel: 'noopener',
      className,
      title: titleAttr,
      onClick: (e: MouseEvent) => {
        if (!isPlainLeftClick(e)) {
          return;
        }
        e.preventDefault();
        onNavigateClose();
        if (currentChatId && chatId === currentChatId) {
          return;
        }
        if (onNavigate) {
          onNavigate(chatId);
        } else {
          defaultNavigateToPrompt(chatId);
        }
      },
    },
    ...children
  );
}

export function findHistoryBrief(
  history: readonly HandoffHistoryEntry[],
  edge: LineageEdge | null
): HandoffHistoryEntry | null {
  if (!edge || !edge.historyId) return null;
  return history.find((item) => item.id === edge.historyId) ?? null;
}

export interface LineagePopoverCallbacks {
  getStore: () => LineageStore;
  getChatStats?: () => ChatStatsMap;
  getCurrentChatId: () => string | null;
  getRenamePrefix: () => string;
  getHistorySync?: () => HandoffHistoryEntry[];
  getHistory?: () => Promise<HandoffHistoryEntry[]>;
  onCopyBrief?: (text: string) => Promise<void> | void;
  onNavigate?: (chatId: string) => void;
  onOpenFullMap: (chainRootId?: string) => void;
  mountFloatingPanel: (id: string, el: HTMLElement) => void;
  unmountFloatingPanel: (id: string) => void;
  timers: DisposableTracker;
}

const POPOVER_PANEL_ID = 'lineage-popover';

export class LineageQuickJumpPopover {
  private readonly cb: LineagePopoverCallbacks;
  private popoverEl: HTMLDivElement | null = null;
  private anchorEl: HTMLElement | null = null;
  private anchorWasConnected = false;
  private unbindDismiss: Array<() => void> = [];
  private historyCache: HandoffHistoryEntry[] = [];

  constructor(cb: LineagePopoverCallbacks) {
    this.cb = cb;
  }

  isOpen(): boolean {
    return this.popoverEl !== null;
  }

  toggle(anchorEl: HTMLElement): void {
    if (this.popoverEl) {
      this.close();
      return;
    }
    this.open(anchorEl);
  }

  open(anchorEl: HTMLElement): void {
    const chatId = this.cb.getCurrentChatId();
    if (!chatId) {
      this.close();
      return;
    }

    const store = this.cb.getStore();
    const pos = getChatLineagePosition(store, chatId);
    if (!pos.inLineage) {
      this.close();
      return;
    }

    this.close();
    this.anchorEl = anchorEl;
    this.anchorWasConnected = anchorEl.isConnected;
    if (this.cb.getHistorySync) {
      this.historyCache = this.cb.getHistorySync();
    }

    const el = this.buildPopover(pos, store, chatId);
    this.popoverEl = el;
    this.cb.mountFloatingPanel(POPOVER_PANEL_ID, el);
    this.positionToAnchor();
    this.scrollActiveStepIntoView();
    this.bindDismissListeners();

    if (this.cb.getHistory) {
      const openedEl = el;
      void this.cb.getHistory().then((entries) => {
        if (this.popoverEl !== openedEl) return;
        const prevSig = this.historyCache.map((hItem) => hItem.id).join(',');
        const nextSig = entries.map((hItem) => hItem.id).join(',');
        this.historyCache = entries;
        if (prevSig !== nextSig) {
          this.refresh();
        }
      });
    }
  }

  refresh(): void {
    if (!this.popoverEl || !this.anchorEl) return;
    const chatId = this.cb.getCurrentChatId();
    if (!chatId) {
      this.close();
      return;
    }
    const store = this.cb.getStore();
    const pos = getChatLineagePosition(store, chatId);
    if (!pos.inLineage) {
      this.close();
      return;
    }
    if (this.cb.getHistorySync) {
      this.historyCache = this.cb.getHistorySync();
    }
    const nextEl = this.buildPopover(pos, store, chatId);
    this.popoverEl = nextEl;
    this.cb.mountFloatingPanel(POPOVER_PANEL_ID, nextEl);
    this.positionToAnchor();
    this.scrollActiveStepIntoView();
  }

  close(): void {
    for (const unbind of this.unbindDismiss) {
      unbind();
    }
    this.unbindDismiss = [];
    if (this.popoverEl) {
      this.cb.unmountFloatingPanel(POPOVER_PANEL_ID);
      this.popoverEl = null;
    }
    this.anchorEl = null;
    this.anchorWasConnected = false;
  }

  private scrollActiveStepIntoView(): void {
    if (!this.popoverEl) return;
    const activeItem = this.popoverEl.querySelector<HTMLElement>('.aispp-lineage-tl-item.is-current');
    if (activeItem && typeof activeItem.scrollIntoView === 'function') {
      try {
        activeItem.scrollIntoView({ block: 'nearest' });
      } catch {
        // ignore in restricted environments
      }
    }
  }

  private buildPopover(
    pos: ChatLineagePosition,
    store: LineageStore,
    currentChatId: string
  ): HTMLDivElement {
    const renamePrefix = this.cb.getRenamePrefix();
    const closeSelf = () => this.close();
    const navigate = this.cb.onNavigate;

    const chains = getLineageChains(store);
    const matchingChain = chains.find((c) => c.nodeIds.includes(currentChatId)) ?? null;
    const branchSuffix =
      matchingChain && matchingChain.branchCount > 0 ? ` · ⑂ ${matchingChain.branchCount}` : '';
    const customChainName = matchingChain
      ? store.chainNames?.[matchingChain.rootNode.id]?.trim() || ''
      : '';

    const header = h(
      'div',
      { className: 'aispp-lineage-pop-head' },
      h(
        'div',
        { className: 'aispp-lineage-pop-title-group' },
        h('span', { className: 'aispp-lineage-pop-title' }, 'Chat Lineage'),
        h(
          'span',
          { className: 'aispp-lineage-step-chip' },
          `Step ${pos.depth} of ${pos.chainTotal}${branchSuffix}`
        )
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm',
          onClick: () => {
            this.close();
            this.cb.onOpenFullMap(pos.rootId ?? undefined);
          },
        },
        'Full Map'
      )
    );

    const chainNameRow = customChainName
      ? h(
          'div',
          { className: 'aispp-lineage-pop-chain-name', title: customChainName },
          customChainName
        )
      : null;

    const jumpButtons: HTMLElement[] = [];
    const primaryParent = pos.parents[0] ?? null;
    const primaryChild = pos.children[0] ?? null;

    if (primaryParent) {
      jumpButtons.push(
        createPromptLink(
          primaryParent.id,
          currentChatId,
          'aispp-lineage-jump-btn',
          `Go to previous: ${getDisplayTitle(primaryParent.title, primaryParent.id, renamePrefix)}`,
          closeSelf,
          navigate,
          '← Prev'
        )
      );
    }

    if (primaryChild) {
      jumpButtons.push(
        createPromptLink(
          primaryChild.id,
          currentChatId,
          `aispp-lineage-jump-btn${pos.latestDescendant?.id === primaryChild.id ? ' is-accent' : ''}`,
          `Go to next: ${getDisplayTitle(primaryChild.title, primaryChild.id, renamePrefix)}`,
          closeSelf,
          navigate,
          'Next →'
        )
      );
    }

    if (pos.latestDescendant && pos.latestDescendant.id !== primaryChild?.id) {
      jumpButtons.push(
        createPromptLink(
          pos.latestDescendant.id,
          currentChatId,
          'aispp-lineage-jump-btn is-accent',
          `Jump to latest: ${getDisplayTitle(pos.latestDescendant.title, pos.latestDescendant.id, renamePrefix)}`,
          closeSelf,
          navigate,
          '↗ Latest'
        )
      );
    }

    if (pos.depth > 2 && pos.rootNode && pos.rootNode.id !== primaryParent?.id) {
      jumpButtons.push(
        createPromptLink(
          pos.rootNode.id,
          currentChatId,
          'aispp-lineage-jump-btn',
          `Go to OG Root: ${getDisplayTitle(pos.rootNode.title, pos.rootNode.id, renamePrefix)}`,
          closeSelf,
          navigate,
          '↖ OG'
        )
      );
    }

    const timelineItems: HTMLElement[] = [];
    if (matchingChain) {
      const steps = flattenChainSteps(matchingChain);
      const isBranched = matchingChain.branchCount > 0;
      const statsMap = this.cb.getChatStats?.() ?? {};
      for (const step of steps) {
        const isCurrent = step.node.id === currentChatId;
        const displayTitle = getDisplayTitle(step.node.title, step.node.id, renamePrefix);
        const savedBrief = findHistoryBrief(this.historyCache, step.edgeFromParent);
        const stepStats = mergeChatTelemetryStats(step.node.stats, statsMap[step.node.id]);
        const stepTs = resolveStepTimestampMs(stepStats, step.edgeFromParent, step.node);
        const dateWithAge = stepTs !== null ? formatDateWithAge(stepTs) : '';
        const timeTooltip =
          stepTs !== null ? formatTooltipDateTime(stepTs) || undefined : undefined;
        const microStatParts: string[] = [];
        if (stepStats && stepStats.turns > 0) {
          microStatParts.push(`${stepStats.turns} ${stepStats.turns === 1 ? 'turn' : 'turns'}`);
        }
        if (stepStats && stepStats.peakContextTokens > 0) {
          microStatParts.push(`${formatCompactTokens(stepStats.peakContextTokens)} size`);
        }

        const microPills: HTMLElement[] = [];
        if (step.isRoot) {
          microPills.push(h('span', { className: 'aispp-lineage-pill is-og is-micro' }, 'OG'));
        }
        if (isCurrent) {
          microPills.push(
            h('span', { className: 'aispp-lineage-pill is-here is-micro' }, 'You are here')
          );
        }
        if (step.isLatestInChain) {
          microPills.push(
            h('span', { className: 'aispp-lineage-pill is-latest is-micro' }, 'Latest')
          );
        }

        const copyBtn = savedBrief
          ? h(
              'button',
              {
                type: 'button',
                className: 'aispp-lineage-tl-copy',
                title: 'Copy handoff brief',
                'aria-label': `Copy handoff brief for step #${step.stepNumber}`,
                onClick: (e: MouseEvent) => {
                  e.preventDefault();
                  e.stopPropagation();
                  void this.cb.onCopyBrief?.(savedBrief.text);
                },
              },
              'Copy'
            )
          : null;

        const indentPx = isBranched ? Math.min(3, Math.max(0, step.depth - 1)) * 10 : 0;

        timelineItems.push(
          h(
            'div',
            {
              className: `aispp-lineage-tl-item${isCurrent ? ' is-current' : ''}`,
              role: 'listitem',
              dataset: { promptId: step.node.id },
              style: indentPx > 0 ? { paddingLeft: `${indentPx}px` } : undefined,
            },
            h(
              'div',
              { className: 'aispp-lineage-tl-rail', 'aria-hidden': 'true' },
              h('span', { className: `aispp-lineage-tl-dot${isCurrent ? ' is-current' : ''}` })
            ),
            h(
              'div',
              { className: 'aispp-lineage-tl-content' },
              h(
                'div',
                { className: 'aispp-lineage-tl-top' },
                h('span', { className: 'aispp-lineage-step-badge is-mini' }, `#${step.stepNumber}`),
                createPromptLink(
                  step.node.id,
                  currentChatId,
                  'aispp-lineage-tl-link',
                  displayTitle,
                  closeSelf,
                  navigate,
                  displayTitle
                ),
                copyBtn
                  ? h('span', { className: 'aispp-lineage-tl-right' }, copyBtn)
                  : null
              ),
              microPills.length > 0 || microStatParts.length > 0 || dateWithAge
                ? h(
                    'div',
                    { className: 'aispp-lineage-tl-pills' },
                    microPills,
                    microStatParts.length > 0
                      ? h(
                          'span',
                          { className: 'aispp-lineage-tl-stats' },
                          microStatParts.join(' · ')
                        )
                      : null,
                    microStatParts.length > 0 && dateWithAge
                      ? h('span', { className: 'aispp-ho-pop-meta-sep', 'aria-hidden': 'true' }, '·')
                      : null,
                    dateWithAge
                      ? h(
                          'span',
                          { className: 'aispp-lineage-pop-row-meta', title: timeTooltip },
                          dateWithAge
                        )
                      : null
                  )
                : null,
              step.node.note
                ? h(
                    'div',
                    { className: 'aispp-lineage-tl-note', title: step.node.note },
                    `📝 ${step.node.note}`
                  )
                : null
            )
          )
        );
      }
    }

    return h(
      'div',
      {
        className: 'aispp-lineage-popover',
        role: 'dialog',
        'aria-label': 'Chat Lineage Quick Jump',
      },
      header,
      chainNameRow,
      jumpButtons.length > 0
        ? h('div', { className: 'aispp-lineage-jump-strip' }, jumpButtons)
        : null,
      timelineItems.length > 0
        ? h(
            'div',
            {
              className: 'aispp-lineage-timeline',
              role: 'list',
              'aria-label': 'Active chat chain timeline',
            },
            timelineItems
          )
        : null
    );
  }

  private positionToAnchor(): void {
    if (!this.popoverEl || !this.anchorEl) return;
    if (this.anchorWasConnected && !this.anchorEl.isConnected) {
      this.close();
      return;
    }
    const anchor = this.anchorEl.getBoundingClientRect();
    const popRect = this.popoverEl.getBoundingClientRect();
    const viewport = getViewportSize();
    const popW = popRect.width || 368;
    const popH = popRect.height || 260;
    const pad = 10;

    let left = anchor.left + anchor.width / 2 - popW / 2;
    left = Math.max(pad, Math.min(viewport.width - popW - pad, left));

    const spaceAbove = anchor.top - pad;
    let top =
      spaceAbove >= popH + 8
        ? anchor.top - popH - 8
        : Math.min(viewport.height - popH - pad, anchor.bottom + 8);
    top = Math.max(pad, Math.min(viewport.height - popH - pad, top));

    this.popoverEl.style.left = `${Math.round(left)}px`;
    this.popoverEl.style.top = `${Math.round(top)}px`;
  }

  private bindDismissListeners(): void {
    const unsubPointer = this.cb.timers.addEventListener(
      document,
      'pointerdown',
      (e: PointerEvent) => {
        if (!this.popoverEl) return;
        const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
        if (
          path.includes(this.popoverEl) ||
          (this.anchorEl && path.includes(this.anchorEl))
        ) {
          return;
        }
        this.close();
      },
      true
    );

    const unsubKey = this.cb.timers.addEventListener(
      document,
      'keydown',
      (e: KeyboardEvent) => {
        if (!this.popoverEl) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          const anchor = this.anchorEl;
          this.close();
          anchor?.focus();
        }
      },
      true
    );

    const unsubResize = listenViewportResize(() => {
      this.positionToAnchor();
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => this.positionToAnchor());
      }
    }, this.cb.timers);

    this.unbindDismiss = [unsubPointer, unsubKey, unsubResize];
  }
}

export interface LineageMapModalCallbacks {
  getStore: () => LineageStore;
  getChatStats?: () => ChatStatsMap;
  getExternalLinksStore?: () => ExternalLinksStore;
  getHistory: () => Promise<HandoffHistoryEntry[]>;
  getCurrentChatId: () => string | null;
  getCurrentChatTitle: () => string;
  getRenamePrefix: () => string;
  onManualLink: (params: {
    fromId: string;
    toId: string;
    fromTitle?: string;
    toTitle?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  onRemoveEdge: (fromId: string, toId: string) => Promise<void>;
  onRemoveNode: (chatId: string) => Promise<void>;
  onRenameChain?: (rootId: string, name: string) => Promise<void> | void;
  onSetNodeNote?: (promptId: string, note: string) => Promise<void> | void;
  onEditExternalLink?: (promptId: string, title?: string) => void;
  onCopyUrl?: (url: string) => Promise<boolean>;
  onNavigate?: (chatId: string) => void;
  onCopyBrief: (text: string) => Promise<void>;
  mountDialog: (id: string, dialogEl: HTMLDialogElement) => void;
  unmountDialog: (id: string) => void;
  timers: DisposableTracker;
}

const MAP_DIALOG_ID = 'lineage-map';

export class LineageMapModal {
  private readonly cb: LineageMapModalCallbacks;
  private dialogEl: HTMLDialogElement | null = null;
  private statsEl: HTMLSpanElement | null = null;
  private searchInputEl: HTMLInputElement | null = null;
  private linkToggleBtn: HTMLButtonElement | null = null;
  private linkPanelEl: HTMLDivElement | null = null;
  private parentUrlInput: HTMLInputElement | null = null;
  private parentTitleInput: HTMLInputElement | null = null;
  private childUrlInput: HTMLInputElement | null = null;
  private childTitleInput: HTMLInputElement | null = null;
  private linkErrorEl: HTMLDivElement | null = null;
  private sidebarListEl: HTMLDivElement | null = null;
  private canvasEl: HTMLDivElement | null = null;
  private mainGridEl: HTMLDivElement | null = null;
  private emptyStateEl: HTMLDivElement | null = null;

  private searchQuery = '';
  private selectedChainRootId: string | null = null;
  private linkPanelOpen = false;
  private confirmingRootDeleteId: string | null = null;
  private renamingChainRootId: string | null = null;
  private editingNoteNodeId: string | null = null;
  private expandedBriefNodeIds = new Set<string>();
  private historyCache: HandoffHistoryEntry[] = [];

  constructor(cb: LineageMapModalCallbacks) {
    this.cb = cb;
  }

  isOpen(): boolean {
    return Boolean(this.dialogEl?.open);
  }

  async open(preferredChainRootId?: string): Promise<void> {
    this.ensureDialog();
    if (!this.dialogEl) return;

    this.historyCache = await this.cb.getHistory();
    this.confirmingRootDeleteId = null;
    this.renamingChainRootId = null;
    this.editingNoteNodeId = null;
    this.expandedBriefNodeIds.clear();
    this.searchQuery = '';
    if (this.searchInputEl) this.searchInputEl.value = '';
    this.setLinkPanelOpen(false);
    this.clearLinkError();

    const store = this.cb.getStore();
    const chains = getLineageChains(store);
    const currentChatId = this.cb.getCurrentChatId();

    if (preferredChainRootId && chains.some((c) => c.rootNode.id === preferredChainRootId)) {
      this.selectedChainRootId = preferredChainRootId;
    } else if (currentChatId) {
      const currentChain = chains.find((c) => c.nodeIds.includes(currentChatId));
      this.selectedChainRootId = currentChain?.rootNode.id ?? chains[0]?.rootNode.id ?? null;
    } else {
      this.selectedChainRootId = chains[0]?.rootNode.id ?? null;
    }

    this.render();
    if (!this.dialogEl.open) {
      this.dialogEl.showModal();
    }
  }

  close(): void {
    if (this.dialogEl?.open) {
      this.dialogEl.close();
    }
  }

  async refresh(): Promise<void> {
    if (!this.dialogEl?.open) return;
    this.historyCache = await this.cb.getHistory();
    this.render();
  }

  dispose(): void {
    this.close();
    this.cb.unmountDialog(MAP_DIALOG_ID);
    this.dialogEl = null;
    this.statsEl = null;
    this.searchInputEl = null;
    this.linkToggleBtn = null;
    this.linkPanelEl = null;
    this.parentUrlInput = null;
    this.parentTitleInput = null;
    this.childUrlInput = null;
    this.childTitleInput = null;
    this.linkErrorEl = null;
    this.sidebarListEl = null;
    this.canvasEl = null;
    this.mainGridEl = null;
    this.emptyStateEl = null;
    this.renamingChainRootId = null;
    this.editingNoteNodeId = null;
    this.expandedBriefNodeIds.clear();
  }

  private ensureDialog(): void {
    if (this.dialogEl) return;

    const titleId = 'aispp-lineage-map-title';
    this.statsEl = h('span', { className: 'aispp-lineage-stats' }, '0 chains · 0 chats');

    this.searchInputEl = h('input', {
      type: 'search',
      className: 'aispp-input aispp-lineage-search',
      placeholder: 'Filter chains, titles, notes, or briefs...',
      'aria-label': 'Filter chains, titles, notes, or briefs',
      onInput: () => {
        this.searchQuery = (this.searchInputEl?.value ?? '').trim().toLowerCase();
        this.render();
      },
    });

    this.linkToggleBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        'aria-expanded': 'false',
        onClick: () => {
          this.setLinkPanelOpen(!this.linkPanelOpen);
        },
      },
      '+ Link Chats'
    );

    const closeBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-icon-btn',
        'aria-label': 'Close chat lineage map',
        onClick: () => this.close(),
      },
      '✕'
    );

    const header = h(
      'div',
      { className: 'aispp-lineage-map-head' },
      h(
        'div',
        { className: 'aispp-lineage-map-title-wrap' },
        h(
          'h2',
          { id: titleId, className: 'aispp-lineage-map-title' },
          h('span', { 'aria-hidden': 'true' }, '🗺'),
          h('span', {}, 'Chat Lineage Map')
        ),
        this.statsEl
      ),
      h(
        'div',
        { className: 'aispp-lineage-map-controls' },
        this.searchInputEl,
        this.linkToggleBtn,
        closeBtn
      )
    );

    this.parentUrlInput = h('input', {
      type: 'text',
      className: 'aispp-input aispp-lineage-link-input',
      placeholder: 'Parent URL or ID (e.g. /prompts/prompt_alpha_01)',
      'aria-label': 'Parent chat URL or ID',
    });
    this.parentTitleInput = h('input', {
      type: 'text',
      className: 'aispp-input aispp-lineage-link-title-input',
      placeholder: 'Parent title (optional)',
      'aria-label': 'Parent chat title',
    });
    this.childUrlInput = h('input', {
      type: 'text',
      className: 'aispp-input aispp-lineage-link-input',
      placeholder: 'Child URL or ID (e.g. /prompts/prompt_alpha_02)',
      'aria-label': 'Child chat URL or ID',
    });
    this.childTitleInput = h('input', {
      type: 'text',
      className: 'aispp-input aispp-lineage-link-title-input',
      placeholder: 'Child title (optional)',
      'aria-label': 'Child chat title',
    });
    this.linkErrorEl = h('div', {
      className: 'aispp-lineage-link-error',
      role: 'alert',
      hidden: true,
    });

    const fillCurrentInto = (
      urlInput: HTMLInputElement | null,
      titleInput: HTMLInputElement | null
    ) => {
      this.clearLinkError();
      const curId = extractPromptIdFromUrl(location.href) ?? this.cb.getCurrentChatId();
      if (!curId) {
        this.showLinkError('Current page is not a saved prompt URL (/prompts/<id>).');
        return;
      }
      if (urlInput) urlInput.value = buildPromptHref(curId);
      if (titleInput && !titleInput.value.trim()) {
        const clean = cleanDisplayTitle(this.cb.getCurrentChatTitle(), this.cb.getRenamePrefix());
        if (clean && clean !== curId) {
          titleInput.value = clean;
        }
      }
    };

    const submitLinkBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-btn-primary',
        onClick: () => {
          void this.handleManualLinkSubmit();
        },
      },
      'Link'
    );

    this.linkPanelEl = h(
      'div',
      { className: 'aispp-lineage-link-panel', hidden: true },
      h(
        'div',
        { className: 'aispp-lineage-link-grid' },
        h(
          'div',
          { className: 'aispp-lineage-link-row' },
          h('span', { className: 'aispp-lineage-link-label' }, 'Parent'),
          this.parentUrlInput,
          h(
            'button',
            {
              type: 'button',
              className: 'aispp-btn aispp-btn-sm',
              onClick: () => fillCurrentInto(this.parentUrlInput, this.parentTitleInput),
            },
            'Use current'
          ),
          this.parentTitleInput
        ),
        h(
          'div',
          { className: 'aispp-lineage-link-row' },
          h('span', { className: 'aispp-lineage-link-label' }, 'Child'),
          this.childUrlInput,
          h(
            'button',
            {
              type: 'button',
              className: 'aispp-btn aispp-btn-sm',
              onClick: () => fillCurrentInto(this.childUrlInput, this.childTitleInput),
            },
            'Use current'
          ),
          this.childTitleInput
        )
      ),
      h(
        'div',
        { className: 'aispp-lineage-link-foot' },
        this.linkErrorEl,
        submitLinkBtn
      )
    );

    this.sidebarListEl = h('div', {
      className: 'aispp-lineage-sidebar',
      role: 'listbox',
      'aria-label': 'Chat chains',
    });
    this.canvasEl = h('div', { className: 'aispp-lineage-canvas' });
    this.mainGridEl = h(
      'div',
      { className: 'aispp-lineage-main' },
      this.sidebarListEl,
      this.canvasEl
    );

    this.emptyStateEl = h(
      'div',
      { className: 'aispp-lineage-empty', hidden: true },
      h('div', { className: 'aispp-lineage-empty-icon', 'aria-hidden': 'true' }, '⛓'),
      h('h3', { className: 'aispp-lineage-empty-title' }, 'No chat chains tracked yet'),
      h(
        'p',
        { className: 'aispp-lineage-empty-copy' },
        'Lineage chains are recorded automatically whenever you run Continue in New Chat. You can also connect existing chats manually.'
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-primary',
          onClick: () => {
            this.setLinkPanelOpen(true);
            this.parentUrlInput?.focus();
          },
        },
        '+ Link Chats'
      )
    );

    const dialog = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-lineage-dialog',
        'aria-labelledby': titleId,
        closedby: 'any',
      },
      header,
      this.linkPanelEl,
      this.mainGridEl,
      this.emptyStateEl
    );

    // Light-dismiss fallback for Chrome < 134 without closedby support
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      this.cb.timers.addEventListener(dialog, 'pointerdown', (e) => {
        pressedOutside = isOutside(e as PointerEvent);
      });
      this.cb.timers.addEventListener(dialog, 'pointerup', (e) => {
        if (pressedOutside && isOutside(e as PointerEvent)) dialog.close();
      });
    }

    this.dialogEl = dialog;
    this.cb.mountDialog(MAP_DIALOG_ID, dialog);
  }

  private setLinkPanelOpen(open: boolean): void {
    this.linkPanelOpen = open;
    if (this.linkPanelEl) this.linkPanelEl.hidden = !open;
    if (this.linkToggleBtn) {
      this.linkToggleBtn.setAttribute('aria-expanded', String(open));
      this.linkToggleBtn.classList.toggle('aispp-btn-primary', open);
    }
  }

  private clearLinkError(): void {
    if (!this.linkErrorEl) return;
    this.linkErrorEl.textContent = '';
    this.linkErrorEl.hidden = true;
  }

  private showLinkError(msg: string): void {
    if (!this.linkErrorEl) return;
    this.linkErrorEl.textContent = msg;
    this.linkErrorEl.hidden = false;
  }

  private buildHistoryByPromptId(store: LineageStore): Map<string, string> {
    const map = new Map<string, string>();
    for (const edge of store.edges) {
      const saved = findHistoryBrief(this.historyCache, edge);
      if (saved && saved.text) {
        map.set(edge.toId, saved.text);
        map.set(saved.id, saved.text);
      } else if (edge.briefPreview) {
        if (!map.has(edge.toId)) {
          map.set(edge.toId, edge.briefPreview);
        }
      }
    }
    return map;
  }

  private async handleManualLinkSubmit(): Promise<void> {
    this.clearLinkError();
    const rawParent = this.parentUrlInput?.value ?? '';
    const rawChild = this.childUrlInput?.value ?? '';
    const fromId = parsePromptIdInput(rawParent);
    if (!fromId) {
      this.showLinkError('Enter a valid Parent AI Studio prompt URL or ID (at least 6 characters).');
      return;
    }
    const toId = parsePromptIdInput(rawChild);
    if (!toId) {
      this.showLinkError('Enter a valid Child AI Studio prompt URL or ID (at least 6 characters).');
      return;
    }
    if (fromId === toId) {
      this.showLinkError('Parent and Child cannot be the same chat.');
      return;
    }

    const res = await this.cb.onManualLink({
      fromId,
      toId,
      fromTitle: this.parentTitleInput?.value.trim() || undefined,
      toTitle: this.childTitleInput?.value.trim() || undefined,
    });

    if (!res.ok) {
      this.showLinkError(res.error || 'Could not link chats.');
      return;
    }

    if (this.parentUrlInput) this.parentUrlInput.value = '';
    if (this.parentTitleInput) this.parentTitleInput.value = '';
    if (this.childUrlInput) this.childUrlInput.value = '';
    if (this.childTitleInput) this.childTitleInput.value = '';
    this.setLinkPanelOpen(false);

    const updatedChains = getLineageChains(this.cb.getStore());
    const targetChain = updatedChains.find((c) => c.nodeIds.includes(toId));
    if (targetChain) {
      this.selectedChainRootId = targetChain.rootNode.id;
    }
    this.render();
  }

  private render(): void {
    const store = this.cb.getStore();
    const allChains = getLineageChains(store);
    const totalChats = allChains.reduce((sum, c) => sum + c.totalNodes, 0);

    if (this.statsEl) {
      const chainWord = allChains.length === 1 ? 'chain' : 'chains';
      const chatWord = totalChats === 1 ? 'chat' : 'chats';
      this.statsEl.textContent = `${allChains.length} ${chainWord} · ${totalChats} ${chatWord}`;
    }

    if (allChains.length === 0) {
      if (this.mainGridEl) this.mainGridEl.hidden = true;
      if (this.emptyStateEl) this.emptyStateEl.hidden = false;
      return;
    }

    if (this.mainGridEl) this.mainGridEl.hidden = false;
    if (this.emptyStateEl) this.emptyStateEl.hidden = true;

    const query = this.searchQuery;
    const renamePrefix = this.cb.getRenamePrefix();
    const historyByPromptId = this.buildHistoryByPromptId(store);

    const filteredChains = filterChains(
      allChains,
      store,
      query,
      historyByPromptId,
      renamePrefix
    );

    const matchByRootId = new Map<string, ChainSearchMatchInfo>();
    if (query) {
      for (const chain of filteredChains) {
        matchByRootId.set(
          chain.rootNode.id,
          analyzeChainSearchMatch(chain, store, query, historyByPromptId, renamePrefix)
        );
      }
    }

    if (
      filteredChains.length > 0 &&
      !filteredChains.some((c) => c.rootNode.id === this.selectedChainRootId)
    ) {
      this.selectedChainRootId = filteredChains[0].rootNode.id;
    }

    this.renderSidebar(filteredChains, store, renamePrefix, matchByRootId);
    const activeChain =
      filteredChains.find((c) => c.rootNode.id === this.selectedChainRootId) ??
      filteredChains[0] ??
      null;
    const activeMatch = activeChain ? (matchByRootId.get(activeChain.rootNode.id) ?? null) : null;
    this.renderCanvas(activeChain, store, renamePrefix, query, activeMatch);
  }

  private renderSidebar(
    chains: LineageChain[],
    store: LineageStore,
    renamePrefix: string,
    matchByRootId: Map<string, ChainSearchMatchInfo>
  ): void {
    if (!this.sidebarListEl) return;
    clearChildren(this.sidebarListEl);

    if (chains.length === 0) {
      this.sidebarListEl.appendChild(
        h('div', { className: 'aispp-lineage-no-match' }, 'No matching chains found.')
      );
      return;
    }

    const currentChatId = this.cb.getCurrentChatId();
    const statsMap = this.cb.getChatStats?.() ?? {};

    for (const chain of chains) {
      const isSelected = chain.rootNode.id === this.selectedChainRootId;
      const hasCurrent = Boolean(currentChatId && chain.nodeIds.includes(currentChatId));
      const displayTitle = getChainDisplayTitle(chain, store, renamePrefix);
      const ogClean = cleanDisplayTitle(chain.rootNode.title, renamePrefix);
      const showOgSubtitle =
        Boolean(ogClean) &&
        !isPlaceholderTitle(ogClean, chain.rootNode.id) &&
        ogClean.toLowerCase() !== displayTitle.toLowerCase();
      const matchInfo = matchByRootId.get(chain.rootNode.id);
      const chainNodes = chain.nodeIds.map((id) => store.nodes[id] ?? { id });
      const rollup = computeChainTelemetryRollup(chainNodes, statsMap);
      const chatLabelBase = chain.totalNodes === 1 ? '1 chat' : `${chain.totalNodes} chats`;
      const chatLabel =
        rollup.totalTurns > 0
          ? `${chatLabelBase} · ${rollup.totalTurns} ${rollup.totalTurns === 1 ? 'turn' : 'turns'}`
          : chatLabelBase;

      const latestTs =
        rollup.lastActiveAt && Number.isFinite(rollup.lastActiveAt) && rollup.lastActiveAt > 0
          ? rollup.lastActiveAt
          : chain.latestActivity;
      const latestDateWithAge = formatDateWithAge(latestTs);
      const latestTooltip = formatTooltipDateTime(latestTs) || undefined;

      const item = h(
        'a',
        {
          href: buildPromptHref(chain.latestNodeId),
          rel: 'noopener',
          role: 'option',
          'aria-selected': String(isSelected),
          className: `aispp-lineage-chain-item${isSelected ? ' is-selected' : ''}${hasCurrent ? ' has-current' : ''}`,
          onClick: (e: MouseEvent) => {
            if (!isPlainLeftClick(e)) {
              return;
            }
            e.preventDefault();
            this.selectedChainRootId = chain.rootNode.id;
            this.confirmingRootDeleteId = null;
            this.renamingChainRootId = null;
            this.editingNoteNodeId = null;
            this.render();
          },
        },
        h(
          'div',
          { className: 'aispp-lineage-chain-top' },
          hasCurrent
            ? h('span', {
                className: 'aispp-lineage-current-dot',
                title: 'Current chat is in this chain',
                'aria-hidden': 'true',
              })
            : null,
          h('span', { className: 'aispp-lineage-chain-title', title: displayTitle }, displayTitle)
        ),
        showOgSubtitle
          ? h(
              'div',
              { className: 'aispp-lineage-chain-subtitle', title: `OG: ${ogClean}` },
              `OG: ${ogClean}`
            )
          : null,
        h(
          'div',
          { className: 'aispp-lineage-chain-meta' },
          h('span', { className: 'aispp-lineage-meta-pill' }, chatLabel),
          chain.branchCount > 0
            ? h(
                'span',
                { className: 'aispp-lineage-meta-pill is-branch' },
                `⑂ ${chain.branchCount} branches`
              )
            : null,
          matchInfo?.matchedBrief
            ? h(
                'span',
                { className: 'aispp-lineage-meta-pill is-brief-match' },
                'Brief match'
              )
            : null,
          latestDateWithAge
            ? h(
                'span',
                { className: 'aispp-lineage-chain-time', title: latestTooltip },
                latestDateWithAge
              )
            : null
        )
      );
      this.sidebarListEl.appendChild(item);
    }
  }

  private renderCanvas(
    chain: LineageChain | null,
    store: LineageStore,
    renamePrefix: string,
    searchQuery: string,
    matchInfo: ChainSearchMatchInfo | null
  ): void {
    if (!this.canvasEl) return;
    clearChildren(this.canvasEl);

    if (!chain) {
      this.canvasEl.appendChild(
        h('div', { className: 'aispp-lineage-no-match' }, 'Select a chain or clear your search filter.')
      );
      return;
    }

    const displayTitle = getChainDisplayTitle(chain, store, renamePrefix);
    const customName = store.chainNames?.[chain.rootNode.id] ?? '';
    const isRenaming = this.renamingChainRootId === chain.rootNode.id;

    let renameInputToFocus: HTMLInputElement | null = null;
    let canvasHeader: HTMLElement;

    if (isRenaming) {
      const renameInput = h('input', {
        type: 'text',
        className: 'aispp-input aispp-lineage-rename-input',
        value: customName || displayTitle,
        placeholder: 'Custom chain name (leave empty to reset)',
        'aria-label': 'Custom chain name',
        onKeydown: (e: KeyboardEvent) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void commitRename();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            this.renamingChainRootId = null;
            this.render();
          }
        },
      });
      renameInputToFocus = renameInput;

      const commitRename = async () => {
        const nextVal = renameInput.value;
        this.renamingChainRootId = null;
        if (this.cb.onRenameChain) {
          await this.cb.onRenameChain(chain.rootNode.id, nextVal);
        }
        this.render();
      };

      canvasHeader = h(
        'div',
        { className: 'aispp-lineage-canvas-head is-editing' },
        renameInput,
        h(
          'div',
          { className: 'aispp-lineage-inline-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'aispp-btn aispp-btn-sm aispp-btn-primary',
              onClick: () => {
                void commitRename();
              },
            },
            'Save'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'aispp-btn aispp-btn-sm',
              onClick: () => {
                this.renamingChainRootId = null;
                this.render();
              },
            },
            'Cancel'
          )
        )
      );
    } else {
      canvasHeader = h(
        'div',
        { className: 'aispp-lineage-canvas-head' },
        h(
          'div',
          { className: 'aispp-lineage-canvas-title-wrap' },
          h('h3', { className: 'aispp-lineage-canvas-title', title: displayTitle }, displayTitle),
          customName
            ? h('span', { className: 'aispp-lineage-meta-pill is-custom-name' }, 'Renamed')
            : null
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-sm',
            title: 'Rename this chain (empty resets to automatic latest title)',
            onClick: () => {
              this.renamingChainRootId = chain.rootNode.id;
              this.editingNoteNodeId = null;
              this.render();
            },
          },
          '✏️ Rename'
        )
      );
    }

    this.canvasEl.appendChild(canvasHeader);

    const statsMap = this.cb.getChatStats?.() ?? {};
    const chainNodes = chain.nodeIds.map((id) => store.nodes[id] ?? { id });
    const rollup = computeChainTelemetryRollup(chainNodes, statsMap);
    if (rollup.hasAnyStats) {
      const summaryItems: HTMLElement[] = [
        h(
          'span',
          { className: 'aispp-lineage-stat-chip' },
          `${rollup.chatCount} ${rollup.chatCount === 1 ? 'chat' : 'chats'}`
        ),
      ];
      if (rollup.totalTurns > 0) {
        summaryItems.push(
          h(
            'span',
            { className: 'aispp-lineage-stat-chip' },
            `${rollup.totalTurns} ${rollup.totalTurns === 1 ? 'turn' : 'turns'}`
          )
        );
      }
      if (rollup.totalContextTokens > 0) {
        summaryItems.push(
          h(
            'span',
            {
              className: 'aispp-lineage-stat-chip',
              title: buildChainTotalSizeTitle(rollup.chatCount, rollup.maxContextTokens),
            },
            `${formatCompactTokens(rollup.totalContextTokens)} total size`
          )
        );
      }
      if (rollup.totalTokens > 0) {
        summaryItems.push(
          h(
            'span',
            {
              className: 'aispp-lineage-stat-chip',
              title: buildTokenBreakdownTitle(
                rollup.totalInputTokens,
                rollup.totalOutputTokens,
                rollup.totalThinkingTokens
              ),
            },
            `${formatCompactTokens(rollup.totalTokens)} quota used`
          )
        );
      }
      if (rollup.totalActiveMs > 0) {
        const spanTitle = buildChainSpanTitle(rollup);
        summaryItems.push(
          h(
            'span',
            {
              className: 'aispp-lineage-stat-chip',
              title: spanTitle || undefined,
            },
            `Active ${formatDuration(rollup.totalActiveMs)}`
          )
        );
      }
      const chainCostStr = formatUsdCost(rollup.estimatedCostUsd);
      if (chainCostStr) {
        summaryItems.push(
          h('span', { className: 'aispp-lineage-stat-chip is-cost' }, chainCostStr)
        );
      }
      for (const modelId of rollup.modelsUsed) {
        summaryItems.push(
          h(
            'span',
            { className: 'aispp-lineage-stat-chip is-model', title: modelId },
            formatShortModel(modelId)
          )
        );
      }
      this.canvasEl.appendChild(
        h(
          'div',
          {
            className: 'aispp-lineage-summary-strip',
            role: 'region',
            'aria-label': 'Chain telemetry summary',
          },
          summaryItems
        )
      );
    }

    const stepNumberByNodeId = new Map<string, number>();
    for (const step of flattenChainSteps(chain)) {
      stepNumberByNodeId.set(step.node.id, step.stepNumber);
    }

    let noteInputToFocus: HTMLInputElement | null = null;
    const treeWrap = h('div', { className: 'aispp-lineage-tree' });
    for (const rootTree of chain.roots) {
      treeWrap.appendChild(
        this.renderTreeNode(
          rootTree,
          renamePrefix,
          searchQuery,
          stepNumberByNodeId,
          matchInfo,
          statsMap,
          (el) => {
            noteInputToFocus = el;
          }
        )
      );
    }
    this.canvasEl.appendChild(treeWrap);

    if (renameInputToFocus) {
      renameInputToFocus.focus();
      renameInputToFocus.select();
    } else if (noteInputToFocus) {
      (noteInputToFocus as HTMLInputElement).focus();
      (noteInputToFocus as HTMLInputElement).select();
    }
  }

  private findSavedBrief(edge: LineageEdge | null): HandoffHistoryEntry | null {
    return findHistoryBrief(this.historyCache, edge);
  }

  private renderTreeNode(
    treeNode: LineageTreeNode,
    renamePrefix: string,
    searchQuery: string,
    stepNumberByNodeId: Map<string, number>,
    matchInfo: ChainSearchMatchInfo | null,
    statsMap: ChatStatsMap,
    onNoteInputMounted: (input: HTMLInputElement) => void
  ): HTMLElement {
    const { node, edgeFromParent, children, isRoot, isLatestInChain } = treeNode;
    const currentChatId = this.cb.getCurrentChatId();
    const isCurrent = Boolean(currentChatId && node.id === currentChatId);
    const displayTitle = getDisplayTitle(node.title, node.id, renamePrefix);
    const stepNumber = stepNumberByNodeId.get(node.id) ?? treeNode.depth;
    const isBriefMatch = Boolean(searchQuery && matchInfo?.briefMatchedNodeIds.has(node.id));
    const isMatch =
      Boolean(searchQuery) &&
      (Boolean(matchInfo?.matchedNodeIds.has(node.id)) ||
        displayTitle.toLowerCase().includes(searchQuery) ||
        node.id.toLowerCase().includes(searchQuery) ||
        Boolean(node.note && node.note.toLowerCase().includes(searchQuery)));

    const pills: HTMLElement[] = [];
    if (isRoot) {
      pills.push(h('span', { className: 'aispp-lineage-pill is-og' }, 'OG'));
    }
    if (isCurrent) {
      pills.push(h('span', { className: 'aispp-lineage-pill is-here' }, 'You are here'));
    }
    if (isLatestInChain) {
      pills.push(h('span', { className: 'aispp-lineage-pill is-latest' }, 'Latest'));
    }
    if (children.length > 0) {
      pills.push(h('span', { className: 'aispp-lineage-pill is-transferred' }, 'Transferred'));
    }
    if (isBriefMatch) {
      pills.push(h('span', { className: 'aispp-lineage-pill is-brief-match' }, 'Brief match'));
    }

    const stepStats = mergeChatTelemetryStats(node.stats, statsMap[node.id]);
    const stepTs = resolveStepTimestampMs(stepStats, edgeFromParent, node);
    const stepDateWithAge = stepTs !== null ? formatDateWithAge(stepTs) : '';
    const stepTimeTooltip =
      stepTs !== null ? formatTooltipDateTime(stepTs) || undefined : undefined;

    const metaParts: Array<HTMLElement | string | null> = [
      stepDateWithAge
        ? h(
            'span',
            { className: 'aispp-lineage-node-date', title: stepTimeTooltip },
            stepDateWithAge
          )
        : null,
    ];

    if (edgeFromParent) {
      metaParts.push(
        h(
          'span',
          { className: 'aispp-lineage-node-tag' },
          formatTemplateLabel(edgeFromParent.template)
        )
      );
      const sizeStr = formatBriefSize(edgeFromParent.charCount);
      if (sizeStr && edgeFromParent.charCount) {
        metaParts.push(
          h(
            'span',
            {
              className: 'aispp-lineage-node-size',
              title: `${edgeFromParent.charCount.toLocaleString()} chars`,
            },
            sizeStr
          )
        );
      }
    }

    const stepStatChips: HTMLElement[] = [];
    if (stepStats && hasDisplayableStats(stepStats)) {
      if (stepStats.turns > 0) {
        stepStatChips.push(
          h(
            'span',
            { className: 'aispp-lineage-stat-chip' },
            `${stepStats.turns} ${stepStats.turns === 1 ? 'turn' : 'turns'}`
          )
        );
      }
      if (stepStats.peakContextTokens > 0) {
        stepStatChips.push(
          h(
            'span',
            {
              className: 'aispp-lineage-stat-chip',
              title: CONTEXT_SIZE_TOOLTIP,
            },
            `${formatCompactTokens(stepStats.peakContextTokens)} size`
          )
        );
      }
      if (stepStats.totalTokens > 0) {
        stepStatChips.push(
          h(
            'span',
            {
              className: 'aispp-lineage-stat-chip',
              title: buildTokenBreakdownTitle(
                stepStats.totalInputTokens,
                stepStats.totalOutputTokens,
                stepStats.totalThinkingTokens
              ),
            },
            `${formatCompactTokens(stepStats.totalTokens)} quota`
          )
        );
      }
      if (stepStats.activeDurationMs > 0) {
        const lifeTitle = buildLifespanTitle(stepStats);
        stepStatChips.push(
          h(
            'span',
            {
              className: 'aispp-lineage-stat-chip',
              title: lifeTitle || undefined,
            },
            `Active ${formatDuration(stepStats.activeDurationMs)}`
          )
        );
      }
      const stepCostStr = formatUsdCost(stepStats.estimatedCostUsd);
      if (stepCostStr) {
        stepStatChips.push(
          h('span', { className: 'aispp-lineage-stat-chip is-cost' }, stepCostStr)
        );
      }
      for (const modelId of stepStats.modelsUsed) {
        stepStatChips.push(
          h(
            'span',
            { className: 'aispp-lineage-stat-chip is-model', title: modelId },
            formatShortModel(modelId)
          )
        );
      }
    }
    const stepStatsRow =
      stepStatChips.length > 0
        ? h('div', { className: 'aispp-lineage-node-stats' }, stepStatChips)
        : null;

    const savedBrief = this.findSavedBrief(edgeFromParent);
    const isPreviewOpen = Boolean(savedBrief && this.expandedBriefNodeIds.has(node.id));
    const isEditingNote = this.editingNoteNodeId === node.id;
    const isConfirmingRoot = isRoot && this.confirmingRootDeleteId === node.id;
    const extLink = getExternalLink(this.cb.getExternalLinksStore?.(), node.id);

    let externalSection: HTMLElement | null = null;
    const validExtUrl = extLink ? validateExternalUrl(extLink.targetUrl) : null;
    if (extLink && validExtUrl?.ok) {
      const safeTargetUrl = validExtUrl.url;
      const isContinued = extLink.direction === 'continued_from';
      const badgeLabel = formatExternalCompactBadge(extLink.direction, extLink.accountLabel);
      const pillTitle = extLink.note
        ? `${extLink.note} · Right-click → Open link as [Profile]`
        : 'Right-click → Open link as [Profile]';
      const copyUrlBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-btn aispp-btn-sm aispp-lineage-ext-copy',
          title: `Copy ${safeTargetUrl}`,
          onClick: () => {
            const copyPromise = this.cb.onCopyUrl
              ? this.cb.onCopyUrl(safeTargetUrl)
              : Promise.resolve(false);
            void copyPromise.then((ok) => {
              if (!ok) return;
              copyUrlBtn.textContent = 'Copied ✓';
              copyUrlBtn.classList.add('is-copied');
              this.cb.timers.setTimeout(() => {
                copyUrlBtn.textContent = 'Copy URL';
                copyUrlBtn.classList.remove('is-copied');
              }, 1800);
            });
          },
        },
        'Copy URL'
      );

      externalSection = h(
        'div',
        {
          className: `aispp-lineage-ext-row${isContinued ? ' is-continued-from' : ' is-moved-out'}`,
          dataset: { externalPromptId: node.id, externalDirection: extLink.direction },
        },
        h(
          'a',
          {
            href: safeTargetUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            className: `aispp-lineage-ext-pill${isContinued ? ' is-continued-from' : ' is-moved-out'}`,
            title: pillTitle,
            onClick: (e: MouseEvent) => {
              e.stopPropagation();
            },
            onAuxclick: (e: MouseEvent) => {
              e.stopPropagation();
            },
            onContextmenu: (e: MouseEvent) => {
              e.stopPropagation();
            },
          },
          badgeLabel
        ),
        extLink.note
          ? h(
              'span',
              { className: 'aispp-lineage-ext-note', title: extLink.note },
              extLink.note
            )
          : null,
        h(
          'span',
          { className: 'aispp-lineage-ext-actions' },
          h(
            'a',
            {
              href: safeTargetUrl,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: `aispp-lineage-ext-link${isContinued ? ' is-continued-from' : ' is-moved-out'}`,
              title: 'Right-click → Open link as [Profile]',
            },
            'Open link ↗'
          ),
          copyUrlBtn
        )
      );
    }

    const actions: HTMLElement[] = [
      createPromptLink(
        node.id,
        currentChatId,
        'aispp-btn aispp-btn-sm aispp-lineage-open-link',
        `Open ${displayTitle}`,
        () => this.close(),
        this.cb.onNavigate,
        'Open'
      ),
      h(
        'button',
        {
          type: 'button',
          className: `aispp-btn aispp-btn-sm${isEditingNote ? ' aispp-btn-primary' : ''}`,
          title: node.note ? 'Edit step milestone note' : 'Add step milestone note',
          onClick: () => {
            this.editingNoteNodeId = isEditingNote ? null : node.id;
            this.renamingChainRootId = null;
            this.render();
          },
        },
        '📝 Note'
      ),
    ];

    if (this.cb.onEditExternalLink) {
      actions.push(
        h(
          'button',
          {
            type: 'button',
            className: `aispp-btn aispp-btn-sm${extLink ? ' aispp-lineage-ext-edit-btn' : ''}`,
            title: extLink
              ? 'Edit external cross-account link'
              : 'Mark this chat as moved to / continued from another account',
            onClick: () => {
              this.cb.onEditExternalLink?.(node.id, displayTitle);
            },
          },
          extLink ? '↗ Edit External' : '↗ Mark External'
        )
      );
    }

    if (savedBrief) {
      actions.push(
        h(
          'button',
          {
            type: 'button',
            className: `aispp-btn aispp-btn-sm${isPreviewOpen ? ' aispp-btn-primary' : ''}`,
            'aria-expanded': String(isPreviewOpen),
            onClick: () => {
              if (this.expandedBriefNodeIds.has(node.id)) {
                this.expandedBriefNodeIds.delete(node.id);
              } else {
                this.expandedBriefNodeIds.add(node.id);
              }
              this.render();
            },
          },
          isPreviewOpen ? 'Hide Brief' : 'Preview Brief'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-sm',
            onClick: () => {
              void this.cb.onCopyBrief(savedBrief.text);
            },
          },
          'Copy Brief'
        )
      );
    }

    actions.push(
      h(
        'button',
        {
          type: 'button',
          className: `aispp-btn aispp-btn-sm${isConfirmingRoot ? ' aispp-btn-danger' : ''}`,
          title: edgeFromParent
            ? 'Unlink this chat from its parent'
            : 'Remove this root chat from lineage map',
          onClick: () => {
            if (edgeFromParent) {
              void this.cb.onRemoveEdge(edgeFromParent.fromId, edgeFromParent.toId).then(() => {
                this.render();
              });
            } else if (!isConfirmingRoot) {
              this.confirmingRootDeleteId = node.id;
              this.render();
            } else {
              this.confirmingRootDeleteId = null;
              void this.cb.onRemoveNode(node.id).then(() => {
                this.render();
              });
            }
          },
        },
        isConfirmingRoot ? 'Confirm Remove' : 'Unlink'
      )
    );

    let noteSection: HTMLElement | null = null;
    if (isEditingNote) {
      const noteInput = h('input', {
        type: 'text',
        className: 'aispp-input aispp-lineage-note-input',
        value: node.note ?? '',
        placeholder: '1-line milestone note (leave empty to clear)...',
        'aria-label': `Milestone note for step #${stepNumber}`,
        onKeydown: (e: KeyboardEvent) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void commitNote();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            this.editingNoteNodeId = null;
            this.render();
          }
        },
      });
      onNoteInputMounted(noteInput);

      const commitNote = async () => {
        const nextNote = noteInput.value;
        this.editingNoteNodeId = null;
        if (this.cb.onSetNodeNote) {
          await this.cb.onSetNodeNote(node.id, nextNote);
        }
        this.render();
      };

      noteSection = h(
        'div',
        { className: 'aispp-lineage-note-editor' },
        noteInput,
        h(
          'div',
          { className: 'aispp-lineage-inline-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'aispp-btn aispp-btn-sm aispp-btn-primary',
              onClick: () => {
                void commitNote();
              },
            },
            'Save'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'aispp-btn aispp-btn-sm',
              onClick: () => {
                this.editingNoteNodeId = null;
                this.render();
              },
            },
            'Cancel'
          )
        )
      );
    } else if (node.note) {
      noteSection = h(
        'div',
        { className: 'aispp-lineage-node-note', title: node.note },
        `📝 ${node.note}`
      );
    }

    const briefPreviewPanel =
      savedBrief && isPreviewOpen
        ? h(
            'div',
            { className: 'aispp-lineage-brief-preview' },
            h(
              'div',
              { className: 'aispp-lineage-brief-preview-head' },
              h(
                'span',
                {
                  className: 'aispp-lineage-brief-preview-meta',
                  title: `${savedBrief.text.length.toLocaleString()} chars`,
                },
                `Handoff Brief · ${formatBriefTokensEstimate(savedBrief.text.length)} (${savedBrief.text.length.toLocaleString()} chars)`
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'aispp-btn aispp-btn-sm',
                  onClick: () => {
                    void this.cb.onCopyBrief(savedBrief.text);
                  },
                },
                'Copy'
              )
            ),
            h('pre', { className: 'aispp-lineage-brief-body' }, savedBrief.text)
          )
        : null;

    const card = h(
      'div',
      {
        className: `aispp-lineage-node-card${isCurrent ? ' is-current' : ''}${isMatch ? ' is-match' : ''}`,
        dataset: { promptId: node.id },
      },
      h(
        'div',
        { className: 'aispp-lineage-node-top' },
        h(
          'div',
          { className: 'aispp-lineage-node-heading' },
          h('span', { className: 'aispp-lineage-step-badge' }, `#${stepNumber}`),
          createPromptLink(
            node.id,
            currentChatId,
            'aispp-lineage-node-title',
            displayTitle,
            () => this.close(),
            this.cb.onNavigate,
            displayTitle
          )
        ),
        pills.length > 0 ? h('div', { className: 'aispp-lineage-node-pills' }, pills) : null
      ),
      noteSection,
      externalSection,
      stepStatsRow,
      h(
        'div',
        { className: 'aispp-lineage-node-bottom' },
        h('div', { className: 'aispp-lineage-node-meta' }, ...metaParts),
        h('div', { className: 'aispp-lineage-node-actions' }, actions)
      ),
      briefPreviewPanel
    );

    const childrenContainer =
      children.length > 0
        ? h(
            'div',
            { className: 'aispp-lineage-children' },
            children.map((child) =>
              this.renderTreeNode(
                child,
                renamePrefix,
                searchQuery,
                stepNumberByNodeId,
                matchInfo,
                statsMap,
                onNoteInputMounted
              )
            )
          )
        : null;

    return h(
      'div',
      { className: `aispp-lineage-branch${isRoot ? ' is-root' : ''}` },
      card,
      childrenContainer
    );
  }
}
