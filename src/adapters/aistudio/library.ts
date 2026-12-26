import { h } from '../../core/ui/dom';
import type {
  LibraryElements,
  LibraryRowBadgeCallbacks,
  LibraryRowBadgeSpec,
  LibraryRowInfo,
} from './types';

export const LIBRARY_ROW_HIDDEN_ATTR = 'data-aispp-history-hidden';
export const LIBRARY_TOOLBAR_ATTR = 'data-aispp-library-toolbar';
export const LIBRARY_BADGES_ATTR = 'data-aispp-history-badges';
export const LIBRARY_STYLE_ATTR = 'data-aispp-history-style';

const LIBRARY_ROUTE_RE = /^\/(?:u\/\d+\/)?(?:app\/)?library\/?$/i;

const RESERVED_PROMPT_SLUGS = new Set([
  'new_chat',
  'new-chat',
  'new',
  'library',
  'history',
  'shared',
  'gallery',
  'templates',
  'create',
  'import',
  'settings',
  'prompts',
]);

const DATE_OR_TIME_RE =
  /\b(?:just now|today|yesterday|\d+\s*(?:sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours|day|days|wk|wks|week|weeks|mo|mos|month|months|yr|yrs|year|years)\s+ago|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}:\d{2}\s*(?:am|pm)?\b/i;

const LIBRARY_PAGE_CSS = `
[${LIBRARY_ROW_HIDDEN_ATTR}="true"] {
  display: none !important;
}

[${LIBRARY_BADGES_ATTR}="1"] {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: 8px;
  vertical-align: middle;
  flex-shrink: 0;
  font-family: 'Google Sans', Roboto, system-ui, -apple-system, sans-serif;
  line-height: 1;
}

.aispp-lib-pin-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 999px;
  background: rgba(253, 214, 99, 0.14);
  border: 1px solid rgba(253, 214, 99, 0.42);
  color: inherit;
  user-select: none;
}

.aispp-lib-chain-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid rgba(138, 180, 248, 0.5);
  background: rgba(138, 180, 248, 0.15);
  color: #8ab4f8;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.3;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.aispp-lib-chain-btn:hover {
  background: rgba(138, 180, 248, 0.28);
  border-color: rgba(138, 180, 248, 0.85);
}

.aispp-lib-chain-btn.is-og {
  color: #ddd6fe;
  border-color: rgba(167, 139, 250, 0.48);
  background: rgba(167, 139, 250, 0.16);
}

.aispp-lib-chain-btn.is-og:hover {
  background: rgba(167, 139, 250, 0.28);
  border-color: rgba(167, 139, 250, 0.82);
}

.aispp-lib-chain-btn.is-latest {
  color: #81c995;
  border-color: rgba(129, 201, 149, 0.48);
  background: rgba(129, 201, 149, 0.15);
}

.aispp-lib-chain-btn.is-latest:hover {
  background: rgba(129, 201, 149, 0.26);
  border-color: rgba(129, 201, 149, 0.82);
}

.aispp-lib-chain-btn.is-step {
  color: #c4c7c5;
  border-color: rgba(154, 160, 166, 0.44);
  background: rgba(154, 160, 166, 0.13);
}

.aispp-lib-chain-btn.is-step:hover {
  color: #e8eaed;
  background: rgba(138, 180, 248, 0.2);
  border-color: rgba(138, 180, 248, 0.6);
}

.aispp-lib-chain-meta {
  font-size: 11px;
  font-weight: 500;
  color: rgba(154, 160, 166, 0.88);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  user-select: none;
}

.aispp-lib-chain-custom-name {
  display: inline-block;
  max-width: 132px;
  font-size: 11px;
  font-weight: 500;
  color: rgba(154, 160, 166, 0.84);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  vertical-align: middle;
  user-select: none;
}

.aispp-lib-chain-btn:focus-visible,
.aispp-lib-link-btn:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 2px;
}

.aispp-lib-archived-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(154, 160, 166, 0.34);
  background: rgba(154, 160, 166, 0.12);
  color: rgba(154, 160, 166, 0.92);
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1.3;
  white-space: nowrap;
  user-select: none;
}

.aispp-lib-link-btn {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(154, 160, 166, 0.38);
  background: transparent;
  color: inherit;
  opacity: 0.78;
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.3;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
}

.aispp-lib-link-btn:hover {
  opacity: 1;
  background: rgba(138, 180, 248, 0.16);
  border-color: rgba(138, 180, 248, 0.55);
}

@media (prefers-color-scheme: light) {
  .aispp-lib-chain-btn {
    color: #1a73e8;
    border-color: rgba(26, 115, 232, 0.45);
    background: rgba(26, 115, 232, 0.1);
  }
  .aispp-lib-chain-btn:hover {
    background: rgba(26, 115, 232, 0.2);
  }
  .aispp-lib-chain-btn.is-og {
    color: #6d28d9;
    border-color: rgba(109, 40, 217, 0.38);
    background: rgba(109, 40, 217, 0.09);
  }
  .aispp-lib-chain-btn.is-og:hover {
    background: rgba(109, 40, 217, 0.17);
  }
  .aispp-lib-chain-btn.is-latest {
    color: #137333;
    border-color: rgba(19, 115, 51, 0.38);
    background: rgba(19, 115, 51, 0.09);
  }
  .aispp-lib-chain-btn.is-latest:hover {
    background: rgba(19, 115, 51, 0.17);
  }
  .aispp-lib-chain-btn.is-step {
    color: #444746;
    border-color: rgba(95, 99, 104, 0.36);
    background: rgba(95, 99, 104, 0.08);
  }
  .aispp-lib-chain-btn.is-step:hover {
    background: rgba(26, 115, 232, 0.14);
    border-color: rgba(26, 115, 232, 0.45);
    color: #1a73e8;
  }
  .aispp-lib-chain-meta,
  .aispp-lib-chain-custom-name {
    color: #5f6368;
  }
  .aispp-lib-archived-pill {
    color: #5f6368;
    border-color: rgba(95, 99, 104, 0.3);
    background: rgba(95, 99, 104, 0.08);
  }
}
`;

const badgeCallbacksMap = new WeakMap<HTMLElement, LibraryRowBadgeCallbacks>();

function isOwnUiElement(el: Element | null): boolean {
  if (!el) return false;
  return Boolean(
    el.closest(`#aispp-shadow-host, [data-aispp-root="1"], [${LIBRARY_TOOLBAR_ATTR}="1"]`)
  );
}

function extractPromptIdFromString(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let pathname = trimmed;
  try {
    pathname = new URL(trimmed, 'https://aistudio.google.com').pathname;
  } catch {
    pathname = trimmed.split(/[?#]/)[0] || '';
  }

  const m = pathname.replace(/\/+$/, '').match(/(?:^|\/)prompts\/([^/?#]+)$/i);
  if (!m) return null;
  let seg = m[1];
  try {
    seg = decodeURIComponent(seg);
  } catch {
    // keep raw segment
  }
  seg = seg.trim();
  if (!seg || RESERVED_PROMPT_SLUGS.has(seg.toLowerCase())) return null;
  return seg;
}

function readCleanTextExcludingBadges(root: Element): string {
  const parts: string[] = [];

  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = (node.textContent || '').trim();
      if (t) parts.push(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName;
    if (
      tag === 'MAT-ICON' ||
      tag === 'SVG' ||
      tag === 'STYLE' ||
      tag === 'SCRIPT' ||
      tag === 'MS-PROMPT-OPTIONS-MENU'
    ) {
      return;
    }
    if (el.hasAttribute(LIBRARY_BADGES_ATTR) || el.getAttribute('data-aispp-root') === '1') {
      return;
    }
    const cls = typeof el.className === 'string' ? el.className : '';
    if (
      cls.includes('material-symbols') ||
      cls.includes('material-icons') ||
      cls.includes('mat-mdc-button-ripple') ||
      cls.includes('mdc-button__ripple')
    ) {
      return;
    }
    for (const child of el.childNodes) {
      walk(child);
    }
  };

  walk(root);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function isHeaderRow(row: HTMLElement): boolean {
  if (row.closest('thead')) return true;
  if (row.matches('tr.mat-mdc-header-row, tr.mat-header-row, [role="columnheader"]')) return true;
  const cls = typeof row.className === 'string' ? row.className.toLowerCase() : '';
  if (cls.includes('header-row')) return true;
  if (row.querySelector('th, [role="columnheader"]') && !row.querySelector('td, [role="cell"]')) {
    return true;
  }
  return false;
}

function findRowPromptId(row: HTMLElement): { promptId: string | null; linkEl: HTMLAnchorElement | null } {
  const link = row.querySelector<HTMLAnchorElement>('a[href*="/prompts/"]');
  if (link) {
    const id = extractPromptIdFromString(link.getAttribute('href'));
    if (id) return { promptId: id, linkEl: link };
  }

  const routed = row.querySelector<HTMLElement>(
    '[routerlink*="/prompts/"], [ng-reflect-router-link*="prompts"], [data-prompt-id]'
  );
  if (routed) {
    const directAttr = routed.getAttribute('data-prompt-id')?.trim();
    if (directAttr && !RESERVED_PROMPT_SLUGS.has(directAttr.toLowerCase())) {
      return { promptId: directAttr, linkEl: null };
    }
    const rl =
      routed.getAttribute('routerlink') || routed.getAttribute('ng-reflect-router-link') || '';
    const id = extractPromptIdFromString(rl);
    if (id) return { promptId: id, linkEl: null };
  }

  const rowAttr = row.getAttribute('data-prompt-id')?.trim();
  if (rowAttr && !RESERVED_PROMPT_SLUGS.has(rowAttr.toLowerCase())) {
    return { promptId: rowAttr, linkEl: null };
  }

  return { promptId: null, linkEl: link };
}

function findRowTitleElement(
  row: HTMLElement,
  linkEl: HTMLAnchorElement | null
): HTMLElement | null {
  if (linkEl && readCleanTextExcludingBadges(linkEl).length > 0) {
    return linkEl;
  }

  const preferredSelectors = [
    '.name-btn',
    '.prompt-name',
    '[data-test-id*="name" i]',
    '[data-test-id*="title" i]',
    'td.mat-column-name a, td.mat-column-name button, td.mat-column-name .name, td.mat-column-name',
    'td.mat-column-title a, td.mat-column-title button, td.mat-column-title',
    '[class*="prompt-name" i], [class*="item-name" i], [class*="row-title" i]',
  ];

  for (const sel of preferredSelectors) {
    const el = row.querySelector<HTMLElement>(sel);
    if (el && !el.closest('ms-prompt-options-menu') && readCleanTextExcludingBadges(el).length > 0) {
      return el;
    }
  }

  const cells = Array.from(row.querySelectorAll<HTMLElement>('td, [role="cell"]'));
  for (const cell of cells) {
    if (cell.querySelector('ms-prompt-options-menu')) continue;
    const interactive = cell.querySelector<HTMLElement>('a, button');
    if (interactive && readCleanTextExcludingBadges(interactive).length > 0) {
      return interactive;
    }
    if (readCleanTextExcludingBadges(cell).length > 0) {
      return cell;
    }
  }

  return null;
}

function findRowUpdatedText(row: HTMLElement, titleEl: HTMLElement | null): string {
  const directSelectors = [
    'td.mat-column-updated',
    'td.mat-column-lastModified',
    'td.mat-column-last_modified',
    'td.mat-column-modified',
    'td.mat-column-date',
    '[class*="updated" i]',
    '[class*="last-modified" i]',
    'time',
  ];

  for (const sel of directSelectors) {
    const el = row.querySelector<HTMLElement>(sel);
    if (!el || el === titleEl || el.closest('ms-prompt-options-menu')) continue;
    const txt = readCleanTextExcludingBadges(el);
    if (txt) return txt;
  }

  const cells = Array.from(row.querySelectorAll<HTMLElement>('td, [role="cell"]'));
  let fallback = '';
  for (const cell of cells) {
    if (cell === titleEl || (titleEl && cell.contains(titleEl))) continue;
    if (cell.querySelector('ms-prompt-options-menu')) continue;
    const txt = readCleanTextExcludingBadges(cell);
    if (!txt) continue;
    if (DATE_OR_TIME_RE.test(txt)) {
      return txt;
    }
    fallback = txt;
  }
  return fallback;
}

export function isLibraryRoute(
  pathname: string = typeof location !== 'undefined' ? location.pathname : ''
): boolean {
  if (!pathname || typeof pathname !== 'string') return false;
  const clean = pathname.split(/[?#]/)[0] || '';
  return LIBRARY_ROUTE_RE.test(clean);
}

export function getLibraryElements(doc: Document = document): LibraryElements {
  const libraryEl = doc.querySelector<HTMLElement>('ms-library');
  const safeLibrary = libraryEl && !isOwnUiElement(libraryEl) ? libraryEl : null;
  const scope: ParentNode = safeLibrary ?? doc;

  const rawTable = scope.querySelector<HTMLElement>('ms-library-table');
  const tableEl = rawTable && !isOwnUiElement(rawTable) ? rawTable : null;

  const rawSearchBar = scope.querySelector<HTMLElement>('ms-library-search-bar');
  const searchBarEl = rawSearchBar && !isOwnUiElement(rawSearchBar) ? rawSearchBar : null;

  const searchInputEl =
    searchBarEl?.querySelector<HTMLInputElement>(
      'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])'
    ) ??
    scope.querySelector<HTMLInputElement>(
      'ms-library-search-bar input, ms-input-field input[type="search"], ms-input-field input'
    ) ??
    null;

  return {
    libraryEl: safeLibrary,
    tableEl,
    searchBarEl,
    searchInputEl: searchInputEl && !isOwnUiElement(searchInputEl) ? searchInputEl : null,
  };
}

export function getLibraryRows(doc: Document = document): LibraryRowInfo[] {
  const { tableEl } = getLibraryElements(doc);
  if (!tableEl) return [];

  let candidates: HTMLElement[] = Array.from(tableEl.querySelectorAll<HTMLElement>('tbody tr'));

  if (candidates.length === 0) {
    candidates = Array.from(
      tableEl.querySelectorAll<HTMLElement>('tr.mat-mdc-row, tr.mat-row, [role="row"]')
    );
  }

  if (candidates.length === 0) {
    const rowSet = new Set<HTMLElement>();
    const menus = tableEl.querySelectorAll<HTMLElement>('ms-prompt-options-menu');
    for (const menu of menus) {
      const row = menu.closest<HTMLElement>('tr, [role="row"], .mat-mdc-row, .library-row');
      if (row && tableEl.contains(row)) {
        rowSet.add(row);
      }
    }
    candidates = Array.from(rowSet);
  }

  const rows: LibraryRowInfo[] = [];
  for (const rowEl of candidates) {
    if (isOwnUiElement(rowEl) || isHeaderRow(rowEl)) continue;

    const { promptId, linkEl } = findRowPromptId(rowEl);
    const titleEl = findRowTitleElement(rowEl, linkEl);
    const title = titleEl ? readCleanTextExcludingBadges(titleEl) : '';
    if (!title && !promptId) continue;

    const updatedText = findRowUpdatedText(rowEl, titleEl);
    rows.push({
      index: rows.length,
      rowEl,
      titleEl,
      title,
      promptId,
      updatedText,
    });
  }

  return rows;
}

export function getLibrarySearchQuery(doc: Document = document): string {
  return getLibraryElements(doc).searchInputEl?.value ?? '';
}

export function isLibraryLightTheme(doc: Document = document): boolean {
  const bodyCls = `${doc.body?.className ?? ''} ${doc.documentElement?.className ?? ''}`.toLowerCase();
  if (/\blight-theme\b|\blight-mode\b/.test(bodyCls)) return true;
  if (/\bdark-theme\b|\bdark-mode\b/.test(bodyCls)) return false;

  const target = getLibraryElements(doc).libraryEl ?? doc.body;
  const bg = target ? doc.defaultView?.getComputedStyle?.(target)?.backgroundColor ?? '' : '';
  const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (m) {
    const alpha = m[4] !== undefined ? parseFloat(m[4]) : 1;
    if (alpha > 0.1) {
      const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
      return lum > 155;
    }
  }
  return false;
}

export function ensureLibraryPageStyles(doc: Document = document): void {
  if (doc.querySelector(`style[${LIBRARY_STYLE_ATTR}="1"]`)) return;
  const parent = doc.head || doc.documentElement;
  if (!parent) return;
  const style = doc.createElement('style');
  style.setAttribute(LIBRARY_STYLE_ATTR, '1');
  style.textContent = LIBRARY_PAGE_CSS;
  parent.appendChild(style);
}

export function mountLibraryToolbar(doc: Document, hostEl: HTMLElement): boolean {
  const { tableEl } = getLibraryElements(doc);
  if (!tableEl || !tableEl.parentElement) return false;

  ensureLibraryPageStyles(doc);
  hostEl.setAttribute(LIBRARY_TOOLBAR_ATTR, '1');
  hostEl.setAttribute('data-aispp-root', '1');

  if (hostEl.parentElement === tableEl.parentElement && hostEl.nextElementSibling === tableEl) {
    return true;
  }

  tableEl.parentElement.insertBefore(hostEl, tableEl);
  return true;
}

export function unmountLibraryToolbar(doc: Document = document): void {
  doc.querySelectorAll(`[${LIBRARY_TOOLBAR_ATTR}="1"]`).forEach((el) => el.remove());
}

export function openLibraryRow(row: LibraryRowInfo, navigateFn?: (url: string) => void): boolean {
  if (row.promptId) {
    const url = `/prompts/${encodeURIComponent(row.promptId)}`;
    if (navigateFn) {
      navigateFn(url);
      return true;
    }
    const win =
      row.rowEl.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
    if (win?.location && typeof win.location.assign === 'function') {
      win.location.assign(url);
      return true;
    }
    return false;
  }

  const target =
    row.titleEl?.querySelector<HTMLElement>('a, button') ??
    row.titleEl ??
    row.rowEl.querySelector<HTMLElement>('a, button') ??
    row.rowEl;

  if (target && typeof target.click === 'function') {
    target.click();
    return true;
  }
  return false;
}

export function setLibraryRowHidden(rowEl: HTMLElement, hidden: boolean): void {
  const isHidden = rowEl.getAttribute(LIBRARY_ROW_HIDDEN_ATTR) === 'true';
  if (hidden === isHidden) return;
  if (hidden) {
    rowEl.setAttribute(LIBRARY_ROW_HIDDEN_ATTR, 'true');
  } else {
    rowEl.removeAttribute(LIBRARY_ROW_HIDDEN_ATTR);
  }
}

function getBadgeMountHost(row: LibraryRowInfo): HTMLElement | null {
  if (!row.titleEl) return null;
  const tag = row.titleEl.tagName;
  // Mount as sibling inside the title cell so clicking badges never triggers an enclosing <a> or <button>
  if ((tag === 'A' || tag === 'BUTTON') && row.titleEl.parentElement && row.rowEl.contains(row.titleEl.parentElement)) {
    return row.titleEl.parentElement;
  }
  return row.titleEl;
}

export function syncLibraryRowBadges(
  row: LibraryRowInfo,
  spec: LibraryRowBadgeSpec,
  callbacks: LibraryRowBadgeCallbacks = {}
): void {
  const host = getBadgeMountHost(row);
  if (!host) return;

  const effectiveChainLabel =
    spec.chainLabel?.trim() || (spec.chainCount >= 2 ? `${spec.chainCount} chats` : '');
  const hasChainPill = effectiveChainLabel.length > 0;
  const effectiveChainTone = spec.chainTone ?? 'grouped';
  const effectiveChainTitle =
    spec.chainTitle?.trim() ||
    (spec.chainCount >= 2
      ? `View all ${spec.chainCount} chats in this lineage chain`
      : 'View lineage chain timeline');
  const effectiveChainMeta = spec.chainMetaText?.trim() || '';
  const effectiveCustomTitle = spec.chainCustomTitle?.trim() || '';

  const hasAny = spec.isPinned || hasChainPill || spec.showArchived || spec.showLink;
  const existing = host.querySelector<HTMLElement>(`:scope > span[${LIBRARY_BADGES_ATTR}="1"]`);

  if (!hasAny) {
    if (existing) {
      badgeCallbacksMap.delete(existing);
      existing.remove();
    }
    return;
  }

  const sig = [
    spec.isPinned ? 1 : 0,
    spec.chainCount,
    effectiveChainLabel,
    effectiveChainTone,
    effectiveChainTitle,
    effectiveChainMeta,
    effectiveCustomTitle,
    spec.showArchived ? 1 : 0,
    spec.showLink ? 1 : 0,
  ].join('|');
  if (existing && existing.getAttribute('data-aispp-badge-sig') === sig) {
    badgeCallbacksMap.set(existing, callbacks);
    return;
  }

  const doc = host.ownerDocument || document;
  ensureLibraryPageStyles(doc);

  const wrapper = existing ?? doc.createElement('span');
  wrapper.setAttribute(LIBRARY_BADGES_ATTR, '1');
  wrapper.setAttribute('data-aispp-root', '1');
  wrapper.setAttribute('data-aispp-badge-sig', sig);
  while (wrapper.firstChild) {
    wrapper.removeChild(wrapper.firstChild);
  }

  badgeCallbacksMap.set(wrapper, callbacks);

  if (spec.isPinned) {
    wrapper.appendChild(
      h(
        'span',
        {
          className: 'aispp-lib-pin-badge',
          title: 'Pinned chat',
          'aria-label': 'Pinned chat',
        },
        '📌'
      )
    );
  }

  if (hasChainPill) {
    const toneClass =
      effectiveChainTone !== 'grouped' ? ` is-${effectiveChainTone}` : '';
    const chainBtn = h(
      'button',
      {
        type: 'button',
        className: `aispp-lib-chain-btn${toneClass}`,
        title: effectiveChainTitle,
        'aria-haspopup': 'dialog',
        onClick: (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          badgeCallbacksMap.get(wrapper)?.onChainBadgeClick?.(chainBtn);
        },
      },
      `⛓ ${effectiveChainLabel} ▾`
    );
    wrapper.appendChild(chainBtn);

    if (effectiveChainMeta) {
      wrapper.appendChild(
        h(
          'span',
          {
            className: 'aispp-lib-chain-meta',
            title: `Total turns across this chain: ${effectiveChainMeta}`,
          },
          effectiveChainMeta
        )
      );
    }

    if (effectiveCustomTitle) {
      wrapper.appendChild(
        h(
          'span',
          {
            className: 'aispp-lib-chain-custom-name',
            title: `Chain: ${effectiveCustomTitle}`,
          },
          `· ${effectiveCustomTitle}`
        )
      );
    }
  }

  if (spec.showArchived) {
    wrapper.appendChild(
      h(
        'span',
        {
          className: 'aispp-lib-archived-pill',
          title: 'Transferred chat not yet linked in Lineage Map',
        },
        'Archived'
      )
    );
  }

  if (spec.showLink) {
    const linkBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-lib-link-btn',
        title: 'Open Lineage Map to link this legacy chat',
        onClick: (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          badgeCallbacksMap.get(wrapper)?.onLinkClick?.(linkBtn);
        },
      },
      'Link'
    );
    wrapper.appendChild(linkBtn);
  }

  if (!existing) {
    host.appendChild(wrapper);
  }
}

export function clearLibraryRowEnhancements(doc: Document = document): void {
  doc.querySelectorAll(`[${LIBRARY_ROW_HIDDEN_ATTR}]`).forEach((el) => {
    el.removeAttribute(LIBRARY_ROW_HIDDEN_ATTR);
  });
  doc.querySelectorAll(`[${LIBRARY_BADGES_ATTR}="1"]`).forEach((el) => {
    el.remove();
  });
  unmountLibraryToolbar(doc);
  doc.querySelectorAll(`style[${LIBRARY_STYLE_ATTR}="1"]`).forEach((el) => {
    el.remove();
  });
}
