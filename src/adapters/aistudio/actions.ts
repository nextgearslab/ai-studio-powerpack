import { h } from '../../core/ui/dom';
import {
  extractMarkdownFromRpcPayload,
  extractResponseMarkdown,
  isTimestampOrChromeOnly,
  unwrapSingleFencedBlock,
} from './extraction';
import {
  applyZenModeTargets,
  clearWideChatContainers,
  clearZenModeTargets,
  tagWideChatContainers,
} from './layout';
import {
  clearLibraryRowEnhancements,
  isLibraryRoute,
  mountLibraryToolbar,
  openLibraryRow,
  scrollToLibraryBucket,
  setLibraryCompactMode,
  setLibraryRowHidden,
  syncLibraryRowBadges,
  syncLibraryRowBucket,
  syncLibraryRowPinButton,
  syncLibraryRowTagButton,
  syncLibraryRowUpdatedCell,
  unmountLibraryToolbar,
} from './library';
import {
  hydrateAndReadAllTurns,
  readRenderedTurns,
  scrollToTurnIndex,
} from './transcript';
import {
  extractCleanResponse,
  extractModelIdFromElement,
  extractModelIdFromText,
  findChatTitleEditButton,
  findLeftSidebar,
  findLockoutAlertSignals,
  findModelCarouselRows,
  findModelDrawerCloseButton,
  findModelDrawerSearchInput,
  findModelSelectionDrawer,
  findModelSelectorControl,
  findModelTurnActionBar,
  findModelTurns,
  findPromptBoxContainer,
  findPromptTextarea,
  findQuotaModalDismissButton,
  findRerunButtonForTurn,
  findRunButton,
  findRunSettingsPanel,
  findRunSettingsToggleButton,
  findSavePromptActionButton,
  findSavePromptDialog,
  findSavePromptNameInput,
  findSidebarHistoryNavItem,
  findSidebarPinsAnchor,
  findSystemInstructionsToggle,
  findThinkingLevelControl,
  findToolToggleMap,
  formatPrefixedChatTitle,
  getCleanSidebarLabel,
  getSidebarItemCandidates,
  getToggleState,
  hasCompletedModelTurnFooter,
  inspectTurnError,
  isGenerating,
  isLeftSidebarCollapsed,
  isModelSelectionDrawerOpen,
  isNewChatPath,
  isRunSettingsPanelCollapsed,
  isStreamingContentMutation,
  normalizeModelId,
  readActiveModelLabel,
  readCarouselRowModelInfo,
  readModelForMeter,
  readThinkingLevel,
  SIDEBAR_HISTORY_TOGGLE_ATTR,
  SIDEBAR_RECENTS_ATTR,
  stripModelBadgeText,
} from './selectors';
import type {
  AiStudioActions,
  AvailableModelOption,
  CleanResponseOptions,
  ComposerMicButtonState,
  ComposerMicMountHandle,
  ComposerMicMountOptions,
  NavigateNewChatOptions,
  RenameChatResult,
  RenameCurrentChatOptions,
  RerunLastTurnOptions,
  SetPromptTextOptions,
  SetSystemInstructionsOptions,
  SidebarHistoryRecentsCallbacks,
  SidebarPinnedCallbacks,
  SidebarPinnedItem,
  SidebarRecentItem,
  StreamCompleteResult,
  SubmitPromptOptions,
  SwitchModelByQueryResult,
  TurnActionButtonState,
  TurnActionMountHandle,
  TurnActionMountOptions,
  WaitForStreamOptions,
} from './types';

function notifyProgrammaticSubmit(source: 'programmatic' | 'rerun'): void {
  try {
    // Serialize detail as a primitive JSON string so dispatching on Xray-wrapped
    // `document` in Firefox never exposes cross-compartment objects.
    document.dispatchEvent(
      new CustomEvent('aispp:submit-attempt', {
        detail: JSON.stringify({ source, modelId: readModelForMeter('unknown') }),
      })
    );
  } catch {
    // ignore in restricted environments
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const id = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(id);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function readPromptText(el?: HTMLElement | null): string {
  const target = el ?? findPromptTextarea();
  if (!target) return '';
  return target.tagName === 'TEXTAREA'
    ? (target as HTMLTextAreaElement).value || ''
    : target.textContent || '';
}

export function getPromptInputElement(doc: Document = document): HTMLTextAreaElement | null {
  if (doc === document) {
    const found = findPromptTextarea();
    if (found && found.tagName === 'TEXTAREA') {
      return found as HTMLTextAreaElement;
    }
  }

  const candidates = doc.querySelectorAll<HTMLTextAreaElement>(
    'ms-prompt-box textarea, textarea[placeholder*="prompt" i], textarea[placeholder*="Start typing" i], textarea[placeholder*="Type something" i], textarea[aria-label*="prompt" i], footer textarea'
  );
  let best: HTMLTextAreaElement | null = null;
  for (const el of candidates) {
    if (el.closest('#aispp-shadow-host, [data-aispp-root="1"]')) continue;
    if (el.closest('[role="dialog"], .cdk-overlay-container, mat-dialog-container')) continue;
    const placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
    const aria = (el.getAttribute('aria-label') || '').toLowerCase();
    if (placeholder.includes('search') || aria.includes('search')) continue;
    if (placeholder.includes('system instruction') || aria.includes('system instruction')) {
      continue;
    }
    best = el;
  }
  return best;
}

const SYSTEM_INSTRUCTIONS_TEXTAREA_SELECTORS = [
  'ms-system-instructions textarea',
  'textarea[aria-label*="system instruction" i]',
  'textarea[placeholder*="system instruction" i]',
  'textarea[placeholder*="optional tone and style instructions" i]',
  '[data-test-id*="system-instruction" i] textarea',
  '[class*="system-instruction" i] textarea',
] as const;

/**
 * Discovers an existing System Instructions `<textarea>` passively without expanding
 * collapsed panels or touching the main prompt input.
 */
export function getSystemInstructionsInput(doc: Document = document): HTMLTextAreaElement | null {
  for (const sel of SYSTEM_INSTRUCTIONS_TEXTAREA_SELECTORS) {
    const candidates = Array.from(doc.querySelectorAll<HTMLTextAreaElement>(sel));
    for (const ta of candidates) {
      if (ta.closest('#aispp-shadow-host, [data-aispp-root="1"]')) continue;
      if (ta.disabled || ta.readOnly) continue;
      return ta;
    }
  }

  // Fallback: inspect dialogs / expansion panels labeled "System Instructions"
  const containers = Array.from(
    doc.querySelectorAll<HTMLElement>(
      'ms-system-instructions, mat-expansion-panel, [role="dialog"], mat-dialog-container, .cdk-overlay-pane'
    )
  );
  for (const box of containers) {
    if (box.closest('#aispp-shadow-host, [data-aispp-root="1"]')) continue;
    const heading = box.querySelector('h1, h2, h3, h4, label, mat-expansion-panel-header, [mat-dialog-title]');
    const headingText = (heading?.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!headingText.includes('system instruction')) continue;
    const ta = box.querySelector<HTMLTextAreaElement>('textarea');
    if (ta && !ta.disabled && !ta.readOnly && !ta.closest('#aispp-shadow-host, [data-aispp-root="1"]')) {
      return ta;
    }
  }

  return null;
}

export function readSystemInstructionsValue(doc: Document = document): string | null {
  const ta = getSystemInstructionsInput(doc);
  if (!ta) return null;
  return ta.value ?? '';
}

function writeTextareaValueAngularSafe(textarea: HTMLTextAreaElement, text: string): void {
  const proto =
    textarea.ownerDocument?.defaultView?.HTMLTextAreaElement?.prototype ??
    window.HTMLTextAreaElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (nativeSetter) {
    nativeSetter.call(textarea, text);
  } else {
    textarea.value = text;
  }

  try {
    textarea.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: text,
      })
    );
  } catch {
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }
  textarea.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * Sets AI Studio's System Instructions textarea using Angular-safe native value setter
 * + `input`/`change` events. Expands a collapsed System Instructions panel ONLY when
 * explicitly applying a value.
 */
export async function setSystemInstructionsValue(
  text: string,
  doc: Document = document,
  opts: SetSystemInstructionsOptions = {}
): Promise<boolean> {
  const signal = opts.signal;
  if (signal?.aborted) return false;

  let textarea = getSystemInstructionsInput(doc);
  if (!textarea) {
    const toggle = findSystemInstructionsToggle(doc);
    if (toggle) {
      toggle.click();
      const timeoutMs = opts.expandTimeoutMs ?? 1200;
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (signal?.aborted) return false;
        textarea = getSystemInstructionsInput(doc);
        if (textarea) break;
        await sleep(60, signal);
      }
    }
  }

  if (!textarea || signal?.aborted) return false;
  if (opts.onlyIfEmpty && (textarea.value || '').trim().length > 0) {
    return false;
  }

  writeTextareaValueAngularSafe(textarea, text);
  return true;
}

const SIDEBAR_PINS_ATTR = 'data-aispp-sidebar-pins';
const SIDEBAR_PINS_STYLE_ATTR = 'data-aispp-sidebar-pins-style';
const SVG_NS = 'http://www.w3.org/2000/svg';
const SIDEBAR_PIN_SVG_PATH =
  'M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z';
const SIDEBAR_CHAIN_SVG_PATH =
  'M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z';
const SIDEBAR_CHEVRON_SVG_PATH =
  'M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z';

const sidebarPinsCallbacksMap = new WeakMap<HTMLElement, SidebarPinnedCallbacks>();

export const SIDEBAR_PINS_CSS = `
section[${SIDEBAR_PINS_ATTR}="1"] {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 4px 0 8px;
  padding: 2px 8px 10px;
  background: transparent;
  border: none;
  border-radius: 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  font-family: inherit;
  box-sizing: border-box;
}
section[${SIDEBAR_PINS_ATTR}="1"].is-collapsed {
  gap: 0;
  padding-bottom: 6px;
}
.aispp-sp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 2px 4px;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: rgba(227, 227, 227, 0.56);
  user-select: none;
}
.aispp-sp-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 0;
  padding: 2px 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: inherit;
  font-weight: inherit;
  letter-spacing: inherit;
  text-transform: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}
.aispp-sp-toggle:hover {
  background: rgba(255, 255, 255, 0.07);
  color: rgba(255, 255, 255, 0.88);
}
.aispp-sp-toggle:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 1px;
}
.aispp-sp-chevron {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  opacity: 0.78;
  transition: transform 0.15s ease, opacity 0.12s ease;
}
section[${SIDEBAR_PINS_ATTR}="1"].is-collapsed .aispp-sp-chevron {
  transform: rotate(-90deg);
}
.aispp-sp-count {
  font-size: 10.5px;
  font-weight: 500;
  letter-spacing: normal;
  text-transform: none;
  font-variant-numeric: tabular-nums;
  color: rgba(227, 227, 227, 0.48);
}
.aispp-sp-list[hidden] {
  display: none;
}
.aispp-sp-manage {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  color: rgba(227, 227, 227, 0.6);
  opacity: 0.72;
  cursor: pointer;
  padding: 2px 5px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1;
  transition: background 0.12s ease, color 0.12s ease, opacity 0.12s ease;
}
.aispp-sp-manage:hover,
.aispp-sp-manage:focus-visible {
  background: rgba(255, 255, 255, 0.09);
  color: #ffffff;
  opacity: 1;
  outline: none;
}
.aispp-sp-manage:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 1px;
}
.aispp-sp-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 240px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.22) transparent;
}
.aispp-sp-list::-webkit-scrollbar {
  width: 5px;
}
.aispp-sp-list::-webkit-scrollbar-track {
  background: transparent;
}
.aispp-sp-list::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.2);
  border-radius: 999px;
}
.aispp-sp-item {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border-radius: 10px;
  transition: background 0.12s ease;
}
.aispp-sp-item:hover {
  background: rgba(255, 255, 255, 0.07);
}
.aispp-sp-item.is-active {
  background: rgba(255, 255, 255, 0.1);
}
.aispp-sp-item.is-active::before {
  content: '';
  position: absolute;
  left: 1px;
  top: 7px;
  bottom: 7px;
  width: 3px;
  border-radius: 999px;
  background: #8ab4f8;
}
.aispp-sp-link,
.aispp-sp-link:visited,
.aispp-sp-link:link {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
  color: #e3e3e3 !important;
  text-decoration: none !important;
  cursor: pointer;
}
.aispp-sp-item:hover .aispp-sp-link,
.aispp-sp-link:hover,
.aispp-sp-item.is-active .aispp-sp-link {
  color: #ffffff !important;
  text-decoration: none !important;
}
.aispp-sp-link:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 2px;
  border-radius: 6px;
}
.aispp-sp-icon {
  width: 14px;
  height: 14px;
  margin-top: 2px;
  flex-shrink: 0;
  color: rgba(227, 227, 227, 0.58);
  transition: color 0.12s ease;
}
.aispp-sp-item:hover .aispp-sp-icon {
  color: rgba(255, 255, 255, 0.85);
}
.aispp-sp-item.is-active .aispp-sp-icon {
  color: #8ab4f8;
}
.aispp-sp-label {
  flex: 1;
  min-width: 0;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.32;
  font-weight: 400;
  word-break: break-word;
}
.aispp-sp-item.is-active .aispp-sp-label {
  font-weight: 500;
}
.aispp-sp-sub {
  display: flex;
  align-items: center;
  padding-left: 22px;
}
.aispp-sp-chain-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(138, 180, 248, 0.38);
  background: rgba(138, 180, 248, 0.13);
  color: #8ab4f8;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.25;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.13s ease, border-color 0.13s ease, color 0.13s ease;
}
.aispp-sp-chain-btn:hover,
.aispp-sp-chain-btn.is-open {
  background: rgba(138, 180, 248, 0.25);
  border-color: rgba(138, 180, 248, 0.72);
  color: #aecbfa;
}
.aispp-sp-chain-btn.is-viewing-older {
  background: rgba(138, 180, 248, 0.2);
  border-color: rgba(138, 180, 248, 0.56);
  color: #aecbfa;
}
.aispp-sp-chain-btn.is-fixed {
  background: rgba(154, 160, 166, 0.13);
  border-color: rgba(154, 160, 166, 0.36);
  color: #c4c7c5;
}
.aispp-sp-chain-btn.is-fixed:hover,
.aispp-sp-chain-btn.is-fixed.is-open {
  background: rgba(154, 160, 166, 0.24);
  border-color: rgba(154, 160, 166, 0.64);
  color: #e8eaed;
}
.aispp-sp-chain-btn:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 2px;
}
.aispp-sp-chain-icon {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
}
`;

function createSidebarSvgIcon(pathData: string, className: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', className);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pathData);
  svg.appendChild(path);
  return svg;
}

function ensureSidebarPinsStyle(): void {
  const existing = document.querySelector<HTMLStyleElement>(`style[${SIDEBAR_PINS_STYLE_ATTR}="1"]`);
  if (existing) {
    if (existing.textContent !== SIDEBAR_PINS_CSS) {
      existing.textContent = SIDEBAR_PINS_CSS;
    }
    return;
  }
  const parent = document.head || document.documentElement;
  if (!parent) return;
  const style = document.createElement('style');
  style.setAttribute(SIDEBAR_PINS_STYLE_ATTR, '1');
  style.textContent = SIDEBAR_PINS_CSS;
  parent.appendChild(style);
}

function findNativeSidebarLinkForChat(chatId: string): HTMLAnchorElement | null {
  const sidebar = findLeftSidebar();
  if (!sidebar) return null;
  const links = Array.from(sidebar.querySelectorAll<HTMLAnchorElement>('a[href]'));
  const targetPath = `/prompts/${chatId}`;
  for (const link of links) {
    if (
      link.closest(
        `[${SIDEBAR_PINS_ATTR}="1"], [${SIDEBAR_RECENTS_ATTR}="1"], [data-aispp-root="1"]`
      )
    ) {
      continue;
    }
    const href = link.getAttribute('href') || '';
    if (href === targetPath || href.endsWith(targetPath)) {
      return link;
    }
  }
  return null;
}

export function removeSidebarPinnedSection(): void {
  document.querySelectorAll(`section[${SIDEBAR_PINS_ATTR}="1"]`).forEach((el) => el.remove());
  document.querySelectorAll(`style[${SIDEBAR_PINS_STYLE_ATTR}="1"]`).forEach((el) => el.remove());
}

/**
 * Mounts or updates a clean native-styled "PINNED" section inside AI Studio's
 * expanded left sidebar. Returns true when mounted, false if sidebar is collapsed/absent
 * or item list is empty. Zero innerHTML usage.
 */
export function mountSidebarPinnedSection(
  items: readonly SidebarPinnedItem[],
  callbacks?: (() => void) | SidebarPinnedCallbacks
): boolean {
  if (items.length === 0) {
    removeSidebarPinnedSection();
    return false;
  }

  const anchor = findSidebarPinsAnchor();
  if (!anchor) {
    document.querySelectorAll(`section[${SIDEBAR_PINS_ATTR}="1"]`).forEach((el) => el.remove());
    return false;
  }

  ensureSidebarPinsStyle();

  const resolvedCallbacks: SidebarPinnedCallbacks =
    typeof callbacks === 'function' ? { onManageClick: callbacks } : (callbacks ?? {});
  const isCollapsed = Boolean(resolvedCallbacks.collapsed);

  const signature = JSON.stringify({
    collapsed: isCollapsed,
    items: items.map((it) => [
      it.originalId,
      it.targetId,
      it.label,
      it.href,
      it.active,
      Boolean(it.isTargetActive),
      it.chainLength ?? 1,
      it.lineagePillLabel ?? '',
      it.lineagePillTone ?? '',
    ]),
  });

  let section = document.querySelector<HTMLElement>(`section[${SIDEBAR_PINS_ATTR}="1"]`);
  if (
    section &&
    section.parentElement === anchor.container &&
    section.dataset.aisppPinsSig === signature
  ) {
    sidebarPinsCallbacksMap.set(section, resolvedCallbacks);
    return true;
  }

  if (!section) {
    section = document.createElement('section');
    section.setAttribute(SIDEBAR_PINS_ATTR, '1');
    section.setAttribute('aria-label', 'Pinned chats');
  } else {
    while (section.firstChild) {
      section.removeChild(section.firstChild);
    }
  }
  section.classList.toggle('is-collapsed', isCollapsed);
  section.dataset.aisppPinsSig = signature;
  sidebarPinsCallbacksMap.set(section, resolvedCallbacks);

  const head = document.createElement('div');
  head.className = 'aispp-sp-head';

  if (resolvedCallbacks.onToggleCollapsed) {
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'aispp-sp-toggle';
    toggleBtn.setAttribute('aria-expanded', String(!isCollapsed));
    toggleBtn.setAttribute('aria-controls', 'aispp-sp-list');
    toggleBtn.title = isCollapsed ? 'Expand pinned chats' : 'Collapse pinned chats';

    const chevronSvg = createSidebarSvgIcon(SIDEBAR_CHEVRON_SVG_PATH, 'aispp-sp-chevron');
    const titleSpan = document.createElement('span');
    titleSpan.textContent = 'Pinned';
    toggleBtn.append(chevronSvg, titleSpan);

    if (isCollapsed) {
      const countSpan = document.createElement('span');
      countSpan.className = 'aispp-sp-count';
      countSpan.textContent = `(${items.length})`;
      toggleBtn.appendChild(countSpan);
    }

    toggleBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const cb = sidebarPinsCallbacksMap.get(section!);
      cb?.onToggleCollapsed?.(!Boolean(cb.collapsed));
    });

    head.appendChild(toggleBtn);
  } else {
    const titleSpan = document.createElement('span');
    titleSpan.textContent = 'Pinned';
    head.appendChild(titleSpan);
  }

  if (resolvedCallbacks.onManageClick) {
    const manageBtn = document.createElement('button');
    manageBtn.type = 'button';
    manageBtn.className = 'aispp-sp-manage';
    manageBtn.title = 'Manage pinned chats';
    manageBtn.setAttribute('aria-label', 'Manage pinned chats');
    manageBtn.textContent = '⚙';
    manageBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      sidebarPinsCallbacksMap.get(section!)?.onManageClick?.();
    });
    head.appendChild(manageBtn);
  }
  section.appendChild(head);

  const listEl = document.createElement('div');
  listEl.id = 'aispp-sp-list';
  listEl.className = 'aispp-sp-list';
  listEl.hidden = isCollapsed;

  for (const item of items) {
    const rowEl = document.createElement('div');
    rowEl.className = `aispp-sp-item${item.active ? ' is-active' : ''}`;
    rowEl.dataset.aisppPinTarget = item.targetId;
    rowEl.dataset.aisppPinOriginal = item.originalId;

    const link = document.createElement('a');
    link.href = item.href;
    link.className = `aispp-sp-link${item.active ? ' is-active' : ''}`;
    link.title = item.title;
    link.dataset.aisppPinTarget = item.targetId;
    link.dataset.aisppPinOriginal = item.originalId;

    const iconSvg = createSidebarSvgIcon(SIDEBAR_PIN_SVG_PATH, 'aispp-sp-icon');

    const labelSpan = document.createElement('span');
    labelSpan.className = 'aispp-sp-label';
    labelSpan.textContent = item.label;

    link.append(iconSvg, labelSpan);

    const exactTargetActive =
      item.isTargetActive !== undefined ? item.isTargetActive : item.active;

    // Middle-click / modifier-click -> native browser link behavior;
    // Plain left-click -> preserve SPA navigation when a sidebar link exists or no-op if already on targetId.
    link.addEventListener('click', (e) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
        e.stopPropagation();
        return;
      }
      if (exactTargetActive) {
        e.preventDefault();
        return;
      }
      const existingSpaLink = findNativeSidebarLinkForChat(item.targetId);
      if (existingSpaLink) {
        e.preventDefault();
        existingSpaLink.click();
      }
    });

    rowEl.appendChild(link);

    // Sibling lineage inspector pill (NEVER nested inside <a>)
    if ((item.chainLength ?? 1) > 1 && item.lineagePillLabel) {
      const subRow = document.createElement('div');
      subRow.className = 'aispp-sp-sub';

      const toneClass =
        item.lineagePillTone === 'fixed'
          ? ' is-fixed'
          : item.lineagePillTone === 'viewing-older'
            ? ' is-viewing-older'
            : '';

      const chainBtn = document.createElement('button');
      chainBtn.type = 'button';
      chainBtn.className = `aispp-sp-chain-btn${toneClass}`;
      chainBtn.title = item.lineagePillTitle ?? 'Inspect or jump to any chat in this lineage';
      chainBtn.setAttribute('aria-haspopup', 'dialog');
      chainBtn.setAttribute('aria-expanded', 'false');
      chainBtn.dataset.aisppSidebarChainBtn = '1';
      chainBtn.dataset.aisppLineagePrompt = item.lineagePromptId ?? item.targetId;

      const chainIcon = createSidebarSvgIcon(SIDEBAR_CHAIN_SVG_PATH, 'aispp-sp-chain-icon');
      const chainText = document.createElement('span');
      chainText.textContent = item.lineagePillLabel;
      chainBtn.append(chainIcon, chainText);

      chainBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        sidebarPinsCallbacksMap.get(section!)?.onLineagePillClick?.(item, chainBtn);
      });

      subRow.appendChild(chainBtn);
      rowEl.appendChild(subRow);
    }

    listEl.appendChild(rowEl);
  }

  section.appendChild(listEl);

  if (section.parentElement !== anchor.container) {
    if (anchor.insertBefore && anchor.insertBefore.parentElement === anchor.container) {
      anchor.container.insertBefore(section, anchor.insertBefore);
    } else {
      anchor.container.prepend(section);
    }
  }

  return true;
}

const SIDEBAR_RECENTS_STYLE_ATTR = 'data-aispp-sidebar-recents-style';
const sidebarRecentsToggleCallbacksMap = new WeakMap<HTMLElement, SidebarHistoryRecentsCallbacks>();
const sidebarRecentsSectionCallbacksMap = new WeakMap<HTMLElement, SidebarHistoryRecentsCallbacks>();
const sidebarHistoryModifiedHosts = new Map<HTMLElement, string>();

export const SIDEBAR_RECENTS_CSS = `
button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"] {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  z-index: 10;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  margin: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: rgba(227, 227, 227, 0.66);
  font-family: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  user-select: none;
  transition: background 0.12s ease, color 0.12s ease;
}
button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"]:hover,
button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"][aria-expanded="true"] {
  background: rgba(255, 255, 255, 0.11);
  color: #ffffff;
}
button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"]:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 1px;
}

section[${SIDEBAR_RECENTS_ATTR}="1"] {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 2px 8px 8px 12px;
  padding: 5px 5px 4px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.035);
  border: 1px solid rgba(255, 255, 255, 0.075);
  font-family: inherit;
  box-sizing: border-box;
}
.aispp-sh-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 260px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.22) transparent;
}
.aispp-sh-list::-webkit-scrollbar {
  width: 5px;
}
.aispp-sh-list::-webkit-scrollbar-track {
  background: transparent;
}
.aispp-sh-list::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.2);
  border-radius: 999px;
}
.aispp-sh-item {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 5px 7px;
  border-radius: 8px;
  transition: background 0.12s ease;
}
.aispp-sh-item:hover {
  background: rgba(255, 255, 255, 0.07);
}
.aispp-sh-item.is-active {
  background: rgba(255, 255, 255, 0.1);
}
.aispp-sh-item.is-active::before {
  content: '';
  position: absolute;
  left: 1px;
  top: 6px;
  bottom: 6px;
  width: 3px;
  border-radius: 999px;
  background: #8ab4f8;
}
.aispp-sh-link,
.aispp-sh-link:visited,
.aispp-sh-link:link {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  color: #e3e3e3 !important;
  text-decoration: none !important;
  cursor: pointer;
}
.aispp-sh-item:hover .aispp-sh-link,
.aispp-sh-link:hover,
.aispp-sh-item.is-active .aispp-sh-link {
  color: #ffffff !important;
  text-decoration: none !important;
}
.aispp-sh-link:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 2px;
  border-radius: 6px;
}
.aispp-sh-title {
  flex: 1;
  min-width: 0;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 12.5px;
  line-height: 1.32;
  font-weight: 400;
  word-break: break-word;
}
.aispp-sh-item.is-active .aispp-sh-title {
  font-weight: 500;
}
.aispp-sh-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  margin-top: 2px;
  color: rgba(227, 227, 227, 0.5);
  font-size: 10.5px;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.aispp-sh-pin-icon {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
  opacity: 0.72;
}
.aispp-sh-sub {
  display: flex;
  align-items: center;
  padding-left: 1px;
}
.aispp-sh-chain-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(138, 180, 248, 0.38);
  background: rgba(138, 180, 248, 0.13);
  color: #8ab4f8;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.25;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.13s ease, border-color 0.13s ease, color 0.13s ease;
}
.aispp-sh-chain-btn:hover,
.aispp-sh-chain-btn.is-open {
  background: rgba(138, 180, 248, 0.25);
  border-color: rgba(138, 180, 248, 0.72);
  color: #aecbfa;
}
.aispp-sh-chain-btn:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 2px;
}
.aispp-sh-empty {
  padding: 8px 7px;
  font-size: 11.5px;
  line-height: 1.4;
  color: rgba(227, 227, 227, 0.56);
}
.aispp-sh-footer {
  margin-top: 3px;
  padding-top: 4px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.aispp-sh-footer-link,
.aispp-sh-footer-link:visited,
.aispp-sh-footer-link:link {
  display: block;
  padding: 4px 7px;
  border-radius: 7px;
  font-size: 11.5px;
  font-weight: 500;
  color: rgba(138, 180, 248, 0.9) !important;
  text-decoration: none !important;
  transition: background 0.12s ease, color 0.12s ease;
}
.aispp-sh-footer-link:hover {
  background: rgba(138, 180, 248, 0.12);
  color: #aecbfa !important;
  text-decoration: none !important;
}
.aispp-sh-footer-link:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 1px;
}
body.light-theme button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"],
html.light-theme button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"],
[data-theme="light"] button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"] {
  color: rgba(60, 64, 67, 0.72);
}
body.light-theme button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"]:hover,
body.light-theme button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"][aria-expanded="true"],
html.light-theme button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"]:hover,
html.light-theme button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"][aria-expanded="true"],
[data-theme="light"] button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"]:hover,
[data-theme="light"] button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"][aria-expanded="true"] {
  background: rgba(60, 64, 67, 0.1);
  color: #202124;
}
body.light-theme section[${SIDEBAR_RECENTS_ATTR}="1"],
html.light-theme section[${SIDEBAR_RECENTS_ATTR}="1"],
[data-theme="light"] section[${SIDEBAR_RECENTS_ATTR}="1"] {
  background: rgba(60, 64, 67, 0.04);
  border-color: rgba(60, 64, 67, 0.12);
}
body.light-theme .aispp-sh-item:hover,
html.light-theme .aispp-sh-item:hover,
[data-theme="light"] .aispp-sh-item:hover {
  background: rgba(60, 64, 67, 0.07);
}
body.light-theme .aispp-sh-item.is-active,
html.light-theme .aispp-sh-item.is-active,
[data-theme="light"] .aispp-sh-item.is-active {
  background: rgba(26, 115, 232, 0.1);
}
body.light-theme .aispp-sh-item.is-active::before,
html.light-theme .aispp-sh-item.is-active::before,
[data-theme="light"] .aispp-sh-item.is-active::before {
  background: #1a73e8;
}
body.light-theme .aispp-sh-link,
body.light-theme .aispp-sh-link:visited,
body.light-theme .aispp-sh-link:link,
html.light-theme .aispp-sh-link,
html.light-theme .aispp-sh-link:visited,
html.light-theme .aispp-sh-link:link,
[data-theme="light"] .aispp-sh-link,
[data-theme="light"] .aispp-sh-link:visited,
[data-theme="light"] .aispp-sh-link:link {
  color: #202124 !important;
}
body.light-theme .aispp-sh-meta,
body.light-theme .aispp-sh-empty,
html.light-theme .aispp-sh-meta,
html.light-theme .aispp-sh-empty,
[data-theme="light"] .aispp-sh-meta,
[data-theme="light"] .aispp-sh-empty {
  color: #5f6368;
}
body.light-theme .aispp-sh-chain-btn,
html.light-theme .aispp-sh-chain-btn,
[data-theme="light"] .aispp-sh-chain-btn {
  color: #1a73e8;
  border-color: rgba(26, 115, 232, 0.42);
  background: rgba(26, 115, 232, 0.1);
}
body.light-theme .aispp-sh-footer,
html.light-theme .aispp-sh-footer,
[data-theme="light"] .aispp-sh-footer {
  border-top-color: rgba(60, 64, 67, 0.12);
}
body.light-theme .aispp-sh-footer-link,
body.light-theme .aispp-sh-footer-link:visited,
body.light-theme .aispp-sh-footer-link:link,
html.light-theme .aispp-sh-footer-link,
html.light-theme .aispp-sh-footer-link:visited,
html.light-theme .aispp-sh-footer-link:link,
[data-theme="light"] .aispp-sh-footer-link,
[data-theme="light"] .aispp-sh-footer-link:visited,
[data-theme="light"] .aispp-sh-footer-link:link {
  color: #1a73e8 !important;
}
`;

function ensureSidebarRecentsStyle(): void {
  const existing = document.querySelector<HTMLStyleElement>(
    `style[${SIDEBAR_RECENTS_STYLE_ATTR}="1"]`
  );
  if (existing) {
    if (existing.textContent !== SIDEBAR_RECENTS_CSS) {
      existing.textContent = SIDEBAR_RECENTS_CSS;
    }
    return;
  }
  const parent = document.head || document.documentElement;
  if (!parent) return;
  const style = document.createElement('style');
  style.setAttribute(SIDEBAR_RECENTS_STYLE_ATTR, '1');
  style.textContent = SIDEBAR_RECENTS_CSS;
  parent.appendChild(style);
}

function restoreSidebarHistoryHostPositions(keepHost?: HTMLElement | null): void {
  for (const [host, prevPos] of Array.from(sidebarHistoryModifiedHosts.entries())) {
    if (host === keepHost && host.isConnected) continue;
    if (host.isConnected) {
      host.style.position = prevPos;
    }
    sidebarHistoryModifiedHosts.delete(host);
  }
}

function removeSidebarHistoryRecentsNodesOnly(): void {
  document.querySelectorAll(`button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"]`).forEach((el) => el.remove());
  document.querySelectorAll(`section[${SIDEBAR_RECENTS_ATTR}="1"]`).forEach((el) => el.remove());
  restoreSidebarHistoryHostPositions(null);
}

export function removeSidebarHistoryRecents(): void {
  removeSidebarHistoryRecentsNodesOnly();
  document.querySelectorAll(`style[${SIDEBAR_RECENTS_STYLE_ATTR}="1"]`).forEach((el) => el.remove());
}

/**
 * Mounts or updates the inline `History ▸` chevron toggle on AI Studio's native History
 * sidebar item and (when expanded) the collapsible recent-chats dropdown directly below it.
 * Cleanly hides both when the left sidebar is collapsed to icon-only mode.
 * Pure DOM construction; idempotent across Angular re-renders.
 */
export function mountSidebarHistoryRecents(
  items: readonly SidebarRecentItem[],
  callbacks: SidebarHistoryRecentsCallbacks
): boolean {
  const sidebar = findLeftSidebar();
  if (!sidebar || isLeftSidebarCollapsed(sidebar)) {
    removeSidebarHistoryRecentsNodesOnly();
    return false;
  }

  const historyItem = findSidebarHistoryNavItem(sidebar);
  if (!historyItem || !historyItem.parentElement) {
    removeSidebarHistoryRecentsNodesOnly();
    return false;
  }

  ensureSidebarRecentsStyle();
  restoreSidebarHistoryHostPositions(historyItem);

  const expanded = Boolean(callbacks.expanded);

  // Remove any stale chevron buttons on previous/detached Angular History nodes
  document
    .querySelectorAll<HTMLButtonElement>(`button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"]`)
    .forEach((btn) => {
      if (btn.parentElement !== historyItem) {
        btn.remove();
      }
    });

  // Ensure History row can position the right-aligned chevron cleanly
  if (!sidebarHistoryModifiedHosts.has(historyItem)) {
    const computedPos = getComputedStyle(historyItem).position;
    if (computedPos === 'static') {
      sidebarHistoryModifiedHosts.set(historyItem, historyItem.style.position);
      historyItem.style.position = 'relative';
    }
  }

  let toggleBtn = historyItem.querySelector<HTMLButtonElement>(
    `:scope > button[${SIDEBAR_HISTORY_TOGGLE_ATTR}="1"]`
  );
  if (!toggleBtn) {
    toggleBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-sh-toggle',
        'aria-controls': 'aispp-sh-dropdown',
        'aria-label': 'Toggle recent chats',
        title: 'Recent chats',
      },
      expanded ? '▾' : '▸'
    );
    toggleBtn.setAttribute(SIDEBAR_HISTORY_TOGGLE_ATTR, '1');
    toggleBtn.setAttribute('data-aispp-root', '1');

    toggleBtn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
    });
    toggleBtn.addEventListener('auxclick', (e) => {
      e.stopPropagation();
    });
    toggleBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const cb = sidebarRecentsToggleCallbacksMap.get(toggleBtn!);
      if (!cb) return;
      cb.onToggleExpanded(!cb.expanded);
    });

    historyItem.appendChild(toggleBtn);
  }

  sidebarRecentsToggleCallbacksMap.set(toggleBtn, callbacks);
  toggleBtn.setAttribute('aria-expanded', String(expanded));
  const glyph = expanded ? '▾' : '▸';
  if (toggleBtn.textContent !== glyph) {
    toggleBtn.textContent = glyph;
  }

  // Collapsed state: keep chevron mounted, remove dropdown section cleanly
  if (!expanded) {
    document.querySelectorAll(`section[${SIDEBAR_RECENTS_ATTR}="1"]`).forEach((el) => el.remove());
    return true;
  }

  const signature = JSON.stringify(
    items.map((it) => [
      it.promptId,
      it.title,
      it.href,
      it.ageText,
      it.chainCount,
      it.chainRootId ?? '',
      it.isActive,
      it.isTargetActive,
      it.isPinned,
    ])
  );

  // Deduplicate any stale sections
  const existingSections = Array.from(
    document.querySelectorAll<HTMLElement>(`section[${SIDEBAR_RECENTS_ATTR}="1"]`)
  );
  let section = existingSections[0] ?? null;
  for (let i = 1; i < existingSections.length; i++) {
    existingSections[i].remove();
  }

  const expectedParent = historyItem.parentElement;
  const alreadyPositioned =
    section !== null &&
    section.parentElement === expectedParent &&
    historyItem.nextElementSibling === section;

  if (section && alreadyPositioned && section.dataset.aisppRecentsSig === signature) {
    sidebarRecentsSectionCallbacksMap.set(section, callbacks);
    return true;
  }

  if (!section) {
    section = h('section', {
      id: 'aispp-sh-dropdown',
      'aria-label': 'Recent chats',
    });
    section.setAttribute(SIDEBAR_RECENTS_ATTR, '1');
    section.setAttribute('data-aispp-root', '1');
  } else {
    while (section.firstChild) {
      section.removeChild(section.firstChild);
    }
  }
  section.dataset.aisppRecentsSig = signature;
  sidebarRecentsSectionCallbacksMap.set(section, callbacks);

  const listEl = h('div', { className: 'aispp-sh-list' });

  if (items.length === 0) {
    listEl.appendChild(
      h('div', { className: 'aispp-sh-empty' }, 'Open History once to populate recent chats.')
    );
  } else {
    for (const item of items) {
      const rowEl = h('div', {
        className: `aispp-sh-item${item.isActive ? ' is-active' : ''}`,
        dataset: { aisppRecentPrompt: item.promptId },
      });

      const titleSpan = h('span', { className: 'aispp-sh-title' }, item.title);
      const metaSpan = h('span', { className: 'aispp-sh-meta' });

      if (item.isPinned) {
        const pinIcon = createSidebarSvgIcon(SIDEBAR_PIN_SVG_PATH, 'aispp-sh-pin-icon');
        const pinWrap = h(
          'span',
          {
            className: 'aispp-sh-pin',
            title: 'Pinned',
            'aria-label': 'Pinned',
          },
          pinIcon
        );
        metaSpan.appendChild(pinWrap);
      }

      if (item.ageText) {
        metaSpan.appendChild(h('span', { className: 'aispp-sh-age' }, item.ageText));
      }

      const link = h(
        'a',
        {
          href: item.href,
          className: `aispp-sh-link${item.isActive ? ' is-active' : ''}`,
          title: item.title,
          dataset: { aisppRecentPrompt: item.promptId },
        },
        titleSpan,
        metaSpan
      );

      // Middle-click / modifier-click -> native browser link behavior;
      // Plain left-click -> SPA link when present or no-op when already on this exact chat.
      link.addEventListener('click', (e) => {
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
          e.stopPropagation();
          return;
        }
        if (item.isTargetActive) {
          e.preventDefault();
          return;
        }
        const existingSpaLink = findNativeSidebarLinkForChat(item.promptId);
        if (existingSpaLink) {
          e.preventDefault();
          existingSpaLink.click();
        }
      });

      rowEl.appendChild(link);

      // Sibling lineage inspector pill (NEVER nested inside <a>)
      if (item.chainCount > 1) {
        const subRow = h('div', { className: 'aispp-sh-sub' });
        const chainBtn = h(
          'button',
          {
            type: 'button',
            className: 'aispp-sh-chain-btn',
            title: `Inspect all ${item.chainCount} chats in this lineage`,
            'aria-haspopup': 'dialog',
            'aria-expanded': 'false',
            dataset: {
              aisppSidebarRecentChainBtn: '1',
              aisppLineagePrompt: item.promptId,
            },
          },
          `⛓ ${item.chainCount} chats ▾`
        );

        chainBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          sidebarRecentsSectionCallbacksMap.get(section!)?.onLineagePillClick?.(item, chainBtn);
        });

        subRow.appendChild(chainBtn);
        rowEl.appendChild(subRow);
      }

      listEl.appendChild(rowEl);
    }
  }

  section.appendChild(listEl);

  const footerLink = h(
    'a',
    {
      href: '/library',
      className: 'aispp-sh-footer-link',
      title: 'View all chats in History',
    },
    'View all in History →'
  );
  footerLink.addEventListener('click', (e) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
      e.stopPropagation();
      return;
    }
    if (isLibraryRoute(location.pathname)) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    navigateToLibrary();
  });

  section.appendChild(h('div', { className: 'aispp-sh-footer' }, footerLink));

  if (!alreadyPositioned) {
    expectedParent.insertBefore(section, historyItem.nextSibling);
  }

  return true;
}

export function replacePromptRange(
  textarea: HTMLTextAreaElement,
  start: number,
  end: number,
  replacement: string,
  cursorOffset?: number
): boolean {
  if (!textarea || textarea.tagName !== 'TEXTAREA') return false;

  const current = textarea.value || '';
  const safeStart = Math.max(0, Math.min(current.length, Math.trunc(start)));
  const safeEnd = Math.max(safeStart, Math.min(current.length, Math.trunc(end)));
  const nextValue = `${current.slice(0, safeStart)}${replacement}${current.slice(safeEnd)}`;
  const relOffset = cursorOffset !== undefined ? cursorOffset : replacement.length;
  const caret = Math.max(0, Math.min(nextValue.length, safeStart + relOffset));

  const proto =
    textarea.ownerDocument?.defaultView?.HTMLTextAreaElement?.prototype ??
    window.HTMLTextAreaElement.prototype;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (nativeSetter) {
    nativeSetter.call(textarea, nextValue);
  } else {
    textarea.value = nextValue;
  }

  try {
    textarea.setSelectionRange(caret, caret);
  } catch {
    textarea.selectionStart = caret;
    textarea.selectionEnd = caret;
  }

  try {
    textarea.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertReplacementText',
        data: replacement,
      })
    );
  } catch {
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }
  textarea.dispatchEvent(new Event('change', { bubbles: true }));

  try {
    textarea.setSelectionRange(caret, caret);
  } catch {
    textarea.selectionStart = caret;
    textarea.selectionEnd = caret;
  }

  return true;
}

export function writePromptTextSync(el: HTMLElement, text: string): void {
  if (el.tagName === 'TEXTAREA') {
    const nativeSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value'
    )?.set;
    if (nativeSetter) {
      nativeSetter.call(el, text);
    } else {
      (el as HTMLTextAreaElement).value = text;
    }
  } else if (el.isContentEditable) {
    el.textContent = text;
  }

  // Angular-safe input + change events so reactive form controls & Run button update
  try {
    el.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: text,
      })
    );
  } catch {
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export async function waitForPromptTextarea(
  timeoutMs = 10_000,
  signal?: AbortSignal
): Promise<HTMLElement | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (signal?.aborted) return null;
    const el = findPromptTextarea();
    if (el) return el;
    await sleep(200, signal);
  }
  return null;
}

export async function waitForRunSettings(
  timeoutMs = 10_000,
  signal?: AbortSignal
): Promise<HTMLElement | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (signal?.aborted) return null;
    const panel = findRunSettingsPanel();
    if (panel) return panel;
    await sleep(250, signal);
  }
  return null;
}

export async function setPromptText(
  text: string,
  opts: SetPromptTextOptions = {}
): Promise<boolean> {
  const el = opts.el ?? (await waitForPromptTextarea(5000));
  if (!el) return false;

  const finalText = opts.append ? `${readPromptText(el)}${text}` : text;
  writePromptTextSync(el, finalText);
  if (opts.focus) {
    el.focus();
  }
  return true;
}

export async function submitPrompt(opts: SubmitPromptOptions = {}): Promise<boolean> {
  const waitMs = opts.waitForEnabledMs ?? 1500;
  const signal = opts.signal;
  const ta = findPromptTextarea();
  if (!ta || !readPromptText(ta).trim()) return false;

  const start = Date.now();
  while (Date.now() - start < waitMs) {
    if (signal?.aborted) return false;
    const runBtn = findRunButton();
    const canClick =
      runBtn && !runBtn.disabled && runBtn.getAttribute('aria-disabled') !== 'true';
    if (canClick) {
      notifyProgrammaticSubmit('programmatic');
      runBtn.click();
      return true;
    }
    await sleep(80, signal);
  }

  if (signal?.aborted) return false;
  ta.focus();
  notifyProgrammaticSubmit('programmatic');
  ta.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
  );
  return true;
}

export async function setThinkingLevel(
  panel: HTMLElement,
  targetLevel: string
): Promise<boolean> {
  if (!targetLevel) return false;
  const ctrl = findThinkingLevelControl(panel);
  if (!ctrl) return false;

  const current = readThinkingLevel(panel);
  if (current && current.toLowerCase() === targetLevel.toLowerCase()) return true;

  if (ctrl.tagName === 'SELECT') {
    const sel = ctrl as HTMLSelectElement;
    for (const opt of Array.from(sel.options)) {
      if ((opt.textContent || '').trim().toLowerCase() === targetLevel.toLowerCase()) {
        sel.value = opt.value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
    }
    return false;
  }

  ctrl.click();
  const start = Date.now();
  let options: HTMLElement[] = [];
  while (Date.now() - start < 1500) {
    options = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.cdk-overlay-container mat-option, .cdk-overlay-container [role="option"]'
      )
    );
    if (options.length > 0) break;
    await sleep(80);
  }

  if (options.length > 0) {
    const targetLower = targetLevel.toLowerCase();
    const match =
      options.find((o) => (o.textContent || '').trim().toLowerCase() === targetLower) ||
      options.find((o) => (o.textContent || '').trim().toLowerCase().startsWith(targetLower));

    if (match) {
      match.click();
      await sleep(150);
      return true;
    }
  }

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  return false;
}

export async function ensureToolsExpanded(panel: HTMLElement): Promise<void> {
  const toggleMap = findToolToggleMap(panel);
  if (Object.keys(toggleMap).length > 0) return;

  const headers = panel.querySelectorAll<HTMLElement>(
    'button, [role="button"], mat-expansion-panel-header'
  );
  for (const header of headers) {
    if ((header.textContent || '').trim().toLowerCase() === 'tools') {
      header.click();
      await sleep(250);
      break;
    }
  }
}

export async function setToolToggle(
  toggle: HTMLElement,
  desiredState: boolean
): Promise<boolean> {
  const currentState = getToggleState(toggle);
  if (currentState === null) return false;
  if (currentState === desiredState) return true;
  toggle.click();
  await sleep(140);
  return getToggleState(toggle) === desiredState;
}

export async function waitForStreamComplete(
  opts: WaitForStreamOptions = {}
): Promise<StreamCompleteResult> {
  const timeoutMs = opts.timeoutMs ?? 180_000;
  const settleMs = Math.max(0, opts.settleMs ?? 1_500);
  const footerFallbackMs = Math.max(settleMs, opts.footerFallbackMs ?? 5_000);
  const pollIntervalMs = Math.max(20, opts.pollIntervalMs ?? 150);
  const signal = opts.signal;

  if (signal?.aborted) return { completed: false, turnEl: null, text: '' };

  const startTime = Date.now();
  const initialTurns = findModelTurns();
  const initialTurnCount = opts.initialTurnCount ?? initialTurns.length;
  const initialLastTurnEl =
    opts.initialLastTurnEl !== undefined
      ? opts.initialLastTurnEl
      : initialTurns.length > 0
        ? initialTurns[initialTurns.length - 1]
        : null;

  const getNewModelTurn = (): Element | null => {
    const turns = findModelTurns();
    if (turns.length === 0) return null;
    const latest = turns[turns.length - 1];
    if (turns.length > initialTurnCount) return latest;
    if (initialLastTurnEl !== null && latest !== initialLastTurnEl) return latest;
    return null;
  };

  const readReplyText = (turnEl: Element): string => {
    if (opts.skipCodeBlocks) {
      return extractCleanResponse(turnEl, { skipCodeBlocks: true, raw: true });
    }
    return (
      extractResponseMarkdown(turnEl) ||
      extractCleanResponse(turnEl, { skipCodeBlocks: false, raw: true })
    );
  };

  let trackedTurnEl: Element | null = null;
  let lastText = '';
  let lastTextLen = 0;
  let stableSince: number | null = null;

  while (Date.now() - startTime < timeoutMs) {
    if (signal?.aborted) return { completed: false, turnEl: null, text: '' };

    const newTurn = getNewModelTurn();
    if (opts.shouldInterrupt?.(newTurn)) {
      return { completed: false, turnEl: newTurn, text: '' };
    }

    const generating = isGenerating();

    // Exit early on a real inline turn error when generation is no longer active
    if (!generating && newTurn && inspectTurnError(newTurn)?.isError) {
      return {
        completed: true,
        turnEl: newTurn,
        text: extractCleanResponse(newTurn, {
          skipCodeBlocks: opts.skipCodeBlocks ?? false,
          raw: true,
        }),
      };
    }

    if (generating) {
      stableSince = null;
      if (newTurn) {
        const currentText = readReplyText(newTurn);
        trackedTurnEl = newTurn;
        lastText = currentText;
        lastTextLen = currentText.length;
      }
    } else if (!newTurn) {
      stableSince = null;
      trackedTurnEl = null;
      lastText = '';
      lastTextLen = 0;
    } else {
      const currentText = readReplyText(newTurn);
      if (currentText.length === 0) {
        // Still thinking (ms-thought-chunk only) or empty turn placeholder
        stableSince = null;
        trackedTurnEl = newTurn;
        lastText = '';
        lastTextLen = 0;
      } else if (
        newTurn !== trackedTurnEl ||
        currentText.length !== lastTextLen ||
        currentText !== lastText
      ) {
        // Text grew or changed by even 1 char -> reset stability timer immediately
        trackedTurnEl = newTurn;
        lastText = currentText;
        lastTextLen = currentText.length;
        stableSince = Date.now();
      } else {
        if (stableSince === null) {
          stableSince = Date.now();
        }
        const stableForMs = Date.now() - stableSince;
        const hasFooter = hasCompletedModelTurnFooter(newTurn);
        if (
          (hasFooter && stableForMs >= settleMs) ||
          (!hasFooter && stableForMs >= footerFallbackMs)
        ) {
          return {
            completed: true,
            turnEl: newTurn,
            text: currentText,
          };
        }
      }
    }

    await sleep(pollIntervalMs, signal);
  }

  const finalTurn = getNewModelTurn();
  return {
    completed: false,
    turnEl: finalTurn,
    text: finalTurn ? readReplyText(finalTurn) : '',
  };
}

export function getModelTurns(): Element[] {
  return findModelTurns();
}

export function getLastResponseText(opts: CleanResponseOptions = {}): string {
  const turns = findModelTurns();
  if (turns.length === 0) return '';
  return extractCleanResponse(turns[turns.length - 1], opts);
}

export function getLastResponseMarkdown(
  opts: { preferredRawMarkdown?: string } = {}
): string {
  const turns = findModelTurns();
  const domMd = turns.length > 0 ? extractResponseMarkdown(turns[turns.length - 1]) : '';
  const rpcRaw = opts.preferredRawMarkdown ? opts.preferredRawMarkdown.trim() : '';
  if (rpcRaw) {
    const unwrappedRpc = unwrapSingleFencedBlock(
      rpcRaw.startsWith(")]}'") || rpcRaw.startsWith('{') || rpcRaw.startsWith('[')
        ? extractMarkdownFromRpcPayload(rpcRaw) || rpcRaw
        : rpcRaw
    );
    if (
      unwrappedRpc &&
      !isTimestampOrChromeOnly(unwrappedRpc) &&
      (domMd.length === 0 || isTimestampOrChromeOnly(domMd) || unwrappedRpc.length >= domMd.length * 0.85)
    ) {
      return unwrappedRpc;
    }
  }
  return domMd;
}

export async function navigateToNewChat(opts: NavigateNewChatOptions = {}): Promise<boolean> {
  const waitMs = opts.waitForReadyMs ?? 10_000;
  const signal = opts.signal;

  if (opts.model) {
    const url = new URL('/prompts/new_chat', location.origin);
    url.searchParams.set('model', opts.model);
    location.assign(url.toString());
    return true;
  }

  // Try clicking AI Studio's Playground / New Chat button for smooth SPA navigation
  const sidebar = findLeftSidebar();
  let clicked = false;
  if (sidebar) {
    const items = getSidebarItemCandidates(sidebar);
    const playgroundBtn = items.find((el) => getCleanSidebarLabel(el) === 'playground');
    if (playgroundBtn) {
      playgroundBtn.click();
      clicked = true;
    }
  }

  if (!clicked) {
    const newChatBtn = document.querySelector<HTMLElement>(
      'a[href*="/prompts/new_chat"], button[aria-label*="New chat" i], button[aria-label*="Create new prompt" i]'
    );
    if (newChatBtn) {
      newChatBtn.click();
      clicked = true;
    }
  }

  if (!clicked) {
    location.assign(`${location.origin}/prompts/new_chat`);
    return true;
  }

  const start = Date.now();
  while (Date.now() - start < waitMs) {
    if (signal?.aborted) return false;
    if (isNewChatPath() && findPromptTextarea()) {
      await sleep(250, signal);
      return true;
    }
    await sleep(180, signal);
  }
  return Boolean(findPromptTextarea());
}

export function navigateToLibrary(): boolean {
  if (isLibraryRoute(location.pathname)) {
    return true;
  }

  const sidebar = findLeftSidebar();
  if (sidebar) {
    const items = getSidebarItemCandidates(sidebar);
    const historyBtn = items.find((el) => {
      const label = getCleanSidebarLabel(el);
      return label === 'history' || label === 'my library' || label === 'library';
    });
    if (historyBtn) {
      historyBtn.click();
      return true;
    }
  }

  const nativeLinks = Array.from(
    document.querySelectorAll<HTMLAnchorElement>(
      'a[href="/library"], a[href$="/library"], a[href="/app/library"]'
    )
  );
  for (const link of nativeLinks) {
    if (link.closest('#aispp-shadow-host, [data-aispp-root="1"]')) continue;
    link.click();
    return true;
  }

  try {
    location.assign('/library');
    return true;
  } catch {
    return false;
  }
}

export function navigateToPrompt(chatId: string): boolean {
  const id = (chatId ?? '').trim();
  if (!id) return false;
  const targetPath = `/prompts/${encodeURIComponent(id)}`;

  const sidebarLink = findNativeSidebarLinkForChat(id);
  if (sidebarLink) {
    sidebarLink.click();
    return true;
  }

  const nativeLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/prompts/"]'));
  for (const link of nativeLinks) {
    if (link.closest('#aispp-shadow-host, [data-aispp-root="1"]')) continue;
    const href = link.getAttribute('href') || '';
    if (href === targetPath || href.endsWith(targetPath)) {
      link.click();
      return true;
    }
  }

  try {
    location.assign(targetPath);
    return true;
  } catch {
    return false;
  }
}

export function scrubPromptBoxOverlays(killClass: string): number {
  const box = findPromptBoxContainer();
  if (!box) return 0;

  const boxRect = box.getBoundingClientRect();
  if (boxRect.width < 100 || boxRect.height < 40) return 0;

  const toHide = new Set<Element>();

  // Phase 1: Read layout & styles without writing classes (eliminates interleaved forced reflows)
  // 1. Collect any large <canvas> inside the prompt box (frost / diorama renderer)
  const canvases = box.querySelectorAll('canvas');
  for (const c of canvases) {
    if (c.classList.contains(killClass)) continue;
    const r = c.getBoundingClientRect();
    const coversBox =
      r.width >= boxRect.width * 0.45 ||
      r.height >= boxRect.height * 0.45 ||
      c.width >= 200;
    if (coversBox) {
      toHide.add(c);
    }
  }

  // 2. Collect any non-interactive absolute/fixed overlay covering the prompt box
  const children = box.querySelectorAll('*');
  for (const el of children) {
    if (toHide.has(el) || el.classList.contains(killClass)) continue;
    const tag = el.tagName;
    if (
      tag === 'TEXTAREA' ||
      tag === 'INPUT' ||
      tag === 'BUTTON' ||
      tag === 'STYLE' ||
      tag === 'SCRIPT' ||
      el.hasAttribute('contenteditable') ||
      el.querySelector('textarea, input, button, [contenteditable]')
    ) {
      continue;
    }

    const style = getComputedStyle(el);
    if (style.position !== 'absolute' && style.position !== 'fixed') continue;

    const r = el.getBoundingClientRect();
    const isFullOverlay =
      r.width >= boxRect.width * 0.65 && r.height >= boxRect.height * 0.65;
    if (!isFullOverlay) continue;

    const hasVisualFx =
      tag === 'CANVAS' ||
      tag === 'SVG' ||
      tag === 'VIDEO' ||
      tag === 'IMG' ||
      Boolean(el.querySelector('canvas, svg, video, img')) ||
      (style.backdropFilter && style.backdropFilter !== 'none') ||
      (style.backgroundImage && style.backgroundImage !== 'none');

    if (hasVisualFx) {
      toHide.add(el);
    }
  }

  // Phase 2: Batch all class writes after reads
  for (const el of toHide) {
    el.classList.add(killClass);
  }

  return toHide.size;
}

export const BUILTIN_AI_STUDIO_MODELS: readonly AvailableModelOption[] = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    aliases: ['neon', '4-neon', 'gemini-neon', 'g4n'],
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    aliases: ['carbon', '4-carbon', 'gemini-carbon', 'g4c'],
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    aliases: ['hydrogen', 'hyd', '4-hydrogen', 'gemini-hydrogen', 'g4h'],
  },
  {
    id: 'gemini-4-argon',
    label: 'Gemini 4 Argon',
    aliases: ['argon', '4-argon', 'gemini-argon', 'g4a'],
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    aliases: ['helium', 'hel'],
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    aliases: ['3.8', '3.8-flash', 'flash-3.8', 'flash'],
  },
  {
    id: 'gemini-omni-1.2-flash',
    label: 'Gemini Omni 1.2 Flash',
    aliases: ['omni', '1.2', 'omni-1.2', 'omni-flash'],
  },
  {
    id: 'gemini-decision-2',
    label: 'Gemini Decision 2',
    aliases: ['decision', 'decision-2', 'gemini-decision'],
  },
  {
    id: 'gemini-2.5-pro',
    label: 'Gemini 2.5 Pro',
    aliases: ['2.5-pro', '2.5', 'pro'],
  },
  {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    aliases: ['2.5-flash', '2.5', 'flash'],
  },
  {
    id: 'gemini-2.5-flash-lite',
    label: 'Gemini 2.5 Flash-Lite',
    aliases: ['2.5-flash-lite', 'flash-lite', 'lite'],
  },
];

const BUILTIN_MODELS_BY_ID = new Map<string, AvailableModelOption>(
  BUILTIN_AI_STUDIO_MODELS.map((m) => [m.id, m])
);

const observedModelsCache = new Map<string, AvailableModelOption>();

export function clearObservedModelsCache(): void {
  observedModelsCache.clear();
}

function formatFallbackModelLabel(id: string): string {
  const builtin = BUILTIN_MODELS_BY_ID.get(id);
  if (builtin) return builtin.label;
  return id
    .split('-')
    .map((part) => (part ? `${part[0].toUpperCase()}${part.slice(1)}` : ''))
    .join(' ');
}

function resolveModelDisplayLabel(id: string, candidateLabel?: string | null): string {
  const builtin = BUILTIN_MODELS_BY_ID.get(id);
  const trimmed = stripModelBadgeText(candidateLabel || '');
  if (
    trimmed &&
    trimmed.length <= 64 &&
    trimmed.toLowerCase() !== id.toLowerCase() &&
    !trimmed.toLowerCase().includes(`${id.toLowerCase()}`)
  ) {
    return trimmed;
  }
  if (builtin) return builtin.label;
  return trimmed && trimmed.length <= 64 ? trimmed : formatFallbackModelLabel(id);
}

function recordObservedModel(opt: AvailableModelOption): AvailableModelOption | null {
  const id = normalizeModelId(opt.id);
  if (!id || id === 'unknown') return null;
  const builtin = BUILTIN_MODELS_BY_ID.get(id);
  const label = resolveModelDisplayLabel(id, opt.label);
  const aliasSet = new Set<string>();
  for (const a of builtin?.aliases ?? []) aliasSet.add(a);
  for (const a of opt.aliases ?? []) aliasSet.add(a);
  const merged: AvailableModelOption = {
    id,
    label,
    ...(aliasSet.size > 0 ? { aliases: Array.from(aliasSet) } : {}),
  };
  observedModelsCache.set(id, merged);
  return merged;
}

const LEGACY_MODEL_OPTION_SELECTOR = [
  '.cdk-overlay-container mat-option',
  '.cdk-overlay-container [role="option"]',
  '.cdk-overlay-container [role="menuitem"]',
  '.cdk-overlay-container button.model-option',
  '.cdk-overlay-container [class*="model-option"]',
  '.cdk-overlay-container [class*="model-card"]',
  '.cdk-overlay-container [data-model-id]',
  'mat-option[data-model-id]',
].join(', ');

interface LiveModelOptionCandidate {
  id: string;
  label: string;
  clickTarget: HTMLElement;
  rowEl: HTMLElement;
  isCarouselRow: boolean;
}

function readOptionModelInfo(el: HTMLElement): AvailableModelOption | null {
  if (el.closest('#aispp-shadow-host, [data-aispp-root="1"]')) return null;
  const rawAttr =
    el.getAttribute('data-model-id') ||
    el.getAttribute('data-value') ||
    el.getAttribute('value') ||
    '';
  const id =
    (rawAttr ? extractModelIdFromText(rawAttr) || normalizeModelId(rawAttr) : null) ||
    extractModelIdFromElement(el);
  if (!id || id === 'unknown') return null;

  // Prefer explicit card title node when present so adjacent subtitle/description text never mashes together
  const titleNode = el.querySelector<HTMLElement>(
    '.title, .model-title, [class*="model-name"], h3, h4, strong'
  );
  const titleTxt = titleNode ? stripModelBadgeText(titleNode.textContent || '') : '';

  const firstLine =
    titleTxt ||
    stripModelBadgeText(
      (el.textContent || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean) || ''
    ) ||
    id;
  const label = firstLine.length <= 64 ? firstLine : resolveModelDisplayLabel(id, firstLine);
  return { id, label };
}

function queryLiveModelOptionCandidates(): LiveModelOptionCandidate[] {
  // Primary path: AI Studio's live `ms-model-carousel.in-model-selector` drawer rows -> `button.content-button`
  const carouselRows = findModelCarouselRows();
  if (carouselRows.length > 0) {
    const out: LiveModelOptionCandidate[] = [];
    for (const row of carouselRows) {
      const info = readCarouselRowModelInfo(row);
      if (info) {
        out.push({
          id: info.id,
          label: info.label,
          clickTarget: info.clickTarget,
          rowEl: info.rowEl,
          isCarouselRow: true,
        });
      }
    }
    if (out.length > 0) return out;
  }

  // Fallback path: legacy `.cdk-overlay-container` `[role="option"]` / `mat-option` markup
  const raw = Array.from(document.querySelectorAll<HTMLElement>(LEGACY_MODEL_OPTION_SELECTOR)).filter(
    (el) => !el.closest('#aispp-shadow-host, [data-aispp-root="1"]') && !el.closest('ms-model-carousel')
  );
  const innermost = raw.filter((el) => !raw.some((other) => other !== el && el.contains(other)));
  const legacy: LiveModelOptionCandidate[] = [];
  for (const el of innermost) {
    const info = readOptionModelInfo(el);
    if (info) {
      legacy.push({
        id: info.id,
        label: info.label,
        clickTarget: el,
        rowEl: el,
        isCarouselRow: false,
      });
    }
  }
  return legacy;
}

function observeCurrentlyRenderedModels(): void {
  const candidates = queryLiveModelOptionCandidates();
  for (const c of candidates) {
    recordObservedModel({ id: c.id, label: c.label });
  }

  const ctrl = findModelSelectorControl();
  if (ctrl && ctrl.tagName === 'SELECT') {
    const sel = ctrl as HTMLSelectElement;
    for (const opt of Array.from(sel.options)) {
      const info = readOptionModelInfo(opt);
      if (info) recordObservedModel(info);
    }
  }
}

function focusPromptComposer(): void {
  const ta = getPromptInputElement(document) ?? findPromptTextarea();
  if (ta && ta.isConnected) {
    try {
      ta.focus();
    } catch {
      // Ignore focus failures in detached/restricted environments
    }
  }
}

/**
 * Returns an instant synchronous list of available AI Studio models combining:
 * (a) live models passively observed/cached from AI Studio's model selector DOM,
 * (b) the current active model read from the page, and
 * (c) the built-in catalog of current AI Studio models with readable labels & aliases.
 */
export function getAvailableModels(): AvailableModelOption[] {
  observeCurrentlyRenderedModels();

  const merged = new Map<string, AvailableModelOption>();
  const add = (opt: AvailableModelOption): void => {
    const id = normalizeModelId(opt.id);
    if (!id || id === 'unknown' || merged.has(id)) return;
    const builtin = BUILTIN_MODELS_BY_ID.get(id);
    const aliasSet = new Set<string>();
    for (const a of opt.aliases ?? []) aliasSet.add(a);
    for (const a of builtin?.aliases ?? []) aliasSet.add(a);
    merged.set(id, {
      id,
      label: resolveModelDisplayLabel(id, opt.label),
      ...(aliasSet.size > 0 ? { aliases: Array.from(aliasSet) } : {}),
    });
  };

  for (const cached of observedModelsCache.values()) {
    add(cached);
  }

  const activeId = readModelForMeter('unknown');
  if (activeId && activeId !== 'unknown' && !merged.has(activeId)) {
    add({
      id: activeId,
      label: resolveModelDisplayLabel(activeId, readActiveModelLabel()),
    });
  }

  for (const builtin of BUILTIN_AI_STUDIO_MODELS) {
    add(builtin);
  }

  return Array.from(merged.values());
}

function closeOverlayMenuCleanly(ctrl?: HTMLElement | null): void {
  const drawer = findModelSelectionDrawer();
  if (drawer) {
    drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

  if (isModelSelectionDrawerOpen()) {
    const closeBtn = findModelDrawerCloseButton();
    if (closeBtn) {
      closeBtn.click();
      return;
    }
  }

  const backdrop = document.querySelector<HTMLElement>('.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop');
  if (backdrop) {
    backdrop.click();
  } else if (ctrl && ctrl.getAttribute('aria-expanded') === 'true') {
    ctrl.click();
  }
}

export async function listAvailableModels(
  opts: { signal?: AbortSignal } = {}
): Promise<AvailableModelOption[]> {
  const signal = opts.signal;
  if (signal?.aborted) return [];

  const ctrl = findModelSelectorControl();
  if (!ctrl) return [];

  const dedupe = (items: AvailableModelOption[]): AvailableModelOption[] => {
    const map = new Map<string, AvailableModelOption>();
    for (const item of items) {
      if (!map.has(item.id)) map.set(item.id, item);
    }
    return Array.from(map.values());
  };

  if (ctrl.tagName === 'SELECT') {
    const sel = ctrl as HTMLSelectElement;
    const out: AvailableModelOption[] = [];
    for (const opt of Array.from(sel.options)) {
      const info = readOptionModelInfo(opt);
      if (info) {
        recordObservedModel(info);
        out.push(info);
      }
    }
    return dedupe(out);
  }

  const alreadyOpen = queryLiveModelOptionCandidates();
  let openedByUs = false;
  let candidates = alreadyOpen;

  if (candidates.length === 0) {
    ctrl.click();
    openedByUs = true;
    const start = Date.now();
    while (Date.now() - start < 1500) {
      if (signal?.aborted) break;
      candidates = queryLiveModelOptionCandidates();
      if (candidates.length > 0) break;
      await sleep(75, signal);
    }
  }

  const found: AvailableModelOption[] = [];
  for (const c of candidates) {
    const recorded = recordObservedModel({ id: c.id, label: c.label });
    found.push(recorded ?? { id: c.id, label: c.label });
  }

  if (openedByUs) {
    closeOverlayMenuCleanly(ctrl);
    await sleep(60, signal);
  }

  return dedupe(found);
}

function isTargetModelCurrentlyActive(targetId: string, targetLabel?: string | null): boolean {
  const currentId = readModelForMeter('unknown');
  if (currentId !== 'unknown' && currentId === targetId) {
    return true;
  }
  const activeLabelRaw = readActiveModelLabel();
  if (!activeLabelRaw) return false;

  const cleanActive = stripModelBadgeText(activeLabelRaw);
  const cleanActiveLower = cleanActive.toLowerCase();
  if (normalizeModelId(cleanActive) === targetId) {
    return true;
  }
  const parsedFromLabel = extractModelIdFromText(activeLabelRaw);
  if (parsedFromLabel && parsedFromLabel === targetId) {
    return true;
  }
  const cleanTargetLabel = stripModelBadgeText(
    targetLabel || BUILTIN_MODELS_BY_ID.get(targetId)?.label || ''
  ).toLowerCase();
  if (cleanTargetLabel && cleanActiveLower === cleanTargetLabel) {
    return true;
  }
  return false;
}

function findMatchingModelCandidate(
  candidates: readonly LiveModelOptionCandidate[],
  targetId: string,
  targetLabel?: string | null
): LiveModelOptionCandidate | null {
  // Pass 1: Exact normalized model ID match against span.model-subtitle / extracted ID
  const byId = candidates.find((c) => normalizeModelId(c.id) === targetId);
  if (byId) return byId;

  // Pass 2: Normalized display label match (stripping badges like "• New" / "Paid")
  const cleanTargetLabel = stripModelBadgeText(
    targetLabel || BUILTIN_MODELS_BY_ID.get(targetId)?.label || ''
  ).toLowerCase();
  if (cleanTargetLabel) {
    const byLabel = candidates.find((c) => {
      const cleanCand = stripModelBadgeText(c.label).toLowerCase();
      return cleanCand === cleanTargetLabel || normalizeModelId(cleanCand) === targetId;
    });
    if (byLabel) return byLabel;
  }

  // Pass 3: Alias / substring fallback
  const builtin = BUILTIN_MODELS_BY_ID.get(targetId);
  const aliases = (builtin?.aliases ?? []).map((a) => a.toLowerCase());
  const spacedId = targetId.replace(/-/g, ' ');
  return (
    candidates.find((c) => {
      const candId = c.id.toLowerCase();
      const candLabel = stripModelBadgeText(c.label).toLowerCase();
      const rowTxt = (c.clickTarget.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (candId.includes(targetId) || candLabel.includes(spacedId) || rowTxt.includes(targetId)) {
        return true;
      }
      if (cleanTargetLabel && (candLabel.includes(cleanTargetLabel) || rowTxt.includes(cleanTargetLabel))) {
        return true;
      }
      return aliases.some(
        (alias) => alias.length >= 4 && (candId === alias || candLabel === alias)
      );
    }) ?? null
  );
}

async function searchDrawerForCandidate(
  targetId: string,
  targetLabel: string | undefined,
  signal?: AbortSignal
): Promise<LiveModelOptionCandidate | null> {
  const searchInput = findModelDrawerSearchInput();
  if (!searchInput) return null;

  const cleanLabel = stripModelBadgeText(targetLabel || '');
  const queries: string[] = [targetId];
  if (cleanLabel && cleanLabel.toLowerCase() !== targetId.toLowerCase()) {
    queries.push(cleanLabel);
  }

  for (const query of queries) {
    if (signal?.aborted) return null;
    writeInputValueSync(searchInput, query);

    const waitMs = query === targetId ? 900 : 700;
    const waitStart = Date.now();
    while (Date.now() - waitStart < waitMs) {
      if (signal?.aborted) return null;
      const candidates = queryLiveModelOptionCandidates();
      for (const c of candidates) {
        recordObservedModel({ id: c.id, label: c.label });
      }
      const match = findMatchingModelCandidate(candidates, targetId, targetLabel);
      if (match) return match;
      await sleep(50, signal);
    }
  }

  return null;
}

async function switchModelDetailed(
  targetModelId: string,
  opts: { signal?: AbortSignal; targetLabel?: string; control?: HTMLElement | null } = {}
): Promise<{
  ok: boolean;
  alreadyActive?: boolean;
  matchedLabel?: string;
  reason?: string;
}> {
  const signal = opts.signal;
  const target = normalizeModelId(targetModelId);
  if (!target || target === 'unknown') {
    return { ok: false, reason: 'Invalid model ID' };
  }
  if (signal?.aborted) {
    return { ok: false, reason: 'Cancelled' };
  }

  if (isTargetModelCurrentlyActive(target, opts.targetLabel)) {
    return {
      ok: true,
      alreadyActive: true,
      matchedLabel: resolveModelDisplayLabel(target, opts.targetLabel ?? readActiveModelLabel()),
    };
  }

  const ctrl = opts.control ?? findModelSelectorControl();
  if (!ctrl) {
    return { ok: false, reason: 'Model selector not found on this page' };
  }

  if (ctrl.tagName === 'SELECT') {
    const sel = ctrl as HTMLSelectElement;
    const selectCandidates: LiveModelOptionCandidate[] = [];
    for (const o of Array.from(sel.options)) {
      const info = readOptionModelInfo(o);
      if (info) {
        recordObservedModel(info);
        selectCandidates.push({
          id: info.id,
          label: info.label,
          clickTarget: o,
          rowEl: o,
          isCarouselRow: false,
        });
      }
    }
    const match = findMatchingModelCandidate(selectCandidates, target, opts.targetLabel);
    if (!match) {
      return { ok: false, reason: 'Model not available in AI Studio selector' };
    }
    const optEl = match.clickTarget as HTMLOptionElement;
    sel.value = optEl.value;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(100, signal);
    const verified = isTargetModelCurrentlyActive(target, match.label) || sel.value === optEl.value;
    return verified
      ? {
          ok: true,
          matchedLabel: resolveModelDisplayLabel(target, match.label || opts.targetLabel),
        }
      : { ok: false, reason: 'Model switch did not take effect' };
  }

  let openedByUs = false;
  let candidates = queryLiveModelOptionCandidates();
  if (candidates.length === 0) {
    ctrl.click();
    openedByUs = true;
    const start = Date.now();
    let drawerWithSearchSince: number | null = null;
    while (Date.now() - start < 1800) {
      if (signal?.aborted) {
        closeOverlayMenuCleanly(ctrl);
        return { ok: false, reason: 'Cancelled' };
      }
      candidates = queryLiveModelOptionCandidates();
      if (candidates.length > 0) break;
      if (isModelSelectionDrawerOpen() && findModelDrawerSearchInput()) {
        if (drawerWithSearchSince === null) {
          drawerWithSearchSince = Date.now();
        } else if (Date.now() - drawerWithSearchSince >= 250) {
          break;
        }
      }
      await sleep(60, signal);
    }
  }

  if (candidates.length === 0 && !isModelSelectionDrawerOpen()) {
    if (openedByUs) closeOverlayMenuCleanly(ctrl);
    return { ok: false, reason: 'Model picker drawer did not open' };
  }

  for (const c of candidates) {
    recordObservedModel({ id: c.id, label: c.label });
  }

  // Fast path: target is already present in the rendered list
  let match = findMatchingModelCandidate(candidates, target, opts.targetLabel);

  // Search-input fallback: type target model ID/label into drawer search box when not visible on current tab
  if (!match) {
    match = await searchDrawerForCandidate(target, opts.targetLabel, signal);
  }

  if (!match) {
    if (openedByUs || isModelSelectionDrawerOpen()) {
      closeOverlayMenuCleanly(ctrl);
    }
    return { ok: false, reason: 'Model is not available in AI Studio’s current list' };
  }

  // Scroll the exact `button.content-button` (or legacy option) into view and click cleanly
  if (typeof match.clickTarget.scrollIntoView === 'function') {
    try {
      match.clickTarget.scrollIntoView({ block: 'nearest' });
    } catch {
      // Ignore in environments without scrollIntoView options support
    }
  }
  match.clickTarget.click();

  const resolvedTargetLabel = resolveModelDisplayLabel(target, match.label || opts.targetLabel);
  const verifyStart = Date.now();
  let matchedDomSince: number | null = null;

  while (Date.now() - verifyStart < 2000) {
    if (signal?.aborted) return { ok: false, reason: 'Cancelled' };

    const domMatched = isTargetModelCurrentlyActive(target, match.label || opts.targetLabel);
    const drawerOpen = isModelSelectionDrawerOpen();

    if (domMatched) {
      if (!drawerOpen) {
        return {
          ok: true,
          matchedLabel: resolvedTargetLabel,
        };
      }
      if (matchedDomSince === null) {
        matchedDomSince = Date.now();
      } else if (Date.now() - matchedDomSince >= 350) {
        closeOverlayMenuCleanly(ctrl);
        return {
          ok: true,
          matchedLabel: resolvedTargetLabel,
        };
      }
    }

    await sleep(60, signal);
  }

  if (isTargetModelCurrentlyActive(target, match.label || opts.targetLabel)) {
    if (isModelSelectionDrawerOpen()) {
      closeOverlayMenuCleanly(ctrl);
    }
    return {
      ok: true,
      matchedLabel: resolvedTargetLabel,
    };
  }

  if (openedByUs || isModelSelectionDrawerOpen()) {
    closeOverlayMenuCleanly(ctrl);
  }
  return { ok: false, reason: 'Timed out waiting for AI Studio to switch model' };
}

export async function switchModel(
  targetModelId: string,
  opts: { signal?: AbortSignal } = {}
): Promise<boolean> {
  const res = await switchModelDetailed(targetModelId, opts);
  return res.ok;
}

/**
 * Switches AI Studio's active model cleanly from a `/model <query>` selection:
 * - Expands a collapsed Run Settings panel when needed and restores its collapsed state afterward.
 * - Refreshes the cached available models from AI Studio's live dropdown while open.
 * - Returns focus to the prompt composer afterward.
 */
export async function switchModelByQuery(
  target: { id: string; label: string },
  opts: { signal?: AbortSignal } = {}
): Promise<SwitchModelByQueryResult> {
  const signal = opts.signal;
  const targetId = normalizeModelId(target?.id);
  if (!targetId || targetId === 'unknown') {
    return { ok: false, reason: 'Invalid model identifier' };
  }
  if (signal?.aborted) {
    return { ok: false, reason: 'Cancelled' };
  }

  const fallbackLabel = resolveModelDisplayLabel(targetId, target?.label);

  // Fast path: already using this model
  if (isTargetModelCurrentlyActive(targetId, target?.label)) {
    focusPromptComposer();
    return {
      ok: true,
      modelLabel: fallbackLabel,
      alreadyActive: true,
    };
  }

  const wasCollapsed = isRunSettingsPanelCollapsed();
  let ctrl = findModelSelectorControl();
  let expandedPanelForSwitch = false;
  let openedToggleBtn: HTMLElement | null = null;

  try {
    if (wasCollapsed || !ctrl) {
      const openToggle = findRunSettingsToggleButton('open');
      if (openToggle) {
        openToggle.click();
        expandedPanelForSwitch = true;
        openedToggleBtn = openToggle;

        const waitStart = Date.now();
        while (Date.now() - waitStart < 1500) {
          if (signal?.aborted) {
            return { ok: false, reason: 'Cancelled' };
          }
          ctrl = findModelSelectorControl();
          if (ctrl && !isRunSettingsPanelCollapsed()) break;
          await sleep(60, signal);
        }
      }
    }

    if (signal?.aborted) {
      return { ok: false, reason: 'Cancelled' };
    }

    if (isTargetModelCurrentlyActive(targetId, target?.label)) {
      return {
        ok: true,
        modelLabel: fallbackLabel,
        alreadyActive: true,
      };
    }

    if (!ctrl) {
      return {
        ok: false,
        reason: 'Model selector not found on this page',
      };
    }

    const res = await switchModelDetailed(targetId, {
      signal,
      targetLabel: target.label,
      control: ctrl,
    });

    if (!res.ok) {
      return {
        ok: false,
        reason: res.reason || `Could not switch to ${fallbackLabel}`,
      };
    }

    return {
      ok: true,
      modelLabel: res.matchedLabel || fallbackLabel,
      alreadyActive: res.alreadyActive,
    };
  } finally {
    if (expandedPanelForSwitch) {
      const closeToggle =
        findRunSettingsToggleButton('close') ??
        (openedToggleBtn && openedToggleBtn.isConnected ? openedToggleBtn : null);
      if (closeToggle && !isRunSettingsPanelCollapsed()) {
        closeToggle.click();
        await sleep(50, signal);
      }
    }
    focusPromptComposer();
  }
}

export async function dismissQuotaModal(): Promise<boolean> {
  const hasModal = findLockoutAlertSignals().some((s) => s.surface === 'modal');
  const closeBtn = findQuotaModalDismissButton();
  if (closeBtn) {
    closeBtn.click();
    await sleep(120);
    return true;
  }
  if (!hasModal) return false;

  const backdrop = document.querySelector<HTMLElement>(
    '.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop'
  );
  if (backdrop) {
    backdrop.click();
    await sleep(120);
    return true;
  }

  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await sleep(120);
  return true;
}

export async function rerunLastTurn(opts: RerunLastTurnOptions = {}): Promise<boolean> {
  const signal = opts.signal;
  if (signal?.aborted) return false;

  const rerunBtn = findRerunButtonForTurn(opts.turnEl ?? null);
  if (rerunBtn) {
    notifyProgrammaticSubmit('rerun');
    rerunBtn.click();
    return true;
  }

  if (opts.fallbackPromptText) {
    const wrote = await setPromptText(opts.fallbackPromptText);
    if (!wrote || signal?.aborted) return false;
    return await submitPrompt({ signal });
  }

  return false;
}

function writeInputValueSync(input: HTMLInputElement, value: string): void {
  const nativeSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value'
  )?.set;
  if (nativeSetter) {
    nativeSetter.call(input, value);
  } else {
    input.value = value;
  }

  try {
    input.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: value,
      })
    );
  } catch {
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function closeSavePromptDialogSafely(): void {
  try {
    const dlg = findSavePromptDialog();
    if (!dlg) return;
    const cancelBtn = findSavePromptActionButton(dlg, 'cancel');
    if (cancelBtn && !cancelBtn.disabled && cancelBtn.getAttribute('aria-disabled') !== 'true') {
      cancelBtn.click();
      return;
    }
    dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  } catch {
    // Best effort close
  }
}

export async function renameCurrentChat(
  prefix: string,
  signal?: AbortSignal,
  opts: RenameCurrentChatOptions = {}
): Promise<RenameChatResult> {
  if (signal?.aborted) return { status: 'skipped', reason: 'aborted' };

  if (!prefix || !prefix.trim()) {
    return { status: 'skipped', reason: 'empty-prefix' };
  }

  const editBtn = findChatTitleEditButton();
  if (!editBtn) {
    return { status: 'skipped', reason: 'no-title-button' };
  }

  const dialogTimeoutMs = opts.dialogTimeoutMs ?? 2500;
  const saveTimeoutMs = opts.saveTimeoutMs ?? 3000;
  const settleMs = opts.settleMs ?? 0;

  try {
    if (!findSavePromptDialog()) {
      editBtn.click();
    }

    const waitStart = Date.now();
    let dialog: HTMLElement | null = null;
    while (Date.now() - waitStart < dialogTimeoutMs) {
      if (signal?.aborted) {
        closeSavePromptDialogSafely();
        return { status: 'skipped', reason: 'aborted' };
      }
      dialog = findSavePromptDialog();
      if (dialog && findSavePromptNameInput(dialog)) break;
      await sleep(50, signal);
    }

    if (signal?.aborted) {
      closeSavePromptDialogSafely();
      return { status: 'skipped', reason: 'aborted' };
    }

    dialog = findSavePromptDialog();
    if (!dialog) {
      return { status: 'failed', reason: 'dialog-timeout' };
    }

    const input = findSavePromptNameInput(dialog);
    if (!input) {
      closeSavePromptDialogSafely();
      return { status: 'failed', reason: 'input-not-found' };
    }

    const previousTitle = (input.value || '').trim();
    if (!previousTitle) {
      closeSavePromptDialogSafely();
      return { status: 'skipped', reason: 'empty-title' };
    }

    const { nextTitle, alreadyPrefixed } = formatPrefixedChatTitle(previousTitle, prefix);
    if (alreadyPrefixed) {
      closeSavePromptDialogSafely();
      return { status: 'skipped', reason: 'already-prefixed', previousTitle };
    }

    writeInputValueSync(input, nextTitle);

    // Yield briefly so Angular reactive form validation enables/updates Save button
    await sleep(30, signal);
    if (signal?.aborted) {
      closeSavePromptDialogSafely();
      return { status: 'skipped', reason: 'aborted' };
    }

    const liveDialog = findSavePromptDialog() ?? dialog;
    const saveBtn = findSavePromptActionButton(liveDialog, 'save');
    if (!saveBtn || saveBtn.disabled || saveBtn.getAttribute('aria-disabled') === 'true') {
      closeSavePromptDialogSafely();
      return { status: 'failed', reason: 'save-disabled' };
    }

    saveBtn.click();

    const saveStart = Date.now();
    while (Date.now() - saveStart < saveTimeoutMs) {
      if (signal?.aborted) {
        return { status: 'skipped', reason: 'aborted' };
      }
      if (!findSavePromptDialog()) {
        if (settleMs > 0) {
          await sleep(settleMs, signal);
        }
        return { status: 'renamed', previousTitle, newTitle: nextTitle };
      }
      await sleep(50, signal);
    }

    closeSavePromptDialogSafely();
    return { status: 'failed', reason: 'save-timeout' };
  } catch (err) {
    closeSavePromptDialogSafely();
    return {
      status: 'failed',
      reason: 'error',
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

const TURN_ACTION_STYLE_CSS = `
.aispp-turn-action-btn {
  position: static;
  inset: auto;
  float: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  min-width: 32px;
  min-height: 32px;
  padding: 0;
  margin: 0 2px;
  border: none;
  border-radius: 9999px;
  background: transparent;
  box-shadow: none;
  color: inherit;
  opacity: 0.72;
  cursor: pointer;
  vertical-align: middle;
  flex-shrink: 0;
  transition: background-color 0.15s ease, opacity 0.15s ease, color 0.15s ease, transform 0.12s ease;
}
.aispp-turn-action-btn:hover {
  opacity: 1;
  background-color: rgba(128, 128, 128, 0.18);
}
.aispp-turn-action-btn:active {
  transform: scale(0.94);
}
.aispp-turn-action-btn:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 2px;
  opacity: 1;
}
.aispp-turn-action-btn.is-active {
  opacity: 1;
  color: #1a73e8;
  background-color: rgba(26, 115, 232, 0.14);
}
@media (prefers-color-scheme: dark) {
  .aispp-turn-action-btn.is-active {
    color: #8ab4f8;
    background-color: rgba(138, 180, 248, 0.18);
  }
}
body.dark-theme .aispp-turn-action-btn.is-active,
html.dark-theme .aispp-turn-action-btn.is-active,
[data-theme="dark"] .aispp-turn-action-btn.is-active {
  color: #8ab4f8;
  background-color: rgba(138, 180, 248, 0.18);
}
.aispp-turn-action-btn svg {
  width: 18px;
  height: 18px;
  display: block;
  pointer-events: none;
}
`;

function createTurnActionIcon(kind: 'speak' | 'stop' | 'paused'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('fill', 'currentColor');

  if (kind === 'stop') {
    // Rounded stop-in-circle icon
    path.setAttribute(
      'd',
      'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8zm-3-5h6V9H9v6z'
    );
  } else if (kind === 'paused') {
    // Play-in-circle icon
    path.setAttribute(
      'd',
      'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8zm-2-4.5l6-3.5-6-3.5v7z'
    );
  } else {
    // Crisp Material-style speaker icon
    path.setAttribute(
      'd',
      'M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z'
    );
  }

  svg.appendChild(path);
  return svg;
}

function applyTurnActionButtonState(
  btn: HTMLButtonElement,
  state: TurnActionButtonState
): void {
  const iconKind: 'speak' | 'stop' | 'paused' = state.active
    ? state.paused
      ? 'paused'
      : 'stop'
    : 'speak';

  if (btn.dataset.aisppIconKind !== iconKind) {
    while (btn.firstChild) btn.removeChild(btn.firstChild);
    btn.appendChild(createTurnActionIcon(iconKind));
    btn.dataset.aisppIconKind = iconKind;
  }

  if (btn.getAttribute('aria-label') !== state.label) {
    btn.setAttribute('aria-label', state.label);
  }
  if (btn.title !== state.title) {
    btn.title = state.title;
  }
  const pressed = state.active ? 'true' : 'false';
  if (btn.getAttribute('aria-pressed') !== pressed) {
    btn.setAttribute('aria-pressed', pressed);
  }
  btn.classList.toggle('is-active', Boolean(state.active));
  btn.classList.toggle('is-paused', Boolean(state.active && state.paused));
}

const TRAILING_TIMESTAMP_RE =
  /^\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?(?:\s*[·•\-–—|]\s*\d+(?:\.\d+)?\s*(?:h|hr|hrs|m|min|mins|s|sec|secs)(?:\s+\d+(?:\.\d+)?\s*(?:m|min|mins|s|sec|secs))*)?$/i;

function findTrailingTimestampChild(bar: HTMLElement): Element | null {
  const children = Array.from(bar.children);
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    if (child.hasAttribute('data-aispp-turn-action')) continue;
    if (child.tagName === 'TIME' || child.matches('[class*="timestamp"]')) {
      return child;
    }
    const txt = (child.textContent || '').replace(/\s+/g, ' ').trim();
    if (child.querySelector('button') === null && TRAILING_TIMESTAMP_RE.test(txt)) {
      return child;
    }
    break;
  }
  return null;
}

function insertActionButtonIntoBar(targetBar: HTMLElement, btn: HTMLButtonElement): void {
  const trailingTime = findTrailingTimestampChild(targetBar);
  if (trailingTime) {
    if (btn.parentElement !== targetBar || btn.nextElementSibling !== trailingTime) {
      targetBar.insertBefore(btn, trailingTime);
    }
    return;
  }
  if (btn.parentElement !== targetBar) {
    targetBar.appendChild(btn);
  }
}

function isOwnTurnMutationNode(node: Node, actionId: string): boolean {
  if (!(node instanceof Element)) return false;
  if (node.id === 'aispp-shadow-host' || node.getAttribute('data-aispp-root') === '1') return true;
  if (node.getAttribute('data-aispp-turn-action') === actionId) return true;
  if (node.getAttribute('data-aispp-turn-fallback-bar') === actionId) return true;
  if (node.getAttribute('data-aispp-turn-action-style') === actionId) return true;
  return false;
}

function resolveOuterModelTurn(el: Element): Element {
  for (const selector of [
    'ms-chat-turn',
    '[data-turn-role="Model"]',
    '.chat-turn-container.model, .model-prompt-container',
  ]) {
    const match = el.closest(selector);
    if (match) {
      let top: Element = match;
      let parent = top.parentElement?.closest(selector) ?? null;
      while (parent) {
        top = parent;
        parent = top.parentElement?.closest(selector) ?? null;
      }
      return top;
    }
  }
  return el;
}

/**
 * Observes AI Studio model turns and injects/updates a single deduplicated,
 * native-matching inline icon button inside each canonical model turn's real
 * bottom footer action bar (never headers, Thought blocks, code blocks, or
 * floating side-margin bars). Returns a handle with `refresh()` and `dispose()`.
 */
export function mountModelTurnActionButtons(
  opts: TurnActionMountOptions
): TurnActionMountHandle {
  const { actionId, getState, onClick } = opts;
  let disposed = false;
  let observer: MutationObserver | null = null;
  let syncTimerId = -1;
  let domReadyListener: (() => void) | null = null;
  let styleEl: HTMLStyleElement | null = null;
  const ownedBtns = new WeakSet<HTMLButtonElement>();

  const ensureStyle = () => {
    if (disposed) return;
    if (styleEl && document.contains(styleEl)) return;
    const existing = document.querySelector<HTMLStyleElement>(
      `style[data-aispp-turn-action-style="${actionId}"]`
    );
    if (existing) {
      styleEl = existing;
      return;
    }
    const targetParent = document.head || document.documentElement;
    if (!targetParent) return;
    styleEl = document.createElement('style');
    styleEl.setAttribute('data-aispp-turn-action-style', actionId);
    styleEl.textContent = TURN_ACTION_STYLE_CSS;
    targetParent.appendChild(styleEl);
  };

  const sync = () => {
    if (disposed) return;
    ensureStyle();

    // Always remove any stale legacy fallback bars so nothing ever floats mid-turn
    document
      .querySelectorAll(`[data-aispp-turn-fallback-bar="${actionId}"]`)
      .forEach((el) => el.remove());

    const turns = findModelTurns();
    const validBtns = new Set<HTMLButtonElement>();

    for (const turn of turns) {
      const turnRoot = resolveOuterModelTurn(turn);
      const existingBtns = Array.from(
        turnRoot.querySelectorAll<HTMLButtonElement>(`button[data-aispp-turn-action="${actionId}"]`)
      );

      const nativeBar = findModelTurnActionBar(turnRoot);
      if (!nativeBar) {
        // Never attach to headers, Thought blocks, code blocks, or synthetic floating bars
        for (const stale of existingBtns) {
          stale.remove();
        }
        continue;
      }

      // Only reuse a button created by this live mount instance (with a bound click handler);
      // discard stale/cloned nodes left behind by reloads or Angular template cloning.
      let btn: HTMLButtonElement | null = null;
      for (const candidate of existingBtns) {
        if (!btn && ownedBtns.has(candidate)) {
          btn = candidate;
        } else {
          candidate.remove();
        }
      }

      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'aispp-turn-action-btn';
        btn.setAttribute('data-aispp-turn-action', actionId);
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const liveTurn = resolveOuterModelTurn(btn!);
          onClick(liveTurn, btn!);
        });
        ownedBtns.add(btn);
      }

      insertActionButtonIntoBar(nativeBar, btn);
      validBtns.add(btn);
      applyTurnActionButtonState(btn, getState(turnRoot));
    }

    // Remove any orphaned / stale buttons outside canonical model turn footer bars
    document
      .querySelectorAll<HTMLButtonElement>(`button[data-aispp-turn-action="${actionId}"]`)
      .forEach((btn) => {
        if (!validBtns.has(btn)) {
          btn.remove();
        }
      });
  };

  const scheduleSync = () => {
    if (disposed || syncTimerId !== -1) return;
    syncTimerId = window.setTimeout(() => {
      syncTimerId = -1;
      sync();
    }, 100);
  };

  const startObserving = () => {
    if (disposed || observer) return;
    const root = document.body || document.documentElement;
    if (!root) return;

    observer = new MutationObserver((records) => {
      if (disposed) return;
      let hasExternalChange = false;
      for (const rec of records) {
        if (rec.target instanceof Element && isOwnTurnMutationNode(rec.target, actionId)) {
          continue;
        }
        // Fast-path ignore streamed markdown/prose/thought/code tokens — footer bars are
        // mounted outside prose chunks and contain <button> elements.
        if (isStreamingContentMutation(rec)) {
          continue;
        }
        const addedExternal = Array.from(rec.addedNodes).some(
          (n) => !isOwnTurnMutationNode(n, actionId)
        );
        const removedExternal = Array.from(rec.removedNodes).some(
          (n) => !isOwnTurnMutationNode(n, actionId)
        );
        if (addedExternal || removedExternal) {
          hasExternalChange = true;
          break;
        }
      }
      if (hasExternalChange) {
        scheduleSync();
      }
    });

    observer.observe(root, { childList: true, subtree: true });
    sync();
  };

  if (document.readyState === 'loading' && !document.body) {
    domReadyListener = () => {
      domReadyListener = null;
      startObserving();
    };
    document.addEventListener('DOMContentLoaded', domReadyListener, { once: true });
  } else {
    startObserving();
  }

  return {
    refresh() {
      if (disposed) return;
      sync();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (syncTimerId !== -1) {
        window.clearTimeout(syncTimerId);
        syncTimerId = -1;
      }
      if (domReadyListener) {
        document.removeEventListener('DOMContentLoaded', domReadyListener);
        domReadyListener = null;
      }
      if (observer) {
        try {
          observer.disconnect();
        } catch {}
        observer = null;
      }
      document
        .querySelectorAll(`button[data-aispp-turn-action="${actionId}"]`)
        .forEach((el) => el.remove());
      document
        .querySelectorAll(`[data-aispp-turn-fallback-bar="${actionId}"]`)
        .forEach((el) => el.remove());
      if (styleEl) {
        styleEl.remove();
        styleEl = null;
      } else {
        document
          .querySelectorAll(`style[data-aispp-turn-action-style="${actionId}"]`)
          .forEach((el) => el.remove());
      }
    },
  };
}

const COMPOSER_MIC_STYLE_CSS = `
@keyframes aispp-composer-mic-pulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(242, 139, 130, 0.45); }
  50% { box-shadow: 0 0 0 5px rgba(242, 139, 130, 0); }
}

.aispp-composer-mic-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  padding: 0;
  margin: 0 4px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: #9aa0a6;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}

.aispp-composer-mic-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  color: #e8eaed;
}

.aispp-composer-mic-btn:focus-visible {
  outline: 2px solid #8ab4f8;
  outline-offset: 2px;
}

.aispp-composer-mic-btn.is-listening {
  background: rgba(242, 139, 130, 0.16);
  border-color: rgba(242, 139, 130, 0.65);
  color: #f28b82;
  animation: aispp-composer-mic-pulse 1.5s ease-in-out infinite;
}

.aispp-composer-mic-btn.is-listening:hover:not(:disabled) {
  background: rgba(242, 139, 130, 0.24);
  color: #f6aea9;
}

.aispp-composer-mic-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.aispp-composer-mic-btn svg {
  width: 17px;
  height: 17px;
  display: block;
  pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
  .aispp-composer-mic-btn.is-listening {
    animation: none;
  }
}
`;

function createComposerMicSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const capsule = document.createElementNS(ns, 'rect');
  capsule.setAttribute('x', '9');
  capsule.setAttribute('y', '2');
  capsule.setAttribute('width', '6');
  capsule.setAttribute('height', '11');
  capsule.setAttribute('rx', '3');

  const arc = document.createElementNS(ns, 'path');
  arc.setAttribute('d', 'M5 10a7 7 0 0 0 14 0');

  const stem = document.createElementNS(ns, 'line');
  stem.setAttribute('x1', '12');
  stem.setAttribute('y1', '17');
  stem.setAttribute('x2', '12');
  stem.setAttribute('y2', '21');

  const base = document.createElementNS(ns, 'line');
  base.setAttribute('x1', '9');
  base.setAttribute('y1', '21');
  base.setAttribute('x2', '15');
  base.setAttribute('y2', '21');

  svg.append(capsule, arc, stem, base);
  return svg;
}

function findComposerMicMountAnchor(): { parent: HTMLElement; before: Element | null } | null {
  const runBtn = findRunButton();
  if (runBtn) {
    const runHost = runBtn.closest<HTMLElement>('ms-run-button') ?? runBtn;
    if (runHost.parentElement && runHost.parentElement !== document.body) {
      return { parent: runHost.parentElement, before: runHost };
    }
  }
  const box = findPromptBoxContainer();
  if (box) {
    return { parent: box, before: null };
  }
  return null;
}

function applyComposerMicState(btn: HTMLButtonElement, state: ComposerMicButtonState): void {
  const listening = Boolean(state.listening && !state.disabled);
  btn.disabled = Boolean(state.disabled);
  btn.setAttribute('aria-label', state.label);
  btn.title = state.title;
  btn.setAttribute('aria-pressed', listening ? 'true' : 'false');
  btn.classList.toggle('is-listening', listening);
}

/**
 * Mounts a single deduplicated monochrome microphone button inside AI Studio's prompt
 * composer bar next to the Run button. Neutral monochrome when idle/off; pulsing red
 * ONLY when `getState().listening === true`.
 */
export function mountComposerMicButton(
  opts: ComposerMicMountOptions
): ComposerMicMountHandle {
  const { actionId, getState, onClick } = opts;
  let disposed = false;
  let observer: MutationObserver | null = null;
  let syncTimerId = -1;
  let domReadyListener: (() => void) | null = null;
  let styleEl: HTMLStyleElement | null = null;
  let ownedBtn: HTMLButtonElement | null = null;

  const ensureStyle = () => {
    if (disposed) return;
    if (styleEl && document.contains(styleEl)) return;
    const existing = document.querySelector<HTMLStyleElement>(
      `style[data-aispp-composer-action-style="${actionId}"]`
    );
    if (existing) {
      styleEl = existing;
      return;
    }
    const parent = document.head || document.documentElement;
    if (!parent) return;
    styleEl = document.createElement('style');
    styleEl.setAttribute('data-aispp-composer-action-style', actionId);
    styleEl.textContent = COMPOSER_MIC_STYLE_CSS;
    parent.appendChild(styleEl);
  };

  const sync = () => {
    if (disposed) return;
    ensureStyle();

    const anchor = findComposerMicMountAnchor();
    const allExisting = Array.from(
      document.querySelectorAll<HTMLButtonElement>(`button[data-aispp-composer-action="${actionId}"]`)
    );

    if (!anchor) {
      for (const el of allExisting) {
        if (el !== ownedBtn) el.remove();
      }
      return;
    }

    for (const el of allExisting) {
      if (el !== ownedBtn) el.remove();
    }

    if (!ownedBtn) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'aispp-composer-mic-btn';
      btn.setAttribute('data-aispp-composer-action', actionId);
      btn.appendChild(createComposerMicSvg());
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (btn.disabled) return;
        onClick(btn);
      });
      ownedBtn = btn;
    }

    if (anchor.before && anchor.before.parentElement === anchor.parent) {
      if (ownedBtn.parentElement !== anchor.parent || ownedBtn.nextElementSibling !== anchor.before) {
        anchor.parent.insertBefore(ownedBtn, anchor.before);
      }
    } else if (ownedBtn.parentElement !== anchor.parent) {
      anchor.parent.appendChild(ownedBtn);
    }

    applyComposerMicState(ownedBtn, getState());
  };

  const scheduleSync = () => {
    if (disposed || syncTimerId !== -1) return;
    syncTimerId = window.setTimeout(() => {
      syncTimerId = -1;
      sync();
    }, 120);
  };

  const startObserving = () => {
    if (disposed || observer) return;
    const root = document.body || document.documentElement;
    if (!root) return;
    observer = new MutationObserver((records) => {
      if (disposed) return;
      for (const rec of records) {
        if (rec.target instanceof Element) {
          if (
            rec.target.id === 'aispp-shadow-host' ||
            rec.target.getAttribute('data-aispp-root') === '1' ||
            rec.target.getAttribute('data-aispp-composer-action') === actionId ||
            rec.target.getAttribute('data-aispp-composer-action-style') === actionId
          ) {
            continue;
          }
        }
        if (isStreamingContentMutation(rec)) continue;
        if (!ownedBtn || !ownedBtn.isConnected) {
          scheduleSync();
          return;
        }
      }
    });
    observer.observe(root, { childList: true, subtree: true });
  };

  if (document.readyState === 'loading') {
    domReadyListener = () => {
      domReadyListener = null;
      sync();
      startObserving();
    };
    document.addEventListener('DOMContentLoaded', domReadyListener, { once: true });
  } else {
    sync();
    startObserving();
  }

  return {
    refresh: () => {
      if (disposed) return;
      if (ownedBtn && ownedBtn.isConnected) {
        applyComposerMicState(ownedBtn, getState());
      } else {
        sync();
      }
    },
    getButton: () => (ownedBtn && ownedBtn.isConnected ? ownedBtn : null),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (domReadyListener) {
        document.removeEventListener('DOMContentLoaded', domReadyListener);
        domReadyListener = null;
      }
      if (syncTimerId !== -1) {
        window.clearTimeout(syncTimerId);
        syncTimerId = -1;
      }
      observer?.disconnect();
      observer = null;
      if (ownedBtn) {
        ownedBtn.remove();
        ownedBtn = null;
      }
      document
        .querySelectorAll(`button[data-aispp-composer-action="${actionId}"]`)
        .forEach((el) => el.remove());
      if (styleEl) {
        styleEl.remove();
        styleEl = null;
      } else {
        document
          .querySelectorAll(`style[data-aispp-composer-action-style="${actionId}"]`)
          .forEach((el) => el.remove());
      }
    },
  };
}

export const aistudioActions: AiStudioActions = {
  readPromptText,
  getPromptInputElement,
  getSystemInstructionsInput,
  readSystemInstructionsValue,
  setSystemInstructionsValue,
  mountSidebarPinnedSection,
  removeSidebarPinnedSection,
  mountSidebarHistoryRecents,
  removeSidebarHistoryRecents,
  replacePromptRange,
  setPromptText,
  writePromptTextSync,
  submitPrompt,
  waitForPromptTextarea,
  waitForRunSettings,
  setThinkingLevel,
  ensureToolsExpanded,
  setToolToggle,
  waitForStreamComplete,
  getModelTurns,
  getLastResponseText,
  getLastResponseMarkdown,
  readRenderedTurns,
  hydrateAndReadAllTurns,
  scrollToTurnIndex,
  navigateToNewChat,
  navigateToLibrary,
  navigateToPrompt,
  scrubPromptBoxOverlays,
  getAvailableModels,
  listAvailableModels,
  switchModel,
  switchModelByQuery,
  dismissQuotaModal,
  rerunLastTurn,
  renameCurrentChat,
  mountModelTurnActionButtons,
  mountComposerMicButton,
  tagWideChatContainers,
  clearWideChatContainers,
  applyZenModeTargets,
  clearZenModeTargets,
  mountLibraryToolbar,
  unmountLibraryToolbar,
  openLibraryRow,
  scrollToLibraryBucket,
  setLibraryRowHidden,
  setLibraryCompactMode,
  syncLibraryRowUpdatedCell,
  syncLibraryRowBucket,
  syncLibraryRowBadges,
  syncLibraryRowPinButton,
  syncLibraryRowTagButton,
  clearLibraryRowEnhancements,
};
