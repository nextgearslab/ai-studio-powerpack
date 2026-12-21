import { describe, expect, it, vi } from 'vitest';
import {
  getLastResponseText,
  setPromptText,
  waitForStreamComplete,
} from '../../src/adapters/aistudio/actions';

describe('AI Studio Adapter Actions', () => {
  it('writes Angular-safe prompt text and dispatches input + change events', async () => {
    document.body.textContent = '';
    const box = document.createElement('ms-prompt-box');
    const ta = document.createElement('textarea');
    ta.setAttribute('placeholder', 'Type something');
    box.appendChild(ta);
    document.body.appendChild(box);

    const inputSpy = vi.fn();
    const changeSpy = vi.fn();
    ta.addEventListener('input', inputSpy);
    ta.addEventListener('change', changeSpy);

    const ok = await setPromptText('Hello Gemini', { el: ta });
    expect(ok).toBe(true);
    expect(ta.value).toBe('Hello Gemini');
    expect(inputSpy).toHaveBeenCalledTimes(1);
    expect(changeSpy).toHaveBeenCalledTimes(1);
  });

  it('extracts latest model turn response and respects AbortSignal in waitForStreamComplete', async () => {
    document.body.textContent = '';
    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');
    const p = document.createElement('p');
    p.textContent = 'Final handoff summary';
    turn.appendChild(p);
    document.body.appendChild(turn);

    expect(getLastResponseText({ raw: true })).toBe('Final handoff summary');

    const ac = new AbortController();
    ac.abort();
    const res = await waitForStreamComplete({ signal: ac.signal });
    expect(res.completed).toBe(false);
  });
});
