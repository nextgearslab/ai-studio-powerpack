import type { DisposableTracker } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import {
  applyClampedEdgePosition,
  applyDefaultEdgePosition,
  getViewportSize,
  listenViewportResize,
  measureBoxSize,
  parseStoredPosition,
  toEdgePosition,
  type EdgePosition,
} from '../../core/ui/position';
import {
  computeAnalytics,
  computeModelMeterDisplay,
  newBucket,
  resolveCapForModel,
} from './analytics';
import { normalizeModel } from './pricing';
import { fmtM } from './timezone';
import type { UsageMeterState } from './types';

export type DashboardTab = 'live' | 'caps' | 'history' | 'tools' | 'settings';

const HUD_FALLBACK_SIZE = { width: 260, height: 112 } as const;
const HUD_COLLAPSED_FALLBACK_SIZE = { width: 156, height: 34 } as const;
const DEFAULT_HUD_POS: EdgePosition = {
  anchorX: 'right',
  offsetX: 16,
  anchorY: 'bottom',
  offsetY: 64,
};

export function statusColorsForPct(
  pct: number,
  isLocked: boolean
): { dot: string; fill: string } {
  if (isLocked || pct >= 90) return { dot: 'asum-dot-crit', fill: 'asum-fill-crit' };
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
  private lastRawPosRef: unknown = undefined;
  private cachedEdgePos: EdgePosition | null = null;

  constructor(cb: HudCallbacks) {
    this.cb = cb;
  }

  getElement(): HTMLDivElement {
    if (!this.root) {
      this.root = h('div', { className: 'asum-hud' });
      this.attachDrag(this.root);
      this.applySavedPosition();
      this.bindResize();
    }
    return this.root;
  }

  dispose(): void {
    this.unbindResize?.();
    this.unbindResize = null;
    this.lastRawPosRef = undefined;
    this.cachedEdgePos = null;
    this.root = null;
  }

  applySavedPosition(): void {
    if (!this.root) return;
    const settings = this.cb.getState().settings;
    const fallbackSize = settings.hudCollapsed
      ? HUD_COLLAPSED_FALLBACK_SIZE
      : HUD_FALLBACK_SIZE;
    const edgePos = this.resolveEdgePosition(settings.hudPos, fallbackSize);

    if (!edgePos) {
      applyDefaultEdgePosition(this.root, DEFAULT_HUD_POS, {
        fallbackSize,
      });
      return;
    }

    // Render-time clamping only: NEVER mutate or persist hudPos on resize/zoom.
    applyClampedEdgePosition(this.root, edgePos, {
      fallbackSize,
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
      this.lastRawPosRef = null;
      this.cachedEdgePos = null;
      return null;
    }

    if (rawPos === this.lastRawPosRef) {
      return this.cachedEdgePos;
    }

    const size = this.root ? measureBoxSize(this.root, fallbackSize) : fallbackSize;
    const parsed = parseStoredPosition(rawPos, size, getViewportSize());
    this.lastRawPosRef = rawPos;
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
    const isLocked = an.lockedToday.has(displayModel);
    const meter = computeModelMeterDisplay(bucket, cap, settings.primaryMetric, isLocked);
    const colors = statusColorsForPct(meter.displayPct, isLocked);

    clearChildren(hudNode);
    hudNode.className = settings.hudCollapsed ? 'asum-hud asum-collapsed' : 'asum-hud';
    this.applySavedPosition();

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
            style: isLocked ? { fontWeight: '600', color: '#f28b82' } : { fontWeight: '600' },
          },
          isLocked ? 'LOCKED' : `${meter.displayPct.toFixed(0)}%`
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
          (isLocked ? '🔒 ' : '') +
            (displayModel === 'unknown' ? 'Waiting for turn…' : displayModel)
        ),
        h(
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
  }

  private attachDrag(target: HTMLDivElement): void {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    target.addEventListener('pointerdown', (e) => {
      const elTarget = e.target as HTMLElement | null;
      const head = elTarget?.closest('.asum-hud-head');
      if (!head || elTarget?.closest('button')) return;
      dragging = true;
      const rect = target.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      target.style.right = 'auto';
      target.style.bottom = 'auto';
      target.style.left = `${origLeft}px`;
      target.style.top = `${origTop}px`;
      try {
        target.setPointerCapture(e.pointerId);
      } catch {}
      e.preventDefault();
    });

    target.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const viewport = getViewportSize();
      const size = measureBoxSize(target, HUD_FALLBACK_SIZE);
      const maxLeft = Math.max(8, viewport.width - size.width - 8);
      const maxTop = Math.max(8, viewport.height - size.height - 8);
      const nx = Math.max(8, Math.min(maxLeft, origLeft + (e.clientX - startX)));
      const ny = Math.max(8, Math.min(maxTop, origTop + (e.clientY - startY)));
      target.style.left = `${Math.round(nx)}px`;
      target.style.top = `${Math.round(ny)}px`;
    });

    const endDrag = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      try {
        target.releasePointerCapture(e.pointerId);
      } catch {}
      const rect = target.getBoundingClientRect();
      const fallbackSize = this.cb.getState().settings.hudCollapsed
        ? HUD_COLLAPSED_FALLBACK_SIZE
        : HUD_FALLBACK_SIZE;
      const size = {
        width: rect.width || target.offsetWidth || fallbackSize.width,
        height: rect.height || target.offsetHeight || fallbackSize.height,
      };
      const edgePos = toEdgePosition(
        { left: rect.left, top: rect.top },
        size,
        getViewportSize()
      );
      this.lastRawPosRef = edgePos;
      this.cachedEdgePos = edgePos;
      applyClampedEdgePosition(target, edgePos, { fallbackSize: size });
      void this.cb.mutateState((st) => {
        st.settings.hudPos = edgePos;
      });
    };

    target.addEventListener('pointerup', endDrag);
    target.addEventListener('pointercancel', endDrag);
  }
}
