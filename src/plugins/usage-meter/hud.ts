import type { DisposableTracker } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import {
  DEFAULT_VIEWPORT_MARGIN,
  DRAG_THRESHOLD_PX,
  applyClampedEdgePosition,
  applyDefaultEdgePosition,
  getViewportSize,
  hasMeasuredLayout,
  listenViewportResize,
  measureBoxSize,
  observeElementResize,
  parseStoredPosition,
  registerFloatingWidget,
  resolveFloatingWidgetDragEnd,
  resolveFloatingWidgets,
  type EdgePosition,
} from '../../core/ui/position';
import {
  computeAnalytics,
  computeModelMeterDisplay,
  computeModelQuotaStateForDay,
  formatResumedHudSubtitle,
  newBucket,
  resolveCapForModel,
} from './analytics';
import { normalizeModel } from './pricing';
import { fmtM } from './timezone';
import type { ModelLockStatus, UsageMeterState } from './types';

export type DashboardTab = 'live' | 'caps' | 'history' | 'tools' | 'settings';

const HUD_WIDGET_ID = 'usage-meter-hud';
const HUD_WIDGET_PRIORITY = 10;
const HUD_FALLBACK_SIZE = { width: 260, height: 112 } as const;
const HUD_COLLAPSED_FALLBACK_SIZE = { width: 156, height: 34 } as const;
const DEFAULT_HUD_POS: EdgePosition = {
  anchorX: 'right',
  offsetX: 16,
  anchorY: 'bottom',
  offsetY: 16,
};

export function statusColorsForPct(
  pct: number,
  lockStatus: ModelLockStatus | boolean
): { dot: string; fill: string } {
  const status: ModelLockStatus =
    typeof lockStatus === 'boolean' ? (lockStatus ? 'locked' : 'ok') : lockStatus;
  if (status === 'locked') return { dot: 'asum-dot-crit', fill: 'asum-fill-crit' };
  if (status === 'resumed') return { dot: 'asum-dot-warn', fill: 'asum-fill-warn' };
  if (pct >= 90) return { dot: 'asum-dot-crit', fill: 'asum-fill-crit' };
  if (pct >= 70) return { dot: 'asum-dot-warn', fill: 'asum-fill-warn' };
  return { dot: 'asum-dot-ok', fill: 'asum-fill-ok' };
}

export interface HudCallbacks {
  getState: () => UsageMeterState;
  getDomModel: () => string;
  getTabModel: () => string;
  openDashboard: (tab: DashboardTab) => void;
  mutateState: (fn: (st: UsageMeterState) => void) => Promise<UsageMeterState>;
  timers?: DisposableTracker;
}

export class UsageMeterHud {
  private readonly cb: HudCallbacks;
  private root: HTMLDivElement | null = null;
  private unbindResize: (() => void) | null = null;
  private unbindElementResize: (() => void) | null = null;
  private unregisterCollisionWidget: (() => void) | null = null;
  private pendingRafId: number | null = null;
  private isDragging = false;
  private lastRawPosKey: string | null = null;
  private cachedEdgePos: EdgePosition | null = null;

  constructor(cb: HudCallbacks) {
    this.cb = cb;
  }

  getElement(): HTMLDivElement {
    if (!this.root) {
      this.root = h('div', { className: 'asum-hud' });
      this.attachDrag(this.root);
      this.bindResize();
      this.unbindElementResize = observeElementResize(this.root, () => {
        if (!this.isDragging) {
          this.applySavedPosition();
        }
      });
      this.unregisterCollisionWidget = registerFloatingWidget({
        id: HUD_WIDGET_ID,
        element: this.root,
        priority: HUD_WIDGET_PRIORITY,
        fallbackSize: HUD_FALLBACK_SIZE,
        getDesiredPosition: () => {
          const settings = this.cb.getState().settings;
          const fallbackSize = settings.hudCollapsed
            ? HUD_COLLAPSED_FALLBACK_SIZE
            : HUD_FALLBACK_SIZE;
          return this.resolveEdgePosition(settings.hudPos, fallbackSize) ?? DEFAULT_HUD_POS;
        },
        isActive: () => !this.isDragging,
        applyDesired: () => this.applySavedOwnPosition(),
      });
      this.applySavedPosition();
    }
    return this.root;
  }

  dispose(): void {
    if (this.pendingRafId !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(this.pendingRafId);
      this.pendingRafId = null;
    }
    this.unregisterCollisionWidget?.();
    this.unregisterCollisionWidget = null;
    this.unbindResize?.();
    this.unbindResize = null;
    this.unbindElementResize?.();
    this.unbindElementResize = null;
    this.isDragging = false;
    this.lastRawPosKey = null;
    this.cachedEdgePos = null;
    this.root = null;
  }

  private applySavedOwnPosition(): void {
    if (!this.root) return;
    const settings = this.cb.getState().settings;
    const fallbackSize = settings.hudCollapsed
      ? HUD_COLLAPSED_FALLBACK_SIZE
      : HUD_FALLBACK_SIZE;
    const edgePos = this.resolveEdgePosition(settings.hudPos, fallbackSize);

    if (!edgePos) {
      applyDefaultEdgePosition(this.root, DEFAULT_HUD_POS, {
        fallbackSize,
        margin: DEFAULT_VIEWPORT_MARGIN,
      });
    } else {
      // Render-time clamping only: NEVER mutate or persist hudPos on resize/zoom/render.
      applyClampedEdgePosition(this.root, edgePos, {
        fallbackSize,
        margin: DEFAULT_VIEWPORT_MARGIN,
      });
    }
  }

  applySavedPosition(): void {
    if (!this.root) return;
    this.applySavedOwnPosition();
    resolveFloatingWidgets();

    // If layout has not painted real dimensions yet (0x0 or unmounted), re-clamp on next frame.
    if (!hasMeasuredLayout(this.root)) {
      this.schedulePostLayoutClamp();
    }
  }

  private schedulePostLayoutClamp(): void {
    if (this.pendingRafId !== null) return;
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;
    this.pendingRafId = window.requestAnimationFrame(() => {
      this.pendingRafId = null;
      if (!this.root || this.isDragging) return;
      if (hasMeasuredLayout(this.root)) {
        this.applySavedPosition();
      }
    });
  }

  private bindResize(): void {
    if (this.unbindResize) return;
    this.unbindResize = listenViewportResize(() => {
      this.applySavedPosition();
    }, this.cb.timers);
  }

  private resolveEdgePosition(
    rawPos: unknown,
    fallbackSize: { width: number; height: number }
  ): EdgePosition | null {
    if (!rawPos) {
      this.lastRawPosKey = null;
      this.cachedEdgePos = null;
      return null;
    }

    let key: string;
    try {
      key = JSON.stringify(rawPos);
    } catch {
      key = String(rawPos);
    }

    if (key === this.lastRawPosKey) {
      return this.cachedEdgePos;
    }

    const size = this.root ? measureBoxSize(this.root, fallbackSize) : fallbackSize;
    const parsed = parseStoredPosition(rawPos, size, getViewportSize(), DEFAULT_VIEWPORT_MARGIN);
    this.lastRawPosKey = key;
    this.cachedEdgePos = parsed;
    return parsed;
  }

  render(): void {
    const hudNode = this.getElement();
    const state = this.cb.getState();
    const an = computeAnalytics(state);
    const settings = state.settings;
    const domModel = normalizeModel(this.cb.getDomModel());
    const tabModel = normalizeModel(this.cb.getTabModel());
    const displayModel = domModel !== 'unknown' ? domModel : tabModel;

    const bucket = an.todayByModel[displayModel] || newBucket();
    const cap = resolveCapForModel(state, settings.plan, displayModel, an.reset.isWeekend);
    const useW5 = settings.primaryMetric === 'w5';
    const quotaState =
      an.todayQuotaStateByModel[displayModel] ??
      computeModelQuotaStateForDay(state, displayModel, an.today);
    const lockStatus = quotaState.status;
    const isLocked = lockStatus === 'locked';
    const isResumed = lockStatus === 'resumed';
    const meter = computeModelMeterDisplay(bucket, cap, settings.primaryMetric, lockStatus);
    const colors = statusColorsForPct(meter.displayPct, lockStatus);

    clearChildren(hudNode);
    hudNode.className = settings.hudCollapsed ? 'asum-hud asum-collapsed' : 'asum-hud';

    if (settings.hudCollapsed) {
      const mini = h(
        'div',
        {
          className: 'asum-flex',
          style: { cursor: 'pointer', gap: '7px' },
          onClick: () => this.cb.openDashboard('live'),
        },
        h('span', { className: `asum-dot ${colors.dot}` }),
        h(
          'span',
          {
            className: 'asum-mono',
            style: isLocked
              ? { fontWeight: '600', color: '#f28b82' }
              : isResumed
                ? { fontWeight: '600', color: '#fdd663' }
                : { fontWeight: '600' },
          },
          isLocked ? 'LOCKED' : isResumed ? 'RESUMED' : `${meter.displayPct.toFixed(0)}%`
        ),
        h('span', { className: 'asum-muted' }, fmtM(an.todayCombined.rawTok)),
        h(
          'button',
          {
            type: 'button',
            className: 'asum-icon-btn',
            title: 'Expand',
            onClick: (e: Event) => {
              e.stopPropagation();
              void this.cb.mutateState((st) => {
                st.settings.hudCollapsed = false;
              });
            },
          },
          '⤢'
        )
      );
      hudNode.appendChild(mini);
      this.applySavedPosition();
      return;
    }

    const head = h(
      'div',
      { className: 'asum-hud-head' },
      h(
        'div',
        { className: 'asum-hud-title' },
        h('span', { className: `asum-dot ${colors.dot}` }),
        h('span', {}, 'AI Studio Meter'),
        h('span', { className: 'asum-badge' }, settings.plan)
      ),
      h(
        'div',
        { className: 'asum-flex', style: { gap: '2px' } },
        h(
          'button',
          {
            type: 'button',
            className: 'asum-icon-btn',
            title: 'Open Dashboard',
            onClick: () => this.cb.openDashboard('live'),
          },
          '📊'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'asum-icon-btn',
            title: 'Minimize',
            onClick: () => {
              void this.cb.mutateState((st) => {
                st.settings.hudCollapsed = true;
              });
            },
          },
          '–'
        )
      )
    );

    const body = h(
      'div',
      { className: 'asum-hud-body', onClick: () => this.cb.openDashboard('live') },
      h(
        'div',
        { className: 'asum-hud-row' },
        h(
          'span',
          {
            style: {
              fontWeight: '500',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              maxWidth: '170px',
            },
          },
          (isLocked ? '🔒 ' : isResumed ? '⚡ ' : '') +
            (displayModel === 'unknown' ? 'Waiting for turn…' : displayModel)
        ),
        isResumed
          ? h('span', { className: 'asum-badge asum-badge-amber asum-mono' }, 'RESUMED')
          : h(
              'span',
              {
                className: 'asum-mono',
                style: isLocked ? { fontWeight: '600', color: '#f28b82' } : { fontWeight: '600' },
              },
              isLocked ? '100% · LOCKED' : `${meter.displayPct.toFixed(1)}%`
            )
      ),
      h(
        'div',
        { className: 'asum-bar-track' },
        h('div', {
          className: `asum-bar-fill ${colors.fill}`,
          style: { width: `${meter.barWidthPct}%` },
        })
      ),
      h(
        'div',
        { className: 'asum-hud-row asum-muted asum-mono', style: { marginBottom: '2px' } },
        h(
          'span',
          {},
          isLocked
            ? `Locked at ${fmtM(meter.used)} ${useW5 ? '5x' : 'raw'} • 0 left`
            : isResumed
              ? formatResumedHudSubtitle(quotaState)
              : `${fmtM(meter.used)} / ${fmtM(meter.limit)} ${useW5 ? '5x' : 'raw'}`
        ),
        h('span', {}, `${bucket.turns} turns`)
      ),
      h(
        'div',
        { className: 'asum-hud-row asum-muted', style: { marginBottom: '0' } },
        h('span', {}, `All models: ${fmtM(an.todayCombined.rawTok)}`),
        h('span', { className: 'asum-mono' }, `Reset ${an.reset.text}`)
      )
    );

    hudNode.append(head, body);
    this.applySavedPosition();
  }

  private attachDrag(target: HTMLDivElement): void {
    let pointerActive = false;
    let hasDragged = false;
    let pointerId = -1;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    target.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const elTarget = e.target as HTMLElement | null;
      const head = elTarget?.closest('.asum-hud-head');
      if (!head || elTarget?.closest('button')) return;
      pointerActive = true;
      hasDragged = false;
      pointerId = e.pointerId;
      const rect = target.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      e.preventDefault();
    });

    target.addEventListener('pointermove', (e) => {
      if (!pointerActive || e.pointerId !== pointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      if (!hasDragged) {
        if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
        hasDragged = true;
        this.isDragging = true;
        target.style.right = 'auto';
        target.style.bottom = 'auto';
        target.style.left = `${Math.round(origLeft)}px`;
        target.style.top = `${Math.round(origTop)}px`;
        try {
          target.setPointerCapture(pointerId);
        } catch {}
      }

      const viewport = getViewportSize();
      const fallbackSize = this.cb.getState().settings.hudCollapsed
        ? HUD_COLLAPSED_FALLBACK_SIZE
        : HUD_FALLBACK_SIZE;
      const size = measureBoxSize(target, fallbackSize);
      const maxLeft = Math.max(DEFAULT_VIEWPORT_MARGIN, viewport.width - size.width - DEFAULT_VIEWPORT_MARGIN);
      const maxTop = Math.max(DEFAULT_VIEWPORT_MARGIN, viewport.height - size.height - DEFAULT_VIEWPORT_MARGIN);
      const nx = Math.max(DEFAULT_VIEWPORT_MARGIN, Math.min(maxLeft, origLeft + dx));
      const ny = Math.max(DEFAULT_VIEWPORT_MARGIN, Math.min(maxTop, origTop + dy));
      target.style.left = `${Math.round(nx)}px`;
      target.style.top = `${Math.round(ny)}px`;
    });

    const finishDrag = (e: PointerEvent, canceled: boolean) => {
      if (!pointerActive || e.pointerId !== pointerId) return;
      const didDrag = hasDragged;
      pointerActive = false;
      hasDragged = false;
      this.isDragging = false;
      if (didDrag) {
        try {
          target.releasePointerCapture(pointerId);
        } catch {}
      }
      pointerId = -1;

      // Plain click (no drag beyond threshold): NEVER mutate or persist hudPos.
      if (!didDrag) return;

      if (canceled) {
        this.applySavedPosition();
        return;
      }

      const rect = target.getBoundingClientRect();
      const fallbackSize = this.cb.getState().settings.hudCollapsed
        ? HUD_COLLAPSED_FALLBACK_SIZE
        : HUD_FALLBACK_SIZE;
      const size = measureBoxSize(target, {
        width: rect.width >= 16 ? Math.round(rect.width) : fallbackSize.width,
        height: rect.height >= 16 ? Math.round(rect.height) : fallbackSize.height,
      });
      const { edgePos } = resolveFloatingWidgetDragEnd(
        HUD_WIDGET_ID,
        { left: rect.left, top: rect.top },
        size
      );
      this.lastRawPosKey = JSON.stringify(edgePos);
      this.cachedEdgePos = edgePos;
      applyClampedEdgePosition(target, edgePos, {
        fallbackSize: size,
        margin: DEFAULT_VIEWPORT_MARGIN,
      });
      resolveFloatingWidgets();
      void this.cb.mutateState((st) => {
        st.settings.hudPos = edgePos;
      });
    };

    target.addEventListener('pointerup', (e) => finishDrag(e, false));
    target.addEventListener('pointercancel', (e) => finishDrag(e, true));
  }
}
