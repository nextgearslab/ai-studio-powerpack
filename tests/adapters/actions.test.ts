import { describe, expect, it, vi } from 'vitest';
import {
  dismissQuotaModal,
  getLastResponseText,
  listAvailableModels,
  rerunLastTurn,
  setPromptText,
  switchModel,
  waitForStreamComplete,
} from '../../src/adapters/aistudio/actions';
import {
  extractResetCountdownText,
  findLockoutAlertSignals,
  inspectTurnError,
  normalizeModelId,
  readModelForMeter,
} from '../../src/adapters/aistudio/selectors';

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

  it('reads unnumbered Gemini codenames, detects all 4 lockout signals, and extracts reset countdowns', () => {
    document.body.textContent = '';

    const sel = document.createElement('ms-model-selector');
    sel.textContent = 'Gemini Helium';
    document.body.appendChild(sel);
    expect(readModelForMeter('unknown')).toBe('gemini-helium');

    expect(
      extractResetCountdownText(
        'Quota exceeded: you have reached the daily limit of requests for this model (resets in 16 hours, 56 minutes).'
      )
    ).toBe('16h 56m');

    const modal = document.createElement('mat-dialog-container');
    modal.textContent =
      "You've reached your Google AI Pro limit. Upgrade to Google AI Ultra or use your own paid API key to continue.";
    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');
    const err = document.createElement('div');
    err.className = 'model-error';
    err.textContent = "You've reached your rate limit. Please try again later.";
    turn.appendChild(err);
    document.body.append(modal, turn);

    const signals = findLockoutAlertSignals();
    expect(signals.some((s) => s.surface === 'modal' && s.kind === 'daily')).toBe(true);
    expect(signals.some((s) => s.surface === 'turn_error' && s.kind === 'rate')).toBe(true);
    expect(inspectTurnError(turn)).toMatchObject({
      isError: true,
      kind: 'rate',
      surface: 'turn_error',
    });
  });

  it('lists models, switches model cleanly, dismisses quota modal, and clicks Rerun this turn', async () => {
    document.body.textContent = '';

    const modelWrap = document.createElement('ms-model-selector');
    const triggerBtn = document.createElement('button');
    triggerBtn.textContent = 'Gemini 4 Neon';
    modelWrap.appendChild(triggerBtn);

    const overlay = document.createElement('div');
    overlay.className = 'cdk-overlay-container';
    document.body.append(modelWrap, overlay);

    const openMenu = () => {
      overlay.textContent = '';
      const opt1 = document.createElement('mat-option');
      opt1.textContent = 'Gemini 4 Neon';
      opt1.addEventListener('click', () => {
        triggerBtn.textContent = 'Gemini 4 Neon';
        overlay.textContent = '';
      });
      const opt2 = document.createElement('mat-option');
      opt2.textContent = 'Gemini Helium';
      opt2.addEventListener('click', () => {
        triggerBtn.textContent = 'Gemini Helium';
        overlay.textContent = '';
      });
      overlay.append(opt1, opt2);
    };
    triggerBtn.addEventListener('click', openMenu);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') overlay.textContent = '';
    });

    const models = await listAvailableModels();
    expect(models.map((m) => m.id)).toEqual(['gemini-4-neon', 'gemini-helium']);
    // Menu must not remain stuck open
    expect(overlay.children.length).toBe(0);

    const switched = await switchModel('gemini-helium');
    expect(switched).toBe(true);
    expect(readModelForMeter('unknown')).toBe('gemini-helium');

    // Dismiss quota modal
    const modal = document.createElement('mat-dialog-container');
    modal.textContent = "You've reached your Google AI Pro limit.";
    const closeBtn = document.createElement('button');
    closeBtn.setAttribute('aria-label', 'Close');
    const closeSpy = vi.fn(() => modal.remove());
    closeBtn.addEventListener('click', closeSpy);
    modal.appendChild(closeBtn);
    document.body.appendChild(modal);

    expect(await dismissQuotaModal()).toBe(true);
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // Rerun this turn button
    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');
    const rerunBtn = document.createElement('button');
    rerunBtn.setAttribute('aria-label', 'Rerun this turn');
    const rerunSpy = vi.fn();
    rerunBtn.addEventListener('click', rerunSpy);
    turn.appendChild(rerunBtn);
    document.body.appendChild(turn);

    expect(await rerunLastTurn({ turnEl: turn })).toBe(true);
    expect(rerunSpy).toHaveBeenCalledTimes(1);
  });

  it('extracts canonical subtitle model ID from sidebar DOM and normalizes Gemini 4 aliases', () => {
    document.body.textContent = '';

    // Exact AI Studio right-sidebar card structure where adjacent elements concatenate in .textContent:
    // "Gemini Neongemini-4-neonFaster, more intelligent with top-tier reasoning..."
    const selector = document.createElement('ms-model-selector');
    const cardBtn = document.createElement('button');
    cardBtn.className = 'model-selector-card';
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = 'Gemini Neon';
    const subtitle = document.createElement('div');
    subtitle.className = 'subtitle';
    subtitle.textContent = 'gemini-4-neon';
    const desc = document.createElement('div');
    desc.className = 'description';
    desc.textContent = 'Faster, more intelligent with top-tier reasoning';
    cardBtn.append(title, subtitle, desc);
    selector.appendChild(cardBtn);
    document.body.appendChild(selector);

    expect(cardBtn.textContent).toBe(
      'Gemini Neongemini-4-neonFaster, more intelligent with top-tier reasoning'
    );
    expect(readModelForMeter('unknown')).toBe('gemini-4-neon');

    // Also check Gemini Hydrogen & Gemini Helium cards
    title.textContent = 'Gemini Hydrogen';
    subtitle.textContent = 'gemini-4-hydrogen';
    expect(readModelForMeter('unknown')).toBe('gemini-4-hydrogen');

    title.textContent = 'Gemini Helium';
    subtitle.textContent = 'gemini-helium';
    expect(readModelForMeter('unknown')).toBe('gemini-helium');

    // Canonical alias normalization
    expect(normalizeModelId('Gemini Neon')).toBe('gemini-4-neon');
    expect(normalizeModelId('gemini-neon')).toBe('gemini-4-neon');
    expect(normalizeModelId('models/gemini-neon')).toBe('gemini-4-neon');
    expect(normalizeModelId('Gemini 4 Neon')).toBe('gemini-4-neon');
    expect(normalizeModelId('Gemini Hydrogen')).toBe('gemini-4-hydrogen');
    expect(normalizeModelId('gemini-hydrogen')).toBe('gemini-4-hydrogen');
    expect(normalizeModelId('Gemini Carbon')).toBe('gemini-4-carbon');
    expect(normalizeModelId('gemini-carbon')).toBe('gemini-4-carbon');
    expect(normalizeModelId('Gemini Argon')).toBe('gemini-4-argon');
    expect(normalizeModelId('gemini-argon')).toBe('gemini-4-argon');
    expect(normalizeModelId('Gemini Helium')).toBe('gemini-helium');
    expect(normalizeModelId('gemini-3-neon')).toBe('gemini-3-neon');
  });
});
