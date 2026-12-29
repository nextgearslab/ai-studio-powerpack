import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import type { ShadowUiHost, UsageTurnRecordedEvent } from '../../src/core/types';
import {
  DEFAULT_IDLE_CAP_MS,
  MAX_CHAT_STATS_ENTRIES,
  backfillStatsFromUsageHistory,
  computeChainTelemetryRollup,
  formatBriefTokensEstimate,
  formatCompactTokens,
  formatDuration,
  formatShortModel,
  formatUsdCost,
  mergeChatTelemetryStats,
  pruneChatStatsMap,
  recordActiveHeartbeat,
  recordChatVisit,
  recordTurnTelemetry,
  stampTransferredStats,
  type ChatStatsMap,
  type UsageHistoryTurnLike,
} from '../../src/plugins/handoff-workflow/chat-stats';
import { plugin as usageMeterPlugin } from '../../src/plugins/usage-meter';
import type { UsageMeterState } from '../../src/plugins/usage-meter/types';

function createMemoryBackend(): StorageBackend {
  const store = new Map<string, unknown>();
  const listeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
  >();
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
}

describe('handoff-workflow chat-stats pure telemetry engine', () => {
  const BASE_TS = 1_750_000_000_000;
  const MIN = 60_000;
  const HR = 60 * MIN;

  it('recordChatVisit initializes brand-new stats, updates peaks/models, and never bumps lastActiveAt on read-only visits', () => {
    let stats = recordChatVisit(undefined, {
      promptId: 'prompt_alpha_01',
      now: BASE_TS,
      model: 'gemini-neon',
      headerTokens: 12_500,
      domTurnCount: 3,
    });

    expect(stats.promptId).toBe('prompt_alpha_01');
    expect(stats.firstSeenAt).toBe(BASE_TS);
    expect(stats.lastActiveAt).toBe(BASE_TS);
    expect(stats.activeDurationMs).toBe(0);
    expect(stats.turns).toBe(3);
    expect(stats.peakContextTokens).toBe(12_500);
    expect(stats.modelsUsed).toEqual(['gemini-4-neon']);

    // Re-visiting an existing chat with higher peaks/turns updates metrics without bumping lastActiveAt or activeDurationMs
    stats = recordChatVisit(stats, {
      promptId: 'prompt_alpha_01',
      now: BASE_TS + 4 * MIN,
      model: 'gemini-2.5-pro',
      headerTokens: 28_000,
      domTurnCount: 5,
    });
    expect(stats.activeDurationMs).toBe(0);
    expect(stats.lastActiveAt).toBe(BASE_TS);
    expect(stats.peakContextTokens).toBe(28_000);
    expect(stats.turns).toBe(5);
    expect(stats.modelsUsed).toEqual(['gemini-4-neon', 'gemini-2.5-pro']);

    // Read-only peek 8 hours later with lower/same values is a pure no-op (same reference, no lastActiveAt bump)
    const afterPeek = recordChatVisit(stats, {
      promptId: 'prompt_alpha_01',
      now: BASE_TS + 4 * MIN + 8 * HR,
      headerTokens: 18_000, // Lower than peak; peak stays 28_000
      domTurnCount: 4, // Lower than recorded; turns stay 5
    });
    expect(afterPeek).toBe(stats);
    expect(afterPeek.activeDurationMs).toBe(0);
    expect(afterPeek.peakContextTokens).toBe(28_000);
    expect(afterPeek.turns).toBe(5);
    expect(afterPeek.lastActiveAt).toBe(BASE_TS);

    // Real turn activity DOES advance lastActiveAt; subsequent peeks on transferred chats still preserve it
    const afterTurn = recordTurnTelemetry(afterPeek, {
      promptId: 'prompt_alpha_01',
      model: 'gemini-4-neon',
      inputTokens: 32_000,
      outputTokens: 2_000,
      thinkingTokens: 500,
      status: 'ok',
      timestamp: BASE_TS + 10 * MIN,
      estimatedCostUsd: 0.12,
    });
    expect(afterTurn.lastActiveAt).toBe(BASE_TS + 10 * MIN);

    const transferred = stampTransferredStats(afterTurn, 'prompt_alpha_01', BASE_TS + 12 * MIN);
    expect(transferred.lastActiveAt).toBe(BASE_TS + 12 * MIN);
    expect(transferred.transferredAt).toBe(BASE_TS + 12 * MIN);

    const peekTransferred = recordChatVisit(transferred, {
      promptId: 'prompt_alpha_01',
      now: BASE_TS + 48 * HR,
      model: 'gemini-4-helium',
      headerTokens: 40_000,
      domTurnCount: 8,
    });
    expect(peekTransferred.lastActiveAt).toBe(BASE_TS + 12 * MIN);
    expect(peekTransferred.transferredAt).toBe(BASE_TS + 12 * MIN);
    expect(peekTransferred.activeDurationMs).toBe(transferred.activeDurationMs);
    expect(peekTransferred.peakContextTokens).toBe(40_000);
    expect(peekTransferred.turns).toBe(8);
    expect(peekTransferred.modelsUsed).toContain('gemini-4-helium');
  });

  it('recordTurnTelemetry tracks tokens, costs, models, canceled/safety turns, and ignores rate_limited', () => {
    let stats = recordTurnTelemetry(undefined, {
      promptId: 'prompt_alpha_01',
      model: 'gemini-4-neon',
      inputTokens: 10_000,
      outputTokens: 2_000,
      thinkingTokens: 3_000,
      totalTokens: 15_000,
      status: 'ok',
      timestamp: BASE_TS,
      estimatedCostUsd: 0.105,
    });

    stats = recordTurnTelemetry(stats, {
      promptId: 'prompt_alpha_01',
      model: 'gemini-4-helium',
      inputTokens: 45_000,
      outputTokens: 1_000,
      thinkingTokens: 500,
      status: 'canceled',
      timestamp: BASE_TS + 3 * MIN,
      estimatedCostUsd: 0.08,
    });

    stats = recordTurnTelemetry(stats, {
      promptId: 'prompt_alpha_01',
      model: 'gemini-4-helium',
      inputTokens: 50_000,
      outputTokens: 0,
      thinkingTokens: 0,
      status: 'safety_block',
      timestamp: BASE_TS + 6 * MIN,
      estimatedCostUsd: 0.075,
    });

    // Rate-limited turn does NOT inflate completed turn count or tokens
    stats = recordTurnTelemetry(stats, {
      promptId: 'prompt_alpha_01',
      model: 'gemini-4-neon',
      inputTokens: 60_000,
      outputTokens: 0,
      thinkingTokens: 0,
      status: 'rate_limited',
      timestamp: BASE_TS + 7 * MIN,
      estimatedCostUsd: 0.18,
    });

    expect(stats.turns).toBe(3);
    expect(stats.canceledTurns).toBe(1);
    expect(stats.safetyTurns).toBe(1);
    expect(stats.peakContextTokens).toBe(50_000);
    expect(stats.totalInputTokens).toBe(105_000);
    expect(stats.totalOutputTokens).toBe(3_000);
    expect(stats.totalThinkingTokens).toBe(3_500);
    expect(stats.totalTokens).toBe(111_500);
    expect(stats.estimatedCostUsd).toBeCloseTo(0.26, 5);
    expect(stats.modelsUsed).toEqual(['gemini-4-neon', 'gemini-4-helium']);
    expect(stats.activeDurationMs).toBe(7 * MIN);
  });

  it('recordActiveHeartbeat caps overnight 8h gaps cleanly and resumes accumulating afterwards', () => {
    let stats = recordChatVisit(undefined, {
      promptId: 'prompt_alpha_01',
      now: BASE_TS,
    });
    // 9m 59s <= 10m cap -> counted
    stats = recordActiveHeartbeat(stats, BASE_TS + DEFAULT_IDLE_CAP_MS - 1000);
    expect(stats.activeDurationMs).toBe(DEFAULT_IDLE_CAP_MS - 1000);

    // 8-hour overnight gap -> NOT counted
    const morning = stats.lastActiveAt + 8 * HR;
    stats = recordActiveHeartbeat(stats, morning);
    expect(stats.activeDurationMs).toBe(DEFAULT_IDLE_CAP_MS - 1000);
    expect(stats.lastActiveAt).toBe(morning);

    // 5 minutes of morning work -> counted
    stats = recordActiveHeartbeat(stats, morning + 5 * MIN);
    expect(stats.activeDurationMs).toBe(DEFAULT_IDLE_CAP_MS - 1000 + 5 * MIN);
  });

  it('computeChainTelemetryRollup aggregates across chain steps and merges node.stats + live stats without double-counting', () => {
    const step1Snapshot = stampTransferredStats(
      recordTurnTelemetry(
        recordTurnTelemetry(undefined, {
          promptId: 'prompt_alpha_01',
          model: 'gemini-4-neon',
          inputTokens: 40_000,
          outputTokens: 5_000,
          thinkingTokens: 5_000,
          status: 'ok',
          timestamp: BASE_TS,
          estimatedCostUsd: 0.27,
        }),
        {
          promptId: 'prompt_alpha_01',
          model: 'gemini-4-neon',
          inputTokens: 80_000,
          outputTokens: 8_000,
          thinkingTokens: 2_000,
          status: 'ok',
          timestamp: BASE_TS + 5 * MIN,
          estimatedCostUsd: 0.39,
        }
      ),
      'prompt_alpha_01',
      BASE_TS + 10 * MIN
    );

    const step2Live = recordTurnTelemetry(undefined, {
      promptId: 'prompt_alpha_02',
      model: 'gemini-4-helium',
      inputTokens: 128_400,
      outputTokens: 12_000,
      thinkingTokens: 4_000,
      status: 'ok',
      timestamp: BASE_TS + 2 * HR,
      estimatedCostUsd: 0.31,
    });

    // Live map ALSO contains step1Snapshot -> must NOT double-count step 1!
    const statsMap: ChatStatsMap = {
      prompt_alpha_01: step1Snapshot,
      prompt_alpha_02: step2Live,
    };

    const rollup = computeChainTelemetryRollup(
      [
        { id: 'prompt_alpha_01', stats: step1Snapshot },
        { id: 'prompt_alpha_02' },
        { id: 'prompt_alpha_03' }, // Legacy untracked step
      ],
      statsMap
    );

    expect(rollup.hasAnyStats).toBe(true);
    expect(rollup.chatCount).toBe(3);
    expect(rollup.trackedChatCount).toBe(2);
    expect(rollup.totalTurns).toBe(3);
    expect(rollup.peakContextTokens).toBe(128_400);
    expect(rollup.maxContextTokens).toBe(128_400);
    expect(rollup.totalContextTokens).toBe(80_000 + 128_400);
    expect(rollup.totalInputTokens).toBe(40_000 + 80_000 + 128_400);
    expect(rollup.totalOutputTokens).toBe(5_000 + 8_000 + 12_000);
    expect(rollup.totalThinkingTokens).toBe(5_000 + 2_000 + 4_000);
    expect(rollup.totalTokens).toBe(50_000 + 90_000 + 144_400);
    expect(rollup.estimatedCostUsd).toBeCloseTo(0.97, 4);
    expect(rollup.totalActiveMs).toBe(10 * MIN);
    expect(rollup.spanMs).toBe(2 * HR);
    expect(rollup.modelsUsed).toEqual(['gemini-4-neon', 'gemini-4-helium']);

    // Merge helper preserves both sources without summing
    const merged = mergeChatTelemetryStats(step1Snapshot, step1Snapshot);
    expect(merged?.turns).toBe(2);
    expect(merged?.totalTokens).toBe(140_000);
  });

  it('backfillStatsFromUsageHistory enriches chats from usage-meter turns idempotently with zero double-counting', () => {
    const historyTurns: UsageHistoryTurnLike[] = [
      {
        id: 't1',
        ts: BASE_TS,
        model: 'gemini-4-neon',
        chatId: 'prompt_alpha_01',
        inTok: 20_000,
        outTok: 3_000,
        thinkTok: 2_000,
        status: 'ok',
      },
      {
        id: 't2',
        ts: BASE_TS + 4 * MIN,
        model: 'gemini-4-neon',
        chatId: 'prompt_alpha_01',
        promptId: 'prompt_alpha_01',
        inTok: 35_000,
        outTok: 4_000,
        thinkTok: 1_000,
        status: 'ok',
      },
      {
        id: 't3',
        ts: BASE_TS + 6 * MIN,
        model: 'gemini-4-neon',
        chatId: 'new_chat', // Non-persistent -> skipped
        inTok: 5_000,
        outTok: 1_000,
        thinkTok: 0,
        status: 'ok',
      },
    ];

    // Existing stats already recorded 1 turn live for prompt_alpha_01
    const existing: ChatStatsMap = {
      prompt_alpha_01: recordTurnTelemetry(undefined, {
        promptId: 'prompt_alpha_01',
        model: 'gemini-4-neon',
        inputTokens: 20_000,
        outputTokens: 3_000,
        thinkingTokens: 2_000,
        status: 'ok',
        timestamp: BASE_TS,
        estimatedCostUsd: 0.135,
      }),
    };

    const firstPass = backfillStatsFromUsageHistory(historyTurns, existing);
    expect(firstPass['new_chat']).toBeUndefined();
    expect(firstPass['prompt_alpha_01'].turns).toBe(2);
    expect(firstPass['prompt_alpha_01'].peakContextTokens).toBe(35_000);
    expect(firstPass['prompt_alpha_01'].totalTokens).toBe(65_000);
    expect(firstPass['prompt_alpha_01'].activeDurationMs).toBe(4 * MIN);
    expect(firstPass['prompt_alpha_01'].estimatedCostUsd).toBeGreaterThan(0);

    // Running backfill again produces the EXACT same numbers (zero double-counting!)
    const secondPass = backfillStatsFromUsageHistory(historyTurns, firstPass);
    expect(secondPass['prompt_alpha_01']).toEqual(firstPass['prompt_alpha_01']);
  });

  it('prunes chatStats map cleanly at the 500-chat ring cap keeping most recently active chats', () => {
    const map: ChatStatsMap = {};
    for (let i = 0; i < MAX_CHAT_STATS_ENTRIES + 45; i++) {
      const pid = `prompt_alpha_${String(i).padStart(4, '0')}`;
      map[pid] = recordChatVisit(undefined, {
        promptId: pid,
        now: BASE_TS + i * 1000,
      });
    }

    const pruned = pruneChatStatsMap(map);
    const keys = Object.keys(pruned);
    expect(keys).toHaveLength(MAX_CHAT_STATS_ENTRIES);
    // Oldest 45 evicted, newest retained
    expect(pruned['prompt_alpha_0000']).toBeUndefined();
    expect(pruned['prompt_alpha_0044']).toBeUndefined();
    expect(pruned['prompt_alpha_0045']).toBeDefined();
    expect(pruned[`prompt_alpha_${String(MAX_CHAT_STATS_ENTRIES + 44).padStart(4, '0')}`]).toBeDefined();
  });

  it('formats tokens, brief estimates, durations, model slugs, and USD costs accurately', () => {
    expect(formatCompactTokens(0)).toBe('0');
    expect(formatCompactTokens(940)).toBe('940');
    expect(formatCompactTokens(128_400)).toBe('128.4K');
    expect(formatCompactTokens(1_820_000)).toBe('1.82M');

    expect(formatBriefTokensEstimate(27_700)).toBe('~6.9K tok brief');
    expect(formatBriefTokensEstimate(1_600)).toBe('~400 tok brief');
    expect(formatBriefTokensEstimate(0)).toBe('');

    expect(formatDuration(20_000)).toBe('<1m');
    expect(formatDuration(42 * MIN)).toBe('42m');
    expect(formatDuration(2 * HR + 15 * MIN)).toBe('2h 15m');
    expect(formatDuration(3 * 24 * HR + 4 * HR)).toBe('3d 4h');

    expect(formatShortModel('gemini-4-neon')).toBe('neon');
    expect(formatShortModel('gemini-4-helium')).toBe('helium');
    expect(formatShortModel('gemini-2.5-pro')).toBe('2.5-pro');
    expect(formatShortModel('gemini-2.5-pro-preview-05-06')).toBe('2.5-pro');
    expect(formatShortModel('models/gemini-2.5-flash-lite')).toBe('2.5-flash-lite');

    expect(formatUsdCost(0)).toBeNull();
    expect(formatUsdCost(0.002)).toBe('~<$0.01');
    expect(formatUsdCost(2.1)).toBe('~$2.10');
  });
});

describe('usage-meter turn telemetry event & promptId capture', () => {
  it('stores promptId on TurnRecord and emits usage:turn-recorded on finalized turns', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const emitted: UsageTurnRecordedEvent[] = [];
    bus.on('usage:turn-recorded', (ev) => emitted.push(ev));

    const ui: ShadowUiHost = {
      toast: vi.fn(),
      mountFloatingPanel: vi.fn(),
      unmountFloatingPanel: vi.fn(),
      registerToolbarButton: vi.fn(),
      unregisterToolbarButton: vi.fn(),
      registerQuickAction: vi.fn(),
      unregisterQuickAction: vi.fn(),
      setPillBadge: vi.fn(),
      mountDialog: vi.fn(),
      unmountDialog: vi.fn(),
      addStyleSheet: vi.fn(),
      removeStyleSheet: vi.fn(),
      openSettingsDrawer: vi.fn(),
      closeSettingsDrawer: vi.fn(),
      resetLauncherPosition: vi.fn(async () => {}),
      isOwnNode: () => false,
    };

    window.history.replaceState({}, '', '/prompts/prompt_alpha_01');
    const manager = new PluginManager({
      bus,
      bridge: { setFlag: vi.fn(), setFlags: vi.fn(), requestStats: vi.fn() },
      storage,
      ui,
      adapter: {
        selectors: {
          getCurrentChatId: () => 'prompt_alpha_01',
          getPromptIdFromLocation: () => 'prompt_alpha_01',
          getCurrentChatTitle: () => 'Project Alpha',
          getUrlModel: () => 'gemini-4-neon',
          readModelForMeter: () => 'gemini-4-neon',
          detectPlanFromDom: () => 'PRO',
          readTokenCountFromDom: () => 25_000,
          findLockoutAlertSignals: () => [],
          watchStopGeneration: () => () => {},
          isPromptTextarea: () => false,
          isSubmitTriggerClick: () => false,
          isStreamingContentMutation: () => false,
          isLockoutRelatedMutation: () => false,
        } as never,
        actions: {} as never,
      },
    });

    manager.register(usageMeterPlugin);
    await manager.boot();

    try {
      bus.emit('net:rpc-complete', {
        kind: 'generate',
        url: 'https://aistudio.google.com/v1/GenerateContent',
        reqBodyText: JSON.stringify({ model: 'models/gemini-4-neon' }),
        status: 200,
        resText: JSON.stringify({
          usageMetadata: {
            promptTokenCount: 24_000,
            candidatesTokenCount: 2_500,
            thoughtsTokenCount: 1_500,
          },
        }),
        preDomTokens: 24_000,
        preModel: 'gemini-4-neon',
        chatId: 'prompt_alpha_01',
        chatTitle: 'Project Alpha',
        transport: 'fetch',
      });

      await new Promise((r) => setTimeout(r, 30));

      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({
        promptId: 'prompt_alpha_01',
        model: 'gemini-4-neon',
        inputTokens: 24_000,
        outputTokens: 2_500,
        thinkingTokens: 1_500,
        totalTokens: 28_000,
        status: 'ok',
      });
      expect(emitted[0].estimatedCostUsd).toBeGreaterThan(0);

      const scoped = storage.createScoped('usage-meter', {});
      const state = await scoped.getData<UsageMeterState | null>('state', null);
      expect(state?.turns).toHaveLength(1);
      expect(state?.turns[0].promptId).toBe('prompt_alpha_01');
    } finally {
      await manager.disposeAll();
      storage.dispose();
    }
  });
});
