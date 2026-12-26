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
    expect(await storage.getAll()).toEqual({});
    await expect(storage.set('k', { ok: true })).resolves.toBeUndefined();
    await expect(storage.setMany({ a: 1 })).resolves.toBeUndefined();
    await expect(storage.remove('k')).resolves.toBeUndefined();
    await expect(storage.removeMany(['k', 'a'])).resolves.toBeUndefined();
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

  it('preserves cached data instead of clobbering with empty fallback when context invalidates mid-session', async () => {
    const backing = new Map<string, unknown>([
      ['aispp:data:usage-meter:state', { turns: [{ id: 't1' }], lockouts: [{ id: 'lo1' }] }],
    ]);
    const getSpy = vi.fn(async (keys: string | string[] | null) => {
      const out: Record<string, unknown> = {};
      if (typeof keys === 'string' && backing.has(keys)) {
        out[keys] = backing.get(keys);
      }
      return out;
    });
    const setSpy = vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) backing.set(k, v);
    });

    const runtimeObj: { id?: string } = { id: 'ext-123' };
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: runtimeObj,
      storage: {
        local: { get: getSpy, set: setSpy, remove: vi.fn() },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    };

    const storage = new StorageManager();
    const initial = await storage.get<{ turns: unknown[]; lockouts: unknown[] }>(
      'aispp:data:usage-meter:state',
      { turns: [], lockouts: [] }
    );
    expect(initial.turns).toHaveLength(1);
    expect(initial.lockouts).toHaveLength(1);
    expect(storage.isAvailable()).toBe(true);

    // Simulate extension reload invalidating the open tab context
    delete runtimeObj.id;
    expect(storage.isAvailable()).toBe(false);

    // Subsequent get() and mutate() must preserve previously cached data, never fall back to empty defaults
    const afterGet = await storage.get<{ turns: unknown[]; lockouts: unknown[] }>(
      'aispp:data:usage-meter:state',
      { turns: [], lockouts: [] }
    );
    expect(afterGet.turns).toHaveLength(1);
    expect(afterGet.lockouts).toHaveLength(1);

    const afterMutate = await storage.mutate<{ turns: unknown[]; lockouts: unknown[] }>(
      'aispp:data:usage-meter:state',
      { turns: [], lockouts: [] },
      (cur) => {
        cur.lockouts.push({ id: 'lo2' });
      }
    );
    expect(afterMutate.turns).toHaveLength(1);
    expect(afterMutate.lockouts).toHaveLength(2);
    expect(setSpy).not.toHaveBeenCalled();
    // Underlying storage untouched
    expect((backing.get('aispp:data:usage-meter:state') as { turns: unknown[] }).turns).toHaveLength(1);
    storage.dispose();
  });

  it('never writes fallback defaults over existing storage when backend.get fails during mutate()', async () => {
    const setSpy = vi.fn(async () => {});
    const backend: StorageBackend = {
      get: vi.fn(async () => {
        throw new Error('Transient IPC failure');
      }),
      set: setSpy,
      remove: vi.fn(async () => {}),
      addChangeListener: () => () => {},
    };

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const storage = new StorageManager(backend);

    await expect(
      storage.mutate<{ turns: string[] }>('aispp:data:usage-meter:state', { turns: [] }, (st) => {
        st.turns.push('new');
      })
    ).rejects.toThrow('Transient IPC failure');

    expect(setSpy).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
  });

  it('skips redundant backend.set writes in set() and mutate() when stored value is unchanged', async () => {
    const store = new Map<string, unknown>();
    const setSpy = vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
    });
    const backend: StorageBackend = {
      get: vi.fn(async (keys) => {
        const out: Record<string, unknown> = {};
        const list = Array.isArray(keys) ? keys : keys ? [keys] : [];
        for (const k of list) {
          if (store.has(k)) out[k] = structuredClone(store.get(k));
        }
        return out;
      }),
      set: setSpy,
      remove: vi.fn(async () => {}),
      addChangeListener: () => () => {},
    };

    const storage = new StorageManager(backend);

    // First set writes once; second identical set is skipped
    await storage.set('aispp:registry', [{ id: 'wide-chat', order: 45 }]);
    await storage.set('aispp:registry', [{ id: 'wide-chat', order: 45 }]);
    expect(setSpy).toHaveBeenCalledTimes(1);

    // Changing a nested property writes once
    await storage.set('aispp:registry', [{ id: 'wide-chat', order: 46 }]);
    expect(setSpy).toHaveBeenCalledTimes(2);

    // No-op mutate on an existing key skips backend.set completely
    await storage.mutate('aispp:registry', [], (cur) => cur);
    expect(setSpy).toHaveBeenCalledTimes(2);

    // Real mutation writes once
    await storage.mutate<Array<{ id: string; order: number }>>('aispp:registry', [], (cur) => {
      cur.push({ id: 'draft-guard', order: 20 });
    });
    expect(setSpy).toHaveBeenCalledTimes(3);

    storage.dispose();
  });
});
