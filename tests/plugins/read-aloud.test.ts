import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aistudioAdapter, extractReadableTurnText } from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, QuickActionDef, ShadowUiHost } from '../../src/core/types';
import { plugin as readAloudPlugin } from '../../src/plugins/read-aloud';
import {
  BASE_CHARS_PER_SEC,
  SpeechEngine,
  alignToWordStart,
  buildSpeechTimeline,
  chunkTextForReadAloud,
  estimateDurationSec,
  formatDuration,
  normalizeMarkdownForSpeech,
  rankVoices,
  resolveSeekTarget,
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
  onboundary: ((ev: SpeechSynthesisEvent) => void) | null = null;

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
  emitBoundary(charIndex: number, name?: string): void;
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
    emitBoundary(charIndex: number, name = 'word') {
      const last = spoken[spoken.length - 1];
      last?.onboundary?.({ charIndex, name } as unknown as SpeechSynthesisEvent);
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
    setPillBadge: vi.fn(),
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

  it('extracts all non-code paragraphs, bullets, and inline <code> chips when a turn also contains a Powershell ms-code-block and grounding classes', () => {
    const turn = document.createElement('ms-chat-turn');
    const container = document.createElement('div');
    container.className = 'chat-turn-container model has-grounding has-code-block';
    container.setAttribute('data-turn-role', 'Model');

    const promptChunk = document.createElement('ms-prompt-chunk');
    const textChunk = document.createElement('ms-text-chunk');
    const cmark = document.createElement('ms-cmark-node');
    cmark.className = 'markdown-body grounding-enabled with-citations';

    const p1 = document.createElement('p');
    const groundedSpan = document.createElement('span');
    groundedSpan.className = 'grounding-segment';
    groundedSpan.textContent = 'Run ';
    const inlineCode = document.createElement('code');
    inlineCode.textContent = 'Get-Process';
    p1.append(groundedSpan, inlineCode, document.createTextNode(' to inspect active services [11][13].'));

    const ul = document.createElement('ul');
    const li1 = document.createElement('li');
    li1.textContent = 'Check memory usage carefully [5].';
    const li2 = document.createElement('li');
    const inlineFlag = document.createElement('code');
    inlineFlag.textContent = '-Force';
    li2.append(document.createTextNode('Use '), inlineFlag, document.createTextNode(' only when needed.'));
    ul.append(li1, li2);

    // Collapsible Powershell code block wrapped in mat-expansion-panel
    const codePanel = document.createElement('mat-expansion-panel');
    const codePanelHeader = document.createElement('mat-expansion-panel-header');
    codePanelHeader.textContent = 'Powershell';
    const codeBlock = document.createElement('ms-code-block');
    const pre = document.createElement('pre');
    const codeEl = document.createElement('code');
    codeEl.className = 'language-powershell';
    codeEl.textContent = 'Get-Process | Sort-Object CPU -Descending';
    pre.appendChild(codeEl);
    codeBlock.appendChild(pre);
    codePanel.append(codePanelHeader, codeBlock);

    const p2 = document.createElement('p');
    p2.textContent = 'That summarizes the diagnostics cleanly.';

    cmark.append(p1, ul, codePanel, p2);
    textChunk.appendChild(cmark);
    promptChunk.appendChild(textChunk);

    // Grounding source-chip bar & Google Search suggestions below the turn
    const groundingSources = document.createElement('ms-grounding-sources');
    const src1 = document.createElement('a');
    src1.href = 'https://socialblade.com/youtube';
    src1.textContent = 'socialblade.com';
    const src2 = document.createElement('a');
    src2.href = 'https://youtube.com/watch?v=123';
    src2.textContent = 'youtube.com';
    groundingSources.append(src1, src2);

    const searchEntry = document.createElement('ms-search-entry-point');
    const pill = document.createElement('a');
    pill.href = 'https://www.google.com/search?q=powershell+get-process';
    pill.textContent = 'powershell get-process cpu';
    searchEntry.appendChild(pill);

    container.append(promptChunk, groundingSources, searchEntry);
    turn.appendChild(container);
    document.body.appendChild(turn);

    // Even if passed an inner element, extractor scopes to the full ms-chat-turn
    const extracted = extractReadableTurnText(promptChunk, {
      skipCodeBlocks: true,
      announceSkippedCode: false,
    });
    expect(extracted.hasCodeBlocks).toBe(true);
    expect(extracted.skippedCodeBlockCount).toBe(1);
    expect(extracted.text.length).toBeGreaterThan(20);
    expect(extracted.text).toContain('Get-Process');
    expect(extracted.text).toContain('Check memory usage carefully');
    expect(extracted.text).toContain('-Force');
    expect(extracted.text).toContain('That summarizes the diagnostics cleanly.');
    expect(extracted.text).not.toContain('Sort-Object CPU');
    expect(extracted.text).not.toContain('Powershell');
    expect(extracted.text).not.toContain('socialblade.com');
    expect(extracted.text).not.toContain('youtube.com');
    expect(extracted.text).not.toContain('powershell get-process cpu');

    const spoken = normalizeMarkdownForSpeech(extracted.text, {
      skipCodeBlocks: true,
      announceSkippedCode: false,
    });
    expect(spoken).toContain('Run Get-Process to inspect active services.');
    expect(spoken).toContain('Check memory usage carefully.');
    expect(spoken).toContain('Use -Force only when needed.');
    expect(spoken).toContain('That summarizes the diagnostics cleanly.');
    expect(spoken).not.toMatch(/\[\d+\]/);
    expect(spoken).not.toContain(' .');

    turn.remove();
  });

  it('strips stacked inline footnote citations like [11][13] and [5]. cleanly without stray spaces', () => {
    const raw =
      'Channel revenue rose sharply [11][13]. Subscribers crossed 2M [5]. According to reports [11, 13], growth held steady [1-3]!';
    const cleaned = normalizeMarkdownForSpeech(raw);
    expect(cleaned).toBe(
      'Channel revenue rose sharply. Subscribers crossed 2M. According to reports, growth held steady!'
    );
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

  it('preserves active chunk and word-aligned boundary on mid-playback rate/pitch/voice changes and stays paused when changed while paused', () => {
    const voiceA = createFakeVoice({
      name: 'Voice A',
      voiceURI: 'voice-a',
      lang: 'en-US',
      localService: true,
    });
    const voiceB = createFakeVoice({
      name: 'Voice B',
      voiceURI: 'voice-b',
      lang: 'en-US',
      localService: true,
    });
    const harness = createMockSynth([voiceA, voiceB]);
    const engine = new SpeechEngine({
      synth: harness.synth,
      UtteranceCtor: MockUtterance as unknown as typeof SpeechSynthesisUtterance,
      getUserLocale: () => 'en-US',
    });

    const chunk0 = 'Opening sentence one.';
    const chunk1 = 'The quick brown fox jumps gracefully over the lazy sleeping dog.';
    const chunk2 = 'Closing conclusion paragraph.';

    engine.setVoice(voiceA.voiceURI);
    engine.play([chunk0, chunk1, chunk2], 0);
    harness.finishLatest(); // advance to chunk 1
    expect(engine.getState().chunkIndex).toBe(1);

    // Emit boundary mid-word inside "jumps" (index 22 -> word "jumps" starts at 20)
    const jumpsStart = chunk1.indexOf('jumps');
    harness.emitBoundary(jumpsStart + 2, 'word');
    expect(engine.getState().chunkCharOffset).toBe(jumpsStart);

    // Changing rate while playing resumes from chunk 1 at "jumps..." (NEVER chunk 0 and NEVER slicing a word)
    engine.setRate(1.5);
    expect(engine.getState().status).toBe('playing');
    expect(engine.getState().chunkIndex).toBe(1);
    const rateUtter = harness.spoken[harness.spoken.length - 1];
    expect(rateUtter.rate).toBe(1.5);
    expect(rateUtter.text).toBe('jumps gracefully over the lazy sleeping dog.');

    // Subsequent boundary inside the sliced utterance accumulates relative to baseOffset ("over" starts at offset 17 in slice)
    const overInSlice = rateUtter.text.indexOf('over');
    harness.emitBoundary(overInSlice + 1, 'word');
    expect(engine.getState().chunkCharOffset).toBe(chunk1.indexOf('over'));

    // Changing pitch & voice mid-playback continues from "over..." (still chunk 1)
    engine.setPitch(1.2);
    expect(engine.getState().chunkIndex).toBe(1);
    expect(harness.spoken[harness.spoken.length - 1].text).toBe('over the lazy sleeping dog.');
    expect(harness.spoken[harness.spoken.length - 1].pitch).toBe(1.2);

    engine.setVoice(voiceB.voiceURI);
    expect(engine.getState().chunkIndex).toBe(1);
    expect(harness.spoken[harness.spoken.length - 1].voice).toBe(voiceB);
    expect(harness.spoken[harness.spoken.length - 1].text).toBe('over the lazy sleeping dog.');

    // Pause and change rate/pitch/voice -> stays paused at the EXACT same chunk & word offset without speaking
    engine.pause();
    const spokenCountBeforePausedChange = harness.spoken.length;
    engine.setRate(1.75);
    engine.setPitch(0.95);
    engine.setVoice(voiceA.voiceURI);

    expect(engine.getState().status).toBe('paused');
    expect(engine.getState().chunkIndex).toBe(1);
    expect(engine.getState().chunkCharOffset).toBe(chunk1.indexOf('over'));
    expect(harness.spoken.length).toBe(spokenCountBeforePausedChange);

    // Resuming picks up from exact saved position with the updated rate/pitch/voice
    engine.resume();
    expect(engine.getState().status).toBe('playing');
    const resumedUtter = harness.spoken[harness.spoken.length - 1];
    expect(resumedUtter.rate).toBe(1.75);
    expect(resumedUtter.pitch).toBe(0.95);
    expect(resumedUtter.voice).toBe(voiceA);
    expect(resumedUtter.text).toBe('over the lazy sleeping dog.');

    // Graceful fallback when browser/voice emits no boundary events -> stays on active chunk 2, offset 0
    harness.finishLatest(); // advance to chunk 2
    expect(engine.getState().chunkIndex).toBe(2);
    expect(engine.getState().chunkCharOffset).toBe(0);
    engine.setRate(1.25);
    expect(engine.getState().chunkIndex).toBe(2);
    expect(harness.spoken[harness.spoken.length - 1].text).toBe(chunk2);

    engine.dispose();
  });

  it('weights timeline offsets by chunk length, scales duration with rate, and seeks accurately while playing or paused', () => {
    const shortHeading = 'Summary'; // 7 chars
    const longBodyA =
      'This long analytical paragraph provides substantial detail about architecture, layout invariants, and performance tradeoffs across every subsystem.'; // 145 chars
    const longBodyB =
      'Finally we verify cleanup lifecycles, zero innerHTML compliance, and deterministic timeline seeking under variable playback speeds.'; // 131 chars
    const chunks = [shortHeading, longBodyA, longBodyB];

    const timeline = buildSpeechTimeline(chunks);
    expect(timeline.totalChars).toBe(shortHeading.length + longBodyA.length + longBodyB.length);
    expect(timeline.segments[0].startChar).toBe(0);
    expect(timeline.segments[0].endChar).toBe(shortHeading.length);
    expect(timeline.segments[1].startChar).toBe(shortHeading.length);
    expect(timeline.segments[2].startChar).toBe(shortHeading.length + longBodyA.length);

    // At 10% progress, a weighted timeline is ALREADY inside chunk 1 (not stuck in short heading!)
    const target10 = resolveSeekTarget(timeline, chunks, 0.1);
    expect(target10.chunkIndex).toBe(1);
    expect(target10.charOffset).toBeGreaterThan(0);
    // Word alignment never slices a word in half
    expect(alignToWordStart('hello world again', 8)).toBe(6);

    // Duration scales inversely with rate
    const dur1x = estimateDurationSec(timeline.totalChars, 1.0);
    const dur2x = estimateDurationSec(timeline.totalChars, 2.0);
    expect(dur1x).toBeCloseTo(timeline.totalChars / BASE_CHARS_PER_SEC, 5);
    expect(dur2x).toBeCloseTo(dur1x / 2, 5);
    expect(formatDuration(165)).toBe('2:45');
    expect(formatDuration(18)).toBe('0:18');

    const harness = createMockSynth([
      createFakeVoice({ name: 'Local', voiceURI: 'local', lang: 'en-US', localService: true }),
    ]);
    let nowMs = 1000;
    const engine = new SpeechEngine({
      synth: harness.synth,
      UtteranceCtor: MockUtterance as unknown as typeof SpeechSynthesisUtterance,
      now: () => nowMs,
    });

    engine.setRate(1.0);
    engine.play(chunks, 0);
    const totalAt1x = engine.getState().totalDurationSec;
    expect(totalAt1x).toBeCloseTo(dur1x, 5);

    // Seeking to 65% while playing jumps directly into chunk 2 at a word start
    engine.seekToProgress(0.65);
    expect(engine.getState().status).toBe('playing');
    expect(engine.getState().chunkIndex).toBe(2);
    const seekUtter = harness.spoken[harness.spoken.length - 1];
    expect(longBodyB.endsWith(seekUtter.text)).toBe(true);
    expect(longBodyB.startsWith(seekUtter.text) || longBodyB[longBodyB.indexOf(seekUtter.text) - 1] === ' ').toBe(true);

    // Rate change scales total & elapsed duration immediately while keeping chunkIndex
    const elapsedAt1x = engine.getState().elapsedSec;
    engine.setRate(2.0);
    expect(engine.getState().totalDurationSec).toBeCloseTo(totalAt1x / 2, 5);
    expect(engine.getState().elapsedSec).toBeCloseTo(elapsedAt1x / 2, 2);

    // Pausing and scrubbing moves position cleanly and stays paused until Play
    engine.pause();
    const spokenBeforeScrub = harness.spoken.length;
    engine.seekToProgress(0.25);
    expect(engine.getState().status).toBe('paused');
    expect(engine.getState().chunkIndex).toBe(1);
    expect(harness.spoken.length).toBe(spokenBeforeScrub);

    engine.resume();
    expect(engine.getState().status).toBe('playing');
    expect(engine.getState().chunkIndex).toBe(1);
    expect(harness.spoken.length).toBe(spokenBeforeScrub + 1);

    // Without boundary events, elapsed time advances smoothly over wall-clock ticks
    nowMs += 2000;
    expect(engine.getState().elapsedSec).toBeGreaterThan(0);

    engine.dispose();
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

  it('attaches speaker button to the bottom action bar (not floating side options), avoids duplicates on re-renders, debounces speed slider, and scrubs via mini-player', async () => {
    vi.useFakeTimers();
    try {
      const turn = document.createElement('ms-chat-turn');
      const inner = document.createElement('div');
      inner.setAttribute('data-turn-role', 'Model');

      // Floating side hover options bar BEFORE reply body (must NOT receive speaker button)
      const sideOptions = document.createElement('ms-chat-turn-options');
      sideOptions.className = 'turn-options';
      const sideMoreBtn = document.createElement('button');
      sideMoreBtn.setAttribute('aria-label', 'More options');
      sideMoreBtn.textContent = 'more_vert';
      sideOptions.appendChild(sideMoreBtn);

      const p1 = document.createElement('p');
      p1.textContent = 'First detailed paragraph explaining the system architecture in full depth.';
      const p2 = document.createElement('p');
      p2.textContent = 'Second detailed paragraph explaining how the scrub timeline works cleanly.';

      // Bottom action bar: Copy, More, Thumbs Up, Thumbs Down, 1:55 PM
      const bottomBar = document.createElement('div');
      bottomBar.className = 'turn-footer actions-container';
      const copyBtn = document.createElement('button');
      copyBtn.setAttribute('aria-label', 'Copy');
      copyBtn.textContent = 'content_copy';
      const thumbsUp = document.createElement('button');
      thumbsUp.setAttribute('aria-label', 'Good response');
      thumbsUp.textContent = 'thumb_up';
      const thumbsDown = document.createElement('button');
      thumbsDown.setAttribute('aria-label', 'Bad response');
      thumbsDown.textContent = 'thumb_down';
      const timeEl = document.createElement('span');
      timeEl.className = 'turn-timestamp';
      timeEl.textContent = '1:55 PM';
      bottomBar.append(copyBtn, thumbsUp, thumbsDown, timeEl);

      inner.append(sideOptions, p1, p2, bottomBar);
      turn.appendChild(inner);
      document.body.appendChild(turn);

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

      // Speaker button is mounted inside the bottom action bar (before timestamp), NOT inside ms-chat-turn-options
      const speakerBtn = turn.querySelector<HTMLButtonElement>('button[data-aispp-turn-action="read-aloud"]');
      expect(speakerBtn).not.toBeNull();
      expect(bottomBar.contains(speakerBtn!)).toBe(true);
      expect(sideOptions.contains(speakerBtn!)).toBe(false);
      expect(speakerBtn!.nextElementSibling).toBe(timeEl);

      // Simulated Angular DOM mutation/re-render never duplicates the speaker button
      const extraNode = document.createElement('span');
      extraNode.textContent = 'updated';
      inner.appendChild(extraNode);
      await vi.advanceTimersByTimeAsync(150);
      expect(turn.querySelectorAll('button[data-aispp-turn-action="read-aloud"]').length).toBe(1);

      // Start playback via speaker button -> mini-player mounts with scrub slider + time readouts
      speakerBtn!.click();
      expect(uiHarness.toasts.length).toBe(0);
      const dock = uiHarness.panels.get('read-aloud:player-dock');
      expect(dock).toBeDefined();

      const scrubSlider = dock!.querySelector<HTMLInputElement>('.aispp-ra-scrub-slider');
      const speedSlider = dock!.querySelector<HTMLInputElement>('.aispp-ra-speed-mini');
      const speedChip = dock!.querySelector<HTMLButtonElement>('.aispp-ra-chip-mono');
      const times = dock!.querySelectorAll<HTMLSpanElement>('.aispp-ra-time');
      expect(scrubSlider).not.toBeNull();
      expect(speedSlider).not.toBeNull();
      expect(times.length).toBe(2);
      expect(times[1].textContent).not.toBe('0:00');

      // Dragging speed slider updates readout immediately WITHOUT spamming speechSynthesis.cancel()
      const cancelCallsBeforeDrag = synthHarness.cancelSpy.mock.calls.length;
      speedSlider!.value = '1.35';
      speedSlider!.dispatchEvent(new Event('input', { bubbles: true }));
      speedSlider!.value = '1.45';
      speedSlider!.dispatchEvent(new Event('input', { bubbles: true }));
      expect(speedChip!.textContent).toBe('1.45x');
      expect(synthHarness.cancelSpy.mock.calls.length).toBe(cancelCallsBeforeDrag);

      // After 120ms idle, debounced rate commits once
      await vi.advanceTimersByTimeAsync(130);
      expect(synthHarness.cancelSpy.mock.calls.length).toBe(cancelCallsBeforeDrag + 1);
      expect(synthHarness.spoken[synthHarness.spoken.length - 1].rate).toBe(1.45);

      // Scrubbing via scrub slider seeks playback cleanly
      scrubSlider!.value = '600';
      scrubSlider!.dispatchEvent(new Event('input', { bubbles: true }));
      scrubSlider!.dispatchEvent(new Event('change', { bubbles: true }));
      expect(synthHarness.spoken.length).toBeGreaterThanOrEqual(2);

      // Disposing removes speaker button, style, and mini-player cleanly
      await manager.setEnabled('read-aloud', false);
      expect(turn.querySelectorAll('button[data-aispp-turn-action="read-aloud"]').length).toBe(0);
      expect(uiHarness.panels.size).toBe(0);

      await manager.disposeAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it('regression: injects exactly 1 button in the real bottom footer bar (never header/Thought/floating margin) and reads full reply skipping Thought + fenced <> Text block', async () => {
    vi.useFakeTimers();
    try {
      // Exact nested DOM shape from 2026-12-23 live bug report:
      // - Outer ms-chat-turn with nested [data-turn-role="Model"] wrapper
      // - Header: "Model · 3:32 PM" inside .turn-header + .actions-container
      // - Floating side ms-chat-turn-options positioned absolutely in middle-right margin
      // - Nested ms-thought-chunk ("Thought")
      // - Multiple paragraphs + bullet list + inline <code> chips
      // - Nested ms-code-block ("<> Text" + <pre><code>...</code></pre>)
      // - Final paragraph
      // - Bottom footer action bar: [Edit] [Rerun] [Copy] [More] [thumb_up_off_alt] [thumb_down_off_alt]  3:32 PM · 16.0s
      const outerTurn = document.createElement('ms-chat-turn');
      const outerContainer = document.createElement('div');
      outerContainer.className = 'chat-turn-container model has-thought-panel';
      outerContainer.setAttribute('data-turn-role', 'Model');

      const headerActions = document.createElement('div');
      headerActions.className = 'actions-container turn-header';
      const authorLabel = document.createElement('span');
      authorLabel.className = 'author-label';
      authorLabel.textContent = 'Model · 3:32 PM';
      const headerMoreBtn = document.createElement('button');
      headerMoreBtn.setAttribute('aria-label', 'More options');
      headerMoreBtn.textContent = 'more_vert';
      headerActions.append(authorLabel, headerMoreBtn);

      const floatingSideBar = document.createElement('ms-chat-turn-options');
      floatingSideBar.style.position = 'absolute';
      const sideCopyBtn = document.createElement('button');
      sideCopyBtn.setAttribute('aria-label', 'Copy');
      sideCopyBtn.textContent = 'content_copy';
      floatingSideBar.appendChild(sideCopyBtn);

      // Nested inner model-role container (must NOT cause a 2nd button)
      const nestedContent = document.createElement('div');
      nestedContent.setAttribute('data-turn-role', 'Model');
      nestedContent.className = 'model-prompt-container';

      const thoughtChunk = document.createElement('ms-thought-chunk');
      const thoughtPanel = document.createElement('mat-expansion-panel');
      const thoughtHeader = document.createElement('mat-expansion-panel-header');
      thoughtHeader.textContent = 'Thought';
      const thoughtBody = document.createElement('p');
      thoughtBody.textContent = 'Internal chain of thought that must never be read aloud.';
      thoughtPanel.append(thoughtHeader, thoughtBody);
      thoughtChunk.appendChild(thoughtPanel);

      const p1 = document.createElement('p');
      p1.textContent = 'Great idea — super clean way to tell old handoff chats apart in your History sidebar.';

      const p2 = document.createElement('p');
      const codePrefix = document.createElement('code');
      codePrefix.textContent = '[TRANSFERRED]';
      p2.append(
        document.createTextNode('One nice detail: make the prefix editable, default '),
        codePrefix,
        document.createTextNode(', and skip if already prefixed [11][13].')
      );

      const ul = document.createElement('ul');
      const li1 = document.createElement('li');
      const li1Code = document.createElement('code');
      li1Code.textContent = 'handoff-workflow';
      li1.append(document.createTextNode('Model: Gemini Helium across adapter and '), li1Code, document.createTextNode('.'));
      const li2 = document.createElement('li');
      li2.textContent = 'Chat: New chat.';
      const li3 = document.createElement('li');
      li3.textContent = 'Screenshots: No.';
      ul.append(li1, li2, li3);

      const codeBlock = document.createElement('ms-code-block');
      const codeHdr = document.createElement('header');
      codeHdr.textContent = '<> Text';
      const codeCopyBtn = document.createElement('button');
      codeCopyBtn.setAttribute('aria-label', 'Copy code');
      codeCopyBtn.textContent = 'content_copy';
      codeHdr.appendChild(codeCopyBtn);
      const pre = document.createElement('pre');
      const codeEl = document.createElement('code');
      codeEl.textContent = 'Add an optional rename-chat prefix toggle.\nDO NOT read this block aloud.';
      pre.appendChild(codeEl);
      codeBlock.append(codeHdr, pre);

      const p3 = document.createElement('p');
      p3.textContent = 'Once Antigravity finishes, reload the extension and refresh AI Studio.';

      nestedContent.append(thoughtChunk, p1, p2, ul, codeBlock, p3);

      // Real bottom footer action bar with nested feedback wrapper & compound timestamp
      const footerBar = document.createElement('div');
      footerBar.className = 'bottom-row';
      const editBtn = document.createElement('button');
      editBtn.setAttribute('aria-label', 'Edit');
      editBtn.textContent = 'edit';
      const rerunBtn = document.createElement('button');
      rerunBtn.setAttribute('aria-label', 'Rerun');
      rerunBtn.textContent = 'auto_awesome';
      const copyBtn = document.createElement('button');
      copyBtn.setAttribute('aria-label', 'Copy');
      copyBtn.textContent = 'content_copy';
      const moreBtn = document.createElement('button');
      moreBtn.setAttribute('aria-label', 'More options');
      moreBtn.textContent = 'more_vert';
      const feedbackWrap = document.createElement('div');
      feedbackWrap.className = 'feedback-buttons';
      const thumbUpBtn = document.createElement('button');
      thumbUpBtn.setAttribute('aria-label', 'Thumbs up');
      const thumbUpIcon = document.createElement('mat-icon');
      thumbUpIcon.textContent = 'thumb_up_off_alt';
      thumbUpBtn.appendChild(thumbUpIcon);
      const thumbDownBtn = document.createElement('button');
      thumbDownBtn.setAttribute('aria-label', 'Thumbs down');
      const thumbDownIcon = document.createElement('mat-icon');
      thumbDownIcon.textContent = 'thumb_down_off_alt';
      thumbDownBtn.appendChild(thumbDownIcon);
      feedbackWrap.append(thumbUpBtn, thumbDownBtn);
      const footerTime = document.createElement('span');
      footerTime.textContent = '3:32 PM · 16.0s';
      footerBar.append(editBtn, rerunBtn, copyBtn, moreBtn, feedbackWrap, footerTime);

      outerContainer.append(headerActions, floatingSideBar, nestedContent, footerBar);
      outerTurn.appendChild(outerContainer);

      // Plant a stale duplicate button & stale fallback bar inside the turn to ensure cleanup
      const staleDup = document.createElement('button');
      staleDup.setAttribute('data-aispp-turn-action', 'read-aloud');
      headerActions.appendChild(staleDup);
      const staleFallback = document.createElement('div');
      staleFallback.setAttribute('data-aispp-turn-fallback-bar', 'read-aloud');
      nestedContent.appendChild(staleFallback);

      document.body.appendChild(outerTurn);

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

      // Strictly 1 speaker button, inside bottom footer bar right after feedbackWrap & before timestamp
      const allBtns = document.querySelectorAll<HTMLButtonElement>('button[data-aispp-turn-action="read-aloud"]');
      expect(allBtns.length).toBe(1);
      const btn = allBtns[0];
      expect(footerBar.contains(btn)).toBe(true);
      expect(btn.parentElement).toBe(footerBar);
      expect(btn.previousElementSibling).toBe(feedbackWrap);
      expect(btn.nextElementSibling).toBe(footerTime);
      expect(headerActions.contains(btn)).toBe(false);
      expect(floatingSideBar.contains(btn)).toBe(false);
      expect(thoughtChunk.contains(btn)).toBe(false);
      expect(codeBlock.contains(btn)).toBe(false);
      expect(document.querySelectorAll('[data-aispp-turn-fallback-bar="read-aloud"]').length).toBe(0);

      // Re-running DOM sync / mutation observation never duplicates it
      const extraMutation = document.createElement('span');
      extraMutation.textContent = 'angular rehydrate';
      nestedContent.appendChild(extraMutation);
      await vi.advanceTimersByTimeAsync(150);
      expect(document.querySelectorAll('button[data-aispp-turn-action="read-aloud"]').length).toBe(1);

      // Clicking reads ALL non-code paragraphs, keeps inline <code>, skips Thought + <> Text block + [11][13]
      btn.click();
      expect(uiHarness.toasts).not.toContain('Nothing to read in this reply (code blocks skipped).');
      expect(synthHarness.spoken.length).toBeGreaterThan(0);

      const spokenFull = synthHarness.spoken.map((u) => u.text).join(' ');
      // Play all chunks through to verify complete text
      while (synthHarness.spoken.length < 20) {
        const before = synthHarness.spoken.length;
        synthHarness.finishLatest();
        if (synthHarness.spoken.length === before) break;
      }
      const completeText = synthHarness.spoken.map((u) => u.text).join(' ');
      expect(spokenFull.length).toBeGreaterThan(0);
      expect(completeText).toContain('Great idea');
      expect(completeText).toContain('[TRANSFERRED]');
      expect(completeText).toContain('handoff-workflow');
      expect(completeText).toContain('Chat: New chat.');
      expect(completeText).toContain('Screenshots: No.');
      expect(completeText).toContain('Once Antigravity finishes');
      expect(completeText).not.toContain('Internal chain of thought');
      expect(completeText).not.toContain('DO NOT read this block aloud');
      expect(completeText).not.toContain('<> Text');
      expect(completeText).not.toContain('[11]');
      expect(completeText).not.toContain('[13]');
      expect(completeText).not.toContain('3:32 PM');

      // Dispose removes button and cancels speech cleanly
      await manager.setEnabled('read-aloud', false);
      expect(document.querySelectorAll('button[data-aispp-turn-action="read-aloud"]').length).toBe(0);
      expect(synthHarness.cancelSpy).toHaveBeenCalled();

      await manager.disposeAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it('supports Alt+R hotkey state transitions (idle -> play latest -> pause -> resume), ignores Ctrl+Alt+R / AltGraph, and exposes shortcut metadata', async () => {
    const turn1 = buildModelTurnDom({ paragraphs: ['Older model reply.'] });
    const turn2 = buildModelTurnDom({ paragraphs: ['Latest completed model reply for Alt+R.'] });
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

    // Read Latest Reply quick action carries Alt+R shortcut for both ⋮ menu and Alt+K palette
    expect(uiHarness.quickActions.get('read-aloud:read-latest')?.shortcut).toBe('Alt+R');

    // Ctrl+Alt+R must be ignored
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true, ctrlKey: true, cancelable: true })
    );
    expect(synthHarness.spoken.length).toBe(0);

    // AltGraph+R must be ignored
    const altGraphEv = new KeyboardEvent('keydown', {
      key: 'r',
      code: 'KeyR',
      altKey: true,
      cancelable: true,
    });
    vi.spyOn(altGraphEv, 'getModifierState').mockImplementation((key) => key === 'AltGraph');
    window.dispatchEvent(altGraphEv);
    expect(synthHarness.spoken.length).toBe(0);

    // 1. Idle -> Alt+R plays latest completed model reply and mounts mini-player
    const playEv = new KeyboardEvent('keydown', {
      key: 'r',
      code: 'KeyR',
      altKey: true,
      cancelable: true,
    });
    window.dispatchEvent(playEv);
    expect(playEv.defaultPrevented).toBe(true);
    expect(synthHarness.spoken.length).toBe(1);
    expect(synthHarness.spoken[0].text).toBe('Latest completed model reply for Alt+R.');
    expect(uiHarness.panels.size).toBe(1);

    const dock = uiHarness.panels.get('read-aloud:player-dock')!;
    const playPauseBtn = dock.querySelector<HTMLButtonElement>('.aispp-ra-btn-primary');
    expect(playPauseBtn?.title).toBe('Pause (Alt+R)');

    // 2. Playing -> Alt+R pauses speech while keeping mini-player mounted
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true, cancelable: true })
    );
    expect(uiHarness.panels.size).toBe(1);
    expect(playPauseBtn?.title).toBe('Resume (Alt+R)');

    // 3. Paused -> Alt+R resumes speech cleanly
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true, cancelable: true })
    );
    expect(synthHarness.spoken.length).toBe(2);
    expect(synthHarness.spoken[1].text).toBe('Latest completed model reply for Alt+R.');
    expect(playPauseBtn?.title).toBe('Pause (Alt+R)');

    // Disabling plugin cleans up Alt+R listener
    await manager.setEnabled('read-aloud', false);
    const spokenBeforeDisabledPress = synthHarness.spoken.length;
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true, cancelable: true })
    );
    expect(synthHarness.spoken.length).toBe(spokenBeforeDisabledPress);

    await manager.disposeAll();
  });
});
