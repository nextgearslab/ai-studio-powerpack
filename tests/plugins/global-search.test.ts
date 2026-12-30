import { afterEach, describe, expect, it, vi } from 'vitest';
import { aistudioAdapter } from '../../src/adapters/aistudio';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import {
  STORAGE_KEYS,
  type MainBridgeClient,
  type PowerpackPlugin,
} from '../../src/core/types';
import { CommandPalette } from '../../src/core/ui/command-palette';
import { ShadowHostManager } from '../../src/core/ui/shadow-host';
import {
  buildLocalChatSearchIndex,
  cleanMarkdownForSnippet,
  extractSnippetParts,
  searchLocalChats,
  type LocalChatSearchHistoryEntry,
  type LocalChatStatsRecord,
} from '../../src/plugins/handoff-workflow/global-search';
import { plugin as handoffWorkflowPlugin } from '../../src/plugins/handoff-workflow/index';
import type { LineageStore } from '../../src/plugins/handoff-workflow/lineage';
import type { PinnedChat } from '../../src/plugins/real-links/pins';

function createMemoryBackend(initial: Record<string, unknown> = {}): {
  backend: StorageBackend;
  store: Map<string, unknown>;
} {
  const store = new Map<string, unknown>(Object.entries(initial));
  const listeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
  >();

  const backend: StorageBackend = {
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

  return { backend, store };
}

const mockBridge: MainBridgeClient = {
  setFlag: vi.fn(),
  setFlags: vi.fn(),
  requestStats: vi.fn(),
};

describe('buildLocalChatSearchIndex', () => {
  it('merges and dedupes entries across lineage, history briefs, pins, and chatStats by promptId', () => {
    const lineage: LineageStore = {
      version: 1,
      nodes: {
        prompt_alpha_01: {
          id: 'prompt_alpha_01',
          title: '[TRANSFERRED] Project Alpha',
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_100_000,
          note: 'Initial scoping checklist',
        },
        prompt_alpha_02: {
          id: 'prompt_alpha_02',
          title: 'Project Alpha Part 2',
          createdAt: 1_700_000_200_000,
          updatedAt: 1_700_000_300_000,
          note: 'Follow-up release checklist',
        },
      },
      edges: [
        {
          id: 'prompt_alpha_01->prompt_alpha_02',
          fromId: 'prompt_alpha_01',
          toId: 'prompt_alpha_02',
          createdAt: 1_700_000_200_000,
          template: 'coding',
          historyId: 'hist_alpha_01',
          briefPreview: 'Short preview fallback',
        },
      ],
      chainNames: {
        prompt_alpha_01: 'Alpha Workspace',
      },
    };

    const history: LocalChatSearchHistoryEntry[] = [
      {
        id: 'hist_alpha_01',
        text: '## Backup Checklist\nVerify encrypted archive export before upgrade.',
        createdAt: 1_700_000_200_000,
        sourceTitle: 'Project Alpha',
        templateId: 'coding',
      },
      {
        id: 'hist_linked_02',
        text: 'Notes on container build optimization.',
        createdAt: 1_700_000_400_000,
        sourceTitle: 'Project Beta',
        templateId: 'universal',
        targetPromptId: 'prompt_beta_01',
      },
      {
        id: 'hist_orphan_03',
        text: '## Standalone Handoff\nMigration steps for schema v2 rollback.',
        createdAt: 1_700_000_500_000,
        sourceTitle: 'Schema Rollback Plan',
        templateId: 'universal',
      },
    ];

    const chatStats: Record<string, LocalChatStatsRecord> = {
      prompt_alpha_02: {
        promptId: 'prompt_alpha_02',
        firstSeenAt: 1_700_000_200_000,
        lastActiveAt: 1_700_000_900_000,
        activeDurationMs: 120_000,
        turns: 6,
        peakContextTokens: 45_000,
        totalTokens: 90_000,
        totalInputTokens: 70_000,
        totalOutputTokens: 20_000,
        totalThinkingTokens: 0,
        estimatedCostUsd: 0.2,
        modelsUsed: ['gemini-2.5-pro'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
      prompt_gamma_03: {
        promptId: 'prompt_gamma_03',
        title: 'Project Gamma Telemetry',
        firstSeenAt: 1_700_000_100_000,
        lastActiveAt: 1_700_000_800_000,
        activeDurationMs: 30_000,
        turns: 2,
        peakContextTokens: 10_000,
        totalTokens: 15_000,
        totalInputTokens: 10_000,
        totalOutputTokens: 5_000,
        totalThinkingTokens: 0,
        estimatedCostUsd: 0.05,
        modelsUsed: ['gemini-2.5-flash'],
        canceledTurns: 0,
        safetyTurns: 0,
      },
    };

    const pins: PinnedChat[] = [
      {
        id: 'prompt_alpha_01',
        title: 'Project Alpha',
        pinnedAt: 1_700_000_050_000,
        followLineage: true,
        customLabel: 'Alpha Pin Alias',
      },
      {
        id: 'prompt_delta_04',
        title: 'Project Delta',
        pinnedAt: 1_700_000_600_000,
        followLineage: true,
      },
    ];

    const entries = buildLocalChatSearchIndex({
      lineage,
      history,
      chatStats,
      pins,
    });

    // Prompt IDs should each appear exactly once (no duplicate rows)
    const chatIds = entries.filter((e) => e.kind === 'chat').map((e) => e.promptId);
    expect(new Set(chatIds).size).toBe(chatIds.length);
    expect(chatIds.sort()).toEqual([
      'prompt_alpha_01',
      'prompt_alpha_02',
      'prompt_beta_01',
      'prompt_delta_04',
      'prompt_gamma_03',
    ]);

    // prompt_alpha_02 should merge lineage title + note + edge-linked full brief + chatStats timestamp + pin status
    const alpha2 = entries.find((e) => e.promptId === 'prompt_alpha_02');
    expect(alpha2).toBeDefined();
    expect(alpha2?.title).toBe('Project Alpha Part 2');
    expect(alpha2?.note).toBe('Follow-up release checklist');
    expect(alpha2?.briefText).toContain('encrypted archive export');
    expect(alpha2?.hasFullBrief).toBe(true);
    expect(alpha2?.lineageStep).toBe(2);
    expect(alpha2?.lineageTotal).toBe(2);
    expect(alpha2?.timestamp).toBe(1_700_000_900_000);
    expect(alpha2?.isPinned).toBe(true);
    expect(alpha2?.matchedPinIds).toContain('prompt_alpha_01');

    // prompt_alpha_01 strips [TRANSFERRED] for clean display title while keeping rawTitle searchable
    const alpha1 = entries.find((e) => e.promptId === 'prompt_alpha_01');
    expect(alpha1?.title).toBe('Project Alpha');
    expect(alpha1?.rawTitle).toBe('[TRANSFERRED] Project Alpha');
    expect(alpha1?.lineageStep).toBe(1);
    expect(alpha1?.lineageTotal).toBe(2);

    // Standalone brief without linked promptId is preserved as kind === 'brief'
    const standalone = entries.filter((e) => e.kind === 'brief');
    expect(standalone).toHaveLength(1);
    expect(standalone[0].promptId).toBeNull();
    expect(standalone[0].title).toBe('Schema Rollback Plan');
    expect(standalone[0].briefText).toContain('schema v2 rollback');
  });
});

describe('searchLocalChats', () => {
  const now = 1_750_000_000_000;
  const DAY = 86_400_000;

  it('returns empty array for empty or 1-character queries', () => {
    const entries = buildLocalChatSearchIndex({
      lineage: {
        version: 1,
        nodes: {
          prompt_alpha_01: {
            id: 'prompt_alpha_01',
            title: 'Project Alpha',
            createdAt: now - DAY,
            updatedAt: now - DAY,
          },
        },
        edges: [],
      },
    });

    expect(searchLocalChats(entries, '')).toEqual([]);
    expect(searchLocalChats(entries, '   ')).toEqual([]);
    expect(searchLocalChats(entries, 'a')).toEqual([]);
    expect(searchLocalChats(entries, ' p ')).toEqual([]);
  });

  it('supports multi-term AND matching split across title, note, and brief', () => {
    const entries = buildLocalChatSearchIndex({
      lineage: {
        version: 1,
        nodes: {
          prompt_alpha_01: {
            id: 'prompt_alpha_01',
            title: 'Project Alpha',
            createdAt: now - 2 * DAY,
            updatedAt: now - 2 * DAY,
            note: 'Remember storage audit',
          },
          prompt_alpha_02: {
            id: 'prompt_alpha_02',
            title: 'Project Alpha Continuation',
            createdAt: now - DAY,
            updatedAt: now - DAY,
          },
          prompt_beta_01: {
            id: 'prompt_beta_01',
            title: 'Project Beta',
            createdAt: now - DAY,
            updatedAt: now - DAY,
            note: 'Only beta notes here',
          },
        },
        edges: [
          {
            id: 'prompt_alpha_01->prompt_alpha_02',
            fromId: 'prompt_alpha_01',
            toId: 'prompt_alpha_02',
            createdAt: now - DAY,
            historyId: 'hist_01',
          },
        ],
      },
      history: [
        {
          id: 'hist_01',
          text: '## Backup Checklist\nConfirm archive integrity and checksum validation.',
          createdAt: now - DAY,
          sourceTitle: 'Project Alpha',
          templateId: 'universal',
        },
      ],
    });

    // "alpha" in title + "checksum" in handoff brief
    const splitHits = searchLocalChats(entries, 'alpha checksum', { now });
    expect(splitHits).toHaveLength(1);
    expect(splitHits[0].entry.promptId).toBe('prompt_alpha_02');
    expect(splitHits[0].matchedFields).toEqual({ title: true, note: false, brief: true });
    expect(splitHits[0].badges).toContain('Lineage #2/2');
    expect(splitHits[0].badges).toContain('Brief');
    expect(splitHits[0].snippetSource).toBe('brief');
    expect(splitHits[0].snippetParts.some((p) => p.match && p.text.toLowerCase() === 'checksum')).toBe(
      true
    );

    // "alpha" in title + "audit" in note
    const noteHits = searchLocalChats(entries, 'alpha audit', { now });
    expect(noteHits).toHaveLength(1);
    expect(noteHits[0].entry.promptId).toBe('prompt_alpha_01');
    expect(noteHits[0].matchedFields).toEqual({ title: true, note: true, brief: false });
    expect(noteHits[0].badges).toContain('Note');
    expect(noteHits[0].snippetSource).toBe('note');

    // Missing one token rejects all entries (strict AND)
    expect(searchLocalChats(entries, 'alpha nonexistenttoken', { now })).toEqual([]);
  });

  it('ranks title matches > note matches > brief matches, with recency tie-breaking', () => {
    const entries = buildLocalChatSearchIndex({
      lineage: {
        version: 1,
        nodes: {
          prompt_brief_only: {
            id: 'prompt_brief_only',
            title: 'Unrelated Container',
            createdAt: now - 1_000,
            updatedAt: now - 1_000,
          },
          prompt_note_match: {
            id: 'prompt_note_match',
            title: 'Another Thread',
            createdAt: now - 10 * DAY,
            updatedAt: now - 10 * DAY,
            note: 'Contains backup checklist verification details',
          },
          prompt_title_older: {
            id: 'prompt_title_older',
            title: 'Backup Checklist',
            createdAt: now - 40 * DAY,
            updatedAt: now - 40 * DAY,
          },
          prompt_title_newer: {
            id: 'prompt_title_newer',
            title: 'Backup Checklist',
            createdAt: now - 2_000,
            updatedAt: now - 2_000,
          },
          prompt_title_substr: {
            id: 'prompt_title_substr',
            title: 'Monthly Backup Checklist Archive',
            createdAt: now - 5_000,
            updatedAt: now - 5_000,
          },
        },
        edges: [
          {
            id: 'prompt_note_match->prompt_brief_only',
            fromId: 'prompt_note_match',
            toId: 'prompt_brief_only',
            createdAt: now - 1_000,
            historyId: 'hist_rank',
          },
        ],
      },
      history: [
        {
          id: 'hist_rank',
          text: 'General summary covering backup checklist tasks and recovery.',
          createdAt: now - 1_000,
          sourceTitle: 'Another Thread',
          templateId: 'universal',
        },
      ],
    });

    const hits = searchLocalChats(entries, 'backup checklist', { now });
    expect(hits.map((h) => h.entry.promptId)).toEqual([
      'prompt_title_newer', // exact title + newer
      'prompt_title_older', // exact title + older
      'prompt_title_substr', // word-start title match
      'prompt_note_match', // note match
      'prompt_brief_only', // brief body match
    ]);
  });
});

describe('extractSnippetParts', () => {
  it('strips markdown fences and heading hashes and highlights matched terms case-insensitively', () => {
    const markdown = [
      '## Backup Checklist',
      '```bash',
      'npm run build:all',
      '```',
      'Verify   Storage   Snapshot   integrity.',
    ].join('\n');

    expect(cleanMarkdownForSnippet(markdown)).toBe(
      'Backup Checklist npm run build:all Verify Storage Snapshot integrity.'
    );

    const parts = extractSnippetParts(markdown, ['backup', 'snapshot'], 120);
    const reconstructed = parts.map((p) => p.text).join('');
    expect(reconstructed).not.toContain('```');
    expect(reconstructed).not.toContain('##');
    expect(parts.filter((p) => p.match).map((p) => p.text)).toEqual(['Backup', 'Snapshot']);
  });

  it('truncates long text near word boundaries with ellipses around the densest match cluster', () => {
    const longText = [
      'Introductory paragraph with general context about the workspace layout and setup steps that happens well before any relevant match.',
      '### Core Section',
      'Later in the document we outline the backup checklist for local storage snapshots and validation.',
      'Trailing appendix with extra boilerplate text that extends well beyond the maximum snippet window length.',
    ].join('\n');

    const parts = extractSnippetParts(longText, ['backup', 'checklist'], 90);
    const full = parts.map((p) => p.text).join('');

    expect(full.startsWith('…')).toBe(true);
    expect(full.endsWith('…')).toBe(true);
    expect(full.length).toBeLessThanOrEqual(96);
    expect(parts.filter((p) => p.match).map((p) => p.text.toLowerCase())).toEqual([
      'backup',
      'checklist',
    ]);
  });

  it('handles special regex characters safely without throwing', () => {
    const parts = extractSnippetParts('Upgrade [v1.2] config (c++) cleanly.', ['[v1.2]', '(c++)'], 110);
    expect(parts.filter((p) => p.match).map((p) => p.text)).toEqual(['[v1.2]', '(c++)']);
  });
});

describe('handoff-workflow Alt+K global search integration', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('dedupes pinned chat shortcuts on search, navigates on chat hit, copies standalone brief, and writes zero new storage keys', async () => {
    const now = Date.now();
    const initialStorage: Record<string, unknown> = {
      [STORAGE_KEYS.dataKey('handoff-workflow', 'lineage')]: {
        version: 1,
        nodes: {
          prompt_alpha_01: {
            id: 'prompt_alpha_01',
            title: 'Project Alpha',
            createdAt: now - 10_000,
            updatedAt: now - 5_000,
            note: 'Initial migration checklist',
          },
          prompt_alpha_02: {
            id: 'prompt_alpha_02',
            title: 'Project Alpha Followup',
            createdAt: now - 4_000,
            updatedAt: now - 1_000,
          },
        },
        edges: [
          {
            id: 'prompt_alpha_01->prompt_alpha_02',
            fromId: 'prompt_alpha_01',
            toId: 'prompt_alpha_02',
            createdAt: now - 4_000,
            historyId: 'hist_linked',
          },
        ],
      },
      [STORAGE_KEYS.dataKey('handoff-workflow', 'history')]: [
        {
          id: 'hist_linked',
          text: '## Deployment Plan\nConfirm backup checklist before shipping.',
          createdAt: now - 4_000,
          sourceTitle: 'Project Alpha',
          templateId: 'coding',
        },
        {
          id: 'hist_standalone',
          text: '## Standalone Brief\nRun offline archive validator on startup.',
          createdAt: now - 2_000,
          sourceTitle: 'Offline Validator Brief',
          templateId: 'universal',
        },
      ],
      [STORAGE_KEYS.dataKey('real-links', 'pins')]: [
        {
          id: 'prompt_alpha_01',
          title: 'Project Alpha',
          pinnedAt: now - 8_000,
          followLineage: true,
        },
      ],
    };

    const { backend, store } = createMemoryBackend(initialStorage);
    const storage = new StorageManager(backend);
    const bus = new EventBus();
    const ui = new ShadowHostManager(storage);
    const manager = new PluginManager({
      bus,
      bridge: mockBridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });

    // Stub plugin simulating real-links registering its pinned-chat quick action
    const fakeRealLinks: PowerpackPlugin<Record<string, unknown>> = {
      id: 'real-links',
      name: 'Real Links',
      description: 'Mock real-links pin action',
      defaultEnabled: true,
      defaultSettings: {},
      settingsSchema: [],
      init(ctx) {
        ctx.ui.registerQuickAction({
          id: 'pin-jump:prompt_alpha_01',
          label: 'Jump: Project Alpha Followup → Latest',
          icon: '📌',
          paletteOnly: true,
          onClick: vi.fn(),
        });
      },
      dispose() {},
    };

    const navSpy = vi
      .spyOn(aistudioAdapter.actions, 'navigateToPrompt')
      .mockImplementation(() => true);
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextSpy },
    });
    const toastSpy = vi.spyOn(ui, 'toast');

    manager.register(fakeRealLinks);
    manager.register(handoffWorkflowPlugin);

    await ui.mount();
    await manager.boot();

    const keysAfterBoot = new Set(store.keys());

    const palette = new CommandPalette({ manager, ui });
    palette.mount();
    palette.open();

    const shadow = document.getElementById('aispp-shadow-host')?.shadowRoot;
    const input = shadow?.querySelector<HTMLInputElement>('.aispp-cmd-input');
    expect(input).toBeTruthy();

    // Empty query keeps static pinned shortcut untouched
    const emptyLabels = Array.from(
      shadow?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []
    ).map((el) => el.textContent ?? '');
    expect(emptyLabels.some((t) => t.includes('Jump: Project Alpha Followup'))).toBe(true);

    // Searching "Project Alpha Followup" replaces duplicate Jump row with single rich search hit
    input!.value = 'Project Alpha Followup';
    input!.dispatchEvent(new Event('input', { bubbles: true }));

    const searchOptions = Array.from(
      shadow?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []
    );
    expect(searchOptions).toHaveLength(1);
    expect(searchOptions[0].textContent).toContain('Project Alpha Followup');
    expect(searchOptions[0].textContent).toContain('Pinned');
    expect(searchOptions[0].textContent).toContain('Lineage #2/2');
    expect(searchOptions[0].textContent).not.toContain('Jump:');

    // Pressing Enter navigates to /prompts/prompt_alpha_02
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(navSpy).toHaveBeenCalledWith('prompt_alpha_02');

    // Searching standalone brief shows snippet with <mark> and copies on Enter
    palette.open();
    input!.value = 'offline archive validator';
    input!.dispatchEvent(new Event('input', { bubbles: true }));

    const briefOptions = Array.from(
      shadow?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []
    );
    expect(briefOptions).toHaveLength(1);
    expect(briefOptions[0].textContent).toContain('Offline Validator Brief');
    expect(briefOptions[0].textContent).toContain('Brief');
    const marks = Array.from(briefOptions[0].querySelectorAll('mark.aispp-cmd-mark')).map((m) =>
      m.textContent?.toLowerCase()
    );
    expect(marks).toEqual(['offline', 'archive', 'validator']);

    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.waitFor(() => {
      expect(writeTextSpy).toHaveBeenCalledWith(
        '## Standalone Brief\nRun offline archive validator on startup.'
      );
      expect(toastSpy).toHaveBeenCalledWith(
        'Copied handoff brief',
        expect.objectContaining({ level: 'info' })
      );
    });

    // Live storage update invalidates index without writing any new keys
    await storage.set(STORAGE_KEYS.dataKey('handoff-workflow', 'lineage'), {
      version: 1,
      nodes: {
        prompt_new_99: {
          id: 'prompt_new_99',
          title: 'Fresh Indexing Target',
          createdAt: now,
          updatedAt: now,
        },
      },
      edges: [],
    });

    palette.open();
    input!.value = 'Fresh Indexing Target';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    const updatedOptions = Array.from(
      shadow?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []
    );
    expect(updatedOptions.some((el) => el.textContent?.includes('Fresh Indexing Target'))).toBe(
      true
    );

    // Verify ZERO new storage keys were introduced by global search
    expect(new Set(store.keys())).toEqual(keysAfterBoot);

    // Disposing plugin unregisters search provider cleanly
    await manager.setEnabled('handoff-workflow', false);
    expect(ui.getSearchProviders()).toHaveLength(0);

    palette.dispose();
    await manager.disposeAll();
    storage.dispose();
  });
});
