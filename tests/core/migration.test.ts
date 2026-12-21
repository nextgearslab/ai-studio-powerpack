import { beforeEach, describe, expect, it } from 'vitest';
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
});
