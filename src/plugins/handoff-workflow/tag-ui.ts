import type { AnchorRectLike, DisposableTracker } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import { getViewportSize, listenViewportResize } from '../../core/ui/position';
import {
  MAX_TAG_NAME_LENGTH,
  getNextTagColor,
  getTagAssignmentState,
  getTagColorSpec,
  normalizeTagName,
  pickNextUnusedTagColor,
  type ChatTag,
  type ChatTagsStore,
  type TagColorId,
  type TagEntityCounts,
  type TagFilter,
} from './tags';

export const TAG_FILTER_POPOVER_PANEL_ID = 'tags-filter-popover';
export const ROW_TAG_POPOVER_PANEL_ID = 'row-tag-assign-popover';
export const CURRENT_CHAT_TAG_DIALOG_ID = 'chat-tags-dialog';

/**
 * Pure zoom-safe viewport-clamped popover positioner anchored to a trigger rect.
 * Keeps popovers strictly inside `[pad, viewport - size - pad]`.
 */
export function computeTagPopoverPosition(
  anchorRect: AnchorRectLike,
  popSize: { width: number; height: number },
  viewport: { width: number; height: number },
  align: 'left' | 'right' = 'left',
  pad = 10
): { left: number; top: number } {
  const popW = popSize.width > 0 ? popSize.width : 264;
  const popH = popSize.height > 0 ? popSize.height : 260;
  const maxLeft = Math.max(pad, viewport.width - popW - pad);
  const maxTop = Math.max(pad, viewport.height - popH - pad);

  const idealLeft = align === 'right' ? anchorRect.right - popW : anchorRect.left;
  const left = Math.max(pad, Math.min(maxLeft, idealLeft));

  const spaceBelow = viewport.height - anchorRect.bottom - pad;
  const spaceAbove = anchorRect.top - pad;
  const idealTop =
    spaceBelow >= popH + 6 || spaceBelow >= spaceAbove
      ? anchorRect.bottom + 6
      : anchorRect.top - popH - 6;
  const top = Math.max(pad, Math.min(maxTop, idealTop));

  return { left: Math.round(left), top: Math.round(top) };
}

function positionElementNearAnchor(
  el: HTMLElement,
  anchorEl: HTMLElement | null,
  fallbackRect: AnchorRectLike | null,
  align: 'left' | 'right',
  fallbackSize: { width: number; height: number }
): void {
  const rect =
    anchorEl && anchorEl.isConnected && typeof anchorEl.getBoundingClientRect === 'function'
      ? anchorEl.getBoundingClientRect()
      : fallbackRect;
  if (!rect) return;
  const viewport = getViewportSize();
  const measuredW = el.offsetWidth || fallbackSize.width;
  const measuredH = el.offsetHeight || fallbackSize.height;
  const pos = computeTagPopoverPosition(
    rect,
    { width: measuredW, height: measuredH },
    viewport,
    align
  );
  el.style.left = `${pos.left}px`;
  el.style.top = `${pos.top}px`;
}

function bindOutsideAndEscDismiss(
  timers: DisposableTracker,
  getPopoverEl: () => HTMLElement | null,
  getAnchorEl: () => HTMLElement | null,
  onClose: () => void,
  onReposition: () => void,
  shouldIgnoreEsc?: () => boolean
): Array<() => void> {
  const onPointerDown = (e: Event): void => {
    const pop = getPopoverEl();
    if (!pop) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const target = e.target as Node | null;
    if (path.includes(pop) || (target && pop.contains(target))) return;
    const anchor = getAnchorEl();
    if (anchor && (path.includes(anchor) || (target && anchor.contains(target)))) return;
    onClose();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (shouldIgnoreEsc?.()) return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };

  const onScroll = (): void => {
    onReposition();
  };

  const unbindResize = listenViewportResize(onReposition, timers);
  return [
    timers.addEventListener(document, 'pointerdown', onPointerDown, true),
    timers.addEventListener(window, 'keydown', onKeyDown, true),
    timers.addEventListener(window, 'scroll', onScroll, true),
    unbindResize,
  ];
}

export interface TagFilterPopoverCallbacks {
  getTagsStore: () => ChatTagsStore;
  getTagFilter: () => TagFilter;
  getTagCounts: () => TagEntityCounts;
  onSelectFilter: (filter: TagFilter) => void;
  onCreateTag: (name: string) => Promise<{ ok: boolean; error?: string }>;
  onRenameTag: (id: string, name: string) => Promise<{ ok: boolean; error?: string }>;
  onCycleTagColor: (id: string, nextColor: TagColorId) => Promise<void>;
  onDeleteTag: (id: string) => Promise<void>;
  mountFloatingPanel: (id: string, el: HTMLElement) => void;
  unmountFloatingPanel: (id: string) => void;
  timers: DisposableTracker;
}

/**
 * `/library` toolbar `Tags ▾` dropdown popover rendered in the Shadow DOM floating layer.
 * Supports filtering (All / Untagged / Tag), cycling tag colors, inline rename, two-click delete,
 * and quick tag creation.
 */
export class TagFilterPopover {
  private readonly cb: TagFilterPopoverCallbacks;
  private popoverEl: HTMLDivElement | null = null;
  private anchorEl: HTMLElement | null = null;
  private anchorRect: AnchorRectLike | null = null;
  private unbindDismiss: Array<() => void> = [];
  private editingTagId: string | null = null;
  private confirmDeleteTagId: string | null = null;
  private errorMsg = '';
  private createDraft = '';
  private onStateChange: ((open: boolean) => void) | null = null;

  constructor(cb: TagFilterPopoverCallbacks) {
    this.cb = cb;
  }

  isOpen(): boolean {
    return this.popoverEl !== null;
  }

  toggle(anchorEl: HTMLElement, onStateChange?: (open: boolean) => void): boolean {
    if (this.popoverEl) {
      this.close();
      return false;
    }
    this.anchorEl = anchorEl;
    this.anchorRect = anchorEl.getBoundingClientRect();
    this.onStateChange = onStateChange ?? null;
    this.editingTagId = null;
    this.confirmDeleteTagId = null;
    this.errorMsg = '';
    this.createDraft = '';

    this.mountAndRender();
    this.unbindDismiss = bindOutsideAndEscDismiss(
      this.cb.timers,
      () => this.popoverEl,
      () => this.anchorEl,
      () => this.close(),
      () => this.reposition(),
      () => this.editingTagId !== null
    );
    this.onStateChange?.(true);
    return true;
  }

  refresh(): void {
    if (!this.popoverEl) return;
    if (this.anchorEl && !this.anchorEl.isConnected) {
      this.close();
      return;
    }
    this.mountAndRender();
  }

  close(): void {
    for (const unbind of this.unbindDismiss) unbind();
    this.unbindDismiss = [];
    const prevCb = this.onStateChange;
    this.onStateChange = null;
    if (this.popoverEl) {
      this.cb.unmountFloatingPanel(TAG_FILTER_POPOVER_PANEL_ID);
      this.popoverEl = null;
    }
    this.anchorEl = null;
    this.anchorRect = null;
    this.editingTagId = null;
    this.confirmDeleteTagId = null;
    this.errorMsg = '';
    this.createDraft = '';
    prevCb?.(false);
  }

  private reposition(): void {
    if (!this.popoverEl) return;
    positionElementNearAnchor(this.popoverEl, this.anchorEl, this.anchorRect, 'right', {
      width: 276,
      height: 300,
    });
  }

  private mountAndRender(focusCreateInput = false): void {
    const store = this.cb.getTagsStore();
    const filter = this.cb.getTagFilter();
    const counts = this.cb.getTagCounts();

    const listItems: HTMLElement[] = [];

    // Built-in filter rows: All chats & Untagged
    const isAll = filter === null;
    listItems.push(
      h(
        'button',
        {
          type: 'button',
          className: `aispp-tag-pop-option${isAll ? ' is-selected' : ''}`,
          role: 'menuitemradio',
          'aria-checked': String(isAll),
          onClick: () => {
            this.cb.onSelectFilter(null);
            this.close();
          },
        },
        h('span', { className: 'aispp-tag-pop-check', 'aria-hidden': 'true' }, isAll ? '✓' : ''),
        h('span', { className: 'aispp-tag-pop-name' }, 'All chats'),
        h('span', { className: 'aispp-tag-pop-count' }, String(counts.total))
      )
    );

    const isUntagged = filter?.mode === 'untagged';
    listItems.push(
      h(
        'button',
        {
          type: 'button',
          className: `aispp-tag-pop-option${isUntagged ? ' is-selected' : ''}`,
          role: 'menuitemradio',
          'aria-checked': String(isUntagged),
          onClick: () => {
            this.cb.onSelectFilter({ mode: 'untagged' });
            this.close();
          },
        },
        h(
          'span',
          { className: 'aispp-tag-pop-check', 'aria-hidden': 'true' },
          isUntagged ? '✓' : ''
        ),
        h('span', { className: 'aispp-tag-pop-name' }, 'Untagged'),
        h('span', { className: 'aispp-tag-pop-count' }, String(counts.untagged))
      )
    );

    const tagRows: HTMLElement[] = [];
    if (store.tags.length === 0) {
      tagRows.push(
        h('div', { className: 'aispp-tag-pop-empty' }, 'No tags yet — create one below.')
      );
    } else {
      for (const tag of store.tags) {
        tagRows.push(this.buildFilterTagRow(tag, filter, counts.byTagId[tag.id] ?? 0));
      }
    }

    const createInput = h('input', {
      type: 'text',
      className: 'aispp-tag-pop-input',
      placeholder: '+ New tag…',
      maxLength: MAX_TAG_NAME_LENGTH,
      value: this.createDraft,
      'aria-label': 'Create new tag',
      onInput: (e: Event) => {
        this.createDraft = (e.target as HTMLInputElement).value;
        if (this.errorMsg) {
          this.errorMsg = '';
          this.updateErrorBanner();
        }
      },
      onKeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          void this.submitCreate();
        }
      },
    });

    const addBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-tag-pop-add-btn',
        title: 'Create tag',
        'aria-label': 'Create tag',
        onClick: () => {
          void this.submitCreate();
        },
      },
      '+'
    );

    const errorBanner = h(
      'div',
      {
        className: 'aispp-tag-pop-error',
        role: 'alert',
        hidden: !this.errorMsg,
      },
      this.errorMsg
    );

    const pop = h(
      'div',
      {
        className: 'aispp-tag-popover',
        role: 'dialog',
        'aria-label': 'Filter and manage chat tags',
        dataset: { tagPopover: 'filter' },
      },
      h('div', { className: 'aispp-tag-pop-section' }, ...listItems),
      h('div', { className: 'aispp-tag-pop-divider', role: 'separator' }),
      h('div', { className: 'aispp-tag-pop-list' }, ...tagRows),
      errorBanner,
      h('div', { className: 'aispp-tag-pop-create' }, createInput, addBtn)
    );

    this.popoverEl = pop;
    this.cb.mountFloatingPanel(TAG_FILTER_POPOVER_PANEL_ID, pop);
    this.reposition();

    if (this.editingTagId) {
      const editInput = pop.querySelector<HTMLInputElement>('.aispp-tag-pop-rename-input');
      if (editInput) {
        editInput.focus();
        editInput.select();
      }
    } else if (focusCreateInput) {
      createInput.focus();
    }
  }

  private updateErrorBanner(): void {
    const el = this.popoverEl?.querySelector<HTMLElement>('.aispp-tag-pop-error');
    if (!el) return;
    el.textContent = this.errorMsg;
    el.hidden = !this.errorMsg;
  }

  private buildFilterTagRow(tag: ChatTag, filter: TagFilter, count: number): HTMLElement {
    const isSelected = filter?.mode === 'tag' && filter.tagId === tag.id;
    const isEditing = this.editingTagId === tag.id;
    const isConfirmDelete = this.confirmDeleteTagId === tag.id;
    const colorSpec = getTagColorSpec(tag.color);

    const colorDotBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-tag-pop-dot-btn',
        title: `Color: ${colorSpec.label} (click to cycle)`,
        'aria-label': `Cycle color for ${tag.name}`,
        onClick: (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          this.confirmDeleteTagId = null;
          const nextColor = getNextTagColor(tag.color);
          void this.cb.onCycleTagColor(tag.id, nextColor).then(() => this.refresh());
        },
      },
      h('span', {
        className: 'aispp-tag-pop-dot',
        style: { backgroundColor: colorSpec.dot },
      })
    );

    if (isEditing) {
      let draftName = tag.name;
      const saveRename = async () => {
        const res = await this.cb.onRenameTag(tag.id, draftName);
        if (!res.ok) {
          this.errorMsg = res.error ?? 'Could not rename tag.';
          this.updateErrorBanner();
          return;
        }
        this.editingTagId = null;
        this.errorMsg = '';
        this.refresh();
      };

      const renameInput = h('input', {
        type: 'text',
        className: 'aispp-tag-pop-rename-input',
        value: tag.name,
        maxLength: MAX_TAG_NAME_LENGTH,
        'aria-label': `Rename tag ${tag.name}`,
        onInput: (e: Event) => {
          draftName = (e.target as HTMLInputElement).value;
        },
        onKeydown: (e: KeyboardEvent) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            void saveRename();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            this.editingTagId = null;
            this.errorMsg = '';
            this.refresh();
          }
        },
      });

      const saveBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-tag-pop-icon-btn is-accent',
          title: 'Save rename',
          'aria-label': 'Save rename',
          onClick: (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            void saveRename();
          },
        },
        '✓'
      );

      const cancelBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-tag-pop-icon-btn',
          title: 'Cancel rename',
          'aria-label': 'Cancel rename',
          onClick: (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            this.editingTagId = null;
            this.errorMsg = '';
            this.refresh();
          },
        },
        '×'
      );

      return h(
        'div',
        { className: 'aispp-tag-pop-row is-editing', dataset: { tagId: tag.id } },
        colorDotBtn,
        renameInput,
        saveBtn,
        cancelBtn
      );
    }

    const selectBtn = h(
      'button',
      {
        type: 'button',
        className: `aispp-tag-pop-select${isSelected ? ' is-selected' : ''}`,
        role: 'menuitemradio',
        'aria-checked': String(isSelected),
        onClick: () => {
          this.cb.onSelectFilter({ mode: 'tag', tagId: tag.id });
          this.close();
        },
      },
      h('span', { className: 'aispp-tag-pop-check', 'aria-hidden': 'true' }, isSelected ? '✓' : ''),
      h('span', { className: 'aispp-tag-pop-name' }, tag.name),
      h('span', { className: 'aispp-tag-pop-count' }, String(count))
    );

    const renameBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-tag-pop-icon-btn',
        title: `Rename ${tag.name}`,
        'aria-label': `Rename ${tag.name}`,
        onClick: (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          this.confirmDeleteTagId = null;
          this.errorMsg = '';
          this.editingTagId = tag.id;
          this.refresh();
        },
      },
      '✎'
    );

    const deleteBtn = h(
      'button',
      {
        type: 'button',
        className: `aispp-tag-pop-icon-btn${isConfirmDelete ? ' is-danger-confirm' : ' is-danger'}`,
        title: isConfirmDelete ? `Confirm delete ${tag.name}` : `Delete ${tag.name}`,
        'aria-label': isConfirmDelete ? `Confirm delete ${tag.name}` : `Delete ${tag.name}`,
        onClick: (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          if (isConfirmDelete) {
            this.confirmDeleteTagId = null;
            this.errorMsg = '';
            void this.cb.onDeleteTag(tag.id).then(() => this.refresh());
          } else {
            this.editingTagId = null;
            this.confirmDeleteTagId = tag.id;
            this.refresh();
          }
        },
      },
      isConfirmDelete ? 'Delete?' : '×'
    );

    return h(
      'div',
      {
        className: `aispp-tag-pop-row${isSelected ? ' is-selected' : ''}`,
        dataset: { tagId: tag.id },
      },
      colorDotBtn,
      selectBtn,
      h('span', { className: 'aispp-tag-pop-actions' }, renameBtn, deleteBtn)
    );
  }

  private async submitCreate(): Promise<void> {
    const clean = normalizeTagName(this.createDraft);
    if (!clean) {
      this.errorMsg = 'Enter a tag name.';
      this.updateErrorBanner();
      return;
    }
    const res = await this.cb.onCreateTag(clean);
    if (!res.ok) {
      this.errorMsg = res.error ?? 'Could not create tag.';
      this.updateErrorBanner();
      return;
    }
    this.createDraft = '';
    this.errorMsg = '';
    this.mountAndRender(true);
  }
}

export interface TagAssignTarget {
  toggleKey: string;
  memberIds: string[];
  isChain: boolean;
  title?: string;
}

export interface RowTagAssignPopoverCallbacks {
  getTagsStore: () => ChatTagsStore;
  onToggleTag: (memberIds: readonly string[], tagId: string) => Promise<void>;
  onCreateAndAssign: (
    memberIds: readonly string[],
    name: string
  ) => Promise<{ ok: boolean; error?: string }>;
  mountFloatingPanel: (id: string, el: HTMLElement) => void;
  unmountFloatingPanel: (id: string) => void;
  timers: DisposableTracker;
}

/**
 * Lightweight anchored popover for tagging a single `/library` row or grouped chain row.
 */
export class RowTagAssignPopover {
  private readonly cb: RowTagAssignPopoverCallbacks;
  private popoverEl: HTMLDivElement | null = null;
  private anchorEl: HTMLElement | null = null;
  private anchorRect: AnchorRectLike | null = null;
  private target: TagAssignTarget | null = null;
  private query = '';
  private errorMsg = '';
  private unbindDismiss: Array<() => void> = [];
  private onStateChange: ((openKey: string | null) => void) | null = null;

  constructor(cb: RowTagAssignPopoverCallbacks) {
    this.cb = cb;
  }

  isOpen(): boolean {
    return this.popoverEl !== null;
  }

  getActiveKey(): string | null {
    return this.target?.toggleKey ?? null;
  }

  toggle(
    anchorEl: HTMLElement,
    target: TagAssignTarget,
    onStateChange?: (openKey: string | null) => void
  ): boolean {
    if (this.popoverEl && this.target?.toggleKey === target.toggleKey) {
      this.close();
      return false;
    }
    this.close();

    this.anchorEl = anchorEl;
    this.anchorRect = anchorEl.getBoundingClientRect();
    this.target = target;
    this.query = '';
    this.errorMsg = '';
    this.onStateChange = onStateChange ?? null;

    this.renderAndMount(true);
    this.unbindDismiss = bindOutsideAndEscDismiss(
      this.cb.timers,
      () => this.popoverEl,
      () => this.anchorEl,
      () => this.close(),
      () => this.reposition()
    );
    this.onStateChange?.(target.toggleKey);
    return true;
  }

  refresh(): void {
    if (!this.popoverEl || !this.target) return;
    if (this.anchorEl && !this.anchorEl.isConnected) {
      this.close();
      return;
    }
    this.renderAndMount(false);
  }

  close(): void {
    for (const unbind of this.unbindDismiss) unbind();
    this.unbindDismiss = [];
    const prevCb = this.onStateChange;
    this.onStateChange = null;
    if (this.popoverEl) {
      this.cb.unmountFloatingPanel(ROW_TAG_POPOVER_PANEL_ID);
      this.popoverEl = null;
    }
    this.anchorEl = null;
    this.anchorRect = null;
    this.target = null;
    this.query = '';
    this.errorMsg = '';
    prevCb?.(null);
  }

  private reposition(): void {
    if (!this.popoverEl) return;
    positionElementNearAnchor(this.popoverEl, this.anchorEl, this.anchorRect, 'right', {
      width: 256,
      height: 270,
    });
  }

  private renderAndMount(focusInput: boolean): void {
    const target = this.target;
    if (!target) return;

    const listEl = h('div', { className: 'aispp-tag-pop-list' });
    const errorEl = h(
      'div',
      { className: 'aispp-tag-pop-error', role: 'alert', hidden: !this.errorMsg },
      this.errorMsg
    );

    const searchInput = h('input', {
      type: 'text',
      className: 'aispp-tag-pop-input',
      placeholder: 'Create or filter tags…',
      maxLength: MAX_TAG_NAME_LENGTH,
      value: this.query,
      'aria-label': 'Create or filter tags',
      onInput: (e: Event) => {
        this.query = (e.target as HTMLInputElement).value;
        this.errorMsg = '';
        errorEl.hidden = true;
        this.renderChecklistInto(listEl, target, errorEl, searchInput);
        this.reposition();
      },
      onKeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          void this.handleInputEnter(target, listEl, errorEl, searchInput);
        }
      },
    });

    this.renderChecklistInto(listEl, target, errorEl, searchInput);

    const headerChildren: HTMLElement[] = [
      h('span', { className: 'aispp-tag-pop-title' }, 'Tags'),
    ];
    if (target.isChain && target.memberIds.length > 1) {
      headerChildren.push(
        h(
          'span',
          { className: 'aispp-tag-pop-caption' },
          `Applies to ${target.memberIds.length} chats in chain`
        )
      );
    }

    const pop = h(
      'div',
      {
        className: 'aispp-tag-popover is-assign',
        role: 'dialog',
        'aria-label': 'Assign tags to chat',
        dataset: { tagPopover: 'assign' },
      },
      h('div', { className: 'aispp-tag-pop-head' }, ...headerChildren),
      h('div', { className: 'aispp-tag-pop-search-wrap' }, searchInput),
      errorEl,
      listEl
    );

    this.popoverEl = pop;
    this.cb.mountFloatingPanel(ROW_TAG_POPOVER_PANEL_ID, pop);
    this.reposition();

    if (focusInput) {
      searchInput.focus();
    }
  }

  private renderChecklistInto(
    listEl: HTMLElement,
    target: TagAssignTarget,
    errorEl: HTMLElement,
    searchInput: HTMLInputElement
  ): void {
    clearChildren(listEl);
    const store = this.cb.getTagsStore();
    const cleanQuery = normalizeTagName(this.query);
    const qLower = cleanQuery.toLowerCase();

    const filtered = qLower
      ? store.tags.filter((t) => t.name.toLowerCase().includes(qLower))
      : store.tags;

    const exactExists =
      qLower.length > 0 && store.tags.some((t) => t.name.toLowerCase() === qLower);

    if (cleanQuery && !exactExists) {
      const previewColor = getTagColorSpec(pickNextUnusedTagColor(store.tags));
      listEl.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-tag-pop-create-opt',
            onClick: () => {
              void this.createAndAssign(target, cleanQuery, listEl, errorEl, searchInput);
            },
          },
          h('span', {
            className: 'aispp-tag-pop-dot',
            style: { backgroundColor: previewColor.dot },
          }),
          h('span', {}, `+ Create "${cleanQuery}"`)
        )
      );
    }

    if (filtered.length === 0 && !cleanQuery) {
      listEl.appendChild(
        h('div', { className: 'aispp-tag-pop-empty' }, 'Type a name above and press Enter.')
      );
      return;
    }

    for (const tag of filtered) {
      const state = getTagAssignmentState(store, target.memberIds, tag.id);
      const colorSpec = getTagColorSpec(tag.color);
      const mark = state === 'all' ? '✓' : state === 'some' ? '–' : '';
      listEl.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: `aispp-tag-pop-option${state !== 'none' ? ' is-selected' : ''}`,
            role: 'menuitemcheckbox',
            'aria-checked': state === 'all' ? 'true' : state === 'some' ? 'mixed' : 'false',
            dataset: { tagId: tag.id },
            onClick: () => {
              void this.cb.onToggleTag(target.memberIds, tag.id).then(() => {
                if (this.popoverEl) {
                  this.renderChecklistInto(listEl, target, errorEl, searchInput);
                }
              });
            },
          },
          h(
            'span',
            {
              className: `aispp-tag-pop-box${state === 'all' ? ' is-checked' : state === 'some' ? ' is-mixed' : ''}`,
              'aria-hidden': 'true',
            },
            mark
          ),
          h('span', {
            className: 'aispp-tag-pop-dot',
            style: { backgroundColor: colorSpec.dot },
          }),
          h('span', { className: 'aispp-tag-pop-name' }, tag.name)
        )
      );
    }
  }

  private async handleInputEnter(
    target: TagAssignTarget,
    listEl: HTMLElement,
    errorEl: HTMLElement,
    searchInput: HTMLInputElement
  ): Promise<void> {
    const clean = normalizeTagName(this.query);
    if (!clean) return;

    const store = this.cb.getTagsStore();
    const existing = store.tags.find((t) => t.name.toLowerCase() === clean.toLowerCase());
    if (existing) {
      await this.cb.onToggleTag(target.memberIds, existing.id);
      this.query = '';
      searchInput.value = '';
      this.renderChecklistInto(listEl, target, errorEl, searchInput);
      return;
    }

    await this.createAndAssign(target, clean, listEl, errorEl, searchInput);
  }

  private async createAndAssign(
    target: TagAssignTarget,
    name: string,
    listEl: HTMLElement,
    errorEl: HTMLElement,
    searchInput: HTMLInputElement
  ): Promise<void> {
    const res = await this.cb.onCreateAndAssign(target.memberIds, name);
    if (!res.ok) {
      this.errorMsg = res.error ?? 'Could not create tag.';
      errorEl.textContent = this.errorMsg;
      errorEl.hidden = false;
      return;
    }
    this.query = '';
    this.errorMsg = '';
    searchInput.value = '';
    errorEl.hidden = true;
    this.renderChecklistInto(listEl, target, errorEl, searchInput);
    this.reposition();
  }
}

export interface CurrentChatTagDialogCallbacks {
  getTagsStore: () => ChatTagsStore;
  getCurrentChatInfo: () => { promptId: string | null; title: string };
  onToggleTag: (promptId: string, tagId: string) => Promise<void>;
  onCreateAndAssign: (
    promptId: string,
    name: string
  ) => Promise<{ ok: boolean; error?: string }>;
  mountDialog: (id: string, dlg: HTMLDialogElement) => void;
  unmountDialog: (id: string) => void;
}

/**
 * Centered lightweight `<dialog>` for tagging the active chat from the `⋮` Quick Menu or `Alt+K`.
 */
export class CurrentChatTagDialog {
  private readonly cb: CurrentChatTagDialogCallbacks;
  private dialogEl: HTMLDialogElement | null = null;
  private bodyEl: HTMLDivElement | null = null;
  private titleSubEl: HTMLDivElement | null = null;
  private activePromptId: string | null = null;
  private query = '';
  private errorMsg = '';

  constructor(cb: CurrentChatTagDialogCallbacks) {
    this.cb = cb;
  }

  isOpen(): boolean {
    return Boolean(this.dialogEl?.open);
  }

  open(): void {
    this.ensureDialog();
    if (!this.dialogEl) return;

    const info = this.cb.getCurrentChatInfo();
    this.activePromptId = info.promptId;
    this.query = '';
    this.errorMsg = '';

    if (this.titleSubEl) {
      this.titleSubEl.textContent = info.promptId ? info.title || info.promptId : '';
      this.titleSubEl.hidden = !info.promptId;
    }

    this.renderBody(true);

    if (!this.dialogEl.open) {
      if (typeof this.dialogEl.showModal === 'function') {
        this.dialogEl.showModal();
      } else {
        this.dialogEl.setAttribute('open', '');
      }
    }

    const input = this.dialogEl.querySelector<HTMLInputElement>('.aispp-tag-pop-input');
    input?.focus();
  }

  refresh(): void {
    if (!this.isOpen()) return;
    this.renderBody(false);
  }

  close(): void {
    if (this.dialogEl?.open) {
      if (typeof this.dialogEl.close === 'function') {
        this.dialogEl.close();
      } else {
        this.dialogEl.removeAttribute('open');
      }
    }
  }

  dispose(): void {
    this.close();
    this.cb.unmountDialog(CURRENT_CHAT_TAG_DIALOG_ID);
    this.dialogEl = null;
    this.bodyEl = null;
    this.titleSubEl = null;
    this.activePromptId = null;
  }

  private ensureDialog(): void {
    if (this.dialogEl) return;

    this.titleSubEl = h('div', { className: 'aispp-tag-dialog-sub', hidden: true });
    this.bodyEl = h('div', { className: 'aispp-tag-dialog-body' });

    const closeBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-icon-btn',
        title: 'Close',
        'aria-label': 'Close tag dialog',
        onClick: () => this.close(),
      },
      '✕'
    );

    const doneBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-primary',
        onClick: () => this.close(),
      },
      'Done'
    );

    const dialog = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-tag-dialog',
        'aria-label': 'Tag this chat',
        closedby: 'any',
      },
      h(
        'div',
        { className: 'aispp-tag-dialog-head' },
        h(
          'div',
          { className: 'aispp-tag-dialog-head-text' },
          h('h3', { className: 'aispp-tag-dialog-title' }, '🏷 Tag this chat'),
          this.titleSubEl
        ),
        closeBtn
      ),
      this.bodyEl,
      h('div', { className: 'aispp-tag-dialog-foot' }, doneBtn)
    );

    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
    });

    // Light-dismiss fallback for Chrome < 134 without closedby support
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e)) {
          this.close();
        }
      });
    }

    this.dialogEl = dialog;
    this.cb.mountDialog(CURRENT_CHAT_TAG_DIALOG_ID, dialog);
  }

  private renderBody(resetInput: boolean): void {
    const body = this.bodyEl;
    if (!body) return;
    clearChildren(body);

    const promptId = this.activePromptId;
    if (!promptId) {
      body.appendChild(
        h(
          'div',
          { className: 'aispp-tag-dialog-notice' },
          'This chat does not have a saved ID yet. Send a message (or open a saved chat) before adding tags.'
        )
      );
      return;
    }

    const listEl = h('div', { className: 'aispp-tag-pop-list is-dialog-list' });
    const errorEl = h(
      'div',
      { className: 'aispp-tag-pop-error', role: 'alert', hidden: !this.errorMsg },
      this.errorMsg
    );

    const inputEl = h('input', {
      type: 'text',
      className: 'aispp-tag-pop-input',
      placeholder: 'Create or filter tags…',
      maxLength: MAX_TAG_NAME_LENGTH,
      value: resetInput ? '' : this.query,
      'aria-label': 'Create or filter tags',
      onInput: (e: Event) => {
        this.query = (e.target as HTMLInputElement).value;
        this.errorMsg = '';
        errorEl.hidden = true;
        this.renderListInto(listEl, promptId, errorEl, inputEl);
      },
      onKeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          void this.handleEnter(promptId, listEl, errorEl, inputEl);
        }
      },
    });

    this.renderListInto(listEl, promptId, errorEl, inputEl);
    body.appendChild(inputEl);
    body.appendChild(errorEl);
    body.appendChild(listEl);
  }

  private renderListInto(
    listEl: HTMLElement,
    promptId: string,
    errorEl: HTMLElement,
    inputEl: HTMLInputElement
  ): void {
    clearChildren(listEl);
    const store = this.cb.getTagsStore();
    const cleanQuery = normalizeTagName(this.query);
    const qLower = cleanQuery.toLowerCase();

    const filtered = qLower
      ? store.tags.filter((t) => t.name.toLowerCase().includes(qLower))
      : store.tags;
    const exactExists =
      qLower.length > 0 && store.tags.some((t) => t.name.toLowerCase() === qLower);

    if (cleanQuery && !exactExists) {
      const previewColor = getTagColorSpec(pickNextUnusedTagColor(store.tags));
      listEl.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: 'aispp-tag-pop-create-opt',
            onClick: () => {
              void this.createAndAssign(promptId, cleanQuery, listEl, errorEl, inputEl);
            },
          },
          h('span', {
            className: 'aispp-tag-pop-dot',
            style: { backgroundColor: previewColor.dot },
          }),
          h('span', {}, `+ Create "${cleanQuery}"`)
        )
      );
    }

    if (filtered.length === 0 && !cleanQuery) {
      listEl.appendChild(
        h('div', { className: 'aispp-tag-pop-empty' }, 'No tags yet. Type a name above and press Enter.')
      );
      return;
    }

    for (const tag of filtered) {
      const assigned = getTagAssignmentState(store, [promptId], tag.id) === 'all';
      const colorSpec = getTagColorSpec(tag.color);
      listEl.appendChild(
        h(
          'button',
          {
            type: 'button',
            className: `aispp-tag-pop-option${assigned ? ' is-selected' : ''}`,
            role: 'menuitemcheckbox',
            'aria-checked': String(assigned),
            dataset: { tagId: tag.id },
            onClick: () => {
              void this.cb.onToggleTag(promptId, tag.id).then(() => {
                if (this.isOpen()) {
                  this.renderListInto(listEl, promptId, errorEl, inputEl);
                }
              });
            },
          },
          h(
            'span',
            {
              className: `aispp-tag-pop-box${assigned ? ' is-checked' : ''}`,
              'aria-hidden': 'true',
            },
            assigned ? '✓' : ''
          ),
          h('span', {
            className: 'aispp-tag-pop-dot',
            style: { backgroundColor: colorSpec.dot },
          }),
          h('span', { className: 'aispp-tag-pop-name' }, tag.name)
        )
      );
    }
  }

  private async handleEnter(
    promptId: string,
    listEl: HTMLElement,
    errorEl: HTMLElement,
    inputEl: HTMLInputElement
  ): Promise<void> {
    const clean = normalizeTagName(this.query);
    if (!clean) return;
    const store = this.cb.getTagsStore();
    const existing = store.tags.find((t) => t.name.toLowerCase() === clean.toLowerCase());
    if (existing) {
      await this.cb.onToggleTag(promptId, existing.id);
      this.query = '';
      inputEl.value = '';
      this.renderListInto(listEl, promptId, errorEl, inputEl);
      return;
    }
    await this.createAndAssign(promptId, clean, listEl, errorEl, inputEl);
  }

  private async createAndAssign(
    promptId: string,
    name: string,
    listEl: HTMLElement,
    errorEl: HTMLElement,
    inputEl: HTMLInputElement
  ): Promise<void> {
    const res = await this.cb.onCreateAndAssign(promptId, name);
    if (!res.ok) {
      this.errorMsg = res.error ?? 'Could not create tag.';
      errorEl.textContent = this.errorMsg;
      errorEl.hidden = false;
      return;
    }
    this.query = '';
    this.errorMsg = '';
    inputEl.value = '';
    errorEl.hidden = true;
    this.renderListInto(listEl, promptId, errorEl, inputEl);
  }
}
