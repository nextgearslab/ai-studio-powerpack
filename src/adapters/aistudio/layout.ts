import {
  collectChatTurnElements,
  findLeftSidebar,
  findPromptBoxContainer,
  findPromptTextarea,
  findRunSettingsPanel,
} from './selectors';

export const WIDE_CHAT_ATTR = 'data-aispp-wide-chat';
export const ZEN_HIDE_ATTR = 'data-aispp-zen-hide';
export const CHAT_TOP_BANNER_ATTR = 'data-aispp-chat-banner';
export const COMPOSER_SHIELD_ATTR = 'data-aispp-composer-shield';
export const COMPOSER_SHIELD_HOST_POS_ATTR = 'data-aispp-composer-shield-pos';
export const CHAT_TURN_DIVIDER_ATTR = 'data-aispp-turn-divider';
export type WideChatRole = 'turn' | 'prompt';

export const WIDE_CHAT_CODE_SELECTORS = ['pre', 'ms-code-block'] as const;
export const WIDE_CHAT_PROSE_SELECTORS = [
  '.turn-content',
  'ms-text-chunk',
  'ms-cmark-node',
] as const;

const MIN_COLUMN_MAX_WIDTH_PX = 450;
const MAX_COLUMN_MAX_WIDTH_PX = 1200;
const MAX_ANCESTOR_DEPTH = 16;

const SHELL_SELF_SELECTOR = [
  'main',
  'body',
  'html',
  'nav',
  'aside',
  'header',
  '[role="main"]',
  '[role="navigation"]',
  '[role="complementary"]',
  'ms-navbar',
  'ms-run-settings',
  'ms-right-side-panel',
  'mat-sidenav',
  'mat-sidenav-container',
  'mat-drawer',
  'mat-drawer-container',
].join(', ');

const SHELL_DESCENDANT_SELECTOR = [
  'nav',
  'aside',
  '[role="navigation"]',
  '[role="complementary"]',
  'ms-navbar',
  'ms-run-settings',
  'ms-right-side-panel',
  'mat-sidenav',
  'mat-drawer',
].join(', ');

const TURN_SEED_SELECTOR = [
  'ms-chat-turn',
  'ms-chat-turn .chat-turn-container',
  'ms-chat-turn .turn-content',
  'ms-chat-turn .model-prompt-container',
  'ms-chat-turn .user-prompt-container',
  'ms-chat-turn [data-turn-role]',
  'ms-autoscroll-container',
  '[data-turn-role="Model"]',
  '[data-turn-role="User"]',
  '.chat-turn-container',
].join(', ');

const PROMPT_WRAPPER_SEED_SELECTOR = [
  'ms-prompt-input-wrapper',
  'ms-prompt-box',
  'ms-chunk-input',
].join(', ');

const PROMPT_TEXTAREA_FALLBACK_SELECTOR = [
  'ms-prompt-box textarea',
  'ms-prompt-input-wrapper textarea',
  'ms-chunk-input textarea',
  'footer textarea',
  'textarea[placeholder*="prompt" i]',
  'textarea[placeholder*="type something" i]',
  'textarea[placeholder*="start typing" i]',
  'textarea[aria-label*="prompt" i]',
].join(', ');

const SKIP_TAG_NAMES = new Set([
  'TEXTAREA',
  'INPUT',
  'BUTTON',
  'SELECT',
  'PRE',
  'CODE',
  'MS-CODE-BLOCK',
  'SVG',
  'CANVAS',
  'IMG',
  'VIDEO',
]);

function isOwnUiNode(el: Element): boolean {
  return Boolean(el.closest('#aispp-shadow-host, [data-aispp-root="1"]'));
}

function parsePixelCap(rawValue: string | null | undefined): number | null {
  if (!rawValue) return null;
  const val = rawValue.trim().toLowerCase();
  if (!val || val === 'none' || val === 'initial' || val === 'unset' || val === 'auto') {
    return null;
  }

  const pxMatch = val.match(/^(\d+(?:\.\d+)?)px$/);
  if (pxMatch) {
    const px = Number.parseFloat(pxMatch[1]);
    return Number.isFinite(px) ? px : null;
  }

  const remMatch = val.match(/^(\d+(?:\.\d+)?)rem$/);
  if (remMatch) {
    const px = Number.parseFloat(remMatch[1]) * 16;
    return Number.isFinite(px) ? px : null;
  }

  return null;
}

function hasConstrainedColumnMaxWidth(el: HTMLElement, win: Window | null): boolean {
  const computedMaxWidth = win ? win.getComputedStyle(el).maxWidth : '';
  const px = parsePixelCap(computedMaxWidth) ?? parsePixelCap(el.style.maxWidth);
  if (px === null) return false;
  return px >= MIN_COLUMN_MAX_WIDTH_PX && px <= MAX_COLUMN_MAX_WIDTH_PX;
}

function isLayoutShellBoundary(
  el: HTMLElement,
  doc: Document,
  leftSidebar: HTMLElement | null,
  runSettingsPanel: HTMLElement | null
): boolean {
  if (el === doc.body || el === doc.documentElement) return true;
  if (el.matches(SHELL_SELF_SELECTOR)) return true;
  if (leftSidebar && (el === leftSidebar || el.contains(leftSidebar))) return true;
  if (runSettingsPanel && (el === runSettingsPanel || el.contains(runSettingsPanel))) return true;
  if (el.querySelector(SHELL_DESCENDANT_SELECTOR)) return true;
  return false;
}

function walkAndTagAncestors(
  startEl: HTMLElement | null,
  role: WideChatRole,
  doc: Document,
  win: Window | null,
  leftSidebar: HTMLElement | null,
  runSettingsPanel: HTMLElement | null,
  visited: Set<HTMLElement>,
  pendingWrites: Map<HTMLElement, WideChatRole>
): void {
  let cur: HTMLElement | null = startEl;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && cur; depth++) {
    // Once we reach an ancestor already walked for this pass, all higher ancestors were walked too
    if (visited.has(cur)) return;
    visited.add(cur);

    if (isOwnUiNode(cur)) return;
    if (isLayoutShellBoundary(cur, doc, leftSidebar, runSettingsPanel)) return;

    if (!SKIP_TAG_NAMES.has(cur.tagName)) {
      const existingRole = cur.getAttribute(WIDE_CHAT_ATTR);
      if (!existingRole && !pendingWrites.has(cur) && hasConstrainedColumnMaxWidth(cur, win)) {
        pendingWrites.set(cur, role);
      }
    }

    cur = cur.parentElement;
  }
}

/**
 * Removes all `data-aispp-wide-chat` tags applied to AI Studio layout containers.
 */
export function clearWideChatContainers(root: Document = document): void {
  root.querySelectorAll(`[${WIDE_CHAT_ATTR}]`).forEach((el) => {
    el.removeAttribute(WIDE_CHAT_ATTR);
  });
}

/**
 * Self-healing layout discovery: finds live AI Studio chat turns and prompt composer
 * ancestors with finite column `max-width` caps (450px–1200px), stopping strictly before
 * `<main>`, `<body>`, or any shell containing sidebars / `Run settings`, and tags them
 * with `data-aispp-wide-chat="turn"` or `data-aispp-wide-chat="prompt"`.
 *
 * Returns a disposer that removes all tags cleanly.
 */
export function tagWideChatContainers(root: Document = document): () => void {
  const win = root.defaultView ?? (typeof window !== 'undefined' ? window : null);
  const isGlobalDoc = typeof document !== 'undefined' && root === document;
  const leftSidebar = isGlobalDoc ? findLeftSidebar() : null;
  const runSettingsPanel = isGlobalDoc ? findRunSettingsPanel() : null;

  // 1. Discover and tag chat thread / turn wrappers
  const turnSeeds = new Set<HTMLElement>();
  root.querySelectorAll<HTMLElement>(TURN_SEED_SELECTOR).forEach((el) => {
    if (isOwnUiNode(el)) return;
    turnSeeds.add(el);
    if (el.tagName === 'MS-AUTOSCROLL-CONTAINER') {
      for (const child of Array.from(el.children)) {
        if (child instanceof HTMLElement && !isOwnUiNode(child)) {
          turnSeeds.add(child);
        }
      }
    }
  });

  const pendingWrites = new Map<HTMLElement, WideChatRole>();
  const visitedTurnAncestors = new Set<HTMLElement>();

  for (const seed of turnSeeds) {
    walkAndTagAncestors(
      seed,
      'turn',
      root,
      win,
      leftSidebar,
      runSettingsPanel,
      visitedTurnAncestors,
      pendingWrites
    );
  }

  // 2. Discover and tag prompt composer wrappers
  const promptSeeds = new Set<HTMLElement>();
  root.querySelectorAll<HTMLElement>(PROMPT_WRAPPER_SEED_SELECTOR).forEach((el) => {
    if (isOwnUiNode(el)) return;
    promptSeeds.add(el);
    for (const child of Array.from(el.children)) {
      if (child instanceof HTMLElement && !isOwnUiNode(child) && !SKIP_TAG_NAMES.has(child.tagName)) {
        promptSeeds.add(child);
      }
    }
  });

  if (isGlobalDoc) {
    const activePrompt = findPromptTextarea();
    if (activePrompt?.parentElement && !isOwnUiNode(activePrompt.parentElement)) {
      promptSeeds.add(activePrompt.parentElement);
    }
  }

  root.querySelectorAll<HTMLElement>(PROMPT_TEXTAREA_FALLBACK_SELECTOR).forEach((ta) => {
    if (isOwnUiNode(ta)) return;
    if (ta.closest('[role="dialog"], .cdk-overlay-container, mat-dialog-container')) return;
    if (runSettingsPanel?.contains(ta)) return;
    if (ta.parentElement && !isOwnUiNode(ta.parentElement)) {
      promptSeeds.add(ta.parentElement);
    }
  });

  const visitedPromptAncestors = new Set<HTMLElement>();
  for (const seed of promptSeeds) {
    walkAndTagAncestors(
      seed,
      'prompt',
      root,
      win,
      leftSidebar,
      runSettingsPanel,
      visitedPromptAncestors,
      pendingWrites
    );
  }

  // Apply all attribute writes in a single phase AFTER all getComputedStyle reads to avoid forced reflow
  for (const [el, role] of pendingWrites.entries()) {
    el.setAttribute(WIDE_CHAT_ATTR, role);
  }

  return () => clearWideChatContainers(root);
}

const ZEN_PROTECTED_SELF_SELECTOR = [
  'main',
  '[role="main"]',
  'header',
  'ms-prompt-header',
  'ms-chat-turn',
  'ms-autoscroll-container',
  'ms-prompt-box',
  'ms-prompt-input-wrapper',
  'ms-chunk-input',
].join(', ');

const ZEN_PROTECTED_DESCENDANT_SELECTOR = [
  'main',
  '[role="main"]',
  'ms-prompt-header',
  'ms-chat-turn',
  'ms-autoscroll-container',
  'ms-prompt-box',
  'ms-prompt-input-wrapper',
  'ms-chunk-input',
].join(', ');

const ZEN_LEFT_CANDIDATE_SELECTOR = [
  'ms-navbar',
  'nav',
  '[role="navigation"]',
  'mat-sidenav',
  'mat-drawer',
  'aside',
].join(', ');

const ZEN_LEFT_SHELL_SELECTOR = 'ms-navbar, mat-sidenav, mat-drawer, aside';

const ZEN_RIGHT_CANDIDATE_SELECTOR = [
  'ms-sliding-right-panel',
  'ms-right-side-panel',
  'ms-run-settings',
  '[role="complementary"]',
  'aside',
  'mat-drawer',
].join(', ');

const ZEN_RIGHT_SHELL_SELECTOR =
  'ms-sliding-right-panel, ms-right-side-panel, aside, mat-drawer, [role="complementary"]';

function isSafeZenTarget(el: Element | null, doc: Document): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el === doc.body || el === doc.documentElement) return false;
  if (isOwnUiNode(el)) return false;
  if (el.matches(ZEN_PROTECTED_SELF_SELECTOR)) return false;
  if (el.closest('header, ms-prompt-header, ms-chat-turn, ms-autoscroll-container, ms-prompt-box, ms-prompt-input-wrapper')) {
    return false;
  }
  if (el.querySelector(ZEN_PROTECTED_DESCENDANT_SELECTOR)) return false;
  return true;
}

function promoteToOuterShell(
  el: HTMLElement,
  shellSelector: string,
  doc: Document
): HTMLElement {
  let best = el;
  let cur = el.parentElement;
  for (let i = 0; i < 6 && cur && cur !== doc.body; i++) {
    if (cur.matches(shellSelector) && isSafeZenTarget(cur, doc)) {
      best = cur;
    }
    cur = cur.parentElement;
  }
  return best;
}

function looksLikeLeftSidebar(el: HTMLElement): boolean {
  if (el.matches('ms-navbar')) return true;
  const aria = (el.getAttribute('aria-label') || '').toLowerCase();
  if (aria.includes('breadcrumb')) return false;
  const cls = (typeof el.className === 'string' ? el.className : '').toLowerCase();
  const txt = (el.textContent || '').toLowerCase();
  if (
    txt.includes('playground') ||
    txt.includes('history') ||
    txt.includes('explore') ||
    txt.includes('my library') ||
    txt.includes('get api key')
  ) {
    return true;
  }
  return (
    (cls.includes('sidebar') || cls.includes('sidenav') || cls.includes('left-nav')) &&
    !cls.includes('right')
  );
}

function looksLikeRightSettingsPanel(el: HTMLElement): boolean {
  if (el.matches('ms-sliding-right-panel, ms-right-side-panel, ms-run-settings')) {
    return true;
  }
  const aria = (el.getAttribute('aria-label') || '').toLowerCase();
  const cls = (typeof el.className === 'string' ? el.className : '').toLowerCase();
  const txt = (el.textContent || '').toLowerCase();
  if (
    txt.includes('run settings') ||
    txt.includes('thinking level') ||
    txt.includes('temperature') ||
    txt.includes('model settings')
  ) {
    return true;
  }
  return (
    cls.includes('right-panel') ||
    cls.includes('run-settings') ||
    aria.includes('run settings') ||
    aria.includes('settings')
  );
}

/**
 * Safely discovers AI Studio's left navigation sidebar shell and right settings
 * sidebar shell — never tagging `<main>`, the chat container, or top prompt header —
 * and marks them with `data-aispp-zen-hide="true"`.
 *
 * Returns the number of tagged sidebar shell elements.
 */
export function applyZenModeTargets(doc: Document = document): number {
  const isGlobalDoc = typeof document !== 'undefined' && doc === document;
  const candidates = new Set<HTMLElement>();

  // 1. Left navigation sidebar shell
  if (isGlobalDoc) {
    const left = findLeftSidebar();
    if (isSafeZenTarget(left, doc)) {
      candidates.add(promoteToOuterShell(left, ZEN_LEFT_SHELL_SELECTOR, doc));
    }
  }
  doc.querySelectorAll<HTMLElement>(ZEN_LEFT_CANDIDATE_SELECTOR).forEach((el) => {
    if (!isSafeZenTarget(el, doc)) return;
    if (looksLikeLeftSidebar(el)) {
      candidates.add(promoteToOuterShell(el, ZEN_LEFT_SHELL_SELECTOR, doc));
    }
  });

  // 2. Right settings sidebar shell
  if (isGlobalDoc) {
    const right = findRunSettingsPanel();
    if (isSafeZenTarget(right, doc)) {
      candidates.add(promoteToOuterShell(right, ZEN_RIGHT_SHELL_SELECTOR, doc));
    }
  }
  doc.querySelectorAll<HTMLElement>(ZEN_RIGHT_CANDIDATE_SELECTOR).forEach((el) => {
    if (!isSafeZenTarget(el, doc)) return;
    if (looksLikeRightSettingsPanel(el)) {
      candidates.add(promoteToOuterShell(el, ZEN_RIGHT_SHELL_SELECTOR, doc));
    }
  });

  // Keep only outermost selected targets (avoid redundant nested tags)
  const list = Array.from(candidates);
  const finalTargets = new Set<HTMLElement>(
    list.filter((el) => !list.some((other) => other !== el && other.contains(el)))
  );

  // Remove stale attributes from elements no longer targeted
  doc.querySelectorAll<HTMLElement>(`[${ZEN_HIDE_ATTR}]`).forEach((el) => {
    if (!finalTargets.has(el)) {
      el.removeAttribute(ZEN_HIDE_ATTR);
    }
  });

  for (const el of finalTargets) {
    el.setAttribute(ZEN_HIDE_ATTR, 'true');
  }

  return finalTargets.size;
}

/**
 * Strips `data-aispp-zen-hide` cleanly without mutating AI Studio's Angular sidebar state.
 */
export function clearZenModeTargets(doc: Document = document): void {
  doc.querySelectorAll(`[${ZEN_HIDE_ATTR}]`).forEach((el) => {
    el.removeAttribute(ZEN_HIDE_ATTR);
  });
}

function findChatTopBannerAnchor(
  doc: Document
): { parent: HTMLElement; insertBefore: Node | null } | null {
  // 1. Primary: directly above the scrollable chat message container (center pane, below header)
  const scrollContainers = doc.querySelectorAll<HTMLElement>('ms-autoscroll-container');
  for (const el of scrollContainers) {
    if (isOwnUiNode(el)) continue;
    if (el.closest('[role="dialog"], mat-dialog-container, .cdk-overlay-container')) continue;
    const parent = el.parentElement;
    if (parent && parent !== doc.body && parent !== doc.documentElement) {
      return { parent, insertBefore: el };
    }
  }

  // 2. Secondary: immediately after the prompt header bar
  const promptHeader = doc.querySelector<HTMLElement>('ms-prompt-header');
  if (
    promptHeader &&
    !isOwnUiNode(promptHeader) &&
    promptHeader.parentElement &&
    promptHeader.parentElement !== doc.body
  ) {
    return {
      parent: promptHeader.parentElement,
      insertBefore: promptHeader.nextSibling,
    };
  }

  // 3. Fallback: top of the main chat renderer / <main> container (after any direct header child)
  const mainCandidates = doc.querySelectorAll<HTMLElement>(
    'ms-prompt-renderer, main, [role="main"]'
  );
  for (const mainEl of mainCandidates) {
    if (isOwnUiNode(mainEl)) continue;
    if (mainEl.closest('[role="dialog"], mat-dialog-container, .cdk-overlay-container')) continue;
    const directHeader = mainEl.querySelector<HTMLElement>(
      ':scope > ms-prompt-header, :scope > header, :scope > ms-toolbar'
    );
    if (directHeader && directHeader.parentElement === mainEl) {
      return { parent: mainEl, insertBefore: directHeader.nextSibling };
    }
    return { parent: mainEl, insertBefore: mainEl.firstChild };
  }

  return null;
}

/**
 * Mounts a slim, non-blocking Shadow DOM banner host at the top of AI Studio's chat view
 * (below the prompt header and above the scrolling conversation thread).
 */
export function mountChatTopBanner(doc: Document, hostEl: HTMLElement): boolean {
  const anchor = findChatTopBannerAnchor(doc);
  if (!anchor) return false;

  hostEl.setAttribute(CHAT_TOP_BANNER_ATTR, '1');
  hostEl.setAttribute('data-aispp-root', '1');
  hostEl.style.display = 'block';
  hostEl.style.flexShrink = '0';
  hostEl.style.width = '100%';
  hostEl.style.boxSizing = 'border-box';

  doc.querySelectorAll(`[${CHAT_TOP_BANNER_ATTR}="1"]`).forEach((el) => {
    if (el !== hostEl) el.remove();
  });

  if (
    hostEl.parentElement === anchor.parent &&
    hostEl.nextSibling === anchor.insertBefore
  ) {
    return true;
  }

  anchor.parent.insertBefore(hostEl, anchor.insertBefore);
  return true;
}

/**
 * Cleanly removes any mounted chat-top banner host from the document.
 */
export function unmountChatTopBanner(doc: Document = document): void {
  doc.querySelectorAll(`[${CHAT_TOP_BANNER_ATTR}="1"]`).forEach((el) => {
    el.remove();
  });
}

function isUnsafeComposerContainer(el: HTMLElement | null, doc: Document): boolean {
  if (!el) return true;
  if (el === doc.body || el === doc.documentElement) return true;
  if (isOwnUiNode(el)) return true;
  if (el.matches('main, [role="main"], nav, aside, header, ms-autoscroll-container')) return true;
  if (el.closest('[role="dialog"], mat-dialog-container, .cdk-overlay-container, ms-run-settings, ms-right-side-panel, ms-sliding-right-panel')) {
    return true;
  }
  return false;
}

/**
 * Finds AI Studio's prompt composer container element so a blocking overlay shield
 * cleanly covers the composer box without disturbing chat scrolling above it.
 */
export function findPromptComposerContainer(doc: Document = document): HTMLElement | null {
  const isGlobalDoc = typeof document !== 'undefined' && doc === document;
  const runSettings = isGlobalDoc ? findRunSettingsPanel() : null;

  const textarea =
    (isGlobalDoc ? findPromptTextarea() : null) ??
    Array.from(doc.querySelectorAll<HTMLElement>(PROMPT_TEXTAREA_FALLBACK_SELECTOR)).find(
      (el) =>
        !isOwnUiNode(el) &&
        !el.closest('[role="dialog"], mat-dialog-container, .cdk-overlay-container') &&
        (!runSettings || !runSettings.contains(el))
    ) ??
    null;

  if (textarea) {
    const promptBox = textarea.closest<HTMLElement>('ms-prompt-box');
    if (promptBox && !isUnsafeComposerContainer(promptBox, doc)) {
      return promptBox;
    }
    const wrapper = textarea.closest<HTMLElement>('ms-prompt-input-wrapper, ms-chunk-input');
    if (wrapper && !isUnsafeComposerContainer(wrapper, doc)) {
      return wrapper;
    }
  }

  for (const sel of ['ms-prompt-box', 'ms-prompt-input-wrapper', 'ms-chunk-input']) {
    const candidates = doc.querySelectorAll<HTMLElement>(sel);
    for (const el of candidates) {
      if (isUnsafeComposerContainer(el, doc)) continue;
      if (runSettings?.contains(el)) continue;
      return el;
    }
  }

  if (isGlobalDoc) {
    const box = findPromptBoxContainer();
    if (box && !isUnsafeComposerContainer(box, doc)) {
      return box;
    }
  }

  if (textarea) {
    const footerOrForm = textarea.closest<HTMLElement>('footer, form');
    if (footerOrForm && !isUnsafeComposerContainer(footerOrForm, doc)) {
      return footerOrForm;
    }
    if (textarea.parentElement && !isUnsafeComposerContainer(textarea.parentElement, doc)) {
      return textarea.parentElement;
    }
  }

  return null;
}

/**
 * Mounts a Shadow DOM overlay shield directly over AI Studio's prompt composer container.
 * Preserves layout & chat scrollability, restores any temporary `position: relative` on unmount,
 * and blurs any focused prompt input underneath.
 */
export function mountComposerShield(doc: Document, hostEl: HTMLElement): boolean {
  const container = findPromptComposerContainer(doc);
  if (!container) return false;

  const win = doc.defaultView ?? (typeof window !== 'undefined' ? window : null);
  const computed = win ? win.getComputedStyle(container) : null;
  const computedPos = computed?.position || container.style.position;

  // Restore position attribute on any previous host container that is no longer targeted
  doc.querySelectorAll<HTMLElement>(`[${COMPOSER_SHIELD_HOST_POS_ATTR}="1"]`).forEach((prev) => {
    if (prev !== container) {
      prev.removeAttribute(COMPOSER_SHIELD_HOST_POS_ATTR);
      prev.style.position = '';
    }
  });

  if (!computedPos || computedPos === 'static') {
    container.style.position = 'relative';
    container.setAttribute(COMPOSER_SHIELD_HOST_POS_ATTR, '1');
  }

  const radius = computed?.borderRadius;
  if (radius && radius !== '0px' && radius !== 'normal') {
    hostEl.style.setProperty('--aispp-shield-radius', radius);
  } else {
    hostEl.style.removeProperty('--aispp-shield-radius');
  }

  hostEl.setAttribute(COMPOSER_SHIELD_ATTR, '1');
  hostEl.setAttribute('data-aispp-root', '1');
  hostEl.style.position = 'absolute';
  hostEl.style.inset = '0';
  hostEl.style.zIndex = '40';
  hostEl.style.display = 'flex';
  hostEl.style.alignItems = 'center';
  hostEl.style.justifyContent = 'center';
  hostEl.style.pointerEvents = 'auto';
  hostEl.style.boxSizing = 'border-box';

  doc.querySelectorAll(`[${COMPOSER_SHIELD_ATTR}="1"]`).forEach((el) => {
    if (el !== hostEl) el.remove();
  });

  if (hostEl.parentElement !== container) {
    container.appendChild(hostEl);
  }

  const activeEl = doc.activeElement;
  if (
    activeEl instanceof HTMLElement &&
    container.contains(activeEl) &&
    activeEl !== hostEl &&
    !hostEl.contains(activeEl)
  ) {
    try {
      activeEl.blur();
    } catch {}
  }

  return true;
}

/**
 * Cleanly removes any mounted composer shield host and restores temporary positioning styles.
 */
export function unmountComposerShield(doc: Document = document): void {
  doc.querySelectorAll(`[${COMPOSER_SHIELD_ATTR}="1"]`).forEach((el) => {
    el.remove();
  });
  doc.querySelectorAll<HTMLElement>(`[${COMPOSER_SHIELD_HOST_POS_ATTR}="1"]`).forEach((el) => {
    el.removeAttribute(COMPOSER_SHIELD_HOST_POS_ATTR);
    el.style.position = '';
  });
}

/**
 * Mounts an inline Shadow DOM divider pill immediately after 1-based turn `#afterTurnNumber`
 * inside the chat stream. Tagged with `data-aispp-root="1"` so turn counting and extraction
 * always ignore it. Idempotent across repeated calls.
 */
export function mountChatTurnDivider(
  doc: Document,
  afterTurnNumber: number,
  hostEl: HTMLElement
): boolean {
  if (!Number.isInteger(afterTurnNumber) || afterTurnNumber < 1) {
    unmountChatTurnDivider(doc);
    return false;
  }

  const turns = collectChatTurnElements(doc);
  if (afterTurnNumber > turns.length) {
    unmountChatTurnDivider(doc);
    return false;
  }

  const targetTurn = turns[afterTurnNumber - 1];
  const parent = targetTurn?.parentElement;
  if (!targetTurn || !parent) {
    unmountChatTurnDivider(doc);
    return false;
  }

  hostEl.setAttribute(CHAT_TURN_DIVIDER_ATTR, '1');
  hostEl.setAttribute('data-aispp-root', '1');
  hostEl.style.display = 'block';
  hostEl.style.width = '100%';
  hostEl.style.boxSizing = 'border-box';

  doc.querySelectorAll(`[${CHAT_TURN_DIVIDER_ATTR}="1"]`).forEach((el) => {
    if (el !== hostEl) el.remove();
  });

  if (hostEl.parentElement === parent && hostEl.previousSibling === targetTurn) {
    return true;
  }

  parent.insertBefore(hostEl, targetTurn.nextSibling);
  return true;
}

/**
 * Cleanly removes any mounted in-chat turn checkpoint divider from the document.
 */
export function unmountChatTurnDivider(doc: Document = document): void {
  doc.querySelectorAll(`[${CHAT_TURN_DIVIDER_ATTR}="1"]`).forEach((el) => {
    el.remove();
  });
}
