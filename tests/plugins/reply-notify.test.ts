import { afterEach, describe, expect, it, vi } from 'vitest';
import { aistudioAdapter, readChatTitleFromDom } from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, ShadowUiHost } from '../../src/core/types';
import { disposeAudioContext, playNotificationChime } from '../../src/plugins/reply-notify/audio';
import {
  COMPACT_DONE_TITLE_PREFIX,
  COMPACT_ERROR_TITLE_PREFIX,
  DEFAULT_REPLY_NOTIFY_SETTINGS,
  DONE_TITLE_PREFIX,
  ERROR_TITLE_PREFIX,
  GENERATING_TITLE_PREFIX,
  ReplyNotifyStateMachine,
  extractCleanBaseTitle,
  formatAlertTitle,
  formatShortModelTag,
  formatTabTitle,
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

  it('prefixes titles idempotently and strips both legacy and compact prefixes cleanly', () => {
    const once = formatAlertTitle('My Chat | Google AI Studio', 'done');
    expect(once).toBe(`${DONE_TITLE_PREFIX}My Chat | Google AI Studio`);

    // Calling formatAlertTitle twice never double-prefixes
    expect(formatAlertTitle(once, 'done')).toBe(once);

    // Switching from done to error replaces prefix cleanly
    const errTitle = formatAlertTitle(once, 'error');
    expect(errTitle).toBe(`${ERROR_TITLE_PREFIX}My Chat | Google AI Studio`);

    // stripAlertPrefix handles legacy, compact, generating, and stacked prefixes
    expect(stripAlertPrefix(`${DONE_TITLE_PREFIX}Renamed Chat | Google AI Studio`)).toBe(
      'Renamed Chat | Google AI Studio'
    );
    expect(stripAlertPrefix(`${COMPACT_DONE_TITLE_PREFIX}Project Alpha`)).toBe('Project Alpha');
    expect(stripAlertPrefix(`${COMPACT_ERROR_TITLE_PREFIX}Project Alpha`)).toBe('Project Alpha');
    expect(stripAlertPrefix(`${GENERATING_TITLE_PREFIX}Project Alpha`)).toBe('Project Alpha');
    expect(
      stripAlertPrefix(
        `${GENERATING_TITLE_PREFIX}${COMPACT_DONE_TITLE_PREFIX}${DONE_TITLE_PREFIX}Project Alpha`
      )
    ).toBe('Project Alpha');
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

describe('Smart Tab Titles pure logic', () => {
  it('strips leading and trailing "Google AI Studio" across separator styles', () => {
    expect(extractCleanBaseTitle('Google AI Studio - Foo', null, '/prompts/123')).toBe('Foo');
    expect(extractCleanBaseTitle('Foo | Google AI Studio', null, '/prompts/123')).toBe('Foo');
    expect(extractCleanBaseTitle('Foo - Google AI Studio', null, '/prompts/123')).toBe('Foo');
    expect(extractCleanBaseTitle('Google AI Studio – Foo', null, '/prompts/123')).toBe('Foo');
    expect(extractCleanBaseTitle('Foo — Google AI Studio', null, '/prompts/123')).toBe('Foo');
    expect(extractCleanBaseTitle('Foo · Google AI Studio', null, '/prompts/123')).toBe('Foo');
    // Preserves "Google AI Studio" when it is part of the chat's own prose title
    expect(
      extractCleanBaseTitle('Building with Google AI Studio | Google AI Studio', null, '/prompts/123')
    ).toBe('Building with Google AI Studio');
  });

  it('maps generic bare "Google AI Studio" titles to clean route-specific labels', () => {
    expect(extractCleanBaseTitle('Google AI Studio', null, '/prompts/new_chat')).toBe('New Chat');
    expect(extractCleanBaseTitle('Google AI Studio', null, '/app/prompts/new_chat')).toBe('New Chat');
    expect(extractCleanBaseTitle('Google AI Studio', null, '/library')).toBe('My Library');
    expect(extractCleanBaseTitle('Google AI Studio', null, '/apikey')).toBe('API Keys');
    expect(extractCleanBaseTitle('Google AI Studio', null, '/prompts/abc')).toBe('Untitled Chat');
    expect(extractCleanBaseTitle('Google AI Studio', null, '/settings')).toBe('AI Studio');
    expect(extractCleanBaseTitle('Untitled prompt | Google AI Studio', null, '/prompts/new_chat')).toBe(
      'New Chat'
    );
    expect(extractCleanBaseTitle('Untitled prompt | Google AI Studio', null, '/prompts/abc')).toBe(
      'Untitled Chat'
    );
  });

  it('prefers live domChatTitle over generic raw title while ignoring "Untitled prompt"', () => {
    expect(extractCleanBaseTitle('Google AI Studio', 'Project Alpha', '/prompts/abc')).toBe(
      'Project Alpha'
    );
    expect(
      extractCleanBaseTitle('Google AI Studio - Saved Title', 'Untitled prompt', '/prompts/abc')
    ).toBe('Saved Title');
    expect(extractCleanBaseTitle('Google AI Studio', 'Untitled prompt', '/prompts/abc')).toBe(
      'Untitled Chat'
    );
    expect(extractCleanBaseTitle('Google AI Studio', 'Google AI Studio', '/prompts/new_chat')).toBe(
      'New Chat'
    );
    expect(extractCleanBaseTitle('Google AI Studio', '   ', '/library')).toBe('My Library');
  });

  it('preserves [TRANSFERRED] chat title prefix intact', () => {
    expect(
      extractCleanBaseTitle('Google AI Studio', '[TRANSFERRED] Project Alpha', '/prompts/abc')
    ).toBe('[TRANSFERRED] Project Alpha');
    expect(
      extractCleanBaseTitle(
        '[TRANSFERRED] Project Alpha | Google AI Studio',
        null,
        '/prompts/abc'
      )
    ).toBe('[TRANSFERRED] Project Alpha');
  });

  it('formats compact short model tags cleanly', () => {
    expect(formatShortModelTag('gemini-4-neon')).toBe('neon');
    expect(formatShortModelTag('models/gemini-4-neon')).toBe('neon');
    expect(formatShortModelTag('gemini-helium')).toBe('helium');
    expect(formatShortModelTag('gemini-4-hydrogen')).toBe('hydrogen');
    expect(formatShortModelTag('gemini-2.5-pro')).toBe('2.5-pro');
    expect(formatShortModelTag('gemini-2.5-flash')).toBe('2.5-flash');
    expect(formatShortModelTag('gemini-2.5-pro-preview-05-06')).toBe('2.5-pro');
    expect(formatShortModelTag('gemini-2.5-flash-exp-03-25')).toBe('2.5-flash');
    expect(formatShortModelTag('unknown')).toBeNull();
    expect(formatShortModelTag('')).toBeNull();
    expect(formatShortModelTag(null)).toBeNull();
    expect(formatShortModelTag(undefined)).toBeNull();
  });

  it('supports all 3 tab title format modes and graceful fallback when model is unknown', () => {
    const baseOpts = {
      cleanTabTitles: true,
      rawTitle: 'Google AI Studio - Project Alpha',
      domChatTitle: null,
      pathname: '/prompts/abc',
      isGenerating: false,
      showGeneratingIcon: true,
      hasReadyAlert: false,
    };

    expect(formatTabTitle({ ...baseOpts, format: 'title-only' })).toBe('Project Alpha');
    expect(formatTabTitle({ ...baseOpts, format: 'title-suffix' })).toBe(
      'Project Alpha · AI Studio'
    );
    // Avoids redundant "AI Studio · AI Studio" on fallback routes
    expect(
      formatTabTitle({
        ...baseOpts,
        rawTitle: 'Google AI Studio',
        pathname: '/settings',
        format: 'title-suffix',
      })
    ).toBe('AI Studio');
    expect(
      formatTabTitle({ ...baseOpts, format: 'title-model', modelId: 'gemini-helium' })
    ).toBe('Project Alpha (helium)');
    expect(
      formatTabTitle({ ...baseOpts, format: 'title-model', modelId: 'gemini-2.5-pro' })
    ).toBe('Project Alpha (2.5-pro)');
    expect(formatTabTitle({ ...baseOpts, format: 'title-model', modelId: null })).toBe(
      'Project Alpha'
    );
    expect(formatTabTitle({ ...baseOpts, format: 'title-model', modelId: 'unknown' })).toBe(
      'Project Alpha'
    );
  });

  it('handles status prefix priority, cleanTabTitles=false preservation, and idempotency', () => {
    const baseOpts = {
      cleanTabTitles: true,
      format: 'title-only' as const,
      rawTitle: 'Google AI Studio - Project Alpha',
      domChatTitle: null,
      pathname: '/prompts/abc',
      showGeneratingIcon: true,
    };

    // Generating icon
    const genTitle = formatTabTitle({
      ...baseOpts,
      isGenerating: true,
      hasReadyAlert: false,
    });
    expect(genTitle).toBe('⏳ Project Alpha');

    // Feeding already-prefixed output back in NEVER double-prefixes
    expect(
      formatTabTitle({
        ...baseOpts,
        rawTitle: genTitle,
        isGenerating: true,
        hasReadyAlert: false,
      })
    ).toBe('⏳ Project Alpha');

    // Ready alert takes priority over generating icon
    const readyTitle = formatTabTitle({
      ...baseOpts,
      rawTitle: genTitle,
      isGenerating: true,
      hasReadyAlert: true,
    });
    expect(readyTitle).toBe('✅ Project Alpha');

    // Re-applying ready alert NEVER stacks ✅ ✅
    expect(
      formatTabTitle({
        ...baseOpts,
        rawTitle: `✅ ✅ Ready — ${readyTitle}`,
        isGenerating: false,
        hasReadyAlert: true,
      })
    ).toBe('✅ Project Alpha');

    // Error alert uses compact ⚠️ when cleanTabTitles=true
    expect(
      formatTabTitle({
        ...baseOpts,
        isGenerating: false,
        hasReadyAlert: true,
        alertKind: 'error',
      })
    ).toBe('⚠️ Project Alpha');

    // showGeneratingIcon=false suppresses ⏳
    expect(
      formatTabTitle({
        ...baseOpts,
        isGenerating: true,
        showGeneratingIcon: false,
        hasReadyAlert: false,
      })
    ).toBe('Project Alpha');

    // cleanTabTitles=false preserves original raw title and legacy Ready/Alert prefixes
    expect(
      formatTabTitle({
        ...baseOpts,
        cleanTabTitles: false,
        isGenerating: false,
        hasReadyAlert: false,
      })
    ).toBe('Google AI Studio - Project Alpha');
    expect(
      formatTabTitle({
        ...baseOpts,
        cleanTabTitles: false,
        isGenerating: true,
        hasReadyAlert: false,
      })
    ).toBe('⏳ Google AI Studio - Project Alpha');
    expect(
      formatTabTitle({
        ...baseOpts,
        cleanTabTitles: false,
        isGenerating: false,
        hasReadyAlert: true,
      })
    ).toBe(`${DONE_TITLE_PREFIX}Google AI Studio - Project Alpha`);
  });
});

describe('readChatTitleFromDom adapter helper', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('reads header title input or prompt-title while ignoring chat turn h1 and own UI', () => {
    // Ignores h1 inside ms-chat-turn and returns null when no header title exists
    const turn = document.createElement('ms-chat-turn');
    const turnH1 = document.createElement('h1');
    turnH1.textContent = 'Markdown Heading Inside Reply';
    turn.appendChild(turnH1);
    document.body.appendChild(turn);
    expect(readChatTitleFromDom()).toBeNull();

    // Reads ms-prompt-header input
    const header = document.createElement('ms-prompt-header');
    const input = document.createElement('input');
    input.value = '  [TRANSFERRED] Project Alpha  ';
    header.appendChild(input);
    document.body.appendChild(header);
    expect(readChatTitleFromDom()).toBe('[TRANSFERRED] Project Alpha');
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

  it('cleans tab title on mount, shows ⏳ while generating, ✅ on background finish, restores on focus & disable', async () => {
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
        readChatTitleFromDom: () => null,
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

    // Quick Action registered & tab title cleaned immediately on mount
    expect(ui.registerQuickAction).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'reply-notify:test-reply-chime',
        label: 'Test Reply Chime',
        icon: '🔔',
      })
    );
    expect(document.title).toBe('Sample Chat');

    // Generation starts (false -> true) -> prepends ⏳
    generating = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(document.title).toBe('⏳ Sample Chat');

    // Runs for 4 seconds (> default 3s threshold)
    await vi.advanceTimersByTimeAsync(4000);

    // Generation finishes (true -> false) + 500ms settle -> switches to compact ✅
    generating = false;
    await vi.advanceTimersByTimeAsync(500); // poll detects false
    await vi.advanceTimersByTimeAsync(500); // settle completes

    expect(document.title).toBe(`${COMPACT_DONE_TITLE_PREFIX}Sample Chat`);

    // User returns to tab -> ✅ clears immediately, keeping clean title
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(document.title).toBe('Sample Chat');

    // Quota error while backgrounded routes to compact ⚠️
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    bus.emit('aistudio:generation-attempt', { source: 'user' });
    expect(document.title).toBe('⏳ Sample Chat');
    await vi.advanceTimersByTimeAsync(3500);
    bus.emit('quota:limit-hit', {
      modelId: 'gemini-2.5-pro',
      kind: 'daily',
      message: 'Quota exceeded',
      source: 'network',
      ts: Date.now(),
    });
    expect(document.title).toBe(`${COMPACT_ERROR_TITLE_PREFIX}Sample Chat`);

    // Disabling plugin restores the original raw Angular title cleanly
    await manager.setEnabled('reply-notify', false);
    expect(document.title).toBe('Sample Chat | Google AI Studio');

    await manager.disposeAll();
    storage.dispose();
  });

  it('restores raw title when cleanTabTitles is toggled OFF, supports title-model & title-suffix, and clears ⏳ on cancel', async () => {
    vi.useFakeTimers();
    document.title = 'Google AI Studio - Architecture Review';

    let domTitle: string | null = null;
    let activeModel = 'gemini-helium';
    const testAdapter = {
      ...aistudioAdapter,
      selectors: {
        ...aistudioAdapter.selectors,
        isGenerating: () => false,
        readChatTitleFromDom: () => domTitle,
        readModelForMeter: () => activeModel,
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
    expect(document.title).toBe('Architecture Review');

    // Switch to title-suffix
    await manager.updatePluginSettings('reply-notify', { tabTitleFormat: 'title-suffix' });
    expect(document.title).toBe('Architecture Review · AI Studio');

    // Switch to title-model
    await manager.updatePluginSettings('reply-notify', { tabTitleFormat: 'title-model' });
    expect(document.title).toBe('Architecture Review (helium)');

    // Model change event updates title immediately
    activeModel = 'gemini-4-neon';
    bus.emit('config:model-changed', { model: activeModel });
    expect(document.title).toBe('Architecture Review (neon)');

    // Start generation -> ⏳ appears, then abort -> ⏳ clears immediately
    bus.emit('aistudio:generation-attempt', { source: 'user' });
    expect(document.title).toBe('⏳ Architecture Review (neon)');

    bus.emit('net:aborted', {
      url: 'https://clients6.google.com/GenerateContent',
      ts: Date.now(),
      chatId: 'abc',
      transport: 'fetch',
    });
    expect(document.title).toBe('Architecture Review (neon)');

    // Toggle cleanTabTitles OFF -> restores exact raw Angular title immediately
    await manager.updatePluginSettings('reply-notify', { cleanTabTitles: false });
    expect(document.title).toBe('Google AI Studio - Architecture Review');

    // Toggle cleanTabTitles back ON + post-finish auto-title recheck picks up late DOM rename
    await manager.updatePluginSettings('reply-notify', {
      cleanTabTitles: true,
      tabTitleFormat: 'title-only',
    });
    expect(document.title).toBe('Architecture Review');

    bus.emit('aistudio:generation-attempt', { source: 'user' });
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://clients6.google.com/GenerateContent',
      reqBodyText: '',
      status: 200,
      resText: '',
      preDomTokens: null,
      preModel: null,
      chatId: 'abc',
      chatTitle: 'Architecture Review',
      transport: 'fetch',
    });
    await vi.advanceTimersByTimeAsync(500); // finish settle
    expect(document.title).toBe('Architecture Review');

    // AI Studio auto-renames DOM header ~600ms after reply finishes -> 800ms recheck picks it up
    domTitle = 'Auto-Named System Design';
    await vi.advanceTimersByTimeAsync(850);
    expect(document.title).toBe('Auto-Named System Design');

    await manager.disposeAll();
    storage.dispose();
  });

  it('<title> MutationObserver guards against re-entrancy loops while reacting to Angular title changes', async () => {
    document.title = 'Google AI Studio - Initial Chat';

    const titleDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'title');
    let titleWriteCount = 0;
    const origSet = titleDescriptor?.set;
    const origGet = titleDescriptor?.get;
    if (origSet && origGet) {
      Object.defineProperty(document, 'title', {
        configurable: true,
        get() {
          return origGet.call(this);
        },
        set(val: string) {
          titleWriteCount++;
          origSet.call(this, val);
        },
      });
    }

    const testAdapter = {
      ...aistudioAdapter,
      selectors: {
        ...aistudioAdapter.selectors,
        isGenerating: () => false,
        readChatTitleFromDom: () => null,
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

    try {
      manager.register(replyNotifyPlugin);
      await manager.boot();

      expect(document.title).toBe('Initial Chat');
      // Let microtasks / MutationObserver callbacks flush
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 20));
      expect(titleWriteCount).toBe(1); // Only our single initial write — zero re-entrancy loop!

      // Simulate Angular updating document.title on rename
      document.title = 'Google AI Studio - Renamed by Angular';
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 20));

      expect(document.title).toBe('Renamed by Angular');
      // 1 (initial) + 1 (Angular write) + 1 (our clean rewrite) = 3, zero looping
      expect(titleWriteCount).toBe(3);

      // Disabling restores the latest raw Angular title
      await manager.setEnabled('reply-notify', false);
      expect(document.title).toBe('Google AI Studio - Renamed by Angular');
    } finally {
      if (titleDescriptor) {
        Object.defineProperty(document, 'title', titleDescriptor);
      }
      await manager.disposeAll();
      storage.dispose();
    }
  });
});
