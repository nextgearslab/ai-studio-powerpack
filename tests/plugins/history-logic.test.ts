import { describe, expect, it } from 'vitest';
import type { ChatStatsMap, ChatTelemetryStats } from '../../src/plugins/handoff-workflow/chat-stats';
import {
  buildHistoryChainPopoverModel,
  buildSingleChatMetaItems,
  extractVisibleBucketJumpTargets,
  formatFlatChainPillLabel,
  formatGroupedChainPillLabel,
  formatHistoryStepTitle,
  formatHistoryUpdatedDisplay,
  getHistoryBucketRank,
  isTransferredTitle,
  organizeHistoryRows,
  parseDomTimestampAttribute,
  parseFuzzyRelativeUpdatedText,
  parseNativeLibraryUpdatedDate,
  resolveHistoryRowTimestamp,
  resolveHistoryTimeBucket,
  resolveLibraryRowPinTarget,
  resolveStepTimestampMs,
  type HistoryRowInput,
} from '../../src/plugins/handoff-workflow/history-logic';
import {
  addLineageLink,
  createEmptyLineageStore,
  setChainName,
  setNodeNote,
  type LineageStore,
} from '../../src/plugins/handoff-workflow/lineage';
import {
  formatDateWithAge,
  formatTooltipDateTime,
} from '../../src/plugins/handoff-workflow/lineage-ui';
import type { HandoffHistoryEntry } from '../../src/plugins/handoff-workflow/state';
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

function makeStepStats(
  promptId: string,
  overrides: Partial<ChatTelemetryStats> = {}
): ChatTelemetryStats {
  return {
    promptId,
    firstSeenAt: 1_000_000,
    lastActiveAt: 1_000_000,
    activeDurationMs: 0,
    turns: 0,
    peakContextTokens: 0,
    totalTokens: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalThinkingTokens: 0,
    estimatedCostUsd: 0,
    modelsUsed: [],
    canceledTurns: 0,
    safetyTurns: 0,
    ...overrides,
  };
}

describe('handoff-workflow history-logic: popover model, title stripping, telemetry, timestamps, and row pills', () => {
  it('orders steps chronologically #1..#N with OG/Latest/Transferred flags, custom title, and OG subtitle', () => {
    const NOW = 1_760_000_000_000;
    const MIN = 60_000;
    const HR = 60 * MIN;

    let lineage = createEmptyLineageStore();
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_alpha_01',
      toId: 'prompt_alpha_02',
      fromTitle: '[TRANSFERRED] Alpha Root',
      toTitle: '[TRANSFERRED] Alpha Phase 2',
      createdAt: NOW - 5 * HR,
      historyId: 'hf_alpha_12',
    }).store;
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_alpha_02',
      toId: 'prompt_alpha_03',
      fromTitle: '[TRANSFERRED] Alpha Phase 2',
      toTitle: 'Alpha Phase 3',
      createdAt: NOW - 2 * HR,
      historyId: 'hf_alpha_23',
    }).store;
    lineage = setChainName(lineage, 'prompt_alpha_01', 'Project Alpha Custom');
    lineage = setNodeNote(lineage, 'prompt_alpha_02', 'Finished API schema review');

    const chatStats: ChatStatsMap = {
      prompt_alpha_01: makeStepStats('prompt_alpha_01', {
        firstSeenAt: NOW - 6 * HR,
        lastActiveAt: NOW - 4 * HR,
        activeDurationMs: 25 * MIN,
        turns: 6,
        peakContextTokens: 64_200,
        totalTokens: 180_000,
        totalInputTokens: 150_000,
        totalOutputTokens: 20_000,
        totalThinkingTokens: 10_000,
        estimatedCostUsd: 0.45,
      }),
      prompt_alpha_02: makeStepStats('prompt_alpha_02', {
        firstSeenAt: NOW - 5 * HR,
        lastActiveAt: NOW - 3 * HR,
        activeDurationMs: 35 * MIN,
        turns: 8,
        peakContextTokens: 145_500,
        totalTokens: 320_000,
        totalInputTokens: 280_000,
        totalOutputTokens: 30_000,
        totalThinkingTokens: 10_000,
        estimatedCostUsd: 0.85,
      }),
      prompt_alpha_03: makeStepStats('prompt_alpha_03', {
        firstSeenAt: NOW - 2 * HR,
        lastActiveAt: NOW - 15 * MIN,
        activeDurationMs: 15 * MIN,
        turns: 4,
        peakContextTokens: 82_000,
        totalTokens: 120_000,
        totalInputTokens: 100_000,
        totalOutputTokens: 15_000,
        totalThinkingTokens: 5_000,
        estimatedCostUsd: 0.3,
      }),
    };

    const history: HandoffHistoryEntry[] = [
      {
        id: 'hf_alpha_12',
        createdAt: NOW - 5 * HR,
        templateId: 'coding',
        sourceTitle: 'Alpha Root',
        text: 'Brief from Alpha Root to Phase 2',
      },
    ];

    const model = buildHistoryChainPopoverModel({
      chainRootId: 'prompt_alpha_01',
      lineage,
      chatStats,
      history,
      pins: [{ id: 'prompt_alpha_03', title: 'Alpha Phase 3', pinnedAt: NOW - HR, followLineage: true }],
      rows: [
        { index: 0, promptId: 'prompt_alpha_03', title: 'Alpha Phase 3', updatedText: '15m ago' },
        { index: 1, promptId: 'prompt_alpha_02', title: '[TRANSFERRED] Alpha Phase 2', updatedText: '3h ago' },
        { index: 2, promptId: 'prompt_alpha_01', title: '[TRANSFERRED] Alpha Root', updatedText: '4h ago' },
      ],
      now: NOW,
    });

    expect(model).not.toBeNull();
    expect(model!.headerTitle).toBe('Project Alpha Custom');
    expect(model!.isCustomTitle).toBe(true);
    expect(model!.ogSubtitle).toBe('OG: Alpha Root');
    expect(model!.countBadgeText).toBe('3 chats · 18 turns');

    // Summary chips formatted in plain English with tooltips
    expect(model!.summaryChips.map((c) => c.label)).toEqual([
      '291.7K total size',
      '620.0K quota',
      'Active 1h 15m',
      '~$1.60',
    ]);
    expect(model!.summaryChips[0].kind).toBe('total-size');
    expect(model!.summaryChips[0].tooltip).toBe(
      "Sum of each chat's size across 3 chats (largest single chat: 145.5K)"
    );
    expect(model!.summaryChips[1].tooltip).toContain('In: 530.0K');

    // Chronological #1 -> #2 -> #3 order
    expect(model!.steps.map((s) => s.stepNumber)).toEqual([1, 2, 3]);
    expect(model!.steps.map((s) => s.promptId)).toEqual([
      'prompt_alpha_01',
      'prompt_alpha_02',
      'prompt_alpha_03',
    ]);

    // Step #1: OG + Transferred, clean rendered title, raw title preserved for tooltip
    expect(model!.steps[0]).toMatchObject({
      stepNumber: 1,
      href: '/prompts/prompt_alpha_01',
      displayTitle: 'Alpha Root',
      rawTitle: '[TRANSFERRED] Alpha Root',
      isRoot: true,
      isLatest: false,
      isTransferred: true,
      isPinned: false,
      statsSummary: '6 turns · 64.2K size',
      relativeTime: formatDateWithAge(NOW - 4 * HR, NOW),
      timeTooltip: formatTooltipDateTime(NOW - 4 * HR),
      briefText: null,
    });

    // Step #2: Transferred, saved note, stored brief available
    expect(model!.steps[1]).toMatchObject({
      stepNumber: 2,
      href: '/prompts/prompt_alpha_02',
      displayTitle: 'Alpha Phase 2',
      rawTitle: '[TRANSFERRED] Alpha Phase 2',
      isRoot: false,
      isLatest: false,
      isTransferred: true,
      note: 'Finished API schema review',
      statsSummary: '8 turns · 145.5K size',
      relativeTime: formatDateWithAge(NOW - 3 * HR, NOW),
      timeTooltip: formatTooltipDateTime(NOW - 3 * HR),
      briefText: 'Brief from Alpha Root to Phase 2',
    });

    // Step #3: Latest, pinned, not transferred
    expect(model!.steps[2]).toMatchObject({
      stepNumber: 3,
      href: '/prompts/prompt_alpha_03',
      displayTitle: 'Alpha Phase 3',
      rawTitle: 'Alpha Phase 3',
      isRoot: false,
      isLatest: true,
      isTransferred: false,
      isPinned: true,
      statsSummary: '4 turns · 82.0K size',
      relativeTime: formatDateWithAge(NOW - 15 * MIN, NOW),
      timeTooltip: formatTooltipDateTime(NOW - 15 * MIN),
      briefText: null,
    });
  });

  it('omits OG subtitle when header matches root title and omits telemetry chips when stats are missing', () => {
    const NOW = 1_760_000_000_000;
    let lineage = createEmptyLineageStore();
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_beta_01',
      toId: 'prompt_beta_02',
      fromTitle: 'Project Beta',
      toTitle: 'Project Beta',
      createdAt: NOW - 120_000,
    }).store;

    const model = buildHistoryChainPopoverModel({
      chainRootId: 'prompt_beta_01',
      lineage,
      chatStats: {},
      now: NOW,
    });

    expect(model).not.toBeNull();
    expect(model!.headerTitle).toBe('Project Beta');
    expect(model!.isCustomTitle).toBe(false);
    expect(model!.ogSubtitle).toBeNull();
    expect(model!.countBadgeText).toBe('2 chats');
    expect(model!.summaryChips).toEqual([]);
    expect(model!.steps[0].statsSummary).toBe('');
    expect(model!.steps[1].statsSummary).toBe('');
  });

  it('strips duplicate leading [TRANSFERRED] only when Transferred pill is shown while preserving raw title', () => {
    expect(formatHistoryStepTitle('[TRANSFERRED] Project Alpha', true)).toEqual({
      displayTitle: 'Project Alpha',
      rawTitle: '[TRANSFERRED] Project Alpha',
    });

    expect(formatHistoryStepTitle('[transferred]   Project Alpha', true)).toEqual({
      displayTitle: 'Project Alpha',
      rawTitle: '[transferred]   Project Alpha',
    });

    expect(formatHistoryStepTitle('[MOVED] Project Alpha', true, '[MOVED] ')).toEqual({
      displayTitle: 'Project Alpha',
      rawTitle: '[MOVED] Project Alpha',
    });

    // When Transferred pill is NOT shown, keep the raw title verbatim
    expect(formatHistoryStepTitle('[TRANSFERRED] Project Alpha', false)).toEqual({
      displayTitle: '[TRANSFERRED] Project Alpha',
      rawTitle: '[TRANSFERRED] Project Alpha',
    });

    // Guard against prefix-only title producing an empty label
    expect(formatHistoryStepTitle('[TRANSFERRED]', true)).toEqual({
      displayTitle: '[TRANSFERRED]',
      rawTitle: '[TRANSFERRED]',
    });
  });

  it('resolves step timestamp preferring chatStats.lastActiveAt over lineage edge/node fallbacks', () => {
    const stats = makeStepStats('prompt_alpha_01', { lastActiveAt: 9_000_000 });
    expect(
      resolveStepTimestampMs(stats, { createdAt: 5_000_000 }, { updatedAt: 4_000_000, createdAt: 3_000_000 })
    ).toBe(9_000_000);

    // Falls back to edgeFromParent.createdAt when lastActiveAt is absent or 0
    expect(
      resolveStepTimestampMs(
        makeStepStats('prompt_alpha_01', { lastActiveAt: 0 }),
        { createdAt: 5_000_000 },
        { updatedAt: 4_000_000, createdAt: 3_000_000 }
      )
    ).toBe(5_000_000);

    // Falls back to node.updatedAt when no stats and no parent edge
    expect(
      resolveStepTimestampMs(null, null, { updatedAt: 4_000_000, createdAt: 3_000_000 })
    ).toBe(4_000_000);

    // Falls back to node.createdAt when updatedAt is 0
    expect(resolveStepTimestampMs(undefined, null, { updatedAt: 0, createdAt: 3_000_000 })).toBe(
      3_000_000
    );

    // Returns null when no valid timestamp exists
    expect(resolveStepTimestampMs(null, null, { updatedAt: 0, createdAt: 0 })).toBeNull();
  });

  it('formats grouped vs. ungrouped row pill labels cleanly including OG/Latest/middle and edge cases', () => {
    expect(formatGroupedChainPillLabel(3)).toBe('3 chats');
    expect(formatGroupedChainPillLabel(1)).toBe('1 chat');

    expect(formatFlatChainPillLabel(1, 3, true, false)).toEqual({ label: 'OG · 1/3', tone: 'og' });
    expect(formatFlatChainPillLabel(2, 3, false, false)).toEqual({ label: '#2 · 2/3', tone: 'step' });
    expect(formatFlatChainPillLabel(3, 3, false, true)).toEqual({ label: 'Latest · 3/3', tone: 'latest' });

    // Edge cases
    expect(formatFlatChainPillLabel(1, 2, true, true)).toEqual({ label: 'OG · Latest', tone: 'latest' });
    expect(formatFlatChainPillLabel(1, 1, true, true)).toEqual({ label: '1/1', tone: 'latest' });

    // End-to-end through organizeHistoryRows (grouped vs ungrouped & search bypass)
    let lineage = buildMultiStepLineage();
    lineage = setChainName(lineage, 'prompt_alpha_01', 'Alpha Roadmap');
    const chatStats: ChatStatsMap = {
      prompt_alpha_01: makeStepStats('prompt_alpha_01', { turns: 5 }),
      prompt_alpha_02: makeStepStats('prompt_alpha_02', { turns: 6 }),
      prompt_alpha_03: makeStepStats('prompt_alpha_03', { turns: 3 }),
    };
    const rows: HistoryRowInput[] = [
      { index: 0, promptId: 'prompt_alpha_03', title: 'Project Alpha Part 3', updatedText: '10m ago' },
      { index: 1, promptId: 'prompt_alpha_02', title: '[TRANSFERRED] Project Alpha Part 2', updatedText: '2h ago' },
      { index: 2, promptId: 'prompt_alpha_01', title: '[TRANSFERRED] Project Alpha', updatedText: '1d ago' },
    ];

    const grouped = organizeHistoryRows({
      rows,
      lineage,
      pins: [],
      filter: 'all',
      groupChains: true,
      searchQuery: '',
      chatStats,
    });
    expect(grouped.viewModels[0].chainPill).toMatchObject({
      mode: 'grouped',
      label: '3 chats',
      tone: 'grouped',
      turnsLabel: '14 turns',
      customChainTitle: 'Alpha Roadmap',
    });
    expect(grouped.viewModels[1].chainPill).toBeNull();
    expect(grouped.viewModels[2].chainPill).toBeNull();

    const ungrouped = organizeHistoryRows({
      rows,
      lineage,
      pins: [],
      filter: 'all',
      groupChains: false,
      searchQuery: '',
      chatStats,
    });
    expect(ungrouped.viewModels[0].chainPill).toMatchObject({
      mode: 'flat',
      label: 'Latest · 3/3',
      tone: 'latest',
      turnsLabel: null,
    });
    expect(ungrouped.viewModels[1].chainPill).toMatchObject({
      mode: 'flat',
      label: '#2 · 2/3',
      tone: 'step',
    });
    expect(ungrouped.viewModels[2].chainPill).toMatchObject({
      mode: 'flat',
      label: 'OG · 1/3',
      tone: 'og',
    });

    // Search bypass also renders flat position/role pills
    const searchRes = organizeHistoryRows({
      rows,
      lineage,
      pins: [],
      filter: 'all',
      groupChains: true,
      searchQuery: 'Alpha',
      chatStats,
    });
    expect(searchRes.searchBypassActive).toBe(true);
    expect(searchRes.viewModels[0].chainPill?.label).toBe('Latest · 3/3');
    expect(searchRes.viewModels[1].chainPill?.label).toBe('#2 · 2/3');
    expect(searchRes.viewModels[2].chainPill?.label).toBe('OG · 1/3');
  });
});

describe('handoff-workflow history-logic: timestamps, formatting, sequential time buckets, and single-chat metadata', () => {
  // Saturday, Dec 26, 2026 16:45 local time
  const NOW = new Date(2026, 11, 26, 16, 45, 0).getTime();

  it('resolves timestamps in strict precedence: chatStats.lastActiveAt > DOM attribute > fuzzy relative text', () => {
    const exactStatsTs = new Date(2026, 11, 26, 16, 15, 0).getTime();
    const domAttrRaw = '2026-12-24T10:00:00';

    // 1. chatStats.lastActiveAt wins over DOM attribute and fuzzy text
    const fromStats = resolveHistoryRowTimestamp({
      lastActiveAt: exactStatsTs,
      updatedTimestampRaw: domAttrRaw,
      updatedText: '2 days ago',
      now: NOW,
    });
    expect(fromStats).toMatchObject({
      timestampMs: exactStatsTs,
      source: 'chat_stats',
      isEstimated: false,
      hasTime: true,
    });

    // 2. DOM attribute wins over fuzzy text when chatStats is absent
    const fromAttr = resolveHistoryRowTimestamp({
      lastActiveAt: null,
      updatedTimestampRaw: domAttrRaw,
      updatedText: '2 weeks ago',
      now: NOW,
    });
    expect(fromAttr.source).toBe('dom_attr');
    expect(fromAttr.isEstimated).toBe(false);
    expect(fromAttr.timestampMs).toBe(Date.parse(domAttrRaw));

    // Epoch seconds / ms and prefixed DOM tooltips parse cleanly; fuzzy attrs are rejected
    expect(parseDomTimestampAttribute('Updated: 2026-12-12')?.timestampMs).toBe(
      new Date(2026, 11, 12, 12, 0, 0).getTime()
    );
    expect(parseDomTimestampAttribute(String(Math.floor(exactStatsTs / 1000)))?.timestampMs).toBe(
      exactStatsTs
    );
    expect(parseDomTimestampAttribute('2 weeks ago')).toBeNull();

    // 3. Fuzzy relative text produces clearly marked estimated timestamps
    const fromFuzzy = resolveHistoryRowTimestamp({
      lastActiveAt: null,
      updatedTimestampRaw: null,
      updatedText: '2 weeks ago',
      now: NOW,
    });
    expect(fromFuzzy.source).toBe('fuzzy');
    expect(fromFuzzy.isEstimated).toBe(true);
    expect(fromFuzzy.granularity).toBe('week');
    expect(fromFuzzy.approxCount).toBe(2);

    const parsedMonth = parseFuzzyRelativeUpdatedText('1 month ago', NOW);
    expect(parsedMonth?.isEstimated).toBe(true);
    expect(parsedMonth?.granularity).toBe('month');
    expect(new Date(parsedMonth!.timestampMs!).getMonth()).toBe(10); // Nov 2026
  });

  it('formats concise 2-line Today, Yesterday, within-7-days, older same year, and prior year while preserving raw DOM tooltip', () => {
    // Today < 1 min ago (exact)
    const todayJustNow = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({
        lastActiveAt: new Date(2026, 11, 26, 16, 44, 40).getTime(),
        updatedText: 'Just now',
        now: NOW,
      }),
      'Just now',
      NOW
    );
    expect(todayJustNow?.primaryText).toBe('Just now');
    expect(todayJustNow?.subText).toBe('4:44 PM');

    // Today < 1h ago (exact)
    const todayRecent = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({
        lastActiveAt: new Date(2026, 11, 26, 16, 33, 0).getTime(),
        updatedText: '12 minutes ago',
        now: NOW,
      }),
      '12 minutes ago',
      NOW
    );
    expect(todayRecent?.primaryText).toBe('12m ago');
    expect(todayRecent?.subText).toBe('4:33 PM');
    expect(todayRecent?.tooltip).toContain('AI Studio: 12 minutes ago');

    // Today >= 1h ago (exact)
    const todayEarlier = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({
        lastActiveAt: new Date(2026, 11, 26, 14, 15, 0).getTime(),
        updatedText: '2 hours ago',
        now: NOW,
      }),
      '2 hours ago',
      NOW
    );
    expect(todayEarlier?.primaryText).toBe('Today');
    expect(todayEarlier?.subText).toBe('2:15 PM');

    // Today (estimated from fuzzy text)
    const todayFuzzy = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({ updatedText: '2 hours ago', now: NOW }),
      '2 hours ago',
      NOW
    );
    expect(todayFuzzy?.primaryText).toBe('Today');
    expect(todayFuzzy?.subText).toBe('~2:45 PM');
    expect(todayFuzzy?.isEstimated).toBe(true);

    // Yesterday (exact with time)
    const yesterdayExact = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({
        lastActiveAt: new Date(2026, 11, 25, 20, 43, 0).getTime(),
        updatedText: 'Yesterday',
        now: NOW,
      }),
      'Yesterday',
      NOW
    );
    expect(yesterdayExact?.primaryText).toBe('Fri, Dec 25');
    expect(yesterdayExact?.subText).toBe('8:43 PM');
    expect(yesterdayExact?.tooltip).toContain('AI Studio: Yesterday');

    // Yesterday (estimated / no exact time)
    const yesterdayDisp = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({ updatedText: 'Yesterday', now: NOW }),
      'Yesterday',
      NOW
    );
    expect(yesterdayDisp?.primaryText).toBe('Yesterday');
    expect(yesterdayDisp?.subText).toBe('~Dec 25');
    expect(yesterdayDisp?.tooltip).toContain('Yesterday');

    // Within 7 days (exact Mon Dec 21) -> concise calendar age, never echoes fuzzy text
    const withinWeek = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({
        lastActiveAt: new Date(2026, 11, 21, 11, 0, 0).getTime(),
        updatedText: '5 days ago',
        now: NOW,
      }),
      '5 days ago',
      NOW
    );
    expect(withinWeek?.primaryText).toBe('Mon, Dec 21');
    expect(withinWeek?.subText).toBe('5d ago');

    // 2..6 days ago exact MUST NEVER echo contradictory AI Studio "Yesterday" string
    const sunNow = new Date(2026, 11, 27, 9, 31, 0).getTime();
    const friContradictory = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({
        lastActiveAt: new Date(2026, 11, 25, 21, 0, 0).getTime(),
        updatedText: 'Yesterday',
        now: sunNow,
      }),
      'Yesterday',
      sunNow
    );
    expect(friContradictory?.primaryText).toBe('Fri, Dec 25');
    expect(friContradictory?.subText).toBe('2d ago');
    expect(friContradictory?.tooltip).toContain('AI Studio: Yesterday');

    // Older same year: exact vs estimated
    const exactOlder = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({
        lastActiveAt: new Date(2026, 11, 12, 9, 30, 0).getTime(),
        updatedText: '2 weeks ago',
        now: NOW,
      }),
      '2 weeks ago',
      NOW
    );
    expect(exactOlder?.primaryText).toBe('Dec 12');
    expect(exactOlder?.subText).toBe('2w ago');

    const estTwoWeeks = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({ updatedText: '2 weeks ago', now: NOW }),
      '2 weeks ago',
      NOW
    );
    expect(estTwoWeeks?.primaryText).toBe('~Dec 12');
    expect(estTwoWeeks?.subText).toBe('2 weeks ago');

    const estOneMonth = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({ updatedText: '1 month ago', now: NOW }),
      '1 month ago',
      NOW
    );
    expect(estOneMonth?.primaryText).toBe('~Nov 2026');
    expect(estOneMonth?.subText).toBe('1 month ago');

    // Prior year: exact vs estimated
    const exactPriorYear = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({
        lastActiveAt: new Date(2025, 11, 12, 15, 0, 0).getTime(),
        updatedText: '1 year ago',
        now: NOW,
      }),
      '1 year ago',
      NOW
    );
    expect(exactPriorYear?.primaryText).toBe('Dec 12, 2025');
    expect(exactPriorYear?.subText).toBe('1y ago');

    const estPriorYear = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({ updatedText: '1 year ago', now: NOW }),
      '1 year ago',
      NOW
    );
    expect(estPriorYear?.primaryText).toBe('~Dec 2025');
    expect(estPriorYear?.subText).toBe('1 year ago');
  });

  it('assigns rolling time-bucket headers on visible rows and recomputes cleanly when rows are filtered or folded', () => {
    expect(
      resolveHistoryTimeBucket(
        resolveHistoryRowTimestamp({ updatedText: '2 weeks ago', now: NOW }),
        NOW
      )?.label
    ).toBe('December 2026');

    expect(getHistoryBucketRank('today')!).toBeLessThan(getHistoryBucketRank('yesterday')!);
    expect(getHistoryBucketRank('yesterday')!).toBeLessThan(getHistoryBucketRank('past-7-days')!);
    expect(getHistoryBucketRank('past-7-days')!).toBeLessThan(getHistoryBucketRank('last-week')!);
    expect(getHistoryBucketRank('last-week')!).toBeLessThan(getHistoryBucketRank('month:2026-12')!);
    expect(getHistoryBucketRank('month:2026-12')!).toBeLessThan(getHistoryBucketRank('month:2026-11')!);
    expect(getHistoryBucketRank('month:2026-11')!).toBeLessThan(getHistoryBucketRank('month:2025-12')!);

    let lineage = createEmptyLineageStore();
    lineage = addLineageLink(lineage, {
      fromId: 'prompt_chain_01',
      toId: 'prompt_chain_02',
      fromTitle: 'Project Alpha Old',
      toTitle: 'Project Alpha New',
      createdAt: new Date(2026, 11, 25, 10, 0, 0).getTime(),
    }).store;

    // Grouped chain head should take max lastActiveAt across members (member 01 has newer lastActiveAt here to prove max)
    const chatStats: ChatStatsMap = {
      prompt_chain_01: makeStepStats('prompt_chain_01', {
        lastActiveAt: new Date(2026, 11, 26, 16, 20, 0).getTime(),
        turns: 10,
      }),
      prompt_chain_02: makeStepStats('prompt_chain_02', {
        lastActiveAt: new Date(2026, 11, 26, 12, 0, 0).getTime(),
        turns: 4,
      }),
      prompt_solo_01: makeStepStats('prompt_solo_01', {
        lastActiveAt: new Date(2026, 11, 25, 14, 0, 0).getTime(),
        turns: 18,
        peakContextTokens: 64_000,
        modelsUsed: ['gemini-4-helium'],
      }),
    };

    const rows: HistoryRowInput[] = [
      { index: 0, promptId: 'prompt_chain_02', title: 'Project Alpha New', updatedText: '4 hours ago' },
      { index: 1, promptId: 'prompt_chain_01', title: '[TRANSFERRED] Project Alpha Old', updatedText: 'Yesterday' },
      { index: 2, promptId: 'prompt_yest_transferred', title: '[TRANSFERRED] Old Spec', updatedText: 'Yesterday' },
      { index: 3, promptId: 'prompt_solo_01', title: 'Standalone Tracked Chat', updatedText: 'Yesterday' },
      { index: 4, promptId: 'prompt_week_01', title: 'Past Seven Days Chat', updatedText: '3 days ago' },
      { index: 5, promptId: 'prompt_lastwk_01', title: 'Last Week Chat', updatedText: '1 week ago' },
      { index: 6, promptId: 'prompt_2w_01', title: 'Two Weeks Chat', updatedText: '2 weeks ago' },
      { index: 7, promptId: 'prompt_nov_01', title: 'November Chat', updatedText: '1 month ago' },
    ];

    // All filter with Group Chains ON
    const allRes = organizeHistoryRows({
      rows,
      lineage,
      pins: [],
      filter: 'all',
      groupChains: true,
      searchQuery: '',
      chatStats,
      now: NOW,
    });

    // Row 0 (grouped head) uses max lastActiveAt (16:20 -> 25m ago / 4:20 PM) and gets Today header
    expect(allRes.viewModels[0].updatedDisplay?.primaryText).toBe('25m ago');
    expect(allRes.viewModels[0].updatedDisplay?.subText).toBe('4:20 PM');
    expect(allRes.viewModels[0].bucketHeader).toBe('Today');
    expect(allRes.viewModels[0].isFirstVisibleBucket).toBe(true);
    // Row 1 is folded/hidden so it never steals a bucket header
    expect(allRes.viewModels[1].visible).toBe(false);
    expect(allRes.viewModels[1].bucketHeader).toBeNull();
    // Row 2 is first visible Yesterday row
    expect(allRes.viewModels[2].bucketHeader).toBe('Yesterday');
    expect(allRes.viewModels[2].isFirstVisibleBucket).toBe(false);
    // Row 3 is second Yesterday row -> no duplicate header
    expect(allRes.viewModels[3].bucketHeader).toBeNull();
    // Subsequent rolling buckets
    expect(allRes.viewModels[4].bucketHeader).toBe('Past 7 Days');
    expect(allRes.viewModels[5].bucketHeader).toBe('Last Week');
    expect(allRes.viewModels[6].bucketHeader).toBe('December 2026');
    expect(allRes.viewModels[7].bucketHeader).toBe('November 2026');

    // Tracked non-chain single row gets inline metadata; chain rows do not
    expect(allRes.viewModels[3].singleChatMeta.map((m) => m.text)).toEqual([
      '18 turns',
      '64.0K size',
      'helium',
    ]);
    expect(allRes.viewModels[0].singleChatMeta).toEqual([]);
    expect(allRes.viewModels[4].singleChatMeta).toEqual([]);

    // Active filter hides row 2 ([TRANSFERRED] Old Spec) -> row 3 now becomes the first visible Yesterday row!
    const activeRes = organizeHistoryRows({
      rows,
      lineage,
      pins: [],
      filter: 'active',
      groupChains: true,
      searchQuery: '',
      chatStats,
      now: NOW,
    });
    expect(activeRes.viewModels[2].visible).toBe(false);
    expect(activeRes.viewModels[2].bucketHeader).toBeNull();
    expect(activeRes.viewModels[3].visible).toBe(true);
    expect(activeRes.viewModels[3].bucketHeader).toBe('Yesterday');
  });

  it('uses Past 7 Days on Sunday morning for Friday rows (never Last Week)', () => {
    // Sunday, Dec 27, 2026 09:30 AM local time
    const sundayNow = new Date(2026, 11, 27, 9, 30, 0).getTime();
    const friTs = new Date(2026, 11, 25, 19, 15, 0).getTime();
    const satTs = new Date(2026, 11, 26, 20, 43, 0).getTime();

    const satBucket = resolveHistoryTimeBucket(
      resolveHistoryRowTimestamp({ lastActiveAt: satTs, now: sundayNow }),
      sundayNow
    );
    const friBucket = resolveHistoryTimeBucket(
      resolveHistoryRowTimestamp({ lastActiveAt: friTs, now: sundayNow }),
      sundayNow
    );
    const friDisplay = formatHistoryUpdatedDisplay(
      resolveHistoryRowTimestamp({ lastActiveAt: friTs, updatedText: 'Yesterday', now: sundayNow }),
      'Yesterday',
      sundayNow
    );

    expect(satBucket?.label).toBe('Yesterday');
    expect(friBucket?.label).toBe('Past 7 Days');
    expect(friDisplay?.primaryText).toBe('Fri, Dec 25');
    expect(friDisplay?.subText).toBe('2d ago');
  });

  it('clamps out-of-order fuzzy rows monotonically so bucket headers never bounce backwards or contradict', () => {
    // Sunday, Dec 27, 2026 09:30 AM local time
    const sundayNow = new Date(2026, 11, 27, 9, 30, 0).getTime();
    const chatStats: ChatStatsMap = {
      prompt_alpha_01: makeStepStats('prompt_alpha_01', {
        lastActiveAt: new Date(2026, 11, 25, 22, 0, 0).getTime(),
        turns: 3,
      }),
      prompt_alpha_03: makeStepStats('prompt_alpha_03', {
        lastActiveAt: new Date(2026, 11, 25, 14, 30, 0).getTime(),
        turns: 5,
      }),
    };

    const rows: HistoryRowInput[] = [
      { index: 0, promptId: 'prompt_alpha_01', title: 'Project Alpha Newest Fri', updatedText: 'Yesterday' },
      { index: 1, promptId: 'prompt_alpha_02', title: 'Project Alpha Untracked Fuzzy', updatedText: 'Yesterday' },
      { index: 2, promptId: 'prompt_alpha_03', title: 'Project Alpha Older Fri', updatedText: 'Yesterday' },
    ];

    const res = organizeHistoryRows({
      rows,
      lineage: createEmptyLineageStore(),
      pins: [],
      filter: 'all',
      groupChains: true,
      searchQuery: '',
      chatStats,
      now: sundayNow,
    });

    // Exactly ONE Past 7 Days header, zero Yesterday bounce-back headers
    expect(res.viewModels.map((vm) => vm.bucketHeader)).toEqual(['Past 7 Days', null, null]);
    expect(res.viewModels.map((vm) => vm.bucketKey)).toEqual([
      'past-7-days',
      'past-7-days',
      'past-7-days',
    ]);

    // Row 0 & Row 2 (exact) keep exact date + calendar age
    expect(res.viewModels[0].updatedDisplay?.primaryText).toBe('Fri, Dec 25');
    expect(res.viewModels[0].updatedDisplay?.subText).toBe('2d ago');
    expect(res.viewModels[2].updatedDisplay?.primaryText).toBe('Fri, Dec 25');
    expect(res.viewModels[2].updatedDisplay?.subText).toBe('2d ago');

    // Row 1 (clamped fuzzy) does NOT contradict Past 7 Days with "Yesterday"
    expect(res.viewModels[1].updatedDisplay?.primaryText).toBe('~Dec 25');
    expect(res.viewModels[1].updatedDisplay?.subText).toBeNull();
    expect(res.viewModels[1].updatedDisplay?.isEstimated).toBe(true);
    expect(res.viewModels[1].updatedDisplay?.tooltip).toContain('Yesterday');
    expect(res.viewModels[1].updatedDisplay?.tooltip).toContain('Past 7 Days');
  });

  it('builds single-chat inline metadata only for existing fields plus optional saved note', () => {
    const items = buildSingleChatMetaItems(
      makeStepStats('prompt_alpha_01', { turns: 1, peakContextTokens: 0, modelsUsed: [] }),
      'Follow up on migration script'
    );
    expect(items).toEqual([
      { kind: 'turns', text: '1 turn', tooltip: 'Tracked turns in this chat' },
      { kind: 'note', text: '📝 Follow up on migration script', tooltip: 'Follow up on migration script' },
    ]);
    expect(buildSingleChatMetaItems(null, null)).toEqual([]);
  });

  it('extracts ordered, deduplicated visible bucket jump targets while excluding hidden and filtered rows', () => {
    const fixedNow = new Date(2026, 11, 27, 15, 0, 0).getTime(); // Sun Dec 27, 2026

    const rows: HistoryRowInput[] = [
      { index: 0, promptId: 'p_today_1', title: 'Alpha Today', updatedText: '10 minutes ago' },
      { index: 1, promptId: 'p_today_2', title: 'Beta Today', updatedText: '2 hours ago' },
      { index: 2, promptId: 'p_yest_1', title: '[TRANSFERRED] Gamma Yesterday', updatedText: 'Yesterday' },
      { index: 3, promptId: 'p_p7_1', title: 'Delta Past Week', updatedText: '3 days ago' },
      { index: 4, promptId: 'p_dec_1', title: 'Epsilon Early Dec', updatedText: 'Dec 10, 2026' },
      { index: 5, promptId: 'p_nov_1', title: 'Zeta Nov', updatedText: 'Nov 15, 2026' },
      { index: 6, promptId: 'p_nov_2', title: 'Eta Nov Older', updatedText: 'Nov 2, 2026' },
    ];

    const allRes = organizeHistoryRows({
      rows,
      lineage: createEmptyLineageStore(),
      pins: [],
      filter: 'all',
      groupChains: true,
      searchQuery: '',
      now: fixedNow,
    });

    expect(allRes.bucketTargets).toEqual([
      { bucketKey: 'today', label: 'Today', rowIndex: 0, promptId: 'p_today_1' },
      { bucketKey: 'yesterday', label: 'Yesterday', rowIndex: 2, promptId: 'p_yest_1' },
      { bucketKey: 'past-7-days', label: 'Past 7 Days', rowIndex: 3, promptId: 'p_p7_1' },
      { bucketKey: 'month:2026-12', label: 'December 2026', rowIndex: 4, promptId: 'p_dec_1' },
      { bucketKey: 'month:2026-11', label: 'November 2026', rowIndex: 5, promptId: 'p_nov_1' },
    ]);

    // Switching to Active excludes the transferred Yesterday row's bucket completely
    const activeRes = organizeHistoryRows({
      rows,
      lineage: createEmptyLineageStore(),
      pins: [],
      filter: 'active',
      groupChains: true,
      searchQuery: '',
      now: fixedNow,
    });

    expect(activeRes.bucketTargets.map((t) => t.label)).toEqual([
      'Today',
      'Past 7 Days',
      'December 2026',
      'November 2026',
    ]);

    // Direct helper deduplicates repeated bucket keys and ignores hidden / empty-header rows
    const synthetic = extractVisibleBucketJumpTargets([
      { rowIndex: 0, visible: false, bucketKey: 'today', bucketHeader: 'Today', resolvedPromptId: 'p0' },
      { rowIndex: 1, visible: true, bucketKey: 'today', bucketHeader: 'Today', resolvedPromptId: 'p1' },
      { rowIndex: 2, visible: true, bucketKey: 'today', bucketHeader: 'Today', resolvedPromptId: 'p2' },
      { rowIndex: 3, visible: true, bucketKey: 'yesterday', bucketHeader: null, resolvedPromptId: 'p3' },
      { rowIndex: 4, visible: true, bucketKey: 'month:2026-11', bucketHeader: 'November 2026', resolvedPromptId: null },
    ]);
    expect(synthetic).toEqual([
      { bucketKey: 'today', label: 'Today', rowIndex: 1, promptId: 'p1' },
      { bucketKey: 'month:2026-11', label: 'November 2026', rowIndex: 4, promptId: null },
    ]);
  });

  it('resolves lineage-aware 1-click pin targets for standalone, grouped chain, and folded ancestor pins without double-counting', () => {
    const lineage = buildMultiStepLineage();
    const rows: HistoryRowInput[] = [
      { index: 0, promptId: 'prompt_alpha_03', title: 'Project Alpha Part 3', updatedText: '10m ago' },
      { index: 1, promptId: 'prompt_alpha_01', title: '[TRANSFERRED] Project Alpha', updatedText: '2d ago' },
      { index: 2, promptId: 'prompt_solo_01', title: 'Project Gamma', updatedText: '1h ago' },
      { index: 3, promptId: null, title: 'Unlinked Local Row', updatedText: '3h ago' },
    ];

    // 1. Unpinned grouped head targets chain latest nodeId; unlinked null-id row returns null
    const unpinnedRes = organizeHistoryRows({
      rows,
      lineage,
      pins: [],
      filter: 'all',
      groupChains: true,
      searchQuery: '',
    });
    expect(unpinnedRes.counts.pinned).toBe(0);
    expect(unpinnedRes.viewModels[0]).toMatchObject({
      isPinned: false,
      isChainPinned: false,
      pinTargetId: 'prompt_alpha_03',
      pinTargetTitle: 'Project Alpha Part 3',
    });
    expect(unpinnedRes.viewModels[2]).toMatchObject({
      isPinned: false,
      isChainPinned: false,
      pinTargetId: 'prompt_solo_01',
      pinTargetTitle: 'Project Gamma',
    });
    expect(unpinnedRes.viewModels[3]).toMatchObject({
      isPinned: false,
      isChainPinned: false,
      pinTargetId: null,
      pinTargetTitle: null,
    });
    expect(
      resolveLibraryRowPinTarget(rows[0], unpinnedRes.viewModels[0], lineage, [])
    ).toEqual({
      targetId: 'prompt_alpha_03',
      title: 'Project Alpha Part 3',
      isPinned: false,
    });
    expect(
      resolveLibraryRowPinTarget(rows[3], unpinnedRes.viewModels[3], lineage, [])
    ).toBeNull();

    // 2. Follow-lineage ancestor pin marks grouped head as isChainPinned and targets ancestor id (no duplicate pin, no double count)
    const ancestorPins: PinnedChat[] = [
      { id: 'prompt_alpha_01', title: 'Project Alpha', pinnedAt: 1000, followLineage: true },
    ];
    const ancestorPinnedRes = organizeHistoryRows({
      rows,
      lineage,
      pins: ancestorPins,
      filter: 'all',
      groupChains: true,
      searchQuery: '',
    });
    expect(ancestorPinnedRes.counts.pinned).toBe(1);
    expect(ancestorPinnedRes.viewModels[0]).toMatchObject({
      isPinned: false,
      isChainPinned: true,
      pinTargetId: 'prompt_alpha_01',
      pinTargetTitle: 'Project Alpha',
    });

    // 3. With followLineage: false on a flat/ungrouped view, head row stays unpinned and targets itself
    const nonFollowPins: PinnedChat[] = [
      { id: 'prompt_alpha_01', title: 'Project Alpha', pinnedAt: 1000, followLineage: false },
    ];
    const ungroupedRes = organizeHistoryRows({
      rows,
      lineage,
      pins: nonFollowPins,
      filter: 'all',
      groupChains: false,
      searchQuery: '',
    });
    expect(ungroupedRes.counts.pinned).toBe(1);
    expect(ungroupedRes.viewModels[0]).toMatchObject({
      isPinned: false,
      isChainPinned: false,
      pinTargetId: 'prompt_alpha_03',
    });
    expect(ungroupedRes.viewModels[1]).toMatchObject({
      isPinned: true,
      isChainPinned: true,
      pinTargetId: 'prompt_alpha_01',
    });
  });

  it('recognizes pinned lineages on the resolved latest/head row in both Group Chains ON and OFF and includes them in the Pinned filter', () => {
    const lineage = buildMultiStepLineage();
    const rows: HistoryRowInput[] = [
      { index: 0, promptId: 'prompt_alpha_03', title: 'Project Alpha Part 3', updatedText: '1m ago' },
      { index: 1, promptId: 'prompt_alpha_02', title: '[TRANSFERRED] Project Alpha Part 2', updatedText: '5m ago' },
      { index: 2, promptId: 'prompt_alpha_01', title: '[TRANSFERRED] Project Alpha', updatedText: '10m ago' },
      { index: 3, promptId: 'prompt_solo_01', title: 'Project Beta', updatedText: '15m ago' },
    ];
    // Pin was originally created on earlier chat #1 with followLineage: true
    const pins: PinnedChat[] = [
      { id: 'prompt_alpha_01', title: 'Project Alpha', pinnedAt: 1000, followLineage: true },
    ];

    // 1. Group Chains ON + Pinned filter -> shows resolved latest/head row (#3) and counts 1
    const groupedPinned = organizeHistoryRows({
      rows,
      lineage,
      pins,
      filter: 'pinned',
      groupChains: true,
      searchQuery: '',
    });
    expect(groupedPinned.counts.pinned).toBe(1);
    expect(groupedPinned.viewModels.filter((v) => v.visible).map((v) => v.resolvedPromptId)).toEqual([
      'prompt_alpha_03',
    ]);
    expect(groupedPinned.viewModels[0]).toMatchObject({
      isChainPinned: true,
      pinTargetId: 'prompt_alpha_01',
    });

    // 2. Group Chains OFF + All & Pinned filter -> head row (#3) has gold pin & appears in Pinned (1),
    //    and clicking pin on any member row targets prompt_alpha_01 (clean unpin, never duplicates)
    const ungroupedAll = organizeHistoryRows({
      rows,
      lineage,
      pins,
      filter: 'all',
      groupChains: false,
      searchQuery: '',
    });
    expect(ungroupedAll.counts.pinned).toBe(1);
    expect(ungroupedAll.viewModels[0]).toMatchObject({
      resolvedPromptId: 'prompt_alpha_03',
      isChainPinned: true,
      pinTargetId: 'prompt_alpha_01',
    });
    expect(ungroupedAll.viewModels[1]).toMatchObject({
      resolvedPromptId: 'prompt_alpha_02',
      isChainPinned: true,
      pinTargetId: 'prompt_alpha_01',
    });

    const ungroupedPinned = organizeHistoryRows({
      rows,
      lineage,
      pins,
      filter: 'pinned',
      groupChains: false,
      searchQuery: '',
    });
    expect(ungroupedPinned.counts.pinned).toBe(1);
    expect(
      ungroupedPinned.viewModels.filter((v) => v.visible).map((v) => v.resolvedPromptId)
    ).toEqual(['prompt_alpha_03']);

    // 3. Even when the originally pinned ancestor (#1) is NOT loaded in the /library table rows,
    //    head row (#3) is still recognized as pinned & included in Pinned (1)
    const headOnlyRows: HistoryRowInput[] = [rows[0], rows[3]];
    const headOnlyPinned = organizeHistoryRows({
      rows: headOnlyRows,
      lineage,
      pins,
      filter: 'pinned',
      groupChains: true,
      searchQuery: '',
    });
    expect(headOnlyPinned.counts.pinned).toBe(1);
    expect(
      headOnlyPinned.viewModels.filter((v) => v.visible).map((v) => v.resolvedPromptId)
    ).toEqual(['prompt_alpha_03']);
    expect(headOnlyPinned.viewModels[0]).toMatchObject({
      isChainPinned: true,
      pinTargetId: 'prompt_alpha_01',
    });
  });

  describe('Freshest Truth Wins: newer native AI Studio Updated dates override stale local timestamps', () => {
    // Thursday, Dec 31, 2026 10:41 AM local time
    const THU_NOW = new Date(2026, 11, 31, 10, 41, 0).getTime();
    const STALE_YESTERDAY_NOON = new Date(2026, 11, 30, 12, 1, 0).getTime(); // Wed, Dec 30, 12:01 PM
    const YESTERDAY_NIGHT = new Date(2026, 11, 30, 21, 54, 0).getTime(); // Wed, Dec 30, 9:54 PM
    const TODAY_MORNING = new Date(2026, 11, 31, 8, 13, 0).getTime(); // Thu, Dec 31, 8:13 AM
    const FOUR_DAYS_AGO = new Date(2026, 11, 27, 15, 0, 0).getTime(); // Sun, Dec 27, 3:00 PM

    it('keeps native "Today" row in TODAY bucket when local lastActiveAt is stale from yesterday, never rendering yesterday date, with helpful tooltip', () => {
      const parsed = parseNativeLibraryUpdatedDate({ updatedText: 'Today', now: THU_NOW });
      expect(parsed?.nativeBucket).toEqual({ key: 'today', label: 'Today' });
      expect(parsed?.nativeLowerBoundMs).toBe(new Date(2026, 11, 31, 0, 0, 0).getTime());

      const chatStats: ChatStatsMap = {
        prompt_desktop_today: makeStepStats('prompt_desktop_today', {
          lastActiveAt: TODAY_MORNING,
          turns: 5,
        }),
        prompt_mobile_continued: makeStepStats('prompt_mobile_continued', {
          lastActiveAt: STALE_YESTERDAY_NOON,
          turns: 12,
        }),
        prompt_yesterday_desktop: makeStepStats('prompt_yesterday_desktop', {
          lastActiveAt: YESTERDAY_NIGHT,
          turns: 4,
        }),
      };

      const rows: HistoryRowInput[] = [
        { index: 0, promptId: 'prompt_desktop_today', title: 'Desktop Morning Chat', updatedText: 'Today' },
        { index: 1, promptId: 'prompt_mobile_continued', title: 'Mobile Continued Chat', updatedText: 'Today' },
        { index: 2, promptId: 'prompt_yesterday_desktop', title: 'Yesterday Evening Chat', updatedText: 'Yesterday' },
      ];

      const res = organizeHistoryRows({
        rows,
        lineage: createEmptyLineageStore(),
        pins: [],
        filter: 'all',
        groupChains: true,
        searchQuery: '',
        chatStats,
        now: THU_NOW,
      });

      // Row 0: fresh local today -> exact local time in TODAY
      expect(res.viewModels[0].bucketKey).toBe('today');
      expect(res.viewModels[0].bucketHeader).toBe('Today');
      expect(res.viewModels[0].updatedDisplay?.primaryText).toBe('Today');
      expect(res.viewModels[0].updatedDisplay?.subText).toBe('8:13 AM');

      // Row 1: mobile continued today with stale yesterday desktop stats -> stays in TODAY (monotonic!),
      // renders Today + Other device (never Wed, Dec 30), and tooltip explains both
      expect(res.viewModels[1].bucketKey).toBe('today');
      expect(res.viewModels[1].bucketHeader).toBeNull();
      expect(res.viewModels[1].updatedDisplay?.primaryText).toBe('Today');
      expect(res.viewModels[1].updatedDisplay?.subText).toBe('Other device');
      expect(res.viewModels[1].updatedDisplay?.primaryText).not.toContain('Dec 30');
      expect(res.viewModels[1].updatedDisplay?.subText).not.toContain('12:01');
      expect(res.viewModels[1].updatedDisplay?.tooltip).toBe(
        'Updated today (another device/session) · Last tracked on this browser: Wed, Dec 30, 12:01 PM'
      );

      // Row 2: Yesterday starts cleanly BELOW both Today rows
      expect(res.viewModels[2].bucketKey).toBe('yesterday');
      expect(res.viewModels[2].bucketHeader).toBe('Yesterday');
      expect(res.viewModels[2].updatedDisplay?.primaryText).toBe('Wed, Dec 30');
      expect(res.viewModels[2].updatedDisplay?.subText).toBe('9:54 PM');
    });

    it('keeps native "3 hours ago" and "Just now" rows in TODAY bucket when local lastActiveAt is stale from yesterday', () => {
      const threeHoursResolved = resolveHistoryRowTimestamp({
        lastActiveAt: STALE_YESTERDAY_NOON,
        updatedText: '3 hours ago',
        now: THU_NOW,
      });
      expect(threeHoursResolved.overrodeStaleLocal).toBe(true);
      expect(resolveHistoryTimeBucket(threeHoursResolved, THU_NOW)).toEqual({
        key: 'today',
        label: 'Today',
      });
      const threeHoursDisp = formatHistoryUpdatedDisplay(threeHoursResolved, '3 hours ago', THU_NOW);
      expect(threeHoursDisp?.primaryText).toBe('Today');
      expect(threeHoursDisp?.subText).toBe('3h ago');
      expect(threeHoursDisp?.tooltip).toBe(
        'Updated today (3 hours ago, another device/session) · Last tracked on this browser: Wed, Dec 30, 12:01 PM'
      );

      const justNowResolved = resolveHistoryRowTimestamp({
        lastActiveAt: STALE_YESTERDAY_NOON,
        updatedText: 'Just now',
        now: THU_NOW,
      });
      expect(justNowResolved.overrodeStaleLocal).toBe(true);
      expect(resolveHistoryTimeBucket(justNowResolved, THU_NOW)).toEqual({
        key: 'today',
        label: 'Today',
      });
      const justNowDisp = formatHistoryUpdatedDisplay(justNowResolved, 'Just now', THU_NOW);
      expect(justNowDisp?.primaryText).toBe('Just now');
      expect(justNowDisp?.subText).toBe('Other device');
      expect(justNowDisp?.tooltip).toBe(
        'Updated today (Just now, another device/session) · Last tracked on this browser: Wed, Dec 30, 12:01 PM'
      );
    });

    it('keeps native "Yesterday" row in YESTERDAY bucket when local lastActiveAt is stale from 4 days ago', () => {
      const resolved = resolveHistoryRowTimestamp({
        lastActiveAt: FOUR_DAYS_AGO,
        updatedText: 'Yesterday',
        now: THU_NOW,
      });
      expect(resolved.overrodeStaleLocal).toBe(true);
      expect(resolveHistoryTimeBucket(resolved, THU_NOW)).toEqual({
        key: 'yesterday',
        label: 'Yesterday',
      });

      const disp = formatHistoryUpdatedDisplay(resolved, 'Yesterday', THU_NOW);
      expect(disp?.primaryText).toBe('Yesterday');
      expect(disp?.subText).toBe('Other device');
      expect(disp?.primaryText).not.toContain('Dec 27');
      expect(disp?.tooltip).toBe(
        'Updated yesterday (another device/session) · Last tracked on this browser: Sun, Dec 27, 3:00 PM'
      );
    });

    it('preserves exact local time for same-day native "Today" and explicit native "Dec 30" dates', () => {
      // Native "Today" + fresh local lastActiveAt from earlier today -> Today + 8:13 AM
      const todayResolved = resolveHistoryRowTimestamp({
        lastActiveAt: TODAY_MORNING,
        updatedText: 'Today',
        now: THU_NOW,
      });
      expect(todayResolved.overrodeStaleLocal).toBeUndefined();
      expect(todayResolved.source).toBe('chat_stats');
      const todayDisp = formatHistoryUpdatedDisplay(todayResolved, 'Today', THU_NOW);
      expect(todayDisp?.primaryText).toBe('Today');
      expect(todayDisp?.subText).toBe('8:13 AM');
      expect(resolveHistoryTimeBucket(todayResolved, THU_NOW)?.label).toBe('Today');

      // Native "Dec 30" + local lastActiveAt on Dec 30 -> Wed, Dec 30 + 9:54 PM
      const dec30Resolved = resolveHistoryRowTimestamp({
        lastActiveAt: YESTERDAY_NIGHT,
        updatedText: 'Dec 30',
        now: THU_NOW,
      });
      expect(dec30Resolved.overrodeStaleLocal).toBeUndefined();
      expect(dec30Resolved.source).toBe('chat_stats');
      const dec30Disp = formatHistoryUpdatedDisplay(dec30Resolved, 'Dec 30', THU_NOW);
      expect(dec30Disp?.primaryText).toBe('Wed, Dec 30');
      expect(dec30Disp?.subText).toBe('9:54 PM');
      expect(resolveHistoryTimeBucket(dec30Resolved, THU_NOW)?.label).toBe('Yesterday');

      // Native "Dec 30" + stale local lastActiveAt from 4 days ago -> trusts newer Dec 30 in YESTERDAY
      const staleDec30Resolved = resolveHistoryRowTimestamp({
        lastActiveAt: FOUR_DAYS_AGO,
        updatedText: 'Dec 30',
        now: THU_NOW,
      });
      expect(staleDec30Resolved.overrodeStaleLocal).toBe(true);
      expect(resolveHistoryTimeBucket(staleDec30Resolved, THU_NOW)?.label).toBe('Yesterday');
      const staleDec30Disp = formatHistoryUpdatedDisplay(staleDec30Resolved, 'Dec 30', THU_NOW);
      expect(staleDec30Disp?.primaryText).toBe('Wed, Dec 30');
      expect(staleDec30Disp?.subText).toBe('Other device');
      expect(staleDec30Disp?.tooltip).toContain('Last tracked on this browser: Sun, Dec 27, 3:00 PM');
    });

    it('keeps folded chain in TODAY when chain head (or any folded member) was updated on mobile today while local chain stats are from yesterday', () => {
      let lineage = createEmptyLineageStore();
      lineage = addLineageLink(lineage, {
        fromId: 'prompt_chain_head_old',
        toId: 'prompt_chain_head_new',
        fromTitle: 'Project Mobile Head',
        toTitle: 'Project Mobile Head Part 2',
        createdAt: STALE_YESTERDAY_NOON - 3_600_000,
      }).store;
      lineage = addLineageLink(lineage, {
        fromId: 'prompt_chain_member_old',
        toId: 'prompt_chain_member_new',
        fromTitle: 'Project Mobile Member',
        toTitle: 'Project Mobile Member Part 2',
        createdAt: STALE_YESTERDAY_NOON - 7_200_000,
      }).store;

      const chatStats: ChatStatsMap = {
        prompt_chain_head_old: makeStepStats('prompt_chain_head_old', {
          lastActiveAt: STALE_YESTERDAY_NOON - 3_600_000,
          turns: 6,
        }),
        prompt_chain_head_new: makeStepStats('prompt_chain_head_new', {
          lastActiveAt: STALE_YESTERDAY_NOON,
          turns: 8,
        }),
        prompt_chain_member_old: makeStepStats('prompt_chain_member_old', {
          lastActiveAt: FOUR_DAYS_AGO,
          turns: 5,
        }),
        prompt_chain_member_new: makeStepStats('prompt_chain_member_new', {
          lastActiveAt: STALE_YESTERDAY_NOON,
          turns: 4,
        }),
      };

      const rows: HistoryRowInput[] = [
        // Chain 1: head updated on mobile today ("3 hours ago"), folded ancestor is from yesterday
        { index: 0, promptId: 'prompt_chain_head_new', title: 'Project Mobile Head Part 2', updatedText: '3 hours ago' },
        { index: 1, promptId: 'prompt_chain_head_old', title: '[TRANSFERRED] Project Mobile Head', updatedText: 'Yesterday' },
        // Chain 2: folded member updated on mobile today ("Today"), head still shows yesterday
        { index: 2, promptId: 'prompt_chain_member_new', title: 'Project Mobile Member Part 2', updatedText: 'Yesterday' },
        { index: 3, promptId: 'prompt_chain_member_old', title: '[TRANSFERRED] Project Mobile Member', updatedText: 'Today' },
        // Row 4: genuinely yesterday
        { index: 4, promptId: 'prompt_solo_yest', title: 'Yesterday Solo Chat', updatedText: 'Yesterday' },
      ];

      const res = organizeHistoryRows({
        rows,
        lineage,
        pins: [],
        filter: 'all',
        groupChains: true,
        searchQuery: '',
        chatStats,
        now: THU_NOW,
      });

      // Chain 1 head stays in TODAY with clean native relative label & stale local tooltip
      expect(res.viewModels[0].visible).toBe(true);
      expect(res.viewModels[0].bucketKey).toBe('today');
      expect(res.viewModels[0].bucketHeader).toBe('Today');
      expect(res.viewModels[0].updatedDisplay?.primaryText).toBe('Today');
      expect(res.viewModels[0].updatedDisplay?.subText).toBe('3h ago');
      expect(res.viewModels[0].updatedDisplay?.tooltip).toBe(
        'Updated today (3 hours ago, another device/session) · Last tracked on this browser: Wed, Dec 30, 12:01 PM'
      );
      expect(res.viewModels[1].visible).toBe(false);

      // Chain 2 head also stays in TODAY because folded member's native cell is "Today"
      expect(res.viewModels[2].visible).toBe(true);
      expect(res.viewModels[2].bucketKey).toBe('today');
      expect(res.viewModels[2].bucketHeader).toBeNull();
      expect(res.viewModels[2].updatedDisplay?.primaryText).toBe('Today');
      expect(res.viewModels[2].updatedDisplay?.subText).toBe('Other device');
      expect(res.viewModels[2].updatedDisplay?.tooltip).toBe(
        'Updated today (another device/session) · Last tracked on this browser: Wed, Dec 30, 12:01 PM'
      );
      expect(res.viewModels[3].visible).toBe(false);

      // Row 4 cleanly starts Yesterday bucket below both folded chains
      expect(res.viewModels[4].bucketKey).toBe('yesterday');
      expect(res.viewModels[4].bucketHeader).toBe('Yesterday');
    });
  });
});
