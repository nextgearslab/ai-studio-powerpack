import {
  extractMarkdownFromRpcPayload,
  extractResponseMarkdown,
  hasCodeBlockCopyButton,
  isTimestampOrChromeOnly,
  stripLeadingTrailingChromeLines,
  stripResponseJunk,
  unwrapSingleFencedBlock,
} from './extraction';
import type {
  AiStudioSelectors,
  CleanResponseOptions,
  MicSnapshot,
  RunSettingsSnapshot,
} from './types';

export const TOOL_LABELS = [
  'Structured outputs',
  'Code execution',
  'Function calling',
  'Grounding with Google Search',
  'URL context',
] as const;

export const OVERLAY_LINK_CLASS = 'ais-real-link-overlay';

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

export function normalizeModelId(modelId: string | null | undefined): string {
  if (!modelId || typeof modelId !== 'string') return 'unknown';
  const cleaned = modelId
    .trim()
    .toLowerCase()
    .replace(/^models\//, '')
    .replace(/^publishers\/google\/models\//, '');
  return cleaned || 'unknown';
}

export function isNewChatPath(pathname: string = location.pathname): boolean {
  return /^\/prompts\/new_chat\/?$/.test(pathname);
}

export function isPromptPagePath(pathname: string = location.pathname): boolean {
  return /^\/prompts\//.test(pathname);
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
  const candidates = document.querySelectorAll<HTMLElement>('h1, h2, h3, h4, span, div');
  for (const el of candidates) {
    if (isOwnUiNode(el)) continue;
    if (el.children.length === 0 && (el.textContent || '').trim() === 'Run settings') {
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
  if (isOwnUiNode(el)) return false;
  if (el.tagName !== 'TEXTAREA' && !el.isContentEditable) return false;

  if (el.closest('[role="dialog"], .cdk-overlay-container, mat-dialog-container')) return false;
  const panel = findRunSettingsPanel();
  if (panel && panel.contains(el)) return false;

  const placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
  const aria = (el.getAttribute('aria-label') || '').toLowerCase();
  if (placeholder.includes('search') || aria.includes('search')) return false;
  if (placeholder.includes('system instruction') || aria.includes('system instruction')) {
    return false;
  }

  if (
    placeholder.includes('prompt') ||
    placeholder.includes('type something') ||
    placeholder.includes('start typing') ||
    aria.includes('prompt') ||
    aria.includes('type something') ||
    el.closest('ms-prompt-box, ms-chunk-input, footer')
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
  const cls = (runBtn.className || '').toLowerCase();
  return (
    txt.includes('stop') ||
    aria.includes('stop') ||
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
  const txt = (btn.textContent || '').trim().toLowerCase();
  return (
    txt === 'run' ||
    txt.startsWith('run ctrl') ||
    txt.startsWith('run ⌘') ||
    aria === 'run' ||
    /\b(run|send|submit)\b/i.test(`${aria} ${txt}`)
  );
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
    if (el.children.length === 0 && (el.textContent || '').trim() === 'Playground') {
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

export function getSidebarItemCandidates(sidebar: HTMLElement): HTMLElement[] {
  return Array.from(
    sidebar.querySelectorAll<HTMLElement>(
      'button, [role="button"], [role="menuitem"], [role="link"], a:not([href]), li'
    )
  );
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
    if (elem.classList.contains(OVERLAY_LINK_CLASS)) return;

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

export function findMicButton(): HTMLButtonElement | null {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).filter(
    (b) => !isOwnUiNode(b) && isElementVisible(b)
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

export function findModelTurns(): Element[] {
  let turns = Array.from(document.querySelectorAll('ms-chat-turn')).filter((t) => {
    if (isOwnUiNode(t)) return false;
    return Boolean(
      t.querySelector('[data-turn-role="Model"], .chat-turn-container.model, .model-prompt-container') ||
        (t.getAttribute('data-turn-role') || '').toLowerCase() === 'model'
    );
  });
  if (turns.length > 0) return turns;

  turns = Array.from(document.querySelectorAll('[data-turn-role="Model"]')).filter(
    (t) => !isOwnUiNode(t)
  );
  if (turns.length > 0) return turns;

  return Array.from(
    document.querySelectorAll('.chat-turn-container.model, .model-prompt-container')
  ).filter((t) => !isOwnUiNode(t));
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
    .replace(/\[\d+\]/g, '')
    .replace(/https?:\/\/\S+/g, 'a link')
    .replace(/[*_~`#]+/g, '')
    .replace(/\n{2,}/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();

  return text;
}

export function getTurnSignature(turnEl: Element, text: string): string {
  const turns = findModelTurns();
  const idx = turns.indexOf(turnEl);
  return `${idx}:${text.slice(0, 60)}:${text.length}`;
}

export function detectPlanFromDom(): 'FREE' | 'PRO' | 'ULTRA' | null {
  const accountBtns = document.querySelectorAll(
    'button.account-switcher-button, button[aria-label*="Google Account"], [class*="account-switcher"]'
  );
  for (const btn of accountBtns) {
    if (isOwnUiNode(btn)) continue;
    for (const node of btn.querySelectorAll('*')) {
      if (node.children.length > 0) continue;
      const txt = (node.textContent || '').trim().toUpperCase();
      if (txt === 'FREE' || txt === 'PRO' || txt === 'ULTRA') return txt;
    }
    const parent = btn.parentElement;
    if (parent && !isOwnUiNode(parent)) {
      for (const node of parent.querySelectorAll('*')) {
        if (node.children.length > 0) continue;
        const txt = (node.textContent || '').trim().toUpperCase();
        if (txt === 'FREE' || txt === 'PRO' || txt === 'ULTRA') return txt;
      }
    }
  }

  const navNodes = document.querySelectorAll(
    'nav *, aside *, ms-navbar *, [class*="plan-badge"], [class*="tier-badge"], [class*="subscription"]'
  );
  for (const node of navNodes) {
    if (isOwnUiNode(node)) continue;
    if (node.children.length > 0) continue;
    const txt = (node.textContent || '').trim().toUpperCase();
    if (txt === 'FREE' || txt === 'PRO' || txt === 'ULTRA') return txt;
  }

  return null;
}

export function readModelForMeter(fallback = 'unknown'): string {
  const selectors = [
    'ms-model-selector',
    'div.settings-model-selector',
    '[data-test-model-selector]',
    'ms-run-settings .model-selector',
    'ms-run-settings',
  ];
  let displayFallback: string | null = null;

  for (const sel of selectors) {
    const node = document.querySelector(sel);
    if (!node || isOwnUiNode(node) || !node.textContent) continue;
    const txt = node.textContent;

    const slugMatch = txt.match(
      /\b((?:gemini|gemma|learnlm|imagen|veo)-(?:[0-9][0-9a-z._-]*|(?:flash-lite|flash|pro|ultra|lite|nano|exp|preview|thinking|experimental|live|carbon|neon|argon|hydrogen|helium)[0-9a-z._-]*))\b/i
    );
    if (slugMatch) {
      return normalizeModelId(slugMatch[1]);
    }

    if (!displayFallback) {
      const dispMatch = txt.match(
        /\bgemini\s+[0-9]+(?:\.[0-9]+)?(?:\s+(?:flash-lite|flash|pro|ultra|lite|nano|exp|preview|thinking|experimental|carbon|neon|argon|hydrogen|helium|[0-9]{2,4}))+/i
      );
      if (dispMatch) {
        displayFallback = normalizeModelId(dispMatch[0].replace(/\s+/g, '-'));
      }
    }
  }

  if (displayFallback) return displayFallback;
  return fallback || 'unknown';
}

export function readTokenCountFromDom(): number | null {
  const candidates = document.querySelectorAll(
    'ms-token-count .v3-token-count-value, ms-token-count, .v3-token-count-value, .token-count-container, .token-count'
  );
  for (const node of candidates) {
    if (isOwnUiNode(node)) continue;
    const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
    if (!txt) continue;
    const slashMatch = txt.match(/([\d,]+)\s*\/\s*[\d,]+/);
    if (slashMatch) {
      const val = parseInt(slashMatch[1].replace(/,/g, ''), 10);
      if (Number.isFinite(val) && val >= 0) return val;
    }
    const tokMatch = txt.match(/([\d,]+)\s*tokens?\b/i);
    if (tokMatch) {
      const val = parseInt(tokMatch[1].replace(/,/g, ''), 10);
      if (Number.isFinite(val) && val >= 0) return val;
    }
  }
  return null;
}

const LOCKOUT_ALERT_SELECTOR =
  'mat-dialog-container, [role="dialog"], [role="alertdialog"], [role="alert"], .mat-mdc-snack-bar-container, ms-error-banner, .error-message';

function isDailyLockoutText(txt: string): boolean {
  return (
    /daily limit of tokens/i.test(txt) ||
    /out of free generations/i.test(txt) ||
    /reached (?:your|the)\s+(?:[\w\s]{0,40}\s+)?daily\s+(?:token\s+)?limit/i.test(txt) ||
    /daily limit for this model/i.test(txt) ||
    (/continue to upgrade/i.test(txt) && /(limit|quota|generations)/i.test(txt))
  );
}

export function findLockoutAlertElements(): Element[] {
  const dialogNodes = Array.from(document.querySelectorAll(LOCKOUT_ALERT_SELECTOR));
  const matches: Element[] = [];
  for (const node of dialogNodes) {
    if (isOwnUiNode(node)) continue;
    const txt = (node.textContent || '').trim();
    if (!txt || !isDailyLockoutText(txt)) continue;
    matches.push(node);
  }
  // Prefer the innermost matching node when wrappers and inner alerts both match.
  return matches.filter(
    (node) => !matches.some((other) => other !== node && node.contains(other))
  );
}

export function findLockoutAlertElement(): Element | null {
  return findLockoutAlertElements()[0] ?? null;
}

export const aistudioSelectors: AiStudioSelectors = {
  TOOL_LABELS,
  isNewChatPath,
  isPromptPagePath,
  getUrlModel,
  getCurrentChatId,
  getCurrentChatTitle,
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
  isNewChatTriggerClick,
  isRunSettingsInteraction,
  findLeftSidebar,
  getSidebarItemCandidates,
  getCleanSidebarLabel,
  isAlreadyNativeLink,
  getAngularRouterLink,
  findMicButton,
  getMicSnapshot,
  isMicActive,
  findModelTurns,
  extractCleanResponse,
  extractResponseMarkdown,
  extractMarkdownFromRpcPayload,
  unwrapSingleFencedBlock,
  hasCodeBlockCopyButton,
  getTurnSignature,
  detectPlanFromDom,
  readModelForMeter,
  readTokenCountFromDom,
  findLockoutAlertElements,
  findLockoutAlertElement,
};
