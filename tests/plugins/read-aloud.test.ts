import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aistudioAdapter, extractReadableTurnText } from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, QuickActionDef, ShadowUiHost } from '../../src/core/types';
import { plugin as readAloudPlugin } from '../../src/plugins/read-aloud';
import {
  SpeechEngine,
  chunkTextForReadAloud,
  normalizeMarkdownForSpeech,
  rankVoices,
} from '../../src/plugins/read-aloud/speech';

function createFakeVoice(partial: Partial<SpeechSynthesisVoice> & { name: string; lang: string }): SpeechSynthesisVoice {
  return {
    default: false,
    localService: true,
    voiceURI: partial.voiceURI ?? partial.name,
    ...partial,
  } as SpeechSynthesisVoice;
}

class MockUtterance {
  text: string;
  voice: SpeechSynthesisVoice | null = null;
  lang = '';
  rate = 1;
  pitch = 1;
  volume = 1;
  onend: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

interface MockSynthHarness {
  synth: SpeechSynthesis;
  spoken: MockUtterance[];
  cancelSpy: ReturnType<typeof vi.fn>;
  pauseSpy: ReturnType<typeof vi.fn>;
  resumeSpy: ReturnType<typeof vi.fn>;
  setVoices(next: SpeechSynthesisVoice[]): void;
  finishLatest(): void;
  emitVoicesChanged(): void;
}

function createMockSynth(initialVoices: SpeechSynthesisVoice[] = []): MockSynthHarness {
  let voices = [...initialVoices];
  const spoken: MockUtterance[] = [];
  const listeners = new Map<string, Set<() => void>>();

  let speaking = false;
  let paused = false;

  const cancelSpy = vi.fn(() => {
    speaking = false;
    paused = false;
  });

  const pauseSpy = vi.fn(() => {
    if (speaking) paused = true;
  });

  const resumeSpy = vi.fn(() => {
    if (paused) paused = false;
  });

  const synth = {
    get speaking() {
      return speaking;
    },
    get paused() {
      return paused;
    },
    pending: false,
    onvoiceschanged: null,
    getVoices: vi.fn(() => voices),
    speak: vi.fn((u: SpeechSynthesisUtterance) => {
      speaking = true;
      paused = false;
      spoken.push(u as unknown as MockUtterance);
    }),
    cancel: cancelSpy,
    pause: pauseSpy,
    resume: resumeSpy,
    addEventListener: vi.fn((type: string, cb: () => void) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: () => void) => {
      listeners.get(type)?.delete(cb);
    }),
    dispatchEvent: vi.fn(() => true),
  } as unknown as SpeechSynthesis;

  return {
    synth,
    spoken,
    cancelSpy,
    pauseSpy,
    resumeSpy,
    setVoices(next) {
      voices = [...next];
    },
    finishLatest() {
      const last = spoken[spoken.length - 1];
      speaking = false;
      paused = false;
      last?.onend?.(new Event('end'));
    },
    emitVoicesChanged() {
      for (const cb of listeners.get('voiceschanged') ?? []) cb();
    },
  };
}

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

function createMockUiHarness() {
  const panels = new Map<string, HTMLElement>();
  const quickActions = new Map<string, QuickActionDef>();
  const stylesheets = new Map<string, string>();
  const toasts: string[] = [];

  const ui: ShadowUiHost = {
    toast: vi.fn((msg: string) => {
      toasts.push(msg);
    }),
    mountFloatingPanel: vi.fn((id: string, el: HTMLElement) => {
      panels.set(id, el);
    }),
    unmountFloatingPanel: vi.fn((id: string) => {
      panels.delete(id);
    }),
    registerToolbarButton: vi.fn(),
    unregisterToolbarButton: vi.fn(),
    registerQuickAction: vi.fn((def: QuickActionDef) => {
      quickActions.set(def.id, def);
    }),
    unregisterQuickAction: vi.fn((id: string) => {
      quickActions.delete(id);
    }),
    mountDialog: vi.fn(),
    unmountDialog: vi.fn(),
    addStyleSheet: vi.fn((id: string, css: string) => {
      stylesheets.set(id, css);
    }),
    removeStyleSheet: vi.fn((id: string) => {
      stylesheets.delete(id);
    }),
    openSettingsDrawer: vi.fn(),
    closeSettingsDrawer: vi.fn(),
    resetLauncherPosition: vi.fn(async () => {}),
    isOwnNode: () => false,
  };

  return { ui, panels, quickActions, stylesheets, toasts };
}

function buildModelTurnDom(opts: {
  thoughtText?: string;
  paragraphs: string[];
  codeBlock?: { lang?: string; code: string };
  timestamp?: string;
}): HTMLElement {
  const turn = document.createElement('ms-chat-turn');
  const inner = document.createElement('div');
  inner.setAttribute('data-turn-role', 'Model');

  if (opts.thoughtText) {
    const exp = document.createElement('mat-expansion-panel');
    const header = document.createElement('mat-expansion-panel-header');
    header.textContent = 'Thought for 4s';
    const body = document.createElement('div');
    body.textContent = opts.thoughtText;
    exp.append(header, body);
    inner.appendChild(exp);
  }

  for (const text of opts.paragraphs) {
    const p = document.createElement('p');
    p.textContent = text;
    inner.appendChild(p);
  }

  if (opts.codeBlock) {
    const cb = document.createElement('ms-code-block');
    const hdr = document.createElement('header');
    hdr.textContent = `${opts.codeBlock.lang ?? 'ts'} Copy`;
    const copyBtn = document.createElement('button');
    copyBtn.setAttribute('aria-label', 'Copy code');
    copyBtn.textContent = 'Copy';
    hdr.appendChild(copyBtn);
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = opts.codeBlock.code;
    pre.appendChild(code);
    cb.append(hdr, pre);
    inner.appendChild(cb);
  }

  if (opts.timestamp) {
    const time = document.createElement('time');
    time.textContent = opts.timestamp;
    inner.appendChild(time);
  }

  const footer = document.createElement('div');
  footer.className = 'turn-footer actions-container';
  const copyTurnBtn = document.createElement('button');
  copyTurnBtn.setAttribute('aria-label', 'Copy');
  copyTurnBtn.textContent = 'content_copy';
  const moreBtn = document.createElement('button');
  moreBtn.setAttribute('aria-label', 'More options');
  moreBtn.textContent = 'more_vert';
  footer.append(copyTurnBtn, moreBtn);
  inner.appendChild(footer);

  turn.appendChild(inner);
  return turn;
}

describe('Read Aloud markdown normalization & turn extraction', () => {
  it('cleans headings, emphasis, links, raw URLs, tables, and bullets naturally', () => {
    const md = [
      '## Project Summary',
      'Read **bold** and *italic* and `inline_code` from [the docs](https://example.com/guide).',
      'Visit https://developer.chrome.com/docs/extensions for details [1].',
      '',
      '| Feature | Status |',
      '| --- | --- |',
      '| Read Aloud | Ready |',
      '',
      '- First bullet point',
      '- Second bullet point',
    ].join('\n');

    const cleaned = normalizeMarkdownForSpeech(md);
    expect(cleaned).not.toContain('##');
    expect(cleaned).not.toContain('**');
    expect(cleaned).not.toContain('`');
    expect(cleaned).not.toContain('https://');
    expect(cleaned).not.toContain('|');
    expect(cleaned).not.toContain('[1]');
    expect(cleaned).toContain('Project Summary');
    expect(cleaned).toContain('Read bold and italic and inline_code from the docs.');
    expect(cleaned).toContain('developer.chrome.com');
    expect(cleaned).toContain('Feature, Status.');
    expect(cleaned).toContain('Read Aloud, Ready.');
    expect(cleaned).toContain('First bullet point');
    expect(cleaned).toContain('Second bullet point');
  });

  it('handles fenced code blocks as skipped silently, announced, or kept', () => {
    const md = 'Intro line.\n\n```ts\nconst secret = 123;\n```\n\nOutro line.';

    const silent = normalizeMarkdownForSpeech(md, {
      skipCodeBlocks: true,
      announceSkippedCode: false,
    });
    expect(silent).toContain('Intro line.');
    expect(silent).toContain('Outro line.');
    expect(silent).not.toContain('const secret');
    expect(silent).not.toContain('Code block skipped');

    const announced = normalizeMarkdownForSpeech(md, {
      skipCodeBlocks: true,
      announceSkippedCode: true,
    });
    expect(announced).toContain('Code block skipped.');
    expect(announced).not.toContain('const secret');

    const included = normalizeMarkdownForSpeech(md, {
      skipCodeBlocks: false,
      announceSkippedCode: false,
    });
    expect(included).toContain('const secret = 123;');
  });

  it('extracts readable text for a specific model turn while excluding Thought panels, timestamps, badges, and code headers', () => {
    const turn1 = buildModelTurnDom({
      thoughtText: 'Hidden chain of thought reasoning',
      paragraphs: ['First reply prose only.'],
      codeBlock: { lang: 'typescript', code: 'export const x = 42;' },
      timestamp: '10:25 AM',
    });
    const turn2 = buildModelTurnDom({
      paragraphs: ['Second reply content.'],
    });
    document.body.append(turn1, turn2);

    const silentRes = extractReadableTurnText(turn1, {
      skipCodeBlocks: true,
      announceSkippedCode: false,
    });
    expect(silentRes.hasCodeBlocks).toBe(true);
    expect(silentRes.skippedCodeBlockCount).toBe(1);
    expect(silentRes.text).toContain('First reply prose only.');
    expect(silentRes.text).not.toContain('Hidden chain of thought');
    expect(silentRes.text).not.toContain('export const x = 42');
    expect(silentRes.text).not.toContain('10:25 AM');
    expect(silentRes.text).not.toContain('Copy');
    expect(silentRes.text).not.toContain('Second reply content');

    const announcedRes = extractReadableTurnText(turn1, {
      skipCodeBlocks: true,
      announceSkippedCode: true,
    });
    expect(announcedRes.text).toContain('Code block skipped.');
    expect(announcedRes.text).not.toContain('export const x = 42');

    const keptCodeRes = extractReadableTurnText(turn1, {
      skipCodeBlocks: false,
      announceSkippedCode: false,
    });
    expect(keptCodeRes.text).toContain('export const x = 42;');
    expect(keptCodeRes.text).not.toContain('Copy');

    turn1.remove();
    turn2.remove();
  });
});

describe('Read Aloud sentence chunker & voice ranking', () => {
  it('chunks long replies into ordered <= 240 char segments without dropping text', () => {
    const sentences = Array.from(
      { length: 14 },
      (_, i) => `Sentence ${i + 1} delivers a crisp architectural insight at 1.1x clarity.`
    );
    const longSingle =
      'This is an unusually long run-on sentence with multiple clauses, designed specifically to exceed two hundred and forty characters by quite a wide margin, so that the chunker splits gracefully on clause or word boundaries without breaking words in half or losing order.';
    const full = [...sentences, longSingle].join(' ');

    const chunks = chunkTextForReadAloud(full);
    expect(chunks.length).toBeGreaterThan(4);
    for (const chunk of chunks) {
      expect(chunk.length).toBeGreaterThan(0);
      expect(chunk.length).toBeLessThanOrEqual(240);
    }

    const joined = chunks.join(' ').replace(/\s+/g, ' ');
    expect(joined).toContain('Sentence 1 delivers');
    expect(joined).toContain('Sentence 14 delivers');
    expect(joined).toContain('losing order.');
    expect(joined.indexOf('Sentence 1 ')).toBeLessThan(joined.indexOf('Sentence 14 '));
  });

  it('ranks Natural / Neural / Google / Microsoft Online voices matching user locale first and formats Local/Online hints', () => {
    const voices = [
      createFakeVoice({ name: 'Generic Local', lang: 'fr-FR', localService: true }),
      createFakeVoice({ name: 'Microsoft David', lang: 'en-US', localService: true }),
      createFakeVoice({ name: 'Google US English', lang: 'en-US', localService: false }),
      createFakeVoice({
        name: 'Microsoft Aria Online (Natural) - English (United States)',
        lang: 'en-US',
        localService: false,
      }),
    ];

    const ranked = rankVoices(voices, 'en-US');
    expect(ranked[0].voice.name).toContain('Aria');
    expect(ranked[1].voice.name).toBe('Google US English');
    expect(ranked[ranked.length - 1].voice.name).toBe('Generic Local');
    expect(ranked[0].label).toContain('en-US');
    expect(ranked[0].label).toContain('(Online)');
    expect(ranked.find((r) => r.voice.name === 'Microsoft David')?.label).toContain('(Local)');
  });
});

describe('SpeechEngine playback controls & voice preview', () => {
  it('handles play, pause, resume, prev, next, live rate/pitch/voice updates, preview, and stop cleanly', () => {
    const localVoice = createFakeVoice({
      name: 'Samantha',
      voiceURI: 'samantha-en-us',
      lang: 'en-US',
      localService: true,
    });
    const onlineVoice = createFakeVoice({
      name: 'Google US English',
      voiceURI: 'google-us',
      lang: 'en-US',
      localService: false,
    });

    const harness = createMockSynth([localVoice, onlineVoice]);
    const engine = new SpeechEngine({
      synth: harness.synth,
      UtteranceCtor: MockUtterance as unknown as typeof SpeechSynthesisUtterance,
      getUserLocale: () => 'en-US',
    });

    engine.setVoice(localVoice.voiceURI);
    engine.play(['First chunk.', 'Second chunk.', 'Third chunk.'], 0);

    expect(engine.getState().status).toBe('playing');
    expect(engine.getState().chunkIndex).toBe(0);
    expect(engine.getState().totalChunks).toBe(3);
    expect(harness.spoken[harness.spoken.length - 1].text).toBe('First chunk.');

    // Auto-advance on utterance end
    harness.finishLatest();
    expect(engine.getState().chunkIndex).toBe(1);
    expect(harness.spoken[harness.spoken.length - 1].text).toBe('Second chunk.');

    // Live rate change restarts current chunk at new rate without losing index
    engine.setRate(1.5);
    expect(engine.getState().chunkIndex).toBe(1);
    expect(harness.spoken[harness.spoken.length - 1].rate).toBe(1.5);
    expect(harness.spoken[harness.spoken.length - 1].text).toBe('Second chunk.');

    // Pause & resume on local voice
    engine.pause();
    expect(engine.getState().status).toBe('paused');
    expect(harness.pauseSpy).toHaveBeenCalledTimes(1);

    engine.resume();
    expect(engine.getState().status).toBe('playing');
    expect(harness.resumeSpy).toHaveBeenCalledTimes(1);

    // Next & Prev chunk navigation
    engine.nextChunk();
    expect(engine.getState().chunkIndex).toBe(2);
    expect(harness.spoken[harness.spoken.length - 1].text).toBe('Third chunk.');

    engine.prevChunk();
    expect(engine.getState().chunkIndex).toBe(1);
    expect(harness.spoken[harness.spoken.length - 1].text).toBe('Second chunk.');

    // Preview pauses active playback without clobbering chunks/chunkIndex
    engine.previewVoice(onlineVoice.voiceURI, 1.25, 1.1);
    expect(engine.getState().previewing).toBe(true);
    expect(engine.getState().status).toBe('paused');
    expect(engine.getState().chunkIndex).toBe(1);
    expect(engine.getState().totalChunks).toBe(3);
    const previewUtter = harness.spoken[harness.spoken.length - 1];
    expect(previewUtter.text).toContain('1.25x');
    expect(previewUtter.voice).toBe(onlineVoice);
    expect(previewUtter.pitch).toBe(1.1);

    // Finish preview -> active queue stays intact and resumable at chunk 1
    harness.finishLatest();
    expect(engine.getState().previewing).toBe(false);
    expect(engine.getState().status).toBe('paused');
    expect(engine.getState().chunkIndex).toBe(1);

    engine.resume();
    expect(engine.getState().status).toBe('playing');
    expect(harness.spoken[harness.spoken.length - 1].text).toBe('Second chunk.');

    // Stop resets cleanly
    engine.stop();
    expect(engine.getState().status).toBe('idle');
    expect(engine.getState().totalChunks).toBe(0);

    engine.dispose();
    expect(harness.cancelSpy).toHaveBeenCalled();
  });
});

describe('read-aloud plugin lifecycle & DOM integration', () => {
  const originalSynth = window.speechSynthesis;
  const originalUtterance = window.SpeechSynthesisUtterance;
  let synthHarness: MockSynthHarness;

  beforeEach(() => {
    document.body.innerHTML = '';
    synthHarness = createMockSynth([
      createFakeVoice({
        name: 'Google US English',
        voiceURI: 'google-us',
        lang: 'en-US',
        localService: false,
      }),
    ]);
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: synthHarness.synth,
    });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      value: MockUtterance,
    });
  });

  afterEach(() => {
    document.body.innerHTML = '';
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: originalSynth,
    });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      value: originalUtterance,
    });
  });

  it('stays hidden when idle, injects deduplicated per-turn buttons, plays selected turn, and cleans up on dispose', async () => {
    const turn1 = buildModelTurnDom({ paragraphs: ['Hello from turn one.'] });
    const turn2 = buildModelTurnDom({ paragraphs: ['Hello from turn two.'] });
    document.body.append(turn1, turn2);

    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const uiHarness = createMockUiHarness();
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };

    const manager = new PluginManager({
      bus,
      bridge,
      storage,
      ui: uiHarness.ui,
      adapter: aistudioAdapter,
    });

    manager.register(readAloudPlugin);
    await manager.boot();

    // ON by default, ZERO floating panel while idle
    expect(readAloudPlugin.defaultEnabled).toBe(true);
    expect(manager.isEnabled('read-aloud')).toBe(true);
    expect(uiHarness.panels.size).toBe(0);

    // Quick actions registered
    expect(uiHarness.quickActions.has('read-aloud:read-latest')).toBe(true);
    expect(uiHarness.quickActions.has('read-aloud:voice-settings')).toBe(true);

    // Exactly one Read Aloud button injected per model turn
    const btns = document.querySelectorAll<HTMLButtonElement>('button[data-aispp-turn-action="read-aloud"]');
    expect(btns.length).toBe(2);

    // Clicking first turn's button reads turn 1 specifically and mounts compact mini-player
    btns[0].click();
    expect(synthHarness.spoken.length).toBe(1);
    expect(synthHarness.spoken[0].text).toBe('Hello from turn one.');
    expect(btns[0].classList.contains('is-active')).toBe(true);
    expect(btns[1].classList.contains('is-active')).toBe(false);
    expect(uiHarness.panels.size).toBe(1);

    // Pressing Esc stops speaking and unmounts floating panel (zero clutter when idle)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(btns[0].classList.contains('is-active')).toBe(false);
    expect(uiHarness.panels.size).toBe(0);

    // Opening Voice & Audio quick action mounts popover even while idle
    await uiHarness.quickActions.get('read-aloud:voice-settings')?.onClick();
    expect(uiHarness.panels.size).toBe(1);

    // Disabling / disposing removes all injected buttons, styles, panels, quick actions, and cancels speech
    await manager.setEnabled('read-aloud', false);
    expect(document.querySelectorAll('button[data-aispp-turn-action="read-aloud"]').length).toBe(0);
    expect(document.querySelectorAll('style[data-aispp-turn-action-style="read-aloud"]').length).toBe(0);
    expect(uiHarness.panels.size).toBe(0);
    expect(uiHarness.quickActions.size).toBe(0);
    expect(synthHarness.cancelSpy).toHaveBeenCalled();

    await manager.disposeAll();
  });
});
