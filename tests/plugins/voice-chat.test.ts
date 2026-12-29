import { afterEach, describe, expect, it, vi } from 'vitest';
import { aistudioAdapter } from '../../src/adapters/aistudio';
import { extractCleanResponse } from '../../src/adapters/aistudio/selectors';
import { PluginDisposables } from '../../src/core/disposables';
import { EventBus } from '../../src/core/event-bus';
import { HealthMonitor } from '../../src/core/health';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, PluginContext, ShadowUiHost } from '../../src/core/types';
import { floatingWidgetRegistry } from '../../src/core/ui/position';
import {
  VoiceChatController,
  plugin as voiceChatPlugin,
  type SpeechRecognitionLike,
  type VoiceChatSettings,
} from '../../src/plugins/voice-chat';
import {
  createInitialVoiceMachineState,
  transitionVoiceState,
  type VoiceMachineState,
} from '../../src/plugins/voice-chat/state-machine';
import { chunkTextForSpeech } from '../../src/plugins/voice-chat/tts';

function createMemoryBackend(): StorageBackend {
  const store = new Map<string, unknown>();
  const listeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
  >();
  return {
    async get(keys) {
      const out: Record<string, unknown> = {};
      if (keys === null) {
        for (const [k, v] of store.entries()) out[k] = structuredClone(v);
        return out;
      }
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        if (store.has(k)) out[k] = structuredClone(store.get(k));
      }
      return out;
    },
    async set(items) {
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: store.get(k), newValue: structuredClone(v) };
        store.set(k, structuredClone(v));
      }
      for (const fn of listeners) fn(changes);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
    },
    addChangeListener(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

class MockSpeechRecognition extends EventTarget implements SpeechRecognitionLike {
  static instances: MockSpeechRecognition[] = [];
  continuous = false;
  interimResults = false;
  lang = 'en-US';
  onstart: SpeechRecognitionLike['onstart'] = null;
  onresult: SpeechRecognitionLike['onresult'] = null;
  onerror: SpeechRecognitionLike['onerror'] = null;
  onend: SpeechRecognitionLike['onend'] = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();

  constructor() {
    super();
    MockSpeechRecognition.instances.push(this);
  }
}

function mountComposerDom(): { textarea: HTMLTextAreaElement; runBtn: HTMLButtonElement } {
  const box = document.createElement('ms-prompt-box');
  const textarea = document.createElement('textarea');
  textarea.setAttribute('placeholder', 'Type something');
  Object.defineProperty(textarea, 'offsetParent', { configurable: true, value: box });
  textarea.getBoundingClientRect = () =>
    ({
      left: 100,
      top: 600,
      width: 500,
      height: 44,
      right: 600,
      bottom: 644,
      x: 100,
      y: 600,
      toJSON: () => ({}),
    }) as DOMRect;

  const actionsBar = document.createElement('div');
  const runWrap = document.createElement('ms-run-button');
  const runBtn = document.createElement('button');
  runBtn.textContent = 'Run';
  Object.defineProperty(runBtn, 'offsetParent', { configurable: true, value: runWrap });
  runWrap.appendChild(runBtn);
  actionsBar.appendChild(runWrap);
  box.append(textarea, actionsBar);
  document.body.appendChild(box);
  return { textarea, runBtn };
}

function createTestContext(initialSettings?: Partial<VoiceChatSettings>) {
  const storage = new StorageManager(createMemoryBackend());
  const scoped = storage.createScoped<VoiceChatSettings>('voice-chat', {
    ...voiceChatPlugin.defaultSettings,
    ...initialSettings,
  });
  const bus = new EventBus();
  const timers = new PluginDisposables();
  const health = new HealthMonitor();
  const floatingPanels = new Map<string, HTMLElement>();
  const dialogs = new Map<string, HTMLDialogElement>();
  const container = document.createElement('div');
  container.id = 'aispp-shadow-host';
  document.body.appendChild(container);

  const ui: ShadowUiHost = {
    toast: vi.fn(),
    mountFloatingPanel: vi.fn((id, el) => {
      floatingPanels.set(id, el);
      container.appendChild(el);
    }),
    unmountFloatingPanel: vi.fn((id) => {
      floatingPanels.get(id)?.remove();
      floatingPanels.delete(id);
    }),
    registerToolbarButton: vi.fn(),
    unregisterToolbarButton: vi.fn(),
    registerQuickAction: vi.fn(),
    unregisterQuickAction: vi.fn(),
    setPillBadge: vi.fn(),
    mountDialog: vi.fn((id, dlg) => {
      dialogs.set(id, dlg);
      container.appendChild(dlg);
    }),
    unmountDialog: vi.fn((id) => {
      dialogs.get(id)?.remove();
      dialogs.delete(id);
    }),
    addStyleSheet: vi.fn(),
    removeStyleSheet: vi.fn(),
    openSettingsDrawer: vi.fn(),
    closeSettingsDrawer: vi.fn(),
    resetLauncherPosition: vi.fn(async () => {}),
    isOwnNode: (node) => node instanceof Node && container.contains(node),
  };

  const bridge: MainBridgeClient = {
    setFlag: vi.fn(),
    setFlags: vi.fn(),
    requestStats: vi.fn(),
  };

  const ctx: PluginContext<VoiceChatSettings> = {
    pluginId: 'voice-chat',
    bus,
    bridge,
    storage: scoped,
    ui,
    adapter: aistudioAdapter,
    timers,
    health,
    logger: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  };

  return {
    ctx,
    storage,
    timers,
    health,
    floatingPanels,
    dialogs,
    cleanup: () => {
      timers.disposeAll();
      health.dispose();
      storage.dispose();
    },
  };
}

describe('Voice Chat TTS & response extraction', () => {
  it('packs long text into <= 210 char sentence chunks', () => {
    const longParagraph = Array.from(
      { length: 12 },
      (_, i) => `Sentence number ${i + 1} explains an important architecture point clearly.`
    ).join(' ');

    const chunks = chunkTextForSpeech(longParagraph);
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(210);
    }
  });

  it('strips thoughts, citations, buttons, and replaces code blocks when skipCodeBlocks is true', () => {
    const turn = document.createElement('div');
    const thought = document.createElement('ms-thought-chunk');
    thought.textContent = 'Internal chain of thought';
    const p = document.createElement('p');
    p.textContent = 'Here is the answer [1] at https://example.com.';
    const pre = document.createElement('pre');
    pre.textContent = 'const x = 42;';
    const btn = document.createElement('button');
    btn.textContent = 'Copy';

    turn.append(thought, p, pre, btn);

    const spoken = extractCleanResponse(turn, { skipCodeBlocks: true });
    expect(spoken).not.toContain('Internal chain of thought');
    expect(spoken).not.toContain('const x = 42');
    expect(spoken).not.toContain('[1]');
    expect(spoken).not.toContain('Copy');
    expect(spoken).toContain('Here is the answer');
    expect(spoken).toContain('a link');
    expect(spoken).toContain('Code block on screen.');
  });
});

describe('Voice Chat pure state machine', () => {
  it('keeps plugin OFF by default in the registry', () => {
    expect(voiceChatPlugin.defaultEnabled).toBe(false);
  });

  it('transitions cleanly across the full hands-free loop: off -> ready -> listening -> waiting -> speaking -> ready -> listening', () => {
    let s = createInitialVoiceMachineState(false);
    expect(s).toEqual({ voiceState: 'off', handsFreeActive: false });

    // Turn on -> ready
    let res = transitionVoiceState(s, { type: 'TURN_ON' });
    s = res.next;
    expect(s).toEqual({ voiceState: 'ready', handsFreeActive: true });

    // Talk -> listening
    res = transitionVoiceState(s, { type: 'PILL_TALK_CLICK' });
    s = res.next;
    expect(s).toEqual({ voiceState: 'listening', handsFreeActive: true });
    expect(res.effects).toContain('START_LISTENING');

    // Silence auto-send -> waiting + abort mic + submit
    res = transitionVoiceState(s, { type: 'SILENCE_AUTO_SEND' });
    s = res.next;
    expect(s).toEqual({ voiceState: 'waiting', handsFreeActive: true });
    expect(res.effects).toContain('ABORT_RECOGNITION');
    expect(res.effects).toContain('SUBMIT_PROMPT');

    // Generation finished with autoRead -> speaking
    res = transitionVoiceState(s, {
      type: 'GENERATION_FINISHED',
      hasNewReply: true,
      autoRead: true,
    });
    s = res.next;
    expect(s).toEqual({ voiceState: 'speaking', handsFreeActive: true });
    expect(res.effects).toContain('SPEAK_REPLY');

    // Speech ended with autoMic -> ready + schedule auto-mic
    res = transitionVoiceState(s, {
      type: 'SPEECH_ENDED',
      autoMic: true,
      isGenerating: false,
    });
    s = res.next;
    expect(s).toEqual({ voiceState: 'ready', handsFreeActive: true });
    expect(res.effects).toContain('SCHEDULE_AUTO_MIC');

    // Auto-mic trigger -> listening
    res = transitionVoiceState(s, { type: 'AUTO_MIC_TRIGGER', isGenerating: false });
    s = res.next;
    expect(s).toEqual({ voiceState: 'listening', handsFreeActive: true });
    expect(res.effects).toContain('START_LISTENING');
  });

  it('TURN_OFF from EVERY active state immediately returns to off and emits full teardown effects', () => {
    const activeStates: VoiceMachineState[] = [
      { voiceState: 'ready', handsFreeActive: true },
      { voiceState: 'listening', handsFreeActive: true },
      { voiceState: 'listening', handsFreeActive: false },
      { voiceState: 'speaking', handsFreeActive: true },
      { voiceState: 'waiting', handsFreeActive: true },
    ];

    for (const st of activeStates) {
      const res = transitionVoiceState(st, { type: 'TURN_OFF' });
      expect(res.next).toEqual({ voiceState: 'off', handsFreeActive: false });
      expect(res.effects).toEqual([
        'ABORT_RECOGNITION',
        'STOP_NATIVE_MIC',
        'CANCEL_SPEECH',
        'CLEAR_TIMERS',
      ]);
    }
  });

  it('composer mic click from off enters listening (never stays off) and second click returns to off', () => {
    const offState = createInitialVoiceMachineState(false);

    // First click from 'off' -> one-shot 'listening'
    const started = transitionVoiceState(offState, { type: 'COMPOSER_MIC_CLICK' });
    expect(started.next).toEqual({ voiceState: 'listening', handsFreeActive: false });
    expect(started.effects).toContain('START_LISTENING');

    // Second click -> returns cleanly to 'off' with abort effects
    const stopped = transitionVoiceState(started.next, { type: 'COMPOSER_MIC_CLICK' });
    expect(stopped.next).toEqual({ voiceState: 'off', handsFreeActive: false });
    expect(stopped.effects).toContain('ABORT_RECOGNITION');
    expect(stopped.effects).toContain('CLEAR_TIMERS');
  });

  it('composer mic click from ready enters listening and second click returns to ready', () => {
    const readyState = createInitialVoiceMachineState(true);

    const started = transitionVoiceState(readyState, { type: 'COMPOSER_MIC_CLICK' });
    expect(started.next).toEqual({ voiceState: 'listening', handsFreeActive: true });

    const stopped = transitionVoiceState(started.next, { type: 'COMPOSER_MIC_CLICK' });
    expect(stopped.next).toEqual({ voiceState: 'ready', handsFreeActive: true });
    expect(stopped.effects).toContain('ABORT_RECOGNITION');
  });

  it('rejects stray auto-mic / speech / generation / auto-send events while in off state', () => {
    const offState = createInitialVoiceMachineState(false);
    expect(transitionVoiceState(offState, { type: 'AUTO_MIC_TRIGGER', isGenerating: false }).next.voiceState).toBe('off');
    expect(transitionVoiceState(offState, { type: 'SPEECH_ENDED', autoMic: true, isGenerating: false }).next.voiceState).toBe('off');
    expect(transitionVoiceState(offState, { type: 'GENERATION_STARTED' }).next.voiceState).toBe('off');
    expect(transitionVoiceState(offState, { type: 'GENERATION_FINISHED', hasNewReply: true, autoRead: true }).next.voiceState).toBe('off');
    expect(transitionVoiceState(offState, { type: 'SILENCE_AUTO_SEND' }).next.voiceState).toBe('off');
  });

  it('STOP_CLICK and ESCAPE_PRESSED cleanly stop listening or speaking', () => {
    const listening: VoiceMachineState = { voiceState: 'listening', handsFreeActive: true };
    const speaking: VoiceMachineState = { voiceState: 'speaking', handsFreeActive: true };

    expect(transitionVoiceState(listening, { type: 'STOP_CLICK' }).next.voiceState).toBe('ready');
    expect(transitionVoiceState(speaking, { type: 'STOP_CLICK' }).next.voiceState).toBe('ready');

    // Escape disabled -> no-op
    expect(
      transitionVoiceState(listening, { type: 'ESCAPE_PRESSED', escToStop: false }).next.voiceState
    ).toBe('listening');

    // Escape enabled -> stops cleanly
    const escStop = transitionVoiceState(speaking, { type: 'ESCAPE_PRESSED', escToStop: true });
    expect(escStop.next.voiceState).toBe('ready');
    expect(escStop.effects).toContain('CANCEL_SPEECH');
    expect(escStop.effects).toContain('ABORT_RECOGNITION');
  });
});

describe('Voice Chat controller, compact pill UI, composer mic sync, and settings <dialog>', () => {
  const origSR = (window as unknown as Record<string, unknown>).SpeechRecognition;
  const origWebkitSR = (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
  const origSynth = window.speechSynthesis;

  afterEach(() => {
    floatingWidgetRegistry.clear();
    MockSpeechRecognition.instances = [];
    (window as unknown as Record<string, unknown>).SpeechRecognition = origSR;
    (window as unknown as Record<string, unknown>).webkitSpeechRecognition = origWebkitSR;
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: origSynth });
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders compact off chip (no stop/talk/read/red buttons, pure SVGs) vs active pill and centered settings <dialog>', async () => {
    (window as unknown as Record<string, unknown>).SpeechRecognition = MockSpeechRecognition;
    const cancelSpy = vi.fn();
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: { cancel: cancelSpy, speak: vi.fn(), getVoices: () => [] },
    });

    mountComposerDom();
    const env = createTestContext({ voiceMode: false });
    const ctrl = new VoiceChatController();
    await ctrl.init(env.ctx);

    const pill = ctrl.getUi()?.getPillElement();
    expect(pill).toBeTruthy();

    // 1. Compact 'off' state
    expect(pill?.dataset.voiceState).toBe('off');
    expect(pill?.classList.contains('is-off')).toBe(true);
    expect(pill?.querySelector('[data-vc-action="turn-on"]')).toBeTruthy();
    expect(pill?.querySelector('[data-vc-action="settings"]')).toBeTruthy();
    expect(pill?.querySelector('[data-vc-action="stop"]')).toBeNull();
    expect(pill?.querySelector('[data-vc-action="talk"]')).toBeNull();
    expect(pill?.querySelector('[data-vc-action="read"]')).toBeNull();
    expect(pill?.querySelector('.is-danger')).toBeNull();
    // Crisp SVGs, zero emojis in pill
    expect(pill?.querySelectorAll('svg').length).toBeGreaterThanOrEqual(3);
    expect(pill?.textContent).not.toMatch(/[🎤🔊⏹■⚙]/);
    // No inline settings panel inside the pill
    expect(pill?.querySelector('.aispp-voice-settings')).toBeNull();

    // 2. Clicking gear opens centered <dialog> modal with plain-English intro and labeled settings
    pill?.querySelector<HTMLButtonElement>('[data-vc-action="settings"]')?.click();
    const dialog = ctrl.getUi()?.getDialogElement();
    expect(dialog?.tagName).toBe('DIALOG');
    expect(dialog?.open).toBe(true);
    expect(dialog?.textContent).toContain('Hands-free loop: speak');
    expect(dialog?.textContent).toContain('Auto-Read AI replies');
    expect(dialog?.textContent).toContain('Auto-Mic after speaking');
    expect(dialog?.textContent).toContain('Auto-Send after silence');
    expect(dialog?.textContent).toContain('Skip code blocks');
    expect(dialog?.textContent).toContain('Press Esc to stop');
    expect(dialog?.textContent).toContain('Silence timeout');

    // 3. Clicking Turn On enters 'ready' with Talk, Read, Gear, Off — still ZERO stop/red buttons
    pill?.querySelector<HTMLButtonElement>('[data-vc-action="turn-on"]')?.click();
    expect(ctrl.getVoiceState()).toBe('ready');
    expect(pill?.textContent).toContain('Voice Ready');
    expect(pill?.querySelector('[data-vc-action="talk"]')).toBeTruthy();
    expect(pill?.querySelector('[data-vc-action="read"]')).toBeTruthy();
    expect(pill?.querySelector('[data-vc-action="turn-off"]')).toBeTruthy();
    expect(pill?.querySelector('[data-vc-action="stop"]')).toBeNull();
    expect(pill?.querySelector('.is-danger')).toBeNull();

    // 4. Clicking Talk enters 'listening' with red Stop button + Off
    pill?.querySelector<HTMLButtonElement>('[data-vc-action="talk"]')?.click();
    expect(ctrl.getVoiceState()).toBe('listening');
    expect(pill?.classList.contains('is-listening')).toBe(true);
    expect(pill?.textContent).toContain('Listening');
    expect(pill?.querySelector('[data-vc-action="stop"]')?.classList.contains('is-danger')).toBe(true);
    expect(MockSpeechRecognition.instances.length).toBe(1);
    const activeRec = MockSpeechRecognition.instances[0];
    expect(activeRec.start).toHaveBeenCalledTimes(1);

    // 5. Clicking Off immediately aborts + stops SpeechRecognition, cancels speechSynthesis, returns to compact 'off'
    pill?.querySelector<HTMLButtonElement>('[data-vc-action="turn-off"]')?.click();
    expect(ctrl.getVoiceState()).toBe('off');
    expect(activeRec.abort).toHaveBeenCalledTimes(1);
    expect(activeRec.stop).toHaveBeenCalledTimes(1);
    expect(cancelSpy).toHaveBeenCalled();
    expect(pill?.dataset.voiceState).toBe('off');
    expect(pill?.querySelector('[data-vc-action="stop"]')).toBeNull();

    ctrl.dispose();
    env.cleanup();
  });

  it('syncs composer mic button with pill and aborts recognition on second click, pagehide, and dispose', async () => {
    (window as unknown as Record<string, unknown>).SpeechRecognition = MockSpeechRecognition;
    const cancelSpy = vi.fn();
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: { cancel: cancelSpy, speak: vi.fn(), getVoices: () => [] },
    });

    mountComposerDom();
    const env = createTestContext({ voiceMode: false });
    const ctrl = new VoiceChatController();
    await ctrl.init(env.ctx);

    const composerBtn = document.querySelector<HTMLButtonElement>(
      'button[data-aispp-composer-action="voice-chat-mic"]'
    );
    const pill = ctrl.getUi()?.getPillElement();
    expect(composerBtn).toBeTruthy();
    expect(composerBtn?.classList.contains('is-listening')).toBe(false);
    expect(composerBtn?.disabled).toBe(false);

    // Clicking composer mic while 'off' starts listening and NEVER leaves pill saying "Voice Off"
    composerBtn?.click();
    expect(ctrl.getVoiceState()).toBe('listening');
    expect(composerBtn?.classList.contains('is-listening')).toBe(true);
    expect(composerBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(pill?.dataset.voiceState).toBe('listening');
    expect(pill?.textContent).toContain('Listening');
    expect(pill?.textContent).not.toContain('Voice Off');

    const firstRec = MockSpeechRecognition.instances[0];
    expect(firstRec.start).toHaveBeenCalledTimes(1);

    // Second click on composer mic stops cleanly back to 'off'
    composerBtn?.click();
    expect(ctrl.getVoiceState()).toBe('off');
    expect(firstRec.abort).toHaveBeenCalledTimes(1);
    expect(firstRec.stop).toHaveBeenCalledTimes(1);
    expect(composerBtn?.classList.contains('is-listening')).toBe(false);
    expect(composerBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(pill?.dataset.voiceState).toBe('off');

    // Start listening again, then trigger pagehide -> must immediately abort mic
    composerBtn?.click();
    expect(ctrl.getVoiceState()).toBe('listening');
    const secondRec = MockSpeechRecognition.instances[1];
    window.dispatchEvent(new Event('pagehide'));
    expect(ctrl.getVoiceState()).toBe('off');
    expect(secondRec.abort).toHaveBeenCalledTimes(1);
    expect(secondRec.stop).toHaveBeenCalledTimes(1);
    expect(composerBtn?.classList.contains('is-listening')).toBe(false);

    // Start listening again, then dispose -> must abort mic and remove composer button
    composerBtn?.click();
    const thirdRec = MockSpeechRecognition.instances[2];
    ctrl.dispose();
    expect(thirdRec.abort).toHaveBeenCalledTimes(1);
    expect(thirdRec.stop).toHaveBeenCalledTimes(1);
    expect(
      document.querySelector('button[data-aispp-composer-action="voice-chat-mic"]')
    ).toBeNull();

    env.cleanup();
  });

  it('degrades gracefully on Firefox when SpeechRecognition is unavailable (disabled mic tooltip, zero errors)', async () => {
    delete (window as unknown as Record<string, unknown>).SpeechRecognition;
    delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;

    mountComposerDom();
    const env = createTestContext({ voiceMode: true });
    const ctrl = new VoiceChatController();
    await expect(ctrl.init(env.ctx)).resolves.toBeUndefined();

    const composerBtn = document.querySelector<HTMLButtonElement>(
      'button[data-aispp-composer-action="voice-chat-mic"]'
    );
    const pill = ctrl.getUi()?.getPillElement();
    const talkBtn = pill?.querySelector<HTMLButtonElement>('[data-vc-action="talk"]');

    expect(composerBtn?.disabled).toBe(true);
    expect(composerBtn?.title.toLowerCase()).toContain('unavailable');
    expect(talkBtn?.disabled).toBe(true);
    expect(talkBtn?.title.toLowerCase()).toContain('unavailable');
    expect(ctrl.getVoiceState()).toBe('ready');

    ctrl.dispose();
    env.cleanup();
  });
});
