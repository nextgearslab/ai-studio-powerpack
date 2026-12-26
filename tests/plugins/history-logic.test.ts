import { describe, expect, it } from 'vitest';
import type { ChatStatsMap, ChatTelemetryStats } from '../../src/plugins/handoff-workflow/chat-stats';
import {
  buildHistoryChainPopoverModel,
  formatFlatChainPillLabel,
  formatGroupedChainPillLabel,
  formatHistoryStepTitle,
  isTransferredTitle,
  organizeHistoryRows,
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
      '145.5K max size',
      '620.0K quota',
      'Active 1h 15m',
      '~$1.60',
    ]);
    expect(model!.summaryChips[0].tooltip).toContain('context window');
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
      relativeTime: '4h ago',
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
      relativeTime: '3h ago',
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
      relativeTime: '15m ago',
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
