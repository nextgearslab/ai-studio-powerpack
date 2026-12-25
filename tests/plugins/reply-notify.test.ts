import { afterEach, describe, expect, it, vi } from 'vitest';
import { aistudioAdapter } from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, ShadowUiHost } from '../../src/core/types';
import { disposeAudioContext, playNotificationChime } from '../../src/plugins/reply-notify/audio';
import {
  DEFAULT_REPLY_NOTIFY_SETTINGS,
  DONE_TITLE_PREFIX,
  ERROR_TITLE_PREFIX,
  ReplyNotifyStateMachine,
  formatAlertTitle,
  shouldNotify,
  stripAlertPrefix,
} from '../../src/plugins/reply-notify/logic';
import { plugin as replyNotifyPlugin } from '../../src/plugins/reply-notify';

function createMemoryBackend(): StorageBackend {
  const store = new Map<string, unknown>();
  const listeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
  >();

  return {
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
    async set(items) {
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: store.get(k), newValue: v };
        store.set(k, v);
      }
      for (const fn of listeners) fn(changes);
    },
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

function createMockUi(): ShadowUiHost {
  return {
    toast: vi.fn(),
    mountFloatingPanel: vi.fn(),
    unmountFloatingPanel: vi.fn(),
    registerToolbarButton: vi.fn(),
    unregisterToolbarButton: vi.fn(),
    registerQuickAction: vi.fn(),
    unregisterQuickAction: vi.fn(),
    setPillBadge: vi.fn(),
    mountDialog: vi.fn(),
    unmountDialog: vi.fn(),
    addStyleSheet: vi.fn(),
    removeStyleSheet: vi.fn(),
    openSettingsDrawer: vi.fn(),
    closeSettingsDrawer: vi.fn(),
    resetLauncherPosition: vi.fn(async () => {}),
    isOwnNode: () => false,
  };
}

const mockBridge: MainBridgeClient = {
  setFlag: vi.fn(),
  setFlags: vi.fn(),
  requestStats: vi.fn(),
};

describe('reply-notify pure logic', () => {
  it('enforces background vs focused gating and minGenerationSeconds threshold', () => {
    expect(
      shouldNotify({
        isBackground: false,
        elapsedMs: 10_000,
        settings: { onlyWhenBackground: true, minGenerationSeconds: 3 },
      })
    ).toBe(false);

    expect(
      shouldNotify({
        isBackground: false,
        elapsedMs: 10_000,
        settings: { onlyWhenBackground: false, minGenerationSeconds: 3 },
      })
    ).toBe(true);

    expect(
      shouldNotify({
        isBackground: true,
        elapsedMs: 2_999,
        settings: { onlyWhenBackground: true, minGenerationSeconds: 3 },
      })
    ).toBe(false);

    expect(
      shouldNotify({
        isBackground: true,
        elapsedMs: 3_000,
        settings: { onlyWhenBackground: true, minGenerationSeconds: 3 },
      })
    ).toBe(true);

    expect(
      shouldNotify({
        isBackground: true,
        elapsedMs: 8_000,
        settings: {
          onlyWhenBackground: true,
          minGenerationSeconds: 0,
          playSound: false,
          flashTabTitle: false,
        },
      })
    ).toBe(false);
  });

  it('prefixes titles idempotently and strips cleanly even if the page renamed the chat', () => {
    const once = formatAlertTitle('My Chat | Google AI Studio', 'done');
    expect(once).toBe(`${DONE_TITLE_PREFIX}My Chat | Google AI Studio`);

    // Calling formatAlertTitle twice never double-prefixes
    expect(formatAlertTitle(once, 'done')).toBe(once);

    // Switching from done to error replaces prefix cleanly
    const errTitle = formatAlertTitle(once, 'error');
    expect(errTitle).toBe(`${ERROR_TITLE_PREFIX}My Chat | Google AI Studio`);

    // stripAlertPrefix preserves updated title text
    expect(stripAlertPrefix(`${DONE_TITLE_PREFIX}Renamed Chat | Google AI Studio`)).toBe(
      'Renamed Chat | Google AI Studio'
    );
  });

  it('tracks generation lifecycle, routes done vs error, and restores dynamically renamed titles', () => {
    const sm = new ReplyNotifyStateMachine();

    sm.onGenerationStart(1000);
    const doneOutcome = sm.onGenerationComplete({
      now: 6000,
      kind: 'done',
      isBackground: true,
      currentTitle: 'Draft Prompt | Google AI Studio',
      settings: DEFAULT_REPLY_NOTIFY_SETTINGS,
    });

    expect(doneOutcome.shouldAlert).toBe(true);
    expect(doneOutcome.kind).toBe('done');
    expect(doneOutcome.playSound).toBe(true);
    expect(doneOutcome.nextTitle).toBe(`${DONE_TITLE_PREFIX}Draft Prompt | Google AI Studio`);

    // Duplicate completion without a new start must not double-alert
    const dupOutcome = sm.onGenerationComplete({
      now: 6500,
      kind: 'done',
      isBackground: true,
      currentTitle: doneOutcome.nextTitle ?? '',
      settings: DEFAULT_REPLY_NOTIFY_SETTINGS,
    });
    expect(dupOutcome.shouldAlert).toBe(false);

    // Restore preserves new chat name if AI Studio renamed the title while away
    const restored = sm.restoreTitle(`${DONE_TITLE_PREFIX}Auto-Named Chat | Google AI Studio`);
    expect(restored).toBe('Auto-Named Chat | Google AI Studio');
    expect(sm.restoreTitle(restored ?? '')).toBeNull();

    // Error completion routes to error prefix
    sm.onGenerationStart(10_000);
    const errOutcome = sm.onGenerationComplete({
      now: 14_000,
      kind: 'error',
      isBackground: true,
      currentTitle: 'Auto-Named Chat | Google AI Studio',
      settings: DEFAULT_REPLY_NOTIFY_SETTINGS,
    });
    expect(errOutcome.shouldAlert).toBe(true);
    expect(errOutcome.kind).toBe('error');
    expect(errOutcome.nextTitle).toBe(`${ERROR_TITLE_PREFIX}Auto-Named Chat | Google AI Studio`);
  });
});

describe('reply-notify Web Audio synthesizer', () => {
  const origAudioContext = globalThis.AudioContext;

  afterEach(() => {
    disposeAudioContext();
    if (origAudioContext === undefined) {
      delete (globalThis as { AudioContext?: unknown }).AudioContext;
    } else {
      globalThis.AudioContext = origAudioContext;
    }
  });

  it('gracefully no-ops when AudioContext is unavailable or volume is 0', () => {
    delete (globalThis as { AudioContext?: unknown }).AudioContext;
    expect(playNotificationChime('done', 35)).toBe(false);
    expect(playNotificationChime('done', 0)).toBe(false);
  });

  it('schedules synthesized two-note chimes when AudioContext is available', () => {
    const startMock = vi.fn();
    const stopMock = vi.fn();
    const resumeMock = vi.fn(async () => {});
    const closeMock = vi.fn(async () => {});

    class FakeAudioContext {
      state = 'suspended';
      currentTime = 1.0;
      destination = {};
      resume = resumeMock;
      close = closeMock;
      createOscillator() {
        return {
          type: 'sine',
          frequency: { setValueAtTime: vi.fn() },
          connect: vi.fn(),
          start: startMock,
          stop: stopMock,
        };
      }
      createGain() {
        return {
          gain: {
            setValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
          },
          connect: vi.fn(),
        };
      }
    }

    globalThis.AudioContext = FakeAudioContext as unknown as typeof AudioContext;

    expect(playNotificationChime('done', 40)).toBe(true);
    expect(resumeMock).toHaveBeenCalledTimes(1);
    expect(startMock).toHaveBeenCalledTimes(2);
    expect(stopMock).toHaveBeenCalledTimes(2);

    expect(playNotificationChime('error', 40)).toBe(true);
    expect(startMock).toHaveBeenCalledTimes(4);
  });
});

describe('reply-notify plugin integration', () => {
  const originalTitle = document.title;

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    disposeAudioContext();
    document.title = originalTitle;
    document.body.innerHTML = '';
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  });

  it('alerts on background generation finish, restores title on visibilitychange, and cleans up on disable', async () => {
    vi.useFakeTimers();
    document.title = 'Sample Chat | Google AI Studio';

    // Simulate a background tab
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });

    let generating = false;
    const testAdapter = {
      ...aistudioAdapter,
      selectors: {
        ...aistudioAdapter.selectors,
        isGenerating: () => generating,
        findLockoutAlertSignals: () => [],
        findModelTurns: () => [],
      },
    };

    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = createMockUi();
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: testAdapter,
    });

    manager.register(replyNotifyPlugin);
    await manager.boot();

    // Quick Action registered
    expect(ui.registerQuickAction).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'reply-notify:test-reply-chime',
        label: 'Test Reply Chime',
        icon: '🔔',
      })
    );

    // Generation starts (false -> true)
    generating = true;
    await vi.advanceTimersByTimeAsync(500);

    // Runs for 4 seconds (> default 3s threshold)
    await vi.advanceTimersByTimeAsync(4000);

    // Generation finishes (true -> false) + 500ms settle
    generating = false;
    await vi.advanceTimersByTimeAsync(500); // poll detects false
    await vi.advanceTimersByTimeAsync(500); // settle completes

    expect(document.title).toBe(`${DONE_TITLE_PREFIX}Sample Chat | Google AI Studio`);

    // User returns to tab -> title restores immediately
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(document.title).toBe('Sample Chat | Google AI Studio');

    // Quota error while backgrounded routes to ⚠️ Alert —
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    bus.emit('aistudio:generation-attempt', { source: 'user' });
    await vi.advanceTimersByTimeAsync(3500);
    bus.emit('quota:limit-hit', {
      modelId: 'gemini-2.5-pro',
      kind: 'daily',
      message: 'Quota exceeded',
      source: 'network',
      ts: Date.now(),
    });
    expect(document.title).toBe(`${ERROR_TITLE_PREFIX}Sample Chat | Google AI Studio`);

    // Disabling plugin restores title cleanly
    await manager.setEnabled('reply-notify', false);
    expect(document.title).toBe('Sample Chat | Google AI Studio');

    await manager.disposeAll();
    storage.dispose();
  });
});
