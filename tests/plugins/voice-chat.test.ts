import { describe, expect, it } from 'vitest';
import { extractCleanResponse } from '../../src/adapters/aistudio/selectors';
import { chunkTextForSpeech } from '../../src/plugins/voice-chat/tts';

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
