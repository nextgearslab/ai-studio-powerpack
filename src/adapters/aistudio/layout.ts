import { findLeftSidebar, findPromptTextarea, findRunSettingsPanel } from './selectors';

export const WIDE_CHAT_ATTR = 'data-aispp-wide-chat';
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
  runSettingsPanel: HTMLElement | null
): void {
  let cur: HTMLElement | null = startEl;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH && cur; depth++) {
    if (isOwnUiNode(cur)) return;
    if (isLayoutShellBoundary(cur, doc, leftSidebar, runSettingsPanel)) return;

    if (!SKIP_TAG_NAMES.has(cur.tagName)) {
      const existingRole = cur.getAttribute(WIDE_CHAT_ATTR);
      if (!existingRole && hasConstrainedColumnMaxWidth(cur, win)) {
        cur.setAttribute(WIDE_CHAT_ATTR, role);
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

  for (const seed of turnSeeds) {
    walkAndTagAncestors(seed, 'turn', root, win, leftSidebar, runSettingsPanel);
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

  for (const seed of promptSeeds) {
    walkAndTagAncestors(seed, 'prompt', root, win, leftSidebar, runSettingsPanel);
  }

  return () => clearWideChatContainers(root);
}
