import { scrubHealthText } from '../../core/health-history';
import type { DomPickerResult } from '../../core/types';
import {
  ICON_ELEMENT_SELECTOR,
  extractIconLigaturesFromElement,
  getSanitizedRoutePattern,
  isOwnDiagnosticNode,
  sanitizeControlAriaLabel,
  sanitizeElementClasses,
} from './health-probes';

const PICKER_HOST_ATTR = 'data-aispp-dom-picker';
const NG_VOLATILE_ATTR_RE = /^(?:_ng(?:content|host)(?:-|$)|ng-reflect-)/i;
const SAFE_CURSOR_RE = /^[a-z-]{2,24}$/i;

const PICKER_SHADOW_CSS = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483647;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}

.aispp-picker-highlight {
  position: fixed;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  box-sizing: border-box;
  border: 2px solid #8ab4f8;
  background: rgba(138, 180, 248, 0.16);
  border-radius: 4px;
  box-shadow: 0 0 0 1px rgba(13, 18, 28, 0.65);
  pointer-events: none;
  transition: top 0.04s linear, left 0.04s linear, width 0.04s linear, height 0.04s linear;
}

.aispp-picker-highlight[hidden] {
  display: none;
}

.aispp-picker-banner {
  position: fixed;
  top: 14px;
  left: 50%;
  transform: translateX(-50%);
  padding: 8px 14px;
  border-radius: 999px;
  background: rgba(24, 26, 31, 0.96);
  border: 1px solid rgba(138, 180, 248, 0.55);
  color: #e8eaed;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
  white-space: nowrap;
  pointer-events: none;
}
`;

export interface SanitizedPickerButtonDescriptor {
  aria?: string;
  icon?: string;
  cls?: string;
}

export interface SanitizedPickerNode {
  tag: string;
  cls?: string;
  role?: string;
  tab?: string;
  cursor?: string;
  aria?: string;
  placeholder?: string;
  type?: string;
  dataTestId?: string;
  icon?: string;
  attrs?: string[];
}

export interface SanitizedPickerPayload {
  route: string;
  levels: number;
  chain: SanitizedPickerNode[];
  nearbyButtons?: SanitizedPickerButtonDescriptor[];
}

export interface ExtractElementTreeOptions {
  maxDepth?: number;
  maxButtons?: number;
  pathname?: string;
}

export interface DomPickerOptions {
  doc?: Document;
  win?: Window;
  maxDepth?: number;
  maxButtons?: number;
  getPathname?: () => string;
  signal?: AbortSignal;
}

let activeCancelFn: (() => void) | null = null;

function scrubShortAttr(raw: string | null, maxLen = 60): string | undefined {
  if (!raw) return undefined;
  const cleaned = scrubHealthText(raw, { preserveNewlines: false, maxLength: maxLen });
  return cleaned || undefined;
}

function getSafeAttrNames(el: Element): string[] {
  const names = new Set<string>();
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    if (!name || NG_VOLATILE_ATTR_RE.test(name)) continue;
    names.add(name);
    if (names.size >= 20) break;
  }
  return Array.from(names).sort();
}

function extractNodeIcon(el: Element): string | undefined {
  if (el.matches(ICON_ELEMENT_SELECTOR)) {
    const icons = extractIconLigaturesFromElement(el, true);
    return icons.length > 0 ? icons.slice(0, 3).join(',') : undefined;
  }
  const isControlOrSmallWrapper =
    el.matches('button, a, [role="button"], [role="menuitem"], [role="tab"]') ||
    (el.childElementCount <= 3 && el.querySelectorAll(ICON_ELEMENT_SELECTOR).length <= 2);
  if (!isControlOrSmallWrapper) return undefined;
  const icons = extractIconLigaturesFromElement(el, false);
  return icons.length > 0 ? icons.slice(0, 3).join(',') : undefined;
}

function readSafeCursor(el: Element): string | undefined {
  try {
    const win = el.ownerDocument?.defaultView;
    const raw = win?.getComputedStyle?.(el)?.cursor?.trim();
    if (raw && SAFE_CURSOR_RE.test(raw)) {
      return raw.toLowerCase();
    }
  } catch {
    // Ignore computed style errors in detached/restricted contexts
  }
  return undefined;
}

function collectNearbyButtons(
  target: Element,
  maxButtons: number
): SanitizedPickerButtonDescriptor[] {
  let container: Element | null =
    target.tagName.toLowerCase() === 'button' ? target.parentElement : target;
  let matchedButtons: Element[] = [];

  for (let depth = 0; depth < 4 && container; depth++) {
    const tag = container.tagName.toLowerCase();
    if (tag === 'body' || tag === 'html') break;
    if (!isOwnDiagnosticNode(container)) {
      const btns = Array.from(container.querySelectorAll('button')).filter(
        (b) => !isOwnDiagnosticNode(b)
      );
      if (btns.length >= 1 && btns.length <= 24) {
        matchedButtons = btns;
        if (btns.length >= 2 || target.tagName.toLowerCase() !== 'button') {
          break;
        }
      }
    }
    container = container.parentElement;
  }

  if (matchedButtons.length === 0 && target.tagName.toLowerCase() === 'button') {
    matchedButtons = [target];
  }

  const seen = new Set<string>();
  const out: SanitizedPickerButtonDescriptor[] = [];

  for (const btn of matchedButtons) {
    const aria = sanitizeControlAriaLabel(btn.getAttribute('aria-label')) || undefined;
    const icons = extractIconLigaturesFromElement(btn, true);
    const icon = icons.length > 0 ? icons.slice(0, 3).join(',') : undefined;
    const cls = sanitizeElementClasses(btn, 60) || undefined;

    const desc: SanitizedPickerButtonDescriptor = {};
    if (aria) desc.aria = aria;
    if (icon) desc.icon = icon;
    if (cls) desc.cls = cls;

    const key = `${aria ?? ''}|${icon ?? ''}|${cls ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(desc);
    if (out.length >= maxButtons) break;
  }

  return out;
}

/**
 * Extracts a strictly PII-free ancestor chain (up to `maxDepth`, default 8) for a clicked element.
 * NEVER reads arbitrary `textContent`, `<input>.value`, `<textarea>.value`, chat prose, or emails.
 */
export function extractSanitizedElementTree(
  target: Element,
  options: ExtractElementTreeOptions = {}
): SanitizedPickerPayload {
  const maxDepth = Math.max(1, Math.min(16, options.maxDepth ?? 8));
  const maxButtons = Math.max(0, Math.min(16, options.maxButtons ?? 8));
  const route = getSanitizedRoutePattern(
    options.pathname ?? target.ownerDocument?.defaultView?.location?.pathname
  );

  const chain: SanitizedPickerNode[] = [];
  let cur: Element | null = target;

  while (cur && chain.length < maxDepth) {
    const node: SanitizedPickerNode = {
      tag: cur.tagName.toLowerCase(),
    };

    const cls = sanitizeElementClasses(cur, 120);
    if (cls) node.cls = cls;

    const role = scrubShortAttr(cur.getAttribute('role'), 40);
    if (role) node.role = role;

    const tab = scrubShortAttr(cur.getAttribute('tabindex'), 16);
    if (tab) node.tab = tab;

    const cursor = readSafeCursor(cur);
    if (cursor) node.cursor = cursor;

    const aria = sanitizeControlAriaLabel(cur.getAttribute('aria-label'));
    if (aria) node.aria = aria;

    const placeholder = scrubShortAttr(cur.getAttribute('placeholder'), 60);
    if (placeholder) node.placeholder = placeholder;

    const type = scrubShortAttr(cur.getAttribute('type'), 30);
    if (type) node.type = type;

    const dataTestId = scrubShortAttr(cur.getAttribute('data-test-id'), 60);
    if (dataTestId) node.dataTestId = dataTestId;

    const icon = extractNodeIcon(cur);
    if (icon) node.icon = icon;

    const attrs = getSafeAttrNames(cur);
    if (attrs.length > 0) node.attrs = attrs;

    chain.push(node);
    if (cur.tagName.toLowerCase() === 'html') break;
    cur = cur.parentElement;
  }

  const nearbyButtons = maxButtons > 0 ? collectNearbyButtons(target, maxButtons) : [];

  return nearbyButtons.length > 0
    ? { route, levels: chain.length, chain, nearbyButtons }
    : { route, levels: chain.length, chain };
}

/**
 * Cancels any currently active DOM picker overlay cleanly.
 */
export function cancelActiveDomPicker(): void {
  activeCancelFn?.();
}

/**
 * Launches a lightweight, Shadow-DOM-isolated 1-click element picker that highlights hovered
 * elements without mutating AI Studio layout, intercepts the clicked element in capture phase,
 * and resolves with a strictly sanitized JSON payload (or `{ canceled: true }` on Escape).
 */
export function startSanitizedDomPicker(options: DomPickerOptions = {}): Promise<DomPickerResult> {
  cancelActiveDomPicker();

  const doc = options.doc ?? document;
  const win = options.win ?? doc.defaultView ?? window;
  const mountParent = doc.documentElement || doc.body;
  if (!mountParent) {
    return Promise.resolve({ canceled: true });
  }

  return new Promise<DomPickerResult>((resolve) => {
    let settled = false;
    let hoveredEl: Element | null = null;

    const host = doc.createElement('div');
    host.setAttribute('data-aispp-root', '1');
    host.setAttribute(PICKER_HOST_ATTR, '1');
    host.style.position = 'fixed';
    host.style.inset = '0';
    host.style.pointerEvents = 'none';
    host.style.zIndex = '2147483647';

    const shadow = host.attachShadow({ mode: 'open' });
    const styleEl = doc.createElement('style');
    styleEl.textContent = PICKER_SHADOW_CSS;

    const highlightEl = doc.createElement('div');
    highlightEl.className = 'aispp-picker-highlight';
    highlightEl.hidden = true;

    const bannerEl = doc.createElement('div');
    bannerEl.className = 'aispp-picker-banner';
    bannerEl.setAttribute('role', 'status');
    bannerEl.textContent = 'Click any element to copy sanitized DOM structure · Esc to cancel';

    shadow.append(styleEl, highlightEl, bannerEl);
    mountParent.appendChild(host);

    const updateHighlight = (el: Element | null): void => {
      if (!el || !el.isConnected || isOwnDiagnosticNode(el)) {
        hoveredEl = null;
        highlightEl.hidden = true;
        return;
      }
      hoveredEl = el;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) {
        highlightEl.hidden = true;
        return;
      }
      highlightEl.hidden = false;
      highlightEl.style.left = `${Math.round(rect.left)}px`;
      highlightEl.style.top = `${Math.round(rect.top)}px`;
      highlightEl.style.width = `${Math.max(2, Math.round(rect.width))}px`;
      highlightEl.style.height = `${Math.max(2, Math.round(rect.height))}px`;
    };

    const resolveTarget = (e: Event): Element | null => {
      const rawTarget = e.target instanceof Element ? e.target : null;
      if (rawTarget && !isOwnDiagnosticNode(rawTarget)) {
        return rawTarget;
      }
      if ('clientX' in e && 'clientY' in e && typeof doc.elementFromPoint === 'function') {
        const me = e as MouseEvent;
        const hit = doc.elementFromPoint(me.clientX, me.clientY);
        if (hit && !isOwnDiagnosticNode(hit)) return hit;
      }
      return null;
    };

    const onMove = (e: Event): void => {
      updateHighlight(resolveTarget(e));
    };

    const onViewportChange = (): void => {
      if (hoveredEl) {
        updateHighlight(hoveredEl);
      }
    };

    const suppressPointer = (e: Event): void => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    };

    const finish = (result: DomPickerResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onClick = (e: MouseEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const target = resolveTarget(e);
      if (!target) {
        finish({ canceled: true });
        return;
      }

      const pathname = options.getPathname ? options.getPathname() : win.location?.pathname;
      const payload = extractSanitizedElementTree(target, {
        maxDepth: options.maxDepth,
        maxButtons: options.maxButtons,
        pathname,
      });
      const payloadJson = scrubHealthText(JSON.stringify(payload, null, 2), {
        preserveNewlines: true,
        maxLength: 8000,
      });

      finish({
        canceled: false,
        levels: payload.levels,
        payloadJson,
      });
    };

    const onKeydown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        finish({ canceled: true });
      }
    };

    const onAbort = (): void => {
      finish({ canceled: true });
    };

    const cleanup = (): void => {
      doc.removeEventListener('pointermove', onMove, true);
      doc.removeEventListener('mousemove', onMove, true);
      doc.removeEventListener('pointerdown', suppressPointer, true);
      doc.removeEventListener('mousedown', suppressPointer, true);
      doc.removeEventListener('pointerup', suppressPointer, true);
      doc.removeEventListener('mouseup', suppressPointer, true);
      doc.removeEventListener('click', onClick, true);
      doc.removeEventListener('keydown', onKeydown, true);
      win.removeEventListener('scroll', onViewportChange, true);
      win.removeEventListener('resize', onViewportChange, true);
      options.signal?.removeEventListener('abort', onAbort);
      host.remove();
      if (activeCancelFn === cancelSelf) {
        activeCancelFn = null;
      }
    };

    const cancelSelf = (): void => {
      finish({ canceled: true });
    };
    activeCancelFn = cancelSelf;

    doc.addEventListener('pointermove', onMove, { capture: true, passive: true });
    doc.addEventListener('mousemove', onMove, { capture: true, passive: true });
    doc.addEventListener('pointerdown', suppressPointer, true);
    doc.addEventListener('mousedown', suppressPointer, true);
    doc.addEventListener('pointerup', suppressPointer, true);
    doc.addEventListener('mouseup', suppressPointer, true);
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('keydown', onKeydown, true);
    win.addEventListener('scroll', onViewportChange, { capture: true, passive: true });
    win.addEventListener('resize', onViewportChange, { capture: true, passive: true });
    if (options.signal) {
      if (options.signal.aborted) {
        cancelSelf();
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}
