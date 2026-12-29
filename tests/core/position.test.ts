import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import { STORAGE_KEYS } from '../../src/core/types';
import {
  DEFAULT_VIEWPORT_MARGIN,
  DEFAULT_WIDGET_GAP,
  FloatingWidgetRegistry,
  applyClampedEdgePosition,
  computeClampedViewportCoords,
  floatingWidgetRegistry,
  parseStoredPosition,
  rectsOverlap,
  resolveNonOverlappingPosition,
  toEdgePosition,
  type EdgePosition,
  type LayoutRect,
} from '../../src/core/ui/position';
import { ShadowHostManager } from '../../src/core/ui/shadow-host';
import { UsageMeterHud } from '../../src/plugins/usage-meter/hud';
import { createEmptyMeterState } from '../../src/plugins/usage-meter/pricing';

function createMemoryBackend(): StorageBackend & { setSpy: ReturnType<typeof vi.fn> } {
  const store = new Map<string, unknown>();
  const listeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
  >();

  const setSpy = vi.fn(async (items: Record<string, unknown>) => {
    const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
    for (const [k, v] of Object.entries(items)) {
      changes[k] = { oldValue: store.get(k), newValue: v };
      store.set(k, v);
    }
    for (const fn of listeners) fn(changes);
  });

  return {
    setSpy,
    async get(keys) {
      const out: Record<string, unknown> = {};
      if (keys === null) {
        for (const [k, v] of store.entries()) out[k] = v;
        return out;
      }
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        if (store.has(k)) out[k] = store.get(k);
      }
      return out;
    },
    set: setSpy,
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const k of list) {
        if (store.has(k)) {
          changes[k] = { oldValue: store.get(k), newValue: undefined };
          store.delete(k);
        }
      }
      for (const fn of listeners) fn(changes);
    },
    addChangeListener(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

function setWindowViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: height,
  });
}

function createPointerEvent(
  type: string,
  init: { clientX: number; clientY: number; button?: number; pointerId?: number }
): Event {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX,
    clientY: init.clientY,
    button: init.button ?? 0,
  });
  Object.defineProperty(ev, 'pointerId', {
    configurable: true,
    value: init.pointerId ?? 1,
  });
  return ev;
}

describe('Edge-anchored floating UI positioning', () => {
  afterEach(() => {
    floatingWidgetRegistry.clear();
    document.body.innerHTML = '';
    setWindowViewport(1024, 768);
  });

  it('computes nearest-edge anchors for all four viewport quadrants', () => {
    const viewport = { width: 1600, height: 900 };
    const size = { width: 200, height: 80 };

    expect(toEdgePosition({ left: 24, top: 30 }, size, viewport)).toEqual({
      anchorX: 'left',
      offsetX: 24,
      anchorY: 'top',
      offsetY: 30,
    });

    expect(toEdgePosition({ left: 1384, top: 20 }, size, viewport)).toEqual({
      anchorX: 'right',
      offsetX: 16,
      anchorY: 'top',
      offsetY: 20,
    });

    expect(toEdgePosition({ left: 40, top: 790 }, size, viewport)).toEqual({
      anchorX: 'left',
      offsetX: 40,
      anchorY: 'bottom',
      offsetY: 30,
    });

    expect(toEdgePosition({ left: 1384, top: 804 }, size, viewport)).toEqual({
      anchorX: 'right',
      offsetX: 16,
      anchorY: 'bottom',
      offsetY: 16,
    });
  });

  it('round-trips computeClampedViewportCoords -> toEdgePosition with 0px drift across 5 repeats for all 4 corners', () => {
    const viewport = { width: 1920, height: 1080 };
    const elSize = { width: 260, height: 112 };
    const margin = DEFAULT_VIEWPORT_MARGIN;

    const corners: EdgePosition[] = [
      { anchorX: 'left', offsetX: 20, anchorY: 'top', offsetY: 24 },
      { anchorX: 'right', offsetX: 16, anchorY: 'top', offsetY: 20 },
      { anchorX: 'left', offsetX: 18, anchorY: 'bottom', offsetY: 22 },
      { anchorX: 'right', offsetX: 16, anchorY: 'bottom', offsetY: 64 },
    ];

    for (const initial of corners) {
      const initialCoords = computeClampedViewportCoords(initial, elSize, viewport, margin);
      let currentPos: EdgePosition = initial;

      for (let i = 0; i < 5; i++) {
        const coords = computeClampedViewportCoords(currentPos, elSize, viewport, margin);
        expect(coords).toEqual(initialCoords);
        currentPos = toEdgePosition(coords, elSize, viewport, margin);
        expect(currentPos).toEqual(initial);
      }
    }
  });

  it('preserves exact bottom-right coordinates across 100% -> 175% zoom -> 100% zoom with zero drift', () => {
    const elSize = { width: 260, height: 110 };
    const desktop100 = { width: 2560, height: 1440 };
    const zoomed175 = { width: 1460, height: 820 };

    // Element placed 16px from right and 16px from bottom at 2560x1440
    const initialCoords = { left: 2560 - 260 - 16, top: 1440 - 110 - 16 };
    const savedPos = toEdgePosition(initialCoords, elSize, desktop100);
    expect(savedPos).toEqual({
      anchorX: 'right',
      offsetX: 16,
      anchorY: 'bottom',
      offsetY: 16,
    });

    // Freeze to assert pure render-time clamping never mutates savedPos
    Object.freeze(savedPos);

    const at100Before = computeClampedViewportCoords(savedPos, elSize, desktop100);
    expect(at100Before).toEqual(initialCoords);

    // Zoom in to 175%: stays glued 16px from bottom-right of the smaller viewport
    const at175 = computeClampedViewportCoords(savedPos, elSize, zoomed175);
    expect(at175).toEqual({
      left: 1460 - 260 - 16,
      top: 820 - 110 - 16,
    });

    // Zoom back out to 100%: returns to exact original coordinates with zero drift
    const at100After = computeClampedViewportCoords(savedPos, elSize, desktop100);
    expect(at100After).toEqual(initialCoords);
  });

  it('keeps a tall HUD fully inside viewport when offsetY is 0/negative or expanding from 36px to 110px', () => {
    const viewport = { width: 1440, height: 900 };
    const margin = DEFAULT_VIEWPORT_MARGIN;

    // 1. Bottom-anchored HUD with offsetY = 0 or negative must still stay strictly inside margin
    for (const badOffsetY of [0, -25, -150]) {
      const pos: EdgePosition = {
        anchorX: 'right',
        offsetX: 0,
        anchorY: 'bottom',
        offsetY: badOffsetY,
      };
      const coords = computeClampedViewportCoords(pos, { width: 260, height: 110 }, viewport, margin);
      expect(coords.left).toBeGreaterThanOrEqual(margin);
      expect(coords.left + 260).toBeLessThanOrEqual(viewport.width - margin);
      expect(coords.top).toBeGreaterThanOrEqual(margin);
      expect(coords.top + 110).toBeLessThanOrEqual(viewport.height - margin);
    }

    // 2. Expanding from minimized (36px) to expanded (110px) stays strictly inside viewport
    const bottomSaved: EdgePosition = {
      anchorX: 'right',
      offsetX: 16,
      anchorY: 'bottom',
      offsetY: 16,
    };
    const miniBottom = computeClampedViewportCoords(bottomSaved, { width: 156, height: 36 }, viewport, margin);
    const fullBottom = computeClampedViewportCoords(bottomSaved, { width: 260, height: 110 }, viewport, margin);
    expect(miniBottom.top + 36).toBe(viewport.height - 16);
    expect(fullBottom.top + 110).toBe(viewport.height - 16);
    expect(fullBottom.top + 110).toBeLessThanOrEqual(viewport.height - margin);

    // Even if top-anchored near the bottom while minimized, expanding to 110px clamps cleanly
    const topNearBottom: EdgePosition = {
      anchorX: 'right',
      offsetX: 16,
      anchorY: 'top',
      offsetY: viewport.height - 36 - 16,
    };
    const expandedFromTop = computeClampedViewportCoords(
      topNearBottom,
      { width: 260, height: 110 },
      viewport,
      margin
    );
    expect(expandedFromTop.top + 110).toBeLessThanOrEqual(viewport.height - margin);
  });

  it('clamps to small viewports at render time without mutating saved EdgePosition', () => {
    const saved: EdgePosition = {
      anchorX: 'right',
      offsetX: 400,
      anchorY: 'bottom',
      offsetY: 320,
    };
    const snapshot = { ...saved };
    const elSize = { width: 240, height: 100 };

    // Very narrow & short viewport forces clamping to margin (12px)
    const clamped = computeClampedViewportCoords(saved, elSize, { width: 500, height: 350 }, 12);
    expect(clamped).toEqual({ left: 12, top: 12 });
    expect(saved).toEqual(snapshot);

    // Restoring full desktop viewport restores original offset cleanly
    const restored = computeClampedViewportCoords(saved, elSize, { width: 1920, height: 1080 }, 12);
    expect(restored).toEqual({
      left: 1920 - 240 - 400,
      top: 1080 - 100 - 320,
    });
  });

  it('migrates legacy { x, y } and { left, top } positions and auto-heals out-of-bounds positions', () => {
    const elSize = { width: 140, height: 40 };
    const viewport = { width: 1440, height: 900 };

    expect(parseStoredPosition({ x: 1280, y: 840 }, elSize, viewport)).toEqual({
      anchorX: 'right',
      offsetX: 20,
      anchorY: 'bottom',
      offsetY: 20,
    });

    expect(parseStoredPosition({ left: 32, top: 48 }, elSize, viewport)).toEqual({
      anchorX: 'left',
      offsetX: 32,
      anchorY: 'top',
      offsetY: 48,
    });

    // Out-of-bounds legacy & corrupted EdgePositions reset cleanly to null
    expect(parseStoredPosition({ left: 2400, top: 1300 }, elSize, viewport)).toBeNull();
    expect(parseStoredPosition({ x: -300, y: 50 }, elSize, viewport)).toBeNull();
    expect(
      parseStoredPosition(
        { anchorX: 'right', offsetX: 16, anchorY: 'bottom', offsetY: -200 },
        elSize,
        viewport
      )
    ).toBeNull();
    expect(parseStoredPosition({ x: Number.NaN, y: 10 }, elSize, viewport)).toBeNull();
    expect(parseStoredPosition(null, elSize, viewport)).toBeNull();
  });

  it('clicking UsageMeterHud without dragging does NOT mutate hudPos or cause downward drift on re-render', () => {
    setWindowViewport(1920, 1080);
    const state = createEmptyMeterState();
    state.settings.hudPos = {
      anchorX: 'right',
      offsetX: 16,
      anchorY: 'bottom',
      offsetY: 16,
    };

    const mutateSpy = vi.fn(async (fn: (st: typeof state) => void) => {
      fn(state);
      return state;
    });
    const openDashboardSpy = vi.fn();

    const hud = new UsageMeterHud({
      getState: () => state,
      getDomModel: () => 'gemini-4-neon',
      getTabModel: () => 'gemini-4-neon',
      openDashboard: openDashboardSpy,
      mutateState: mutateSpy,
    });

    const el = hud.getElement();
    document.body.appendChild(el);

    // Simulate real browser layout: empty container has 2px border height, populated HUD is 260x112
    Object.defineProperty(el, 'offsetWidth', {
      configurable: true,
      get: () => (el.childElementCount > 0 ? 260 : 2),
    });
    Object.defineProperty(el, 'offsetHeight', {
      configurable: true,
      get: () => (el.childElementCount > 0 ? (state.settings.hudCollapsed ? 36 : 112) : 2),
    });

    hud.render();

    const expectedTop = 1080 - 112 - 16;
    const expectedLeft = 1920 - 260 - 16;
    expect(el.style.top).toBe(`${expectedTop}px`);
    expect(el.style.left).toBe(`${expectedLeft}px`);
    expect(el.style.bottom).toBe('auto');
    expect(el.style.right).toBe('auto');

    // Simulate plain click on HUD header (pointerdown + pointerup with <= 4px jitter)
    const head = el.querySelector<HTMLElement>('.asum-hud-head')!;
    expect(head).toBeTruthy();
    head.dispatchEvent(createPointerEvent('pointerdown', { clientX: 1700, clientY: 960 }));
    head.dispatchEvent(createPointerEvent('pointermove', { clientX: 1702, clientY: 961 }));
    head.dispatchEvent(createPointerEvent('pointerup', { clientX: 1702, clientY: 961 }));

    expect(mutateSpy).not.toHaveBeenCalled();
    expect(el.style.top).toBe(`${expectedTop}px`);
    expect(el.style.left).toBe(`${expectedLeft}px`);

    // Clicking HUD body opens dashboard and subsequent re-renders keep exact coordinates (no downward drop!)
    const body = el.querySelector<HTMLElement>('.asum-hud-body')!;
    body.click();
    expect(openDashboardSpy).toHaveBeenCalledWith('live');

    hud.render();
    hud.render();
    expect(el.style.top).toBe(`${expectedTop}px`);
    expect(el.style.left).toBe(`${expectedLeft}px`);
    expect(mutateSpy).not.toHaveBeenCalled();

    // Expanding from collapsed (36px) back to expanded (112px) keeps bottom strictly inside viewport
    state.settings.hudCollapsed = true;
    hud.render();
    expect(el.style.top).toBe(`${1080 - 36 - 16}px`);

    state.settings.hudCollapsed = false;
    hud.render();
    expect(el.style.top).toBe(`${expectedTop}px`);
    expect(Number.parseInt(el.style.top, 10) + 112).toBeLessThanOrEqual(
      1080 - DEFAULT_VIEWPORT_MARGIN
    );

    hud.dispose();
  });

  it('keeps ShadowHostManager launcher zoom-safe on resize and ignores plain clicks on drag handle', async () => {
    setWindowViewport(2560, 1440);
    const backend = createMemoryBackend();
    const savedPos: EdgePosition = {
      anchorX: 'right',
      offsetX: 24,
      anchorY: 'bottom',
      offsetY: 24,
    };
    await backend.set({ [STORAGE_KEYS.LAUNCHER_POS]: savedPos });
    backend.setSpy.mockClear();

    const storage = new StorageManager(backend);
    const host = new ShadowHostManager(storage);
    await host.mount();

    const shadow = document.getElementById('aispp-shadow-host')?.shadowRoot;
    const toolbar = shadow?.querySelector<HTMLDivElement>('.aispp-toolbar');
    const handle = shadow?.querySelector<HTMLElement>('.aispp-toolbar-drag');
    expect(toolbar).toBeTruthy();
    expect(handle).toBeTruthy();

    // Verify initial placement (fallback size 130x38 in jsdom)
    expect(toolbar?.style.left).toBe(`${2560 - 130 - 24}px`);
    expect(toolbar?.style.top).toBe(`${1440 - 38 - 24}px`);

    // Plain click on drag handle without moving past drag threshold must NOT save
    handle?.dispatchEvent(createPointerEvent('pointerdown', { clientX: 2410, clientY: 1390 }));
    handle?.dispatchEvent(createPointerEvent('pointerup', { clientX: 2411, clientY: 1391 }));
    expect(backend.setSpy).not.toHaveBeenCalled();

    // Simulate 175% zoom resize
    setWindowViewport(1460, 820);
    window.dispatchEvent(new Event('resize'));
    expect(toolbar?.style.left).toBe(`${1460 - 130 - 24}px`);
    expect(toolbar?.style.top).toBe(`${820 - 38 - 24}px`);

    // Simulate zooming back to 100%
    setWindowViewport(2560, 1440);
    window.dispatchEvent(new Event('resize'));
    expect(toolbar?.style.left).toBe(`${2560 - 130 - 24}px`);
    expect(toolbar?.style.top).toBe(`${1440 - 38 - 24}px`);

    // Resize must NEVER overwrite storage
    expect(backend.setSpy).not.toHaveBeenCalled();

    // Resetting returns to default bottom-right CSS anchor with opposing edges explicitly auto
    await host.resetLauncherPosition();
    expect(toolbar?.style.right).toBe('16px');
    expect(toolbar?.style.bottom).toBe('16px');
    expect(toolbar?.style.left).toBe('auto');
    expect(toolbar?.style.top).toBe('auto');

    // Helper applyClampedEdgePosition also sets inline styles consistently
    const probe = document.createElement('div');
    applyClampedEdgePosition(probe, savedPos, {
      fallbackSize: { width: 200, height: 60 },
      viewport: { width: 1000, height: 700 },
    });
    expect(probe.style.left).toBe('776px');
    expect(probe.style.top).toBe('616px');

    storage.dispose();
  });

  describe('Floating-widget collision avoidance', () => {
    it('rectsOverlap accurately enforces gap boundaries and ignores zero-sized rects', () => {
      const a: LayoutRect = { left: 100, top: 100, width: 120, height: 40 };
      const exactGapBelow: LayoutRect = { left: 100, top: 148, width: 120, height: 40 };
      const tooCloseBelow: LayoutRect = { left: 100, top: 147, width: 120, height: 40 };
      const zeroSized: LayoutRect = { left: 110, top: 110, width: 0, height: 0 };

      expect(rectsOverlap(a, exactGapBelow, DEFAULT_WIDGET_GAP)).toBe(false);
      expect(rectsOverlap(a, tooCloseBelow, DEFAULT_WIDGET_GAP)).toBe(true);
      expect(rectsOverlap(a, a, 0)).toBe(true);
      expect(rectsOverlap(a, zeroSized, DEFAULT_WIDGET_GAP)).toBe(false);
    });

    it('is a no-op when target is already collision-free inside viewport', () => {
      const viewport = { width: 1440, height: 900 };
      const obstacle: LayoutRect = { left: 1164, top: 772, width: 260, height: 112 };
      const target: LayoutRect = { left: 1294, top: 720, width: 130, height: 38 };

      const resolved = resolveNonOverlappingPosition(target, [obstacle], viewport);
      expect(resolved).toEqual({ left: 1294, top: 720 });
    });

    it('resolves 2-widget right-edge overlap by nudging cleanly above with >= 8px gap', () => {
      const viewport = { width: 1920, height: 1080 };
      const meter: LayoutRect = { left: 1644, top: 952, width: 260, height: 112 };
      const powerpack: LayoutRect = { left: 1774, top: 1026, width: 130, height: 38 };

      const resolved = resolveNonOverlappingPosition(powerpack, [meter], viewport, {
        margin: DEFAULT_VIEWPORT_MARGIN,
        gap: DEFAULT_WIDGET_GAP,
      });

      expect(resolved.left).toBe(1774);
      expect(resolved.top).toBe(meter.top - powerpack.height - DEFAULT_WIDGET_GAP);
      expect(
        rectsOverlap({ ...resolved, width: powerpack.width, height: powerpack.height }, meter, DEFAULT_WIDGET_GAP)
      ).toBe(false);
    });

    it('resolves a 3-widget vertical stack (Meter + Powerpack + Voice) with zero overlap', () => {
      const viewport = { width: 1920, height: 1080 };
      const meter: LayoutRect = { left: 1644, top: 952, width: 260, height: 112 };
      const powerpackCoords = resolveNonOverlappingPosition(
        { left: 1774, top: 1026, width: 130, height: 38 },
        [meter],
        viewport
      );
      const powerpack: LayoutRect = { ...powerpackCoords, width: 130, height: 38 };

      const voiceCoords = resolveNonOverlappingPosition(
        { left: 1782, top: 980, width: 122, height: 34 },
        [meter, powerpack],
        viewport
      );
      const voice: LayoutRect = { ...voiceCoords, width: 122, height: 34 };

      // Meter at bottom, Powerpack above Meter, Voice above Powerpack
      expect(powerpack.top + powerpack.height + DEFAULT_WIDGET_GAP).toBeLessThanOrEqual(meter.top);
      expect(voice.top + voice.height + DEFAULT_WIDGET_GAP).toBeLessThanOrEqual(powerpack.top);
      expect(rectsOverlap(meter, powerpack, DEFAULT_WIDGET_GAP)).toBe(false);
      expect(rectsOverlap(meter, voice, DEFAULT_WIDGET_GAP)).toBe(false);
      expect(rectsOverlap(powerpack, voice, DEFAULT_WIDGET_GAP)).toBe(false);
    });

    it('shifts horizontally within viewport bounds when top vertical space is exhausted', () => {
      const viewport = { width: 800, height: 210 };
      const meter: LayoutRect = { left: 524, top: 86, width: 260, height: 112 };
      const powerpack: LayoutRect = { left: 654, top: 40, width: 130, height: 38 };
      const voiceTarget: LayoutRect = { left: 662, top: 40, width: 122, height: 34 };

      const resolved = resolveNonOverlappingPosition(voiceTarget, [meter, powerpack], viewport, {
        margin: DEFAULT_VIEWPORT_MARGIN,
        gap: DEFAULT_WIDGET_GAP,
      });
      const voiceRect: LayoutRect = { ...resolved, width: voiceTarget.width, height: voiceTarget.height };

      expect(voiceRect.left).toBeGreaterThanOrEqual(DEFAULT_VIEWPORT_MARGIN);
      expect(voiceRect.top).toBeGreaterThanOrEqual(DEFAULT_VIEWPORT_MARGIN);
      expect(voiceRect.left + voiceRect.width).toBeLessThanOrEqual(viewport.width - DEFAULT_VIEWPORT_MARGIN);
      expect(voiceRect.top + voiceRect.height).toBeLessThanOrEqual(viewport.height - DEFAULT_VIEWPORT_MARGIN);
      expect(rectsOverlap(voiceRect, meter, DEFAULT_WIDGET_GAP)).toBe(false);
      expect(rectsOverlap(voiceRect, powerpack, DEFAULT_WIDGET_GAP)).toBe(false);
    });

    it('FloatingWidgetRegistry reacts to ResizeObserver expansion and prevents drag-end overlap', () => {
      setWindowViewport(1440, 900);

      // Stub ResizeObserver so we can trigger layout resize deterministically in jsdom
      const origRO = globalThis.ResizeObserver;
      const observers = new Map<Element, () => void>();
      class MockResizeObserver {
        private readonly cb: () => void;
        constructor(cb: ResizeObserverCallback) {
          this.cb = () => cb([], this as unknown as ResizeObserver);
        }
        observe(el: Element) {
          observers.set(el, this.cb);
        }
        unobserve(el: Element) {
          observers.delete(el);
        }
        disconnect() {
          for (const [k, v] of observers.entries()) {
            if (v === this.cb) observers.delete(k);
          }
        }
      }
      globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

      try {
        const registry = new FloatingWidgetRegistry(DEFAULT_WIDGET_GAP);

        let meterHeight = 36;
        const meterEl = document.createElement('div');
        Object.defineProperty(meterEl, 'offsetWidth', { configurable: true, get: () => 260 });
        Object.defineProperty(meterEl, 'offsetHeight', { configurable: true, get: () => meterHeight });

        const launcherEl = document.createElement('div');
        Object.defineProperty(launcherEl, 'offsetWidth', { configurable: true, get: () => 130 });
        Object.defineProperty(launcherEl, 'offsetHeight', { configurable: true, get: () => 38 });

        const voiceEl = document.createElement('div');
        Object.defineProperty(voiceEl, 'offsetWidth', { configurable: true, get: () => 122 });
        Object.defineProperty(voiceEl, 'offsetHeight', { configurable: true, get: () => 34 });

        document.body.append(meterEl, launcherEl, voiceEl);

        registry.register({
          id: 'meter',
          element: meterEl,
          priority: 10,
          fallbackSize: { width: 260, height: 36 },
          getDesiredPosition: () => ({ anchorX: 'right', offsetX: 16, anchorY: 'bottom', offsetY: 16 }),
        });

        registry.register({
          id: 'launcher',
          element: launcherEl,
          priority: 20,
          fallbackSize: { width: 130, height: 38 },
          getDesiredPosition: () => ({ anchorX: 'right', offsetX: 16, anchorY: 'bottom', offsetY: 16 }),
        });

        registry.register({
          id: 'voice',
          element: voiceEl,
          priority: 30,
          fallbackSize: { width: 122, height: 34 },
          getDesiredPosition: () => ({ anchorX: 'right', offsetX: 16, anchorY: 'bottom', offsetY: 64 }),
        });

        const initialLauncherTop = Number.parseInt(launcherEl.style.top, 10);
        const initialVoiceTop = Number.parseInt(voiceEl.style.top, 10);
        expect(initialLauncherTop).toBe(900 - 16 - 36 - DEFAULT_WIDGET_GAP - 38);
        expect(initialVoiceTop + 34 + DEFAULT_WIDGET_GAP).toBeLessThanOrEqual(initialLauncherTop);

        // Expand Meter from 36px -> 112px and fire ResizeObserver callback
        meterHeight = 112;
        observers.get(meterEl)?.();

        const expandedMeterTop = 900 - 16 - 112;
        const nudgedLauncherTop = Number.parseInt(launcherEl.style.top, 10);
        const nudgedVoiceTop = Number.parseInt(voiceEl.style.top, 10);
        expect(nudgedLauncherTop + 38 + DEFAULT_WIDGET_GAP).toBeLessThanOrEqual(expandedMeterTop);
        expect(nudgedVoiceTop + 34 + DEFAULT_WIDGET_GAP).toBeLessThanOrEqual(nudgedLauncherTop);

        // Dragging Voice directly on top of Meter resolves cleanly outside Meter's bounds
        const dragResolved = registry.resolveOnDragEnd(
          'voice',
          { left: 1440 - 16 - 122, top: expandedMeterTop + 10 },
          { width: 122, height: 34 }
        );
        const meterRect: LayoutRect = {
          left: 1440 - 16 - 260,
          top: expandedMeterTop,
          width: 260,
          height: 112,
        };
        const launcherRect: LayoutRect = {
          left: Number.parseInt(launcherEl.style.left, 10),
          top: nudgedLauncherTop,
          width: 130,
          height: 38,
        };
        expect(
          rectsOverlap({ ...dragResolved.coords, width: 122, height: 34 }, meterRect, DEFAULT_WIDGET_GAP)
        ).toBe(false);
        expect(
          rectsOverlap({ ...dragResolved.coords, width: 122, height: 34 }, launcherRect, DEFAULT_WIDGET_GAP)
        ).toBe(false);

        registry.clear();
      } finally {
        globalThis.ResizeObserver = origRO;
      }
    });
  });
});
