import type { AnchorRectLike, DisposableTracker } from '../../core/types';
import { h } from '../../core/ui/dom';
import { getViewportSize, listenViewportResize } from '../../core/ui/position';
import type { PinnedChat } from '../real-links/pins';
import type { ChatStatsMap } from './chat-stats';
import {
  buildHistoryChainPopoverModel,
  type HistoryChainPopoverModel,
  type HistoryRowInput,
} from './history-logic';
import type { LineageStore } from './lineage';
import { isPlainLeftClick } from './lineage-ui';
import type { HandoffHistoryEntry } from './state';

export const UNIFIED_CHAIN_POPOVER_PANEL_ID = 'history-chain-popover';

export interface UnifiedChainPopoverCallbacks {
  getLineageStore: () => LineageStore;
  getChatStats?: () => ChatStatsMap;
  getHistorySync?: () => HandoffHistoryEntry[];
  getHistory?: () => Promise<HandoffHistoryEntry[]>;
  getPins?: () => readonly PinnedChat[];
  getLibraryRows?: () => readonly HistoryRowInput[];
  getCurrentChatId?: () => string | null;
  getRenamePrefix: () => string;
  onOpenLineageMap: (chainRootId?: string) => void;
  onNavigate?: (chatId: string) => void;
  onCopyBrief?: (text: string) => Promise<void> | void;
  onEnsureStatsBackfilled?: () => Promise<boolean>;
  mountFloatingPanel: (id: string, el: HTMLElement) => void;
  unmountFloatingPanel: (id: string) => void;
  timers: DisposableTracker;
}

export interface ToggleChainPopoverOptions {
  /** Any promptId in the target chain (root, middle, or latest). */
  promptId: string;
  /** Optional explicit toggle key (defaults to canonical `chain:<rootId>`). */
  toggleKey?: string;
  /** Live anchor element when available (e.g. `/library` chain pill). */
  anchorEl?: HTMLElement | null;
  /** Static bounding rect when opened via decoupled EventBus (e.g. sidebar pill). */
  anchorRect?: AnchorRectLike | null;
  /** Preferred side relative to anchor ('right' for sidebar, 'bottom' for /library). */
  preferredSide?: 'right' | 'bottom';
  /** Optional callback notified whenever this popover opens or closes. */
  onStateChange?: (open: boolean) => void;
}

/**
 * Pure viewport-clamped positioning helper for the unified Lineage Chain Popover.
 * Supports right-side placement (for sidebar pills) and bottom/top placement (for `/library`).
 */
export function computeChainPopoverPosition(
  anchorRect: AnchorRectLike,
  popSize: { width: number; height: number },
  viewport: { width: number; height: number },
  preferredSide: 'right' | 'bottom' = 'bottom',
  pad = 10
): { left: number; top: number } {
  const popW = popSize.width > 0 ? popSize.width : 350;
  const popH = popSize.height > 0 ? popSize.height : 260;
  const maxLeft = Math.max(pad, viewport.width - popW - pad);
  const maxTop = Math.max(pad, viewport.height - popH - pad);

  if (preferredSide === 'right') {
    let left = anchorRect.right + 8;
    if (left + popW + pad > viewport.width) {
      const leftSide = anchorRect.left - popW - 8;
      left = leftSide >= pad ? leftSide : maxLeft;
    }
    left = Math.max(pad, Math.min(maxLeft, left));

    const idealTop = anchorRect.top - 10;
    const top = Math.max(pad, Math.min(maxTop, idealTop));
    return { left: Math.round(left), top: Math.round(top) };
  }

  let left = anchorRect.left;
  if (left + popW + pad > viewport.width) {
    left = maxLeft;
  }
  left = Math.max(pad, Math.min(maxLeft, left));

  const spaceBelow = viewport.height - anchorRect.bottom - pad;
  const spaceAbove = anchorRect.top - pad;
  const idealTop =
    spaceBelow >= popH + 8 || spaceBelow >= spaceAbove
      ? anchorRect.bottom + 8
      : anchorRect.top - popH - 8;
  const top = Math.max(pad, Math.min(maxTop, idealTop));

  return { left: Math.round(left), top: Math.round(top) };
}

function isPointInsideRect(x: number, y: number, rect: AnchorRectLike): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

/**
 * Unified Lineage Chain Popover rendered in the Shadow DOM fixed floating layer.
 * Shared across `/library` chain pills (preferredSide: 'bottom') and sidebar pinned
 * lineage pills on ANY AI Studio page (preferredSide: 'right').
 */
export class UnifiedChainPopover {
  private readonly cb: UnifiedChainPopoverCallbacks;
  private popoverEl: HTMLDivElement | null = null;
  private anchorEl: HTMLElement | null = null;
  private anchorRect: AnchorRectLike | null = null;
  private preferredSide: 'right' | 'bottom' = 'bottom';
  private activeKey: string | null = null;
  private chainRootId: string | null = null;
  private onStateChange: ((open: boolean) => void) | null = null;
  private unbindDismiss: Array<() => void> = [];
  private copyFeedbackTimerIds: number[] = [];
  private historyCache: HandoffHistoryEntry[] = [];

  constructor(cb: UnifiedChainPopoverCallbacks) {
    this.cb = cb;
  }

  isOpen(): boolean {
    return this.popoverEl !== null;
  }

  getActiveChainRootId(): string | null {
    return this.chainRootId;
  }

  getElement(): HTMLDivElement | null {
    return this.popoverEl;
  }

  toggle(opts: ToggleChainPopoverOptions): boolean {
    if (this.cb.getHistorySync) {
      this.historyCache = this.cb.getHistorySync();
    }

    const model = this.buildModel(opts.promptId);
    if (!model) {
      this.close();
      return false;
    }

    const toggleKey = opts.toggleKey ?? `chain:${model.chainRootId}`;
    if (this.popoverEl && this.activeKey === toggleKey) {
      this.close();
      return false;
    }

    this.close();

    this.anchorEl = opts.anchorEl ?? null;
    this.anchorRect = opts.anchorRect ?? null;
    this.preferredSide = opts.preferredSide ?? 'bottom';
    this.activeKey = toggleKey;
    this.chainRootId = model.chainRootId;
    this.onStateChange = opts.onStateChange ?? null;

    const popover = this.renderPopover(model);
    this.popoverEl = popover;
    this.cb.mountFloatingPanel(UNIFIED_CHAIN_POPOVER_PANEL_ID, popover);
    this.positionPopover();
    this.bindDismiss();
    this.onStateChange?.(true);

    if (this.cb.getHistory) {
      const openedEl = popover;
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

    if (this.cb.onEnsureStatsBackfilled) {
      const openedEl = popover;
      void this.cb.onEnsureStatsBackfilled().then((changed) => {
        if (changed && this.popoverEl === openedEl) {
          this.refresh();
        }
      });
    }

    return true;
  }

  refresh(): void {
    if (!this.popoverEl || !this.chainRootId) return;
    if (this.anchorEl && !this.anchorEl.isConnected) {
      this.close();
      return;
    }
    if (this.cb.getHistorySync) {
      this.historyCache = this.cb.getHistorySync();
    }
    const model = this.buildModel(this.chainRootId);
    if (!model) {
      this.close();
      return;
    }
    this.clearCopyFeedbackTimers();
    const nextEl = this.renderPopover(model);
    this.popoverEl = nextEl;
    this.cb.mountFloatingPanel(UNIFIED_CHAIN_POPOVER_PANEL_ID, nextEl);
    this.positionPopover();
  }

  close(): void {
    this.clearCopyFeedbackTimers();
    for (const unbind of this.unbindDismiss) {
      unbind();
    }
    this.unbindDismiss = [];
    const prevStateCb = this.onStateChange;
    this.onStateChange = null;
    if (this.popoverEl) {
      this.cb.unmountFloatingPanel(UNIFIED_CHAIN_POPOVER_PANEL_ID);
      this.popoverEl = null;
    }
    this.anchorEl = null;
    this.anchorRect = null;
    this.activeKey = null;
    this.chainRootId = null;
    prevStateCb?.(false);
  }

  private buildModel(promptOrRootId: string): HistoryChainPopoverModel | null {
    return buildHistoryChainPopoverModel({
      chainRootId: promptOrRootId,
      lineage: this.cb.getLineageStore(),
      chatStats: this.cb.getChatStats?.() ?? {},
      history: this.historyCache,
      pins: this.cb.getPins?.() ?? [],
      rows: this.cb.getLibraryRows?.() ?? [],
      renamePrefix: this.cb.getRenamePrefix(),
    });
  }

  private navigateToPrompt(promptId: string, href: string): void {
    if (this.cb.onNavigate) {
      this.cb.onNavigate(promptId);
      return;
    }
    try {
      location.assign(href);
    } catch {
      // ignore in restricted environments
    }
  }

  private renderPopover(model: HistoryChainPopoverModel): HTMLDivElement {
    const isBranched = model.branchCount > 0;
    const currentChatId = this.cb.getCurrentChatId?.() ?? null;

    const summaryStrip =
      model.summaryChips.length > 0
        ? h(
            'div',
            {
              className: 'aispp-ho-pop-summary',
              role: 'region',
              'aria-label': 'Chain telemetry summary',
            },
            model.summaryChips.map((chip) =>
              h(
                'span',
                {
                  className: `aispp-lineage-stat-chip${chip.kind === 'cost' ? ' is-cost' : ''}`,
                  title: chip.tooltip,
                },
                chip.label
              )
            )
          )
        : null;

    const timelineItems = model.steps.map((step) => {
      const isCurrent = Boolean(currentChatId && step.promptId === currentChatId);
      const rolePills: HTMLElement[] = [];
      if (step.isRoot) {
        rolePills.push(h('span', { className: 'aispp-lineage-pill is-og is-micro' }, 'OG'));
      }
      if (isCurrent) {
        rolePills.push(
          h('span', { className: 'aispp-lineage-pill is-here is-micro' }, 'You are here')
        );
      }
      if (step.isLatest) {
        rolePills.push(h('span', { className: 'aispp-lineage-pill is-latest is-micro' }, 'Latest'));
      }
      if (step.isTransferred) {
        rolePills.push(
          h('span', { className: 'aispp-lineage-pill is-transferred is-micro' }, 'Transferred')
        );
      }

      let copyBtn: HTMLButtonElement | null = null;
      if (step.briefText) {
        const briefToCopy = step.briefText;
        const copyTitle = step.briefSizeLabel
          ? `Copy handoff brief (${step.briefSizeLabel})`
          : 'Copy handoff brief';
        let resetTimerId = -1;
        const btn = h(
          'button',
          {
            type: 'button',
            className: 'aispp-lineage-tl-copy',
            title: copyTitle,
            'aria-label': `Copy handoff brief for step #${step.stepNumber}`,
            onClick: (e: MouseEvent) => {
              e.preventDefault();
              e.stopPropagation();
              void this.cb.onCopyBrief?.(briefToCopy);
              btn.textContent = 'Copied';
              btn.classList.add('is-copied');
              if (resetTimerId !== -1) {
                this.cb.timers.clearTimeout(resetTimerId);
              }
              resetTimerId = this.cb.timers.setTimeout(() => {
                resetTimerId = -1;
                if (btn.isConnected) {
                  btn.textContent = 'Copy';
                  btn.classList.remove('is-copied');
                }
              }, 1500);
              this.copyFeedbackTimerIds.push(resetTimerId);
            },
          },
          'Copy'
        );
        copyBtn = btn;
      }

      const linkEl = h(
        'a',
        {
          href: step.href,
          rel: 'noopener',
          className: 'aispp-lineage-tl-link',
          title: step.rawTitle,
          onClick: (e: MouseEvent) => {
            if (!isPlainLeftClick(e)) {
              return;
            }
            e.preventDefault();
            this.close();
            if (isCurrent) return;
            this.navigateToPrompt(step.promptId, step.href);
          },
        },
        step.displayTitle
      );

      const hasMeta = Boolean(step.statsSummary) || Boolean(step.relativeTime);
      const indentPx = isBranched ? Math.min(3, Math.max(0, step.depth - 1)) * 10 : 0;
      const itemClasses = [
        'aispp-lineage-tl-item',
        step.isLatest ? 'is-latest' : '',
        isCurrent ? 'is-current' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const dotClasses = [
        'aispp-lineage-tl-dot',
        isCurrent ? 'is-current' : step.isLatest ? 'is-latest' : '',
      ]
        .filter(Boolean)
        .join(' ');

      return h(
        'div',
        {
          className: itemClasses,
          role: 'listitem',
          dataset: { promptId: step.promptId },
          style: indentPx > 0 ? { paddingLeft: `${indentPx}px` } : undefined,
        },
        h(
          'div',
          { className: 'aispp-lineage-tl-rail', 'aria-hidden': 'true' },
          h('span', { className: dotClasses })
        ),
        h(
          'div',
          { className: 'aispp-lineage-tl-content' },
          h(
            'div',
            { className: 'aispp-lineage-tl-top' },
            h('span', { className: 'aispp-lineage-step-badge is-mini' }, `#${step.stepNumber}`),
            step.isPinned
              ? h(
                  'span',
                  {
                    className: 'aispp-ho-pop-pin',
                    title: 'Pinned chat',
                    'aria-label': 'Pinned chat',
                  },
                  '📌'
                )
              : null,
            linkEl,
            copyBtn ? h('span', { className: 'aispp-lineage-tl-right' }, copyBtn) : null
          ),
          rolePills.length > 0
            ? h('div', { className: 'aispp-lineage-tl-pills' }, rolePills)
            : null,
          hasMeta
            ? h(
                'div',
                { className: 'aispp-ho-pop-step-meta' },
                step.statsSummary
                  ? h(
                      'span',
                      { className: 'aispp-lineage-tl-stats', title: step.statsTooltip },
                      step.statsSummary
                    )
                  : null,
                step.statsSummary && step.relativeTime
                  ? h('span', { className: 'aispp-ho-pop-meta-sep', 'aria-hidden': 'true' }, '·')
                  : null,
                step.relativeTime
                  ? h(
                      'span',
                      { className: 'aispp-lineage-pop-row-meta', title: step.timeTooltip },
                      step.relativeTime
                    )
                  : null
              )
            : null,
          step.note
            ? h(
                'div',
                { className: 'aispp-lineage-tl-note', title: step.note },
                `📝 ${step.note}`
              )
            : null
        )
      );
    });

    return h(
      'div',
      {
        className: 'aispp-ho-popover',
        role: 'dialog',
        'aria-label': `Lineage chain for ${model.headerTitle}`,
      },
      h(
        'div',
        { className: 'aispp-ho-pop-head' },
        h(
          'div',
          { className: 'aispp-ho-pop-head-main' },
          h(
            'div',
            { className: 'aispp-ho-pop-head-copy' },
            h(
              'span',
              { className: 'aispp-ho-pop-title', title: model.headerTitle },
              model.headerTitle
            ),
            h('span', { className: 'aispp-lineage-step-chip' }, model.countBadgeText)
          ),
          model.ogSubtitle
            ? h(
                'div',
                { className: 'aispp-ho-pop-subtitle', title: model.ogSubtitle },
                model.ogSubtitle
              )
            : null
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-icon-btn',
            'aria-label': 'Close chain popover',
            onClick: () => this.close(),
          },
          '✕'
        )
      ),
      summaryStrip,
      h(
        'div',
        {
          className: 'aispp-lineage-timeline aispp-ho-pop-timeline',
          role: 'list',
          'aria-label': 'Chain timeline',
        },
        timelineItems
      ),
      h(
        'div',
        { className: 'aispp-ho-pop-foot' },
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-btn aispp-btn-sm',
            onClick: () => {
              const rootId = model.chainRootId;
              this.close();
              this.cb.onOpenLineageMap(rootId);
            },
          },
          '🗺 Open in Map'
        )
      )
    );
  }

  private clearCopyFeedbackTimers(): void {
    for (const id of this.copyFeedbackTimerIds) {
      this.cb.timers.clearTimeout(id);
    }
    this.copyFeedbackTimerIds = [];
  }

  private getEffectiveAnchorRect(): AnchorRectLike | null {
    if (this.anchorEl) {
      if (!this.anchorEl.isConnected) return null;
      const r = this.anchorEl.getBoundingClientRect();
      return {
        top: r.top,
        left: r.left,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      };
    }
    return this.anchorRect;
  }

  private positionPopover(): void {
    if (!this.popoverEl) return;
    const anchor = this.getEffectiveAnchorRect();
    if (!anchor) {
      this.close();
      return;
    }

    const popRect = this.popoverEl.getBoundingClientRect();
    const viewport = getViewportSize();
    const pos = computeChainPopoverPosition(
      anchor,
      { width: popRect.width || 350, height: popRect.height || 260 },
      viewport,
      this.preferredSide
    );

    this.popoverEl.style.left = `${pos.left}px`;
    this.popoverEl.style.top = `${pos.top}px`;
  }

  private bindDismiss(): void {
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
        // When opened via decoupled anchorRect (e.g. sidebar pill), ignore pointerdown
        // directly on the same anchor rect so the click handler cleanly toggles it closed.
        if (
          !this.anchorEl &&
          this.anchorRect &&
          isPointInsideRect(e.clientX, e.clientY, this.anchorRect)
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
      this.positionPopover();
    }, this.cb.timers);

    this.unbindDismiss = [unsubPointer, unsubKey, unsubResize];
  }
}
