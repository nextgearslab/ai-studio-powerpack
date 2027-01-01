import {
  extractMarkdownFromRpcPayload,
  extractReadableTurnText,
  extractResponseMarkdown,
  hasCodeBlockCopyButton,
  isTimestampOrChromeOnly,
  stripLeadingTrailingChromeLines,
  stripResponseJunk,
  unwrapSingleFencedBlock,
} from './extraction';
import {
  getLibraryElements,
  getLibraryRows,
  getLibrarySearchQuery,
  isLibraryLightTheme,
  isLibraryRoute,
} from './library';
import type {
  AiStudioSelectors,
  CleanResponseOptions,
  HeaderTokenCounterStatus,
  LockoutAlertSignal,
  LockoutSignalKind,
  LockoutSignalSurface,
  MicSnapshot,
  RunSettingsSnapshot,
  TurnErrorInfo,
} from './types';

export const TOOL_LABELS = [
  'Structured outputs',
  'Code execution',
  'Function calling',
  'Grounding with Google Search',
  'URL context',
] as const;

export const OVERLAY_LINK_CLASS = 'ais-real-link-overlay';
export const SIDEBAR_PINS_ATTR = 'data-aispp-sidebar-pins';
export const SIDEBAR_RECENTS_ATTR = 'data-aispp-sidebar-recents';

function isOwnUiNode(node: EventTarget | null): boolean {
  if (!(node instanceof Element)) return false;
  return Boolean(node.closest('#aispp-shadow-host, [data-aispp-root="1"]'));
}

function isElementVisible(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.offsetParent !== null) return true;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

const CANONICAL_MODEL_ALIASES: Record<string, string> = {
  'gemini-neon': 'gemini-4-neon',
  'gemini-hydrogen': 'gemini-4-hydrogen',
  'gemini-carbon': 'gemini-4-carbon',
  'gemini-argon': 'gemini-4-argon',
};

export function normalizeModelId(modelId: string | null | undefined): string {
  if (!modelId || typeof modelId !== 'string') return 'unknown';
  let cleaned = modelId
    .trim()
    .toLowerCase()
    .replace(/^models\//, '')
    .replace(/^publishers\/google\/models\//, '');
  if (!cleaned) return 'unknown';
  if (/\s/.test(cleaned)) {
    cleaned = cleaned.replace(/\s+/g, '-');
  }
  return CANONICAL_MODEL_ALIASES[cleaned] ?? cleaned;
}

export function isNewChatPath(pathname: string = location.pathname): boolean {
  return /^\/prompts\/new_chat\/?$/.test(pathname);
}

export function isPromptPagePath(pathname: string = location.pathname): boolean {
  return /^\/prompts\//.test(pathname);
}

const NON_CHAT_PROMPT_SEGMENTS = new Set([
  'new_chat',
  'library',
  'history',
  'shared',
  'gallery',
  'templates',
  'create',
  'import',
]);

/**
 * Extracts a persistent prompt/chat ID from `/prompts/<id>`, returning `null`
 * for non-chat routes (`new_chat`, `library`, `history`, etc.) or non-prompt paths.
 */
export function getPromptIdFromLocation(url?: string): string | null {
  let pathname = location.pathname;
  if (typeof url === 'string' && url.length > 0) {
    try {
      pathname = new URL(url, location.origin).pathname;
    } catch {
      pathname = url.split(/[?#]/)[0] || '';
    }
  }
  const m = pathname.match(/^\/prompts\/([^/?#]+)/i);
  if (!m) return null;
  const segment = m[1].trim();
  if (!segment || NON_CHAT_PROMPT_SEGMENTS.has(segment.toLowerCase())) {
    return null;
  }
  return segment;
}

export function getUrlModel(urlStr: string = location.href): string | null {
  try {
    return new URL(urlStr, location.origin).searchParams.get('model') || null;
  } catch {
    return null;
  }
}

export function getCurrentChatId(urlStr?: string): string {
  let pathname = location.pathname;
  if (urlStr) {
    try {
      pathname = new URL(urlStr, location.origin).pathname;
    } catch {
      // Fall back to current location.pathname
    }
  }
  const m = pathname.match(/\/prompts\/([^/?#]+)/i);
  if (m) return m[1];
  return `session:${pathname || 'new'}`;
}

export function readChatTitleFromDom(): string | null {
  const directCandidates = [
    document.querySelector<HTMLInputElement>('ms-prompt-header input'),
    document.querySelector<HTMLElement>('[data-test-id="prompt-title"]'),
    document.querySelector<HTMLElement>('ms-prompt-header h1, ms-toolbar h1, header h1'),
  ];
  for (const el of directCandidates) {
    if (!el || isOwnUiNode(el)) continue;
    const raw = ('value' in el ? (el as HTMLInputElement).value : el.textContent) || '';
    const txt = raw.replace(/\s+/g, ' ').trim();
    if (txt) return txt;
  }

  const headings = document.querySelectorAll<HTMLElement>('h1');
  for (const h1 of headings) {
    if (
      isOwnUiNode(h1) ||
      h1.closest(
        'ms-chat-turn, ms-autoscroll-container, [role="dialog"], mat-dialog-container, .cdk-overlay-container, nav, aside, ms-navbar'
      )
    ) {
      continue;
    }
    const txt = (h1.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt) return txt;
  }
  return null;
}

export function getCurrentChatTitle(): string {
  const elTitle =
    document.querySelector<HTMLInputElement>('ms-prompt-header input') ||
    document.querySelector<HTMLElement>('[data-test-id="prompt-title"]') ||
    document.querySelector<HTMLElement>('h1');
  const raw = elTitle
    ? ('value' in elTitle ? (elTitle as HTMLInputElement).value : elTitle.textContent) || ''
    : '';
  const txt = raw.trim();
  return txt && txt !== 'Google AI Studio' ? txt.slice(0, 60) : getCurrentChatId();
}

export function findRunSettingsPanel(): HTMLElement | null {
  // Fast path: direct AI Studio custom element match avoids full-document div/span scans
  const directPanel = document.querySelector<HTMLElement>(
    'ms-run-settings, ms-right-side-panel, ms-sliding-right-panel'
  );
  if (directPanel && !isOwnUiNode(directPanel)) {
    const directText = directPanel.textContent || '';
    if (
      directPanel.tagName === 'MS-RUN-SETTINGS' ||
      directText.includes('Run settings') ||
      directText.includes('Thinking level') ||
      directText.includes('Tools')
    ) {
      return directPanel;
    }
  }

  const candidates = document.querySelectorAll<HTMLElement>('h1, h2, h3, h4, span, div');
  for (const el of candidates) {
    if (isOwnUiNode(el)) continue;
    if (el.children.length > 0) continue;
    if (el.closest('ms-chat-turn, ms-autoscroll-container')) continue;
    if ((el.textContent || '').trim() === 'Run settings') {
      let cur = el.parentElement;
      for (let i = 0; i < 8 && cur; i++) {
        const text = cur.textContent || '';
        if (
          (text.includes('Thinking level') || text.includes('Tools')) &&
          cur.offsetWidth >= 220 &&
          cur.offsetWidth <= 600
        ) {
          return cur;
        }
        cur = cur.parentElement;
      }
    }
  }
  return null;
}

export function detectModelFromDom(panel?: HTMLElement | null): string | null {
  const urlModel = getUrlModel();
  if (urlModel) return urlModel;
  const targetPanel = panel ?? findRunSettingsPanel();
  if (!targetPanel) return null;

  const nodes = targetPanel.querySelectorAll('div, span, p');
  for (const node of nodes) {
    if (node.children.length > 0) continue;
    const txt = (node.textContent || '').trim();
    if (/^(gemini|gemma|learnlm|imagen|veo)-[a-z0-9._-]+$/i.test(txt)) {
      return txt;
    }
  }
  return null;
}

export function findThinkingLevelControl(panel?: HTMLElement | null): HTMLElement | null {
  const targetPanel = panel ?? findRunSettingsPanel();
  if (!targetPanel) return null;
  const labels = targetPanel.querySelectorAll('div, span, label, h3, h4, p');
  for (const el of labels) {
    if (el.children.length === 0 && (el.textContent || '').trim() === 'Thinking level') {
      let cur = el.parentElement;
      for (let i = 0; i < 5 && cur && cur !== targetPanel; i++) {
        const ctrl = cur.querySelector<HTMLElement>(
          'mat-select, [role="combobox"], select, button[aria-haspopup="listbox"]'
        );
        if (ctrl) return ctrl;
        cur = cur.parentElement;
      }
    }
  }
  return null;
}

export function readThinkingLevel(panel?: HTMLElement | null): string | null {
  const ctrl = findThinkingLevelControl(panel);
  if (!ctrl) return null;
  if (ctrl.tagName === 'SELECT') {
    const sel = ctrl as HTMLSelectElement;
    const opt = sel.options[sel.selectedIndex];
    return opt ? (opt.textContent || '').trim() : null;
  }
  const text = (ctrl.textContent || '').trim().replace(/\s+/g, ' ');
  return text || null;
}

export function findToolToggleMap(panel?: HTMLElement | null): Record<string, HTMLElement> {
  const map: Record<string, HTMLElement> = {};
  const targetPanel = panel ?? findRunSettingsPanel();
  if (!targetPanel) return map;

  const toggles = targetPanel.querySelectorAll<HTMLElement>(
    'button[role="switch"], input[type="checkbox"], [role="switch"]'
  );

  for (const toggle of toggles) {
    let row = toggle.parentElement;
    for (let i = 0; i < 6 && row && row !== targetPanel; i++) {
      const innerToggles = row.querySelectorAll(
        'button[role="switch"], input[type="checkbox"], [role="switch"]'
      );
      if (innerToggles.length > 1) break;

      const rowText = (row.textContent || '').toLowerCase();
      for (const label of TOOL_LABELS) {
        if (rowText.includes(label.toLowerCase()) && !map[label]) {
          map[label] = toggle;
        }
      }
      row = row.parentElement;
    }
  }
  return map;
}

export function getToggleState(toggle: HTMLElement | null): boolean | null {
  if (!toggle) return null;
  if (toggle.tagName === 'INPUT') return Boolean((toggle as HTMLInputElement).checked);
  if (toggle.hasAttribute('aria-checked')) {
    return toggle.getAttribute('aria-checked') === 'true';
  }
  const inner = toggle.querySelector<HTMLElement>(
    'button[role="switch"], input[type="checkbox"]'
  );
  if (inner) return getToggleState(inner);
  return null;
}

export function readCurrentRunSettings(): RunSettingsSnapshot {
  const panel = findRunSettingsPanel();
  const model = detectModelFromDom(panel);
  const thinkingLevel = readThinkingLevel(panel);
  const toggleMap = findToolToggleMap(panel);
  const tools: Record<string, boolean> = {};

  for (const [label, toggle] of Object.entries(toggleMap)) {
    const state = getToggleState(toggle);
    if (typeof state === 'boolean') {
      tools[label] = state;
    }
  }

  return { model, thinkingLevel, tools, hasPanel: Boolean(panel) };
}

export function isPromptTextarea(el: EventTarget | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.tagName !== 'TEXTAREA' && !el.isContentEditable) return false;
  if (isOwnUiNode(el)) return false;

  if (
    el.closest(
      '[role="dialog"], .cdk-overlay-container, mat-dialog-container, ms-run-settings, ms-right-side-panel, ms-sliding-right-panel, ms-system-instructions'
    )
  ) {
    return false;
  }

  const placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
  const aria = (el.getAttribute('aria-label') || '').toLowerCase();
  if (placeholder.includes('search') || aria.includes('search')) return false;
  if (placeholder.includes('system instruction') || aria.includes('system instruction')) {
    return false;
  }

  // Fast path: AI Studio's canonical prompt box wrapper — avoids full-DOM Run Settings scan & reflow on every keystroke
  if (el.closest('ms-prompt-box, ms-chunk-input, ms-prompt-input-wrapper')) {
    return true;
  }

  const panel = findRunSettingsPanel();
  if (panel && panel.contains(el)) return false;

  if (
    placeholder.includes('prompt') ||
    placeholder.includes('type something') ||
    placeholder.includes('start typing') ||
    aria.includes('prompt') ||
    aria.includes('type something') ||
    el.closest('footer')
  ) {
    return true;
  }

  const rect = el.getBoundingClientRect();
  return el.tagName === 'TEXTAREA' && rect.width >= 240 && rect.bottom > window.innerHeight * 0.5;
}

export function findPromptTextarea(): HTMLElement | null {
  const candidates = document.querySelectorAll<HTMLElement>('textarea, [contenteditable="true"]');
  let best: HTMLElement | null = null;
  let bestBottom = -1;

  for (const el of candidates) {
    if (!isPromptTextarea(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 16) continue;
    if (rect.bottom > bestBottom) {
      best = el;
      bestBottom = rect.bottom;
    }
  }
  if (best) return best;

  // Fallback for voice chat / narrow viewport layouts
  const fallbackSelectors = [
    'textarea[placeholder*="Start typing"]',
    'ms-prompt-box textarea',
    'footer textarea',
    'textarea[aria-label*="prompt" i]',
  ];
  for (const sel of fallbackSelectors) {
    const els = Array.from(document.querySelectorAll<HTMLElement>(sel)).filter(
      (el) => !isOwnUiNode(el) && isElementVisible(el)
    );
    if (els.length > 0) return els[els.length - 1];
  }
  return null;
}

export function findPromptBoxContainer(): HTMLElement | null {
  const textarea =
    document.querySelector<HTMLElement>(
      'textarea[placeholder*="prompt" i], textarea[aria-label*="prompt" i], ms-prompt-box textarea, footer textarea'
    ) || findPromptTextarea();
  if (!textarea) return null;

  let cur = textarea.parentElement;
  let best = cur;
  for (let i = 0; i < 8 && cur && cur !== document.body; i++) {
    const rect = cur.getBoundingClientRect();
    if (rect.width >= 350 && rect.height >= 60 && rect.height <= 320) {
      best = cur;
      const style = getComputedStyle(cur);
      if (parseFloat(style.borderRadius) >= 12 || cur.tagName.startsWith('MS-')) {
        return cur;
      }
    }
    cur = cur.parentElement;
  }
  return best;
}

export function findRunButton(): HTMLButtonElement | null {
  const direct = document.querySelector<HTMLButtonElement>('ms-run-button button, button.run-button');
  if (direct && !isOwnUiNode(direct) && isElementVisible(direct)) return direct;

  const textarea = findPromptTextarea();
  const container: ParentNode =
    textarea?.closest('ms-prompt-box, form, footer') ||
    textarea?.parentElement?.parentElement?.parentElement ||
    document;

  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).filter(
    (b) => !isOwnUiNode(b) && isElementVisible(b)
  );

  return (
    buttons.find((b) => {
      const txt = (b.textContent || '').trim().toLowerCase();
      const aria = (b.getAttribute('aria-label') || '').toLowerCase();
      return (
        txt.startsWith('run') ||
        txt.startsWith('stop') ||
        aria === 'run' ||
        aria.includes('stop')
      );
    }) ?? null
  );
}

export function isGenerating(): boolean {
  const runBtn = findRunButton();
  if (!runBtn) return false;
  const txt = (runBtn.textContent || '').trim().toLowerCase();
  const aria = (runBtn.getAttribute('aria-label') || '').toLowerCase();
  const tooltip = [runBtn.getAttribute('title'), runBtn.getAttribute('mattooltip')]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const cls = (typeof runBtn.className === 'string' ? runBtn.className : '').toLowerCase();
  const meta = `${txt} ${aria} ${tooltip}`;
  if (/stop\s+(speech|recording|listening|audio)/.test(meta)) return false;
  return (
    txt.includes('stop') ||
    aria.includes('stop') ||
    tooltip.includes('stop') ||
    cls.includes('stoppable') ||
    cls.includes('running')
  );
}

export function isSubmitTriggerClick(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || isOwnUiNode(target)) return false;
  const btn = target.closest<HTMLElement>('button, ms-run-button');
  if (!btn || isOwnUiNode(btn)) return false;
  if (btn instanceof HTMLButtonElement && btn.disabled) return false;
  if (findRunSettingsPanel()?.contains(btn)) return false;

  const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
  const title = (btn.getAttribute('title') || btn.getAttribute('mattooltip') || '').toLowerCase();
  const txt = (btn.textContent || '').trim().toLowerCase();
  return (
    txt === 'run' ||
    txt.startsWith('run ctrl') ||
    txt.startsWith('run ⌘') ||
    aria === 'run' ||
    /\b(run|rerun|re-run|send|submit)\b/i.test(`${aria} ${title} ${txt}`)
  );
}

/**
 * True when the event target is (inside) the run button while it is in its active "Stop"
 * generating state. Speech / recording stop buttons are intentionally excluded.
 */
export function isStopButtonElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || isOwnUiNode(target)) return false;
  const btn = target.closest<HTMLElement>('button, ms-run-button');
  if (!btn || isOwnUiNode(btn)) return false;
  const inner = btn.tagName.toLowerCase() === 'ms-run-button' ? btn.querySelector('button') : btn;
  const el = inner || btn;
  const aria = (el.getAttribute('aria-label') || '').toLowerCase();
  const title = (el.getAttribute('title') || el.getAttribute('mattooltip') || '').toLowerCase();
  const txt = (el.textContent || '').trim().toLowerCase();
  const meta = `${aria} ${title} ${txt}`;
  if (/stop\s+(speech|recording|listening|audio)/.test(meta)) return false;
  const cls = (el.className && typeof el.className === 'string' ? el.className : '').toLowerCase();
  const looksStop =
    txt === 'stop' || txt.startsWith('stop ') || /\bstop\b/.test(aria) || cls.includes('stoppable');
  if (!looksStop) return false;
  const runBtn = findRunButton();
  return Boolean(runBtn && (runBtn === el || runBtn.contains(el) || el.contains(runBtn)));
}

/**
 * Capture-phase click watcher fired when the user presses AI Studio's active Stop button.
 * Returns a disposer that removes the listener.
 */
export function watchStopGeneration(callback: () => void): () => void {
  const handler = (e: Event): void => {
    if (isStopButtonElement(e.target)) callback();
  };
  document.addEventListener('click', handler, true);
  return () => document.removeEventListener('click', handler, true);
}

export function isNewChatTriggerClick(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || isOwnUiNode(target)) return false;
  const btn = target.closest<HTMLElement>('button, a');
  if (!btn || isOwnUiNode(btn)) return false;
  const href = btn.getAttribute('href') || '';
  const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
  const txt = (btn.textContent || '').trim().toLowerCase();
  return (
    href.includes('new_chat') ||
    txt === 'playground' ||
    aria.includes('new chat') ||
    aria.includes('create new prompt')
  );
}

export function isRunSettingsInteraction(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || isOwnUiNode(target)) return false;
  const panel = findRunSettingsPanel();
  if (panel && panel.contains(target)) return true;
  return Boolean(target.closest('.cdk-overlay-container, [role="dialog"], [role="listbox"]'));
}

export function findLeftSidebar(): HTMLElement | null {
  const candidates = document.querySelectorAll<HTMLElement>(
    'nav, aside, ms-navbar, mat-sidenav, [role="navigation"]'
  );
  for (const el of candidates) {
    if (isOwnUiNode(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.left < 50 && rect.width >= 48 && rect.width <= 340 && rect.height > 200) {
      const txt = (el.textContent || '').toLowerCase();
      if (txt.includes('playground') || txt.includes('history')) {
        return el;
      }
    }
  }

  const all = document.querySelectorAll<HTMLElement>('span, div, a, button');
  for (const el of all) {
    if (isOwnUiNode(el)) continue;
    if (el.children.length > 0) continue;
    if (el.closest('ms-chat-turn, ms-autoscroll-container')) continue;
    if ((el.textContent || '').trim() === 'Playground') {
      let cur = el.parentElement;
      for (let i = 0; i < 10 && cur; i++) {
        const rect = cur.getBoundingClientRect();
        const txt = (cur.textContent || '').toLowerCase();
        if (
          rect.left < 50 &&
          rect.width >= 48 &&
          rect.width <= 340 &&
          rect.height > 250 &&
          txt.includes('history')
        ) {
          return cur;
        }
        cur = cur.parentElement;
      }
    }
  }

  return null;
}

export function isLeftSidebarExpanded(sidebar?: HTMLElement | null): boolean {
  const target = sidebar ?? findLeftSidebar();
  if (!target) return false;
  if (target.getAttribute('aria-expanded') === 'false') return false;
  const rect = target.getBoundingClientRect();
  return rect.width >= 150;
}

export function isLeftSidebarCollapsed(sidebar?: HTMLElement | null): boolean {
  return !isLeftSidebarExpanded(sidebar);
}

function isSidebarOwnSectionNode(el: Element | null): boolean {
  if (!el) return false;
  return (
    isOwnUiNode(el) ||
    el.hasAttribute(SIDEBAR_PINS_ATTR) ||
    el.hasAttribute(SIDEBAR_RECENTS_ATTR) ||
    Boolean(el.closest(`[${SIDEBAR_PINS_ATTR}="1"], [${SIDEBAR_RECENTS_ATTR}="1"]`))
  );
}

function findFirstNativeSidebarChild(container: HTMLElement): HTMLElement | null {
  for (const child of Array.from(container.children)) {
    if (child instanceof HTMLElement && !isSidebarOwnSectionNode(child)) {
      return child;
    }
  }
  return null;
}

function findLowestCommonAncestorWithin(
  a: HTMLElement,
  b: HTMLElement,
  boundary: HTMLElement
): HTMLElement | null {
  const ancestorsA = new Set<HTMLElement>();
  let cur: HTMLElement | null = a;
  while (cur) {
    ancestorsA.add(cur);
    if (cur === boundary) break;
    cur = cur.parentElement;
  }
  cur = b;
  while (cur) {
    if (ancestorsA.has(cur)) return cur;
    if (cur === boundary) break;
    cur = cur.parentElement;
  }
  return null;
}

function findDirectChildContainingNode(
  parent: HTMLElement,
  descendant: HTMLElement
): HTMLElement | null {
  let cur: HTMLElement | null = descendant;
  while (cur && cur.parentElement && cur.parentElement !== parent) {
    cur = cur.parentElement;
  }
  return cur && cur.parentElement === parent ? cur : null;
}

function containsOtherSidebarSection(root: HTMLElement): boolean {
  const nodes = Array.from(root.querySelectorAll<HTMLElement>('*'));
  for (const el of nodes) {
    if (isSidebarOwnSectionNode(el) || el.children.length > 0) continue;
    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (txt === 'build' || txt === 'manage') {
      return true;
    }
  }
  return false;
}

/**
 * Finds the top-of-sidebar anchor container and insertion point strictly ABOVE AI Studio's
 * native `EXPLORE` section (or first native nav item), so Powerpack's `PINNED` and `RECENT`
 * sections always stack cleanly at the very top of the expanded left sidebar.
 */
export function findSidebarTopAnchor(
  sidebar?: HTMLElement | null
): { container: HTMLElement; insertBefore: HTMLElement | null } | null {
  const target = sidebar ?? findLeftSidebar();
  if (!target || !isLeftSidebarExpanded(target)) return null;

  let exploreEl: HTMLElement | null = null;
  let playgroundEl: HTMLElement | null = null;

  const nodes = Array.from(target.querySelectorAll<HTMLElement>('*'));
  for (const el of nodes) {
    if (isSidebarOwnSectionNode(el) || el.classList.contains(OVERLAY_LINK_CLASS)) continue;

    if (!exploreEl && el.children.length === 0) {
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (txt === 'explore') {
        exploreEl = el;
      }
    }

    if (
      !playgroundEl &&
      el.matches('a, button, [role="button"], [role="menuitem"], [role="link"], li, ms-nav-item')
    ) {
      if (getCleanSidebarLabel(el) === 'playground') {
        playgroundEl = el;
      }
    }

    if (exploreEl && playgroundEl) break;
  }

  if (exploreEl) {
    const lca =
      playgroundEl !== null
        ? findLowestCommonAncestorWithin(exploreEl, playgroundEl, target)
        : exploreEl.parentElement && target.contains(exploreEl.parentElement)
          ? exploreEl.parentElement
          : target;

    if (lca && !isSidebarOwnSectionNode(lca)) {
      const parent = lca.parentElement;
      const lcaHasOtherSections = containsOtherSidebarSection(lca);
      if (
        lca !== target &&
        parent &&
        (parent === target || target.contains(parent)) &&
        !isSidebarOwnSectionNode(parent) &&
        !lcaHasOtherSections &&
        containsOtherSidebarSection(parent)
      ) {
        return { container: parent, insertBefore: lca };
      }

      const exploreChild = findDirectChildContainingNode(lca, exploreEl);
      return {
        container: lca,
        insertBefore: exploreChild ?? findFirstNativeSidebarChild(lca),
      };
    }
  }

  const navCandidate = target.querySelector<HTMLElement>(
    'ul, [role="list"], .nav-items, .sidenav-content'
  );
  const navContainer =
    navCandidate && !isSidebarOwnSectionNode(navCandidate) ? navCandidate : target;
  return {
    container: navContainer,
    insertBefore: findFirstNativeSidebarChild(navContainer),
  };
}

export function findSidebarPinsAnchor(
  sidebar?: HTMLElement | null
): { container: HTMLElement; insertBefore: HTMLElement | null } | null {
  return findSidebarTopAnchor(sidebar);
}

export function getSidebarItemCandidates(sidebar: HTMLElement): HTMLElement[] {
  return Array.from(
    sidebar.querySelectorAll<HTMLElement>(
      'button, [role="button"], [role="menuitem"], [role="link"], a:not([href]), li'
    )
  ).filter((el) => !isSidebarOwnSectionNode(el));
}

export function getCleanSidebarLabel(el: HTMLElement): string {
  const parts: string[] = [];

  function walk(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = (node.textContent || '').trim();
      if (t) parts.push(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const elem = node as Element;
    const tag = elem.tagName;
    if (tag === 'MAT-ICON' || tag === 'SVG' || tag === 'STYLE' || tag === 'SCRIPT') return;
    if (
      elem.classList.contains(OVERLAY_LINK_CLASS) ||
      elem.getAttribute('data-aispp-root') === '1' ||
      elem.hasAttribute(SIDEBAR_PINS_ATTR) ||
      elem.hasAttribute(SIDEBAR_RECENTS_ATTR)
    ) {
      return;
    }

    const cls = typeof elem.className === 'string' ? elem.className : '';
    if (
      cls.includes('material-symbols') ||
      cls.includes('material-icons') ||
      cls.includes('mat-mdc-button-ripple') ||
      cls.includes('mdc-button__ripple')
    ) {
      return;
    }

    for (const child of elem.childNodes) {
      walk(child);
    }
  }

  walk(el);

  let text = parts.join(' ').trim();
  if (!text) {
    text =
      el.getAttribute('aria-label') ||
      el.getAttribute('title') ||
      el.getAttribute('mattooltip') ||
      '';
  }
  return text
    .replace(/^\+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function isAlreadyNativeLink(el: HTMLElement): boolean {
  if (el.tagName === 'A' && el.hasAttribute('href')) return true;
  if (el.closest('a[href]')) return true;
  if (el.querySelector(`a[href]:not(.${OVERLAY_LINK_CLASS})`)) return true;
  return false;
}

export function getAngularRouterLink(el: HTMLElement): string | null {
  return el.getAttribute('routerlink') || el.getAttribute('ng-reflect-router-link') || null;
}

export function findSystemInstructionsToggle(doc: Document = document): HTMLElement | null {
  const directSelectors = [
    'ms-system-instructions button',
    'ms-system-instructions mat-expansion-panel-header',
    'button[aria-label*="System instruction" i]',
    '[role="button"][aria-label*="System instruction" i]',
    '[data-test-id*="system-instruction" i] button',
    '[data-test-id*="system-instruction" i][role="button"]',
    'button[mattooltip*="System instruction" i]',
    'button[title*="System instruction" i]',
  ];

  for (const sel of directSelectors) {
    const els = Array.from(doc.querySelectorAll<HTMLElement>(sel));
    for (const el of els) {
      if (isOwnUiNode(el)) continue;
      if (el instanceof HTMLButtonElement && el.disabled) continue;
      if (el.getAttribute('aria-disabled') === 'true') continue;
      return el;
    }
  }

  const interactive = Array.from(
    doc.querySelectorAll<HTMLElement>('button, [role="button"], mat-expansion-panel-header')
  );
  for (const el of interactive) {
    if (isOwnUiNode(el)) continue;
    if (el instanceof HTMLButtonElement && el.disabled) continue;
    if (el.getAttribute('aria-disabled') === 'true') continue;
    if (el.closest('ms-chat-turn, nav, aside, ms-navbar')) continue;

    const meta = [
      el.getAttribute('aria-label'),
      el.getAttribute('title'),
      el.getAttribute('mattooltip'),
      el.textContent,
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();

    if (
      meta === 'system instructions' ||
      meta === 'system instruction' ||
      meta.startsWith('system instructions') ||
      meta.includes('open system instructions') ||
      meta.includes('edit system instructions')
    ) {
      return el;
    }
  }

  return null;
}

export function findMicButton(): HTMLButtonElement | null {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).filter(
    (b) => !isOwnUiNode(b) && !b.hasAttribute('data-aispp-composer-action') && isElementVisible(b)
  );

  let btn = buttons.find((b) => {
    const meta = [
      b.getAttribute('aria-label'),
      b.getAttribute('title'),
      b.getAttribute('mattooltip'),
      b.getAttribute('data-tooltip'),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return (
      meta.includes('speech to text') ||
      meta.includes('stop speech') ||
      meta.includes('stop recording') ||
      meta.includes('stop listening') ||
      meta.includes('dictat') ||
      meta.includes('voice input') ||
      meta.includes('microphone')
    );
  });
  if (btn) return btn;

  const textarea = findPromptTextarea();
  const scope: ParentNode | null =
    textarea?.closest('ms-prompt-box, form, footer') ||
    textarea?.parentElement?.parentElement?.parentElement ||
    document.body;

  if (scope) {
    const localBtns = Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).filter(
      (b) => !isOwnUiNode(b) && isElementVisible(b)
    );
    btn = localBtns.find((b) => {
      const iconTxt = (b.textContent || '').trim().toLowerCase();
      return [
        'mic',
        'mic_none',
        'mic_off',
        'graphic_eq',
        'stop',
        'stop_circle',
        'keyboard_voice',
      ].includes(iconTxt);
    });
    if (btn) return btn;

    const runBtn = findRunButton();
    if (runBtn) {
      const idx = localBtns.indexOf(runBtn);
      if (idx > 0) return localBtns[idx - 1];
    }
  }
  return null;
}

export function getMicSnapshot(btn: HTMLElement | null): MicSnapshot | null {
  if (!btn) return null;
  const style = window.getComputedStyle(btn);
  const icon = btn.querySelector('mat-icon, span, svg');
  const iconColor = icon ? window.getComputedStyle(icon).color : style.color;
  return {
    aria: (btn.getAttribute('aria-label') || '').trim(),
    txt: (btn.textContent || '').trim(),
    color: style.color,
    iconColor,
  };
}

export function isMicActive(
  btn: HTMLElement | null,
  restingSnapshot: MicSnapshot | null,
  fallbackKnown: boolean
): boolean {
  if (!btn) return fallbackKnown;

  const meta = [
    btn.getAttribute('aria-label'),
    btn.getAttribute('title'),
    btn.getAttribute('mattooltip'),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const txt = (btn.textContent || '').trim().toLowerCase();
  const cls = (btn.className || '').toLowerCase();

  if (
    meta.includes('stop') ||
    meta.includes('listening') ||
    meta.includes('recording') ||
    meta.includes('turn off') ||
    btn.getAttribute('aria-pressed') === 'true' ||
    txt === 'stop' ||
    txt === 'stop_circle' ||
    txt === 'graphic_eq' ||
    cls.includes('recording') ||
    cls.includes('listening') ||
    cls.includes('active-mic') ||
    cls.includes('pulsing')
  ) {
    return true;
  }

  if (restingSnapshot) {
    const now = getMicSnapshot(btn);
    if (
      now &&
      (now.aria !== restingSnapshot.aria ||
        now.txt !== restingSnapshot.txt ||
        now.color !== restingSnapshot.color ||
        now.iconColor !== restingSnapshot.iconColor)
    ) {
      return true;
    }
  }

  return fallbackKnown;
}

function filterOutermost(elements: Element[]): Element[] {
  return elements.filter((el) => !elements.some((other) => other !== el && other.contains(el)));
}

export function collectChatTurnElements(root: Document = document): HTMLElement[] {
  const msTurns = Array.from(root.querySelectorAll<HTMLElement>('ms-chat-turn')).filter(
    (t) => !isOwnUiNode(t)
  );
  if (msTurns.length > 0) {
    return filterOutermost(msTurns) as HTMLElement[];
  }

  const roleTurns = Array.from(
    root.querySelectorAll<HTMLElement>('[data-turn-role="User"], [data-turn-role="Model"]')
  ).filter((t) => !isOwnUiNode(t));
  if (roleTurns.length > 0) {
    return filterOutermost(roleTurns) as HTMLElement[];
  }

  const containerTurns = Array.from(
    root.querySelectorAll<HTMLElement>(
      '.chat-turn-container.user, .chat-turn-container.model, .user-prompt-container, .model-prompt-container'
    )
  ).filter((t) => !isOwnUiNode(t));
  return filterOutermost(containerTurns) as HTMLElement[];
}

export function getChatTurnCount(root: Document = document): number {
  return collectChatTurnElements(root).length;
}

export function getUnsentPromptText(root: Document = document): string {
  try {
    let target: HTMLElement | null = root === document ? findPromptTextarea() : null;
    if (!target) {
      const candidates = root.querySelectorAll<HTMLElement>(
        'ms-prompt-box textarea, textarea[placeholder*="prompt" i], textarea[placeholder*="Start typing" i], textarea[placeholder*="Type something" i], textarea[aria-label*="prompt" i], footer textarea, ms-prompt-box [contenteditable="true"]'
      );
      for (const el of candidates) {
        if (isOwnUiNode(el)) continue;
        if (el.closest('[role="dialog"], .cdk-overlay-container, mat-dialog-container')) continue;
        const placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
        const aria = (el.getAttribute('aria-label') || '').toLowerCase();
        if (placeholder.includes('search') || aria.includes('search')) continue;
        if (placeholder.includes('system instruction') || aria.includes('system instruction')) {
          continue;
        }
        target = el;
      }
    }
    if (!target) return '';
    return target.tagName === 'TEXTAREA'
      ? (target as HTMLTextAreaElement).value || ''
      : target.textContent || '';
  } catch {
    return '';
  }
}

export function isMutatingChatControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (isOwnUiNode(target)) return false;
  if (target.closest('[data-aispp-turn-action], [data-aispp-turn-fallback-bar]')) return false;

  // Never block left-sidebar navigation links so users can safely leave a stale tab
  if (target.closest('nav, aside, ms-navbar, mat-sidenav, [role="navigation"]')) return false;
  const sidebar = findLeftSidebar();
  if (sidebar && sidebar.contains(target)) return false;

  const ctrl = target.closest<HTMLElement>(
    'ms-run-button, button, [role="button"], [role="switch"], [role="menuitem"], [role="option"], [role="slider"], [role="combobox"], input, select, mat-select, mat-slide-toggle'
  );
  if (!ctrl || isOwnUiNode(ctrl)) return false;
  if (ctrl.closest('a[href]')) return false;

  // Read-only thought expansion controls are always safe
  if (
    ctrl.closest(
      'ms-thought-chunk, [class*="thought-chunk"], [class*="thought-container"], [class*="thought-panel"]'
    )
  ) {
    return false;
  }
  const expansionHeader = ctrl.closest('mat-expansion-panel-header');
  if (expansionHeader && /\b(thought|thoughts|thinking)\b/i.test(expansionHeader.textContent || '')) {
    return false;
  }

  const iconParts = Array.from(
    ctrl.querySelectorAll(
      'mat-icon, .material-symbols-outlined, .material-symbols-rounded, .material-icons'
    )
  )
    .map((n) => (n.textContent || '').trim().toLowerCase())
    .filter(Boolean);

  const meta = [
    ctrl.getAttribute('aria-label'),
    ctrl.getAttribute('title'),
    ctrl.getAttribute('mattooltip'),
    ctrl.getAttribute('data-tooltip'),
    ctrl.getAttribute('data-test-id'),
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  const txt = (ctrl.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const iconTxt = iconParts.join(' ');
  const combined = `${meta} ${txt} ${iconTxt}`;

  // Explicit read-only controls: Copy, Thought expand/collapse, Download, Cancel/Close/Dismiss
  if (/\b(copy|copied|content_copy|download|scroll\s+to\s+bottom)\b/i.test(combined)) {
    return false;
  }
  if (
    /\b(thought|thoughts|thinking)\b/i.test(combined) &&
    !/\b(edit|delete|remove|rerun|re-run|save)\b/i.test(combined)
  ) {
    return false;
  }

  // 1. Run / Send / Submit / Stop controls
  if (
    ctrl.matches('ms-run-button, button.run-button') ||
    Boolean(ctrl.closest('ms-run-button')) ||
    isSubmitTriggerClick(ctrl) ||
    isStopButtonElement(ctrl)
  ) {
    return true;
  }

  // 2. Rerun / Retry / Regenerate turn controls
  if (/\b(rerun|re-run|retry|regenerate)\b/i.test(combined)) {
    return true;
  }
  if (
    ctrl.closest('ms-chat-turn, ms-chat-turn-options, .cdk-overlay-container') &&
    (iconParts.includes('refresh') ||
      iconParts.includes('replay') ||
      txt === 'refresh' ||
      txt === 'replay')
  ) {
    return true;
  }

  // 3. Edit / Rename / Delete / Remove / Clear / Branch / Fork controls
  if (
    /\b(edit|mode_edit|rename|drive_file_rename_outline|delete|delete_outline|remove|trash|clear\s+chat|clear\s+all|branch|fork)\b/i.test(
      combined
    )
  ) {
    return true;
  }

  // 4. Save prompt / Save changes controls
  if (/\b(save|save\s+prompt|save\s+changes)\b/i.test(combined) && !/\bunsaved\b/i.test(combined)) {
    return true;
  }

  // 5. Run Settings toggles, sliders, selects, model selector & overlay options
  const runPanel = findRunSettingsPanel();
  const inRunSettings = Boolean(
    ctrl.closest('ms-run-settings, ms-model-selector, ms-model-selector-v3, ms-system-instructions') ||
      (runPanel && runPanel.contains(ctrl))
  );
  if (inRunSettings) {
    if (
      ctrl.matches(
        '[role="switch"], input, select, mat-select, mat-slide-toggle, [role="combobox"], [role="slider"], [role="option"]'
      ) ||
      Boolean(
        ctrl.closest(
          'ms-model-selector, ms-model-selector-v3, div.settings-model-selector, [data-test-model-selector], [data-test-id*="model-selector"]'
        )
      )
    ) {
      return true;
    }
    if (
      ctrl.matches('button, [role="button"]') &&
      !/\b(close|collapse|expand|info|help|learn\s+more)\b/i.test(combined)
    ) {
      return true;
    }
  }

  if (ctrl.closest('.cdk-overlay-container') && ctrl.matches('mat-option, [role="option"]')) {
    return true;
  }

  return false;
}

export function findModelTurns(): Element[] {
  let turns = Array.from(document.querySelectorAll('ms-chat-turn')).filter((t) => {
    if (isOwnUiNode(t)) return false;
    return Boolean(
      t.querySelector('[data-turn-role="Model"], .chat-turn-container.model, .model-prompt-container') ||
        (t.getAttribute('data-turn-role') || '').toLowerCase() === 'model'
    );
  });
  if (turns.length > 0) return filterOutermost(turns);

  turns = Array.from(document.querySelectorAll('[data-turn-role="Model"]')).filter(
    (t) => !isOwnUiNode(t)
  );
  if (turns.length > 0) return filterOutermost(turns);

  return filterOutermost(
    Array.from(
      document.querySelectorAll('.chat-turn-container.model, .model-prompt-container')
    ).filter((t) => !isOwnUiNode(t))
  );
}

export function findUserTurns(): Element[] {
  let turns = Array.from(document.querySelectorAll('ms-chat-turn')).filter((t) => {
    if (isOwnUiNode(t)) return false;
    return Boolean(
      t.querySelector('[data-turn-role="User"], .chat-turn-container.user, .user-prompt-container') ||
        (t.getAttribute('data-turn-role') || '').toLowerCase() === 'user'
    );
  });
  if (turns.length > 0) return filterOutermost(turns);

  turns = Array.from(document.querySelectorAll('[data-turn-role="User"]')).filter(
    (t) => !isOwnUiNode(t)
  );
  if (turns.length > 0) return filterOutermost(turns);

  return filterOutermost(
    Array.from(
      document.querySelectorAll('.chat-turn-container.user, .user-prompt-container')
    ).filter((t) => !isOwnUiNode(t))
  );
}

const BOTTOM_ACTION_BAR_SELECTORS = [
  '.turn-action-strip',
  'ms-turn-footer',
  '[class*="model-turn-footer"]',
  '[class*="turn-footer"]',
  '.chat-turn-footer',
  '.turn-footer',
  '[class*="footer-actions"]',
  '[class*="bottom-actions"]',
] as const;

const FOOTER_ACTION_BUTTON_SELECTOR =
  'button.copy-turn-button, button.rerun-button, button.toggle-edit-button, ms-chat-turn-options button';

const FLOATING_SIDE_BAR_SELECTOR =
  'ms-chat-turn-options, [class*="turn-options"], [class*="hover-actions"], [class*="floating-actions"], [class*="side-actions"]';

const TURN_HEADER_SELECTOR =
  '.author-label, [class*="turn-header"], [class*="author-info"], [class*="role-label"]';

const FEEDBACK_BUTTON_RE =
  /(?:^|[^a-z])(good[\s_-]*response|bad[\s_-]*response|thumbs?[\s_-]*(?:up|down)(?:_[a-z]+)*|upvote|downvote|helpful|unhelpful)(?:[^a-z]|$)/i;

const FOOTER_NON_FEEDBACK_RE =
  /(?:^|[^a-z])(more[\s_-]*options|open[\s_-]*options|more_vert|more_horiz|content_copy|copy|rerun|re-run|regenerate|edit)(?:[^a-z]|$)/i;

const FOOTER_PROSE_OR_CODE_SELECTOR =
  'p, ul, ol, h1, h2, h3, h4, h5, h6, table, blockquote, ms-text-chunk, ms-cmark-node, ms-thought-chunk, ms-code-block, pre';

const NEGATED_OR_STATE_CLASS_PREFIX_RE = /(?:^|[\s_-])(?:has|with|no|show|hide|is)-/i;

function hasStructuralClass(el: Element, pattern: RegExp): boolean {
  const cls = typeof el.className === 'string' ? el.className : '';
  if (!cls) return false;
  return cls.split(/\s+/).some((token) => pattern.test(token) && !NEGATED_OR_STATE_CLASS_PREFIX_RE.test(token));
}

function isInsideCodeOrThought(el: Element, turnRoot: Element): boolean {
  let cur: Element | null = el;
  while (cur && cur !== turnRoot) {
    const tag = cur.tagName;
    if (tag === 'MS-CODE-BLOCK' || tag === 'PRE' || tag === 'MS-THOUGHT-CHUNK') {
      return true;
    }
    if (hasStructuralClass(cur, /^(?:code-block|thought-(?:chunk|container|panel))$/i)) {
      return true;
    }
    if (tag === 'MAT-EXPANSION-PANEL') {
      const header = cur.querySelector('mat-expansion-panel-header');
      const headerText = (header?.textContent || '').trim().toLowerCase();
      if (/thought|thinking/.test(headerText) || cur.querySelector('ms-code-block, pre')) {
        return true;
      }
    }
    cur = cur.parentElement;
  }
  return false;
}

function isInsideTurnHeader(el: Element, turnRoot: Element): boolean {
  let cur: Element | null = el;
  while (cur && cur !== turnRoot) {
    if (cur.matches(TURN_HEADER_SELECTOR) && !hasFeedbackButtons(cur)) {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function containsProseOrCode(el: Element): boolean {
  return Boolean(el.querySelector(FOOTER_PROSE_OR_CODE_SELECTOR));
}

function getButtonActionMeta(btn: HTMLButtonElement): string {
  const iconParts = Array.from(
    btn.querySelectorAll(
      'mat-icon, .material-symbols-outlined, .material-symbols-rounded, .material-icons, .google-symbols'
    )
  )
    .map((n) => n.getAttribute('fonticon') || n.getAttribute('svgicon') || n.textContent || '')
    .filter(Boolean);

  return [
    btn.getAttribute('aria-label'),
    btn.getAttribute('title'),
    btn.getAttribute('mattooltip'),
    btn.getAttribute('data-tooltip'),
    btn.getAttribute('data-test-id'),
    btn.getAttribute('data-testid'),
    btn.getAttribute('name'),
    typeof btn.className === 'string' ? btn.className : '',
    ...iconParts,
    btn.textContent,
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function isFeedbackButton(btn: HTMLButtonElement): boolean {
  return FEEDBACK_BUTTON_RE.test(getButtonActionMeta(btn));
}

function hasFeedbackButtons(container: Element): boolean {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).some((btn) =>
    isFeedbackButton(btn)
  );
}

function hasFooterCompanionAction(container: Element): boolean {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button')).some(
    (btn) => !isOwnUiNode(btn) && !btn.hasAttribute('data-aispp-turn-action') && FOOTER_NON_FEEDBACK_RE.test(getButtonActionMeta(btn))
  );
}

function isFloatingSideOptionsBar(el: Element, turnRoot: Element): boolean {
  let cur: Element | null = el;
  while (cur && cur !== turnRoot) {
    if (cur.matches(FLOATING_SIDE_BAR_SELECTOR) && !hasFeedbackButtons(cur)) {
      return true;
    }
    if (
      cur instanceof HTMLElement &&
      typeof window !== 'undefined' &&
      typeof window.getComputedStyle === 'function'
    ) {
      const pos = window.getComputedStyle(cur).position;
      if ((pos === 'absolute' || pos === 'fixed') && !hasFeedbackButtons(cur)) {
        return true;
      }
    }
    cur = cur.parentElement;
  }
  return false;
}

function getNativeButtonsIn(el: Element): HTMLButtonElement[] {
  return Array.from(el.querySelectorAll<HTMLButtonElement>('button')).filter(
    (b) => !isOwnUiNode(b) && !b.hasAttribute('data-aispp-turn-action')
  );
}

function resolveBottomActionRow(btn: HTMLButtonElement, root: Element): HTMLElement | null {
  const explicitFooter = btn.closest<HTMLElement>(BOTTOM_ACTION_BAR_SELECTORS.join(', '));
  let cur: HTMLElement | null = btn.parentElement;
  let bestCandidate: HTMLElement | null = null;

  // Walk out of single-button or feedback-only wrappers (e.g. <ms-icon-button>, <ms-feedback>)
  // to the inline bottom action bar row containing Edit/Rerun/Copy/More/ThumbsUp/ThumbsDown.
  for (let depth = 0; depth < 6 && cur && cur !== root && root.contains(cur); depth++) {
    if (containsProseOrCode(cur) || isInsideCodeOrThought(cur, root) || isInsideTurnHeader(cur, root)) {
      break;
    }
    if (isFloatingSideOptionsBar(cur, root)) {
      break;
    }

    const nativeBtns = getNativeButtonsIn(cur);
    const hasTimestamp = Boolean(cur.querySelector('time, [class*="timestamp"]'));
    const hasFeedback = hasFeedbackButtons(cur);
    const hasCompanion = hasFooterCompanionAction(cur);

    if (cur === explicitFooter) {
      return cur;
    }

    if (nativeBtns.length >= 2 || hasTimestamp) {
      if (hasFeedback && hasCompanion) {
        return cur;
      }
      if (!bestCandidate) {
        bestCandidate = cur;
      }
    }

    cur = cur.parentElement;
  }

  if (
    explicitFooter &&
    root.contains(explicitFooter) &&
    !containsProseOrCode(explicitFooter) &&
    !isInsideCodeOrThought(explicitFooter, root) &&
    !isInsideTurnHeader(explicitFooter, root) &&
    !isFloatingSideOptionsBar(explicitFooter, root)
  ) {
    return explicitFooter;
  }

  return bestCandidate;
}

export function findModelTurnActionBar(turnEl: Element | null): HTMLElement | null {
  if (!turnEl || isOwnUiNode(turnEl)) return null;
  const outer = turnEl.closest('ms-chat-turn');
  const root = outer || turnEl;

  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).filter((btn) => {
    if (isOwnUiNode(btn)) return false;
    if (btn.hasAttribute('data-aispp-turn-action')) return false;
    if (isInsideCodeOrThought(btn, root)) return false;
    if (isInsideTurnHeader(btn, root)) return false;
    return true;
  });

  // 1. Highest priority: real bottom feedback controls (thumb_up/thumb_down, Thumbs up/down, Good/Bad response)
  // Scanning backwards ensures we target the turn's bottom footer bar, never a header or side hover menu.
  for (let i = buttons.length - 1; i >= 0; i--) {
    if (isFeedbackButton(buttons[i])) {
      const row = resolveBottomActionRow(buttons[i], root);
      if (row) return row;
    }
  }

  // 2. Explicit bottom footer containers only (never generic .actions-container / turn-options)
  for (const sel of BOTTOM_ACTION_BAR_SELECTORS) {
    const candidates = Array.from(root.querySelectorAll<HTMLElement>(sel));
    for (let i = candidates.length - 1; i >= 0; i--) {
      const el = candidates[i];
      if (isOwnUiNode(el) || el.hasAttribute('data-aispp-turn-fallback-bar')) continue;
      if (containsProseOrCode(el) || isInsideCodeOrThought(el, root) || isInsideTurnHeader(el, root)) {
        continue;
      }
      if (isFloatingSideOptionsBar(el, root)) continue;
      return el;
    }
  }

  // 3. Bottom-most non-floating, non-header Copy / More / Rerun / Edit row with at least 2 native buttons
  for (let i = buttons.length - 1; i >= 0; i--) {
    const btn = buttons[i];
    if (isFloatingSideOptionsBar(btn, root)) continue;
    const meta = getButtonActionMeta(btn);
    if (FOOTER_NON_FEEDBACK_RE.test(meta) || meta === '⋮') {
      const row = resolveBottomActionRow(btn, root);
      if (row && getNativeButtonsIn(row).length >= 2) return row;
    }
  }

  return null;
}

/**
 * Returns true only once a model turn's completed bottom action footer row is mounted
 * (e.g. `div.turn-action-strip` with `copy-turn-button` / `rerun-button` / `toggle-edit-button` /
 * `ms-chat-turn-options`, or legacy `thumb_up` / `thumb_down` / `more_vert` / `content_copy` controls,
 * never an empty mid-stream footer placeholder, code-block copy bar, or floating side menu).
 */
export function hasCompletedModelTurnFooter(turnEl: Element | null): boolean {
  if (!turnEl || isOwnUiNode(turnEl)) return false;
  const bar = findModelTurnActionBar(turnEl);
  if (!bar) return false;
  if (hasFeedbackButtons(bar)) return true;
  const nativeBtns = getNativeButtonsIn(bar);
  return nativeBtns.some((btn) => {
    if (btn.matches(FOOTER_ACTION_BUTTON_SELECTOR)) return true;
    const meta = getButtonActionMeta(btn);
    return FOOTER_NON_FEEDBACK_RE.test(meta) || meta === '⋮';
  });
}

export function extractCleanResponse(
  turnEl: Element | null,
  opts: CleanResponseOptions = {}
): string {
  if (!turnEl) return '';
  const skipCodeBlocks = opts.skipCodeBlocks ?? false;
  const raw = opts.raw ?? false;

  const clone = turnEl.cloneNode(true) as Element;

  stripResponseJunk(clone);

  if (skipCodeBlocks) {
    clone.querySelectorAll('pre').forEach((pre) => {
      const span = document.createElement('span');
      span.textContent = ' Code block on screen. ';
      pre.replaceWith(span);
    });
  }

  clone.querySelectorAll('br').forEach((br) => br.replaceWith(document.createTextNode('\n')));
  clone.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, tr, blockquote').forEach((el) => {
    el.appendChild(document.createTextNode('\n'));
  });

  let text = clone.textContent || '';
  if (raw) {
    const cleaned = stripLeadingTrailingChromeLines(text.replace(/\n{3,}/g, '\n\n').trim());
    return isTimestampOrChromeOnly(cleaned) ? '' : cleaned;
  }

  text = text
    .replace(/(?:[ \t]*\[\d+(?:\s*[,–—-]\s*\d+)*\])+/g, '')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/[*_~`#]+/g, '')
    .replace(/\n{2,}/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .trim();

  return text;
}

export function getTurnSignature(turnEl: Element, text: string): string {
  const turns = findModelTurns();
  const idx = turns.indexOf(turnEl);
  return `${idx}:${text.slice(0, 60)}:${text.length}`;
}

function findPlanTierInContainer(root: Element): 'FREE' | 'PRO' | 'ULTRA' | null {
  const doc = root.ownerDocument || document;
  if (typeof doc.createTreeWalker === 'function' && typeof NodeFilter !== 'undefined') {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null = walker.nextNode();
    while (node) {
      const parent = node.parentElement;
      if (parent && parent.children.length === 0 && !isOwnUiNode(parent)) {
        const txt = (node.nodeValue || '').trim().toUpperCase();
        if (txt === 'FREE' || txt === 'PRO' || txt === 'ULTRA') {
          return txt;
        }
      }
      node = walker.nextNode();
    }
    return null;
  }
  const txt = (root.textContent || '').trim().toUpperCase();
  if (txt === 'FREE' || txt === 'PRO' || txt === 'ULTRA') return txt;
  return null;
}

export function detectPlanFromDom(): 'FREE' | 'PRO' | 'ULTRA' | null {
  const accountBtns = document.querySelectorAll(
    'button.account-switcher-button, button[aria-label*="Google Account"], [class*="account-switcher"]'
  );
  for (const btn of accountBtns) {
    if (isOwnUiNode(btn)) continue;
    const found = findPlanTierInContainer(btn);
    if (found) return found;
    const parent = btn.parentElement;
    if (parent && !isOwnUiNode(parent)) {
      const parentFound = findPlanTierInContainer(parent);
      if (parentFound) return parentFound;
    }
  }

  const badgeNodes = document.querySelectorAll(
    '[class*="plan-badge"], [class*="tier-badge"], [class*="subscription"]'
  );
  for (const node of badgeNodes) {
    if (isOwnUiNode(node)) continue;
    const found = findPlanTierInContainer(node);
    if (found) return found;
  }

  const navContainers = document.querySelectorAll('nav, aside, ms-navbar');
  for (const nav of navContainers) {
    if (isOwnUiNode(nav)) continue;
    const found = findPlanTierInContainer(nav);
    if (found) return found;
  }

  return null;
}

const CANONICAL_MODEL_SLUG_EXACT_RE =
  /^(?:gemini|gemma|learnlm|imagen|veo)-(?:[0-9][0-9a-z._-]*|(?:flash-lite|flash|pro|ultra|lite|nano|exp|preview|thinking|experimental|live|carbon|neon|argon|hydrogen|helium|decision|omni)[0-9a-z._-]*)$/i;

const CANONICAL_MODEL_SLUG_INLINE_RE =
  /\b((?:gemini|gemma|learnlm|imagen|veo)-(?:[0-9][0-9a-z._-]*|(?:flash-lite|flash|pro|ultra|lite|nano|exp|preview|thinking|experimental|live|carbon|neon|argon|hydrogen|helium|decision|omni)[0-9a-z._-]*))\b/i;

const MODEL_BADGE_EXACT_RE =
  /^(?:[•·|–—-]\s*)?(?:new|paid|preview|free|beta|deprecated|legacy|updated|popular|recommended)(?:\s*[•·|–—-])?$/i;

const MODEL_BADGE_TRAILING_RE =
  /(?:\s*[•·|]\s*(?:new|paid|preview|free|beta|deprecated|legacy|updated|popular|recommended)\b|\s+(?:new|paid)\b)+\s*$/i;

/**
 * Strips optional badge pills/bullets (e.g. `• New`, `• Paid`, `Preview`) from a model
 * display label and normalizes whitespace.
 */
export function stripModelBadgeText(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';
  let cleaned = raw.replace(/\s+/g, ' ').trim();
  let prev = '';
  while (cleaned !== prev) {
    prev = cleaned;
    cleaned = cleaned
      .replace(MODEL_BADGE_TRAILING_RE, '')
      .replace(/\s*[•·]\s*$/g, '')
      .trim();
  }
  return cleaned;
}

function collectElementTextChunks(root: Element): string[] {
  const chunks: string[] = [];
  const rootInsideCarousel = Boolean(root.closest('ms-model-carousel'));
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = (node.textContent || '').trim();
      if (t) chunks.push(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (el.tagName === 'STYLE' || el.tagName === 'SCRIPT' || el.tagName === 'SVG') return;
    if (isOwnUiNode(el)) return;
    if (!rootInsideCarousel && el.tagName === 'MS-MODEL-CAROUSEL') return;
    for (const child of el.childNodes) {
      walk(child);
    }
  };
  walk(root);
  return chunks;
}

export function extractCanonicalSlugFromElement(el: Element | null): string | null {
  if (!el || isOwnUiNode(el)) return null;

  // Pass 0: Prefer explicit model subtitle elements (e.g. `span.model-subtitle`, `.subtitle`)
  const rootInsideCarousel = Boolean(el.closest('ms-model-carousel'));
  const subtitleEls = el.querySelectorAll('span.model-subtitle, .model-subtitle, .subtitle');
  for (const subEl of subtitleEls) {
    if (isOwnUiNode(subEl)) continue;
    if (!rootInsideCarousel && subEl.closest('ms-model-carousel')) continue;
    const subTxt = (subEl.textContent || '').trim();
    if (subTxt && /^[a-z0-9][a-z0-9._/-]*$/i.test(subTxt) && subTxt.includes('-')) {
      return normalizeModelId(subTxt);
    }
  }

  const chunks = collectElementTextChunks(el);
  if (chunks.length === 0) return null;

  // Pass 1: Prefer an exact standalone model ID subtitle (e.g. "gemini-4-neon", "gemini-helium").
  // If multiple exact slugs appear, prefer a versioned slug (contains a digit) over an unversioned one.
  let firstExactSlug: string | null = null;
  for (const chunk of chunks) {
    if (CANONICAL_MODEL_SLUG_EXACT_RE.test(chunk)) {
      const normalized = normalizeModelId(chunk);
      if (/\d/.test(normalized)) return normalized;
      if (!firstExactSlug) firstExactSlug = normalized;
    }
  }
  if (firstExactSlug) return firstExactSlug;

  // Pass 2: Look for a hyphenated slug within space-separated chunks (avoids textContent concatenation bugs
  // like "Gemini Neongemini-4-neonFaster..." breaking \b word boundaries).
  const joined = chunks.join(' ');
  const slugMatch = joined.match(CANONICAL_MODEL_SLUG_INLINE_RE);
  if (slugMatch) {
    return normalizeModelId(slugMatch[1]);
  }
  return null;
}

export function extractModelIdFromElement(el: Element | null): string | null {
  if (!el || isOwnUiNode(el)) return null;
  const slug = extractCanonicalSlugFromElement(el);
  if (slug) return slug;
  const chunks = collectElementTextChunks(el);
  if (chunks.length === 0) return null;
  return extractModelIdFromText(chunks.join(' '));
}

export function extractModelIdFromText(txt: string): string | null {
  if (!txt || typeof txt !== 'string') return null;

  const slugMatch = txt.match(CANONICAL_MODEL_SLUG_INLINE_RE);
  if (slugMatch) {
    return normalizeModelId(slugMatch[1]);
  }

  const dispMatch = txt.match(
    /\bgemini(?:\s+[0-9]+(?:\.[0-9]+)?)?(?:\s+(?:flash-lite|flash|pro|ultra|lite|nano|exp|preview|thinking|experimental|carbon|neon|argon|hydrogen|helium|decision|omni|[0-9]+(?:\.[0-9]+)?))+/i
  );
  if (dispMatch) {
    return normalizeModelId(dispMatch[0].replace(/\s+/g, '-'));
  }

  const gemmaMatch = txt.match(/\bgemma\s+[0-9]+(?:\.[0-9]+)?(?:\s+[0-9a-z]+)?/i);
  if (gemmaMatch) {
    return normalizeModelId(gemmaMatch[0].replace(/\s+/g, '-'));
  }

  return null;
}

const MODEL_SELECTOR_CANDIDATES = [
  'ms-model-selector',
  'ms-model-selector-v3',
  'div.settings-model-selector',
  '[data-test-model-selector]',
  '[data-test-id*="model-selector"]',
  'button.model-selector-card',
  'ms-run-settings .model-selector',
  'ms-run-settings',
] as const;

export function findModelSelectorControl(): HTMLElement | null {
  const interactiveSelectors = [
    'ms-model-selector button',
    'ms-model-selector-v3 button',
    'button.model-selector-card',
    '[data-test-model-selector] button',
    '[data-test-id*="model-selector"] button',
    'ms-model-selector [role="combobox"]',
    'ms-model-selector mat-select',
    'ms-model-selector select',
    'div.settings-model-selector button',
    'div.settings-model-selector [role="combobox"]',
    'ms-run-settings .model-selector button',
    'ms-run-settings .model-selector',
  ];

  for (const sel of interactiveSelectors) {
    const nodes = document.querySelectorAll<HTMLElement>(sel);
    for (const node of nodes) {
      if (isOwnUiNode(node) || node.closest('ms-model-carousel')) continue;
      return node;
    }
  }

  for (const sel of MODEL_SELECTOR_CANDIDATES) {
    const node = document.querySelector<HTMLElement>(sel);
    if (!node || isOwnUiNode(node) || node.closest('ms-model-carousel')) continue;
    const inner = node.querySelector<HTMLElement>(
      'button, select, mat-select, [role="combobox"], [role="button"]'
    );
    if (inner && !isOwnUiNode(inner) && !inner.closest('ms-model-carousel')) return inner;
    if (sel !== 'ms-run-settings') return node;
  }

  const panel = findRunSettingsPanel();
  if (panel) {
    const candidates = panel.querySelectorAll<HTMLElement>(
      'button, select, mat-select, [role="combobox"], [role="button"]'
    );
    for (const el of candidates) {
      if (isOwnUiNode(el) || el.closest('ms-model-carousel')) continue;
      if (extractModelIdFromText(el.textContent || '')) return el;
    }
  }

  return null;
}

function extractCleanHeaderTitle(container: Element, excludeSlug?: string | null): string {
  const parts: string[] = [];
  const slugLower = (excludeSlug || '').trim().toLowerCase();

  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const t = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || t === '•' || t === '·' || MODEL_BADGE_EXACT_RE.test(t)) return;
      if (slugLower && t.toLowerCase() === slugLower) return;
      parts.push(t);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (isOwnUiNode(el)) return;
    const tag = el.tagName;
    if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'SVG' || tag === 'MAT-ICON' || tag === 'BUTTON') {
      return;
    }
    if (
      el.matches(
        'span.model-subtitle, .model-subtitle, .subtitle, [class*="badge" i], [class*="pill" i], [class*="tag" i], [class*="chip" i]'
      )
    ) {
      return;
    }
    const leafTxt = el.children.length === 0 ? (el.textContent || '').trim() : '';
    if (leafTxt && (leafTxt === '•' || leafTxt === '·' || MODEL_BADGE_EXACT_RE.test(leafTxt))) {
      return;
    }
    for (const child of el.childNodes) {
      walk(child);
    }
  };

  walk(container);
  let joined = stripModelBadgeText(parts.join(' '));
  if (slugLower && joined.toLowerCase().endsWith(slugLower) && joined.length > slugLower.length) {
    joined = stripModelBadgeText(joined.slice(0, joined.length - slugLower.length));
  }
  return joined;
}

export function readActiveModelLabel(): string | null {
  const ctrl = findModelSelectorControl();
  if (ctrl) {
    if (ctrl.tagName === 'SELECT') {
      const sel = ctrl as HTMLSelectElement;
      const opt = sel.options[sel.selectedIndex];
      const txt = stripModelBadgeText(opt?.textContent || '');
      if (txt) return txt;
    }
    const activeSlug = extractCanonicalSlugFromElement(ctrl);
    const titleEl = ctrl.querySelector<HTMLElement>(
      '.title, .model-title, .row-header-text, [class*="model-name"], h3, h4'
    );
    if (titleEl && !isOwnUiNode(titleEl)) {
      const titleTxt = extractCleanHeaderTitle(titleEl, activeSlug);
      if (titleTxt && titleTxt.length <= 64) return titleTxt;
    }
    const cleanCtrl = extractCleanHeaderTitle(ctrl, activeSlug);
    if (cleanCtrl && cleanCtrl.length <= 120) return cleanCtrl;
    const raw = stripModelBadgeText(ctrl.textContent || '');
    if (raw && raw.length <= 120) return raw;
  }
  const fallback = readModelForMeter('unknown');
  return fallback !== 'unknown' ? fallback : null;
}

export interface ModelCarouselRowInfo {
  id: string;
  label: string;
  clickTarget: HTMLButtonElement;
  rowEl: HTMLElement;
}

/**
 * Locates AI Studio's open `Model selection` drawer (`ms-model-carousel.in-model-selector`).
 */
export function findModelSelectionDrawer(doc: Document = document): HTMLElement | null {
  const primary = Array.from(
    doc.querySelectorAll<HTMLElement>('ms-model-carousel.in-model-selector')
  ).filter((el) => !isOwnUiNode(el) && !isElementVisiblyHidden(el, doc));
  if (primary.length > 0) return primary[0];

  const fallback = Array.from(doc.querySelectorAll<HTMLElement>('ms-model-carousel')).filter(
    (el) =>
      !isOwnUiNode(el) &&
      !isElementVisiblyHidden(el, doc) &&
      Boolean(el.querySelector('ms-model-carousel-row'))
  );
  return fallback[0] ?? null;
}

export function isModelSelectionDrawerOpen(doc: Document = document): boolean {
  return Boolean(findModelSelectionDrawer(doc));
}

/**
 * Returns rendered `ms-model-carousel-row` elements inside AI Studio's open `Model selection` drawer.
 */
export function findModelCarouselRows(doc: Document = document): HTMLElement[] {
  const drawer = findModelSelectionDrawer(doc);
  if (!drawer) return [];
  return Array.from(drawer.querySelectorAll<HTMLElement>('ms-model-carousel-row')).filter(
    (row) => !isOwnUiNode(row) && !isElementVisiblyHidden(row, doc)
  );
}

/**
 * Parses a single `ms-model-carousel-row` from AI Studio's `Model selection` drawer:
 * - Clickable target is strictly `button.content-button` (never the outer row or star/copy/docs buttons).
 * - Model ID comes from `.row-header-text span.model-subtitle` (trimmed, lowercased, normalized).
 * - Display label comes from `.row-header-text` excluding `.model-subtitle` and badge pills (`New`, `Paid`, `•`).
 */
export function readCarouselRowModelInfo(row: HTMLElement): ModelCarouselRowInfo | null {
  if (!row || isOwnUiNode(row)) return null;
  const contentBtn = row.querySelector<HTMLButtonElement>('button.content-button');
  if (!contentBtn || isOwnUiNode(contentBtn) || contentBtn.disabled) return null;

  const subtitleEl =
    contentBtn.querySelector<HTMLElement>('.row-header-text span.model-subtitle, span.model-subtitle, .model-subtitle') ??
    row.querySelector<HTMLElement>('.row-header-text span.model-subtitle, span.model-subtitle, .model-subtitle');
  const rawSubtitle = (subtitleEl?.textContent || '').trim().toLowerCase();

  const id =
    (rawSubtitle ? normalizeModelId(rawSubtitle) : null) ||
    extractModelIdFromElement(contentBtn);
  if (!id || id === 'unknown') return null;

  const headerTextEl =
    contentBtn.querySelector<HTMLElement>('.row-header-text') ??
    row.querySelector<HTMLElement>('.row-header-text');

  let label = headerTextEl ? extractCleanHeaderTitle(headerTextEl, rawSubtitle || id) : '';
  if (!label) {
    label = extractCleanHeaderTitle(contentBtn, rawSubtitle || id);
  }
  if (!label || label.length > 64) {
    label = id;
  }

  return {
    id,
    label,
    clickTarget: contentBtn,
    rowEl: row,
  };
}

/**
 * Locates the search input inside AI Studio's open `Model selection` drawer.
 */
export function findModelDrawerSearchInput(doc: Document = document): HTMLInputElement | null {
  const drawer = findModelSelectionDrawer(doc);
  const scopes: ParentNode[] = [];
  if (drawer) {
    scopes.push(drawer);
    const drawerHost = drawer.closest<HTMLElement>(
      '.cdk-overlay-pane, [role="dialog"], mat-dialog-container, ms-sliding-right-panel, ms-right-side-panel'
    );
    if (drawerHost && drawerHost !== drawer) {
      scopes.push(drawerHost);
    }
  }
  scopes.push(doc);

  const selectors = [
    'input[ms-input][placeholder*="Search for a model" i]',
    'input[placeholder*="Search for a model" i]',
    'input[ms-input][aria-label="Search" i]',
    'input[placeholder*="model" i]',
  ];

  for (const scope of scopes) {
    for (const sel of selectors) {
      const inputs = Array.from(scope.querySelectorAll<HTMLInputElement>(sel));
      for (const input of inputs) {
        if (isOwnUiNode(input) || input.disabled || input.readOnly) continue;
        if (isElementVisiblyHidden(input, doc)) continue;
        if (scope === doc && !input.closest('ms-model-carousel, .cdk-overlay-container, [role="dialog"]')) {
          if (!/search for a model/i.test(input.getAttribute('placeholder') || '')) {
            continue;
          }
        }
        return input;
      }
    }
  }

  return null;
}

/**
 * Locates a close/dismiss button for an open `Model selection` drawer if present.
 */
export function findModelDrawerCloseButton(doc: Document = document): HTMLElement | null {
  const drawer = findModelSelectionDrawer(doc);
  if (!drawer) return null;
  const host =
    drawer.closest<HTMLElement>(
      '.cdk-overlay-pane, [role="dialog"], mat-dialog-container'
    ) ?? drawer;
  const buttons = Array.from(host.querySelectorAll<HTMLElement>('button')).filter(
    (b) =>
      !isOwnUiNode(b) &&
      !b.closest('ms-model-carousel-row') &&
      !(b instanceof HTMLButtonElement && b.disabled) &&
      !isElementVisiblyHidden(b, doc)
  );
  return (
    buttons.find((b) => {
      const meta = [
        b.getAttribute('aria-label'),
        b.getAttribute('title'),
        b.getAttribute('mattooltip'),
        b.className,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return /\b(close|dismiss)\b/.test(meta);
    }) ?? null
  );
}

export function readModelForMeter(fallback = 'unknown'): string {
  let displayFallback: string | null = null;

  for (const sel of MODEL_SELECTOR_CANDIDATES) {
    const node = document.querySelector(sel);
    if (!node || isOwnUiNode(node)) continue;

    const canonicalSlug = extractCanonicalSlugFromElement(node);
    if (canonicalSlug && canonicalSlug !== 'unknown') {
      return canonicalSlug;
    }

    if (!displayFallback) {
      const parsed = extractModelIdFromElement(node);
      if (parsed && parsed !== 'unknown') {
        displayFallback = parsed;
      }
    }
  }

  if (displayFallback) return displayFallback;
  return fallback || 'unknown';
}

function parseTokenCountText(txt: string, allowBareDigits = false): number | null {
  if (!txt) return null;
  const slashMatch = txt.match(/([\d,]+)\s*\/\s*[\d,.]+\s*[kmb]?/i);
  if (slashMatch) {
    const val = parseInt(slashMatch[1].replace(/,/g, ''), 10);
    if (Number.isFinite(val) && val >= 0) return val;
  }
  const tokMatch = txt.match(/([\d,]+)\s*tokens?\b/i);
  if (tokMatch) {
    const val = parseInt(tokMatch[1].replace(/,/g, ''), 10);
    if (Number.isFinite(val) && val >= 0) return val;
  }
  if (allowBareDigits) {
    const bareMatch = txt.match(/^\s*([\d,]+)\s*$/);
    if (bareMatch) {
      const val = parseInt(bareMatch[1].replace(/,/g, ''), 10);
      if (Number.isFinite(val) && val >= 0) return val;
    }
  }
  return null;
}

function isElementVisiblyHidden(el: Element, root: Document): boolean {
  let cur: Element | null = el;
  while (cur && cur !== root.body && cur !== root.documentElement) {
    if (
      cur.hasAttribute('hidden') ||
      cur.hasAttribute('inert') ||
      cur.getAttribute('aria-hidden') === 'true' ||
      cur.getAttribute('data-aispp-zen-hide') === 'true'
    ) {
      return true;
    }
    if (cur instanceof HTMLElement) {
      if (
        cur.style.display === 'none' ||
        cur.style.visibility === 'hidden' ||
        cur.style.opacity === '0'
      ) {
        return true;
      }
      const computed = root.defaultView?.getComputedStyle?.(cur);
      if (computed) {
        if (computed.display === 'none' || computed.visibility === 'hidden') {
          return true;
        }
        const opacityRaw = computed.opacity;
        if (opacityRaw !== '' && Number.isFinite(parseFloat(opacityRaw)) && parseFloat(opacityRaw) === 0) {
          return true;
        }
      }
    }
    cur = cur.parentElement;
  }
  return false;
}

function hasMeasuredRect(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  return (
    rect.width > 0 ||
    rect.height > 0 ||
    rect.left !== 0 ||
    rect.top !== 0 ||
    rect.right !== 0 ||
    rect.bottom !== 0
  );
}

function isRectOnScreen(rect: DOMRect, viewportWidth: number): boolean {
  if (rect.width <= 40 || rect.height <= 40) return false;
  if (viewportWidth > 0) {
    if (rect.left >= viewportWidth - 20) return false;
    if (rect.right <= 20) return false;
  }
  return true;
}

function isRightPanelNodeCollapsed(
  el: Element,
  doc: Document,
  hasLayoutEngine: boolean
): boolean {
  if (isElementVisiblyHidden(el, doc)) return true;

  const viewportWidth = doc.defaultView?.innerWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 0);
  let cur: Element | null = el;

  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    if (cur.getAttribute('aria-expanded') === 'false') return true;

    const cls = (typeof cur.className === 'string' ? cur.className : '').toLowerCase();
    const hasExplicitOpenClass = /\b(open|opened|expanded|mat-drawer-opened)\b/.test(cls);
    const hasExplicitClosedClass =
      /\b(collapsed|closed|hidden|mat-drawer-closed|panel-collapsed|sliding-panel-closed)\b/.test(
        cls
      );
    if (hasExplicitClosedClass && !hasExplicitOpenClass) {
      return true;
    }

    if (
      cur === el ||
      cur.matches('ms-sliding-right-panel, ms-right-side-panel, ms-run-settings')
    ) {
      if (hasLayoutEngine || hasMeasuredRect(cur)) {
        const rect = cur.getBoundingClientRect();
        if (!isRectOnScreen(rect, viewportWidth)) {
          return true;
        }
      }
    }

    cur = cur.parentElement;
  }

  return false;
}

const RIGHT_PANEL_SELECTOR = 'ms-sliding-right-panel, ms-right-side-panel, ms-run-settings';

/**
 * Reports structural visibility metadata for AI Studio's right-hand Run Settings panel(s),
 * strictly separating mounted-but-collapsed/off-screen DOM nodes from visibly open panels.
 */
export function getRightPanelVisibilityInfo(
  doc: Document = document
): { open: boolean; panels: number } {
  const rightPanelContainers = Array.from(doc.querySelectorAll(RIGHT_PANEL_SELECTOR)).filter(
    (el) => !isOwnUiNode(el)
  );
  if (rightPanelContainers.length === 0) {
    return { open: false, panels: 0 };
  }

  const bodyRect = doc.body?.getBoundingClientRect?.();
  const hasLayoutEngine = Boolean(bodyRect && (bodyRect.width > 0 || bodyRect.height > 0));

  const runSettingsEls = rightPanelContainers.filter(
    (el) => el.tagName.toLowerCase() === 'ms-run-settings'
  );
  for (const el of runSettingsEls) {
    if (!isRightPanelNodeCollapsed(el, doc, hasLayoutEngine)) {
      return { open: true, panels: rightPanelContainers.length };
    }
  }

  // Check sliding/right-side panel shells and any ms-run-settings-slide-toggle inside them
  const shellEls = rightPanelContainers.filter(
    (el) => el.tagName.toLowerCase() !== 'ms-run-settings'
  );
  for (const shell of shellEls) {
    if (isRightPanelNodeCollapsed(shell, doc, hasLayoutEngine)) continue;

    // If real geometry is available (real browser or mocked rects), geometry + visibility already proved it is on-screen
    if (hasLayoutEngine || hasMeasuredRect(shell)) {
      return { open: true, panels: rightPanelContainers.length };
    }

    // Check visible run-settings slide toggle children if present inside the shell
    const slideToggles = Array.from(shell.querySelectorAll('ms-run-settings-slide-toggle')).filter(
      (t) => !isOwnUiNode(t)
    );
    if (slideToggles.some((t) => !isRightPanelNodeCollapsed(t, doc, hasLayoutEngine))) {
      return { open: true, panels: rightPanelContainers.length };
    }

    // Fallback for unmocked jsdom environments (all 0x0 rects): rely on explicit open state or populated settings text
    const cls = (typeof shell.className === 'string' ? shell.className : '').toLowerCase();
    const ariaExpanded = shell.getAttribute('aria-expanded');
    const txt = (shell.textContent || '').trim();
    const looksPopulatedOrOpen =
      ariaExpanded === 'true' ||
      /\b(open|opened|expanded|mat-drawer-opened)\b/.test(cls) ||
      /run settings|thinking level|temperature|model settings/i.test(txt);
    if (looksPopulatedOrOpen) {
      return { open: true, panels: rightPanelContainers.length };
    }
  }

  return { open: false, panels: rightPanelContainers.length };
}

/**
 * Detects whether AI Studio's left navigation sidebar is intentionally collapsed
 * by locating a visible "Open navigation menu" / navigation-menu toggle button in the header.
 */
const COLLAPSED_NAV_TOGGLE_SELECTOR = [
  'button[aria-label="Open navigation menu"]',
  'button[aria-label*="navigation menu" i]',
  '[role="button"][aria-label*="navigation menu" i]',
].join(', ');

export function findCollapsedNavMenuToggle(doc: Document = document): HTMLElement | null {
  const candidates = Array.from(
    doc.querySelectorAll<HTMLElement>(COLLAPSED_NAV_TOGGLE_SELECTOR)
  ).filter((el) => !isOwnUiNode(el));
  if (candidates.length === 0) return null;

  const bodyRect = doc.body?.getBoundingClientRect?.();
  const hasLayoutEngine = Boolean(bodyRect && (bodyRect.width > 0 || bodyRect.height > 0));

  for (const el of candidates) {
    if (isElementVisiblyHidden(el, doc)) continue;
    if (hasLayoutEngine || hasMeasuredRect(el)) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
    }
    const aria = (el.getAttribute('aria-label') || '').trim().toLowerCase();
    const expanded = el.getAttribute('aria-expanded');
    if (/\b(close|hide|collapse)\b/.test(aria) && expanded !== 'false') {
      continue;
    }
    return el;
  }
  return null;
}

/**
 * Returns true when Powerpack Zen Mode is actively hiding AI Studio sidebars.
 */
export function isZenModeActive(doc: Document = document): boolean {
  return Boolean(doc.querySelector('[data-aispp-zen-hide="true"]'));
}

/**
 * Detects whether AI Studio's right-hand Run Settings panel is currently collapsed
 * or hidden (including via Powerpack Zen Mode), so health probes avoid false-positive
 * warnings when panel-hosted token counters are intentionally not rendered visibly.
 */
export function isRunSettingsPanelCollapsed(doc: Document = document): boolean {
  const { open, panels } = getRightPanelVisibilityInfo(doc);
  if (open) {
    return false;
  }

  // Explicit Zen Mode hiding right panel or sidebars
  if (doc.querySelector('[data-aispp-zen-hide="true"]')) {
    return true;
  }

  // If right-panel containers exist in DOM and none are visibly open on screen, the panel is collapsed
  if (panels > 0) {
    return true;
  }

  // Fallback: explicit collapsed Run Settings toggle button in header/rail
  const toggleButtons = Array.from(
    doc.querySelectorAll('button[aria-label], [role="button"][aria-label]')
  ).filter((el) => !isOwnUiNode(el));
  for (const btn of toggleButtons) {
    const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
    if (!aria.includes('run settings')) continue;
    if (
      btn.getAttribute('aria-expanded') === 'false' ||
      /\b(open|show|expand)\b/.test(aria)
    ) {
      return true;
    }
  }

  return false;
}

const RUN_SETTINGS_TOGGLE_SELECTOR = [
  'button[aria-label*="run settings" i]',
  '[role="button"][aria-label*="run settings" i]',
  'button[title*="run settings" i]',
  'button[mattooltip*="run settings" i]',
  'button[aria-label*="model settings" i]',
  '[role="button"][aria-label*="model settings" i]',
].join(', ');

/**
 * Locates the visible toggle button that expands or collapses AI Studio's right-hand
 * Run Settings panel.
 */
export function findRunSettingsToggleButton(
  intent?: 'open' | 'close',
  doc: Document = document
): HTMLElement | null {
  const candidates = Array.from(
    doc.querySelectorAll<HTMLElement>(RUN_SETTINGS_TOGGLE_SELECTOR)
  ).filter((el) => {
    if (isOwnUiNode(el)) return false;
    if (el instanceof HTMLButtonElement && el.disabled) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    if (isElementVisiblyHidden(el, doc)) return false;
    return true;
  });

  if (candidates.length === 0) return null;

  const getMeta = (el: HTMLElement): string =>
    [
      el.getAttribute('aria-label'),
      el.getAttribute('title'),
      el.getAttribute('mattooltip'),
      el.textContent,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

  if (intent === 'open') {
    const exactOpen = candidates.find((el) => {
      const meta = getMeta(el);
      return (
        el.getAttribute('aria-expanded') === 'false' ||
        /\b(open|show|expand)\b/.test(meta)
      );
    });
    if (exactOpen) return exactOpen;
  } else if (intent === 'close') {
    const exactClose = candidates.find((el) => {
      const meta = getMeta(el);
      return (
        el.getAttribute('aria-expanded') === 'true' ||
        /\b(close|hide|collapse)\b/.test(meta)
      );
    });
    if (exactClose) return exactClose;
  }

  return candidates.find((el) => /\btoggle\b/.test(getMeta(el))) ?? candidates[0] ?? null;
}

const TOKEN_COUNTER_HOST_SELECTOR =
  'ms-token-status, ms-token-count .v3-token-count-value, ms-token-count, .v3-token-count-value, .token-count-container, .token-count';

const HEADER_TOKEN_CONTAINER_SELECTOR =
  'ms-prompt-header, ms-header, ms-toolbar, header, .prompt-header, [class*="prompt-header"]';

const TOKEN_LOADING_INDICATOR_SELECTOR = [
  '[class*="skeleton" i]',
  '[class*="shimmer" i]',
  '[class*="loading" i]',
  '[class*="spinner" i]',
  '[class*="placeholder" i]',
  'mat-spinner',
  'mat-progress-spinner',
  'mat-progress-bar',
  '[role="progressbar"]',
  '[aria-busy="true"]',
].join(', ');

const TOKEN_RECALC_LABEL_RE =
  /^(?:(?:counting|calculating|loading)\s+)?(?:[-–—•·…]*\s*)?tokens?$/i;

function hasLoadingIndicatorNearby(el: Element): boolean {
  if (el.getAttribute('aria-busy') === 'true') return true;
  const cls = typeof el.className === 'string' ? el.className : '';
  if (/(?:skeleton|shimmer|loading|spinner|placeholder)/i.test(cls)) return true;
  if (el.querySelector(TOKEN_LOADING_INDICATOR_SELECTOR)) return true;
  const parent = el.parentElement;
  if (parent && !isOwnUiNode(parent)) {
    if (parent.getAttribute('aria-busy') === 'true') return true;
    const parentCls = typeof parent.className === 'string' ? parent.className : '';
    if (/(?:skeleton|shimmer|loading|spinner)/i.test(parentCls)) return true;
    if (parent.querySelector(TOKEN_LOADING_INDICATOR_SELECTOR)) return true;
  }
  return false;
}

function isTokenCounterRecalculatingNode(el: Element, root: Document): boolean {
  if (isOwnUiNode(el) || isHiddenAlertNode(el) || isElementVisiblyHidden(el, root)) {
    return false;
  }
  if (el.closest('input, textarea, h1, h2, [data-test-id="prompt-title"]')) {
    return false;
  }
  const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
  if (/\d/.test(txt)) return false;
  if (TOKEN_RECALC_LABEL_RE.test(txt)) {
    return true;
  }
  if (txt.length > 0 && txt.length <= 40 && /\btokens?\b/i.test(txt) && hasLoadingIndicatorNearby(el)) {
    return true;
  }
  return false;
}

export function getHeaderTokenCount(root: Document = document): number | null {
  const candidates = root.querySelectorAll(TOKEN_COUNTER_HOST_SELECTOR);
  for (const node of candidates) {
    if (isOwnUiNode(node) || isHiddenAlertNode(node) || isElementVisiblyHidden(node, root)) {
      continue;
    }
    const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
    if (!txt) continue;
    const parsed = parseTokenCountText(txt, true);
    if (parsed !== null) return parsed;
  }

  const headerNodes = root.querySelectorAll(HEADER_TOKEN_CONTAINER_SELECTOR);
  for (const header of headerNodes) {
    if (isOwnUiNode(header) || isHiddenAlertNode(header) || isElementVisiblyHidden(header, root)) {
      continue;
    }
    const txt = (header.textContent || '').replace(/\s+/g, ' ').trim();
    const parsed = parseTokenCountText(txt, false);
    if (parsed !== null) return parsed;
  }
  return null;
}

/**
 * Inspects AI Studio's token counter in both settled numeric and recalculating/skeleton states.
 * Keeps `getHeaderTokenCount()` returning `null` while recalculating so quota/usage trackers
 * never log bogus `0` counts, while health probes avoid false-positive warnings.
 */
export function getHeaderTokenCounterStatus(doc: Document = document): HeaderTokenCounterStatus {
  const count = getHeaderTokenCount(doc);
  if (count !== null) {
    return { found: true, loading: false, count };
  }

  // 1. Dedicated token-count host elements in skeleton/loading state
  const tokenHosts = doc.querySelectorAll(TOKEN_COUNTER_HOST_SELECTOR);
  for (const host of tokenHosts) {
    if (isOwnUiNode(host) || isHiddenAlertNode(host) || isElementVisiblyHidden(host, doc)) {
      continue;
    }
    if (isTokenCounterRecalculatingNode(host, doc) || hasLoadingIndicatorNearby(host)) {
      return { found: true, loading: true, count: null };
    }
  }

  // 2. Top header / toolbar containers rendering a skeleton shimmer alongside "tokens"
  const headerNodes = doc.querySelectorAll(HEADER_TOKEN_CONTAINER_SELECTOR);
  for (const header of headerNodes) {
    if (isOwnUiNode(header) || isHiddenAlertNode(header) || isElementVisiblyHidden(header, doc)) {
      continue;
    }
    const innerCandidates = header.querySelectorAll(
      'ms-token-count, ms-token-status, [class*="token" i], span, div, p'
    );
    for (const el of innerCandidates) {
      if (isTokenCounterRecalculatingNode(el, doc)) {
        return { found: true, loading: true, count: null };
      }
    }
  }

  return { found: false, loading: false, count: null };
}

export function readTokenCountFromDom(): number | null {
  return getHeaderTokenCount(document);
}

const TOAST_ALERT_SELECTOR =
  '.mat-mdc-snack-bar-container, simple-snack-bar, .mat-mdc-snack-bar-label, [class*="snack-bar"], ms-toast, [class*="toast"], [aria-live="assertive"]';
const MODAL_ALERT_SELECTOR = 'mat-dialog-container, [role="dialog"], [role="alertdialog"]';
const BANNER_ALERT_SELECTOR =
  '[role="alert"], ms-error-banner, ms-quota-banner, ms-upgrade-banner, ms-rate-limit-banner, ms-upsell-banner, [class*="upgrade-banner"], [class*="quota-banner"], [class*="limit-banner"], [class*="rate-limit"], [class*="error-banner"], [class*="upsell"], .error-message, [class*="banner"]';
const TURN_ERROR_SELECTOR =
  '[role="alert"], .error, .error-message, .model-error, [class*="error"], [class*="rate-limit"]';

export function extractResetCountdownText(text: string): string | undefined {
  if (!text) return undefined;
  const m = text.match(
    /resets?\s+in\s+((?:\d+\s*(?:hours?|hrs?|h)\s*,?\s*)?(?:\d+\s*(?:minutes?|mins?|m))?(?:\s*,?\s*\d+\s*(?:seconds?|secs?|s))?)/i
  );
  if (!m) return undefined;
  const raw = m[1].trim().replace(/,\s*$/, '');
  if (!raw) return undefined;
  const hMatch = raw.match(/(\d+)\s*(?:hours?|hrs?|h)\b/i);
  const mMatch = raw.match(/(\d+)\s*(?:minutes?|mins?|m)\b/i);
  const sMatch = raw.match(/(\d+)\s*(?:seconds?|secs?|s)\b/i);
  const parts: string[] = [];
  if (hMatch) parts.push(`${hMatch[1]}h`);
  if (mMatch) parts.push(`${mMatch[1]}m`);
  if (sMatch && parts.length === 0) parts.push(`${sMatch[1]}s`);
  return parts.length > 0 ? parts.join(' ') : raw;
}

export function isDailyLockoutText(txt: string): boolean {
  return (
    /daily limit of (?:tokens|requests)/i.test(txt) ||
    /out of free generations/i.test(txt) ||
    /reached (?:your|the)\s+(?:[\w\s]{0,40}\s+)?daily\s+(?:(?:token|request)\s+)?limit/i.test(txt) ||
    /daily limit for this model/i.test(txt) ||
    /reached your google ai (?:pro|ultra|free)?\s*limit/i.test(txt) ||
    (/upgrade to google ai (?:ultra|pro)/i.test(txt) && /(?:limit|quota|api key)/i.test(txt)) ||
    (/continue to upgrade/i.test(txt) && /(?:limit|quota|generations)/i.test(txt)) ||
    (/quota exceeded/i.test(txt) &&
      /(?:daily limit|try again tomorrow|resets in \d+\s*(?:hours?|hrs?|h))/i.test(txt))
  );
}

export function isRateLimitText(txt: string): boolean {
  return (
    /reached (?:your|the)\s+rate limit/i.test(txt) ||
    /rate limit(?:\s+exceeded|\s+reached|\.\s*please try again)/i.test(txt) ||
    /quota exceeded/i.test(txt) ||
    /resource_exhausted/i.test(txt) ||
    /too many requests/i.test(txt)
  );
}

function isHiddenAlertNode(el: Element): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
  if (el instanceof HTMLElement && el.style.display === 'none') return true;
  return false;
}

function classifyAlertSurface(el: Element): LockoutSignalSurface {
  if (el.closest('ms-chat-turn, [data-turn-role="Model"]')) return 'turn_error';
  if (el.matches(MODAL_ALERT_SELECTOR) || el.closest(MODAL_ALERT_SELECTOR)) return 'modal';
  if (el.matches(TOAST_ALERT_SELECTOR) || el.closest(TOAST_ALERT_SELECTOR)) return 'toast';
  if (el.matches(BANNER_ALERT_SELECTOR)) return 'banner';
  return 'alert';
}

function classifyLimitText(txt: string): LockoutSignalKind | null {
  if (isDailyLockoutText(txt)) return 'daily';
  if (isRateLimitText(txt)) return 'rate';
  return null;
}

export function findLockoutAlertSignals(): LockoutAlertSignal[] {
  const combinedSelector = [TOAST_ALERT_SELECTOR, MODAL_ALERT_SELECTOR, BANNER_ALERT_SELECTOR].join(
    ', '
  );
  const candidates = new Set<Element>(Array.from(document.querySelectorAll(combinedSelector)));

  // Only inspect the most recent model turns for inline error elements so 90-turn chats
  // never walk historical turns or code-block syntax tokens on every mutation.
  const modelTurns = findModelTurns();
  const recentTurns = modelTurns.length > 3 ? modelTurns.slice(-3) : modelTurns;
  for (const turn of recentTurns) {
    for (const errEl of turn.querySelectorAll(TURN_ERROR_SELECTOR)) {
      if (errEl.closest('ms-code-block, pre, code')) continue;
      candidates.add(errEl);
    }
  }

  const matched: LockoutAlertSignal[] = [];

  for (const node of candidates) {
    if (isOwnUiNode(node) || isHiddenAlertNode(node)) continue;
    if (node.closest('ms-code-block, pre')) continue;

    // Never confuse ordinary chat response prose with a toast/modal/banner
    const inChatTurn = Boolean(node.closest('ms-chat-turn, [data-turn-role="Model"]'));
    if (inChatTurn && !node.matches(TURN_ERROR_SELECTOR)) continue;

    const rawTxt = (node.textContent || '').replace(/\s+/g, ' ').trim();
    if (!rawTxt || rawTxt.length > 1200) continue;
    if (inChatTurn && rawTxt.length > 400) continue;

    const kind = classifyLimitText(rawTxt);
    if (!kind) continue;

    matched.push({
      element: node,
      kind,
      surface: classifyAlertSurface(node),
      text: rawTxt,
      resetText: extractResetCountdownText(rawTxt),
    });
  }

  // Prefer the innermost matching node when wrappers and inner alerts both match.
  const innermost = matched.filter(
    (sig) => !matched.some((other) => other.element !== sig.element && sig.element.contains(other.element))
  );

  // Order daily signals ahead of transient rate errors, and modal/toast/banner ahead of turn_error.
  const surfaceRank: Record<LockoutSignalSurface, number> = {
    toast: 0,
    modal: 1,
    banner: 2,
    alert: 3,
    turn_error: 4,
  };
  return innermost.sort((a, b) => {
    const kindDiff = (a.kind === 'daily' ? 0 : 1) - (b.kind === 'daily' ? 0 : 1);
    if (kindDiff !== 0) return kindDiff;
    return surfaceRank[a.surface] - surfaceRank[b.surface];
  });
}

export function findLockoutAlertElements(): Element[] {
  return findLockoutAlertSignals()
    .filter((s) => s.kind === 'daily')
    .map((s) => s.element);
}

export function findLockoutAlertElement(): Element | null {
  return findLockoutAlertElements()[0] ?? null;
}

export function inspectTurnError(turnEl: Element | null): TurnErrorInfo | null {
  if (!turnEl || isOwnUiNode(turnEl)) return null;

  const errorNodes = Array.from(turnEl.querySelectorAll(TURN_ERROR_SELECTOR));
  for (const node of errorNodes) {
    if (isOwnUiNode(node) || isHiddenAlertNode(node)) continue;
    const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
    if (!txt || txt.length > 500) continue;
    const kind = classifyLimitText(txt);
    if (kind) {
      return {
        isError: true,
        kind,
        message: txt,
        resetText: extractResetCountdownText(txt),
        surface: 'turn_error',
      };
    }
    if (/failed to generate content|an internal error has occurred|something went wrong/i.test(txt)) {
      return {
        isError: true,
        kind: 'unknown',
        message: txt,
        resetText: extractResetCountdownText(txt),
        surface: 'turn_error',
      };
    }
  }

  // Fallback: error-only turn text without a dedicated error class
  const cleaned = extractCleanResponse(turnEl, { raw: true }).replace(/\s+/g, ' ').trim();
  if (cleaned && cleaned.length <= 350) {
    const kind = classifyLimitText(cleaned);
    if (kind) {
      return {
        isError: true,
        kind,
        message: cleaned,
        resetText: extractResetCountdownText(cleaned),
        surface: 'turn_error',
      };
    }
  }

  return null;
}

export function findRerunButtonForTurn(turnEl: Element | null): HTMLButtonElement | null {
  const scopes: Element[] = [];
  if (turnEl) {
    const wrapper = turnEl.closest('ms-chat-turn') || turnEl;
    scopes.push(wrapper);
    if (wrapper.previousElementSibling) {
      scopes.push(wrapper.previousElementSibling);
    }
  } else {
    const turns = findModelTurns();
    const last = turns[turns.length - 1];
    if (last) {
      const wrapper = last.closest('ms-chat-turn') || last;
      scopes.push(wrapper);
      if (wrapper.previousElementSibling) {
        scopes.push(wrapper.previousElementSibling);
      }
    }
  }

  for (const scope of scopes) {
    const buttons = Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).filter(
      (b) => !isOwnUiNode(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true'
    );
    const match = buttons.find((b) => {
      const meta = [
        b.getAttribute('aria-label'),
        b.getAttribute('title'),
        b.getAttribute('mattooltip'),
        b.getAttribute('data-tooltip'),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      const txt = (b.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (/\b(rerun|re-run|retry|regenerate)\b/i.test(meta)) return true;
      if (/\b(rerun|re-run|retry|regenerate)\b/i.test(txt)) return true;
      return txt === 'refresh' || txt === 'replay';
    });
    if (match) return match;
  }

  return null;
}

export function findQuotaModalDismissButton(): HTMLButtonElement | null {
  const dialogs = Array.from(document.querySelectorAll(MODAL_ALERT_SELECTOR));
  for (const dlg of dialogs) {
    if (isOwnUiNode(dlg) || isHiddenAlertNode(dlg)) continue;
    const txt = (dlg.textContent || '').replace(/\s+/g, ' ').trim();
    if (!classifyLimitText(txt)) continue;
    const buttons = Array.from(dlg.querySelectorAll<HTMLButtonElement>('button')).filter(
      (b) => !isOwnUiNode(b) && !b.disabled
    );
    const closeBtn = buttons.find((b) => {
      const meta = [
        b.getAttribute('aria-label'),
        b.getAttribute('title'),
        b.textContent,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .trim();
      return (
        meta === 'close' ||
        meta === '✕' ||
        meta === '×' ||
        meta === 'x' ||
        meta.includes('close') ||
        meta.includes('dismiss') ||
        meta.includes('cancel') ||
        meta.includes('not now') ||
        meta.includes('maybe later') ||
        meta.includes('got it')
      );
    });
    if (closeBtn) return closeBtn;
  }
  return null;
}

const HEADER_CONTAINER_SELECTOR = [
  'ms-prompt-header',
  'ms-header',
  'header',
  '.prompt-header',
  '[class*="prompt-header"]',
  '[class*="title-container"]',
].join(', ');

const EDIT_BUTTON_EXCLUDED_ANCESTOR_SELECTOR = [
  'mat-dialog-container',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '.cdk-overlay-container',
  'ms-chat-turn',
  'ms-run-settings',
  'ms-prompt-box',
  'ms-system-instructions',
  'nav',
  'aside',
  'ms-navbar',
].join(', ');

function isEditTitleButtonCandidate(btn: HTMLButtonElement): boolean {
  if (isOwnUiNode(btn) || isHiddenAlertNode(btn)) return false;
  if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
  if (btn.closest(EDIT_BUTTON_EXCLUDED_ANCESTOR_SELECTOR)) return false;

  const meta = [
    btn.getAttribute('aria-label'),
    btn.getAttribute('title'),
    btn.getAttribute('mattooltip'),
    btn.getAttribute('data-tooltip'),
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  if (/\b(system instruction|code|message|turn|image|prompt box)\b/.test(meta)) {
    return false;
  }

  if (/\b(edit|rename)\b/.test(meta)) {
    return true;
  }

  const iconTxt = (btn.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
  return (
    iconTxt === 'edit' ||
    iconTxt === 'mode_edit' ||
    iconTxt === 'edit_outline' ||
    iconTxt === 'drive_file_rename_outline'
  );
}

export function findChatTitleEditButton(): HTMLButtonElement | null {
  // 1. Check buttons inside explicit prompt header containers first
  const headers = Array.from(document.querySelectorAll<HTMLElement>(HEADER_CONTAINER_SELECTOR));
  for (const header of headers) {
    if (isOwnUiNode(header) || header.closest(EDIT_BUTTON_EXCLUDED_ANCESTOR_SELECTOR)) continue;
    const buttons = Array.from(header.querySelectorAll<HTMLButtonElement>('button'));
    const match = buttons.find(isEditTitleButtonCandidate);
    if (match) return match;
  }

  // 2. Check buttons adjacent to the prompt title heading/element
  const titleNodes = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-test-id="prompt-title"], [class*="prompt-title"], h1'
    )
  );
  for (const titleEl of titleNodes) {
    if (isOwnUiNode(titleEl) || titleEl.closest(EDIT_BUTTON_EXCLUDED_ANCESTOR_SELECTOR)) continue;
    let cur: HTMLElement | null = titleEl.parentElement;
    for (let depth = 0; depth < 3 && cur && cur !== document.body; depth++) {
      if (cur.closest(EDIT_BUTTON_EXCLUDED_ANCESTOR_SELECTOR)) break;
      const buttons = Array.from(cur.querySelectorAll<HTMLButtonElement>('button'));
      const match = buttons.find(isEditTitleButtonCandidate);
      if (match) return match;
      cur = cur.parentElement;
    }
  }

  return null;
}

export function findSavePromptDialog(): HTMLElement | null {
  const dialogs = Array.from(document.querySelectorAll<HTMLElement>(MODAL_ALERT_SELECTOR)).filter(
    (d) => !isOwnUiNode(d) && !isHiddenAlertNode(d)
  );

  // Prefer innermost matching dialog container
  const matches = dialogs.filter((dlg) => {
    const heading = dlg.querySelector('h1, h2, h3, [mat-dialog-title], .mat-mdc-dialog-title');
    const headingTxt = (heading?.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (headingTxt === 'save prompt' || headingTxt.includes('save prompt')) {
      return true;
    }
    const labels = Array.from(dlg.querySelectorAll('label'));
    if (labels.some((l) => /prompt\s+name/i.test(l.textContent || ''))) {
      return true;
    }
    const fullTxt = (dlg.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
    return fullTxt.includes('save prompt') && fullTxt.includes('prompt name');
  });

  if (matches.length === 0) return null;
  const innermost = matches.filter(
    (dlg) => !matches.some((other) => other !== dlg && dlg.contains(other))
  );
  return innermost[0] ?? matches[0];
}

export function findSavePromptNameInput(dialog: HTMLElement): HTMLInputElement | null {
  if (!dialog || isOwnUiNode(dialog)) return null;

  // 1. Explicit label -> input association
  const labels = Array.from(dialog.querySelectorAll<HTMLLabelElement>('label'));
  for (const label of labels) {
    const txt = (label.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!txt.includes('prompt name')) continue;
    const forId = label.getAttribute('for');
    if (forId) {
      const byId = document.getElementById(forId);
      const target =
        byId && byId.tagName === 'INPUT' && dialog.contains(byId)
          ? (byId as HTMLInputElement)
          : Array.from(dialog.querySelectorAll<HTMLInputElement>('input')).find(
              (el) => el.id === forId
            ) ?? null;
      if (target) {
        return target;
      }
    }
    const container = label.closest('mat-form-field, .mat-mdc-form-field, .form-field') ?? label.parentElement;
    const nested = container?.querySelector<HTMLInputElement>('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])');
    if (nested) return nested;
  }

  // 2. Direct attribute match
  const attrMatch = dialog.querySelector<HTMLInputElement>(
    'input[aria-label*="prompt name" i], input[placeholder*="prompt name" i], input[name*="name" i], input[name*="title" i]'
  );
  if (attrMatch && !isOwnUiNode(attrMatch)) return attrMatch;

  // 3. First text-like input inside the dialog
  const inputs = Array.from(dialog.querySelectorAll<HTMLInputElement>('input')).filter((el) => {
    if (isOwnUiNode(el)) return false;
    const t = (el.type || 'text').toLowerCase();
    return t === 'text' || t === '';
  });
  return inputs[0] ?? null;
}

export function findSavePromptActionButton(
  dialog: HTMLElement,
  action: 'save' | 'cancel'
): HTMLButtonElement | null {
  if (!dialog || isOwnUiNode(dialog)) return null;
  const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button')).filter(
    (b) => !isOwnUiNode(b) && !isHiddenAlertNode(b)
  );
  const target = action.toLowerCase();
  return (
    buttons.find((b) => {
      const txt = (b.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      return txt === target;
    }) ??
    buttons.find((b) => {
      const aria = (b.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().toLowerCase();
      return aria === target;
    }) ??
    null
  );
}

export function formatPrefixedChatTitle(
  title: string,
  prefix: string
): { nextTitle: string; alreadyPrefixed: boolean } {
  const trimmedTitle = (title ?? '').trim();
  const trimmedPrefix = (prefix ?? '').trim();
  if (!trimmedPrefix) {
    return { nextTitle: trimmedTitle, alreadyPrefixed: false };
  }
  if (trimmedTitle.toLowerCase().startsWith(trimmedPrefix.toLowerCase())) {
    return { nextTitle: trimmedTitle, alreadyPrefixed: true };
  }
  const hasTrailingSpace = /\s$/.test(prefix);
  const normalizedPrefix = hasTrailingSpace ? `${trimmedPrefix} ` : trimmedPrefix;
  return {
    nextTitle: `${normalizedPrefix}${trimmedTitle}`,
    alreadyPrefixed: false,
  };
}

const STREAMING_PROSE_CONTAINER_SELECTOR =
  'ms-cmark-node, ms-text-chunk, ms-thought-chunk, ms-code-block, pre, code';

const STREAMING_CHUNK_TAGS = new Set([
  'MS-CMARK-NODE',
  'MS-TEXT-CHUNK',
  'MS-THOUGHT-CHUNK',
  'MS-CODE-BLOCK',
  'P',
  'SPAN',
  'STRONG',
  'EM',
  'B',
  'I',
  'CODE',
  'PRE',
  'BR',
  'UL',
  'OL',
  'LI',
  'BLOCKQUOTE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'TABLE',
  'THEAD',
  'TBODY',
  'TR',
  'TD',
  'TH',
  'HR',
  'A',
]);

const STRUCTURAL_OR_ALERT_DESCENDANT_SELECTOR =
  'ms-chat-turn, ms-turn-footer, .turn-action-strip, [data-turn-role], button, [role="alert"], [role="dialog"], [role="alertdialog"], .error-message, .model-error, [class*="rate-limit"], [class*="banner"]';

function isStructuralOrAlertNode(node: Node): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as Element;
  const tag = el.tagName;
  if (
    tag === 'MS-CHAT-TURN' ||
    tag === 'MS-TURN-FOOTER' ||
    tag === 'BUTTON' ||
    tag === 'MAT-DIALOG-CONTAINER' ||
    tag === 'SIMPLE-SNACK-BAR'
  ) {
    return true;
  }
  if (el.hasAttribute('data-turn-role')) return true;
  const role = el.getAttribute('role');
  if (role === 'alert' || role === 'dialog' || role === 'alertdialog') return true;
  const cls = typeof el.className === 'string' ? el.className.toLowerCase() : '';
  if (
    cls &&
    (cls.includes('error') ||
      cls.includes('rate-limit') ||
      cls.includes('footer') ||
      cls.includes('turn-action-strip') ||
      cls.includes('banner') ||
      cls.includes('snack-bar') ||
      cls.includes('toast'))
  ) {
    return true;
  }
  if (el.childElementCount > 0 && el.querySelector(STRUCTURAL_OR_ALERT_DESCENDANT_SELECTOR)) {
    return true;
  }
  return false;
}

/**
 * Fast-path classifier for MutationObserver records produced by streamed markdown/prose tokens
 * inside an existing chat turn. Structural, button, footer, turn-mount, and alert/error
 * mutations always return `false`.
 */
export function isStreamingContentMutation(record: MutationRecord): boolean {
  const targetEl =
    record.target instanceof Element ? record.target : record.target.parentElement;
  if (!targetEl) return false;

  const insideProseLeaf = Boolean(targetEl.closest(STREAMING_PROSE_CONTAINER_SELECTOR));
  const insideTurnContent =
    insideProseLeaf || Boolean(targetEl.closest('ms-chat-turn, .turn-content, ms-prompt-chunk'));
  if (!insideTurnContent) return false;

  if (record.type === 'characterData') {
    if (targetEl.closest('[role="alert"], .error, .error-message, .model-error, [class*="rate-limit"]')) {
      return false;
    }
    return true;
  }

  if (record.type === 'attributes') {
    if (!insideProseLeaf) return false;
    if (isStructuralOrAlertNode(targetEl)) return false;
    return true;
  }

  if (record.type === 'childList') {
    if (insideProseLeaf) {
      for (const n of Array.from(record.addedNodes)) {
        if (isStructuralOrAlertNode(n)) return false;
      }
      for (const n of Array.from(record.removedNodes)) {
        if (isStructuralOrAlertNode(n)) return false;
      }
      return true;
    }

    // Direct childList inside ms-chat-turn / .turn-content: only treat as pure streaming
    // when every added/removed element is a known prose/markdown chunk tag with no structural controls.
    for (const n of Array.from(record.addedNodes)) {
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      if (!STREAMING_CHUNK_TAGS.has((n as Element).tagName) || isStructuralOrAlertNode(n)) {
        return false;
      }
    }
    for (const n of Array.from(record.removedNodes)) {
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      if (!STREAMING_CHUNK_TAGS.has((n as Element).tagName) || isStructuralOrAlertNode(n)) {
        return false;
      }
    }
    return true;
  }

  return false;
}

/**
 * Returns true when a DOM mutation could affect the left navigation sidebar.
 * Fast-rejects chat turn streaming, prompt box, run settings, and prompt header mutations.
 */
export function isSidebarRelatedMutation(record: MutationRecord): boolean {
  if (isStreamingContentMutation(record)) return false;
  const targetEl =
    record.target instanceof Element ? record.target : record.target.parentElement;
  if (!targetEl || isOwnUiNode(targetEl)) return false;
  if (
    targetEl.closest(
      'ms-chat-turn, ms-autoscroll-container, ms-prompt-box, ms-prompt-input-wrapper, ms-run-settings, ms-prompt-header'
    )
  ) {
    return false;
  }
  if (record.type === 'childList') {
    const hasElChange =
      Array.from(record.addedNodes).some((n) => n.nodeType === Node.ELEMENT_NODE) ||
      Array.from(record.removedNodes).some((n) => n.nodeType === Node.ELEMENT_NODE);
    if (!hasElChange) return false;
  }
  return true;
}

/**
 * Returns true when a DOM mutation could mount or alter an idle overlay inside the prompt box.
 * Fast-rejects chat turns, sidebars, run settings, header, and pure text mutations.
 */
export function isPromptBoxRelatedMutation(record: MutationRecord): boolean {
  if (isStreamingContentMutation(record)) return false;
  const targetEl =
    record.target instanceof Element ? record.target : record.target.parentElement;
  if (!targetEl || isOwnUiNode(targetEl)) return false;
  if (
    targetEl.closest(
      'ms-chat-turn, ms-autoscroll-container, ms-run-settings, ms-navbar, nav, aside, ms-prompt-header'
    )
  ) {
    return false;
  }
  if (record.type === 'childList') {
    const hasAddedEl = Array.from(record.addedNodes).some(
      (n) => n.nodeType === Node.ELEMENT_NODE && !isOwnUiNode(n)
    );
    if (!hasAddedEl) return false;
  }
  return true;
}

const LOCKOUT_MUTATION_SELECTOR = [
  '.cdk-overlay-container',
  '.cdk-overlay-pane',
  TOAST_ALERT_SELECTOR,
  MODAL_ALERT_SELECTOR,
  BANNER_ALERT_SELECTOR,
  TURN_ERROR_SELECTOR,
].join(', ');

/**
 * Returns true when a DOM mutation occurs inside or introduces an overlay, toast, dialog,
 * banner, or inline error container that could carry a quota/rate-limit lockout alert.
 */
export function isLockoutRelatedMutation(record: MutationRecord): boolean {
  const targetEl =
    record.target instanceof Element ? record.target : record.target.parentElement;
  if (!targetEl || isOwnUiNode(targetEl)) return false;
  if (targetEl.closest(LOCKOUT_MUTATION_SELECTOR)) return true;
  if (record.type === 'childList') {
    for (const n of Array.from(record.addedNodes)) {
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      const el = n as Element;
      if (isOwnUiNode(el)) continue;
      if (el.matches(LOCKOUT_MUTATION_SELECTOR)) return true;
      if (el.childElementCount > 0 && el.querySelector(LOCKOUT_MUTATION_SELECTOR)) return true;
    }
  }
  return false;
}

/**
 * Counts injected Powerpack turn-action buttons inside the canonical outer chat turn element.
 */
export function countTurnActionButtons(turnEl: Element, actionId: string): number {
  const root = turnEl.closest('ms-chat-turn') || turnEl;
  return root.querySelectorAll(`button[data-aispp-turn-action="${actionId}"]`).length;
}

export const aistudioSelectors: AiStudioSelectors = {
  TOOL_LABELS,
  isNewChatPath,
  isPromptPagePath,
  getUrlModel,
  getPromptIdFromLocation,
  getCurrentChatId,
  getCurrentChatTitle,
  readChatTitleFromDom,
  getChatTurnCount,
  getHeaderTokenCount,
  getHeaderTokenCounterStatus,
  isLibraryRoute,
  getLibraryElements,
  getLibraryRows,
  getLibrarySearchQuery,
  isLibraryLightTheme,
  getUnsentPromptText,
  isMutatingChatControl,
  findRunSettingsPanel,
  detectModelFromDom,
  findThinkingLevelControl,
  readThinkingLevel,
  findToolToggleMap,
  getToggleState,
  readCurrentRunSettings,
  isPromptTextarea,
  findPromptTextarea,
  findPromptBoxContainer,
  findRunButton,
  isGenerating,
  isSubmitTriggerClick,
  isStopButtonElement,
  watchStopGeneration,
  isNewChatTriggerClick,
  isRunSettingsInteraction,
  findLeftSidebar,
  isLeftSidebarExpanded,
  isLeftSidebarCollapsed,
  getSidebarItemCandidates,
  getCleanSidebarLabel,
  isAlreadyNativeLink,
  getAngularRouterLink,
  findSystemInstructionsToggle,
  findMicButton,
  getMicSnapshot,
  isMicActive,
  findModelTurns,
  findUserTurns,
  findModelTurnActionBar,
  hasCompletedModelTurnFooter,
  countTurnActionButtons,
  isStreamingContentMutation,
  isSidebarRelatedMutation,
  isPromptBoxRelatedMutation,
  isLockoutRelatedMutation,
  extractCleanResponse,
  extractReadableTurnText,
  extractResponseMarkdown,
  extractMarkdownFromRpcPayload,
  unwrapSingleFencedBlock,
  hasCodeBlockCopyButton,
  getTurnSignature,
  detectPlanFromDom,
  readModelForMeter,
  readActiveModelLabel,
  findModelSelectorControl,
  isRunSettingsPanelCollapsed,
  findRunSettingsToggleButton,
  readTokenCountFromDom,
  extractResetCountdownText,
  findLockoutAlertSignals,
  findLockoutAlertElements,
  findLockoutAlertElement,
  inspectTurnError,
  findRerunButtonForTurn,
  findQuotaModalDismissButton,
  findChatTitleEditButton,
  findSavePromptDialog,
  findSavePromptNameInput,
  findSavePromptActionButton,
  formatPrefixedChatTitle,
};
