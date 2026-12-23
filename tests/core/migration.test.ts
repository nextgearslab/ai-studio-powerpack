import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrationIfNeeded } from '../../src/core/migration';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import { LOCAL_MIRROR_KEYS, STORAGE_KEYS } from '../../src/core/types';

function createMemoryBackend(): StorageBackend {
  const store = new Map<string, unknown>();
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
      for (const [k, v] of Object.entries(items)) store.set(k, v);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
    },
    addChangeListener() {
      return () => {};
    },
  };
}

describe('One-time localStorage migration', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('migrates all legacy keys once and skips subsequent runs', async () => {
    localStorage.setItem(
      'aistudio_config_save_v1',
      JSON.stringify({
        enabled: true,
        draftsEnabled: false,
        globalDrafts: false,
        model: 'gemini-2.5-pro',
        thinkingLevel: 'High',
        tools: { 'Code execution': true },
      })
    );
    localStorage.setItem(
      'aistudio_config_save_drafts_v1',
      JSON.stringify({
        byChat: { new_chat: { text: 'hello world', ts: 123, from: 'new_chat' } },
        lastActive: { text: 'hello world', ts: 123, from: 'new_chat' },
      })
    );
    localStorage.setItem(
      'aistudio_real_links_routes_v1',
      JSON.stringify({ passport: '/passport' })
    );
    localStorage.setItem(
      'aistudio_voice_loop_settings_v1',
      JSON.stringify({ rate: 1.4, silenceSec: 2.5 })
    );

    const storage = new StorageManager(createMemoryBackend());
    const first = await runMigrationIfNeeded(storage);
    expect(first.ran).toBe(true);
    expect(first.migratedSources).toHaveLength(4);

    const enabledMap = await storage.get<Record<string, boolean>>(STORAGE_KEYS.ENABLED_MAP, {});
    expect(enabledMap['config-save']).toBe(true);
    expect(enabledMap['draft-guard']).toBe(false);

    const savedConfig = await storage.get<{ model: string; thinkingLevel: string }>(
      STORAGE_KEYS.dataKey('config-save', 'savedConfig'),
      { model: '', thinkingLevel: '' }
    );
    expect(savedConfig.model).toBe('gemini-2.5-pro');
    expect(savedConfig.thinkingLevel).toBe('High');

    const routes = await storage.get<Record<string, string>>(
      STORAGE_KEYS.dataKey('real-links', 'routes'),
      {}
    );
    expect(routes.passport).toBe('/passport');

    const mirror = JSON.parse(localStorage.getItem(LOCAL_MIRROR_KEYS.FAST_MODEL_REDIRECT) || '{}');
    expect(mirror).toEqual({ enabled: true, model: 'gemini-2.5-pro' });

    // Second run must be a no-op
    const second = await runMigrationIfNeeded(storage);
    expect(second.ran).toBe(false);
  });

  it('never overwrites existing chrome.storage.local usage-meter state and preserves corrupted legacy JSON in a backup key', async () => {
    const backend = createMemoryBackend();
    const storage = new StorageManager(backend);
    const meterKey = STORAGE_KEYS.dataKey('usage-meter', 'state');
    const existingState = {
      version: 1,
      turns: [{ id: 'existing-turn-1' }],
      lockouts: [{ id: 'existing-lock-1' }],
    };
    await storage.set(meterKey, existingState);

    // Older localStorage data exists, but chrome.storage.local already has state
    localStorage.setItem(
      'aistudio_usage_meter_state_v1',
      JSON.stringify({ version: 1, turns: [], lockouts: [] })
    );

    const report = await runMigrationIfNeeded(storage);
    expect(report.ran).toBe(true);
    expect(report.migratedSources).not.toContain('aistudio_usage_meter_state_v1');

    const storedAfter = await storage.get<typeof existingState>(meterKey, {
      version: 1,
      turns: [],
      lockouts: [],
    });
    expect(storedAfter.turns).toHaveLength(1);
    expect(storedAfter.lockouts).toHaveLength(1);

    // Case 2: corrupted legacy JSON with no existing chrome.storage state -> saves timestamped backup, does not write blank state
    const backend2 = createMemoryBackend();
    const storage2 = new StorageManager(backend2);
    localStorage.setItem('aistudio_usage_meter_state_v1', '{broken-legacy-json');
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const report2 = await runMigrationIfNeeded(storage2);
    expect(report2.ran).toBe(true);

    const allStored = await backend2.get(null);
    expect(allStored[meterKey]).toBeUndefined();
    const backupKey = Object.keys(allStored).find((k) =>
      k.startsWith('aispp:data:usage-meter:state_backup_')
    );
    expect(backupKey).toBeDefined();
    expect(allStored[backupKey!]).toBe('{broken-legacy-json');
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  it('skips migration without overwriting when storage read fails or context is invalidated', async () => {
    const setSpy = vi.fn(async () => {});
    const failingBackend: StorageBackend = {
      get: vi.fn(async () => {
        throw new Error('Extension context invalidated.');
      }),
      set: setSpy,
      remove: vi.fn(async () => {}),
      addChangeListener: () => () => {},
    };
    localStorage.setItem('aistudio_usage_meter_state_v1', JSON.stringify({ turns: [] }));
    const storage = new StorageManager(failingBackend);

    const report = await runMigrationIfNeeded(storage);
    expect(report).toEqual({ ran: false, migratedSources: [] });
    expect(setSpy).not.toHaveBeenCalled();
  });
});
