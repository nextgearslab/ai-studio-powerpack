import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import { STORAGE_KEYS } from '../../src/core/types';
import {
  applyClampedEdgePosition,
  computeClampedViewportCoords,
  parseStoredPosition,
  toEdgePosition,
  type EdgePosition,
} from '../../src/core/ui/position';
import { ShadowHostManager } from '../../src/core/ui/shadow-host';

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

describe('Edge-anchored floating UI positioning', () => {
  afterEach(() => {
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

  it('clamps to small viewports at render time without mutating saved EdgePosition', () => {
    const saved: EdgePosition = {
      anchorX: 'right',
      offsetX: 400,
      anchorY: 'bottom',
      offsetY: 320,
    };
    const snapshot = { ...saved };
    const elSize = { width: 240, height: 100 };

    // Very narrow & short viewport forces clamping to margin (8px)
    const clamped = computeClampedViewportCoords(saved, elSize, { width: 500, height: 350 }, 8);
    expect(clamped).toEqual({ left: 8, top: 8 });
    expect(saved).toEqual(snapshot);

    // Restoring full desktop viewport restores original offset cleanly
    const restored = computeClampedViewportCoords(saved, elSize, { width: 1920, height: 1080 }, 8);
    expect(restored).toEqual({
      left: 1920 - 240 - 400,
      top: 1080 - 100 - 320,
    });
  });

  it('migrates legacy { x, y } and { left, top } positions and resets out-of-bounds legacy data', () => {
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

    // Out-of-bounds legacy positions reset cleanly to null
    expect(parseStoredPosition({ left: 2400, top: 1300 }, elSize, viewport)).toBeNull();
    expect(parseStoredPosition({ x: -300, y: 50 }, elSize, viewport)).toBeNull();
    expect(parseStoredPosition({ x: Number.NaN, y: 10 }, elSize, viewport)).toBeNull();
    expect(parseStoredPosition(null, elSize, viewport)).toBeNull();
  });

  it('keeps ShadowHostManager launcher zoom-safe on resize without persisting or drifting', async () => {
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
    expect(toolbar).toBeTruthy();

    // Verify initial placement (fallback size 130x38 in jsdom)
    expect(toolbar?.style.left).toBe(`${2560 - 130 - 24}px`);
    expect(toolbar?.style.top).toBe(`${1440 - 38 - 24}px`);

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

    // Resetting returns to default bottom-right CSS anchor
    await host.resetLauncherPosition();
    expect(toolbar?.style.right).toBe('16px');
    expect(toolbar?.style.bottom).toBe('16px');
    expect(toolbar?.style.left).toBe('');
    expect(toolbar?.style.top).toBe('');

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
});
