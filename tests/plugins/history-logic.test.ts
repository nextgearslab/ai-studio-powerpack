import { describe, expect, it } from 'vitest';
import {
  isTransferredTitle,
  organizeHistoryRows,
  type HistoryRowInput,
} from '../../src/plugins/handoff-workflow/history-logic';
import {
  addLineageLink,
  createEmptyLineageStore,
  type LineageStore,
} from '../../src/plugins/handoff-workflow/lineage';
import type { PinnedChat } from '../../src/plugins/real-links/pins';

function buildMultiStepLineage(): LineageStore {
  let store = createEmptyLineageStore();
  store = addLineageLink(store, {
    fromId: 'prompt_alpha_01',
    toId: 'prompt_alpha_02',
    fromTitle: 'Project Alpha',
    toTitle: 'Project Alpha Part 2',
    createdAt: 1000,
  }).store;
  store = addLineageLink(store, {
    fromId: 'prompt_alpha_02',
    toId: 'prompt_alpha_03',
    fromTitle: '[TRANSFERRED] Project Alpha Part 2',
    toTitle: 'Project Alpha Part 3',
    createdAt: 2000,
  }).store;
  store = addLineageLink(store, {
    fromId: 'prompt_beta_01',
    toId: 'prompt_beta_02',
    fromTitle: 'Project Beta',
    toTitle: 'Project Beta v2',
    createdAt: 3000,
  }).store;
  return store;
}

describe('handoff-workflow history-logic: organizeHistoryRows', () => {
  it('consolidates multi-step chains under the active leaf head, folds ancestors newest->oldest, and computes counts', () => {
    const lineage = buildMultiStepLineage();
    const pins: PinnedChat[] = [
      { id: 'prompt_solo_01', title: 'Standalone Notes', pinnedAt: 500, followLineage: true },
    ];

    const rows: HistoryRowInput[] = [
      { index: 0, promptId: 'prompt_alpha_03', title: 'Project Alpha Part 3', updatedText: '10m ago' },
      { index: 1, promptId: 'prompt_solo_01', title: 'Standalone Notes', updatedText: '1h ago' },
      { index: 2, promptId: 'prompt_alpha_02', title: '[TRANSFERRED] Project Alpha Part 2', updatedText: '2h ago' },
      { index: 3, promptId: 'prompt_legacy_99', title: '[TRANSFERRED] Legacy Unlinked Chat', updatedText: '1d ago' },
      { index: 4, promptId: 'prompt_alpha_01', title: '[TRANSFERRED] Project Alpha', updatedText: '3d ago' },
    ];

    const res = organizeHistoryRows({
      rows,
      lineage,
      pins,
      filter: 'all',
      groupChains: true,
      searchQuery: '',
    });

    expect(res.searchBypassActive).toBe(false);
    expect(res.counts).toEqual({
      total: 5,
      active: 2,
      chains: 1,
      pinned: 1,
      transferred: 3,
      foldedCount: 2,
    });

    // Head row (index 0) is visible and carries folded ancestors newest -> oldest (index 2, then index 4)
    expect(res.viewModels[0]).toMatchObject({
      rowIndex: 0,
      visible: true,
      isTransferred: false,
      chainId: 'prompt_alpha_01',
      chainRole: 'head',
      foldedIntoRowIndex: null,
    });
    expect(res.viewModels[0].foldedMembers.map((m) => m.rowIndex)).toEqual([2, 4]);
    expect(res.viewModels[0].foldedMembers[0]).toMatchObject({
      rowIndex: 2,
      promptId: 'prompt_alpha_02',
      isTransferred: true,
    });

    // Folded ancestors are hidden and point to head index 0
    expect(res.viewModels[2]).toMatchObject({
      rowIndex: 2,
      visible: false,
      chainRole: 'member',
      foldedIntoRowIndex: 0,
    });
    expect(res.viewModels[4]).toMatchObject({
      rowIndex: 4,
      visible: false,
      chainRole: 'member',
      foldedIntoRowIndex: 0,
    });

    // Standalone pinned row
    expect(res.viewModels[1]).toMatchObject({
      rowIndex: 1,
      visible: true,
      isPinned: true,
      chainId: null,
      chainRole: 'none',
    });

    // Unlinked [TRANSFERRED] row
    expect(res.viewModels[3]).toMatchObject({
      rowIndex: 3,
      visible: true,
      isTransferred: true,
      chainId: null,
      chainRole: 'none',
    });
  });

  it('prefers non-transferred leaf as chain head even when an older ancestor appears higher in the table', () => {
    const lineage = buildMultiStepLineage();
    const rows: HistoryRowInput[] = [
      { index: 0, promptId: 'prompt_alpha_01', title: '[TRANSFERRED] Project Alpha', updatedText: 'Just now' },
      { index: 1, promptId: 'prompt_alpha_03', title: 'Project Alpha Part 3', updatedText: '2h ago' },
      { index: 2, promptId: 'prompt_alpha_02', title: '[TRANSFERRED] Project Alpha Part 2', updatedText: '3h ago' },
    ];

    const res = organizeHistoryRows({
      rows,
      lineage,
      pins: [],
      filter: 'all',
      groupChains: true,
      searchQuery: '',
    });

    expect(res.viewModels[1].chainRole).toBe('head');
    expect(res.viewModels[1].visible).toBe(true);
    expect(res.viewModels[1].foldedMembers.map((m) => m.rowIndex)).toEqual([0, 2]);
    expect(res.viewModels[0].foldedIntoRowIndex).toBe(1);
    expect(res.viewModels[0].visible).toBe(false);
    expect(res.viewModels[2].foldedIntoRowIndex).toBe(1);
    expect(res.viewModels[2].visible).toBe(false);
  });

  it('supports All / Active / Chains / Pinned / Transferred filters and groupChains=false cleanly', () => {
    const lineage = buildMultiStepLineage();
    const pins: PinnedChat[] = [
      { id: 'prompt_solo_01', title: 'Standalone Notes', pinnedAt: 100, followLineage: false },
      { id: 'prompt_alpha_02', title: 'Project Alpha Part 2', pinnedAt: 200, followLineage: false },
    ];
    const rows: HistoryRowInput[] = [
      { index: 0, promptId: 'prompt_alpha_03', title: 'Project Alpha Part 3', updatedText: '1m ago' },
      { index: 1, promptId: 'prompt_solo_01', title: 'Standalone Notes', updatedText: '2m ago' },
      { index: 2, promptId: 'prompt_alpha_02', title: '[TRANSFERRED] Project Alpha Part 2', updatedText: '3m ago' },
      { index: 3, promptId: 'prompt_legacy_01', title: '[TRANSFERRED] Legacy Chat', updatedText: '4m ago' },
    ];

    const activeRes = organizeHistoryRows({
      rows,
      lineage,
      pins,
      filter: 'active',
      groupChains: true,
      searchQuery: '',
    });
    expect(activeRes.viewModels.filter((v) => v.visible).map((v) => v.rowIndex)).toEqual([0, 1]);

    const chainsGrouped = organizeHistoryRows({
      rows,
      lineage,
      pins,
      filter: 'chains',
      groupChains: true,
      searchQuery: '',
    });
    expect(chainsGrouped.viewModels.filter((v) => v.visible).map((v) => v.rowIndex)).toEqual([0]);
    expect(chainsGrouped.counts.chains).toBe(1);

    const chainsUngrouped = organizeHistoryRows({
      rows,
      lineage,
      pins,
      filter: 'chains',
      groupChains: false,
      searchQuery: '',
    });
    expect(chainsUngrouped.viewModels.filter((v) => v.visible).map((v) => v.rowIndex)).toEqual([0, 2]);
    expect(chainsUngrouped.counts.chains).toBe(2);
    expect(chainsUngrouped.counts.foldedCount).toBe(0);

    // Pinned & Transferred disable folding so folded ancestors remain directly inspectable
    const pinnedRes = organizeHistoryRows({
      rows,
      lineage,
      pins,
      filter: 'pinned',
      groupChains: true,
      searchQuery: '',
    });
    expect(pinnedRes.viewModels.filter((v) => v.visible).map((v) => v.rowIndex)).toEqual([1, 2]);
    expect(pinnedRes.counts.foldedCount).toBe(0);

    const transferredRes = organizeHistoryRows({
      rows,
      lineage,
      pins,
      filter: 'transferred',
      groupChains: true,
      searchQuery: '',
    });
    expect(transferredRes.viewModels.filter((v) => v.visible).map((v) => v.rowIndex)).toEqual([2, 3]);
    expect(transferredRes.counts.foldedCount).toBe(0);
  });

  it('auto-bypasses folding and filter hiding when searchQuery is non-empty', () => {
    const lineage = buildMultiStepLineage();
    const rows: HistoryRowInput[] = [
      { index: 0, promptId: 'prompt_alpha_03', title: 'Project Alpha Part 3', updatedText: '1m ago' },
      { index: 1, promptId: 'prompt_alpha_02', title: '[TRANSFERRED] Project Alpha Part 2', updatedText: '2m ago' },
      { index: 2, promptId: 'prompt_legacy_01', title: '[TRANSFERRED] Legacy Alpha', updatedText: '3m ago' },
    ];

    const res = organizeHistoryRows({
      rows,
      lineage,
      pins: [],
      filter: 'active',
      groupChains: true,
      searchQuery: 'Alpha',
    });

    expect(res.searchBypassActive).toBe(true);
    expect(res.viewModels.every((v) => v.visible)).toBe(true);
    expect(res.viewModels.every((v) => v.foldedIntoRowIndex === null)).toBe(true);
    expect(res.counts.foldedCount).toBe(0);
  });

  it('matches rows without promptId via safe normalized-title fallback (including stripped prefix) without false-merging ambiguous or placeholder titles', () => {
    let lineage = createEmptyLineageStore();
    // Chain 1: Project Gamma
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_gamma_01',
      toId: 'prompt_gamma_02',
      fromTitle: 'Project Gamma',
      toTitle: 'Project Gamma v2',
      createdAt: 1000,
    }).store;
    // Two distinct chains sharing an ambiguous title "Shared Name"
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_ambig_a1',
      toId: 'prompt_ambig_a2',
      fromTitle: 'Shared Name',
      toTitle: 'Branch A',
      createdAt: 2000,
    }).store;
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_ambig_b1',
      toId: 'prompt_ambig_b2',
      fromTitle: 'Shared Name',
      toTitle: 'Branch B',
      createdAt: 3000,
    }).store;

    const pins: PinnedChat[] = [
      { id: 'prompt_gamma_02', title: 'Project Gamma v2', pinnedAt: 500, followLineage: true },
    ];

    const rows: HistoryRowInput[] = [
      { index: 0, promptId: null, title: '  Project   Gamma v2 ', updatedText: '1m ago' },
      { index: 1, promptId: null, title: '[MOVED] Project Gamma', updatedText: '5m ago' },
      { index: 2, promptId: null, title: 'Shared Name', updatedText: '10m ago' },
      { index: 3, promptId: null, title: 'Untitled prompt', updatedText: '15m ago' },
    ];

    const res = organizeHistoryRows({
      rows,
      lineage,
      pins,
      filter: 'all',
      groupChains: true,
      searchQuery: '',
      renamePrefix: '[MOVED] ',
    });

    // Gamma chain matched cleanly via normalized + stripped prefix fallback
    expect(res.viewModels[0]).toMatchObject({
      chainId: 'prompt_gamma_01',
      chainRole: 'head',
      isPinned: true,
      visible: true,
    });
    expect(res.viewModels[0].foldedMembers.map((m) => m.rowIndex)).toEqual([1]);
    expect(res.viewModels[1]).toMatchObject({
      chainId: 'prompt_gamma_01',
      chainRole: 'member',
      isTransferred: true,
      foldedIntoRowIndex: 0,
      visible: false,
    });

    // Ambiguous title across 2 chains and placeholder title are NEVER false-merged
    expect(res.viewModels[2].chainId).toBeNull();
    expect(res.viewModels[3].chainId).toBeNull();
    expect(isTransferredTitle('[MOVED] Project Gamma', '[MOVED] ')).toBe(true);
    expect(isTransferredTitle('[transferred] Legacy', '[MOVED] ')).toBe(true);
    expect(isTransferredTitle('Normal Chat', '[MOVED] ')).toBe(false);
  });

  it('processes 500 history rows well under 50ms', () => {
    let lineage = createEmptyLineageStore();
    const rows: HistoryRowInput[] = [];
    const pins: PinnedChat[] = [];

    for (let c = 0; c < 60; c++) {
      const id1 = `prompt_chain_${c}_01`;
      const id2 = `prompt_chain_${c}_02`;
      const id3 = `prompt_chain_${c}_03`;
      lineage = addLineageLink(lineage, {
        fromId: id1,
        toId: id2,
        fromTitle: `Chain ${c} Step 1`,
        toTitle: `Chain ${c} Step 2`,
        createdAt: 1000 + c * 10,
      }).store;
      lineage = addLineageLink(lineage, {
        fromId: id2,
        toId: id3,
        fromTitle: `[TRANSFERRED] Chain ${c} Step 2`,
        toTitle: `Chain ${c} Step 3`,
        createdAt: 2000 + c * 10,
      }).store;

      rows.push(
        { index: rows.length, promptId: id3, title: `Chain ${c} Step 3`, updatedText: 'Today' },
        { index: rows.length + 1, promptId: id2, title: `[TRANSFERRED] Chain ${c} Step 2`, updatedText: 'Yesterday' },
        { index: rows.length + 2, promptId: id1, title: `[TRANSFERRED] Chain ${c} Step 1`, updatedText: '3d ago' }
      );
      if (c < 10) {
        pins.push({ id: id3, title: `Chain ${c} Step 3`, pinnedAt: 5000 + c, followLineage: true });
      }
    }

    while (rows.length < 500) {
      const idx = rows.length;
      rows.push({
        index: idx,
        promptId: `prompt_solo_${idx}`,
        title: idx % 5 === 0 ? `[TRANSFERRED] Archived Note ${idx}` : `Standalone Chat ${idx}`,
        updatedText: '1w ago',
      });
    }

    const start = performance.now();
    const res = organizeHistoryRows({
      rows,
      lineage,
      pins,
      filter: 'all',
      groupChains: true,
      searchQuery: '',
    });
    const elapsedMs = performance.now() - start;

    expect(res.viewModels).toHaveLength(500);
    expect(res.counts.total).toBe(500);
    expect(res.counts.chains).toBe(60);
    expect(res.counts.foldedCount).toBe(120);
    expect(res.counts.pinned).toBe(10);
    expect(elapsedMs).toBeLessThan(50);
  });
});
