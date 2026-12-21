import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageManager, type StorageBackend } from '../../src/core/storage';

describe('StorageManager extension context invalidation', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome;
    } else {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });

  it('returns fallbacks and skips chrome.storage calls when runtime.id is missing', async () => {
    const getSpy = vi.fn();
    const setSpy = vi.fn();
    const removeSpy = vi.fn();
    const addListenerSpy = vi.fn();

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {},
      storage: {
        local: { get: getSpy, set: setSpy, remove: removeSpy },
        onChanged: { addListener: addListenerSpy, removeListener: vi.fn() },
      },
    };

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const storage = new StorageManager();

    expect(await storage.get('k', { ok: false })).toEqual({ ok: false });
    await expect(storage.set('k', { ok: true })).resolves.toBeUndefined();
    await expect(storage.setMany({ a: 1 })).resolves.toBeUndefined();
    await expect(storage.remove('k')).resolves.toBeUndefined();
    expect(await storage.mutate('k', { count: 0 }, (c) => ({ count: c.count + 1 }))).toEqual({
      count: 1,
    });
    storage.dispose();

    expect(getSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    expect(addListenerSpy).not.toHaveBeenCalled();
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('quietly handles Extension context invalidated errors without logging or rethrowing', async () => {
    const invalidatedErr = new Error('Extension context invalidated.');
    const throwingBackend: StorageBackend = {
      get: vi.fn(async () => {
        throw invalidatedErr;
      }),
      set: vi.fn(async () => {
        throw invalidatedErr;
      }),
      remove: vi.fn(async () => {
        throw invalidatedErr;
      }),
      addChangeListener: () => () => {},
    };

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const storage = new StorageManager(throwingBackend);

    expect(await storage.get('k', 'fallback')).toBe('fallback');
    await expect(storage.set('k', 'value')).resolves.toBeUndefined();
    await expect(storage.setMany({ k: 'value' })).resolves.toBeUndefined();
    await expect(storage.remove('k')).resolves.toBeUndefined();
    expect(await storage.mutate('k', 1, (n) => n + 1)).toBe(2);
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('still logs non-invalidation errors from backend.get and returns fallback', async () => {
    const otherErr = new Error('Quota exceeded');
    const throwingBackend: StorageBackend = {
      get: vi.fn(async () => {
        throw otherErr;
      }),
      set: vi.fn(async () => {
        throw otherErr;
      }),
      remove: vi.fn(async () => {
        throw otherErr;
      }),
      addChangeListener: () => () => {},
    };

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const storage = new StorageManager(throwingBackend);

    expect(await storage.get('k', 'fallback')).toBe('fallback');
    await expect(storage.setMany({ k: 'v' })).rejects.toThrow('Quota exceeded');
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
  });
});
