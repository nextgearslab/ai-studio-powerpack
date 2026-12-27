import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IsolatedBridgeClient,
  MainBridgeHost,
  deserializeBridgeEnvelope,
  serializeBridgeEnvelope,
} from '../../src/core/bridge';
import { EventBus } from '../../src/core/event-bus';
import { sanitizeDiagnosticText } from '../../src/core/health';
import { scrubHealthText } from '../../src/core/health-history';
import {
  AI_STUDIO_ORIGIN_PATTERN,
  checkAndRenderPermissionBanner,
} from '../../src/popup/popup';

describe('Cross-world bridge Xray-safe serialization & Firefox compatibility', () => {
  afterEach(() => {
    document.body.textContent = '';
    vi.restoreAllMocks();
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  it('serializes bridge envelopes as primitive strings and deserializes into fresh objects without mutation', () => {
    const payload = {
      url: 'https://aistudio.google.com/prompts/new_chat',
      ts: 1700000000000,
      chatId: 'chat_abc',
      transport: 'fetch',
    };
    const wire = serializeBridgeEnvelope('main->iso', {
      type: 'net:aborted',
      payload,
    });

    expect(typeof wire).toBe('string');

    // Mutate original payload after serialization to verify zero shared references
    payload.chatId = 'mutated';

    const decoded = deserializeBridgeEnvelope(wire);
    expect(decoded).not.toBeNull();
    expect(decoded?.dir).toBe('main->iso');
    expect(decoded?.msg).toEqual({
      type: 'net:aborted',
      payload: {
        url: 'https://aistudio.google.com/prompts/new_chat',
        ts: 1700000000000,
        chatId: 'chat_abc',
        transport: 'fetch',
      },
    });
  });

  it('clones legacy object envelopes safely and rejects malformed inputs', () => {
    const legacy = {
      __channel: 'aispp-bridge-v1',
      dir: 'iso->main',
      msg: { type: 'aispp:stale-lock', payload: { chatId: 'c1', locked: true } },
    };
    const decoded = deserializeBridgeEnvelope(legacy);
    expect(decoded).not.toBeNull();
    expect(decoded?.msg).not.toBe(legacy.msg);
    expect(decoded?.msg).toEqual(legacy.msg);

    expect(deserializeBridgeEnvelope('not-a-bridge-msg')).toBeNull();
    expect(deserializeBridgeEnvelope('aispp-bridge-v1:{invalid-json')).toBeNull();
    expect(deserializeBridgeEnvelope({ __channel: 'wrong', dir: 'iso->main', msg: {} })).toBeNull();
    expect(deserializeBridgeEnvelope(null)).toBeNull();
  });

  it('posts only primitive string payloads across MAIN <-> ISOLATED round-trips', async () => {
    const postedPayloads: unknown[] = [];
    vi.spyOn(window, 'postMessage').mockImplementation((data: unknown) => {
      postedPayloads.push(data);
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data,
            source: window,
            origin: window.location.origin,
          })
        );
      });
    });

    const onStaleLock = vi.fn();
    const host = new MainBridgeHost({
      initialFlags: { noIdleMatchMedia: true, noIdleKeepAlive: true, usageMeterNet: true },
      onFlagsChange: vi.fn(),
      onStatsRequest: () => ({
        fetchCalls: 1,
        xhrCalls: 0,
        responseStreams: 0,
        responseMethods: 0,
        matchedGen: 0,
        matchedCount: 0,
        matchedUpdate: 0,
        errors: 0,
      }),
      onStaleLock,
      onPing: () => ({
        ok: true,
        hooks: { fetch: true, xhr: true, history: true, matchMedia: true },
        ts: Date.now(),
      }),
    });

    const bus = new EventBus();
    const aborted: unknown[] = [];
    bus.on('net:aborted', (ev) => aborted.push(ev));

    const client = new IsolatedBridgeClient(bus);
    client.connect({ noIdleMatchMedia: true, noIdleKeepAlive: true, usageMeterNet: true });
    client.setStaleLock('chat_fx', true);

    const pong = await client.ping(400);
    host.send({
      type: 'net:aborted',
      payload: {
        url: 'https://clients6.google.com/GenerateContent',
        ts: 12345,
        chatId: 'chat_fx',
        transport: 'fetch',
      },
    });
    await new Promise((r) => setTimeout(r, 15));

    expect(pong?.ok).toBe(true);
    expect(onStaleLock).toHaveBeenCalledWith('chat_fx', true);
    expect(aborted).toHaveLength(1);
    expect(postedPayloads.length).toBeGreaterThanOrEqual(4);
    for (const wire of postedPayloads) {
      expect(typeof wire).toBe('string');
    }

    client.dispose();
  });

  it('redacts both chrome-extension:// and Firefox moz-extension:// origins in diagnostics', () => {
    const firefoxStack =
      'Error at moz-extension://a1b2c3d4-e5f6-7890-abcd-ef1234567890/content.js:42:10';
    const chromeStack =
      'Error at chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef/content.js:42:10';

    expect(sanitizeDiagnosticText(firefoxStack)).toBe('Error at ext://content.js:42:10');
    expect(sanitizeDiagnosticText(chromeStack)).toBe('Error at ext://content.js:42:10');
    expect(scrubHealthText(firefoxStack)).toBe('Error at ext://content.js:42:10');
    expect(scrubHealthText(chromeStack)).toBe('Error at ext://content.js:42:10');
  });

  it('popup renders nothing extra when AI Studio host permission is already granted', async () => {
    const slot = document.createElement('div');
    slot.id = 'permission-banner-slot';
    slot.hidden = true;
    document.body.appendChild(slot);

    (globalThis as { chrome?: unknown }).chrome = {
      permissions: {
        contains: vi.fn().mockResolvedValue(true),
        request: vi.fn(),
      },
    };

    const granted = await checkAndRenderPermissionBanner(slot);
    expect(granted).toBe(true);
    expect(slot.hidden).toBe(true);
    expect(slot.childNodes.length).toBe(0);
  });

  it('popup shows Grant AI Studio Access banner when host permission is missing and requests synchronously on click', async () => {
    const slot = document.createElement('div');
    slot.id = 'permission-banner-slot';
    slot.hidden = true;
    document.body.appendChild(slot);

    const deferred: { resolve?: (val: boolean) => void } = {};
    const requestMock = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          deferred.resolve = resolve;
        })
    );

    (globalThis as { chrome?: unknown }).chrome = {
      permissions: {
        contains: vi.fn().mockResolvedValue(false),
        request: requestMock,
      },
    };

    const granted = await checkAndRenderPermissionBanner(slot);
    expect(granted).toBe(false);
    expect(slot.hidden).toBe(false);

    const btn = slot.querySelector<HTMLButtonElement>('#grant-aistudio-access-btn');
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toBe('Grant AI Studio Access');

    // Clicking must invoke chrome.permissions.request synchronously (no await before it)
    btn?.click();
    expect(requestMock).toHaveBeenCalledTimes(1);
    expect(requestMock).toHaveBeenCalledWith({ origins: [AI_STUDIO_ORIGIN_PATTERN] });

    // Once granted, banner is replaced with reload instruction
    deferred.resolve?.(true);
    await new Promise((r) => setTimeout(r, 10));

    expect(slot.querySelector('#grant-aistudio-access-btn')).toBeNull();
    expect(slot.textContent).toContain('Reload any open AI Studio tab');
  });
});
