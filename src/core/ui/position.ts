import type { DisposableTracker } from '../types';

export type HorizontalAnchor = 'left' | 'right';
export type VerticalAnchor = 'top' | 'bottom';

export interface EdgePosition {
  anchorX: HorizontalAnchor;
  offsetX: number; // px from chosen horizontal edge (>= margin)
  anchorY: VerticalAnchor;
  offsetY: number; // px from chosen vertical edge (>= margin)
}

export type LegacyPosition =
  | { x: number; y: number }
  | { left: number; top: number };

export type StoredPosition = EdgePosition | LegacyPosition;

export interface BoxSize {
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface ViewportCoords {
  left: number;
  top: number;
}

export const DEFAULT_VIEWPORT_MARGIN = 12;
export const DRAG_THRESHOLD_PX = 4;

const MIN_MEASURED_EDGE_PX = 16;

export function getViewportSize(): ViewportSize {
  if (typeof window === 'undefined') {
    return { width: 1280, height: 800 };
  }
  const width = Math.max(1, window.innerWidth || document.documentElement?.clientWidth || 1280);
  const height = Math.max(1, window.innerHeight || document.documentElement?.clientHeight || 800);
  return { width, height };
}

export function isEdgePosition(value: unknown): value is EdgePosition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return (
    (obj.anchorX === 'left' || obj.anchorX === 'right') &&
    (obj.anchorY === 'top' || obj.anchorY === 'bottom') &&
    typeof obj.offsetX === 'number' &&
    Number.isFinite(obj.offsetX) &&
    typeof obj.offsetY === 'number' &&
    Number.isFinite(obj.offsetY)
  );
}

/**
 * Converts viewport-relative top/left coordinates into an edge-anchored position
 * snapped to the nearest horizontal and vertical viewport edges.
 */
export function toEdgePosition(
  coords: ViewportCoords,
  elSize: BoxSize,
  viewport: ViewportSize,
  margin: number = DEFAULT_VIEWPORT_MARGIN
): EdgePosition {
  const safeW = Math.max(0, elSize.width);
  const safeH = Math.max(0, elSize.height);
  const centerX = coords.left + safeW / 2;
  const centerY = coords.top + safeH / 2;

  const anchorX: HorizontalAnchor = centerX <= viewport.width / 2 ? 'left' : 'right';
  const anchorY: VerticalAnchor = centerY <= viewport.height / 2 ? 'top' : 'bottom';

  const rawOffsetX =
    anchorX === 'left' ? coords.left : viewport.width - (coords.left + safeW);
  const rawOffsetY =
    anchorY === 'top' ? coords.top : viewport.height - (coords.top + safeH);

  return {
    anchorX,
    offsetX: Math.max(margin, Math.round(rawOffsetX)),
    anchorY,
    offsetY: Math.max(margin, Math.round(rawOffsetY)),
  };
}

/**
 * Parses either a modern EdgePosition or legacy `{ left, top }` / `{ x, y }` position.
 * Corrupted or completely out-of-bounds positions return `null` so the widget auto-heals
 * back to its default edge-anchored position.
 */
export function parseStoredPosition(
  raw: unknown,
  elSize: BoxSize,
  viewport: ViewportSize,
  margin: number = DEFAULT_VIEWPORT_MARGIN
): EdgePosition | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const safeW = Math.max(0, elSize.width);
  const safeH = Math.max(0, elSize.height);

  if (isEdgePosition(raw)) {
    // Auto-heal corrupted negative off-screen or absurdly huge offsets.
    if (
      raw.offsetX < -safeW ||
      raw.offsetY < -safeH ||
      raw.offsetX > Math.max(viewport.width, 4096) ||
      raw.offsetY > Math.max(viewport.height, 4096)
    ) {
      return null;
    }

    return {
      anchorX: raw.anchorX,
      offsetX: Math.max(margin, Math.round(raw.offsetX)),
      anchorY: raw.anchorY,
      offsetY: Math.max(margin, Math.round(raw.offsetY)),
    };
  }

  const obj = raw as Record<string, unknown>;
  const rawLeft =
    typeof obj.left === 'number'
      ? obj.left
      : typeof obj.x === 'number'
        ? obj.x
        : Number.NaN;
  const rawTop =
    typeof obj.top === 'number'
      ? obj.top
      : typeof obj.y === 'number'
        ? obj.y
        : Number.NaN;

  if (!Number.isFinite(rawLeft) || !Number.isFinite(rawTop)) return null;

  // Reject completely off-screen legacy coordinates so the widget resets cleanly.
  if (
    rawLeft < -safeW ||
    rawTop < -safeH ||
    rawLeft > viewport.width ||
    rawTop > viewport.height
  ) {
    return null;
  }

  return toEdgePosition({ left: rawLeft, top: rawTop }, elSize, viewport, margin);
}

/**
 * Computes strictly clamped render-time viewport coordinates from an EdgePosition.
 * Guarantees the entire element stays inside `[margin, viewport - size - margin]`
 * whenever it fits, and NEVER mutates `pos`.
 */
export function computeClampedViewportCoords(
  pos: EdgePosition,
  elSize: BoxSize,
  viewport: ViewportSize,
  margin: number = DEFAULT_VIEWPORT_MARGIN
): ViewportCoords {
  const safeW = Math.max(0, elSize.width);
  const safeH = Math.max(0, elSize.height);

  const idealLeft =
    pos.anchorX === 'left'
      ? pos.offsetX
      : viewport.width - safeW - pos.offsetX;
  const idealTop =
    pos.anchorY === 'top'
      ? pos.offsetY
      : viewport.height - safeH - pos.offsetY;

  const maxLeft = Math.max(margin, viewport.width - safeW - margin);
  const maxTop = Math.max(margin, viewport.height - safeH - margin);

  return {
    left: Math.round(Math.max(margin, Math.min(maxLeft, idealLeft))),
    top: Math.round(Math.max(margin, Math.min(maxTop, idealTop))),
  };
}

/**
 * Measures a connected element's rendered box size. Ignores unmounted or transiently
 * empty boxes (e.g., border-only 2px height before content paints) by falling back to
 * `fallback` and reporting `measured: false` so callers can schedule a post-layout re-clamp.
 */
export function measureElementSize(
  el: HTMLElement,
  fallback: BoxSize
): { size: BoxSize; measured: boolean } {
  let width = 0;
  let height = 0;

  if (el.isConnected) {
    width = el.offsetWidth;
    height = el.offsetHeight;
    if ((width < MIN_MEASURED_EDGE_PX || height < MIN_MEASURED_EDGE_PX) && typeof el.getBoundingClientRect === 'function') {
      const rect = el.getBoundingClientRect();
      if (width < MIN_MEASURED_EDGE_PX && rect.width >= MIN_MEASURED_EDGE_PX) {
        width = Math.round(rect.width);
      }
      if (height < MIN_MEASURED_EDGE_PX && rect.height >= MIN_MEASURED_EDGE_PX) {
        height = Math.round(rect.height);
      }
    }
  }

  const measured = width >= MIN_MEASURED_EDGE_PX && height >= MIN_MEASURED_EDGE_PX;
  return {
    size: {
      width: width >= MIN_MEASURED_EDGE_PX ? width : fallback.width,
      height: height >= MIN_MEASURED_EDGE_PX ? height : fallback.height,
    },
    measured,
  };
}

export function measureBoxSize(el: HTMLElement, fallback: BoxSize): BoxSize {
  return measureElementSize(el, fallback).size;
}

export function hasMeasuredLayout(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el.offsetWidth >= MIN_MEASURED_EDGE_PX && el.offsetHeight >= MIN_MEASURED_EDGE_PX) {
    return true;
  }
  if (typeof el.getBoundingClientRect === 'function') {
    const rect = el.getBoundingClientRect();
    return rect.width >= MIN_MEASURED_EDGE_PX && rect.height >= MIN_MEASURED_EDGE_PX;
  }
  return false;
}

export function fitsWithinViewport(
  pos: EdgePosition,
  elSize: BoxSize,
  viewport: ViewportSize,
  margin: number = DEFAULT_VIEWPORT_MARGIN
): boolean {
  const safeW = Math.max(0, elSize.width);
  const safeH = Math.max(0, elSize.height);
  const idealLeft =
    pos.anchorX === 'left'
      ? pos.offsetX
      : viewport.width - safeW - pos.offsetX;
  const idealTop =
    pos.anchorY === 'top'
      ? pos.offsetY
      : viewport.height - safeH - pos.offsetY;

  return (
    idealLeft >= margin &&
    idealLeft + safeW <= viewport.width - margin &&
    idealTop >= margin &&
    idealTop + safeH <= viewport.height - margin
  );
}

/**
 * Applies strictly clamped render-time `left`/`top` styles derived from an EdgePosition,
 * explicitly clearing opposing `right`/`bottom` edges so stylesheet rules never conflict.
 */
export function applyClampedEdgePosition(
  el: HTMLElement,
  pos: EdgePosition,
  opts: {
    fallbackSize?: BoxSize;
    margin?: number;
    viewport?: ViewportSize;
  } = {}
): ViewportCoords {
  const margin = opts.margin ?? DEFAULT_VIEWPORT_MARGIN;
  const viewport = opts.viewport ?? getViewportSize();
  const elSize = measureBoxSize(el, opts.fallbackSize ?? { width: 160, height: 48 });
  const coords = computeClampedViewportCoords(pos, elSize, viewport, margin);

  el.style.right = 'auto';
  el.style.bottom = 'auto';
  el.style.left = `${coords.left}px`;
  el.style.top = `${coords.top}px`;

  return coords;
}

/**
 * Applies either native CSS edge anchoring (when the widget fits comfortably in the viewport)
 * or render-time clamped coordinates when zoomed/resized into a smaller viewport.
 * Explicitly sets opposing edges to `'auto'` so stylesheet defaults never fight inline positioning.
 */
export function applyDefaultEdgePosition(
  el: HTMLElement,
  defaultPos: EdgePosition,
  opts: {
    fallbackSize?: BoxSize;
    margin?: number;
    viewport?: ViewportSize;
  } = {}
): void {
  const margin = opts.margin ?? DEFAULT_VIEWPORT_MARGIN;
  const viewport = opts.viewport ?? getViewportSize();
  const elSize = measureBoxSize(el, opts.fallbackSize ?? { width: 160, height: 48 });

  if (fitsWithinViewport(defaultPos, elSize, viewport, margin)) {
    el.style.left = defaultPos.anchorX === 'left' ? `${defaultPos.offsetX}px` : 'auto';
    el.style.right = defaultPos.anchorX === 'right' ? `${defaultPos.offsetX}px` : 'auto';
    el.style.top = defaultPos.anchorY === 'top' ? `${defaultPos.offsetY}px` : 'auto';
    el.style.bottom = defaultPos.anchorY === 'bottom' ? `${defaultPos.offsetY}px` : 'auto';
    return;
  }

  applyClampedEdgePosition(el, defaultPos, {
    fallbackSize: elSize,
    margin,
    viewport,
  });
}

/**
 * Observes layout size changes on a floating widget (e.g. initial paint, expand/collapse,
 * dynamic badges) so it re-clamps from its unmodified EdgePosition without clipping.
 */
export function observeElementResize(
  el: HTMLElement,
  onResize: () => void
): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  const observer = new ResizeObserver(() => {
    if (!hasMeasuredLayout(el)) return;
    onResize();
  });
  observer.observe(el);
  return () => observer.disconnect();
}

/**
 * Listens for both `window` resize and `visualViewport` resize (pinch/browser zoom).
 * Uses `DisposableTracker` when supplied so plugin teardown cleans up automatically.
 */
export function listenViewportResize(
  handler: () => void,
  timers?: DisposableTracker
): () => void {
  if (typeof window === 'undefined') return () => {};

  const cleanups: Array<() => void> = [];

  if (timers) {
    cleanups.push(timers.addEventListener(window, 'resize', handler));
    if (window.visualViewport) {
      cleanups.push(timers.addEventListener(window.visualViewport, 'resize', handler));
    }
  } else {
    window.addEventListener('resize', handler);
    cleanups.push(() => window.removeEventListener('resize', handler));
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', handler);
      cleanups.push(() => window.visualViewport?.removeEventListener('resize', handler));
    }
  }

  return () => {
    for (const fn of cleanups) {
      fn();
    }
  };
}
