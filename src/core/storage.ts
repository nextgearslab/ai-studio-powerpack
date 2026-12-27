import {
  STORAGE_KEYS,
  type HealthMonitorApi,
  type ScopedPluginStorage,
  type StorageReadResult,
} from './types';

type ChangeListener = (next: unknown, prev: unknown) => void;

export class StorageMutationAbort extends Error {
  constructor(message = 'Storage mutation aborted') {
    super(message);
    this.name = 'StorageMutationAbort';
  }
}

export interface StorageBackend {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
  addChangeListener(cb: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void): () => void;
  isAvailable?: () => boolean;
}

function isContextValid(): boolean {
  try {
    return Boolean(globalThis.chrome?.runtime?.id);
  } catch {
    return false;
  }
}

function isContextInvalidatedError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase();
  return (
    msg.includes('extension context invalidated') ||
    msg.includes("can't access dead object") ||
    msg.includes('context is inactive') ||
    msg.includes("actor 'conduits' destroyed")
  );
}

function createChromeLocalBackend(): StorageBackend {
  return {
    isAvailable: isContextValid,
    async get(keys) {
      if (!isContextValid()) {
        throw new Error('Extension context invalidated.');
      }
      return await chrome.storage.local.get(keys);
    },
    async set(items) {
      if (!isContextValid()) {
        throw new Error('Extension context invalidated.');
      }
      await chrome.storage.local.set(items);
    },
    async remove(keys) {
      if (!isContextValid()) {
        throw new Error('Extension context invalidated.');
      }
      await chrome.storage.local.remove(keys);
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
  private readonly cache = new Map<string, unknown>();
  private readonly removeBackendListener: () => void;
  private contextInvalidated = false;
  private health: HealthMonitorApi | null = null;

  constructor(backend: StorageBackend = createChromeLocalBackend()) {
    this.backend = backend;
    this.removeBackendListener = this.backend.addChangeListener((changes) => {
      for (const [key, change] of Object.entries(changes)) {
        if (change.newValue === undefined) {
          this.cache.delete(key);
        } else {
          this.cache.set(key, structuredCloneSafe(change.newValue));
        }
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

  setHealthMonitor(health: HealthMonitorApi | null): void {
    this.health = health;
  }

  isAvailable(): boolean {
    if (this.contextInvalidated) return false;
    return this.backend.isAvailable ? this.backend.isAvailable() : true;
  }

  async getWithStatus<T>(key: string): Promise<StorageReadResult<T>> {
    if (!this.isAvailable()) {
      return { status: 'invalidated' };
    }
    try {
      const result = await this.backend.get(key);
      if (Object.prototype.hasOwnProperty.call(result, key) && result[key] !== undefined) {
        this.cache.set(key, structuredCloneSafe(result[key]));
        return { status: 'ok', found: true, value: result[key] as T };
      }
      this.cache.delete(key);
      return { status: 'ok', found: false };
    } catch (err) {
      if (isContextInvalidatedError(err)) {
        this.contextInvalidated = true;
        return { status: 'invalidated' };
      }
      console.error(`[AI Studio Powerpack] Storage get failed for "${key}":`, err);
      this.reportStorageWarning(
        `core:storage-read:${key}`,
        `Storage read error for "${key}"`,
        err instanceof Error ? err.message : String(err ?? 'Unknown error')
      );
      return { status: 'error', error: err };
    }
  }

  async get<T>(key: string, fallback: T): Promise<T> {
    if (!this.isAvailable()) {
      return this.cache.has(key) ? structuredCloneSafe(this.cache.get(key) as T) : fallback;
    }
    try {
      const result = await this.backend.get(key);
      if (Object.prototype.hasOwnProperty.call(result, key) && result[key] !== undefined) {
        this.cache.set(key, structuredCloneSafe(result[key]));
        return result[key] as T;
      }
      this.cache.delete(key);
      return fallback;
    } catch (err) {
      if (isContextInvalidatedError(err)) {
        this.contextInvalidated = true;
      } else {
        console.error(`[AI Studio Powerpack] Storage get failed for "${key}":`, err);
        this.reportStorageWarning(
          `core:storage-read:${key}`,
          `Storage read fallback used for "${key}"`,
          err instanceof Error ? err.message : String(err ?? 'Unknown error')
        );
      }
      return this.cache.has(key) ? structuredCloneSafe(this.cache.get(key) as T) : fallback;
    }
  }

  async set<T>(key: string, value: T): Promise<void> {
    await this.enqueue(key, async () => {
      if (!this.isAvailable()) return;
      // Skip redundant chrome.storage.local.set writes when cached value is already identical
      if (!/_backup_/i.test(key) && this.cache.has(key) && deepEqual(this.cache.get(key), value)) {
        return;
      }
      try {
        await this.backend.set({ [key]: value });
        this.cache.set(key, structuredCloneSafe(value));
        if (/_backup_/i.test(key)) {
          this.reportStorageWarning(
            `core:storage-backup:${key}`,
            `Storage backup key created ("${key}")`,
            'A backup key was written after a state parse/validation fallback.'
          );
        }
      } catch (err) {
        if (isContextInvalidatedError(err)) {
          this.contextInvalidated = true;
          return;
        }
        throw err;
      }
    });
  }

  async getAll(): Promise<Record<string, unknown>> {
    if (!this.isAvailable()) {
      const cached: Record<string, unknown> = {};
      for (const [k, v] of this.cache.entries()) {
        cached[k] = structuredCloneSafe(v);
      }
      return cached;
    }
    try {
      const result = await this.backend.get(null);
      const out: Record<string, unknown> = {};
      if (result && typeof result === 'object') {
        for (const [k, v] of Object.entries(result)) {
          if (v !== undefined) {
            const cloned = structuredCloneSafe(v);
            this.cache.set(k, cloned);
            out[k] = structuredCloneSafe(cloned);
          }
        }
      }
      return out;
    } catch (err) {
      if (isContextInvalidatedError(err)) {
        this.contextInvalidated = true;
        const cached: Record<string, unknown> = {};
        for (const [k, v] of this.cache.entries()) {
          cached[k] = structuredCloneSafe(v);
        }
        return cached;
      }
      console.error('[AI Studio Powerpack] Storage getAll failed:', err);
      throw err;
    }
  }

  async setMany(items: Record<string, unknown>): Promise<void> {
    if (!this.isAvailable() || Object.keys(items).length === 0) return;
    try {
      await this.backend.set(items);
      for (const [k, v] of Object.entries(items)) {
        this.cache.set(k, structuredCloneSafe(v));
      }
    } catch (err) {
      if (isContextInvalidatedError(err)) {
        this.contextInvalidated = true;
        return;
      }
      throw err;
    }
  }

  async removeMany(keys: string[]): Promise<void> {
    if (!this.isAvailable() || keys.length === 0) return;
    try {
      await this.backend.remove(keys);
      for (const k of keys) {
        this.cache.delete(k);
      }
    } catch (err) {
      if (isContextInvalidatedError(err)) {
        this.contextInvalidated = true;
        return;
      }
      throw err;
    }
  }

  async remove(key: string): Promise<void> {
    await this.enqueue(key, async () => {
      if (!this.isAvailable()) return;
      try {
        await this.backend.remove(key);
        this.cache.delete(key);
      } catch (err) {
        if (isContextInvalidatedError(err)) {
          this.contextInvalidated = true;
          return;
        }
        throw err;
      }
    });
  }

  /**
   * Atomic per-key read-modify-write serialized through a promise queue so rapid
   * concurrent updates never clobber each other.
   *
   * Safety guarantees:
   * - On a backend read error, NEVER writes `fallback` over existing storage.
   * - On extension context invalidation, preserves the last known cached value
   *   instead of resetting to blank `fallback` and skips backend writes.
   */
  async mutate<T>(key: string, fallback: T, mutator: (current: T) => T | void): Promise<T> {
    return await this.enqueue(key, async () => {
      const read = await this.getWithStatus<T>(key);
      if (read.status === 'error') {
        throw read.error;
      }
      if (read.status === 'invalidated') {
        const base = this.cache.has(key)
          ? structuredCloneSafe(this.cache.get(key) as T)
          : structuredCloneSafe(fallback);
        const returned = mutator(base);
        const next = returned !== undefined ? returned : base;
        if (this.cache.has(key)) {
          this.cache.set(key, structuredCloneSafe(next));
        }
        return next;
      }

      const current = read.found
        ? structuredCloneSafe(read.value)
        : structuredCloneSafe(fallback);
      const returned = mutator(current);
      const next = returned !== undefined ? returned : current;
      // Skip redundant storage write + cross-tab onChanged broadcast when mutator made no changes
      if (read.found && deepEqual(read.value, next)) {
        return next;
      }
      try {
        await this.backend.set({ [key]: next });
        this.cache.set(key, structuredCloneSafe(next));
      } catch (err) {
        if (isContextInvalidatedError(err)) {
          this.contextInvalidated = true;
          return next;
        }
        throw err;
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
      getDataWithStatus: async <T>(key: string) => {
        return await this.getWithStatus<T>(STORAGE_KEYS.dataKey(pluginId, key));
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
      onExternalDataChange: <T>(
        otherPluginId: string,
        key: string,
        listener: (next: T | undefined, prev: T | undefined) => void
      ) => {
        return this.onKeyChange<T>(STORAGE_KEYS.dataKey(otherPluginId, key), listener);
      },
      isAvailable: () => this.isAvailable(),
    };
  }

  dispose(): void {
    this.removeBackendListener();
    this.listeners.clear();
  }

  private reportStorageWarning(id: string, message: string, details?: string): void {
    try {
      this.health?.reportAnomaly({
        id,
        source: 'storage',
        category: 'core',
        severity: 'warn',
        message,
        details,
      });
    } catch {
      // Never allow diagnostic reporting to break storage operations
    }
  }

  private enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    const tracked = next
      .catch(() => undefined)
      .finally(() => {
        if (this.locks.get(key) === tracked) {
          this.locks.delete(key);
        }
      });
    this.locks.set(key, tracked);
    return next;
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
    if (!deepEqual(objA[key], objB[key])) return false;
  }
  return true;
}

function structuredCloneSafe<T>(val: T): T {
  if (val === null || typeof val !== 'object') return val;
  try {
    return structuredClone(val);
  } catch {
    return JSON.parse(JSON.stringify(val)) as T;
  }
}
