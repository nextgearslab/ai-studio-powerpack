import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LIBRARY_PIN_BTN_ATTR,
  LIBRARY_ROW_META_ATTR,
  LIBRARY_TAG_BTN_ATTR,
  LIBRARY_TAG_CELL_ATTR,
  clearLibraryRowEnhancements,
  getLibraryRows,
  syncLibraryRowBadges,
  syncLibraryRowPinButton,
  syncLibraryRowTagButton,
} from '../src/adapters/aistudio';
import {
  applyBackupImport,
  categorizeStorageSnapshot,
  createBackupBundle,
  parseBackupBundle,
} from '../src/core/backup';
import { StorageManager, type StorageBackend } from '../src/core/storage';
import { STORAGE_KEYS } from '../src/core/types';
import {
  buildLocalChatSearchIndex,
  searchLocalChats,
} from '../src/plugins/handoff-workflow/global-search';
import { organizeHistoryRows } from '../src/plugins/handoff-workflow/history-logic';
import {
  addLineageLink,
  createEmptyLineageStore,
} from '../src/plugins/handoff-workflow/lineage';
import {
  MAX_TAG_NAME_LENGTH,
  TAG_COLOR_ORDER,
  TAGS_DATA_KEY,
  assignTagToChats,
  countTaggedEntities,
  createEmptyTagsStore,
  createTag,
  deleteTag,
  formatTagChipSummary,
  getChatTags,
  getEffectiveTags,
  getNextTagColor,
  inheritTags,
  loadTagsStore,
  matchesTagFilter,
  normalizeTagQuery,
  normalizeTagsStore,
  renameTag,
  saveTagsStore,
  setTagColor,
  toggleTagOnChats,
  type ChatTagsStore,
  type TagsStorageLike,
} from '../src/plugins/handoff-workflow/tags';
import { computeTagPopoverPosition } from '../src/plugins/handoff-workflow/tag-ui';

function createMemoryStorage(initial: Record<string, unknown> = {}): {
  storage: StorageManager;
  map: Map<string, unknown>;
} {
  const map = new Map<string, unknown>(Object.entries(initial));
  const backend: StorageBackend = {
    isAvailable: () => true,
    async get(keys) {
      if (keys === null) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of map.entries()) out[k] = structuredClone(v);
        return out;
      }
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (map.has(k)) out[k] = structuredClone(map.get(k));
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        map.set(k, structuredClone(v));
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) map.delete(k);
    },
    addChangeListener: () => () => {},
  };
  return { storage: new StorageManager(backend), map };
}

afterEach(() => {
  clearLibraryRowEnhancements(document);
  document.body.innerHTML = '';
});

describe('Chat Tags pure CRUD & normalization', () => {
  it('creates tags with trim, max length, case-insensitive dedupe, and auto-picked palette colors', () => {
    let store = createEmptyTagsStore();

    const r1 = createTag(store, '   Work   ');
    expect(r1.changed).toBe(true);
    expect(r1.tag?.name).toBe('Work');
    expect(r1.tag?.id).toBe('t_work');
    expect(r1.tag?.color).toBe(TAG_COLOR_ORDER[0]);
    store = r1.store;

    // Case-insensitive duplicate is rejected and returns existing tag
    const dup = createTag(store, 'wOrK');
    expect(dup.changed).toBe(false);
    expect(dup.error).toBe('duplicate');
    expect(dup.tag?.id).toBe(r1.tag?.id);

    // Empty / whitespace-only rejected
    const empty = createTag(store, '   ');
    expect(empty.changed).toBe(false);
    expect(empty.error).toBe('empty');

    // Enforces MAX_TAG_NAME_LENGTH (28 chars) and collapses internal whitespace
    const longName = 'Project   Alpha   Long   Tag   Name   Exceeding   Limit';
    const r2 = createTag(store, longName);
    expect(r2.changed).toBe(true);
    expect(r2.tag!.name.length).toBeLessThanOrEqual(MAX_TAG_NAME_LENGTH);
    expect(r2.tag!.name).toBe('Project Alpha Long Tag Name');
    expect(r2.tag!.color).toBe(TAG_COLOR_ORDER[1]);
    store = r2.store;

    const r3 = createTag(store, 'Personal', 'violet');
    expect(r3.changed).toBe(true);
    expect(r3.tag?.color).toBe('violet');
  });

  it('cycles colors, renames tags safely, and deletes tags while cleaning assignments & empty keys', () => {
    let store = createEmptyTagsStore();
    const work = createTag(store, 'Work', 'blue');
    store = work.store;
    const personal = createTag(store, 'Personal', 'emerald');
    store = personal.store;

    const workId = work.tag!.id;
    const personalId = personal.tag!.id;

    // Color cycling wraps cleanly across 8 curated palette colors
    const nextColor = getNextTagColor('slate');
    expect(TAG_COLOR_ORDER).toContain(nextColor);
    store = setTagColor(store, workId, 'amber');
    expect(store.tags.find((t) => t.id === workId)?.color).toBe('amber');

    // Rename prevents case-insensitive collisions with other tags
    const dupRename = renameTag(store, workId, 'personal');
    expect(dupRename.changed).toBe(false);
    expect(dupRename.error).toBe('duplicate');

    const okRename = renameTag(store, workId, '  Project Alpha  ');
    expect(okRename.changed).toBe(true);
    expect(okRename.tag?.name).toBe('Project Alpha');
    store = okRename.store;

    // Assign tags to prompts
    store = assignTagToChats(store, ['prompt_alpha_01'], workId);
    store = assignTagToChats(store, ['prompt_alpha_01', 'prompt_beta_01'], personalId);
    expect(store.assignments.prompt_alpha_01).toEqual([workId, personalId]);
    expect(store.assignments.prompt_beta_01).toEqual([personalId]);

    // Deleting `personalId` removes it from all assignments and drops empty assignment keys
    store = deleteTag(store, personalId);
    expect(store.tags.map((t) => t.id)).toEqual([workId]);
    expect(store.assignments.prompt_alpha_01).toEqual([workId]);
    expect('prompt_beta_01' in store.assignments).toBe(false);
  });

  it('normalizes empty and corrupt store payloads, dropping dangling tag IDs and forbidden keys', () => {
    expect(normalizeTagsStore(null)).toEqual(createEmptyTagsStore());
    expect(normalizeTagsStore('corrupt')).toEqual(createEmptyTagsStore());
    expect(normalizeTagsStore([])).toEqual(createEmptyTagsStore());

    const normalized = normalizeTagsStore({
      version: 99,
      tags: [
        { id: 't_work', name: '  Work  ', color: 'invalid_color' },
        { id: 't_dup', name: 'work', color: 'rose' }, // duplicate name dropped
        { id: 't_empty', name: '   ', color: 'blue' }, // empty name dropped
        { id: '__proto__', name: 'Personal', color: 'cyan' }, // unsafe id regenerated
      ],
      assignments: {
        prompt_alpha_01: ['t_work', 't_work', 't_dangling', 123],
        prompt_empty_01: ['t_dangling'],
        prompt_bad_02: 'not-an-array',
        __proto__: ['t_work'],
      },
    });

    expect(normalized.version).toBe(1);
    expect(normalized.tags).toHaveLength(2);
    expect(normalized.tags[0]).toEqual({ id: 't_work', name: 'Work', color: TAG_COLOR_ORDER[0] });
    expect(normalized.tags[1].name).toBe('Personal');
    expect(normalized.tags[1].id).toBe('t_personal');
    expect(normalized.assignments).toEqual({
      prompt_alpha_01: ['t_work'],
    });
  });

  it('persists and loads via loadTagsStore / saveTagsStore', async () => {
    const bag = new Map<string, unknown>();
    const storage: TagsStorageLike = {
      async getData<T>(key: string, fallback: T): Promise<T> {
        return (bag.has(key) ? structuredClone(bag.get(key)) : fallback) as T;
      },
      async setData<T>(key: string, value: T): Promise<void> {
        bag.set(key, structuredClone(value));
      },
    };

    const created = createTag(createEmptyTagsStore(), 'Work', 'blue');
    const saved = await saveTagsStore(storage, assignTagToChats(created.store, ['prompt_alpha_01'], created.tag!.id));
    expect(bag.has(TAGS_DATA_KEY)).toBe(true);

    const loaded = await loadTagsStore(storage);
    expect(loaded).toEqual(saved);
    expect(getChatTags(loaded, 'prompt_alpha_01').map((t) => t.name)).toEqual(['Work']);
  });
});

describe('Chain-aware tagging, inheritance, filtering & counts', () => {
  it('computes getEffectiveTags union across multi-chat chains and enforces toggleTagOnChats add/remove semantics', () => {
    let store = createEmptyTagsStore();
    const work = createTag(store, 'Work', 'blue');
    store = work.store;
    const personal = createTag(store, 'Personal', 'emerald');
    store = personal.store;

    const workId = work.tag!.id;
    const personalId = personal.tag!.id;
    const chainMembers = ['prompt_alpha_01', 'prompt_alpha_02', 'prompt_alpha_03'];

    // Tag only member 1 with Work and member 2 with Personal
    store = assignTagToChats(store, ['prompt_alpha_01'], workId);
    store = assignTagToChats(store, ['prompt_alpha_02'], personalId);

    // Effective union includes both tags deduped
    expect(getEffectiveTags(store, chainMembers).map((t) => t.name)).toEqual(['Work', 'Personal']);

    // Partial membership on chain: toggling Work adds Work to ALL members
    store = toggleTagOnChats(store, chainMembers, workId);
    for (const pid of chainMembers) {
      expect(store.assignments[pid]).toContain(workId);
    }

    // All members now have Work: toggling Work again removes it from ALL members
    store = toggleTagOnChats(store, chainMembers, workId);
    for (const pid of chainMembers) {
      expect(store.assignments[pid] ?? []).not.toContain(workId);
    }
    expect(store.assignments.prompt_alpha_02).toEqual([personalId]);
    expect('prompt_alpha_01' in store.assignments).toBe(false);
    expect('prompt_alpha_03' in store.assignments).toBe(false);
  });

  it('inherits parent tags onto child chat without duplicates or mutating unrelated chats', () => {
    let store = createEmptyTagsStore();
    const work = createTag(store, 'Work', 'blue');
    store = work.store;
    const alpha = createTag(store, 'Project Alpha', 'violet');
    store = alpha.store;
    const personal = createTag(store, 'Personal', 'rose');
    store = personal.store;

    store = assignTagToChats(store, ['prompt_alpha_01'], work.tag!.id);
    store = assignTagToChats(store, ['prompt_alpha_01'], alpha.tag!.id);
    // Child already has Work; unrelated chat has Personal
    store = assignTagToChats(store, ['prompt_alpha_02'], work.tag!.id);
    store = assignTagToChats(store, ['prompt_other_01'], personal.tag!.id);

    const next = inheritTags(store, 'prompt_alpha_01', 'prompt_alpha_02');
    expect(next.assignments.prompt_alpha_02).toEqual([work.tag!.id, alpha.tag!.id]);
    expect(next.assignments.prompt_other_01).toEqual([personal.tag!.id]);
    expect(next.assignments.prompt_alpha_01).toEqual([work.tag!.id, alpha.tag!.id]);
  });

  it('filters single & grouped chain rows cleanly via matchesTagFilter, countTaggedEntities, and organizeHistoryRows', () => {
    let store = createEmptyTagsStore();
    const work = createTag(store, 'Work', 'blue');
    store = work.store;
    const personal = createTag(store, 'Personal', 'emerald');
    store = personal.store;

    // Chain: prompt_alpha_01 (parent, tagged Work) -> prompt_alpha_02 (child, untagged directly)
    let lineage = createEmptyLineageStore();
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: '[TRANSFERRED] Project Alpha',
      toTitle: 'Project Alpha Part 2',
      createdAt: 1_700_000_200_000,
    }).store;

    store = assignTagToChats(store, ['prompt_alpha_01'], work.tag!.id);
    store = assignTagToChats(store, ['prompt_beta_01'], personal.tag!.id);

    // Pure matchesTagFilter checks
    expect(matchesTagFilter(store, ['prompt_alpha_01', 'prompt_alpha_02'], null)).toBe(true);
    expect(
      matchesTagFilter(store, ['prompt_alpha_01', 'prompt_alpha_02'], {
        mode: 'tag',
        tagId: work.tag!.id,
      })
    ).toBe(true);
    expect(
      matchesTagFilter(store, ['prompt_alpha_01', 'prompt_alpha_02'], { mode: 'untagged' })
    ).toBe(false);
    expect(matchesTagFilter(store, ['prompt_gamma_01'], { mode: 'untagged' })).toBe(true);

    // countTaggedEntities counts grouped chains as 1 entity each
    const counts = countTaggedEntities(store, [
      ['prompt_alpha_01', 'prompt_alpha_02'],
      ['prompt_beta_01'],
      ['prompt_gamma_01'],
    ]);
    expect(counts).toEqual({
      total: 3,
      untagged: 1,
      byTagId: {
        [work.tag!.id]: 1,
        [personal.tag!.id]: 1,
      },
    });

    const rows = [
      { index: 0, title: 'Project Alpha Part 2', promptId: 'prompt_alpha_02', updatedText: '1 hour ago' },
      { index: 1, title: '[TRANSFERRED] Project Alpha', promptId: 'prompt_alpha_01', updatedText: '2 days ago' },
      { index: 2, title: 'Personal Notes', promptId: 'prompt_beta_01', updatedText: '3 days ago' },
      { index: 3, title: 'Scratchpad', promptId: 'prompt_gamma_01', updatedText: '4 days ago' },
    ];

    // Group Chains ON + Work filter: chain head (prompt_alpha_02) inherits union tag from folded parent
    const groupedWork = organizeHistoryRows({
      rows,
      lineage,
      pins: [],
      filter: 'all',
      groupChains: true,
      searchQuery: '',
      tagsStore: store,
      tagFilter: { mode: 'tag', tagId: work.tag!.id },
    });
    expect(groupedWork.tagCounts).toEqual({
      total: 3,
      untagged: 1,
      byTagId: { [work.tag!.id]: 1, [personal.tag!.id]: 1 },
    });
    expect(groupedWork.viewModels.map((vm) => vm.visible)).toEqual([true, false, false, false]);
    expect(groupedWork.viewModels[0].isGroupedChainRow).toBe(true);
    expect(groupedWork.viewModels[0].effectiveTags.map((t) => t.name)).toEqual(['Work']);

    // Untagged filter + Group Chains ON shows only Scratchpad
    const groupedUntagged = organizeHistoryRows({
      rows,
      lineage,
      pins: [],
      filter: 'all',
      groupChains: true,
      searchQuery: '',
      tagsStore: store,
      tagFilter: { mode: 'untagged' },
    });
    expect(groupedUntagged.viewModels.map((vm) => vm.visible)).toEqual([false, false, false, true]);
  });

  it('formats tag chip summary to max 2 visible chips plus +N overflow tooltip', () => {
    let store = createEmptyTagsStore();
    for (const name of ['Work', 'Project Alpha', 'Urgent', 'Review']) {
      store = createTag(store, name).store;
    }
    const summary = formatTagChipSummary(store.tags, 2);
    expect(summary.visible.map((t) => t.name)).toEqual(['Work', 'Project Alpha']);
    expect(summary.overflowCount).toBe(2);
    expect(summary.tooltip).toBe('#Work, #Project Alpha, #Urgent, #Review');
  });
});

describe('#tag search in global-search (Alt+K)', () => {
  it('normalizes #tag queries and supports #, #tag, multi-word tags, chain union tags, and plain queries', () => {
    expect(normalizeTagQuery('#Work')).toBe('work');
    expect(normalizeTagQuery('  ##Project   Alpha  ')).toBe('project alpha');
    expect(normalizeTagQuery('#')).toBe('');

    let tags: ChatTagsStore = createEmptyTagsStore();
    const work = createTag(tags, 'Work', 'blue');
    tags = work.store;
    const alpha = createTag(tags, 'Project Alpha', 'violet');
    tags = alpha.store;
    const personal = createTag(tags, 'Personal', 'emerald');
    tags = personal.store;

    let lineage = createEmptyLineageStore();
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: 'Project Alpha Kickoff',
      toTitle: 'Project Alpha Implementation',
      createdAt: 1_700_000_200_000,
    }).store;

    // Tag parent with Work + Project Alpha; tag standalone chat with Personal
    tags = assignTagToChats(tags, ['prompt_alpha_01'], work.tag!.id);
    tags = assignTagToChats(tags, ['prompt_alpha_01'], alpha.tag!.id);
    tags = assignTagToChats(tags, ['prompt_personal_01'], personal.tag!.id);

    const index = buildLocalChatSearchIndex({
      lineage,
      chatStats: {
        prompt_personal_01: {
          promptId: 'prompt_personal_01',
          title: 'Weekend Trip Ideas',
          firstSeenAt: 1_700_000_000_000,
          lastActiveAt: 1_700_000_500_000,
          activeDurationMs: 1000,
          turns: 3,
          peakContextTokens: 2000,
          totalTokens: 5000,
          totalInputTokens: 3000,
          totalOutputTokens: 2000,
          totalThinkingTokens: 0,
          estimatedCostUsd: 0.01,
          modelsUsed: ['gemini-2.5-pro'],
          canceledTurns: 0,
          safetyTurns: 0,
        },
      },
      tags,
    });

    // '#' alone browses all tagged chats
    const browseHits = searchLocalChats(index, '#');
    expect(browseHits.map((h) => h.entry.promptId).sort()).toEqual([
      'prompt_alpha_01',
      'prompt_alpha_02',
      'prompt_personal_01',
    ]);

    // '#work' matches both parent and chain child via lineage union and includes #Work badge
    const workHits = searchLocalChats(index, '#work');
    expect(workHits.map((h) => h.entry.promptId).sort()).toEqual([
      'prompt_alpha_01',
      'prompt_alpha_02',
    ]);
    expect(workHits[0].matchedFields.tag).toBe(true);
    expect(workHits[0].badges).toContain('#Work');

    // Multi-word '#project alpha' works case-insensitively
    const multiHits = searchLocalChats(index, '#PROJECT ALPHA');
    expect(multiHits).toHaveLength(2);
    expect(multiHits[0].badges).toContain('#Project Alpha');

    // '#personal' matches standalone tagged chat with title from chatStats
    const personalHits = searchLocalChats(index, '#personal');
    expect(personalHits).toHaveLength(1);
    expect(personalHits[0].entry.title).toBe('Weekend Trip Ideas');
    expect(personalHits[0].badges).toContain('#Personal');

    // Regular text query still works and surfaces tag matches too
    const plainHits = searchLocalChats(index, 'personal');
    expect(plainHits.some((h) => h.entry.promptId === 'prompt_personal_01' && h.matchedFields.tag)).toBe(true);
  });
});

describe('/library adapter tag chips & row tag button placement', () => {
  it('renders max-2 tag chips + overflow badge in metadata line and places Tag button left of Pin without shifting native menu', () => {
    document.body.innerHTML = `
      <ms-library>
        <ms-library-table>
          <table>
            <thead>
              <tr class="mat-mdc-header-row"><th>Name</th><th>Updated</th><th></th></tr>
            </thead>
            <tbody>
              <tr class="mat-mdc-row">
                <td class="mat-column-name"><a href="/prompts/prompt_alpha_01">Project Alpha</a></td>
                <td class="mat-column-updated">2 hours ago</td>
                <td class="mat-column-options"><ms-prompt-options-menu><button>⋮</button></ms-prompt-options-menu></td>
              </tr>
            </tbody>
          </table>
        </ms-library-table>
      </ms-library>
    `;

    const rows = getLibraryRows(document);
    expect(rows).toHaveLength(1);

    const onPinToggle = vi.fn();
    const onTagBtnClick = vi.fn();
    const onTagChipClick = vi.fn();

    syncLibraryRowPinButton(rows[0], { isPinned: false }, { onToggle: onPinToggle });
    syncLibraryRowTagButton(rows[0], { tagCount: 3, title: 'Tags: #Work, #Project Alpha, #Urgent' }, { onClick: onTagBtnClick });
    syncLibraryRowBadges(
      rows[0],
      {
        isPinned: false,
        chainCount: 0,
        showArchived: false,
        showLink: false,
        metaItems: [{ kind: 'turns', text: '5 turns' }],
        tags: {
          chips: [
            { id: 't_work', name: 'Work', color: 'blue' },
            { id: 't_alpha', name: 'Project Alpha', color: 'violet' },
          ],
          overflowCount: 1,
          tooltip: '#Work, #Project Alpha, #Urgent',
        },
      },
      { onTagChipClick }
    );

    const optionsCell = rows[0].rowEl.querySelector<HTMLElement>('td.mat-column-options')!;
    const children = Array.from(optionsCell.children);
    expect(children[0].getAttribute(LIBRARY_TAG_BTN_ATTR)).toBe('1');
    expect(children[1].getAttribute(LIBRARY_PIN_BTN_ATTR)).toBe('1');
    expect(children[2].tagName).toBe('MS-PROMPT-OPTIONS-MENU');
    expect(optionsCell.getAttribute(LIBRARY_TAG_CELL_ATTR)).toBe('1');

    (children[0] as HTMLButtonElement).click();
    expect(onTagBtnClick).toHaveBeenCalledTimes(1);

    const metaLine = rows[0].rowEl.querySelector<HTMLElement>(`[${LIBRARY_ROW_META_ATTR}="1"]`)!;
    const chips = metaLine.querySelectorAll<HTMLButtonElement>('.aispp-lib-tag-chip');
    expect(chips).toHaveLength(2);
    expect(metaLine.querySelector('.aispp-lib-tag-overflow')?.textContent).toBe('+1');

    chips[0].click();
    expect(onTagChipClick).toHaveBeenCalledWith('t_work', chips[0]);

    // Popover position clamps safely near viewport edge
    const clamped = computeTagPopoverPosition(
      { top: 760, bottom: 788, left: 1200, right: 1240, width: 40, height: 28 },
      { width: 276, height: 300 },
      { width: 1280, height: 800 },
      'right'
    );
    expect(clamped.left).toBeGreaterThanOrEqual(10);
    expect(clamped.left + 276).toBeLessThanOrEqual(1270);
    expect(clamped.top).toBeGreaterThanOrEqual(10);
    expect(clamped.top + 300).toBeLessThanOrEqual(790);

    // Cleanup removes all injected tag UI
    clearLibraryRowEnhancements(document);
    expect(document.querySelector(`[${LIBRARY_TAG_BTN_ATTR}]`)).toBeNull();
    expect(document.querySelector(`[${LIBRARY_ROW_META_ATTR}]`)).toBeNull();
  });
});

describe('Backup & Port round-trip for Chat Tags', () => {
  it('includes aispp:data:handoff-workflow:tags in account backup and restores it cleanly', async () => {
    let tagsStore = createEmptyTagsStore();
    const work = createTag(tagsStore, 'Work', 'blue');
    tagsStore = assignTagToChats(work.store, ['prompt_alpha_01'], work.tag!.id);

    const tagsKey = STORAGE_KEYS.dataKey('handoff-workflow', TAGS_DATA_KEY);
    const snapshot: Record<string, unknown> = {
      [STORAGE_KEYS.ENABLED_MAP]: { 'handoff-workflow': true },
      [tagsKey]: tagsStore,
    };

    const categories = categorizeStorageSnapshot(snapshot, [
      { id: 'handoff-workflow', name: 'Handoff Workflow', icon: '↪', order: 45 },
    ]);
    const handoffCat = categories.find((c) => c.id === 'data:handoff-workflow');
    expect(handoffCat).toBeDefined();
    expect(handoffCat?.keys).toContain(tagsKey);
    expect(handoffCat?.detailSummary).toContain('1 tag');

    const created = createBackupBundle(snapshot, ['data:handoff-workflow']);
    const parsed = parseBackupBundle(created.json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const { storage, map } = createMemoryStorage({});
    const applied = await applyBackupImport(storage, parsed.bundle, ['data:handoff-workflow']);
    expect(applied.writtenKeys).toBe(1);
    expect(map.get(tagsKey)).toEqual(tagsStore);
    storage.dispose();
  });
});
