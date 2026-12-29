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

export interface LayoutRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CollisionResolveOptions {
  margin?: number;
  gap?: number;
}

export interface FloatingWidgetRegistration {
  id: string;
  element: HTMLElement;
  /** Lower number = higher anchor precedence (stays put while higher numbers yield). */
  priority: number;
  fallbackSize: BoxSize;
  /** Returns the widget's desired (un-nudged) EdgePosition (saved or default). */
  getDesiredPosition: () => EdgePosition;
  /** Optional predicate to exclude temporarily hidden or actively dragged widgets. */
  isActive?: () => boolean;
  /** Optional viewport edge margin override (defaults to DEFAULT_VIEWPORT_MARGIN). */
  margin?: number;
  /** Optional callback to re-apply native/default positioning when a prior collision clears. */
  applyDesired?: () => void;
  /** Optional callback invoked whenever collision avoidance repositions this widget. */
  onReposition?: (coords: ViewportCoords, edgePos: EdgePosition) => void;
}

export const DEFAULT_VIEWPORT_MARGIN = 12;
export const DEFAULT_WIDGET_GAP = 8;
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

/**
 * Returns true if two layout rectangles overlap, including an optional minimum
 * separation `gap` (in px) around each box.
 */
export function rectsOverlap(a: LayoutRect, b: LayoutRect, gap: number = 0): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  const g = Math.max(0, gap);
  return (
    a.left < b.left + b.width + g &&
    a.left + a.width + g > b.left &&
    a.top < b.top + b.height + g &&
    a.top + a.height + g > b.top
  );
}

function computeOverlapArea(a: LayoutRect, b: LayoutRect, gap: number): number {
  const g = Math.max(0, gap);
  const ox = Math.min(a.left + a.width + g, b.left + b.width + g) - Math.max(a.left, b.left);
  const oy = Math.min(a.top + a.height + g, b.top + b.height + g) - Math.max(a.top, b.top);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

/**
 * Pure collision-avoidance solver for floating widgets.
 * If `target` overlaps any obstacle (including `gap`), evaluates clean candidate
 * placements around colliding obstacle(s) — above (preferred for right-edge stacks),
 * below, left, right, and iterative multi-widget nudging — clamped strictly inside
 * viewport bounds, and returns the nearest collision-free `{ left, top }`.
 */
export function resolveNonOverlappingPosition(
  target: LayoutRect,
  obstacles: readonly LayoutRect[],
  viewport: ViewportSize,
  opts: CollisionResolveOptions = {}
): ViewportCoords {
  const margin = opts.margin ?? DEFAULT_VIEWPORT_MARGIN;
  const gap = opts.gap ?? DEFAULT_WIDGET_GAP;
  const safeW = Math.max(0, target.width);
  const safeH = Math.max(0, target.height);

  const clampCoords = (left: number, top: number): ViewportCoords => {
    const maxLeft = Math.max(margin, viewport.width - safeW - margin);
    const maxTop = Math.max(margin, viewport.height - safeH - margin);
    return {
      left: Math.round(Math.max(margin, Math.min(maxLeft, left))),
      top: Math.round(Math.max(margin, Math.min(maxTop, top))),
    };
  };

  const initial = clampCoords(target.left, target.top);
  const validObstacles = obstacles.filter((o) => o.width > 0 && o.height > 0);
  if (validObstacles.length === 0 || safeW <= 0 || safeH <= 0) {
    return initial;
  }

  const getCollidingObstacles = (coords: ViewportCoords): LayoutRect[] => {
    const rect: LayoutRect = { left: coords.left, top: coords.top, width: safeW, height: safeH };
    return validObstacles.filter((obs) => rectsOverlap(rect, obs, gap));
  };

  if (getCollidingObstacles(initial).length === 0) {
    return initial;
  }

  const visited = new Set<string>();
  const queue: ViewportCoords[] = [];
  const validCandidates: ViewportCoords[] = [];
  const fallbackCandidates: ViewportCoords[] = [initial];

  const enqueue = (rawLeft: number, rawTop: number) => {
    const clamped = clampCoords(rawLeft, rawTop);
    const key = `${clamped.left},${clamped.top}`;
    if (visited.has(key)) return;
    visited.add(key);
    queue.push(clamped);
  };

  visited.add(`${initial.left},${initial.top}`);
  queue.push(initial);

  const MAX_VISITED = 96;
  let head = 0;

  while (head < queue.length && visited.size <= MAX_VISITED) {
    const cand = queue[head++];
    const hits = getCollidingObstacles(cand);

    if (hits.length === 0) {
      validCandidates.push(cand);
      continue;
    }

    fallbackCandidates.push(cand);

    for (const obs of hits) {
      // 1. Above obstacle (preferred for right-edge stacks)
      enqueue(cand.left, obs.top - safeH - gap);
      if (cand.left !== initial.left) {
        enqueue(initial.left, obs.top - safeH - gap);
      }

      // 2. Below obstacle
      enqueue(cand.left, obs.top + obs.height + gap);
      if (cand.left !== initial.left) {
        enqueue(initial.left, obs.top + obs.height + gap);
      }

      // 3. Left of obstacle
      enqueue(obs.left - safeW - gap, cand.top);
      if (cand.top !== initial.top) {
        enqueue(obs.left - safeW - gap, initial.top);
      }

      // 4. Right of obstacle
      enqueue(obs.left + obs.width + gap, cand.top);
      if (cand.top !== initial.top) {
        enqueue(obs.left + obs.width + gap, initial.top);
      }
    }
  }

  const scoreCandidate = (cand: ViewportCoords): number => {
    const dist = Math.hypot(cand.left - initial.left, cand.top - initial.top);
    const sameColumn = Math.abs(cand.left - initial.left) <= 2;
    // Small deterministic tie-breaker favoring above > below > left > right
    let dirBias = 3;
    if (sameColumn && cand.top < initial.top) dirBias = 0;
    else if (sameColumn && cand.top > initial.top) dirBias = 1;
    else if (cand.left < initial.left) dirBias = 2;
    return dist + dirBias * 0.5;
  };

  if (validCandidates.length > 0) {
    let best = validCandidates[0];
    let bestScore = scoreCandidate(best);
    for (let i = 1; i < validCandidates.length; i++) {
      const s = scoreCandidate(validCandidates[i]);
      if (s < bestScore) {
        best = validCandidates[i];
        bestScore = s;
      }
    }
    return best;
  }

  // Impossible viewport fallback: pick candidate minimizing total overlap area
  let bestFallback = initial;
  let bestOverlap = Number.POSITIVE_INFINITY;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const cand of fallbackCandidates) {
    const rect: LayoutRect = { left: cand.left, top: cand.top, width: safeW, height: safeH };
    let area = 0;
    for (const obs of validObstacles) {
      area += computeOverlapArea(rect, obs, gap);
    }
    const dist = Math.hypot(cand.left - initial.left, cand.top - initial.top);
    if (area < bestOverlap || (area === bestOverlap && dist < bestDist)) {
      bestOverlap = area;
      bestDist = dist;
      bestFallback = cand;
    }
  }
  return bestFallback;
}

interface InternalWidgetEntry {
  reg: FloatingWidgetRegistration;
  order: number;
  unobserveResize: () => void;
}

function parseInlinePx(val: string): number | null {
  if (!val || val === 'auto') return null;
  const n = Number.parseFloat(val);
  return Number.isFinite(n) ? n : null;
}

function readEntryCurrentRect(
  reg: FloatingWidgetRegistration,
  viewport: ViewportSize
): LayoutRect {
  const margin = reg.margin ?? DEFAULT_VIEWPORT_MARGIN;
  const size = measureBoxSize(reg.element, reg.fallbackSize);

  if (typeof reg.element.getBoundingClientRect === 'function') {
    const rect = reg.element.getBoundingClientRect();
    const hasRealSize = rect.width >= MIN_MEASURED_EDGE_PX && rect.height >= MIN_MEASURED_EDGE_PX;
    const hasExplicitZero =
      reg.element.style.left === '0px' || reg.element.style.top === '0px';
    if (hasRealSize && (rect.left !== 0 || rect.top !== 0 || hasExplicitZero)) {
      return {
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    }
  }

  const inlineLeft = parseInlinePx(reg.element.style.left);
  const inlineTop = parseInlinePx(reg.element.style.top);
  if (inlineLeft !== null && inlineTop !== null) {
    return {
      left: Math.round(inlineLeft),
      top: Math.round(inlineTop),
      width: size.width,
      height: size.height,
    };
  }

  const desiredCoords = computeClampedViewportCoords(
    reg.getDesiredPosition(),
    size,
    viewport,
    margin
  );
  return {
    left: desiredCoords.left,
    top: desiredCoords.top,
    width: size.width,
    height: size.height,
  };
}

/**
 * Shared floating-widget collision registry.
 * Observes registered floating widgets via ResizeObserver and viewport resize so
 * mounting, expanding, collapsing, zooming, or dropping a widget never causes overlap.
 */
export class FloatingWidgetRegistry {
  private readonly entries = new Map<string, InternalWidgetEntry>();
  private readonly displacedIds = new Set<string>();
  private readonly gap: number;
  private nextOrder = 0;
  private isResolving = false;
  private unbindViewportResize: (() => void) | null = null;

  constructor(gap: number = DEFAULT_WIDGET_GAP) {
    this.gap = gap;
  }

  register(reg: FloatingWidgetRegistration): () => void {
    const existing = this.entries.get(reg.id);
    if (existing) {
      existing.unobserveResize();
      this.entries.delete(reg.id);
    }

    const unobserveResize = observeElementResize(reg.element, () => {
      if (this.isResolving) return;
      if (!this.isEntryVisible(reg)) return;
      this.resolveAll();
    });

    this.entries.set(reg.id, {
      reg,
      order: this.nextOrder++,
      unobserveResize,
    });

    this.ensureViewportResizeBound();
    this.resolveAll();

    return () => {
      const current = this.entries.get(reg.id);
      if (current && current.reg.element === reg.element) {
        this.unregister(reg.id);
      }
    };
  }

  unregister(id: string): void {
    const existing = this.entries.get(id);
    if (!existing) return;
    existing.unobserveResize();
    this.entries.delete(id);
    this.displacedIds.delete(id);

    if (this.entries.size === 0) {
      this.unbindViewportResize?.();
      this.unbindViewportResize = null;
      return;
    }

    this.resolveAll();
  }

  resolveAll(): void {
    if (this.isResolving) return;
    this.isResolving = true;
    try {
      const active = this.getActiveEntriesSorted();
      if (active.length === 0) return;

      const viewport = getViewportSize();
      const placed: LayoutRect[] = [];

      for (const { reg } of active) {
        const margin = reg.margin ?? DEFAULT_VIEWPORT_MARGIN;
        const size = measureBoxSize(reg.element, reg.fallbackSize);
        const desiredEdge = reg.getDesiredPosition();
        const desiredCoords = computeClampedViewportCoords(desiredEdge, size, viewport, margin);
        const desiredRect: LayoutRect = {
          left: desiredCoords.left,
          top: desiredCoords.top,
          width: size.width,
          height: size.height,
        };

        const resolved = resolveNonOverlappingPosition(desiredRect, placed, viewport, {
          margin,
          gap: this.gap,
        });

        const shifted =
          resolved.left !== desiredCoords.left || resolved.top !== desiredCoords.top;

        if (shifted) {
          this.displacedIds.add(reg.id);
          reg.element.style.right = 'auto';
          reg.element.style.bottom = 'auto';
          reg.element.style.left = `${resolved.left}px`;
          reg.element.style.top = `${resolved.top}px`;
          reg.onReposition?.(resolved, toEdgePosition(resolved, size, viewport, margin));
        } else if (this.displacedIds.has(reg.id)) {
          this.displacedIds.delete(reg.id);
          if (reg.applyDesired) {
            reg.applyDesired();
          } else {
            applyClampedEdgePosition(reg.element, desiredEdge, {
              fallbackSize: size,
              margin,
              viewport,
            });
          }
          reg.onReposition?.(resolved, desiredEdge);
        }

        placed.push({
          left: resolved.left,
          top: resolved.top,
          width: size.width,
          height: size.height,
        });
      }
    } finally {
      this.isResolving = false;
    }
  }

  /**
   * Resolves collisions when the user finishes dragging a widget, treating all other
   * currently visible widgets as obstacles so the dropped widget cannot land on top
   * of another widget. Returns the clean viewport coords and persisted EdgePosition.
   */
  resolveOnDragEnd(
    id: string,
    droppedCoords: ViewportCoords,
    sizeOverride?: BoxSize
  ): { coords: ViewportCoords; edgePos: EdgePosition } {
    const viewport = getViewportSize();
    const targetEntry = this.entries.get(id);
    const margin = targetEntry?.reg.margin ?? DEFAULT_VIEWPORT_MARGIN;
    const size =
      sizeOverride ??
      (targetEntry
        ? measureBoxSize(targetEntry.reg.element, targetEntry.reg.fallbackSize)
        : { width: 160, height: 48 });

    const obstacles: LayoutRect[] = [];
    for (const entry of this.entries.values()) {
      if (entry.reg.id === id) continue;
      if (!this.isEntryVisible(entry.reg)) continue;
      obstacles.push(readEntryCurrentRect(entry.reg, viewport));
    }

    const resolved = resolveNonOverlappingPosition(
      {
        left: droppedCoords.left,
        top: droppedCoords.top,
        width: size.width,
        height: size.height,
      },
      obstacles,
      viewport,
      { margin, gap: this.gap }
    );

    const edgePos = toEdgePosition(resolved, size, viewport, margin);
    return { coords: resolved, edgePos };
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      entry.unobserveResize();
    }
    this.entries.clear();
    this.displacedIds.clear();
    this.unbindViewportResize?.();
    this.unbindViewportResize = null;
  }

  private isEntryVisible(reg: FloatingWidgetRegistration): boolean {
    if (!reg.element.isConnected) return false;
    if (reg.element.hidden) return false;
    if (reg.element.style.display === 'none') return false;
    if (reg.isActive && !reg.isActive()) return false;
    return true;
  }

  private getActiveEntriesSorted(): InternalWidgetEntry[] {
    const active: InternalWidgetEntry[] = [];
    for (const entry of this.entries.values()) {
      if (this.isEntryVisible(entry.reg)) {
        active.push(entry);
      }
    }
    active.sort((a, b) => a.reg.priority - b.reg.priority || a.order - b.order);
    return active;
  }

  private ensureViewportResizeBound(): void {
    if (this.unbindViewportResize) return;
    this.unbindViewportResize = listenViewportResize(() => {
      this.resolveAll();
    });
  }
}

export const floatingWidgetRegistry = new FloatingWidgetRegistry(DEFAULT_WIDGET_GAP);

export function registerFloatingWidget(reg: FloatingWidgetRegistration): () => void {
  return floatingWidgetRegistry.register(reg);
}

export function unregisterFloatingWidget(id: string): void {
  floatingWidgetRegistry.unregister(id);
}

export function resolveFloatingWidgets(): void {
  floatingWidgetRegistry.resolveAll();
}

export function resolveFloatingWidgetDragEnd(
  id: string,
  droppedCoords: ViewportCoords,
  sizeOverride?: BoxSize
): { coords: ViewportCoords; edgePos: EdgePosition } {
  return floatingWidgetRegistry.resolveOnDragEnd(id, droppedCoords, sizeOverride);
}
