import { STORAGE_KEYS, type ScopedPluginStorage } from './types';

type ChangeListener = (next: unknown, prev: unknown) => void;

export interface StorageBackend {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  addChangeListener(cb: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void): () => void;
}

function isContextValid(): boolean {
  try {
    return Boolean(globalThis.chrome?.runtime?.id);
  } catch {
    return false;
  }
}

function isContextInvalidatedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return msg.includes('Extension context invalidated');
}

function createChromeLocalBackend(): StorageBackend {
  return {
    async get(keys) {
      if (!isContextValid()) return {};
      try {
        return await chrome.storage.local.get(keys);
      } catch (err) {
        if (isContextInvalidatedError(err)) return {};
        throw err;
      }
    },
    async set(items) {
      if (!isContextValid()) return;
      try {
        await chrome.storage.local.set(items);
      } catch (err) {
        if (isContextInvalidatedError(err)) return;
        throw err;
      }
    },
    async remove(keys) {
      if (!isContextValid()) return;
      try {
        await chrome.storage.local.remove(keys);
      } catch (err) {
        if (isContextInvalidatedError(err)) return;
        throw err;
      }
    },
    addChangeListener(cb) {
      if (!isContextValid()) return () => {};
      const handler = (
        changes: Record<string, chrome.storage.StorageChange>,
        areaName: string
      ) => {
        if (areaName !== 'local') return;
        cb(changes);
      };
      try {
        chrome.storage.onChanged.addListener(handler);
      } catch (err) {
        if (isContextInvalidatedError(err)) return () => {};
        throw err;
      }
      return () => {
        if (!isContextValid()) return;
        try {
          chrome.storage.onChanged.removeListener(handler);
        } catch (err) {
          if (!isContextInvalidatedError(err)) throw err;
        }
      };
    },
  };
}

export class StorageManager {
  private readonly backend: StorageBackend;
  private readonly listeners = new Map<string, Set<ChangeListener>>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly removeBackendListener: () => void;

  constructor(backend: StorageBackend = createChromeLocalBackend()) {
    this.backend = backend;
    this.removeBackendListener = this.backend.addChangeListener((changes) => {
      for (const [key, change] of Object.entries(changes)) {
        const set = this.listeners.get(key);
        if (!set || set.size === 0) continue;
        for (const fn of Array.from(set)) {
          try {
            fn(change.newValue, change.oldValue);
          } catch (err) {
            console.error(`[AI Studio Powerpack] Storage listener error for "${key}":`, err);
          }
        }
      }
    });
  }

  async get<T>(key: string, fallback: T): Promise<T> {
    try {
      const result = await this.backend.get(key);
      if (Object.prototype.hasOwnProperty.call(result, key) && result[key] !== undefined) {
        return result[key] as T;
      }
      return fallback;
    } catch (err) {
      if (!isContextInvalidatedError(err)) {
        console.error(`[AI Studio Powerpack] Storage get failed for "${key}":`, err);
      }
      return fallback;
    }
  }

  async set<T>(key: string, value: T): Promise<void> {
    await this.enqueue(key, async () => {
      try {
        await this.backend.set({ [key]: value });
      } catch (err) {
        if (!isContextInvalidatedError(err)) throw err;
      }
    });
  }

  async setMany(items: Record<string, unknown>): Promise<void> {
    try {
      await this.backend.set(items);
    } catch (err) {
      if (!isContextInvalidatedError(err)) throw err;
    }
  }

  async remove(key: string): Promise<void> {
    await this.enqueue(key, async () => {
      try {
        await this.backend.remove(key);
      } catch (err) {
        if (!isContextInvalidatedError(err)) throw err;
      }
    });
  }

  /**
   * Atomic per-key read-modify-write serialized through a promise queue so rapid
   * concurrent updates never clobber each other.
   */
  async mutate<T>(key: string, fallback: T, mutator: (current: T) => T | void): Promise<T> {
    return await this.enqueue(key, async () => {
      const current = await this.get<T>(key, structuredCloneSafe(fallback));
      const cloned = structuredCloneSafe(current);
      const returned = mutator(cloned);
      const next = returned !== undefined ? returned : cloned;
      try {
        await this.backend.set({ [key]: next });
      } catch (err) {
        if (!isContextInvalidatedError(err)) throw err;
      }
      return next;
    });
  }

  onKeyChange<T>(key: string, listener: (next: T | undefined, prev: T | undefined) => void): () => void {
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    const wrapped = listener as ChangeListener;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
      if (set && set.size === 0) {
        this.listeners.delete(key);
      }
    };
  }

  createScoped<TSettings extends Record<string, unknown>>(
    pluginId: string,
    defaultSettings: TSettings
  ): ScopedPluginStorage<TSettings> {
    const settingsKey = STORAGE_KEYS.settingsKey(pluginId);

    const mergeSettings = (raw: unknown): TSettings => {
      if (!raw || typeof raw !== 'object') return { ...defaultSettings };
      return { ...defaultSettings, ...(raw as Partial<TSettings>) };
    };

    return {
      getSettings: async () => {
        const raw = await this.get<Partial<TSettings> | undefined>(settingsKey, undefined);
        return mergeSettings(raw);
      },
      setSettings: async (partial) => {
        return await this.mutate<TSettings>(settingsKey, { ...defaultSettings }, (cur) => ({
          ...defaultSettings,
          ...cur,
          ...partial,
        }));
      },
      getData: async <T>(key: string, fallback: T) => {
        return await this.get<T>(STORAGE_KEYS.dataKey(pluginId, key), fallback);
      },
      setData: async <T>(key: string, value: T) => {
        await this.set(STORAGE_KEYS.dataKey(pluginId, key), value);
      },
      mutateData: async <T>(key: string, fallback: T, mutator: (current: T) => T | void) => {
        return await this.mutate<T>(STORAGE_KEYS.dataKey(pluginId, key), fallback, mutator);
      },
      removeData: async (key: string) => {
        await this.remove(STORAGE_KEYS.dataKey(pluginId, key));
      },
      onDataChange: <T>(key: string, listener: (next: T | undefined, prev: T | undefined) => void) => {
        return this.onKeyChange<T>(STORAGE_KEYS.dataKey(pluginId, key), listener);
      },
      onSettingsChange: (listener) => {
        return this.onKeyChange<Partial<TSettings>>(settingsKey, (next, prev) => {
          listener(mergeSettings(next), mergeSettings(prev));
        });
      },
      readExternalData: async <T>(otherPluginId: string, key: string, fallback: T) => {
        return await this.get<T>(STORAGE_KEYS.dataKey(otherPluginId, key), fallback);
      },
    };
  }

  dispose(): void {
    this.removeBackendListener();
    this.listeners.clear();
  }

  private enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    const tracked = next.finally(() => {
      if (this.locks.get(key) === tracked) {
        this.locks.delete(key);
      }
    });
    this.locks.set(key, tracked);
    return next;
  }
}

function structuredCloneSafe<T>(val: T): T {
  if (val === null || typeof val !== 'object') return val;
  try {
    return structuredClone(val);
  } catch {
    return JSON.parse(JSON.stringify(val)) as T;
  }
}
