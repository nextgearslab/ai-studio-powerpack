import { clearChildren, h } from '../../core/ui/dom';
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
}

export class UsageMeterHud {
  private readonly cb: HudCallbacks;
  private root: HTMLDivElement | null = null;

  constructor(cb: HudCallbacks) {
    this.cb = cb;
  }

  getElement(): HTMLDivElement {
    if (!this.root) {
      this.root = h('div', { className: 'asum-hud' });
      this.attachDrag(this.root);
      this.applySavedPosition();
    }
    return this.root;
  }

  applySavedPosition(): void {
    if (!this.root) return;
    const pos = this.cb.getState().settings.hudPos;
    if (pos) {
      this.root.style.right = 'auto';
      this.root.style.bottom = 'auto';
      this.root.style.left = `${Math.max(4, Math.min(pos.left, window.innerWidth - 120))}px`;
      this.root.style.top = `${Math.max(4, Math.min(pos.top, window.innerHeight - 60))}px`;
    } else {
      this.root.style.left = '';
      this.root.style.top = '';
      this.root.style.right = '16px';
      this.root.style.bottom = '16px';
    }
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
      const nx = Math.max(
        4,
        Math.min(window.innerWidth - target.offsetWidth - 4, origLeft + (e.clientX - startX))
      );
      const ny = Math.max(
        4,
        Math.min(window.innerHeight - target.offsetHeight - 4, origTop + (e.clientY - startY))
      );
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
      void this.cb.mutateState((st) => {
        st.settings.hudPos = { left: Math.round(rect.left), top: Math.round(rect.top) };
      });
    };

    target.addEventListener('pointerup', endDrag);
    target.addEventListener('pointercancel', endDrag);
  }
}
