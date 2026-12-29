import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cancelActiveDomPicker,
  extractSanitizedElementTree,
  startSanitizedDomPicker,
} from '../../src/adapters/aistudio';

describe('Sanitized 1-Click DOM Picker (dom-picker.ts)', () => {
  afterEach(() => {
    cancelActiveDomPicker();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('extracts up to 8 sanitized ancestor levels, strips _ngcontent/_nghost classes, captures only safe fields & icons, and NEVER leaks text or input values', () => {
    const outer = document.createElement('ms-chat-turn');
    outer.className = 'turn-host _nghost-ng-c123456';
    outer.setAttribute('data-turn-role', 'Model');

    const card = document.createElement('div');
    card.className = 'turn-card _ngcontent-ng-c123456 ng-star-inserted';
    card.setAttribute('role', 'article');
    card.setAttribute('data-test-id', 'model-turn-card');

    const prose = document.createElement('p');
    prose.textContent = 'TOP SECRET CHAT RESPONSE WITH PASSWORD 889900';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'prompt-search _ngcontent-ng-c999';
    input.setAttribute('placeholder', 'Search turns');
    input.setAttribute('aria-label', 'Filter for alice@secret.org on /prompts/1AbCdEfGhIjKlMnOp');
    input.setAttribute('data-test-id', 'turn-filter-input');
    input.setAttribute('tabindex', '0');
    input.value = 'PRIVATE_SECRET_INPUT_VALUE_42';

    const footer = document.createElement('div');
    footer.className = 'footer-bar _ngcontent-ng-c123456';

    const btn1 = document.createElement('button');
    btn1.type = 'button';
    btn1.className = 'action-btn _ngcontent-ng-c123456';
    btn1.setAttribute('aria-label', 'Good response');
    btn1.setAttribute('role', 'button');
    btn1.setAttribute('tabindex', '0');
    btn1.setAttribute('data-test-id', 'thumb-up-btn');
    btn1.style.cursor = 'pointer';
    const icon1 = document.createElement('span');
    icon1.className = 'google-symbols _ngcontent-ng-c123456';
    icon1.textContent = 'thumb_up';
    const label1 = document.createElement('span');
    label1.textContent = 'DO_NOT_CAPTURE_ARBITRARY_SPAN_TEXT';
    btn1.append(icon1, label1);

    const btn2 = document.createElement('button');
    btn2.type = 'button';
    btn2.className = 'more-btn _ngcontent-ng-c777';
    btn2.setAttribute('aria-label', 'More options');
    const icon2 = document.createElement('span');
    icon2.className = 'material-symbols-outlined';
    icon2.textContent = 'more_vert';
    btn2.appendChild(icon2);

    footer.append(btn1, btn2);
    card.append(prose, input, footer);
    outer.appendChild(card);
    document.body.appendChild(outer);

    // 1. Inspecting button captures sanitized chain + nearby sibling buttons, never arbitrary text
    const btnPayload = extractSanitizedElementTree(btn1, {
      pathname: '/prompts/1AbCdEfGhIjKlMnOpQr',
    });

    expect(btnPayload.route).toBe('/prompts/<redacted>');
    expect(btnPayload.levels).toBe(btnPayload.chain.length);
    expect(btnPayload.levels).toBeLessThanOrEqual(8);

    const clickedNode = btnPayload.chain[0];
    expect(clickedNode.tag).toBe('button');
    expect(clickedNode.cls).toBe('action-btn');
    expect(clickedNode.cls).not.toContain('_ngcontent');
    expect(clickedNode.role).toBe('button');
    expect(clickedNode.tab).toBe('0');
    expect(clickedNode.cursor).toBe('pointer');
    expect(clickedNode.aria).toBe('Good response');
    expect(clickedNode.type).toBe('button');
    expect(clickedNode.dataTestId).toBe('thumb-up-btn');
    expect(clickedNode.icon).toBe('thumb_up');
    expect(clickedNode.attrs).toContain('data-test-id');
    expect(clickedNode.attrs).toContain('aria-label');

    const cardNode = btnPayload.chain.find((n) => n.dataTestId === 'model-turn-card');
    expect(cardNode).toBeTruthy();
    expect(cardNode?.cls).toBe('turn-card ng-star-inserted');
    expect(cardNode?.cls).not.toContain('_ngcontent');

    const turnNode = btnPayload.chain.find((n) => n.tag === 'ms-chat-turn');
    expect(turnNode?.cls).toBe('turn-host');
    expect(turnNode?.cls).not.toContain('_nghost');

    expect(btnPayload.nearbyButtons).toEqual([
      { aria: 'Good response', icon: 'thumb_up', cls: 'action-btn' },
      { aria: 'More options', icon: 'more_vert', cls: 'more-btn' },
    ]);

    const btnSerialized = JSON.stringify(btnPayload);
    expect(btnSerialized).not.toContain('TOP SECRET CHAT RESPONSE');
    expect(btnSerialized).not.toContain('DO_NOT_CAPTURE_ARBITRARY_SPAN_TEXT');
    expect(btnSerialized).not.toContain('PRIVATE_SECRET_INPUT_VALUE_42');
    expect(btnSerialized).not.toContain('1AbCdEfGhIjKlMnOpQr');
    expect(btnSerialized).not.toContain('_ngcontent');
    expect(btnSerialized).not.toContain('_nghost');

    // 2. Inspecting an <input> captures placeholder/type/dataTestId/scrubbed aria, NEVER input.value
    const inputPayload = extractSanitizedElementTree(input, {
      pathname: '/prompts/1AbCdEfGhIjKlMnOpQr',
    });
    const inputNode = inputPayload.chain[0];
    expect(inputNode.tag).toBe('input');
    expect(inputNode.type).toBe('text');
    expect(inputNode.placeholder).toBe('Search turns');
    expect(inputNode.dataTestId).toBe('turn-filter-input');
    expect(inputNode.tab).toBe('0');
    expect(inputNode.aria).toContain('<redacted-email>');
    expect(inputNode.aria).not.toContain('alice@secret.org');
    expect(JSON.stringify(inputPayload)).not.toContain('PRIVATE_SECRET_INPUT_VALUE_42');
  });

  it('caps ancestor walk at 8 levels for deeply nested DOM trees', () => {
    let parent: HTMLElement = document.body;
    for (let i = 0; i < 12; i++) {
      const div = document.createElement('div');
      div.className = `level-${i}`;
      parent.appendChild(div);
      parent = div;
    }

    const payload = extractSanitizedElementTree(parent);
    expect(payload.levels).toBe(8);
    expect(payload.chain).toHaveLength(8);
    expect(payload.chain[0].cls).toBe('level-11');
    expect(payload.chain[7].cls).toBe('level-4');
  });

  it('mounts isolated overlay, intercepts click in capture phase without triggering target handler, and cleans up', async () => {
    const targetBtn = document.createElement('button');
    targetBtn.type = 'button';
    targetBtn.className = 'real-ai-studio-btn _ngcontent-abc-1';
    targetBtn.setAttribute('aria-label', 'Copy response');
    const icon = document.createElement('mat-icon');
    icon.textContent = 'content_copy';
    targetBtn.appendChild(icon);
    document.body.appendChild(targetBtn);

    const nativeClickSpy = vi.fn();
    targetBtn.addEventListener('click', nativeClickSpy);

    const pickPromise = startSanitizedDomPicker({
      getPathname: () => '/prompts/1AbCdEfGhIjKlMnOpQr',
    });

    const overlayHost = document.querySelector<HTMLElement>('[data-aispp-dom-picker="1"]');
    expect(overlayHost).toBeTruthy();
    expect(overlayHost?.getAttribute('data-aispp-root')).toBe('1');
    expect(overlayHost?.shadowRoot?.querySelector('.aispp-picker-banner')?.textContent).toBe(
      'Click any element to copy sanitized DOM structure · Esc to cancel'
    );

    // Simulate hovering over target button
    vi.spyOn(targetBtn, 'getBoundingClientRect').mockReturnValue({
      x: 10,
      y: 20,
      top: 20,
      left: 10,
      right: 110,
      bottom: 56,
      width: 100,
      height: 36,
      toJSON: () => ({}),
    });
    targetBtn.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 50, clientY: 30 }));
    const highlight = overlayHost?.shadowRoot?.querySelector<HTMLElement>('.aispp-picker-highlight');
    expect(highlight?.hidden).toBe(false);
    expect(highlight?.style.left).toBe('10px');
    expect(highlight?.style.top).toBe('20px');

    // Click target button: picker intercepts in capture phase so AI Studio button handler never fires
    targetBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    const result = await pickPromise;
    expect(nativeClickSpy).not.toHaveBeenCalled();
    expect(result.canceled).toBe(false);
    expect(result.levels).toBeGreaterThanOrEqual(2);
    expect(result.payloadJson).toBeTruthy();
    expect(result.payloadJson).toContain('"aria": "Copy response"');
    expect(result.payloadJson).toContain('"icon": "content_copy"');
    expect(result.payloadJson).not.toContain('_ngcontent');
    expect(result.payloadJson).not.toContain('1AbCdEfGhIjKlMnOpQr');

    // Overlay and listeners are completely cleaned up
    expect(document.querySelector('[data-aispp-dom-picker="1"]')).toBeNull();
    targetBtn.click();
    expect(nativeClickSpy).toHaveBeenCalledTimes(1);
  });

  it('cancels cleanly on Escape, removes overlay and restores normal page clicks', async () => {
    const btn = document.createElement('button');
    btn.type = 'button';
    document.body.appendChild(btn);

    const clickSpy = vi.fn();
    btn.addEventListener('click', clickSpy);

    const pickPromise = startSanitizedDomPicker();
    expect(document.querySelector('[data-aispp-dom-picker="1"]')).toBeTruthy();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

    const result = await pickPromise;
    expect(result).toEqual({ canceled: true });
    expect(document.querySelector('[data-aispp-dom-picker="1"]')).toBeNull();

    // Normal page clicks work again after Escape cancel
    btn.click();
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });
});
