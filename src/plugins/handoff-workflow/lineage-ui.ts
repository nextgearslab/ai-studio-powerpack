import type { DisposableTracker } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import { getViewportSize, listenViewportResize } from '../../core/ui/position';
import {
  extractPromptIdFromUrl,
  getChatLineagePosition,
  getLineageChains,
  parsePromptIdInput,
  stripTransferPrefix,
  type ChatLineagePosition,
  type LineageChain,
  type LineageEdge,
  type LineageStore,
  type LineageTreeNode,
} from './lineage';
import type { HandoffHistoryEntry } from './state';

export const PROMPT_BASE_URL = 'https://aistudio.google.com/prompts';

export function buildPromptHref(chatId: string): string {
  return `${PROMPT_BASE_URL}/${encodeURIComponent(chatId)}`;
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
  if (charCount >= 1000) {
    return `${(charCount / 1000).toFixed(1)}K chars`;
  }
  return `${charCount} chars`;
}

export function formatRelativeTime(ts: number, now: number = Date.now()): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.round((now - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return new Date(ts).toLocaleDateString();
  }
}

function getDisplayTitle(rawTitle: string, chatId: string, renamePrefix?: string): string {
  const clean = stripTransferPrefix(rawTitle, renamePrefix);
  return clean || chatId;
}

function createPromptLink(
  chatId: string,
  currentChatId: string | null,
  className: string,
  titleAttr: string,
  onNavigateClose: () => void,
  ...children: Array<Node | string | null | undefined>
): HTMLAnchorElement {
  return h(
    'a',
    {
      href: buildPromptHref(chatId),
      className,
      title: titleAttr,
      onClick: (e: MouseEvent) => {
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
          return;
        }
        onNavigateClose();
        if (currentChatId && chatId === currentChatId) {
          e.preventDefault();
        }
      },
    },
    ...children
  );
}

export interface LineagePopoverCallbacks {
  getStore: () => LineageStore;
  getCurrentChatId: () => string | null;
  getRenamePrefix: () => string;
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
    const el = this.buildPopover(pos, store, chatId);
    this.popoverEl = el;
    this.cb.mountFloatingPanel(POPOVER_PANEL_ID, el);
    this.positionToAnchor();
    this.bindDismissListeners();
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
    const nextEl = this.buildPopover(pos, store, chatId);
    this.popoverEl = nextEl;
    this.cb.mountFloatingPanel(POPOVER_PANEL_ID, nextEl);
    this.positionToAnchor();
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

  private buildPopover(
    pos: ChatLineagePosition,
    store: LineageStore,
    currentChatId: string
  ): HTMLDivElement {
    const renamePrefix = this.cb.getRenamePrefix();
    const closeSelf = () => this.close();

    const chains = getLineageChains(store);
    const matchingChain = chains.find((c) => c.nodeIds.includes(currentChatId));
    const branchSuffix =
      matchingChain && matchingChain.branchCount > 0 ? ` · ⑂ ${matchingChain.branchCount}` : '';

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

    const jumpButtons: HTMLElement[] = [];
    const primaryParent = pos.parents[0] ?? null;
    if (primaryParent) {
      jumpButtons.push(
        createPromptLink(
          primaryParent.id,
          currentChatId,
          'aispp-lineage-jump-btn',
          `Go to previous: ${getDisplayTitle(primaryParent.title, primaryParent.id, renamePrefix)}`,
          closeSelf,
          '← Previous'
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
          '↖ OG Root'
        )
      );
    }

    if (pos.latestDescendant) {
      jumpButtons.push(
        createPromptLink(
          pos.latestDescendant.id,
          currentChatId,
          'aispp-lineage-jump-btn is-accent',
          `Jump to latest: ${getDisplayTitle(pos.latestDescendant.title, pos.latestDescendant.id, renamePrefix)}`,
          closeSelf,
          '↗ Jump to Latest'
        )
      );
    }

    const sections: Array<HTMLElement | null> = [];

    if (jumpButtons.length > 0) {
      sections.push(h('div', { className: 'aispp-lineage-jump-strip' }, jumpButtons));
    }

    if (pos.parents.length > 0) {
      const parentRows = pos.parents.map((parent) => {
        const edge = pos.parentEdges.find((e) => e.fromId === parent.id);
        const displayTitle = getDisplayTitle(parent.title, parent.id, renamePrefix);
        return createPromptLink(
          parent.id,
          currentChatId,
          'aispp-lineage-pop-row',
          displayTitle,
          closeSelf,
          h('span', { className: 'aispp-lineage-pop-row-title' }, displayTitle),
          h(
            'span',
            { className: 'aispp-lineage-pop-row-meta' },
            formatRelativeTime(edge?.createdAt ?? parent.updatedAt)
          )
        );
      });
      sections.push(
        h(
          'div',
          { className: 'aispp-lineage-pop-section' },
          h('div', { className: 'aispp-lineage-pop-section-label' }, 'Came from'),
          h('div', { className: 'aispp-lineage-pop-list' }, parentRows)
        )
      );
    }

    if (pos.children.length > 0) {
      const childRows = pos.children.map((child) => {
        const edge = pos.childEdges.find((e) => e.toId === child.id);
        const displayTitle = getDisplayTitle(child.title, child.id, renamePrefix);
        return createPromptLink(
          child.id,
          currentChatId,
          'aispp-lineage-pop-row',
          displayTitle,
          closeSelf,
          h('span', { className: 'aispp-lineage-pop-row-title' }, displayTitle),
          h(
            'span',
            { className: 'aispp-lineage-pop-row-right' },
            edge?.template
              ? h('span', { className: 'aispp-lineage-mini-tag' }, formatTemplateLabel(edge.template))
              : null,
            h(
              'span',
              { className: 'aispp-lineage-pop-row-meta' },
              formatRelativeTime(edge?.createdAt ?? child.createdAt)
            )
          )
        );
      });
      sections.push(
        h(
          'div',
          { className: 'aispp-lineage-pop-section' },
          h(
            'div',
            { className: 'aispp-lineage-pop-section-label' },
            `Transferred to (${pos.children.length})`
          ),
          h('div', { className: 'aispp-lineage-pop-list' }, childRows)
        )
      );
    }

    return h(
      'div',
      {
        className: 'aispp-lineage-popover',
        role: 'dialog',
        'aria-label': 'Chat Lineage Quick Jump',
      },
      header,
      ...sections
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
    const popW = popRect.width || 320;
    const popH = popRect.height || 180;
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

    const unsubKey = this.cb.timers.addEventListener(document, 'keydown', (e: KeyboardEvent) => {
      if (!this.popoverEl) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const anchor = this.anchorEl;
        this.close();
        anchor?.focus();
      }
    });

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
  }

  private ensureDialog(): void {
    if (this.dialogEl) return;

    const titleId = 'aispp-lineage-map-title';
    this.statsEl = h('span', { className: 'aispp-lineage-stats' }, '0 chains · 0 chats');

    this.searchInputEl = h('input', {
      type: 'search',
      className: 'aispp-input aispp-lineage-search',
      placeholder: 'Filter chains or chats…',
      'aria-label': 'Filter lineage chains and chats',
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
        const clean = stripTransferPrefix(this.cb.getCurrentChatTitle(), this.cb.getRenamePrefix());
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
    const filteredChains = query
      ? allChains.filter((chain) =>
          chain.nodeIds.some((id) => {
            const node = store.nodes[id];
            const title = node ? getDisplayTitle(node.title, id, renamePrefix).toLowerCase() : '';
            return title.includes(query) || id.toLowerCase().includes(query);
          })
        )
      : allChains;

    if (
      filteredChains.length > 0 &&
      !filteredChains.some((c) => c.rootNode.id === this.selectedChainRootId)
    ) {
      this.selectedChainRootId = filteredChains[0].rootNode.id;
    }

    this.renderSidebar(filteredChains, renamePrefix);
    const activeChain =
      filteredChains.find((c) => c.rootNode.id === this.selectedChainRootId) ??
      filteredChains[0] ??
      null;
    this.renderCanvas(activeChain, renamePrefix, query);
  }

  private renderSidebar(chains: LineageChain[], renamePrefix: string): void {
    if (!this.sidebarListEl) return;
    clearChildren(this.sidebarListEl);

    if (chains.length === 0) {
      this.sidebarListEl.appendChild(
        h('div', { className: 'aispp-lineage-no-match' }, 'No matching chains found.')
      );
      return;
    }

    const currentChatId = this.cb.getCurrentChatId();

    for (const chain of chains) {
      const isSelected = chain.rootNode.id === this.selectedChainRootId;
      const hasCurrent = Boolean(currentChatId && chain.nodeIds.includes(currentChatId));
      const rootTitle = getDisplayTitle(chain.rootNode.title, chain.rootNode.id, renamePrefix);

      const item = h(
        'button',
        {
          type: 'button',
          role: 'option',
          'aria-selected': String(isSelected),
          className: `aispp-lineage-chain-item${isSelected ? ' is-selected' : ''}${hasCurrent ? ' has-current' : ''}`,
          onClick: () => {
            this.selectedChainRootId = chain.rootNode.id;
            this.confirmingRootDeleteId = null;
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
          h('span', { className: 'aispp-lineage-chain-title', title: rootTitle }, rootTitle)
        ),
        h(
          'div',
          { className: 'aispp-lineage-chain-meta' },
          h('span', { className: 'aispp-lineage-meta-pill' }, `${chain.totalNodes} chats`),
          chain.branchCount > 0
            ? h(
                'span',
                { className: 'aispp-lineage-meta-pill is-branch' },
                `⑂ ${chain.branchCount} branches`
              )
            : null,
          h(
            'span',
            { className: 'aispp-lineage-chain-time' },
            formatRelativeTime(chain.latestActivity)
          )
        )
      );
      this.sidebarListEl.appendChild(item);
    }
  }

  private renderCanvas(
    chain: LineageChain | null,
    renamePrefix: string,
    searchQuery: string
  ): void {
    if (!this.canvasEl) return;
    clearChildren(this.canvasEl);

    if (!chain) {
      this.canvasEl.appendChild(
        h('div', { className: 'aispp-lineage-no-match' }, 'Select a chain or clear your search filter.')
      );
      return;
    }

    const treeWrap = h('div', { className: 'aispp-lineage-tree' });
    for (const rootTree of chain.roots) {
      treeWrap.appendChild(this.renderTreeNode(rootTree, renamePrefix, searchQuery));
    }
    this.canvasEl.appendChild(treeWrap);
  }

  private findSavedBrief(edge: LineageEdge | null): HandoffHistoryEntry | null {
    if (!edge || !edge.historyId) return null;
    return this.historyCache.find((item) => item.id === edge.historyId) ?? null;
  }

  private renderTreeNode(
    treeNode: LineageTreeNode,
    renamePrefix: string,
    searchQuery: string
  ): HTMLElement {
    const { node, edgeFromParent, children, isRoot, isLatestInChain } = treeNode;
    const currentChatId = this.cb.getCurrentChatId();
    const isCurrent = Boolean(currentChatId && node.id === currentChatId);
    const displayTitle = getDisplayTitle(node.title, node.id, renamePrefix);
    const isMatch =
      Boolean(searchQuery) &&
      (displayTitle.toLowerCase().includes(searchQuery) ||
        node.id.toLowerCase().includes(searchQuery));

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

    const metaParts: Array<HTMLElement | string | null> = [
      h(
        'span',
        { className: 'aispp-lineage-node-date' },
        formatRelativeTime(edgeFromParent?.createdAt ?? node.updatedAt)
      ),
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
      if (sizeStr) {
        metaParts.push(h('span', { className: 'aispp-lineage-node-size' }, sizeStr));
      }
    }

    const savedBrief = this.findSavedBrief(edgeFromParent);
    const isConfirmingRoot = isRoot && this.confirmingRootDeleteId === node.id;

    const actions: HTMLElement[] = [
      createPromptLink(
        node.id,
        currentChatId,
        'aispp-btn aispp-btn-sm aispp-lineage-open-link',
        `Open ${displayTitle}`,
        () => this.close(),
        'Open'
      ),
    ];

    if (savedBrief) {
      actions.push(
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

    const card = h(
      'div',
      {
        className: `aispp-lineage-node-card${isCurrent ? ' is-current' : ''}${isMatch ? ' is-match' : ''}`,
      },
      h(
        'div',
        { className: 'aispp-lineage-node-top' },
        createPromptLink(
          node.id,
          currentChatId,
          'aispp-lineage-node-title',
          displayTitle,
          () => this.close(),
          displayTitle
        ),
        pills.length > 0 ? h('div', { className: 'aispp-lineage-node-pills' }, pills) : null
      ),
      h(
        'div',
        { className: 'aispp-lineage-node-bottom' },
        h('div', { className: 'aispp-lineage-node-meta' }, ...metaParts),
        h('div', { className: 'aispp-lineage-node-actions' }, actions)
      )
    );

    const childrenContainer =
      children.length > 0
        ? h(
            'div',
            { className: 'aispp-lineage-children' },
            children.map((child) => this.renderTreeNode(child, renamePrefix, searchQuery))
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
