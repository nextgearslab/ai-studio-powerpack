import {
  extractMarkdownFromRpcPayload,
  extractResponseMarkdown,
  isTimestampOrChromeOnly,
  unwrapSingleFencedBlock,
} from './extraction';
import {
  extractCleanResponse,
  extractModelIdFromText,
  findLeftSidebar,
  findLockoutAlertSignals,
  findModelSelectorControl,
  findModelTurns,
  findPromptBoxContainer,
  findPromptTextarea,
  findQuotaModalDismissButton,
  findRerunButtonForTurn,
  findRunButton,
  findRunSettingsPanel,
  findThinkingLevelControl,
  findToolToggleMap,
  getCleanSidebarLabel,
  getSidebarItemCandidates,
  getToggleState,
  isGenerating,
  isNewChatPath,
  normalizeModelId,
  readActiveModelLabel,
  readModelForMeter,
  readThinkingLevel,
} from './selectors';
import type {
  AiStudioActions,
  AvailableModelOption,
  CleanResponseOptions,
  NavigateNewChatOptions,
  RerunLastTurnOptions,
  SetPromptTextOptions,
  StreamCompleteResult,
  SubmitPromptOptions,
  WaitForStreamOptions,
} from './types';

function notifyProgrammaticSubmit(source: 'programmatic' | 'rerun'): void {
  try {
    document.dispatchEvent(
      new CustomEvent('aispp:submit-attempt', {
        detail: { source, modelId: readModelForMeter('unknown') },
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
  const settleMs = opts.settleMs ?? 850;
  const startTimeoutMs = opts.startTimeoutMs ?? 12_000;
  const signal = opts.signal;

  const startTime = Date.now();
  const initialTurnCount = findModelTurns().length;
  let sawGenerating = isGenerating();

  // Wait briefly for streaming to start if not already generating
  if (!sawGenerating) {
    while (Date.now() - startTime < startTimeoutMs) {
      if (signal?.aborted) return { completed: false, turnEl: null, text: '' };
      if (isGenerating()) {
        sawGenerating = true;
        break;
      }
      if (findModelTurns().length > initialTurnCount) {
        break;
      }
      await sleep(150, signal);
    }
  }

  // Wait until generation stops and stays stopped for `settleMs`
  let idleSince: number | null = isGenerating() ? null : Date.now();
  while (Date.now() - startTime < timeoutMs) {
    if (signal?.aborted) return { completed: false, turnEl: null, text: '' };
    if (isGenerating()) {
      sawGenerating = true;
      idleSince = null;
    } else {
      if (idleSince === null) idleSince = Date.now();
      if (Date.now() - idleSince >= settleMs) {
        const turns = findModelTurns();
        const turnEl = turns.length > 0 ? turns[turns.length - 1] : null;
        const text = extractCleanResponse(turnEl, {
          skipCodeBlocks: opts.skipCodeBlocks ?? false,
          raw: true,
        });
        return {
          completed: sawGenerating || turns.length > initialTurnCount,
          turnEl,
          text,
        };
      }
    }
    await sleep(180, signal);
  }

  const turns = findModelTurns();
  const turnEl = turns.length > 0 ? turns[turns.length - 1] : null;
  return {
    completed: false,
    turnEl,
    text: extractCleanResponse(turnEl, { skipCodeBlocks: opts.skipCodeBlocks ?? false, raw: true }),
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
      (domMd.length === 0 || isTimestampOrChromeOnly(domMd) || unwrappedRpc.length >= domMd.length * 0.4)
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

export function scrubPromptBoxOverlays(killClass: string): number {
  const box = findPromptBoxContainer();
  if (!box) return 0;

  const boxRect = box.getBoundingClientRect();
  if (boxRect.width < 100 || boxRect.height < 40) return 0;

  let hiddenCount = 0;

  // 1. Hide any large <canvas> inside the prompt box (frost / diorama renderer)
  const canvases = box.querySelectorAll('canvas');
  for (const c of canvases) {
    if (c.classList.contains(killClass)) continue;
    const r = c.getBoundingClientRect();
    const coversBox =
      r.width >= boxRect.width * 0.45 ||
      r.height >= boxRect.height * 0.45 ||
      c.width >= 200;
    if (coversBox) {
      c.classList.add(killClass);
      hiddenCount++;
    }
  }

  // 2. Hide any non-interactive absolute/fixed overlay covering the prompt box
  const children = box.querySelectorAll('*');
  for (const el of children) {
    if (el.classList.contains(killClass)) continue;
    if (
      el.matches('textarea, input, button, [contenteditable]') ||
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
      el.tagName === 'CANVAS' ||
      el.tagName === 'SVG' ||
      el.tagName === 'VIDEO' ||
      el.tagName === 'IMG' ||
      Boolean(el.querySelector('canvas, svg, video, img')) ||
      (style.backdropFilter && style.backdropFilter !== 'none') ||
      (style.backgroundImage && style.backgroundImage !== 'none');

    if (hasVisualFx) {
      el.classList.add(killClass);
      hiddenCount++;
    }
  }

  return hiddenCount;
}

const MODEL_OPTION_SELECTOR = [
  '.cdk-overlay-container mat-option',
  '.cdk-overlay-container [role="option"]',
  '.cdk-overlay-container [role="menuitem"]',
  '.cdk-overlay-container ms-model-carousel-row',
  '.cdk-overlay-container button.model-option',
  '.cdk-overlay-container [class*="model-option"]',
  '.cdk-overlay-container [class*="model-card"]',
  '.cdk-overlay-container [data-model-id]',
  'mat-option[data-model-id]',
].join(', ');

function readOptionModelInfo(el: HTMLElement): AvailableModelOption | null {
  if (el.closest('#aispp-shadow-host, [data-aispp-root="1"]')) return null;
  const rawAttr =
    el.getAttribute('data-model-id') ||
    el.getAttribute('data-value') ||
    el.getAttribute('value') ||
    '';
  const rawText = (el.textContent || '').replace(/\s+/g, ' ').trim();
  const id =
    (rawAttr ? extractModelIdFromText(rawAttr) || normalizeModelId(rawAttr) : null) ||
    extractModelIdFromText(rawText);
  if (!id || id === 'unknown') return null;

  // Build a clean human-readable label (first line or concise prefix)
  const firstLine =
    (el.textContent || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) || id;
  const label = firstLine.length <= 64 ? firstLine : id;
  return { id, label };
}

function queryOverlayModelOptionElements(): HTMLElement[] {
  const raw = Array.from(document.querySelectorAll<HTMLElement>(MODEL_OPTION_SELECTOR)).filter(
    (el) => !el.closest('#aispp-shadow-host, [data-aispp-root="1"]')
  );
  // Prefer innermost matching nodes when containers and buttons both match
  return raw.filter((el) => !raw.some((other) => other !== el && el.contains(other)));
}

function closeOverlayMenuCleanly(ctrl?: HTMLElement | null): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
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
      if (info) out.push(info);
    }
    return dedupe(out);
  }

  const alreadyOpen = queryOverlayModelOptionElements();
  let openedByUs = false;
  let optionEls = alreadyOpen;

  if (optionEls.length === 0) {
    ctrl.click();
    openedByUs = true;
    const start = Date.now();
    while (Date.now() - start < 1200) {
      if (signal?.aborted) break;
      optionEls = queryOverlayModelOptionElements();
      if (optionEls.length > 0) break;
      await sleep(75, signal);
    }
  }

  const found: AvailableModelOption[] = [];
  for (const el of optionEls) {
    const info = readOptionModelInfo(el);
    if (info) found.push(info);
  }

  if (openedByUs) {
    closeOverlayMenuCleanly(ctrl);
    await sleep(60, signal);
  }

  return dedupe(found);
}

export async function switchModel(
  targetModelId: string,
  opts: { signal?: AbortSignal } = {}
): Promise<boolean> {
  const signal = opts.signal;
  const target = normalizeModelId(targetModelId);
  if (!target || target === 'unknown' || signal?.aborted) return false;

  if (readModelForMeter('unknown') === target) return true;

  const ctrl = findModelSelectorControl();
  if (!ctrl) return false;

  const matchesTarget = (opt: AvailableModelOption | null, el: HTMLElement): boolean => {
    if (opt && opt.id === target) return true;
    const txt = (el.textContent || '').toLowerCase();
    const spaced = target.replace(/-/g, ' ');
    return txt.includes(target) || txt.includes(spaced);
  };

  if (ctrl.tagName === 'SELECT') {
    const sel = ctrl as HTMLSelectElement;
    const matchOpt = Array.from(sel.options).find((o) => matchesTarget(readOptionModelInfo(o), o));
    if (!matchOpt) return false;
    sel.value = matchOpt.value;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(100, signal);
    return readModelForMeter('unknown') === target || sel.value === matchOpt.value;
  }

  const prevLabel = readActiveModelLabel();
  let optionEls = queryOverlayModelOptionElements();
  if (optionEls.length === 0) {
    ctrl.click();
    const start = Date.now();
    while (Date.now() - start < 1500) {
      if (signal?.aborted) return false;
      optionEls = queryOverlayModelOptionElements();
      if (optionEls.length > 0) break;
      await sleep(75, signal);
    }
  }

  const matchEl = optionEls.find((el) => matchesTarget(readOptionModelInfo(el), el));
  if (!matchEl) {
    closeOverlayMenuCleanly(ctrl);
    return false;
  }

  matchEl.click();

  const verifyStart = Date.now();
  while (Date.now() - verifyStart < 1500) {
    if (signal?.aborted) return false;
    const currentId = readModelForMeter('unknown');
    if (currentId === target) return true;
    const nextLabel = readActiveModelLabel();
    if (nextLabel && nextLabel !== prevLabel) {
      const parsedNext = extractModelIdFromText(nextLabel);
      if (parsedNext === target) return true;
    }
    await sleep(80, signal);
  }

  return readModelForMeter('unknown') === target;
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

export const aistudioActions: AiStudioActions = {
  readPromptText,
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
  navigateToNewChat,
  scrubPromptBoxOverlays,
  listAvailableModels,
  switchModel,
  dismissQuotaModal,
  rerunLastTurn,
};
