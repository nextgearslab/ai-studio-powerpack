import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WIDE_CHAT_ATTR,
  aistudioAdapter,
  clearWideChatContainers,
  collectSanitizedDomHints,
  countTurnActionButtons,
  isPromptBoxRelatedMutation,
  isSidebarRelatedMutation,
  isStreamingContentMutation,
} from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { HealthMonitor } from '../../src/core/health';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { MainBridgeClient, ShadowUiHost } from '../../src/core/types';
import { detectSlashCommand } from '../../src/plugins/prompt-snippets/logic';
import {
  estimateRequestInputTokens,
  extractModelFromRequest,
  stripLargeBase64Payloads,
} from '../../src/plugins/usage-meter/parsers';
import { plugin as usageMeterPlugin } from '../../src/plugins/usage-meter';
import { plugin as voiceChatPlugin } from '../../src/plugins/voice-chat';
import { WIDE_CHAT_STYLE_ID, plugin as wideChatPlugin } from '../../src/plugins/wide-chat';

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
    isOwnNode: (node) =>
      node instanceof Element && Boolean(node.closest('#aispp-shadow-host, [data-aispp-root="1"]')),
  };
}

const mockBridge: MainBridgeClient = {
  setFlag: vi.fn(),
  setFlags: vi.fn(),
  requestStats: vi.fn(),
};

function makeMutationRecord(opts: {
  type: 'childList' | 'characterData' | 'attributes';
  target: Node;
  addedNodes?: Node[];
  removedNodes?: Node[];
}): MutationRecord {
  return {
    type: opts.type,
    target: opts.target,
    addedNodes: (opts.addedNodes ?? []) as unknown as NodeList,
    removedNodes: (opts.removedNodes ?? []) as unknown as NodeList,
    previousSibling: null,
    nextSibling: null,
    attributeName: opts.type === 'attributes' ? 'class' : null,
    attributeNamespace: null,
    oldValue: null,
  };
}

describe('Performance guards & fast-paths', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearWideChatContainers(document);
    document.getElementById(WIDE_CHAT_STYLE_ID)?.remove();
    document.body.innerHTML = '';
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  });

  it('classifies streamed markdown token mutations as streaming while preserving turn, footer, and alert mutations', () => {
    const thread = document.createElement('div');
    const turn = document.createElement('ms-chat-turn');
    const turnContent = document.createElement('div');
    turnContent.className = 'turn-content';
    const cmark = document.createElement('ms-cmark-node');
    const p = document.createElement('p');
    const textNode = document.createTextNode('Hello');
    p.appendChild(textNode);
    cmark.appendChild(p);
    turnContent.appendChild(cmark);
    turn.appendChild(turnContent);
    thread.appendChild(turn);
    document.body.appendChild(thread);

    // Pure characterData & inline span/paragraph streaming inside ms-cmark-node -> ignored
    expect(isStreamingContentMutation(makeMutationRecord({ type: 'characterData', target: textNode }))).toBe(true);
    const tokenSpan = document.createElement('span');
    tokenSpan.textContent = ' world';
    expect(
      isStreamingContentMutation(
        makeMutationRecord({ type: 'childList', target: cmark, addedNodes: [tokenSpan] })
      )
    ).toBe(true);
    expect(
      isSidebarRelatedMutation(
        makeMutationRecord({ type: 'childList', target: cmark, addedNodes: [tokenSpan] })
      )
    ).toBe(false);
    expect(
      isPromptBoxRelatedMutation(
        makeMutationRecord({ type: 'childList', target: cmark, addedNodes: [tokenSpan] })
      )
    ).toBe(false);

    // Mounting a new ms-chat-turn in the thread -> NOT streaming
    const nextTurn = document.createElement('ms-chat-turn');
    expect(
      isStreamingContentMutation(
        makeMutationRecord({ type: 'childList', target: thread, addedNodes: [nextTurn] })
      )
    ).toBe(false);

    // Mounting a turn footer with action buttons -> NOT streaming
    const footer = document.createElement('ms-turn-footer');
    const thumbUp = document.createElement('button');
    footer.appendChild(thumbUp);
    expect(
      isStreamingContentMutation(
        makeMutationRecord({ type: 'childList', target: turn, addedNodes: [footer] })
      )
    ).toBe(false);

    // Inline error alert inside a turn -> NOT streaming
    const errDiv = document.createElement('div');
    errDiv.className = 'error-message';
    errDiv.setAttribute('role', 'alert');
    expect(
      isStreamingContentMutation(
        makeMutationRecord({ type: 'childList', target: turnContent, addedNodes: [errDiv] })
      )
    ).toBe(false);

    // Sidebar mutation -> sidebar-related; prompt box canvas -> prompt-box-related
    const nav = document.createElement('ms-navbar');
    const navBtn = document.createElement('button');
    document.body.appendChild(nav);
    expect(
      isSidebarRelatedMutation(
        makeMutationRecord({ type: 'childList', target: nav, addedNodes: [navBtn] })
      )
    ).toBe(true);

    const promptBox = document.createElement('ms-prompt-box');
    const frostCanvas = document.createElement('canvas');
    document.body.appendChild(promptBox);
    expect(
      isPromptBoxRelatedMutation(
        makeMutationRecord({ type: 'childList', target: promptBox, addedNodes: [frostCanvas] })
      )
    ).toBe(true);
  });

  it('wide-chat ignores rapid streaming markdown mutations inside an existing turn without re-scanning layout', async () => {
    vi.useFakeTimers();

    const turnWrapper = document.createElement('div');
    turnWrapper.style.maxWidth = '800px';
    const turn = document.createElement('ms-chat-turn');
    const cmark = document.createElement('ms-cmark-node');
    turn.appendChild(cmark);
    turnWrapper.appendChild(turn);
    document.body.appendChild(turnWrapper);

    const tagSpy = vi.spyOn(aistudioAdapter.actions, 'tagWideChatContainers');
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = createMockUi();
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    manager.register(wideChatPlugin);
    await manager.boot();
    await vi.advanceTimersByTimeAsync(500);
    expect(turnWrapper.getAttribute(WIDE_CHAT_ATTR)).toBe('turn');

    tagSpy.mockClear();

    // Simulate 50 streamed markdown token spans added inside ms-cmark-node
    for (let i = 0; i < 50; i++) {
      const span = document.createElement('span');
      span.textContent = `tok${i} `;
      cmark.appendChild(span);
    }
    await vi.advanceTimersByTimeAsync(400);
    expect(tagSpy).not.toHaveBeenCalled();

    // Mounting a brand-new constrained turn wrapper DOES trigger a single debounced scan
    const newWrapper = document.createElement('div');
    newWrapper.style.maxWidth = '760px';
    const newTurn = document.createElement('ms-chat-turn');
    newWrapper.appendChild(newTurn);
    document.body.appendChild(newWrapper);

    await vi.advanceTimersByTimeAsync(300);
    expect(tagSpy).toHaveBeenCalledTimes(1);
    expect(newWrapper.getAttribute(WIDE_CHAT_ATTR)).toBe('turn');

    await manager.disposeAll();
    storage.dispose();
  });

  it('pauses non-essential periodic polling in hidden background tabs (usage-meter & voice-chat)', async () => {
    vi.useFakeTimers();

    const detectPlanSpy = vi.spyOn(aistudioAdapter.selectors, 'detectPlanFromDom').mockReturnValue(null);
    const findMicSpy = vi.spyOn(aistudioAdapter.selectors, 'findMicButton').mockReturnValue(null);
    const isGenSpy = vi.spyOn(aistudioAdapter.selectors, 'isGenerating').mockReturnValue(false);

    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = createMockUi();
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    manager.register(usageMeterPlugin);
    manager.register(voiceChatPlugin);
    await manager.boot();
    await manager.setEnabled('voice-chat', true);

    // Let initial boot timers settle while tab is visible
    await vi.advanceTimersByTimeAsync(4500);
    detectPlanSpy.mockClear();
    findMicSpy.mockClear();
    isGenSpy.mockClear();

    // Switch tab to hidden -> 65s passes with ZERO periodic DOM polling from usage-meter or idle voice-chat
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    await vi.advanceTimersByTimeAsync(65_000);

    expect(detectPlanSpy).not.toHaveBeenCalled();
    expect(findMicSpy).not.toHaveBeenCalled();
    expect(isGenSpy).not.toHaveBeenCalled();

    // Return to visible -> usage-meter refreshes on visibilitychange and voice-chat resumes tick
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(300);

    expect(detectPlanSpy).toHaveBeenCalled();
    expect(isGenSpy).toHaveBeenCalled();

    await manager.disposeAll();
    storage.dispose();
  });

  it('strips giant base64 image blobs before model/token parsing while preserving model IDs and prompt text', () => {
    const giantBase64 = 'A'.repeat(300_000);
    const body = JSON.stringify([
      'models/gemini-2.5-pro',
      [
        ['user', ['Describe this diagram cleanly.']],
        ['user', [giantBase64]],
      ],
    ]);

    expect(body.length).toBeGreaterThan(300_000);

    const stripped = stripLargeBase64Payloads(body);
    expect(stripped.length).toBeLessThan(200);
    expect(stripped).toContain('models/gemini-2.5-pro');
    expect(stripped).toContain('Describe this diagram cleanly.');

    // Model extraction uses O(1) anchored head check without parsing giant base64 payload
    expect(extractModelFromRequest('https://clients6.google.com/GenerateContent', body)).toBe(
      'gemini-2.5-pro'
    );

    // Input token estimation counts prompt prose only, never the 300KB base64 image blob
    const estTok = estimateRequestInputTokens(body);
    expect(estTok).toBeGreaterThan(0);
    expect(estTok).toBeLessThan(100);
  });

  it('detectSlashCommand fast-path handles huge prompts cleanly and rejects non-slash keystrokes in O(1)', () => {
    const hugePrefix = 'The quick brown fox jumps over the lazy dog. '.repeat(2500);
    const nonSlashPrompt = `${hugePrefix}regular word`;
    expect(detectSlashCommand(nonSlashPrompt, nonSlashPrompt.length)).toBeNull();

    const slashPrompt = `${hugePrefix}/review`;
    expect(detectSlashCommand(slashPrompt, slashPrompt.length)).toEqual({
      query: 'review',
      start: hugePrefix.length,
      end: slashPrompt.length,
    });
  });

  it('isPromptTextarea fast-paths ms-prompt-box without scanning document divs/spans', () => {
    const box = document.createElement('ms-prompt-box');
    const ta = document.createElement('textarea');
    box.appendChild(ta);
    document.body.appendChild(box);

    const qsaSpy = vi.spyOn(document, 'querySelectorAll');
    expect(aistudioAdapter.selectors.isPromptTextarea(ta)).toBe(true);
    expect(qsaSpy).not.toHaveBeenCalled();
  });

  it('collectSanitizedDomHints uses TreeWalker skipping Powerpack host and HealthMonitor snapshots only new incidents', () => {
    const ownHost = document.createElement('div');
    ownHost.id = 'aispp-shadow-host';
    const fakeOwnMs = document.createElement('ms-fake-own-tag');
    ownHost.appendChild(fakeOwnMs);
    const realTurn = document.createElement('ms-chat-turn');
    document.body.append(ownHost, realTurn);

    const snapshot = collectSanitizedDomHints(document, '/prompts/new_chat');
    expect(snapshot).toContain('ms-chat-turn (1)');
    expect(snapshot).not.toContain('ms-fake-own-tag');

    // HealthMonitor must only call collectDomSnapshot for a NEW incident, not deduplicated repeats
    const snapshotSpy = vi.fn(() => 'route: /prompts/new_chat\nms-elements (1 distinct): ms-chat-turn (1)');
    let clock = 1_700_000_000_000;
    const health = new HealthMonitor({
      now: () => (clock += 1000),
      getRoute: () => '/prompts/new_chat',
      collectDomSnapshot: snapshotSpy,
    });

    health.reportAnomaly({
      id: 'dom:test-repeat',
      source: 'test',
      category: 'dom',
      severity: 'warn',
      message: 'Repeated DOM warning',
    });
    expect(snapshotSpy).toHaveBeenCalledTimes(1);

    // Repeat within 30-min dedupe window -> does NOT re-run full DOM snapshot
    health.reportAnomaly({
      id: 'dom:test-repeat',
      source: 'test',
      category: 'dom',
      severity: 'warn',
      message: 'Repeated DOM warning',
    });
    expect(snapshotSpy).toHaveBeenCalledTimes(1);
    health.dispose();
  });

  it('countTurnActionButtons resolves outer ms-chat-turn cleanly inside adapter layer', () => {
    const turn = document.createElement('ms-chat-turn');
    const inner = document.createElement('div');
    const btn = document.createElement('button');
    btn.setAttribute('data-aispp-turn-action', 'read-aloud');
    turn.append(inner, btn);
    document.body.appendChild(turn);

    expect(countTurnActionButtons(inner, 'read-aloud')).toBe(1);
    expect(countTurnActionButtons(inner, 'other-action')).toBe(0);
  });

  it('main-world fetch hook short-circuits non-Google / static URLs without cloning Request or Response', async () => {
    const win = window as Window & { __aisppMainBooted?: boolean };
    const prevBooted = win.__aisppMainBooted;
    const origFetch = window.fetch;
    const origPush = history.pushState;
    const origReplace = history.replaceState;
    const origMatchMedia = window.matchMedia;
    const origXhrOpen = XMLHttpRequest.prototype.open;
    const origXhrSend = XMLHttpRequest.prototype.send;
    const origRespBody = Object.getOwnPropertyDescriptor(Response.prototype, 'body');
    const origRespText = Response.prototype.text;
    const origRespJson = Response.prototype.json;
    const origRespAb = Response.prototype.arrayBuffer;

    try {
      const responseCloneSpy = vi.fn();
      const fakeResponse = {
        status: 200,
        url: 'https://www.gstatic.com/aistudio/app.js',
        clone: responseCloneSpy,
      } as unknown as Response;
      const underlyingFetch = vi.fn(async () => fakeResponse);
      window.fetch = underlyingFetch;
      delete win.__aisppMainBooted;

      vi.resetModules();
      await import('../../src/entry/main-world');

      // Non-Google static asset with Request object -> must short-circuit BEFORE Request.clone() or Response.clone()
      const staticReq = new Request('https://www.gstatic.com/aistudio/app.js', {
        method: 'POST',
        body: 'ignored',
      });
      const reqCloneSpy = vi.spyOn(staticReq, 'clone');
      await window.fetch(staticReq);

      expect(underlyingFetch).toHaveBeenCalledTimes(1);
      expect(reqCloneSpy).not.toHaveBeenCalled();
      expect(responseCloneSpy).not.toHaveBeenCalled();

      // Unrelated googleapis.com endpoint (e.g. fonts/analytics) -> also skips Request.clone()
      const otherGoogleReq = new Request('https://fonts.googleapis.com/css2?family=Inter', {
        method: 'GET',
      });
      const otherCloneSpy = vi.spyOn(otherGoogleReq, 'clone');
      await window.fetch(otherGoogleReq);
      expect(otherCloneSpy).not.toHaveBeenCalled();
      expect(responseCloneSpy).not.toHaveBeenCalled();
    } finally {
      win.__aisppMainBooted = prevBooted;
      window.fetch = origFetch;
      history.pushState = origPush;
      history.replaceState = origReplace;
      window.matchMedia = origMatchMedia;
      XMLHttpRequest.prototype.open = origXhrOpen;
      XMLHttpRequest.prototype.send = origXhrSend;
      if (origRespBody) Object.defineProperty(Response.prototype, 'body', origRespBody);
      Response.prototype.text = origRespText;
      Response.prototype.json = origRespJson;
      Response.prototype.arrayBuffer = origRespAb;
    }
  });
});
