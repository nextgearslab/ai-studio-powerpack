import {
  hasFencedCodeBlock,
  hasRenderedCodeBlock,
  isTimestampOrChromeOnly,
  serializeCleanTurnMarkdown,
  stripLeadingTrailingChromeLines,
} from './extraction';
import type { HydrateTurnsOptions, TranscriptTurn } from './types';

const HIGHLIGHT_STYLE_ID = 'aispp-turn-highlight-style';
const HIGHLIGHT_CLASS = 'aispp-turn-highlight';
const HIGHLIGHT_DURATION_MS = 1400;

const TURN_HIGHLIGHT_CSS = `
.${HIGHLIGHT_CLASS} {
  outline: 2px solid rgba(138, 180, 248, 0.85) !important;
  outline-offset: 4px !important;
  border-radius: 10px !important;
  box-shadow: 0 0 0 4px rgba(138, 180, 248, 0.22) !important;
  transition: outline-color 0.25s ease, box-shadow 0.25s ease !important;
}
`;

const THOUGHT_SELECTORS = [
  'ms-thought-chunk',
  '[class*="thought-chunk"]',
  '[class*="thought-container"]',
  '[class*="thought-panel"]',
  '[data-test-id*="thought" i]',
].join(', ');

const TIMESTAMP_TEXT_RE =
  /\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\b/i;

const DURATION_ONLY_RE =
  /^\d+(?:\.\d+)?\s*(?:h|hr|hrs|m|min|mins|s|sec|secs)(?:\s+\d+(?:\.\d+)?\s*(?:m|min|mins|s|sec|secs))*$/i;

let activeHighlightTimer: number | null = null;
let activeHighlightEl: HTMLElement | null = null;

function isOwnUiNode(node: EventTarget | null): boolean {
  if (!(node instanceof Element)) return false;
  return Boolean(node.closest('#aispp-shadow-host, [data-aispp-root="1"]'));
}

function filterOutermost<T extends Element>(elements: T[]): T[] {
  return elements.filter((el) => !elements.some((other) => other !== el && other.contains(el)));
}

function collectOuterTurnElements(doc: Document = document): HTMLElement[] {
  const msTurns = Array.from(doc.querySelectorAll<HTMLElement>('ms-chat-turn')).filter(
    (el) => !isOwnUiNode(el)
  );
  if (msTurns.length > 0) {
    return filterOutermost(msTurns);
  }

  const roleTurns = Array.from(
    doc.querySelectorAll<HTMLElement>('[data-turn-role="User"], [data-turn-role="Model"]')
  ).filter((el) => !isOwnUiNode(el));
  if (roleTurns.length > 0) {
    return filterOutermost(roleTurns);
  }

  const containerTurns = Array.from(
    doc.querySelectorAll<HTMLElement>(
      '.chat-turn-container.user, .chat-turn-container.model, .user-prompt-container, .model-prompt-container'
    )
  ).filter((el) => !isOwnUiNode(el));
  return filterOutermost(containerTurns);
}

function detectTurnRole(turnEl: HTMLElement): 'user' | 'model' {
  const ownRole = (turnEl.getAttribute('data-turn-role') || '').toLowerCase();
  if (ownRole === 'user') return 'user';
  if (ownRole === 'model') return 'model';

  if (
    turnEl.matches('.user, .user-prompt-container, .chat-turn-container.user') ||
    turnEl.querySelector('[data-turn-role="User"], .chat-turn-container.user, .user-prompt-container')
  ) {
    return 'user';
  }
  if (
    turnEl.matches('.model, .model-prompt-container, .chat-turn-container.model') ||
    turnEl.querySelector('[data-turn-role="Model"], .chat-turn-container.model, .model-prompt-container')
  ) {
    return 'model';
  }

  const authorEl = turnEl.querySelector('.author-label, [class*="role-label"]');
  const authorTxt = (authorEl?.textContent || '').trim().toLowerCase();
  if (authorTxt === 'user' || authorTxt === 'you') return 'user';
  return 'model';
}

function isThoughtExpansionPanel(panel: Element): boolean {
  if (panel.closest('ms-code-block')) return false;
  if (panel.querySelector(THOUGHT_SELECTORS) && !panel.querySelector('ms-code-block')) {
    return true;
  }
  const header = panel.querySelector('mat-expansion-panel-header, [class*="panel-header"], summary');
  if (header) {
    const clone = header.cloneNode(true) as Element;
    clone
      .querySelectorAll('mat-icon, svg, button, .material-symbols-outlined, .material-symbols-rounded, .material-icons')
      .forEach((n) => n.remove());
    const label = (clone.textContent || '').replace(/\s+/g, ' ').trim();
    if (/^(?:thoughts?|thinking|thought for\b)/i.test(label)) {
      return true;
    }
  }
  return false;
}

function extractThoughtText(turnEl: HTMLElement): string | undefined {
  const candidates: Element[] = [];
  for (const el of Array.from(turnEl.querySelectorAll(THOUGHT_SELECTORS))) {
    if (isOwnUiNode(el)) continue;
    // Guard against matching a wrapper that contains the whole turn
    if (el.querySelector('ms-code-block, ms-turn-footer, [class*="turn-footer"]')) continue;
    candidates.push(el);
  }
  for (const panel of Array.from(turnEl.querySelectorAll('mat-expansion-panel'))) {
    if (isOwnUiNode(panel)) continue;
    if (isThoughtExpansionPanel(panel)) {
      candidates.push(panel);
    }
  }

  const outermost = filterOutermost(candidates);
  if (outermost.length === 0) return undefined;

  const chunks: string[] = [];
  for (const node of outermost) {
    const clone = node.cloneNode(true) as Element;
    clone
      .querySelectorAll(
        'mat-expansion-panel-header, [class*="panel-header"], summary, button, mat-icon, svg, .material-symbols-outlined, .material-symbols-rounded, .material-icons, style, script'
      )
      .forEach((n) => n.remove());
    clone.querySelectorAll('br').forEach((br) => br.replaceWith(document.createTextNode('\n')));
    clone.querySelectorAll('p, li, div, h1, h2, h3, h4, h5, h6').forEach((blk) => {
      blk.appendChild(document.createTextNode('\n'));
    });

    const raw = (clone.textContent || '')
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    const cleaned = stripLeadingTrailingChromeLines(raw);
    if (cleaned && !isTimestampOrChromeOnly(cleaned)) {
      chunks.push(cleaned);
    }
  }

  const combined = chunks.join('\n\n').trim();
  return combined.length > 0 ? combined : undefined;
}

function extractTurnTimestamp(turnEl: HTMLElement): string | undefined {
  const candidates = Array.from(
    turnEl.querySelectorAll<HTMLElement>(
      'time, [class*="turn-timestamp"], [class*="timestamp"], [class*="turn-footer"] span, ms-turn-footer span'
    )
  );
  for (const el of candidates) {
    if (isOwnUiNode(el)) continue;
    if (el.closest('pre, ms-code-block, ms-thought-chunk')) continue;
    const datetimeAttr = el.getAttribute('datetime')?.trim();
    const clone = el.cloneNode(true) as Element;
    clone
      .querySelectorAll('button, mat-icon, svg, .material-symbols-outlined, .material-symbols-rounded, .material-icons')
      .forEach((n) => n.remove());
    const text = (clone.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) {
      if (datetimeAttr) return datetimeAttr;
      continue;
    }
    if (text.length <= 40 && (TIMESTAMP_TEXT_RE.test(text) || el.tagName === 'TIME')) {
      if (!DURATION_ONLY_RE.test(text)) {
        return text;
      }
    }
  }
  return undefined;
}

function stripUserChromePrefix(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let start = 0;
  while (start < lines.length) {
    const trimmed = lines[start].trim();
    if (!trimmed || /^(?:user|you|edit)$/i.test(trimmed)) {
      start++;
      continue;
    }
    break;
  }
  return lines.slice(start).join('\n').trim();
}

const MEDIA_OR_ATTACHMENT_SELECTOR = [
  'img[src]',
  'video',
  'audio',
  'canvas',
  'ms-media-chunk',
  'ms-file-chunk',
  'ms-image-chunk',
  'ms-audio-chunk',
  'ms-video-chunk',
  'ms-document-chunk',
  'ms-drive-chunk',
  'ms-file-preview',
  'ms-inline-media',
  '[class*="attachment"]',
  '[class*="file-chip"]',
  '[class*="media-chunk"]',
  '[class*="file-chunk"]',
  '[class*="image-chunk"]',
  '[class*="uploaded-file"]',
  '[class*="file-card"]',
  'a[href][download]',
].join(', ');

function hasMountedMediaOrAttachment(turnEl: HTMLElement): boolean {
  const nodes = turnEl.querySelectorAll(MEDIA_OR_ATTACHMENT_SELECTOR);
  for (const node of Array.from(nodes)) {
    if (isOwnUiNode(node)) continue;
    if (
      node.closest(
        '.author-label, [class*="role-label"], [class*="avatar"], [class*="turn-footer"], ms-turn-footer'
      )
    ) {
      continue;
    }
    return true;
  }
  return false;
}

function hasMountedThoughtPanel(turnEl: HTMLElement): boolean {
  for (const el of Array.from(turnEl.querySelectorAll(THOUGHT_SELECTORS))) {
    if (isOwnUiNode(el)) continue;
    if (el.querySelector('ms-code-block, ms-turn-footer, [class*="turn-footer"]')) continue;
    return true;
  }
  for (const panel of Array.from(turnEl.querySelectorAll('mat-expansion-panel'))) {
    if (isOwnUiNode(panel)) continue;
    if (isThoughtExpansionPanel(panel)) {
      return true;
    }
  }
  return false;
}

function sanitizeDomTurnId(raw: string | null | undefined): string | undefined {
  const trimmed = (raw || '').trim();
  if (!trimmed) return undefined;
  if (/^(?:mat|cdk|mdc|ng)-/i.test(trimmed)) return undefined;
  return trimmed;
}

function extractTurnDomId(turnEl: HTMLElement): string | undefined {
  const direct =
    sanitizeDomTurnId(turnEl.getAttribute('data-turn-id')) ||
    sanitizeDomTurnId(turnEl.getAttribute('id'));
  if (direct) return direct;

  const inner = turnEl.querySelector<HTMLElement>(
    '[data-turn-id], .chat-turn-container[id], [id^="turn-"]'
  );
  if (!inner || isOwnUiNode(inner)) return undefined;
  return (
    sanitizeDomTurnId(inner.getAttribute('data-turn-id')) ||
    sanitizeDomTurnId(inner.getAttribute('id'))
  );
}

function readSingleTurn(turnEl: HTMLElement, index: number): TranscriptTurn {
  const domId = extractTurnDomId(turnEl);
  const role = detectTurnRole(turnEl);
  let thought = role === 'model' ? extractThoughtText(turnEl) : undefined;
  const timestamp = extractTurnTimestamp(turnEl);

  const extracted = serializeCleanTurnMarkdown(turnEl);
  let text = extracted.markdown;

  // Fallback for plain user turns whose content sits in a textarea or simple text container
  if (!text && role === 'user') {
    const ta = turnEl.querySelector<HTMLTextAreaElement>('textarea');
    if (ta && ta.value.trim()) {
      text = ta.value.trim();
    }
  }

  if (role === 'user' && text) {
    text = stripUserChromePrefix(text);
  }

  const hasAttachment = hasMountedMediaOrAttachment(turnEl);
  if (!text && !thought && role === 'model' && hasMountedThoughtPanel(turnEl)) {
    thought = '(Collapsed thought)';
  }

  const hasMountedBody =
    text.length > 0 ||
    Boolean(thought && thought.length > 0) ||
    hasAttachment;
  const virtualized = !hasMountedBody;

  const hasCode =
    !virtualized &&
    (hasRenderedCodeBlock(turnEl) || hasFencedCodeBlock(text));

  return {
    index,
    ...(domId ? { domId } : {}),
    role,
    text,
    ...(thought ? { thought } : {}),
    ...(timestamp ? { timestamp } : {}),
    hasCode,
    ...(hasAttachment ? { hasAttachment: true } : {}),
    virtualized,
    element: turnEl,
  };
}

/**
 * Reads all outer chat turns currently present in the DOM in document order,
 * preserving fenced code blocks and separating model thoughts cleanly.
 */
export function readRenderedTurns(doc: Document = document): TranscriptTurn[] {
  const outerTurns = collectOuterTurnElements(doc);
  return outerTurns.map((el, idx) => readSingleTurn(el, idx));
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted || ms <= 0) return Promise.resolve();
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

/**
 * Waits for the next animation frame with a short timer cap so hydration stays
 * snappy in focused tabs without ever stalling if rAF is throttled in unfocused tabs.
 */
function waitAnimationTickAbortable(maxMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  const timeoutMs = Math.max(8, maxMs);
  return new Promise((resolve) => {
    let settled = false;
    let rafId: number | null = null;
    let timerId: number | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      signal?.removeEventListener('abort', finish);
      resolve();
    };

    signal?.addEventListener('abort', finish, { once: true });
    timerId = window.setTimeout(finish, timeoutMs);
    if (typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(() => finish());
    }
  });
}

function findScrollContainer(doc: Document, firstTurn?: HTMLElement): HTMLElement | null {
  const explicit = doc.querySelector<HTMLElement>('ms-autoscroll-container');
  if (explicit) {
    // Some Angular wrappers place the actual scrollable div as a child or on the host itself
    const style = window.getComputedStyle(explicit);
    if (
      explicit.scrollHeight > explicit.clientHeight + 2 ||
      /auto|scroll|overlay/.test(style.overflowY)
    ) {
      return explicit;
    }
    const inner = explicit.querySelector<HTMLElement>('[class*="scroll"], .scrollable');
    if (inner && inner.scrollHeight > inner.clientHeight + 2) {
      return inner;
    }
  }

  let cur = firstTurn?.parentElement ?? null;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    const style = window.getComputedStyle(cur);
    if (
      /auto|scroll|overlay/.test(style.overflowY) &&
      cur.scrollHeight > cur.clientHeight + 2
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }

  if (explicit) return explicit;
  return (doc.scrollingElement as HTMLElement | null) || doc.documentElement || doc.body;
}

function scrollElementIntoContainer(el: HTMLElement, container: HTMLElement | null): void {
  if (typeof el.scrollIntoView === 'function') {
    try {
      el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
      return;
    } catch {
      try {
        el.scrollIntoView({ block: 'center' });
        return;
      } catch {
        // Fall through to manual scrollTop adjustment
      }
    }
  }
  if (container) {
    const elRect = el.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    container.scrollTop += elRect.top - containerRect.top - container.clientHeight / 2;
  }
}

/**
 * Reads all turns in the conversation. When off-screen turns are virtualized (empty),
 * steps through them (or only the requested `targetIndices`) to trigger Angular hydration,
 * caches every hydrated turn by index, supports AbortSignal cancellation, and always
 * restores the original scrollTop.
 */
export async function hydrateAndReadAllTurns(
  opts: HydrateTurnsOptions = {}
): Promise<TranscriptTurn[]> {
  const doc = opts.doc ?? document;
  const signal = opts.signal;
  const settleMs = Math.max(10, opts.settleMs ?? 95);
  const maxWaitMs = Math.max(20, opts.maxWaitMs ?? 500);
  const pollIntervalMs = Math.max(10, Math.min(35, opts.pollIntervalMs ?? Math.min(30, settleMs)));
  const retrySettleMs = Math.max(10, opts.retrySettleMs ?? Math.min(60, settleMs));
  const hasExplicitTargets = opts.targetIndices !== undefined;

  const initial = readRenderedTurns(doc);
  const total = initial.length;
  if (total === 0) {
    opts.onProgress?.(0, 0);
    return [];
  }

  const captured = new Map<number, TranscriptTurn>();
  for (const turn of initial) {
    if (!turn.virtualized) {
      captured.set(turn.index, turn);
    }
  }

  let indicesToScan: number[];
  if (hasExplicitTargets) {
    const seen = new Set<number>();
    indicesToScan = [];
    for (const rawIdx of opts.targetIndices ?? []) {
      if (
        Number.isInteger(rawIdx) &&
        rawIdx >= 0 &&
        rawIdx < total &&
        !seen.has(rawIdx) &&
        !captured.has(rawIdx)
      ) {
        seen.add(rawIdx);
        indicesToScan.push(rawIdx);
      }
    }
    indicesToScan.sort((a, b) => a - b);
    if (indicesToScan.length === 0) {
      opts.onProgress?.(0, 0);
      return initial;
    }
  } else {
    const virtualizedCount = initial.filter((t) => t.virtualized).length;
    if (virtualizedCount === 0) {
      opts.onProgress?.(total, total);
      return initial;
    }
    indicesToScan = initial.filter((t) => t.virtualized).map((t) => t.index);
  }

  const targetTotal = indicesToScan.length;
  const targetSet = new Set(indicesToScan);
  const countHydratedTargets = (): number => {
    let done = 0;
    for (const idx of targetSet) {
      if (captured.has(idx)) done++;
    }
    return done;
  };

  const reportProgress = (): void => {
    if (hasExplicitTargets) {
      opts.onProgress?.(countHydratedTargets(), targetTotal);
    } else {
      opts.onProgress?.(captured.size, total);
    }
  };

  if (hasExplicitTargets) {
    opts.onProgress?.(0, targetTotal);
  } else {
    opts.onProgress?.(captured.size, total);
  }

  const scrollContainer = findScrollContainer(doc, initial[0]?.element);
  const origScrollTop = scrollContainer ? scrollContainer.scrollTop : 0;

  const mergeRenderedSnapshot = (snapshot: readonly TranscriptTurn[]): void => {
    for (const turn of snapshot) {
      if (turn.virtualized) continue;
      const prev = captured.get(turn.index);
      if (!prev) {
        captured.set(turn.index, turn);
        continue;
      }
      const nextTextLonger = turn.text.length > prev.text.length;
      const sameTextBetterOrEqualThought =
        turn.text.length === prev.text.length &&
        (turn.thought?.length ?? 0) >= (prev.thought?.length ?? 0);
      if (nextTextLonger || sameTextBetterOrEqualThought) {
        const hasAttachment = Boolean(turn.hasAttachment || prev.hasAttachment);
        captured.set(turn.index, {
          ...turn,
          thought: turn.thought ?? prev.thought,
          timestamp: turn.timestamp ?? prev.timestamp,
          ...(hasAttachment ? { hasAttachment: true } : {}),
          hasCode: turn.hasCode || prev.hasCode,
        });
      }
    }
  };

  const pollUntilTurnHydrated = async (
    turnIndex: number,
    waitBudgetMs: number
  ): Promise<boolean> => {
    const deadline = Date.now() + waitBudgetMs;

    while (!signal?.aborted) {
      await waitAnimationTickAbortable(pollIntervalMs, signal);
      if (signal?.aborted) return false;

      const liveEl = collectOuterTurnElements(doc)[turnIndex];
      if (liveEl) {
        const probed = readSingleTurn(liveEl, turnIndex);
        if (!probed.virtualized) {
          mergeRenderedSnapshot([probed]);
          mergeRenderedSnapshot(readRenderedTurns(doc));
          return true;
        }
      }

      if (Date.now() >= deadline) {
        break;
      }
    }

    if (!signal?.aborted) {
      mergeRenderedSnapshot(readRenderedTurns(doc));
    }
    return captured.has(turnIndex);
  };

  const hydrateSingleIndex = async (
    turnIndex: number,
    isRetryPass: boolean
  ): Promise<void> => {
    const liveElements = collectOuterTurnElements(doc);
    const targetEl = liveElements[turnIndex];
    if (!targetEl) return;

    scrollElementIntoContainer(targetEl, scrollContainer);
    if (isRetryPass && scrollContainer) {
      try {
        scrollContainer.dispatchEvent(new Event('scroll'));
      } catch {}
    }

    if (isRetryPass) {
      await sleepAbortable(retrySettleMs, signal);
      if (signal?.aborted) return;
      const quickEl = collectOuterTurnElements(doc)[turnIndex];
      if (quickEl) {
        const probed = readSingleTurn(quickEl, turnIndex);
        if (!probed.virtualized) {
          mergeRenderedSnapshot([probed]);
          mergeRenderedSnapshot(readRenderedTurns(doc));
          return;
        }
      }
    }

    await pollUntilTurnHydrated(turnIndex, maxWaitMs);
  };

  try {
    // Pass 1: sweep all missing/virtualized indices
    for (const i of indicesToScan) {
      if (signal?.aborted) break;
      if (captured.has(i)) continue;

      await hydrateSingleIndex(i, false);
      if (signal?.aborted) break;
      reportProgress();
    }

    // Pass 2: targeted retry pass ONLY on indices that remained unhydrated after Pass 1
    if (!signal?.aborted) {
      const missedIndices = indicesToScan.filter((idx) => !captured.has(idx));
      for (const i of missedIndices) {
        if (signal?.aborted) break;
        if (captured.has(i)) continue;

        await hydrateSingleIndex(i, true);
        if (signal?.aborted) break;
        reportProgress();
      }
    }
  } finally {
    if (scrollContainer) {
      scrollContainer.scrollTop = origScrollTop;
    }
  }

  const latest = readRenderedTurns(doc);
  const result: TranscriptTurn[] = [];
  for (let i = 0; i < Math.max(total, latest.length); i++) {
    const saved = captured.get(i);
    const fallback = latest[i] ?? initial[i];
    if (saved) {
      result.push({ ...saved, element: latest[i]?.element ?? saved.element });
    } else if (fallback) {
      result.push(fallback);
    }
  }
  return result;
}

function ensureHighlightStyle(doc: Document): void {
  if (doc.getElementById(HIGHLIGHT_STYLE_ID)) return;
  const parent = doc.head || doc.documentElement;
  if (!parent) return;
  const style = doc.createElement('style');
  style.id = HIGHLIGHT_STYLE_ID;
  style.textContent = TURN_HIGHLIGHT_CSS;
  parent.appendChild(style);
}

/**
 * Smooth-scrolls the matching chat turn into center view and applies a brief
 * (~1.4s) subtle highlight outline so the user immediately spots the jumped turn.
 */
export function scrollToTurnIndex(index: number, doc: Document = document): boolean {
  if (!Number.isInteger(index) || index < 0) return false;
  const turns = collectOuterTurnElements(doc);
  const target = turns[index];
  if (!target) return false;

  ensureHighlightStyle(doc);

  if (activeHighlightTimer !== null) {
    window.clearTimeout(activeHighlightTimer);
    activeHighlightTimer = null;
  }
  if (activeHighlightEl && activeHighlightEl !== target) {
    activeHighlightEl.classList.remove(HIGHLIGHT_CLASS);
  }

  if (typeof target.scrollIntoView === 'function') {
    try {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      target.scrollIntoView();
    }
  }

  target.classList.remove(HIGHLIGHT_CLASS);
  // Trigger reflow so repeated jumps to the same turn replay the transition cleanly
  void target.offsetWidth;
  target.classList.add(HIGHLIGHT_CLASS);
  activeHighlightEl = target;

  activeHighlightTimer = window.setTimeout(() => {
    activeHighlightTimer = null;
    if (activeHighlightEl === target) {
      target.classList.remove(HIGHLIGHT_CLASS);
      activeHighlightEl = null;
    }
  }, HIGHLIGHT_DURATION_MS);

  return true;
}
