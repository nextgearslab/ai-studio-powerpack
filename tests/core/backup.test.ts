import { describe, expect, it, vi } from 'vitest';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  SETTINGS_CATEGORY_ID,
  applyBackupImport,
  categorizeStorageSnapshot,
  createBackupBundle,
  isExcludedBackupKey,
  parseBackupBundle,
  type BackupPluginMeta,
} from '../../src/core/backup';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import { STORAGE_KEYS } from '../../src/core/types';

function createMemoryStorage(initial: Record<string, unknown> = {}, available = true): {
  storage: StorageManager;
  map: Map<string, unknown>;
  setSpy: ReturnType<typeof vi.fn>;
  removeSpy: ReturnType<typeof vi.fn>;
  setAvailable: (v: boolean) => void;
} {
  const map = new Map<string, unknown>(Object.entries(initial));
  let isAvail = available;

  const setSpy = vi.fn(async (items: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(items)) {
      map.set(k, structuredClone(v));
    }
  });
  const removeSpy = vi.fn(async (keys: string | string[]) => {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) {
      map.delete(k);
    }
  });

  const backend: StorageBackend = {
    isAvailable: () => isAvail,
    async get(keys) {
      if (keys === null) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of map.entries()) {
          out[k] = structuredClone(v);
        }
        return out;
      }
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (map.has(k)) out[k] = structuredClone(map.get(k));
      }
      return out;
    },
    set: setSpy,
    remove: removeSpy,
    addChangeListener: () => () => {},
  };

  return {
    storage: new StorageManager(backend),
    map,
    setSpy,
    removeSpy,
    setAvailable: (v: boolean) => {
      isAvail = v;
    },
  };
}

const SAMPLE_PLUGIN_META: BackupPluginMeta[] = [
  { id: 'config-save', name: 'Config Save', icon: '💾', order: 10, dataPortability: 'portable' },
  { id: 'draft-guard', name: 'Draft Guard', icon: '📝', order: 20 },
  {
    id: 'real-links',
    name: 'Real Sidebar Links',
    icon: '🔗',
    order: 30,
    dataPortability: 'portable',
    dataKeyPortability: { routes: 'portable', pins: 'account' },
  },
  { id: 'handoff-workflow', name: 'Handoff Workflow', icon: '↪', order: 45 },
  { id: 'usage-meter', name: 'Usage Meter', icon: '📊', order: 50 },
];

function createSampleSnapshot(): Record<string, unknown> {
  return {
    [STORAGE_KEYS.ENABLED_MAP]: { 'config-save': true, 'usage-meter': true },
    [STORAGE_KEYS.REGISTRY]: SAMPLE_PLUGIN_META.map((p) => ({
      ...p,
      description: 'Sample plugin',
      defaultEnabled: true,
      order: p.order ?? 100,
    })),
    [STORAGE_KEYS.LAUNCHER_POS]: { left: 400, top: 600 },
    [STORAGE_KEYS.QUICK_MENU_PREFS]: {
      pinnedIds: ['wide-chat:toggle-zen-mode'],
      hiddenIds: ['reply-notify:test-chime'],
      customOrder: [],
    },
    [STORAGE_KEYS.settingsKey('config-save')]: { showToasts: true },
    [STORAGE_KEYS.settingsKey('usage-meter')]: { showHud: true },
    [STORAGE_KEYS.dataKey('config-save', 'savedConfig')]: {
      model: 'gemini-2.5-pro',
      thinkingLevel: 'High',
      tools: { 'Grounding with Google Search': true },
    },
    [STORAGE_KEYS.dataKey('config-save', 'presets')]: {
      presets: [
        { id: 'preset-1', name: 'Concise Reviewer', content: 'Be direct.', updatedAt: 1700000000000 },
      ],
      defaultPresetId: 'preset-1',
      autoApplyDefaultPreset: false,
    },
    [STORAGE_KEYS.dataKey('real-links', 'routes')]: {
      playground: '/prompts/new_chat',
      history: '/library',
    },
    [STORAGE_KEYS.dataKey('real-links', 'pins')]: [
      { id: 'chat-sample-1', title: 'Sample Root', pinnedAt: 1700000000000, followLineage: true },
    ],
    [STORAGE_KEYS.dataKey('draft-guard', 'store')]: {
      byChat: {
        'chat-sample-1': { text: 'Unsent prompt draft', ts: 1700000000000, from: 'chat-sample-1' },
        new_chat: { text: 'Another draft', ts: 1700000001000, from: 'new_chat' },
      },
      lastActive: null,
    },
    [STORAGE_KEYS.dataKey('usage-meter', 'state')]: {
      turns: [{ id: 't1', model: 'gemini-2.5-pro' }, { id: 't2', model: 'gemini-2.5-flash' }],
      lockouts: [{ id: 'lo1', model: 'gemini-2.5-pro' }],
    },
    [STORAGE_KEYS.dataKey('handoff-workflow', 'lineage')]: {
      version: 1,
      nodes: {
        'chat-sample-1': { id: 'chat-sample-1', title: 'Sample Root', createdAt: 1, updatedAt: 1 },
        'chat-sample-2': { id: 'chat-sample-2', title: 'Sample Child', createdAt: 2, updatedAt: 2 },
      },
      edges: [{ id: 'e1', fromId: 'chat-sample-1', toId: 'chat-sample-2', createdAt: 2 }],
    },
    [STORAGE_KEYS.dataKey('handoff-workflow', 'history')]: [
      { id: 'h1', text: 'Sample brief body', createdAt: 2, sourceTitle: 'Sample Root', templateId: 'universal' },
    ],
    [STORAGE_KEYS.dataKey('handoff-workflow', 'chatStats')]: {
      'chat-sample-1': {
        promptId: 'chat-sample-1',
        firstSeenAt: 1000,
        lastActiveAt: 2000,
        activeDurationMs: 1000,
        turns: 8,
        peakContextTokens: 42000,
        totalTokens: 120000,
        totalInputTokens: 100000,
        totalOutputTokens: 15000,
        totalThinkingTokens: 5000,
        estimatedCostUsd: 0.45,
        modelsUsed: ['gemini-4-neon'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
    },
    // Transient & safety backup keys that must be excluded
    [STORAGE_KEYS.HEALTH_HISTORY]: [{ id: 'hh_1', kind: 'check-warn', sourceId: 'dom:test' }],
    [STORAGE_KEYS.dataKey('handoff-workflow', 'pendingHandoff')]: { text: 'temp' },
    [STORAGE_KEYS.dataKey('handoff-workflow', 'pendingLink')]: { fromId: 'chat-sample-1' },
    [STORAGE_KEYS.dataKey('handoff-workflow', 'modalDrafts')]: {
      prompt_alpha_01: { customNote: 'Temp unsent modal draft', updatedAt: 1700000000000 },
    },
    [STORAGE_KEYS.dataKey('usage-meter', 'state_backup_1700000000000')]: 'corrupted-raw',
    // Unrelated non-aispp key that must be excluded
    unrelated_extension_key: { shouldNotAppear: true },
  };
}

describe('isExcludedBackupKey', () => {
  it('excludes non-aispp keys, transient workflow keys, and safety backup keys', () => {
    expect(isExcludedBackupKey('other_key')).toBe(true);
    expect(isExcludedBackupKey('aispp')).toBe(true);
    expect(isExcludedBackupKey('')).toBe(true);
    expect(isExcludedBackupKey('aispp:data:handoff-workflow:pendingHandoff')).toBe(true);
    expect(isExcludedBackupKey('aispp:data:handoff-workflow:pendingLink')).toBe(true);
    expect(isExcludedBackupKey('aispp:data:handoff-workflow:modalDrafts')).toBe(true);
    expect(isExcludedBackupKey(STORAGE_KEYS.HEALTH_HISTORY)).toBe(true);
    expect(isExcludedBackupKey('aispp:data:usage-meter:state_backup_1700000000000')).toBe(true);
    expect(isExcludedBackupKey('aispp:data:any-plugin:foo_backup_42')).toBe(true);
  });

  it('allows valid aispp settings, UI, registry, and plugin data keys', () => {
    expect(isExcludedBackupKey('aispp:enabled')).toBe(false);
    expect(isExcludedBackupKey('aispp:registry')).toBe(false);
    expect(isExcludedBackupKey('aispp:ui:launcher_pos')).toBe(false);
    expect(isExcludedBackupKey(STORAGE_KEYS.QUICK_MENU_PREFS)).toBe(false);
    expect(isExcludedBackupKey('aispp:settings:config-save')).toBe(false);
    expect(isExcludedBackupKey('aispp:data:usage-meter:state')).toBe(false);
    expect(isExcludedBackupKey('aispp:data:handoff-workflow:lineage')).toBe(false);
    expect(isExcludedBackupKey('aispp:data:config-save:savedConfig')).toBe(false);
  });
});

describe('categorizeStorageSnapshot', () => {
  it('separates portable settings (including portable plugins) from account-data buckets', () => {
    const categories = categorizeStorageSnapshot(createSampleSnapshot(), SAMPLE_PLUGIN_META);
    const ids = categories.map((c) => c.id);

    expect(ids).toEqual([
      SETTINGS_CATEGORY_ID,
      'data:draft-guard',
      'data:real-links',
      'data:handoff-workflow',
      'data:usage-meter',
    ]);

    const settings = categories[0];
    expect(settings.portable).toBe(true);
    expect(settings.keys).toContain(STORAGE_KEYS.ENABLED_MAP);
    expect(settings.keys).toContain(STORAGE_KEYS.REGISTRY);
    expect(settings.keys).toContain(STORAGE_KEYS.LAUNCHER_POS);
    expect(settings.keys).toContain(STORAGE_KEYS.QUICK_MENU_PREFS);
    expect(settings.keys).toContain(STORAGE_KEYS.settingsKey('config-save'));
    expect(settings.keys).toContain(STORAGE_KEYS.dataKey('config-save', 'savedConfig'));
    expect(settings.keys).toContain(STORAGE_KEYS.dataKey('config-save', 'presets'));
    expect(settings.keys).toContain(STORAGE_KEYS.dataKey('real-links', 'routes'));
    expect(settings.keys).not.toContain(STORAGE_KEYS.dataKey('real-links', 'pins'));

    const pinsCat = categories.find((c) => c.id === 'data:real-links')!;
    expect(pinsCat.portable).toBe(false);
    expect(pinsCat.keys).toEqual([STORAGE_KEYS.dataKey('real-links', 'pins')]);
    expect(pinsCat.detailSummary).toContain('1 pinned chat');

    // Excluded keys must not appear anywhere
    const allIncludedKeys = categories.flatMap((c) => c.keys);
    expect(allIncludedKeys).not.toContain('unrelated_extension_key');
    expect(allIncludedKeys).not.toContain(STORAGE_KEYS.HEALTH_HISTORY);
    expect(allIncludedKeys).not.toContain(STORAGE_KEYS.dataKey('handoff-workflow', 'pendingHandoff'));
    expect(allIncludedKeys).not.toContain(STORAGE_KEYS.dataKey('handoff-workflow', 'pendingLink'));
    expect(allIncludedKeys).not.toContain(STORAGE_KEYS.dataKey('handoff-workflow', 'modalDrafts'));
    expect(allIncludedKeys).not.toContain(STORAGE_KEYS.dataKey('usage-meter', 'state_backup_1700000000000'));

    // Structural summaries
    const draftCat = categories.find((c) => c.id === 'data:draft-guard')!;
    expect(draftCat.portable).toBe(false);
    expect(draftCat.detailSummary).toContain('2 drafts');

    const handoffCat = categories.find((c) => c.id === 'data:handoff-workflow')!;
    expect(handoffCat.portable).toBe(false);
    expect(handoffCat.keys).toContain(STORAGE_KEYS.dataKey('handoff-workflow', 'chatStats'));
    expect(handoffCat.detailSummary).toContain('2 chats');
    expect(handoffCat.detailSummary).toContain('1 link');
    expect(handoffCat.detailSummary).toContain('1 saved brief');
    expect(handoffCat.detailSummary).toContain('1 chat stat');

    const meterCat = categories.find((c) => c.id === 'data:usage-meter')!;
    expect(meterCat.portable).toBe(false);
    expect(meterCat.detailSummary).toContain('2 turns');
    expect(meterCat.detailSummary).toContain('1 lockout');
  });

  it('dynamically discovers unknown future plugins and never crashes on malformed values', () => {
    const snapshot: Record<string, unknown> = {
      'aispp:settings:future-notes': { theme: 'dark' },
      'aispp:data:future-notes:bookmarks': null,
      'aispp:data:future-notes:malformed': 42,
      'aispp:data:prompt_archive:items': { turns: 'not-an-array', nodes: 'bad', byChat: null },
    };

    const categories = categorizeStorageSnapshot(snapshot);
    const futureNotes = categories.find((c) => c.id === 'data:future-notes');
    const promptArchive = categories.find((c) => c.id === 'data:prompt_archive');

    expect(futureNotes).toBeDefined();
    expect(futureNotes?.label).toBe('Future Notes');
    expect(futureNotes?.portable).toBe(false);
    expect(futureNotes?.keyCount).toBe(2);
    expect(futureNotes?.detailSummary).toBe('2 keys');

    expect(promptArchive).toBeDefined();
    expect(promptArchive?.label).toBe('Prompt Archive');
    expect(promptArchive?.portable).toBe(false);
    expect(promptArchive?.detailSummary).toBe('1 key');
  });
});

describe('createBackupBundle', () => {
  const fixedDate = new Date('2026-04-15T12:30:00.000Z');

  it('builds a full backup bundle with deterministic filename', () => {
    const snapshot = createSampleSnapshot();
    const categories = categorizeStorageSnapshot(snapshot, SAMPLE_PLUGIN_META);
    const res = createBackupBundle(
      snapshot,
      categories.map((c) => c.id),
      {
        extensionVersion: '1.2.0',
        pluginMeta: SAMPLE_PLUGIN_META,
        now: fixedDate,
      }
    );

    expect(res.bundle.format).toBe(BACKUP_FORMAT);
    expect(res.bundle.version).toBe(BACKUP_VERSION);
    expect(res.bundle.preset).toBe('full');
    expect(res.bundle.extensionVersion).toBe('1.2.0');
    expect(res.bundle.exportedAt).toBe('2026-04-15T12:30:00.000Z');
    expect(res.filename).toBe('ai-studio-powerpack-full-2026-04-15.json');
    expect(res.bundle.data).toHaveProperty(STORAGE_KEYS.dataKey('usage-meter', 'state'));
    expect(res.bundle.data).toHaveProperty(STORAGE_KEYS.dataKey('handoff-workflow', 'chatStats'));
    expect(res.bundle.data).toHaveProperty(STORAGE_KEYS.QUICK_MENU_PREFS);
    expect(res.bundle.data).toHaveProperty(STORAGE_KEYS.dataKey('config-save', 'savedConfig'));
    expect(res.bundle.data).not.toHaveProperty(STORAGE_KEYS.HEALTH_HISTORY);
    expect(res.bundle.data).not.toHaveProperty('unrelated_extension_key');
    expect(res.bundle.data).not.toHaveProperty(
      STORAGE_KEYS.dataKey('usage-meter', 'state_backup_1700000000000')
    );
  });

  it('builds a settings-only bundle excluding account history', () => {
    const snapshot = createSampleSnapshot();
    const res = createBackupBundle(snapshot, [SETTINGS_CATEGORY_ID], {
      extensionVersion: '1.2.0',
      pluginMeta: SAMPLE_PLUGIN_META,
      now: fixedDate,
    });

    expect(res.bundle.preset).toBe('settings-only');
    expect(res.bundle.categories).toEqual([SETTINGS_CATEGORY_ID]);
    expect(res.filename).toBe('ai-studio-powerpack-settings-2026-04-15.json');
    expect(res.bundle.data).toHaveProperty(STORAGE_KEYS.QUICK_MENU_PREFS);
    expect(res.bundle.data).toHaveProperty(STORAGE_KEYS.dataKey('config-save', 'savedConfig'));
    expect(res.bundle.data).not.toHaveProperty(STORAGE_KEYS.HEALTH_HISTORY);
    expect(res.bundle.data).toHaveProperty(STORAGE_KEYS.dataKey('config-save', 'presets'));
    expect(res.bundle.data).toHaveProperty(STORAGE_KEYS.dataKey('real-links', 'routes'));
    expect(res.bundle.data).not.toHaveProperty(STORAGE_KEYS.dataKey('real-links', 'pins'));
    expect(res.bundle.data).not.toHaveProperty(STORAGE_KEYS.dataKey('usage-meter', 'state'));
    expect(res.bundle.data).not.toHaveProperty(STORAGE_KEYS.dataKey('draft-guard', 'store'));
    expect(res.bundle.data).not.toHaveProperty(STORAGE_KEYS.dataKey('handoff-workflow', 'lineage'));
    expect(res.bundle.data).not.toHaveProperty(STORAGE_KEYS.dataKey('handoff-workflow', 'chatStats'));
  });

  it('builds a custom bundle when selecting a partial mix of categories', () => {
    const snapshot = createSampleSnapshot();
    const res = createBackupBundle(snapshot, [SETTINGS_CATEGORY_ID, 'data:draft-guard'], {
      extensionVersion: '1.2.0',
      pluginMeta: SAMPLE_PLUGIN_META,
      now: fixedDate,
    });

    expect(res.bundle.preset).toBe('custom');
    expect(res.bundle.categories).toEqual([SETTINGS_CATEGORY_ID, 'data:draft-guard']);
    expect(res.filename).toBe('ai-studio-powerpack-custom-2026-04-15.json');
    expect(res.bundle.data).toHaveProperty(STORAGE_KEYS.dataKey('draft-guard', 'store'));
    expect(res.bundle.data).not.toHaveProperty(STORAGE_KEYS.dataKey('usage-meter', 'state'));
  });
});

describe('parseBackupBundle', () => {
  it('validates a well-formed bundle and computes category previews', () => {
    const created = createBackupBundle(
      createSampleSnapshot(),
      [SETTINGS_CATEGORY_ID, 'data:usage-meter'],
      { pluginMeta: SAMPLE_PLUGIN_META, extensionVersion: '1.0.0' }
    );

    const parsed = parseBackupBundle(created.json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.totalKeys).toBe(created.keyCount);
    expect(parsed.strippedKeys).toBe(0);
    expect(parsed.sizeBytes).toBeGreaterThan(0);
    expect(parsed.categories.map((c) => c.id)).toEqual([
      SETTINGS_CATEGORY_ID,
      'data:usage-meter',
    ]);
  });

  it('rejects invalid JSON, wrong format, unsupported version, and invalid data payloads', () => {
    expect(parseBackupBundle('')).toMatchObject({ ok: false });
    expect(parseBackupBundle('{not valid json')).toMatchObject({ ok: false });
    expect(parseBackupBundle('[]')).toMatchObject({ ok: false });

    expect(
      parseBackupBundle(JSON.stringify({ format: 'other-format', version: 1, data: {} }))
    ).toMatchObject({ ok: false });

    expect(
      parseBackupBundle(JSON.stringify({ format: BACKUP_FORMAT, version: 2, data: {} }))
    ).toMatchObject({ ok: false });

    expect(
      parseBackupBundle(JSON.stringify({ format: BACKUP_FORMAT, version: 1, data: ['bad'] }))
    ).toMatchObject({ ok: false });
  });

  it('strips non-aispp keys, transient workflow keys, and safety backup keys on import', () => {
    const raw = JSON.stringify({
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: '2026-04-15T00:00:00.000Z',
      extensionVersion: '1.0.0',
      preset: 'full',
      categories: [SETTINGS_CATEGORY_ID],
      data: {
        'aispp:enabled': { 'config-save': true },
        'aispp:data:handoff-workflow:pendingHandoff': { text: 'transient' },
        'aispp:data:handoff-workflow:pendingLink': { fromId: 'x' },
        'aispp:data:handoff-workflow:modalDrafts': { prompt_alpha_01: { customNote: 'temp', updatedAt: 1 } },
        'aispp:data:usage-meter:state_backup_1700000001234': 'raw',
        evil_foreign_key: 'should-be-stripped',
      },
    });

    const parsed = parseBackupBundle(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.totalKeys).toBe(1);
    expect(parsed.strippedKeys).toBe(5);
    expect(Object.keys(parsed.bundle.data)).toEqual(['aispp:enabled']);
  });
});

describe('applyBackupImport', () => {
  it('selectively restores checked categories while leaving unchecked local data untouched', async () => {
    const localInitial: Record<string, unknown> = {
      [STORAGE_KEYS.MIGRATED_V1]: true,
      [STORAGE_KEYS.ENABLED_MAP]: { 'config-save': false },
      [STORAGE_KEYS.settingsKey('config-save')]: { showToasts: false },
      [STORAGE_KEYS.settingsKey('stale-plugin')]: { oldOpt: true },
      [STORAGE_KEYS.dataKey('config-save', 'savedConfig')]: { model: 'old-model', thinkingLevel: null, tools: {} },
      [STORAGE_KEYS.dataKey('usage-meter', 'state')]: { turns: [{ id: 'local-turn' }], lockouts: [] },
      [STORAGE_KEYS.dataKey('usage-meter', 'state_backup_1700000000000')]: 'keep-local-backup',
      [STORAGE_KEYS.dataKey('draft-guard', 'store')]: { byChat: { 'chat-local': { text: 'Local draft', ts: 1, from: 'chat-local' } }, lastActive: null },
      foreign_key: 'untouched',
    };

    const { storage, map } = createMemoryStorage(localInitial);

    const incomingCreated = createBackupBundle(
      createSampleSnapshot(),
      [SETTINGS_CATEGORY_ID, 'data:usage-meter', 'data:draft-guard'],
      { pluginMeta: SAMPLE_PLUGIN_META }
    );

    // Import ONLY settings from a Full Backup (cross-account migration flow)
    const res = await applyBackupImport(storage, incomingCreated.bundle, [SETTINGS_CATEGORY_ID], {
      pluginMeta: SAMPLE_PLUGIN_META,
    });

    expect(res.writtenKeys).toBeGreaterThan(0);
    expect(res.removedKeys).toBe(1); // stale-plugin settings removed

    // Settings & portable plugin data were updated
    expect(map.get(STORAGE_KEYS.ENABLED_MAP)).toEqual({ 'config-save': true, 'usage-meter': true });
    expect(map.get(STORAGE_KEYS.dataKey('config-save', 'savedConfig'))).toMatchObject({
      model: 'gemini-2.5-pro',
    });
    expect(map.has(STORAGE_KEYS.settingsKey('stale-plugin'))).toBe(false);
    // Migration sentinel preserved
    expect(map.get(STORAGE_KEYS.MIGRATED_V1)).toBe(true);

    // Unchecked account-data categories remained 100% untouched
    expect(map.get(STORAGE_KEYS.dataKey('usage-meter', 'state'))).toEqual({
      turns: [{ id: 'local-turn' }],
      lockouts: [],
    });
    expect(map.get(STORAGE_KEYS.dataKey('draft-guard', 'store'))).toEqual(
      localInitial[STORAGE_KEYS.dataKey('draft-guard', 'store')]
    );
    expect(map.get(STORAGE_KEYS.dataKey('usage-meter', 'state_backup_1700000000000'))).toBe(
      'keep-local-backup'
    );
    expect(map.get('foreign_key')).toBe('untouched');
    storage.dispose();
  });

  it('replaces and cleans stale keys within a selected account-data category only', async () => {
    const localInitial: Record<string, unknown> = {
      [STORAGE_KEYS.dataKey('handoff-workflow', 'lineage')]: { version: 1, nodes: {}, edges: [] },
      [STORAGE_KEYS.dataKey('handoff-workflow', 'history')]: [{ id: 'old-brief' }],
      [STORAGE_KEYS.dataKey('handoff-workflow', 'legacyExtra')]: { obsolete: true },
      [STORAGE_KEYS.dataKey('usage-meter', 'state')]: { turns: [{ id: 'keep-me' }], lockouts: [] },
    };

    const { storage, map } = createMemoryStorage(localInitial);
    const created = createBackupBundle(createSampleSnapshot(), ['data:handoff-workflow'], {
      pluginMeta: SAMPLE_PLUGIN_META,
    });

    const res = await applyBackupImport(storage, created.bundle, ['data:handoff-workflow'], {
      pluginMeta: SAMPLE_PLUGIN_META,
    });

    expect(res.writtenKeys).toBe(3); // lineage + history + chatStats
    expect(res.removedKeys).toBe(1); // legacyExtra cleaned
    expect(map.has(STORAGE_KEYS.dataKey('handoff-workflow', 'legacyExtra'))).toBe(false);
    expect(map.get(STORAGE_KEYS.dataKey('handoff-workflow', 'history'))).toHaveLength(1);
    expect(map.get(STORAGE_KEYS.dataKey('usage-meter', 'state'))).toEqual({
      turns: [{ id: 'keep-me' }],
      lockouts: [],
    });
    storage.dispose();
  });

  it('handles unavailable storage safely without writing or throwing', async () => {
    const { storage, setSpy, removeSpy } = createMemoryStorage(
      { [STORAGE_KEYS.ENABLED_MAP]: { 'config-save': false } },
      false
    );
    const created = createBackupBundle(createSampleSnapshot(), [SETTINGS_CATEGORY_ID], {
      pluginMeta: SAMPLE_PLUGIN_META,
    });

    const res = await applyBackupImport(storage, created.bundle, [SETTINGS_CATEGORY_ID], {
      pluginMeta: SAMPLE_PLUGIN_META,
    });

    expect(res).toEqual({ writtenKeys: 0, removedKeys: 0 });
    expect(setSpy).not.toHaveBeenCalled();
    expect(removeSpy).not.toHaveBeenCalled();
    storage.dispose();
  });

  it('round-trips handoff-workflow chat tags under data:handoff-workflow without breaking settings-only exports', async () => {
    const tagsKey = STORAGE_KEYS.dataKey('handoff-workflow', 'tags');
    const tagsPayload = {
      version: 1,
      tags: [{ id: 't_work', name: 'Work', color: 'blue' }],
      assignments: { prompt_alpha_01: ['t_work'] },
    };
    const snapshot = {
      ...createSampleSnapshot(),
      [tagsKey]: tagsPayload,
    };

    const categories = categorizeStorageSnapshot(snapshot, SAMPLE_PLUGIN_META);
    const handoffCat = categories.find((c) => c.id === 'data:handoff-workflow');
    expect(handoffCat?.keys).toContain(tagsKey);
    expect(handoffCat?.detailSummary).toContain('1 tag');

    // Settings-only export excludes account-scoped tags
    const settingsOnly = createBackupBundle(snapshot, [SETTINGS_CATEGORY_ID], {
      pluginMeta: SAMPLE_PLUGIN_META,
    });
    expect(settingsOnly.bundle.data[tagsKey]).toBeUndefined();

    // Full / handoff-workflow backup round-trips tags cleanly
    const full = createBackupBundle(snapshot, ['data:handoff-workflow'], {
      pluginMeta: SAMPLE_PLUGIN_META,
    });
    const parsed = parseBackupBundle(full.json, SAMPLE_PLUGIN_META);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const { storage, map } = createMemoryStorage({});
    await applyBackupImport(storage, parsed.bundle, ['data:handoff-workflow'], {
      pluginMeta: SAMPLE_PLUGIN_META,
    });
    expect(map.get(tagsKey)).toEqual(tagsPayload);
    storage.dispose();
  });
});
