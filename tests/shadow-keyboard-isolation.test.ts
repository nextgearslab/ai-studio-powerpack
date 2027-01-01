import { afterEach, describe, expect, it, vi } from 'vitest';
import { aistudioAdapter } from '../src/adapters/aistudio';
import { EventBus } from '../src/core/event-bus';
import { PluginManager } from '../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../src/core/storage';
import type { MainBridgeClient } from '../src/core/types';
import { CommandPalette, isAltKEvent } from '../src/core/ui/command-palette';
import {
  attachShadowKeyboardIsolation,
  h,
  isEditableEventTarget,
  isInsideOpenDialogOrModal,
} from '../src/core/ui/dom';
import { ShadowHostManager } from '../src/core/ui/shadow-host';
import { isAltRHotkeyEvent, plugin as readAloudPlugin } from '../src/plugins/read-aloud';
import { isAltJEvent, plugin as turnNavigatorPlugin } from '../src/plugins/turn-navigator';
import {
  WIDE_CHAT_STYLE_ID,
  isAltZEvent,
  plugin as wideChatPlugin,
} from '../src/plugins/wide-chat';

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

function createNoopBridge(): MainBridgeClient {
  return {
    setFlag: vi.fn(),
    setFlags: vi.fn(),
    requestStats: vi.fn().mockResolvedValue(null),
  };
}

afterEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  vi.restoreAllMocks();
});

describe('Shadow DOM keyboard event isolation', () => {
  it('stops keydown/keyup/keypress from inputs inside the Powerpack Shadow Root from leaking to document/window without calling preventDefault', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const ui = new ShadowHostManager(storage);
    await ui.mount();

    const input = h('input', { type: 'text', 'aria-label': 'Sample field' });
    const textarea = h('textarea', { 'aria-label': 'Sample notes' });
    const select = h('select', {}, h('option', { value: 'a' }, 'Option A'));
    const editableDiv = h('div', { contenteditable: 'true' }, 'Editable');
    const panel = h('div', { className: 'sample-panel' }, input, textarea, select, editableDiv);
    ui.mountFloatingPanel('sample-inputs', panel);

    const docSpy = vi.fn();
    const winSpy = vi.fn();
    const localInputSpy = vi.fn();

    for (const evtType of ['keydown', 'keyup', 'keypress'] as const) {
      document.addEventListener(evtType, docSpy);
      window.addEventListener(evtType, winSpy);
    }
    input.addEventListener('keydown', localInputSpy);

    try {
      const testKeys: Array<KeyboardEventInit> = [
        { key: 'R', code: 'KeyR', shiftKey: true },
        { key: 'r', code: 'KeyR' },
        { key: ' ', code: 'Space' },
        { key: '/', code: 'Slash' },
      ];

      for (const el of [input, textarea, select, editableDiv]) {
        for (const spec of testKeys) {
          for (const evtType of ['keydown', 'keyup', 'keypress'] as const) {
            const ev = new KeyboardEvent(evtType, {
              ...spec,
              bubbles: true,
              composed: true,
              cancelable: true,
            });
            el.dispatchEvent(ev);
            expect(ev.defaultPrevented).toBe(false);
          }
        }
      }

      expect(localInputSpy).toHaveBeenCalledTimes(testKeys.length);
      expect(docSpy).not.toHaveBeenCalled();
      expect(winSpy).not.toHaveBeenCalled();
    } finally {
      for (const evtType of ['keydown', 'keyup', 'keypress'] as const) {
        document.removeEventListener(evtType, docSpy);
        window.removeEventListener(evtType, winSpy);
      }
      storage.dispose();
    }
  });

  it('stops Shift+R and other keys inside an open <dialog> or role="dialog" overlay inside the Shadow Root without calling preventDefault', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const ui = new ShadowHostManager(storage);
    await ui.mount();

    const dialogBtn = h('button', { type: 'button' }, 'Dialog Action');
    const dialogEl = h('dialog', { open: true }, dialogBtn);
    ui.mountDialog('sample-dialog', dialogEl);

    const popoverBtn = h('button', { type: 'button' }, 'Popover Action');
    const popoverEl = h('div', { role: 'dialog', 'aria-label': 'Sample popover' }, popoverBtn);
    ui.mountFloatingPanel('sample-popover', popoverEl);

    const docSpy = vi.fn();
    const winSpy = vi.fn();
    const dialogLocalSpy = vi.fn();

    document.addEventListener('keydown', docSpy);
    window.addEventListener('keydown', winSpy);
    dialogEl.addEventListener('keydown', dialogLocalSpy);

    try {
      const dlgEv = new KeyboardEvent('keydown', {
        key: 'R',
        code: 'KeyR',
        shiftKey: true,
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      dialogBtn.dispatchEvent(dlgEv);
      expect(dlgEv.defaultPrevented).toBe(false);
      expect(dialogLocalSpy).toHaveBeenCalledTimes(1);
      expect(docSpy).not.toHaveBeenCalled();
      expect(winSpy).not.toHaveBeenCalled();

      const popEv = new KeyboardEvent('keydown', {
        key: 'R',
        code: 'KeyR',
        shiftKey: true,
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      popoverBtn.dispatchEvent(popEv);
      expect(popEv.defaultPrevented).toBe(false);
      expect(docSpy).not.toHaveBeenCalled();
      expect(winSpy).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', docSpy);
      window.removeEventListener('keydown', winSpy);
      storage.dispose();
    }
  });

  it('supports standalone attachShadowKeyboardIsolation and clean detach', () => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const select = h('select', {}, h('option', { value: '1' }, 'One'));
    shadow.appendChild(select);
    document.body.appendChild(host);

    const detach = attachShadowKeyboardIsolation(shadow);
    const docSpy = vi.fn();
    document.addEventListener('keydown', docSpy);

    try {
      select.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'R',
          code: 'KeyR',
          shiftKey: true,
          bubbles: true,
          composed: true,
        })
      );
      expect(docSpy).not.toHaveBeenCalled();

      detach();
      select.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'R',
          code: 'KeyR',
          shiftKey: true,
          bubbles: true,
          composed: true,
        })
      );
      expect(docSpy).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('keydown', docSpy);
    }
  });
});

describe('isEditableEventTarget & isInsideOpenDialogOrModal (composedPath-aware)', () => {
  it('recognizes <input>, <textarea>, <select>, and [contenteditable="true"] inside a Shadow Root even when observed at document', () => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });

    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const select = document.createElement('select');
    const ceDiv = document.createElement('div');
    ceDiv.setAttribute('contenteditable', 'true');
    const ceChild = document.createElement('span');
    ceDiv.appendChild(ceChild);

    const nonEditableBtn = document.createElement('button');
    const ceFalseInner = document.createElement('span');
    ceFalseInner.setAttribute('contenteditable', 'false');
    ceDiv.appendChild(ceFalseInner);

    shadow.append(input, textarea, select, ceDiv, nonEditableBtn);
    document.body.appendChild(host);

    const results: Array<{ targetAtDoc: EventTarget | null; editable: boolean }> = [];
    const onDocKeydown = (e: KeyboardEvent) => {
      results.push({
        targetAtDoc: e.target,
        editable: isEditableEventTarget(e),
      });
    };
    document.addEventListener('keydown', onDocKeydown);

    try {
      const dispatch = (el: HTMLElement) =>
        el.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'R', shiftKey: true, bubbles: true, composed: true })
        );

      dispatch(input);
      dispatch(textarea);
      dispatch(select);
      dispatch(ceDiv);
      dispatch(ceChild);
      dispatch(nonEditableBtn);
      dispatch(ceFalseInner);

      // Chrome/jsdom retargets event.target to the Shadow host <div> at document
      for (const r of results) {
        expect(r.targetAtDoc).toBe(host);
      }
      expect(results.map((r) => r.editable)).toEqual([
        true,  // input
        true,  // textarea
        true,  // select
        true,  // [contenteditable="true"]
        true,  // child inside [contenteditable="true"]
        false, // button
        false, // [contenteditable="false"] inside [contenteditable="true"]
      ]);
    } finally {
      document.removeEventListener('keydown', onDocKeydown);
    }
  });

  it('distinguishes open vs closed <dialog> in isInsideOpenDialogOrModal', () => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const btn = document.createElement('button');
    const dlg = document.createElement('dialog');
    dlg.appendChild(btn);
    shadow.appendChild(dlg);
    document.body.appendChild(host);

    const seen: boolean[] = [];
    shadow.addEventListener('keydown', (e) => {
      seen.push(isInsideOpenDialogOrModal(e, shadow));
    });

    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, composed: true }));
    dlg.setAttribute('open', '');
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, composed: true }));

    expect(seen).toEqual([false, true]);
  });
});

describe('Global Powerpack hotkeys (Alt+K, Alt+R, Alt+J, Alt+Z)', () => {
  it('strictly reject Shift+R, bare R, and extra modifiers in hotkey matchers', () => {
    const shiftR = new KeyboardEvent('keydown', { key: 'R', code: 'KeyR', shiftKey: true });
    const bareR = new KeyboardEvent('keydown', { key: 'r', code: 'KeyR' });
    const altShiftR = new KeyboardEvent('keydown', {
      key: 'R',
      code: 'KeyR',
      altKey: true,
      shiftKey: true,
    });
    const ctrlAltK = new KeyboardEvent('keydown', {
      key: 'k',
      code: 'KeyK',
      altKey: true,
      ctrlKey: true,
    });
    const repeatAltZ = new KeyboardEvent('keydown', {
      key: 'z',
      code: 'KeyZ',
      altKey: true,
      repeat: true,
    });

    for (const bad of [shiftR, bareR, altShiftR, ctrlAltK, repeatAltZ]) {
      expect(isAltKEvent(bad)).toBe(false);
      expect(isAltRHotkeyEvent(bad)).toBe(false);
      expect(isAltJEvent(bad)).toBe(false);
      expect(isAltZEvent(bad)).toBe(false);
    }

    expect(isAltKEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', altKey: true }))).toBe(true);
    expect(isAltRHotkeyEvent(new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true }))).toBe(true);
    expect(isAltJEvent(new KeyboardEvent('keydown', { key: 'j', code: 'KeyJ', altKey: true }))).toBe(true);
    expect(isAltZEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', altKey: true }))).toBe(true);
  });

  it('fire normally from page elements and never misfire on Shift+R', async () => {
    const speakSpy = vi.fn();
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        speak: speakSpy,
        cancel: vi.fn(),
        pause: vi.fn(),
        resume: vi.fn(),
        getVoices: () => [],
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        speaking: false,
        paused: false,
      },
      configurable: true,
    });
    if (typeof (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance === 'undefined') {
      (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance = class {
        text: string;
        rate = 1;
        pitch = 1;
        voice: SpeechSynthesisVoice | null = null;
        onstart: (() => void) | null = null;
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      };
    }

    // Add a mock page layout and model turn so WideChat and ReadAloud can act on Alt+Z / Alt+R
    const pageBtn = document.createElement('button');
    pageBtn.textContent = 'Page Button';
    const modelTurn = document.createElement('ms-chat-turn');
    modelTurn.setAttribute('data-turn-role', 'Model');
    const turnBody = document.createElement('div');
    turnBody.className = 'model-prompt-container';
    const p = document.createElement('p');
    p.textContent = 'Sample assistant reply for hotkey test.';
    turnBody.appendChild(p);
    modelTurn.appendChild(turnBody);
    document.body.append(pageBtn, modelTurn);
    pageBtn.focus();

    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = new ShadowHostManager(storage);
    await ui.mount();

    const manager = new PluginManager({
      bus,
      bridge: createNoopBridge(),
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    manager.register(readAloudPlugin);
    manager.register(turnNavigatorPlugin);
    manager.register(wideChatPlugin);
    await manager.boot();

    const palette = new CommandPalette({ manager, ui });
    palette.mount();

    try {
      // Shift+R on normal page element MUST NOT trigger any Powerpack hotkey
      const shiftREv = new KeyboardEvent('keydown', {
        key: 'R',
        code: 'KeyR',
        shiftKey: true,
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      pageBtn.dispatchEvent(shiftREv);
      expect(shiftREv.defaultPrevented).toBe(false);
      expect(palette.isOpen()).toBe(false);
      expect(speakSpy).not.toHaveBeenCalled();
      expect(document.getElementById(WIDE_CHAT_STYLE_ID)?.textContent ?? '').not.toContain(
        'data-aispp-zen-hide'
      );

      // Alt+K toggles Command Palette
      const altK = new KeyboardEvent('keydown', {
        key: 'k',
        code: 'KeyK',
        altKey: true,
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      pageBtn.dispatchEvent(altK);
      expect(altK.defaultPrevented).toBe(true);
      expect(palette.isOpen()).toBe(true);
      palette.close({ restoreFocus: false });

      // Alt+J toggles Turn Navigator
      const altJ = new KeyboardEvent('keydown', {
        key: 'j',
        code: 'KeyJ',
        altKey: true,
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      pageBtn.dispatchEvent(altJ);
      expect(altJ.defaultPrevented).toBe(true);
      const shadow = document.getElementById('aispp-shadow-host')?.shadowRoot;
      const tnDialog = shadow?.querySelector<HTMLDialogElement>('.aispp-tn-dialog');
      expect(tnDialog?.hasAttribute('open')).toBe(true);
      // Toggle back closed with Alt+J
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'j',
          code: 'KeyJ',
          altKey: true,
          bubbles: true,
          composed: true,
          cancelable: true,
        })
      );
      expect(tnDialog?.hasAttribute('open')).toBe(false);

      // Alt+Z toggles Zen Mode
      const altZ = new KeyboardEvent('keydown', {
        key: 'z',
        code: 'KeyZ',
        altKey: true,
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      pageBtn.dispatchEvent(altZ);
      expect(altZ.defaultPrevented).toBe(true);
      expect(document.getElementById(WIDE_CHAT_STYLE_ID)?.textContent).toContain(
        'data-aispp-zen-hide'
      );

      // Alt+R reads latest model reply
      const altR = new KeyboardEvent('keydown', {
        key: 'r',
        code: 'KeyR',
        altKey: true,
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      pageBtn.dispatchEvent(altR);
      expect(altR.defaultPrevented).toBe(true);
      expect(speakSpy).toHaveBeenCalledTimes(1);

      // Alt+R / Alt+Z inside a Powerpack Shadow DOM input must NOT hijack typing
      const shadowInput = h('input', { type: 'text', 'aria-label': 'Shadow field' });
      ui.mountFloatingPanel('hotkey-guard-panel', h('div', {}, shadowInput));
      const altRInInput = new KeyboardEvent('keydown', {
        key: 'r',
        code: 'KeyR',
        altKey: true,
        bubbles: true,
        composed: true,
        cancelable: true,
      });
      shadowInput.dispatchEvent(altRInInput);
      expect(altRInInput.defaultPrevented).toBe(false);
      expect(speakSpy).toHaveBeenCalledTimes(1);
    } finally {
      palette.dispose();
      await manager.disposeAll();
      storage.dispose();
    }
  });
});
