import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aistudioAdapter } from '../../src/adapters/aistudio';
import {
  findLockoutAlertElement,
  findLockoutAlertElements,
} from '../../src/adapters/aistudio/selectors';
import { EventBus } from '../../src/core/event-bus';
import { HealthMonitor } from '../../src/core/health';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import {
  STORAGE_KEYS,
  type MainBridgeClient,
  type ShadowUiHost,
} from '../../src/core/types';
import { plugin as usageMeterPlugin } from '../../src/plugins/usage-meter';
import {
  RESUMED_AFTER_QUOTA_TOOLTIP,
  canonicalizeMeterStateAliases,
  computeAnalytics,
  computeModelMeterDisplay,
  computeModelQuotaState,
  formatResumedCardSubtitle,
  formatResumedHudSubtitle,
  recomputeLearnedCapsFromLockouts,
  resolveCapForModel,
  upsertSameDayLockout,
} from '../../src/plugins/usage-meter/analytics';
import {
  buildStateJsonBackup,
  buildTurnsCsv,
} from '../../src/plugins/usage-meter/exporter';
import {
  NO_CHAT_LINK_LABEL,
  buildTurnInspectorViewModel,
  countTodayTurnsInSameChat,
  resolveChatMetadataFromSources,
} from '../../src/plugins/usage-meter/turn-inspector';
import { UsageMeterDashboard } from '../../src/plugins/usage-meter/dashboard';
import {
  extractModelFromRequest,
  extractModelFromResponse,
  extractUsageAndContentFromResponse,
  parseDrivePromptJson,
} from '../../src/plugins/usage-meter/parsers';
import {
  CORE_PRICING_MODELS,
  MODEL_PRICING_NOTES,
  computeCosts,
  createEmptyMeterState,
  getDefaultModelPricing,
  getModelPricing,
  parseAndValidateMeterState,
  parseAndValidatePricingJson,
  serializePricingMapToJson,
} from '../../src/plugins/usage-meter/pricing';
import { USAGE_METER_CSS } from '../../src/plugins/usage-meter/styles';
import { getPacificParts, getResetCountdown } from '../../src/plugins/usage-meter/timezone';
import type { UsageMeterState } from '../../src/plugins/usage-meter/types';

describe('Usage Meter parsers & analytics', () => {
  it('parses standard Gemini usageMetadata JSON with thoughts and toolUse tokens', () => {
    const raw = `)]}'\n${JSON.stringify({
      usageMetadata: {
        promptTokenCount: 1000,
        toolUsePromptTokenCount: 200,
        candidatesTokenCount: 300,
        thoughtsTokenCount: 500,
        totalTokenCount: 2000,
      },
    })}`;
    const parsed = extractUsageAndContentFromResponse(raw);
    expect(parsed.source).toBe('usage_metadata');
    expect(parsed.inTok).toBe(1200);
    expect(parsed.outTok).toBe(300);
    expect(parsed.thinkTok).toBe(500);
  });

  it('parses MakerSuite modality-verified protobuf-JSON usage tuples and daily limit errors', () => {
    // [prompt, candidates, total, null, [[1, prompt]], null, null, null, null, thoughts]
    const tuplePayload = JSON.stringify([[[null, 'hello world']], [4000, 500, 5500, null, [[1, 4000]], null, null, null, null, 1000]]);
    const parsed = extractUsageAndContentFromResponse(tuplePayload);
    expect(parsed.source).toBe('usage_metadata');
    expect(parsed.inTok).toBe(4000);
    expect(parsed.outTok).toBe(500);
    expect(parsed.thinkTok).toBe(1000);

    const limitErr = extractUsageAndContentFromResponse(
      JSON.stringify({ error: { message: 'You have reached your daily limit of tokens' } })
    );
    expect(limitErr.dailyLimitHit).toBe(true);
    expect(limitErr.rateLimitHit).toBe(true);
  });

  it('parses Drive prompt JSON files into per-turn records with running context', () => {
    const sample = JSON.stringify({
      runSettings: { model: 'models/gemini-2.5-pro' },
      systemInstruction: { text: '12345678' }, // 2 tokens
      chunkedPrompt: {
        chunks: [
          { role: 'user', tokenCount: 100, createTime: '2026-12-20T20:00:00Z' },
          { role: 'model', tokenCount: 40, isThought: true, createTime: '2026-12-20T20:00:05Z' },
          { role: 'model', tokenCount: 60, isThought: false, createTime: '2026-12-20T20:00:06Z' },
          { role: 'user', tokenCount: 50, createTime: '2026-12-20T20:01:00Z' },
          { role: 'model', tokenCount: 30, isThought: false, createTime: '2026-12-20T20:01:05Z' },
        ],
      },
    });

    const turns = parseDrivePromptJson('test.json', sample, Date.now(), 'fixed_pst');
    expect(turns).toHaveLength(2);
    expect(turns[0]).toMatchObject({ model: 'gemini-2.5-pro', inTok: 102, outTok: 60, thinkTok: 40 });
    expect(turns[1]).toMatchObject({ model: 'gemini-2.5-pro', inTok: 212, outTok: 30, thinkTok: 0 });
  });

  it('computes weekday/weekend median learned caps and respects Custom > Learned > Baseline precedence', () => {
    const state = createEmptyMeterState();
    state.settings.plan = 'PRO';
    state.lockouts = [
      {
        id: 'lo1',
        ts: 1,
        pstDay: '2026-12-16',
        dayOfWeek: 'Wed',
        isWeekend: false,
        plan: 'PRO',
        model: 'gemini-2.5-pro',
        chats: 2,
        turns: 10,
        safetyBlocks: 0,
        crashes: 0,
        inTok: 8_000_000,
        outTok: 500_000,
        thinkTok: 500_000,
        rawTok: 9_000_000,
        w5Tok: 13_000_000,
        attemptedInTok: 0,
        triggerSource: 'manual',
        reasonText: '',
        ignored: false,
      },
      {
        id: 'lo2',
        ts: 2,
        pstDay: '2026-12-17',
        dayOfWeek: 'Thu',
        isWeekend: false,
        plan: 'PRO',
        model: 'gemini-2.5-pro',
        chats: 2,
        turns: 12,
        safetyBlocks: 0,
        crashes: 0,
        inTok: 10_000_000,
        outTok: 500_000,
        thinkTok: 500_000,
        rawTok: 11_000_000,
        w5Tok: 15_000_000,
        attemptedInTok: 0,
        triggerSource: 'manual',
        reasonText: '',
        ignored: false,
      },
    ];

    recomputeLearnedCapsFromLockouts(state);
    const wkdayCap = resolveCapForModel(state, 'PRO', 'gemini-2.5-pro', false);
    expect(wkdayCap.raw).toBe(10_000_000);
    expect(wkdayCap.source).toContain('Learned (Wkday');

    // Weekend falls back to learned weekday cap when no weekend lockout exists
    const wkendCap = resolveCapForModel(state, 'PRO', 'gemini-2.5-pro', true);
    expect(wkendCap.raw).toBe(10_000_000);
    expect(wkendCap.source).toContain('fallback');

    // Custom cap overrides learned cap
    state.customCaps['PRO::gemini-2.5-pro'] = { raw: 14_000_000, weighted: 17_000_000 };
    const customCap = resolveCapForModel(state, 'PRO', 'gemini-2.5-pro', false);
    expect(customCap.raw).toBe(14_000_000);
    expect(customCap.source).toBe('Custom');

    // Analytics & Pacific timezone check
    const fixedDate = new Date('2026-12-21T16:30:00Z'); // 08:30 PST -> 15h 30m left
    const pst = getPacificParts(fixedDate, 'fixed_pst');
    expect(pst.dayStr).toBe('2026-12-21');
    expect(pst.hour).toBe(8);
    const reset = getResetCountdown('fixed_pst', fixedDate);
    expect(reset.text).toBe('15h 30m');

    const an = computeAnalytics(state, fixedDate);
    expect(an.today).toBe('2026-12-21');
  });
});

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

function createMockUi(): ShadowUiHost & {
  mountedPanels: Map<string, HTMLElement>;
  mountedDialogs: Map<string, HTMLDialogElement>;
} {
  const mountedPanels = new Map<string, HTMLElement>();
  const mountedDialogs = new Map<string, HTMLDialogElement>();
  return {
    mountedPanels,
    mountedDialogs,
    toast: vi.fn(),
    mountFloatingPanel: vi.fn((id: string, el: HTMLElement) => {
      mountedPanels.set(id, el);
    }),
    unmountFloatingPanel: vi.fn((id: string) => {
      mountedPanels.delete(id);
    }),
    registerToolbarButton: vi.fn(),
    unregisterToolbarButton: vi.fn(),
    registerQuickAction: vi.fn(),
    unregisterQuickAction: vi.fn(),
    setPillBadge: vi.fn(),
    mountDialog: vi.fn((id: string, el: HTMLDialogElement) => {
      mountedDialogs.set(id, el);
    }),
    unmountDialog: vi.fn((id: string) => {
      mountedDialogs.delete(id);
    }),
    addStyleSheet: vi.fn(),
    removeStyleSheet: vi.fn(),
    openSettingsDrawer: vi.fn(),
    closeSettingsDrawer: vi.fn(),
    resetLauncherPosition: vi.fn(async () => {}),
    isOwnNode: () => false,
  };
}

const DAILY_LIMIT_BANNER_TEXT =
  "You've reached your Google AI Pro daily limit for this model (resets in 4h 12m)";

function mountModelSelector(modelId: string): HTMLElement {
  const existing = document.querySelector('ms-model-selector');
  if (existing) existing.remove();
  const sel = document.createElement('ms-model-selector');
  sel.textContent = modelId;
  document.body.appendChild(sel);
  return sel;
}

function mountRunButton(): HTMLButtonElement {
  const existing = document.querySelector('ms-run-button');
  if (existing) existing.remove();
  const wrap = document.createElement('ms-run-button');
  const btn = document.createElement('button');
  btn.textContent = 'Run';
  wrap.appendChild(btn);
  document.body.appendChild(wrap);
  return btn;
}

function mountLockoutBanner(text = DAILY_LIMIT_BANNER_TEXT): HTMLElement {
  const banner = document.createElement('div');
  banner.setAttribute('role', 'alert');
  banner.textContent = text;
  document.body.appendChild(banner);
  return banner;
}

async function flushMutationsAndTimers(ms = 450): Promise<void> {
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(ms);
  await Promise.resolve();
}

describe('Usage Meter lockout stale-banner guard', () => {
  let manager: PluginManager | null = null;
  let storage: StorageManager;
  let bus: EventBus;
  let ui: ShadowUiHost;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.textContent = '';
    storage = new StorageManager(createMemoryBackend());
    bus = new EventBus();
    ui = createMockUi();
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('usage-meter', false);
      manager = null;
    }
    document.body.textContent = '';
    vi.useRealTimers();
  });

  async function bootUsageMeter(): Promise<void> {
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({
      bus,
      bridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });
    manager.register(usageMeterPlugin);
    await manager.boot();
  }

  async function readMeterState(): Promise<UsageMeterState> {
    return await storage.get<UsageMeterState>(
      STORAGE_KEYS.dataKey('usage-meter', 'state'),
      createEmptyMeterState()
    );
  }

  it('returns the actual innermost lockout banner Element for Google AI Pro daily limit text', () => {
    const wrapper = document.createElement('ms-error-banner');
    const inner = document.createElement('div');
    inner.setAttribute('role', 'alert');
    inner.textContent = DAILY_LIMIT_BANNER_TEXT;
    wrapper.appendChild(inner);
    document.body.appendChild(wrapper);

    expect(findLockoutAlertElements()).toEqual([inner]);
    expect(findLockoutAlertElement()).toBe(inner);
  });

  it('does NOT log a fake lockout for Model B when Model A stale banner remains in DOM after switching', async () => {
    const modelSel = mountModelSelector('gemini-3-neon');
    const runBtn = mountRunButton();

    await bootUsageMeter();

    // User attempts generation on Model A (gemini-3-neon)
    runBtn.click();
    const staleBanner = mountLockoutBanner();
    await flushMutationsAndTimers();

    let state = await readMeterState();
    expect(state.lockouts).toHaveLength(1);
    expect(state.lockouts[0]).toMatchObject({
      model: 'gemini-3-neon',
      triggerSource: 'dom_lockout_modal',
    });

    // Switch model selector to Model B (gemini-helium) while leaving Model A's banner in the DOM
    modelSel.textContent = 'gemini-helium';
    bus.emit('config:model-changed', { model: 'gemini-helium' });

    // Trigger another DOM mutation while the stale banner is still present
    const unrelated = document.createElement('span');
    unrelated.textContent = 'UI updated';
    document.body.appendChild(unrelated);
    await flushMutationsAndTimers();

    state = await readMeterState();
    expect(state.lockouts).toHaveLength(1);
    expect(state.lockouts[0].model).toBe('gemini-3-neon');

    // Even if user runs a prompt on Model B with the stale banner still in the DOM, no lockout is logged for Model B
    runBtn.click();
    await flushMutationsAndTimers();

    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:streamGenerateContent',
      reqBodyText: '',
      status: 200,
      resText: JSON.stringify({
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 50,
          totalTokenCount: 150,
        },
      }),
      preDomTokens: 100,
      preModel: 'gemini-helium',
      chatId: 'session:/',
      chatTitle: 'session:/',
      transport: 'fetch',
    });
    await flushMutationsAndTimers();

    expect(document.body.contains(staleBanner)).toBe(true);
    state = await readMeterState();
    expect(state.lockouts).toHaveLength(1);
    expect(state.lockouts.some((l) => l.model === 'gemini-helium')).toBe(false);
    expect(state.turns).toHaveLength(1);
    expect(state.turns[0].model).toBe('gemini-helium');
  });

  it('ignores pre-existing lockout banners on page load and banners without an active generation attempt', async () => {
    const modelSel = mountModelSelector('gemini-3-neon');
    const runBtn = mountRunButton();
    mountLockoutBanner();

    await bootUsageMeter();
    await flushMutationsAndTimers();

    // Even after clicking Run, the pre-existing banner marked stale on page load must not trigger
    runBtn.click();
    await flushMutationsAndTimers();

    let state = await readMeterState();
    expect(state.lockouts).toHaveLength(0);

    // Switch THIS tab's model and insert a brand-new banner node without attempting generation
    modelSel.textContent = 'gemini-helium';
    bus.emit('config:model-changed', { model: 'gemini-helium' });
    mountLockoutBanner();
    await flushMutationsAndTimers();

    state = await readMeterState();
    expect(state.lockouts).toHaveLength(0);
  });

  it('prefers network 429/quota failure with request model ID over DOM banner text', async () => {
    mountModelSelector('gemini-3-helium');
    const runBtn = mountRunButton();

    await bootUsageMeter();
    runBtn.click();

    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3-neon:streamGenerateContent',
      reqBodyText: '',
      status: 429,
      resText: JSON.stringify({ error: { message: DAILY_LIMIT_BANNER_TEXT } }),
      preDomTokens: 500,
      preModel: 'gemini-3-neon',
      chatId: 'session:/',
      chatTitle: 'session:/',
      transport: 'fetch',
    });
    await flushMutationsAndTimers();

    // Banner appears right after the 429 while DOM shows gemini-3-helium
    mountLockoutBanner();
    await flushMutationsAndTimers();

    const state = await readMeterState();
    expect(state.lockouts).toHaveLength(1);
    expect(state.lockouts[0]).toMatchObject({
      model: 'gemini-3-neon',
      triggerSource: 'rpc_daily_limit',
    });
  });
});

describe('Usage Meter multi-tab model isolation', () => {
  let manager: PluginManager | null = null;
  let storage: StorageManager;
  let bus: EventBus;
  let ui: ShadowUiHost & { mountedPanels: Map<string, HTMLElement> };

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.textContent = '';
    storage = new StorageManager(createMemoryBackend());
    bus = new EventBus();
    ui = createMockUi();
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('usage-meter', false);
      manager = null;
    }
    document.body.textContent = '';
    vi.useRealTimers();
  });

  async function bootUsageMeter(): Promise<void> {
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({
      bus,
      bridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });
    manager.register(usageMeterPlugin);
    await manager.boot();
  }

  function getHudText(): string {
    return ui.mountedPanels.get('usage-meter:hud')?.textContent || '';
  }

  it('does NOT overwrite this tab displayed model on cross-tab storage updates with different activeModel/lastModel or turns', async () => {
    const modelSel = mountModelSelector('gemini-4-hydrogen');
    await bootUsageMeter();
    await flushMutationsAndTimers();

    expect(getHudText()).toContain('gemini-4-hydrogen');
    expect(getHudText()).toContain('0 turns');

    // Simulate Tab B writing turns, lockouts, and extra activeModel/lastModel/selectedModel fields
    const now = Date.now();
    const today = getPacificParts(now, 'pacific').dayStr;
    const crossTabState = {
      ...createEmptyMeterState(),
      activeModel: 'gemini-helium',
      lastModel: 'gemini-helium',
      selectedModel: 'gemini-helium',
      settings: {
        ...createEmptyMeterState().settings,
        activeModel: 'gemini-helium',
        lastModel: 'gemini-helium',
        selectedModel: 'gemini-helium',
      },
      turns: [
        {
          id: 'tab-b-turn-1',
          ts: now,
          pstDay: today,
          isWeekend: false,
          model: 'gemini-helium',
          chatId: 'chat-tab-b',
          chatTitle: 'Tab B Chat',
          inTok: 400_000,
          outTok: 100_000,
          thinkTok: 0,
          status: 'ok' as const,
          source: 'usage_metadata',
          note: '',
        },
      ],
    };

    await storage.set(STORAGE_KEYS.dataKey('usage-meter', 'state'), crossTabState);
    // Also simulate config-save emitting cross-tab config:model-changed for Tab B
    bus.emit('config:model-changed', { model: 'gemini-helium' });
    await flushMutationsAndTimers();

    // Tab A pill must STILL show gemini-4-hydrogen (0 turns), while reflecting combined total from cross-tab sync
    const hudText = getHudText();
    expect(hudText).toContain('gemini-4-hydrogen');
    expect(hudText).not.toContain('gemini-helium');
    expect(hudText).toContain('0 turns');
    expect(hudText).toContain('All models: 500.0K');

    // Even if DOM selector temporarily disappears, tabModel stays gemini-4-hydrogen (never flips to Tab B's model)
    modelSel.remove();
    await storage.set(STORAGE_KEYS.dataKey('usage-meter', 'state'), {
      ...crossTabState,
      turns: [
        ...crossTabState.turns,
        {
          ...crossTabState.turns[0],
          id: 'tab-b-turn-2',
          ts: now + 1000,
          inTok: 200_000,
          outTok: 50_000,
        },
      ],
    });
    bus.emit('config:model-changed', { model: 'gemini-helium' });
    await flushMutationsAndTimers();

    expect(getHudText()).toContain('gemini-4-hydrogen');
    expect(getHudText()).not.toContain('gemini-helium');
    expect(getHudText()).toContain('All models: 750.0K');

    // Subsequent local mutation must not retain cross-tab activeModel/lastModel/selectedModel keys
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:streamGenerateContent',
      reqBodyText: '',
      status: 200,
      resText: JSON.stringify({
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 50,
          totalTokenCount: 150,
        },
      }),
      preDomTokens: 100,
      preModel: 'gemini-4-hydrogen',
      chatId: 'chat-tab-a',
      chatTitle: 'Tab A Chat',
      transport: 'fetch',
    });
    await flushMutationsAndTimers();

    const persisted = (await storage.get<Record<string, unknown>>(
      STORAGE_KEYS.dataKey('usage-meter', 'state'),
      {}
    )) as Record<string, unknown>;
    expect(persisted).not.toHaveProperty('activeModel');
    expect(persisted).not.toHaveProperty('lastModel');
    expect(persisted).not.toHaveProperty('selectedModel');
    const persistedSettings = persisted.settings as Record<string, unknown>;
    expect(persistedSettings).not.toHaveProperty('activeModel');
    expect(persistedSettings).not.toHaveProperty('lastModel');
    expect(persistedSettings).not.toHaveProperty('selectedModel');
  });

  it('updates tabModel from route:change URL model and re-reads DOM model selector on focus/visibilitychange', async () => {
    const modelSel = mountModelSelector('gemini-4-hydrogen');
    await bootUsageMeter();
    await flushMutationsAndTimers();
    expect(getHudText()).toContain('gemini-4-hydrogen');

    // Navigate via route:change with explicit model query param while DOM selector is not yet mounted
    modelSel.remove();
    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/new_chat?model=gemini-3-neon',
      pathname: '/prompts/new_chat',
      search: '?model=gemini-3-neon',
      prevUrl: 'https://aistudio.google.com/',
      prevPathname: '/',
      source: 'pushState',
    });
    await flushMutationsAndTimers();
    expect(getHudText()).toContain('gemini-3-neon');

    // Mount updated DOM selector and trigger focus — pill must immediately re-read DOM and match
    const nextSel = mountModelSelector('gemini-4-hydrogen');
    window.dispatchEvent(new Event('focus'));
    expect(getHudText()).toContain('gemini-4-hydrogen');

    // Also verify visibilitychange re-reads DOM selector
    nextSel.textContent = 'gemini-helium';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(getHudText()).toContain('gemini-helium');
  });
});

describe('Usage Meter dashboard modal layout & Clear Lock action', () => {
  let manager: PluginManager | null = null;
  let storage: StorageManager;
  let bus: EventBus;
  let ui: ShadowUiHost & {
    mountedPanels: Map<string, HTMLElement>;
    mountedDialogs: Map<string, HTMLDialogElement>;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.textContent = '';
    storage = new StorageManager(createMemoryBackend());
    bus = new EventBus();
    ui = createMockUi();
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('usage-meter', false);
      manager = null;
    }
    document.body.textContent = '';
    vi.useRealTimers();
  });

  async function bootUsageMeter(): Promise<void> {
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({
      bus,
      bridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });
    manager.register(usageMeterPlugin);
    await manager.boot();
  }

  it('locks modal header & tab bar against flex shrink while making only content scrollable', () => {
    expect(USAGE_METER_CSS).toMatch(
      /dialog\.asum-modal-dialog\s*\{[\s\S]*max-height:\s*90vh;[\s\S]*flex-direction:\s*column;[\s\S]*overflow:\s*hidden;/
    );
    expect(USAGE_METER_CSS).toMatch(
      /\.asum-m-header\s*\{[\s\S]*flex:\s*0 0 auto;[\s\S]*overflow-x:\s*auto;[\s\S]*overflow-y:\s*hidden;/
    );
    expect(USAGE_METER_CSS).toMatch(
      /\.asum-tabs\s*\{[\s\S]*flex:\s*0 0 auto;[\s\S]*overflow-x:\s*auto;[\s\S]*overflow-y:\s*hidden;/
    );
    expect(USAGE_METER_CSS).toMatch(
      /\.asum-tab\s*\{[\s\S]*flex:\s*0 0 auto;[\s\S]*white-space:\s*nowrap;/
    );
    expect(USAGE_METER_CSS).toMatch(
      /\.asum-m-content\s*\{[\s\S]*flex:\s*1 1 auto;[\s\S]*min-height:\s*0;[\s\S]*overflow-y:\s*auto;/
    );
  });

  it('renders Clear Lock on LOCKED TODAY cards, removes today lockout, recalculates learned cap, and shows toast', async () => {
    const now = Date.now();
    const todayParts = getPacificParts(now, 'pacific');
    const today = todayParts.dayStr;
    const isWeekend = todayParts.isWeekend;
    const dayKey = isWeekend ? 'wkend' : 'wkday';

    const seed = createEmptyMeterState();
    seed.settings.plan = 'PRO';
    seed.turns = [
      {
        id: 't-unlocked',
        ts: now,
        pstDay: today,
        isWeekend,
        model: 'gemini-4-hydrogen',
        chatId: 'c1',
        chatTitle: 'Chat 1',
        inTok: 100_000,
        outTok: 50_000,
        thinkTok: 0,
        status: 'ok',
        source: 'usage_metadata',
        note: '',
      },
      {
        id: 't-locked',
        ts: now,
        pstDay: today,
        isWeekend,
        model: 'gemini-3-neon',
        chatId: 'c2',
        chatTitle: 'Chat 2',
        inTok: 200_000,
        outTok: 100_000,
        thinkTok: 0,
        status: 'ok',
        source: 'usage_metadata',
        note: '',
      },
    ];
    seed.lockouts = [
      {
        id: 'lo-prior',
        ts: now - 86400_000 * 7,
        pstDay: '2026-12-14',
        dayOfWeek: 'Mon',
        isWeekend,
        plan: 'PRO',
        model: 'gemini-3-neon',
        chats: 1,
        turns: 10,
        safetyBlocks: 0,
        crashes: 0,
        inTok: 8_000_000,
        outTok: 1_000_000,
        thinkTok: 0,
        rawTok: 9_000_000,
        w5Tok: 13_000_000,
        attemptedInTok: 0,
        triggerSource: 'rpc_daily_limit',
        reasonText: '',
        ignored: false,
      },
      {
        id: 'lo-today-false',
        ts: now,
        pstDay: today,
        dayOfWeek: 'Mon',
        isWeekend,
        plan: 'PRO',
        model: 'gemini-3-neon',
        chats: 1,
        turns: 1,
        safetyBlocks: 0,
        crashes: 0,
        inTok: 200_000,
        outTok: 100_000,
        thinkTok: 0,
        rawTok: 300_000,
        w5Tok: 700_000,
        attemptedInTok: 0,
        triggerSource: 'dom_lockout_modal',
        reasonText: 'false lock',
        ignored: false,
      },
      {
        id: 'lo-today-other-model',
        ts: now,
        pstDay: today,
        dayOfWeek: 'Mon',
        isWeekend,
        plan: 'PRO',
        model: 'gemini-helium',
        chats: 0,
        turns: 0,
        safetyBlocks: 0,
        crashes: 0,
        inTok: 0,
        outTok: 0,
        thinkTok: 0,
        rawTok: 0,
        w5Tok: 0,
        attemptedInTok: 0,
        triggerSource: 'dom_lockout_modal',
        reasonText: '0-turn lock',
        ignored: false,
      },
    ];
    recomputeLearnedCapsFromLockouts(seed);
    expect(seed.learnedCaps[`PRO::gemini-3-neon::${dayKey}`]?.raw).toBe(4_650_000);

    await storage.set(STORAGE_KEYS.dataKey('usage-meter', 'state'), seed);
    await bootUsageMeter();
    await flushMutationsAndTimers();

    // Open dashboard via HUD click (jsdom may not implement showModal)
    const dialog = ui.mountedDialogs.get('usage-meter:dashboard');
    expect(dialog).toBeDefined();
    if (dialog && typeof dialog.showModal !== 'function') {
      dialog.showModal = () => {
        dialog.setAttribute('open', '');
      };
      dialog.close = () => {
        dialog.removeAttribute('open');
      };
    }

    const hudBody = ui.mountedPanels.get('usage-meter:hud')?.querySelector('.asum-hud-body') as HTMLElement | null;
    expect(hudBody).not.toBeNull();
    hudBody?.click();
    await flushMutationsAndTimers();

    const cards = Array.from(dialog?.querySelectorAll('.asum-meter-item') ?? []);
    // Includes unlocked model, locked model with turns, and 0-turn locked model
    expect(cards.length).toBe(3);

    const unlockedCard = cards.find((c) => c.textContent?.includes('gemini-4-hydrogen'));
    const lockedCard = cards.find((c) => c.textContent?.includes('gemini-3-neon'));
    const zeroTurnLockedCard = cards.find((c) => c.textContent?.includes('gemini-helium'));

    expect(unlockedCard?.textContent).not.toContain('Clear Lock');
    expect(lockedCard?.textContent).toContain('LOCKED TODAY');
    expect(zeroTurnLockedCard?.textContent).toContain('LOCKED TODAY');

    const clearBtn = Array.from(lockedCard?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent === 'Clear Lock'
    );
    expect(clearBtn).toBeDefined();
    clearBtn?.click();
    await flushMutationsAndTimers();

    const updated = await storage.get<UsageMeterState>(
      STORAGE_KEYS.dataKey('usage-meter', 'state'),
      createEmptyMeterState()
    );
    expect(updated.lockouts.map((l) => l.id)).toEqual(['lo-prior', 'lo-today-other-model']);
    // Learned cap recalculated strictly from lo-prior (9M raw)
    expect(updated.learnedCaps[`PRO::gemini-3-neon::${dayKey}`]?.raw).toBe(9_000_000);
    expect(updated.learnedCaps[`PRO::gemini-3-neon::${dayKey}`]?.samples).toBe(1);
    // Confirmation toast triggered
    expect(ui.toast).toHaveBeenCalledWith(
      expect.stringContaining('gemini-3-neon'),
      expect.objectContaining({ level: 'info' })
    );
    // UI re-rendered without LOCKED TODAY on gemini-3-neon
    const refreshedNeonCard = Array.from(dialog?.querySelectorAll('.asum-meter-item') ?? []).find(
      (c) => c.textContent?.includes('gemini-3-neon')
    );
    expect(refreshedNeonCard?.textContent).not.toContain('LOCKED TODAY');
    expect(refreshedNeonCard?.textContent).not.toContain('Clear Lock');
  });
});

describe('Usage Meter cross-route model attribution & reconciliation', () => {
  let manager: PluginManager | null = null;
  let storage: StorageManager;
  let bus: EventBus;
  let ui: ShadowUiHost & {
    mountedPanels: Map<string, HTMLElement>;
    mountedDialogs: Map<string, HTMLDialogElement>;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.textContent = '';
    storage = new StorageManager(createMemoryBackend());
    bus = new EventBus();
    ui = createMockUi();
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('usage-meter', false);
      manager = null;
    }
    document.body.textContent = '';
    vi.useRealTimers();
  });

  async function bootUsageMeter(): Promise<void> {
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({
      bus,
      bridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });
    manager.register(usageMeterPlugin);
    await manager.boot();
  }

  async function readMeterState(): Promise<UsageMeterState> {
    return await storage.get<UsageMeterState>(
      STORAGE_KEYS.dataKey('usage-meter', 'state'),
      createEmptyMeterState()
    );
  }

  function getHudText(): string {
    return ui.mountedPanels.get('usage-meter:hud')?.textContent || '';
  }

  function mountTokenCounter(tokens: number): HTMLElement {
    const existing = document.querySelector('ms-token-count');
    if (existing) existing.remove();
    const el = document.createElement('ms-token-count');
    el.textContent = `${tokens.toLocaleString()} / 1,048,576`;
    document.body.appendChild(el);
    return el;
  }

  it('extracts models strictly from structured RPC request/response fields without false-matching prompt text', () => {
    // Request array: model at [3][2], prompt text at [1] mentioning a fake model
    const reqBody = JSON.stringify([
      null,
      [['user', 'I was talking about "models/gemini-live-1" earlier']],
      null,
      [null, null, 'models/gemini-4-neon'],
    ]);
    expect(
      extractModelFromRequest('https://clients6.google.com/v1/GenerateContent', reqBody)
    ).toBe('gemini-4-neon');

    // Response JSON modelVersion
    const resBody = `)]}'\n${JSON.stringify({
      modelVersion: 'gemini-4-neon',
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 120 },
    })}`;
    expect(extractModelFromResponse(resBody)).toBe('gemini-4-neon');
  });

  it('invalidates stale gemini-live-1 tabModel on route:change from /live to /prompts/abc and attributes next turn to gemini-4-neon', async () => {
    const modelSel = mountModelSelector('gemini-live-1');
    await bootUsageMeter();
    await flushMutationsAndTimers();
    expect(getHudText()).toContain('gemini-live-1');

    // Navigate SPA-style from /live -> /prompts/abc while Angular still briefly renders gemini-live-1
    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/abc',
      pathname: '/prompts/abc',
      search: '',
      prevUrl: 'https://aistudio.google.com/live',
      prevPathname: '/live',
      source: 'pushState',
    });
    // Immediately after navigation, stale gemini-live-1 must NOT stay pinned on the HUD pill
    expect(getHudText()).not.toContain('gemini-live-1');
    expect(getHudText()).toContain('Waiting for turn');

    // Even if a GenerateContent event arrives with a stale preModel: 'gemini-live-1',
    // payload model gemini-4-neon wins and attributes accurately
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'hi']]]),
      status: 200,
      resText: JSON.stringify({
        usageMetadata: {
          promptTokenCount: 52_625,
          candidatesTokenCount: 944,
          thoughtsTokenCount: 2_109,
          totalTokenCount: 55_678,
        },
      }),
      preDomTokens: 52_625,
      preModel: 'gemini-live-1',
      chatId: 'abc',
      chatTitle: 'Neon Chat',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(50);

    // Hydration retry locks onto sidebar gemini-4-neon when Angular finishes rendering
    modelSel.textContent = 'gemini-4-neon';
    await flushMutationsAndTimers(200);
    expect(getHudText()).toContain('gemini-4-neon');
    expect(getHudText()).not.toContain('gemini-live-1');

    const state = await readMeterState();
    expect(state.turns).toHaveLength(1);
    expect(state.turns[0]).toMatchObject({
      model: 'gemini-4-neon',
      chatId: 'abc',
      inTok: 52_625,
      outTok: 944,
      thinkTok: 2_109,
    });
    expect(state.turns.some((t) => t.model === 'gemini-live-1')).toBe(false);
  });

  it('prefers fresh live DOM over stale preModel when payload omits model after navigating from /live', async () => {
    const modelSel = mountModelSelector('gemini-live-1');
    await bootUsageMeter();
    await flushMutationsAndTimers();

    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/abc',
      pathname: '/prompts/abc',
      search: '',
      prevUrl: 'https://aistudio.google.com/live',
      prevPathname: '/live',
      source: 'pushState',
    });
    modelSel.textContent = 'gemini-4-neon';

    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
      reqBodyText: '',
      status: 200,
      resText: JSON.stringify({
        usageMetadata: {
          promptTokenCount: 1000,
          candidatesTokenCount: 200,
          totalTokenCount: 1200,
        },
      }),
      preDomTokens: 1000,
      preModel: 'gemini-live-1',
      chatId: 'abc',
      chatTitle: 'Neon Chat',
      transport: 'resp.stream',
    });
    await flushMutationsAndTimers(100);

    const state = await readMeterState();
    expect(state.turns).toHaveLength(1);
    expect(state.turns[0].model).toBe('gemini-4-neon');
  });

  it('resolves dom_fallback model via URL ?model= or same-chatId history instead of unknown', async () => {
    const now = Date.now();
    const today = getPacificParts(now, 'pacific').dayStr;
    const seed = createEmptyMeterState();
    seed.turns.push({
      id: 'hist-turn-1',
      ts: now - 60_000,
      pstDay: today,
      isWeekend: false,
      model: 'gemini-4-neon',
      chatId: 'hist-chat',
      chatTitle: 'History Chat',
      inTok: 10_000,
      outTok: 500,
      thinkTok: 0,
      status: 'ok',
      source: 'usage_metadata',
      note: '',
    });
    await storage.set(STORAGE_KEYS.dataKey('usage-meter', 'state'), seed);

    const runBtn = mountRunButton();
    const tokEl = mountTokenCounter(10_500);
    await bootUsageMeter();

    // Case 1: URL ?model= present with no DOM model selector
    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/url-chat?model=gemini-3-neon',
      pathname: '/prompts/url-chat',
      search: '?model=gemini-3-neon',
      prevUrl: 'https://aistudio.google.com/',
      prevPathname: '/',
      source: 'pushState',
    });
    await flushMutationsAndTimers(500);
    tokEl.textContent = '10,500 / 1,048,576';
    await flushMutationsAndTimers(500);

    runBtn.click();
    tokEl.textContent = '11,000 / 1,048,576';
    await flushMutationsAndTimers(5000);

    let state = await readMeterState();
    const urlTurn = state.turns.find((t) => t.chatId === 'url-chat');
    expect(urlTurn).toBeDefined();
    expect(urlTurn?.source).toBe('dom_fallback');
    expect(urlTurn?.model).toBe('gemini-3-neon');

    // Case 2: No DOM model selector and no URL ?model=, resolves from same-chatId history today
    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/hist-chat',
      pathname: '/prompts/hist-chat',
      search: '',
      prevUrl: 'https://aistudio.google.com/prompts/url-chat?model=gemini-3-neon',
      prevPathname: '/prompts/url-chat',
      source: 'pushState',
    });
    await flushMutationsAndTimers(500);
    tokEl.textContent = '20,000 / 1,048,576';
    await flushMutationsAndTimers(500);

    runBtn.click();
    tokEl.textContent = '21,000 / 1,048,576';
    await flushMutationsAndTimers(5000);

    state = await readMeterState();
    const histFallbackTurn = state.turns.find(
      (t) => t.chatId === 'hist-chat' && t.source === 'dom_fallback'
    );
    expect(histFallbackTurn).toBeDefined();
    expect(histFallbackTurn?.model).toBe('gemini-4-neon');
  });

  it('retroactively reconciles a recent unknown dom_fallback turn when update_prompt arrives with gemini-4-neon', async () => {
    const runBtn = mountRunButton();
    const tokEl = mountTokenCounter(47_727);
    await bootUsageMeter();

    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/cold-chat',
      pathname: '/prompts/cold-chat',
      search: '',
      prevUrl: 'https://aistudio.google.com/',
      prevPathname: '/',
      source: 'pushState',
    });
    await flushMutationsAndTimers(500);

    // Cold load: no DOM selector, no URL ?model=, no history -> logs as unknown dom_fallback
    runBtn.click();
    tokEl.textContent = '47,745 / 1,048,576';
    await flushMutationsAndTimers(5000);

    let state = await readMeterState();
    const unknownTurn = state.turns.find((t) => t.chatId === 'cold-chat');
    expect(unknownTurn).toBeDefined();
    expect(unknownTurn?.source).toBe('dom_fallback');
    expect(unknownTurn?.model).toBe('unknown');

    // 43 seconds later, UpdatePrompt arrives with models/gemini-4-neon for the same chat
    await vi.advanceTimersByTimeAsync(43_000);
    const tsSec = Math.floor(Date.now() / 1000);
    const updateChunk = (role: string, text: string, toks: number) => {
      const ch: unknown[] = new Array(33).fill(null);
      ch[0] = text;
      ch[8] = role;
      ch[18] = toks;
      ch[19] = false;
      ch[32] = [tsSec];
      return ch;
    };
    const updateRoot: unknown[] = new Array(14).fill(null);
    updateRoot[0] = 'prompts/cold-chat';
    updateRoot[3] = [null, null, 'models/gemini-4-neon'];
    updateRoot[4] = ['Cold Load Chat'];
    updateRoot[13] = [[updateChunk('user', 'hi', 47_745), updateChunk('model', 'ok', 18)]];

    bus.emit('net:rpc-complete', {
      kind: 'update_prompt',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/UpdatePrompt',
      reqBodyText: '',
      status: 200,
      resText: JSON.stringify(updateRoot),
      preDomTokens: null,
      preModel: null,
      chatId: 'cold-chat',
      chatTitle: 'Cold Load Chat',
      transport: 'xhr',
    });
    await flushMutationsAndTimers(100);

    state = await readMeterState();
    expect(state.turns).toHaveLength(1);
    expect(state.turns[0].model).toBe('gemini-4-neon');
    expect(state.turns[0].inTok).toBe(47_745);
    expect(state.turns[0].outTok).toBe(18);
    expect(state.turns.some((t) => t.model === 'unknown')).toBe(false);

    // Also verify deleting the last turn removes its model card cleanly from Today's summary
    const dialog = ui.mountedDialogs.get('usage-meter:dashboard');
    expect(dialog).toBeDefined();
    if (dialog && typeof dialog.showModal !== 'function') {
      dialog.showModal = () => {
        dialog.setAttribute('open', '');
      };
      dialog.close = () => {
        dialog.removeAttribute('open');
      };
    }
    const hudBody = ui.mountedPanels.get('usage-meter:hud')?.querySelector('.asum-hud-body') as HTMLElement | null;
    hudBody?.click();
    await flushMutationsAndTimers(100);

    expect(dialog?.querySelectorAll('.asum-meter-item')).toHaveLength(1);
    const deleteBtn = dialog?.querySelector('button[title="Delete turn"]') as HTMLButtonElement | null;
    expect(deleteBtn).not.toBeNull();
    deleteBtn?.click();
    await flushMutationsAndTimers(200);

    expect(dialog?.querySelectorAll('.asum-meter-item')).toHaveLength(0);
    state = await readMeterState();
    expect(state.turns).toHaveLength(0);
  });

  it('reconciles unknown dom_fallback turns within 5 minutes even outside the 45s recent window', async () => {
    const now = Date.now();
    const today = getPacificParts(now, 'pacific').dayStr;
    const seed = createEmptyMeterState();
    seed.turns.push(
      {
        id: 'old-unknown',
        ts: now - 6 * 60_000, // 6 minutes ago -> outside 5m window
        pstDay: today,
        isWeekend: false,
        model: 'unknown',
        chatId: 'reconcile-chat',
        chatTitle: 'Reconcile Chat',
        inTok: 1000,
        outTok: 50,
        thinkTok: 0,
        status: 'ok',
        source: 'dom_fallback',
        note: '',
      },
      {
        id: 'recent-unknown',
        ts: now - 3 * 60_000, // 3 minutes ago -> inside 5m window
        pstDay: today,
        isWeekend: false,
        model: 'unknown',
        chatId: 'reconcile-chat',
        chatTitle: 'Reconcile Chat',
        inTok: 47_727,
        outTok: 18,
        thinkTok: 0,
        status: 'ok',
        source: 'dom_fallback',
        note: '',
      },
      {
        id: 'other-chat-unknown',
        ts: now - 60_000, // different chatId -> must stay untouched
        pstDay: today,
        isWeekend: false,
        model: 'unknown',
        chatId: 'other-chat',
        chatTitle: 'Other Chat',
        inTok: 2000,
        outTok: 20,
        thinkTok: 0,
        status: 'ok',
        source: 'dom_fallback',
        note: '',
      }
    );
    await storage.set(STORAGE_KEYS.dataKey('usage-meter', 'state'), seed);
    await bootUsageMeter();

    const updateRoot: unknown[] = new Array(14).fill(null);
    updateRoot[0] = 'prompts/reconcile-chat';
    updateRoot[3] = [null, null, 'models/gemini-4-neon'];
    updateRoot[13] = [[]];

    bus.emit('net:rpc-complete', {
      kind: 'update_prompt',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/UpdatePrompt',
      reqBodyText: '',
      status: 200,
      resText: JSON.stringify(updateRoot),
      preDomTokens: null,
      preModel: null,
      chatId: 'reconcile-chat',
      chatTitle: 'Reconcile Chat',
      transport: 'xhr',
    });
    await flushMutationsAndTimers(100);

    const state = await readMeterState();
    expect(state.turns.find((t) => t.id === 'recent-unknown')?.model).toBe('gemini-4-neon');
    expect(state.turns.find((t) => t.id === 'old-unknown')?.model).toBe('unknown');
    expect(state.turns.find((t) => t.id === 'other-chat-unknown')?.model).toBe('unknown');
  });
});

describe('Usage Meter live lockout regression suite (2026-12-23)', () => {
  let manager: PluginManager | null = null;
  let storage: StorageManager;
  let bus: EventBus;
  let ui: ShadowUiHost & {
    mountedPanels: Map<string, HTMLElement>;
    mountedDialogs: Map<string, HTMLDialogElement>;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.textContent = '';
    storage = new StorageManager(createMemoryBackend());
    bus = new EventBus();
    ui = createMockUi();
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('usage-meter', false);
      manager = null;
    }
    document.body.textContent = '';
    vi.useRealTimers();
  });

  async function bootUsageMeter(): Promise<void> {
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({
      bus,
      bridge,
      storage,
      ui,
      adapter: aistudioAdapter,
    });
    manager.register(usageMeterPlugin);
    await manager.boot();
  }

  async function readMeterState(): Promise<UsageMeterState> {
    return await storage.get<UsageMeterState>(
      STORAGE_KEYS.dataKey('usage-meter', 'state'),
      createEmptyMeterState()
    );
  }

  function getHudText(): string {
    return ui.mountedPanels.get('usage-meter:hud')?.textContent || '';
  }

  it('parses HTTP 200 wrapped gRPC RESOURCE_EXHAUSTED and daily request limit payloads with resetText', () => {
    const wrappedGrpcJson = JSON.stringify({
      error: {
        code: 8,
        status: 'RESOURCE_EXHAUSTED',
        message:
          'Failed to generate content, Quota exceeded: you have reached the daily limit of requests for this model (resets in 16 hours, 56 minutes). Please select a different model, or try again tomorrow.',
      },
    });
    const parsedJson = extractUsageAndContentFromResponse(wrappedGrpcJson);
    expect(parsedJson.dailyLimitHit).toBe(true);
    expect(parsedJson.rateLimitHit).toBe(true);
    expect(parsedJson.resetText).toBe('16h 56m');

    const wrappedProto = `)]}'\n${JSON.stringify([
      8,
      'Quota exceeded: you have reached the daily limit of requests for this model (resets in 16 hours, 56 minutes).',
    ])}`;
    const parsedProto = extractUsageAndContentFromResponse(wrappedProto);
    expect(parsedProto.dailyLimitHit).toBe(true);
    expect(parsedProto.rateLimitHit).toBe(true);
    expect(parsedProto.resetText).toBe('16h 56m');
  });

  it('hydrates HUD immediately for active chat with prior turns today, arms programmatically, detects all 4 lockout signals, reclassifies 0-out update_prompt, and emits quota:limit-hit', async () => {
    const now = Date.now();
    const todayParts = getPacificParts(now, 'pacific');
    const seed = createEmptyMeterState();
    seed.settings.plan = 'PRO';
    seed.turns.push({
      id: 'existing-turn-59',
      ts: now - 60_000,
      pstDay: todayParts.dayStr,
      isWeekend: todayParts.isWeekend,
      model: 'gemini-4-neon',
      chatId: 'neon-chat-1',
      chatTitle: 'Long Neon Chat',
      inTok: 3_500_000,
      outTok: 200_000,
      thinkTok: 56_000,
      status: 'ok',
      source: 'usage_metadata',
      note: '',
    });
    await storage.set(STORAGE_KEYS.dataKey('usage-meter', 'state'), seed);

    const quotaEvents: Array<{
      modelId: string;
      kind: string;
      resetText?: string;
      source: string;
    }> = [];
    bus.on('quota:limit-hit', (ev) => quotaEvents.push(ev));

    await bootUsageMeter();

    // Navigate to existing chat WITHOUT mounting a DOM model selector yet
    bus.emit('route:change', {
      url: 'https://aistudio.google.com/prompts/neon-chat-1',
      pathname: '/prompts/neon-chat-1',
      search: '',
      prevUrl: 'https://aistudio.google.com/',
      prevPathname: '/',
      source: 'pushState',
    });
    await flushMutationsAndTimers(200);

    // HUD must immediately hydrate gemini-4-neon from same-chat history instead of "Waiting for turn..."
    expect(getHudText()).toContain('gemini-4-neon');
    expect(getHudText()).not.toContain('Waiting for turn');

    // Programmatic submit (like handoff-workflow) arms activeGenerationAttempt
    bus.emit('aistudio:generation-attempt', {
      chatId: 'neon-chat-1',
      modelId: 'gemini-4-neon',
      source: 'programmatic',
    });

    // UpdatePrompt arrives FIRST with 63,420 input and 0 out / 0 think (must NOT disarm attempt!)
    const tsSec = Math.floor(Date.now() / 1000);
    const makeChunk = (role: string, text: string, toks: number) => {
      const ch: unknown[] = new Array(33).fill(null);
      ch[0] = text;
      ch[8] = role;
      ch[18] = toks;
      ch[19] = false;
      ch[32] = [tsSec];
      return ch;
    };
    const updateRoot: unknown[] = new Array(14).fill(null);
    updateRoot[0] = 'prompts/neon-chat-1';
    updateRoot[3] = [null, null, 'models/gemini-4-neon'];
    updateRoot[4] = ['Long Neon Chat'];
    updateRoot[13] = [[makeChunk('user', 'handoff prompt', 63_420), makeChunk('model', '', 0)]];

    bus.emit('net:rpc-complete', {
      kind: 'update_prompt',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/UpdatePrompt',
      reqBodyText: '',
      status: 200,
      resText: JSON.stringify(updateRoot),
      preDomTokens: null,
      preModel: null,
      chatId: 'neon-chat-1',
      chatTitle: 'Long Neon Chat',
      transport: 'xhr',
    });
    await flushMutationsAndTimers(50);

    // Now AI Studio renders all 4 lockout signals simultaneously
    const toast = document.createElement('div');
    toast.className = 'mat-mdc-snack-bar-container';
    toast.textContent =
      'Failed to generate content, Quota exceeded: you have reached the daily limit of requests for this model (resets in 16 hours, 56 minutes). Please select a different model, or try again tomorrow.';
    const modal = document.createElement('mat-dialog-container');
    modal.textContent =
      "You've reached your Google AI Pro limit. Upgrade to Google AI Ultra or use your own paid API key to continue.";
    const turn = document.createElement('ms-chat-turn');
    turn.setAttribute('data-turn-role', 'Model');
    const inlineErr = document.createElement('div');
    inlineErr.className = 'model-error';
    inlineErr.textContent = "You've reached your rate limit. Please try again later.";
    turn.appendChild(inlineErr);
    const bottomBanner = document.createElement('ms-upgrade-banner');
    bottomBanner.textContent =
      "Upgrade to go further with Gemini — You've reached your Google AI Pro daily limit for this model (resets in 16 hours, 56 minutes).";
    document.body.append(toast, modal, turn, bottomBanner);

    await flushMutationsAndTimers(450);

    const state = await readMeterState();
    // Lockout was detected and saved for gemini-4-neon!
    expect(state.lockouts).toHaveLength(1);
    expect(state.lockouts[0]).toMatchObject({
      model: 'gemini-4-neon',
      rawTok: 3_756_000, // NOT inflated by the failed 63,420 turn!
      turns: 1,
      attemptedInTok: 63_420,
    });

    // The 0-out/0-think update_prompt turn was reclassified as rate_limited (not ok)
    const failedTurn = state.turns.find((t) => t.source === 'update_prompt');
    expect(failedTurn).toBeDefined();
    expect(failedTurn?.status).toBe('rate_limited');
    expect(failedTurn?.note).toBe('quota');

    // EventBus emitted typed quota:limit-hit with resetText
    expect(quotaEvents.length).toBeGreaterThanOrEqual(1);
    expect(quotaEvents[0]).toMatchObject({
      modelId: 'gemini-4-neon',
      kind: 'daily',
      resetText: '16h 56m',
      source: 'dom',
    });

    // Now simulate switching to Gemini Helium while toast & modal vanish,
    // and inlineErr + bottomBanner stay mounted (stale DOM) — AND countdown ticks!
    toast.remove();
    modal.remove();
    mountModelSelector('Gemini Helium');
    await flushMutationsAndTimers(450);

    // Tick stale banner countdown text and run a prompt on Gemini Helium
    bottomBanner.textContent =
      "Upgrade to go further with Gemini — You've reached your Google AI Pro daily limit for this model (resets in 16 hours, 55 minutes).";
    bus.emit('aistudio:generation-attempt', {
      chatId: 'neon-chat-1',
      modelId: 'gemini-helium',
      source: 'programmatic',
    });
    await flushMutationsAndTimers(450);

    const stateAfterSwitch = await readMeterState();
    expect(stateAfterSwitch.lockouts).toHaveLength(1);
    expect(stateAfterSwitch.lockouts.some((l) => l.model === 'gemini-helium')).toBe(false);
  });

  it('detects a fresh lockout when Angular reuses the exact same snackbar container DOM node across turns', async () => {
    const modelSel = mountModelSelector('gemini-4-neon');
    const runBtn = mountRunButton();

    // Persistent Angular snackbar container mounted in DOM
    const snackbar = document.createElement('div');
    snackbar.className = 'mat-mdc-snack-bar-container';
    snackbar.textContent = '';
    document.body.appendChild(snackbar);

    await bootUsageMeter();

    // Turn 1 on gemini-4-neon hits quota -> populates snackbar
    runBtn.click();
    snackbar.textContent =
      'Quota exceeded: you have reached the daily limit of requests for this model (resets in 16 hours, 56 minutes).';
    await flushMutationsAndTimers(450);

    let state = await readMeterState();
    expect(state.lockouts).toHaveLength(1);
    expect(state.lockouts[0].model).toBe('gemini-4-neon');

    // Snackbar dismisses (Angular empties text while keeping the SAME DOM node!)
    snackbar.textContent = '';
    modelSel.textContent = 'Gemini Helium';
    await flushMutationsAndTimers(450);

    // Turn 2 on gemini-helium ALSO hits quota -> Angular reuses the SAME snackbar element!
    runBtn.click();
    snackbar.textContent =
      'Quota exceeded: you have reached the daily limit of requests for this model (resets in 16 hours, 55 minutes).';
    await flushMutationsAndTimers(450);

    state = await readMeterState();
    expect(state.lockouts).toHaveLength(2);
    expect(state.lockouts[1].model).toBe('gemini-helium');
  });

  it('emits quota:limit-hit on network HTTP 429 / RESOURCE_EXHAUSTED with status 200 wrapped error payload', async () => {
    mountModelSelector('gemini-4-neon');
    const quotaEvents: Array<{ modelId: string; kind: string; resetText?: string; source: string }> =
      [];
    bus.on('quota:limit-hit', (ev) => quotaEvents.push(ev));

    await bootUsageMeter();

    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'hi']]]),
      status: 200,
      resText: JSON.stringify({
        error: {
          code: 8,
          status: 'RESOURCE_EXHAUSTED',
          message:
            'Quota exceeded: you have reached the daily limit of requests for this model (resets in 16 hours, 56 minutes).',
        },
      }),
      preDomTokens: 63_420,
      preModel: 'gemini-4-neon',
      chatId: 'rpc-chat-1',
      chatTitle: 'RPC Chat',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(200);

    const state = await readMeterState();
    expect(state.lockouts).toHaveLength(1);
    expect(state.lockouts[0]).toMatchObject({
      model: 'gemini-4-neon',
      triggerSource: 'rpc_daily_limit',
    });
    expect(quotaEvents).toHaveLength(1);
    expect(quotaEvents[0]).toMatchObject({
      modelId: 'gemini-4-neon',
      kind: 'daily',
      resetText: '16h 56m',
      source: 'network',
    });
  });
});

describe('Usage Meter state safety, 0-token lockouts & corruption recovery', () => {
  let manager: PluginManager | null = null;
  let bus: EventBus;
  let ui: ShadowUiHost & {
    mountedPanels: Map<string, HTMLElement>;
    mountedDialogs: Map<string, HTMLDialogElement>;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.textContent = '';
    bus = new EventBus();
    ui = createMockUi();
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('usage-meter', false);
      manager = null;
    }
    document.body.textContent = '';
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function patchDialogForJsdom(dialog: HTMLDialogElement | undefined): void {
    if (dialog && typeof dialog.showModal !== 'function') {
      dialog.showModal = () => {
        dialog.setAttribute('open', '');
      };
      dialog.close = () => {
        dialog.removeAttribute('open');
      };
    }
  }

  it('never clobbers stored state with empty defaults during concurrent initial load, save, recordLockout, and onChanged', async () => {
    const store = new Map<string, unknown>();
    const listeners = new Set<
      (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => void
    >();

    const now = Date.now();
    const todayParts = getPacificParts(now, 'pacific');
    const meterKey = STORAGE_KEYS.dataKey('usage-meter', 'state');

    const seed = createEmptyMeterState();
    seed.settings.plan = 'PRO';
    seed.turns.push({
      id: 'seed-turn-1',
      ts: now - 120_000,
      pstDay: todayParts.dayStr,
      isWeekend: todayParts.isWeekend,
      model: 'gemini-4-neon',
      chatId: 'chat-existing',
      chatTitle: 'Existing Chat',
      inTok: 3_500_000,
      outTok: 320_000,
      thinkTok: 0,
      status: 'ok',
      source: 'usage_metadata',
      note: '',
    });
    seed.lockouts.push({
      id: 'seed-lo-1',
      ts: now - 86400_000,
      pstDay: '2026-12-22',
      dayOfWeek: 'Tue',
      isWeekend: false,
      plan: 'PRO',
      model: 'gemini-4-neon',
      chats: 2,
      turns: 50,
      safetyBlocks: 0,
      crashes: 0,
      inTok: 3_900_000,
      outTok: 350_000,
      thinkTok: 0,
      rawTok: 4_250_000,
      w5Tok: 5_650_000,
      attemptedInTok: 0,
      triggerSource: 'rpc_daily_limit',
      reasonText: '',
      ignored: false,
    });
    recomputeLearnedCapsFromLockouts(seed);
    store.set(meterKey, structuredClone(seed));

    // Hold the first read of meterKey until we explicitly release it
    const gate: { release: (() => void) | null } = { release: null };
    let notifyInitialReadStarted: (() => void) | null = null;
    const initialReadStarted = new Promise<void>((resolve) => {
      notifyInitialReadStarted = resolve;
    });
    let firstMeterReadIntercepted = false;
    const setHistory: UsageMeterState[] = [];

    const deferredBackend: StorageBackend = {
      async get(keys) {
        const list = keys === null ? Array.from(store.keys()) : Array.isArray(keys) ? keys : [keys];
        if (!firstMeterReadIntercepted && list.includes(meterKey)) {
          firstMeterReadIntercepted = true;
          await new Promise<void>((resolve) => {
            gate.release = resolve;
            notifyInitialReadStarted?.();
          });
        }
        const out: Record<string, unknown> = {};
        for (const k of list) {
          if (store.has(k)) out[k] = structuredClone(store.get(k));
        }
        return out;
      },
      async set(items) {
        const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
        for (const [k, v] of Object.entries(items)) {
          if (k === meterKey) {
            setHistory.push(structuredClone(v as UsageMeterState));
          }
          changes[k] = { oldValue: store.get(k), newValue: v };
          store.set(k, structuredClone(v));
        }
        for (const fn of listeners) fn(changes);
      },
      async remove(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) store.delete(k);
      },
      addChangeListener(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };

    const storage = new StorageManager(deferredBackend);
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(usageMeterPlugin);

    mountModelSelector('gemini-4-neon');
    const bootPromise = manager.boot();

    try {
      // Wait until init() pauses on the deferred initial state read
      await initialReadStarted;
      expect(gate.release).not.toBeNull();

      // Simulate concurrent cross-tab onChanged + save arriving before initial read resolves
      const crossTabUpdate = structuredClone(seed);
      crossTabUpdate.turns.push({
        ...seed.turns[0],
        id: 'cross-tab-turn-2',
        inTok: 100_000,
        outTok: 50_000,
      });
      await deferredBackend.set({ [meterKey]: crossTabUpdate });
    } finally {
      // Always release initial load so bootPromise & afterEach never hang
      gate.release?.();
    }
    await bootPromise;

    // Fire concurrent turn save + daily lockout immediately after boot
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'hi']]]),
      status: 200,
      resText: JSON.stringify({
        usageMetadata: { promptTokenCount: 50_000, candidatesTokenCount: 10_000, totalTokenCount: 60_000 },
      }),
      preDomTokens: 50_000,
      preModel: 'gemini-4-neon',
      chatId: 'chat-existing',
      chatTitle: 'Existing Chat',
      transport: 'fetch',
    });
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'next']]]),
      status: 429,
      resText: JSON.stringify({
        error: { message: 'You have reached your daily limit of tokens for this model.' },
      }),
      preDomTokens: 60_000,
      preModel: 'gemini-4-neon',
      chatId: 'chat-existing',
      chatTitle: 'Existing Chat',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(250);

    // No write to storage EVER dropped the existing turns or lockouts
    for (const snap of setHistory) {
      expect(snap.turns.length).toBeGreaterThanOrEqual(2);
      expect(snap.lockouts.length).toBeGreaterThanOrEqual(1);
    }

    const finalState = store.get(meterKey) as UsageMeterState;
    expect(finalState.turns.map((t) => t.id)).toContain('seed-turn-1');
    expect(finalState.turns.map((t) => t.id)).toContain('cross-tab-turn-2');
    expect(finalState.turns.length).toBe(3);
    expect(finalState.lockouts.length).toBe(2);
    // Lockout snapshot computed from authoritative persisted turns (3.82M + 150K + 60K = 4.03M)
    expect(finalState.lockouts[1].rawTok).toBe(4_030_000);
  });

  it('preserves loaded state and HUD/dashboard counts when extension context invalidates mid-session (reproduces live 10:37-10:38 AM bug)', async () => {
    const store = new Map<string, unknown>();
    let available = true;
    const meterKey = STORAGE_KEYS.dataKey('usage-meter', 'state');
    const now = Date.now();
    const todayParts = getPacificParts(now, 'pacific');

    const seed = createEmptyMeterState();
    seed.settings.plan = 'PRO';
    seed.settings.detectedPlan = 'PRO';
    seed.turns.push({
      id: 't-live-1',
      ts: now - 30_000,
      pstDay: todayParts.dayStr,
      isWeekend: todayParts.isWeekend,
      model: 'gemini-4-neon',
      chatId: 'chat-live',
      chatTitle: 'Live Chat',
      inTok: 3_500_000,
      outTok: 320_000,
      thinkTok: 0,
      status: 'ok',
      source: 'usage_metadata',
      note: '',
    });
    for (let i = 0; i < 8; i++) {
      seed.lockouts.push({
        id: `lo-${i}`,
        ts: now - 86400_000 * (i + 1),
        pstDay: `2026-12-${String(14 + i).padStart(2, '0')}`,
        dayOfWeek: 'Mon',
        isWeekend: false,
        plan: 'PRO',
        model: 'gemini-4-neon',
        chats: 1,
        turns: 50,
        safetyBlocks: 0,
        crashes: 0,
        inTok: 4_000_000,
        outTok: 250_000,
        thinkTok: 0,
        rawTok: 4_250_000,
        w5Tok: 5_250_000,
        attemptedInTok: 0,
        triggerSource: 'rpc_daily_limit',
        reasonText: '',
        ignored: false,
      });
    }
    recomputeLearnedCapsFromLockouts(seed);
    store.set(meterKey, structuredClone(seed));

    const backend: StorageBackend = {
      isAvailable: () => available,
      async get(keys) {
        if (!available) throw new Error('Extension context invalidated.');
        const out: Record<string, unknown> = {};
        const list = keys === null ? Array.from(store.keys()) : Array.isArray(keys) ? keys : [keys];
        for (const k of list) {
          if (store.has(k)) out[k] = structuredClone(store.get(k));
        }
        return out;
      },
      async set(items) {
        if (!available) throw new Error('Extension context invalidated.');
        for (const [k, v] of Object.entries(items)) store.set(k, structuredClone(v));
      },
      async remove(keys) {
        if (!available) throw new Error('Extension context invalidated.');
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) store.delete(k);
      },
      addChangeListener: () => () => {},
    };

    const storage = new StorageManager(backend);
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(usageMeterPlugin);

    mountModelSelector('gemini-4-neon');
    await manager.boot();
    await flushMutationsAndTimers(200);

    const dialog = ui.mountedDialogs.get('usage-meter:dashboard');
    patchDialogForJsdom(dialog);
    const hudBody = ui.mountedPanels
      .get('usage-meter:hud')
      ?.querySelector('.asum-hud-body') as HTMLElement | null;
    hudBody?.click();
    expect(dialog?.textContent).toContain('Learned Caps & Lockouts (8)');
    expect(dialog?.textContent).toContain('3.82M');

    // Simulate extension reload invalidating the open AI Studio tab
    available = false;

    // Trigger a lockout event while context is invalidated
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'hi']]]),
      status: 429,
      resText: JSON.stringify({
        error: { message: 'You have reached your daily limit of tokens for this model.' },
      }),
      preDomTokens: 1000,
      preModel: 'gemini-4-neon',
      chatId: 'chat-live',
      chatTitle: 'Live Chat',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(450);

    // HUD and Dashboard MUST STILL retain all loaded data (NEVER blank to 0 turns / 0 lockouts!)
    expect(dialog?.textContent).toContain('Learned Caps & Lockouts (8)');
    expect(dialog?.textContent).toContain('3.82M');
    const hudText = ui.mountedPanels.get('usage-meter:hud')?.textContent || '';
    expect(hudText).toContain('3.82M');
    expect(hudText).toContain('1 turns');

    // Shows reload warning toast once and does NOT emit a misleading "Daily lockout logged/saved" toast
    expect(ui.toast).toHaveBeenCalledWith(
      expect.stringContaining('refresh this AI Studio tab'),
      expect.objectContaining({ level: 'warn' })
    );
    expect(ui.toast).not.toHaveBeenCalledWith(
      expect.stringContaining('Daily lockout'),
      expect.anything()
    );
    // Persisted storage untouched
    expect((store.get(meterKey) as UsageMeterState).lockouts).toHaveLength(8);
  });

  it('records a 0-token lockout cleanly without polluting learned caps, updates badge & count immediately, and Undo syncs dashboard & storage', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const now = Date.now();
    const todayParts = getPacificParts(now, 'pacific');
    const dayKey = todayParts.isWeekend ? 'wkend' : 'wkday';
    const meterKey = STORAGE_KEYS.dataKey('usage-meter', 'state');

    // Seed an existing learned cap for gemini-4-neon (4.25M) and 0 turns today
    const seed = createEmptyMeterState();
    seed.settings.plan = 'PRO';
    seed.lockouts.push({
      id: 'lo-prior-425m',
      ts: now - 86400_000 * 7,
      pstDay: '2026-12-16',
      dayOfWeek: 'Wed',
      isWeekend: todayParts.isWeekend,
      plan: 'PRO',
      model: 'gemini-4-neon',
      chats: 2,
      turns: 60,
      safetyBlocks: 0,
      crashes: 0,
      inTok: 3_900_000,
      outTok: 350_000,
      thinkTok: 0,
      rawTok: 4_250_000,
      w5Tok: 5_650_000,
      attemptedInTok: 0,
      triggerSource: 'rpc_daily_limit',
      reasonText: '',
      ignored: false,
    });
    recomputeLearnedCapsFromLockouts(seed);
    expect(seed.learnedCaps[`PRO::gemini-4-neon::${dayKey}`]).toMatchObject({
      raw: 4_250_000,
      weighted: 5_650_000,
      samples: 1,
    });
    await storage.set(meterKey, seed);

    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(usageMeterPlugin);

    mountModelSelector('gemini-4-neon');
    await manager.boot();
    await flushMutationsAndTimers(100);

    // Open dashboard BEFORE lockout so we verify immediate live refresh
    const dialog = ui.mountedDialogs.get('usage-meter:dashboard');
    patchDialogForJsdom(dialog);
    const hudBody = ui.mountedPanels
      .get('usage-meter:hud')
      ?.querySelector('.asum-hud-body') as HTMLElement | null;
    hudBody?.click();
    expect(dialog?.textContent).toContain('Learned Caps & Lockouts (1)');

    // Trigger a real daily lockout on gemini-4-neon with 0 tracked tokens today
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'hello']]]),
      status: 429,
      resText: JSON.stringify({
        error: { message: 'You have reached your daily limit of requests for this model.' },
      }),
      preDomTokens: 0,
      preModel: 'gemini-4-neon',
      chatId: 'zero-tok-chat',
      chatTitle: 'Zero Tok Chat',
      transport: 'fetch',
    });
    // Only flush microtasks (no 100ms debounce timer needed!) to verify immediate sync
    for (let i = 0; i < 10; i++) await Promise.resolve();

    const persisted = await storage.get<UsageMeterState>(meterKey, createEmptyMeterState());
    expect(persisted.lockouts).toHaveLength(2);
    expect(persisted.lockouts[1]).toMatchObject({
      model: 'gemini-4-neon',
      pstDay: todayParts.dayStr,
      rawTok: 0,
      w5Tok: 0,
      ignored: false,
    });
    // Existing learned cap MUST remain completely unchanged (4.25M, samples = 1)
    expect(persisted.learnedCaps[`PRO::gemini-4-neon::${dayKey}`]).toMatchObject({
      raw: 4_250_000,
      weighted: 5_650_000,
      samples: 1,
    });

    // Dashboard immediately shows Learned Caps & Lockouts (2) and LOCKED TODAY badge
    expect(dialog?.textContent).toContain('Learned Caps & Lockouts (2)');
    expect(dialog?.textContent).toContain('LOCKED TODAY');
    expect(dialog?.textContent).toContain('gemini-4-neon');

    // Toast message is accurate for 0-token lockout and provides Undo
    const toastMock = ui.toast as ReturnType<typeof vi.fn>;
    const lockoutToastCall = toastMock.mock.calls.find(
      (args) => typeof args[0] === 'string' && args[0].includes('Daily lockout noted for gemini-4-neon')
    );
    expect(lockoutToastCall).toBeDefined();
    expect(lockoutToastCall![0]).toContain('0 tokens tracked today (learned cap unchanged)');
    const undoAction = lockoutToastCall![1]?.actions?.find((a: { label: string }) => a.label === 'Undo');
    expect(undoAction).toBeDefined();

    // Clicking Undo removes the 0-token lockout from persisted storage and updates dashboard immediately
    await undoAction.onClick();
    for (let i = 0; i < 10; i++) await Promise.resolve();

    const afterUndo = await storage.get<UsageMeterState>(meterKey, createEmptyMeterState());
    expect(afterUndo.lockouts).toHaveLength(1);
    expect(afterUndo.learnedCaps[`PRO::gemini-4-neon::${dayKey}`]?.raw).toBe(4_250_000);
    expect(dialog?.textContent).toContain('Learned Caps & Lockouts (1)');
    expect(dialog?.textContent).not.toContain('LOCKED TODAY');
  });

  it('backs up corrupted stored state under a timestamped backup key and refuses to overwrite aispp:data:usage-meter:state with empty defaults', async () => {
    const backend = createMemoryBackend();
    const storage = new StorageManager(backend);
    const meterKey = STORAGE_KEYS.dataKey('usage-meter', 'state');

    // Seed corrupted raw string in chrome.storage.local
    const corruptedPayload = '{corrupted-json-payload-with-863-turns';
    await backend.set({ [meterKey]: corruptedPayload });

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(usageMeterPlugin);

    // Mount plan badge + model selector to trigger syncPlanFromDom & turn/lockout mutations
    const badge = document.createElement('span');
    badge.textContent = 'Google AI Pro';
    document.body.appendChild(badge);
    mountModelSelector('gemini-4-neon');

    await manager.boot();
    await flushMutationsAndTimers(450);

    // Attempt to write a turn and a lockout while storage is corrupted
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'hi']]]),
      status: 200,
      resText: JSON.stringify({
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, totalTokenCount: 150 },
      }),
      preDomTokens: 100,
      preModel: 'gemini-4-neon',
      chatId: 'chat-corrupt',
      chatTitle: 'Corrupt Chat',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(200);

    const allStored = await backend.get(null);
    // Original raw key MUST NOT have been overwritten with empty defaults!
    expect(allStored[meterKey]).toBe(corruptedPayload);
    // A timestamped backup copy MUST exist in chrome.storage.local
    const backupKey = Object.keys(allStored).find((k) =>
      /^aispp:data:usage-meter:state_backup_\d+$/.test(k)
    );
    expect(backupKey).toBeDefined();
    expect(allStored[backupKey!]).toBe(corruptedPayload);
    expect(errSpy).toHaveBeenCalled();
  });

  it('attributes DOM lockout to canonical gemini-4-neon instead of spawning a duplicate gemini-neon card', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const meterKey = STORAGE_KEYS.dataKey('usage-meter', 'state');
    const now = Date.now();
    const todayParts = getPacificParts(now, 'pacific');

    const seed = createEmptyMeterState();
    seed.settings.plan = 'PRO';
    seed.turns.push({
      id: 'neon-real-turn',
      ts: now - 30_000,
      pstDay: todayParts.dayStr,
      isWeekend: todayParts.isWeekend,
      model: 'gemini-4-neon',
      chatId: 'session:/',
      chatTitle: 'Neon Chat',
      inTok: 3_600_000,
      outTok: 290_000,
      thinkTok: 0,
      status: 'ok',
      source: 'update_prompt',
      note: '',
    });
    await storage.set(meterKey, seed);

    // Mount realistic sidebar card: title "Gemini Neon" + subtitle "gemini-4-neon" (no whitespace separator)
    const sel = document.createElement('ms-model-selector');
    const titleEl = document.createElement('div');
    titleEl.textContent = 'Gemini Neon';
    const subEl = document.createElement('div');
    subEl.textContent = 'gemini-4-neon';
    const descEl = document.createElement('div');
    descEl.textContent = 'Faster, more intelligent';
    sel.append(titleEl, subEl, descEl);
    document.body.appendChild(sel);
    const runBtn = mountRunButton();

    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(usageMeterPlugin);
    await manager.boot();
    await flushMutationsAndTimers(100);

    // Trigger generation attempt + daily lockout banner
    runBtn.click();
    mountLockoutBanner();
    await flushMutationsAndTimers(450);

    const persisted = await storage.get<UsageMeterState>(meterKey, createEmptyMeterState());
    expect(persisted.lockouts).toHaveLength(1);
    expect(persisted.lockouts[0]).toMatchObject({
      model: 'gemini-4-neon',
      rawTok: 3_890_000,
      turns: 1,
    });
    expect(persisted.lockouts.some((l) => l.model === 'gemini-neon')).toBe(false);

    // Open dashboard: must show ONLY ONE card (gemini-4-neon, LOCKED TODAY, 3.89M) — no bogus gemini-neon card
    const dialog = ui.mountedDialogs.get('usage-meter:dashboard');
    patchDialogForJsdom(dialog);
    const hudBody = ui.mountedPanels
      .get('usage-meter:hud')
      ?.querySelector('.asum-hud-body') as HTMLElement | null;
    hudBody?.click();

    const cards = Array.from(dialog?.querySelectorAll('.asum-meter-item') ?? []);
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain('gemini-4-neon');
    expect(cards[0].textContent).toContain('LOCKED TODAY');
    expect(cards[0].textContent).toContain('3.89M');
    expect(dialog?.textContent).not.toContain('gemini-neon');
  });

  it('safely and idempotently cleans up bogus 0-turn gemini-neon lockouts on load while preserving real gemini-4-neon turns & learned caps', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const meterKey = STORAGE_KEYS.dataKey('usage-meter', 'state');
    const now = Date.now();
    const todayParts = getPacificParts(now, 'pacific');
    const dayKey = todayParts.isWeekend ? 'wkend' : 'wkday';

    const seed = createEmptyMeterState();
    seed.settings.plan = 'PRO';
    seed.turns.push(
      {
        id: 't-canon-1',
        ts: now - 60_000,
        pstDay: todayParts.dayStr,
        isWeekend: todayParts.isWeekend,
        model: 'gemini-4-neon',
        chatId: 'chat-1',
        chatTitle: 'Chat 1',
        inTok: 3_600_000,
        outTok: 290_000,
        thinkTok: 0,
        status: 'ok',
        source: 'update_prompt',
        note: '',
      },
      {
        id: 't-alias-2',
        ts: now - 30_000,
        pstDay: todayParts.dayStr,
        isWeekend: todayParts.isWeekend,
        model: 'gemini-neon',
        chatId: 'chat-1',
        chatTitle: 'Chat 1',
        inTok: 100_000,
        outTok: 10_000,
        thinkTok: 0,
        status: 'ok',
        source: 'dom_fallback',
        note: '',
      }
    );
    seed.lockouts.push(
      {
        id: 'lo-real-1',
        ts: now - 86400_000 * 2,
        pstDay: '2026-12-21',
        dayOfWeek: 'Mon',
        isWeekend: todayParts.isWeekend,
        plan: 'PRO',
        model: 'gemini-4-neon',
        chats: 2,
        turns: 60,
        safetyBlocks: 0,
        crashes: 0,
        inTok: 3_900_000,
        outTok: 350_000,
        thinkTok: 0,
        rawTok: 4_250_000,
        w5Tok: 5_650_000,
        attemptedInTok: 0,
        triggerSource: 'rpc_daily_limit',
        reasonText: '',
        ignored: false,
      },
      {
        id: 'lo-bogus-zero-alias',
        ts: now - 5_000,
        pstDay: todayParts.dayStr,
        dayOfWeek: 'Wed',
        isWeekend: todayParts.isWeekend,
        plan: 'PRO',
        model: 'gemini-neon',
        chats: 0,
        turns: 0,
        safetyBlocks: 0,
        crashes: 0,
        inTok: 0,
        outTok: 0,
        thinkTok: 0,
        rawTok: 0,
        w5Tok: 0,
        attemptedInTok: 0,
        triggerSource: 'dom_lockout_modal',
        reasonText: 'Daily limit',
        ignored: false,
      }
    );
    recomputeLearnedCapsFromLockouts(seed);
    await storage.set(meterKey, seed);

    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(usageMeterPlugin);
    await manager.boot();
    await flushMutationsAndTimers(100);

    const cleaned = await storage.get<UsageMeterState>(meterKey, createEmptyMeterState());
    // Bogus 0-turn gemini-neon lockout dropped; real gemini-4-neon lockout preserved
    expect(cleaned.lockouts.map((l) => l.id)).toEqual(['lo-real-1']);
    // Both real turns preserved and normalized to canonical gemini-4-neon
    expect(cleaned.turns).toHaveLength(2);
    expect(cleaned.turns.every((t) => t.model === 'gemini-4-neon')).toBe(true);
    // Learned cap preserved cleanly at 4.25M
    expect(cleaned.learnedCaps[`PRO::gemini-4-neon::${dayKey}`]).toMatchObject({
      raw: 4_250_000,
      samples: 1,
    });

    // Strictly idempotent on subsequent runs
    expect(canonicalizeMeterStateAliases(cleaned)).toBe(false);
  });

  it('displays LOCKED at 100% with 0 left on HUD (expanded & collapsed) and Dashboard (raw & 5x) when locked below estimated cap', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const meterKey = STORAGE_KEYS.dataKey('usage-meter', 'state');
    const now = Date.now();
    const todayParts = getPacificParts(now, 'pacific');
    const isWeekend = todayParts.isWeekend;

    const seed = createEmptyMeterState();
    seed.settings.plan = 'PRO';
    seed.settings.primaryMetric = 'raw';
    // Prior lockouts produce a learned cap higher than today's locked total (e.g., 4.25M raw / 5.45M 5x)
    seed.lockouts.push(
      {
        id: 'lo-prev-1',
        ts: now - 86400_000 * 3,
        pstDay: '2026-12-18',
        dayOfWeek: 'Fri',
        isWeekend,
        plan: 'PRO',
        model: 'gemini-4-neon',
        chats: 2,
        turns: 50,
        safetyBlocks: 0,
        crashes: 0,
        inTok: 3_950_000,
        outTok: 300_000,
        thinkTok: 0,
        rawTok: 4_250_000,
        w5Tok: 5_450_000,
        attemptedInTok: 0,
        triggerSource: 'rpc_daily_limit',
        reasonText: '',
        ignored: false,
      },
      {
        id: 'lo-today-below-cap',
        ts: now - 5_000,
        pstDay: todayParts.dayStr,
        dayOfWeek: 'Wed',
        isWeekend,
        plan: 'PRO',
        model: 'gemini-4-neon',
        chats: 1,
        turns: 42,
        safetyBlocks: 0,
        crashes: 0,
        inTok: 3_670_000,
        outTok: 300_000,
        thinkTok: 0,
        rawTok: 3_970_000,
        w5Tok: 5_170_000,
        attemptedInTok: 0,
        triggerSource: 'rpc_daily_limit',
        reasonText: 'Daily limit reached',
        ignored: false,
      }
    );
    seed.turns.push({
      id: 't-today-below-cap',
      ts: now - 10_000,
      pstDay: todayParts.dayStr,
      isWeekend,
      model: 'gemini-4-neon',
      chatId: 'chat-locked',
      chatTitle: 'Locked Chat',
      inTok: 3_670_000,
      outTok: 300_000,
      thinkTok: 0,
      status: 'ok',
      source: 'usage_metadata',
      note: '',
    });
    recomputeLearnedCapsFromLockouts(seed);
    // Learned median of 4.25M and 3.97M = 4.11M raw (3.97M / 4.11M = 96.6%, below cap!)
    await storage.set(meterKey, seed);

    mountModelSelector('gemini-4-neon');
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(usageMeterPlugin);
    await manager.boot();
    await flushMutationsAndTimers(100);

    // 1. Expanded HUD pill: shows 100% · LOCKED, 100% red bar, 0 left, never 96.6% or positive left
    const hud = ui.mountedPanels.get('usage-meter:hud')!;
    const hudBar = hud.querySelector('.asum-bar-fill') as HTMLElement | null;
    expect(hudBar?.style.width).toBe('100%');
    expect(hudBar?.className).toContain('asum-fill-crit');
    expect(hud.textContent).toContain('100% · LOCKED');
    expect(hud.textContent).toContain('Locked at 3.97M raw • 0 left');
    expect(hud.textContent).not.toContain('96.6%');
    expect(hud.textContent).not.toMatch(/~\d.*left/);

    // 2. Dashboard model card (Raw view): 100% · LOCKED, 100% bar, honest subtext with 0 left until reset
    const dialog = ui.mountedDialogs.get('usage-meter:dashboard')!;
    patchDialogForJsdom(dialog);
    (hud.querySelector('.asum-hud-body') as HTMLElement | null)?.click();

    const card = dialog.querySelector('.asum-meter-item') as HTMLElement | null;
    expect(card).not.toBeNull();
    const cardBar = card?.querySelector('.asum-bar-fill') as HTMLElement | null;
    expect(cardBar?.style.width).toBe('100%');
    expect(cardBar?.className).toContain('asum-fill-crit');
    expect(card?.textContent).toContain('100% · LOCKED');
    expect(card?.textContent).toContain('Locked at 3.97M raw (est. avg 4.11M) • 0 left until reset');
    expect(card?.textContent).toContain('5x: 5.17M (est. avg 5.31M)');
    expect(card?.textContent).not.toContain('96.6%');
    expect(card?.textContent).not.toMatch(/~\d.*left/);

    // 3. Switch dashboard to 5x Weighted view: still 100% · LOCKED with 5x honest subtext and 0 left
    const toggleMetricBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Switch to 5x')
    );
    expect(toggleMetricBtn).toBeDefined();
    toggleMetricBtn?.click();
    await flushMutationsAndTimers(100);

    const cardW5 = dialog.querySelector('.asum-meter-item') as HTMLElement | null;
    const cardW5Bar = cardW5?.querySelector('.asum-bar-fill') as HTMLElement | null;
    expect(cardW5Bar?.style.width).toBe('100%');
    expect(cardW5?.textContent).toContain('100% · LOCKED');
    expect(cardW5?.textContent).toContain('Locked at 5.17M 5x (est. avg 5.31M) • 0 left until reset');
    expect(cardW5?.textContent).toContain('Raw: 3.97M (est. avg 4.11M)');
    expect(cardW5?.textContent).not.toMatch(/~\d.*left/);

    // 4. Collapsed mini HUD pill: shows LOCKED instead of partial percentage
    const minimizeBtn = hud.querySelector('button[title="Minimize"]') as HTMLButtonElement | null;
    expect(minimizeBtn).not.toBeNull();
    minimizeBtn?.click();
    await flushMutationsAndTimers(150);

    expect(hud.className).toContain('asum-collapsed');
    expect(hud.textContent).toContain('LOCKED');
    expect(hud.textContent).not.toContain('97%');
    expect(hud.textContent).not.toContain('96%');
  });

  it('deduplicates multiple same-day lockouts for the same model so n is not double-weighted in learned caps', async () => {
    const storage = new StorageManager(createMemoryBackend());
    const meterKey = STORAGE_KEYS.dataKey('usage-meter', 'state');
    const now = Date.now();
    const todayParts = getPacificParts(now, 'pacific');
    const dayKey = todayParts.isWeekend ? 'wkend' : 'wkday';

    // Unit-level check on recomputeLearnedCapsFromLockouts with legacy duplicate same-day records
    const dupState = createEmptyMeterState();
    dupState.settings.plan = 'PRO';
    dupState.lockouts = [
      {
        id: 'lo-day1',
        ts: now - 86400_000 * 2,
        pstDay: '2026-12-21',
        dayOfWeek: 'Mon',
        isWeekend: todayParts.isWeekend,
        plan: 'PRO',
        model: 'gemini-4-neon',
        chats: 1,
        turns: 40,
        safetyBlocks: 0,
        crashes: 0,
        inTok: 3_700_000,
        outTok: 300_000,
        thinkTok: 0,
        rawTok: 4_000_000,
        w5Tok: 5_200_000,
        attemptedInTok: 0,
        triggerSource: 'rpc_daily_limit',
        reasonText: '',
        ignored: false,
      },
      {
        id: 'lo-day2-first',
        ts: now - 120_000,
        pstDay: todayParts.dayStr,
        dayOfWeek: 'Wed',
        isWeekend: todayParts.isWeekend,
        plan: 'PRO',
        model: 'gemini-4-neon',
        chats: 1,
        turns: 41,
        safetyBlocks: 0,
        crashes: 0,
        inTok: 3_500_000,
        outTok: 300_000,
        thinkTok: 0,
        rawTok: 3_800_000,
        w5Tok: 5_000_000,
        attemptedInTok: 0,
        triggerSource: 'rpc_daily_limit',
        reasonText: '',
        ignored: false,
      },
      {
        id: 'lo-day2-grace',
        ts: now - 30_000,
        pstDay: todayParts.dayStr,
        dayOfWeek: 'Wed',
        isWeekend: todayParts.isWeekend,
        plan: 'PRO',
        model: 'gemini-4-neon',
        chats: 1,
        turns: 42,
        safetyBlocks: 0,
        crashes: 0,
        inTok: 3_670_000,
        outTok: 300_000,
        thinkTok: 0,
        rawTok: 3_970_000,
        w5Tok: 5_170_000,
        attemptedInTok: 0,
        triggerSource: 'rpc_daily_limit',
        reasonText: '',
        ignored: false,
      },
    ];
    recomputeLearnedCapsFromLockouts(dupState);
    // Must dedupe the two same-day entries into 1 sample (3.97M) + prior day (4.00M) => n=2, median=3.985M
    expect(dupState.learnedCaps[`PRO::gemini-4-neon::${dayKey}`]).toMatchObject({
      samples: 2,
      raw: 3_985_000,
      weighted: 5_185_000,
    });

    // End-to-end check: two live lockouts on the same Pacific day (after a grace-buffer turn slips through)
    // replace the same-day lockout record in place rather than appending a second entry.
    const seed = createEmptyMeterState();
    seed.settings.plan = 'PRO';
    seed.turns.push({
      id: 'turn-initial',
      ts: now - 60_000,
      pstDay: todayParts.dayStr,
      isWeekend: todayParts.isWeekend,
      model: 'gemini-4-neon',
      chatId: 'chat-grace',
      chatTitle: 'Grace Chat',
      inTok: 3_500_000,
      outTok: 300_000,
      thinkTok: 0,
      status: 'ok',
      source: 'usage_metadata',
      note: '',
    });
    await storage.set(meterKey, seed);

    mountModelSelector('gemini-4-neon');
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(usageMeterPlugin);
    await manager.boot();
    await flushMutationsAndTimers(100);

    // First lockout at 3.80M raw
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'first limit']]]),
      status: 429,
      resText: JSON.stringify({
        error: { message: 'You have reached your daily limit of requests for this model.' },
      }),
      preDomTokens: 3_800_000,
      preModel: 'gemini-4-neon',
      chatId: 'chat-grace',
      chatTitle: 'Grace Chat',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(150);

    let persisted = await storage.get<UsageMeterState>(meterKey, createEmptyMeterState());
    expect(persisted.lockouts).toHaveLength(1);
    expect(persisted.lockouts[0]).toMatchObject({
      model: 'gemini-4-neon',
      pstDay: todayParts.dayStr,
      rawTok: 3_800_000,
    });
    expect(persisted.learnedCaps[`PRO::gemini-4-neon::${dayKey}`]).toMatchObject({
      samples: 1,
      raw: 3_800_000,
    });

    // Grace-buffer turn slips through (+170K => 3.97M raw)
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'short grace turn']]]),
      status: 200,
      resText: JSON.stringify({
        usageMetadata: {
          promptTokenCount: 150_000,
          candidatesTokenCount: 20_000,
          totalTokenCount: 170_000,
        },
      }),
      preDomTokens: 150_000,
      preModel: 'gemini-4-neon',
      chatId: 'chat-grace',
      chatTitle: 'Grace Chat',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(150);

    // Second daily lockout hits on the same Pacific day
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: 'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent',
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'second limit']]]),
      status: 429,
      resText: JSON.stringify({
        error: { message: 'You have reached your daily limit of requests for this model.' },
      }),
      preDomTokens: 170_000,
      preModel: 'gemini-4-neon',
      chatId: 'chat-grace',
      chatTitle: 'Grace Chat',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(150);

    persisted = await storage.get<UsageMeterState>(meterKey, createEmptyMeterState());
    // Still ONLY 1 lockout entry for today, updated to 3.97M raw, with n = 1!
    expect(persisted.lockouts).toHaveLength(1);
    expect(persisted.lockouts[0]).toMatchObject({
      model: 'gemini-4-neon',
      pstDay: todayParts.dayStr,
      rawTok: 3_970_000,
      turns: 2,
    });
    expect(persisted.learnedCaps[`PRO::gemini-4-neon::${dayKey}`]).toMatchObject({
      samples: 1,
      raw: 3_970_000,
    });
  });
});

describe('Usage Meter user-canceled turn tracking', () => {
  let manager: PluginManager | null = null;
  let storage: StorageManager;
  let bus: EventBus;
  let ui: ReturnType<typeof createMockUi>;
  const GEN_URL =
    'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent';

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.textContent = '';
    storage = new StorageManager(createMemoryBackend());
    bus = new EventBus();
    ui = createMockUi();
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('usage-meter', false);
      manager = null;
    }
    document.body.textContent = '';
    vi.useRealTimers();
  });

  async function boot(): Promise<void> {
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(usageMeterPlugin);
    await manager.boot();
  }

  async function readState(): Promise<UsageMeterState> {
    return await storage.get<UsageMeterState>(
      STORAGE_KEYS.dataKey('usage-meter', 'state'),
      createEmptyMeterState()
    );
  }

  function emitGenerate(
    inTok: number,
    outTok: number,
    thinkTok: number,
    status = 200,
    extra: Record<string, unknown> = {}
  ): void {
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: GEN_URL,
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'hi']]]),
      status,
      resText: JSON.stringify({
        usageMetadata: {
          promptTokenCount: inTok,
          candidatesTokenCount: outTok,
          thoughtsTokenCount: thinkTok,
        },
        ...extra,
      }),
      preDomTokens: null,
      preModel: 'gemini-4-neon',
      chatId: 'cancel-chat-1',
      chatTitle: 'Cancel Chat',
      transport: 'fetch',
    });
  }

  function emitAbort(): void {
    bus.emit('net:aborted', {
      url: GEN_URL,
      ts: Date.now(),
      chatId: 'cancel-chat-1',
      transport: 'fetch',
    });
  }

  it('tags a 0-out / thinking-only turn after a network abort as canceled, then logs the next turn as ok', async () => {
    mountModelSelector('gemini-4-neon');
    await boot();
    emitAbort();
    emitGenerate(5000, 0, 668);
    await flushMutationsAndTimers(200);
    emitGenerate(5200, 40, 10);
    await flushMutationsAndTimers(200);

    const turns = (await readState()).turns;
    expect(turns.map((t) => t.status)).toEqual(['canceled', 'ok']);
    expect(turns[0].thinkTok).toBe(668);
  });

  it('tags a mid-reply stop (>0 out) as canceled via the adapter Stop-button click', async () => {
    mountModelSelector('gemini-4-neon');
    await boot();
    const wrap = document.createElement('ms-run-button');
    const btn = document.createElement('button');
    btn.setAttribute('aria-label', 'Stop');
    btn.textContent = 'Stop';
    btn.getBoundingClientRect = () => ({ width: 40, height: 20 }) as DOMRect;
    wrap.appendChild(btn);
    document.body.appendChild(wrap);
    expect(aistudioAdapter.selectors.isStopButtonElement(btn)).toBe(true);

    btn.click();
    emitGenerate(6000, 120, 30);
    await flushMutationsAndTimers(200);

    const turns = (await readState()).turns;
    expect(turns).toHaveLength(1);
    expect(turns[0].status).toBe('canceled');
    expect(turns[0].outTok).toBe(120);
  });

  it('does not treat a non-stop button click as a cancel', async () => {
    mountModelSelector('gemini-4-neon');
    await boot();
    const btn = document.createElement('button');
    btn.textContent = 'Run';
    btn.getBoundingClientRect = () => ({ width: 40, height: 20 }) as DOMRect;
    document.body.appendChild(btn);
    btn.click();
    emitGenerate(6100, 90, 10);
    await flushMutationsAndTimers(200);
    expect((await readState()).turns[0].status).toBe('ok');
  });

  it('keeps genuine safety blocks as safety when there is no cancel signal', async () => {
    mountModelSelector('gemini-4-neon');
    await boot();
    emitGenerate(7000, 0, 0, 200, { candidates: [{ finishReason: 'SAFETY' }] });
    await flushMutationsAndTimers(200);
    emitGenerate(7100, 0, 0);
    await flushMutationsAndTimers(200);
    const statuses = (await readState()).turns.map((t) => t.status);
    expect(statuses).toEqual(['safety_block', 'safety_block']);
  });

  it('expires the cancel window after 15 seconds', async () => {
    mountModelSelector('gemini-4-neon');
    await boot();
    emitAbort();
    await vi.advanceTimersByTimeAsync(16_000);
    emitGenerate(7200, 50, 5);
    await flushMutationsAndTimers(200);
    expect((await readState()).turns[0].status).toBe('ok');
  });

  it('does not let a cancel mask an HTTP 429 quota lockout or 5xx error', async () => {
    mountModelSelector('gemini-4-neon');
    await boot();
    emitAbort();
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: GEN_URL,
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'hi']]]),
      status: 429,
      resText: JSON.stringify({
        error: {
          code: 8,
          status: 'RESOURCE_EXHAUSTED',
          message:
            'Quota exceeded: you have reached the daily limit of requests for this model (resets in 4 hours, 12 minutes).',
        },
      }),
      preDomTokens: 8000,
      preModel: 'gemini-4-neon',
      chatId: 'cancel-chat-1',
      chatTitle: 'Cancel Chat',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(200);
    let st = await readState();
    expect(st.lockouts).toHaveLength(1);
    expect(st.turns.some((t) => t.status === 'canceled')).toBe(false);

    emitAbort();
    emitGenerate(8100, 0, 0, 503);
    await flushMutationsAndTimers(200);
    st = await readState();
    expect(st.turns.map((t) => t.status)).toEqual(['crash_5xx']);
  });

  it('counts canceled tokens toward totals and canceledCount, never safetyBlocks', () => {
    const state = createEmptyMeterState();
    state.settings.plan = 'ULTRA';
    const now = Date.now();
    state.turns.push({
      id: 'turn-c1',
      ts: now,
      pstDay: getPacificParts(now, state.settings.timezoneMode).dayStr,
      isWeekend: false,
      model: 'gemini-4-neon',
      chatId: 'cancel-chat-1',
      chatTitle: 'Cancel Chat',
      inTok: 10_000,
      outTok: 0,
      thinkTok: 668,
      status: 'canceled',
      source: 'usage_metadata',
      note: '',
    });
    const an = computeAnalytics(state);
    const b = an.todayCombined;
    expect(b.turns).toBe(1);
    expect(b.rawTok).toBe(10_668);
    expect(b.w5Tok).toBe(10_000 + 5 * 668);
    expect(b.costUncached).toBeGreaterThan(0);
    expect(b.canceledCount).toBe(1);
    expect(b.safetyBlocks).toBe(0);
    expect(b.crashes).toBe(0);
    const cap = resolveCapForModel(state, 'ULTRA', 'gemini-4-neon', false);
    expect(b.rawTok / cap.raw).toBeGreaterThan(0);
  });

  it('preserves canceled turns through parseAndValidateMeterState across reload', () => {
    const state = createEmptyMeterState();
    state.turns.push({
      id: 'turn-c2',
      ts: 1_700_000_000_000,
      pstDay: '2026-12-24',
      isWeekend: false,
      model: 'gemini-4-neon',
      chatId: 'cancel-chat-1',
      chatTitle: 'Cancel Chat',
      inTok: 100,
      outTok: 5,
      thinkTok: 0,
      status: 'canceled',
      source: 'update_prompt',
      note: '',
    });
    const res = parseAndValidateMeterState(JSON.parse(JSON.stringify(state)));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.state.turns[0].status).toBe('canceled');
  });
});

describe('Usage Meter network-drift anomaly threshold & reconciliation', () => {
  let manager: PluginManager | null = null;
  let storage: StorageManager;
  let bus: EventBus;
  let ui: ReturnType<typeof createMockUi>;
  const GEN_URL =
    'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent';
  const UPDATE_URL =
    'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/UpdatePrompt';

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.textContent = '';
    storage = new StorageManager(createMemoryBackend());
    bus = new EventBus();
    ui = createMockUi();
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('usage-meter', false);
      manager = null;
    }
    document.body.textContent = '';
    vi.useRealTimers();
  });

  function mountTokenCounter(tokens: number): HTMLElement {
    let el = document.querySelector<HTMLElement>('.v3-token-count-value');
    if (!el) {
      const wrap = document.createElement('ms-token-count');
      el = document.createElement('span');
      el.className = 'v3-token-count-value';
      wrap.appendChild(el);
      document.body.appendChild(wrap);
    }
    el.textContent = `${tokens.toLocaleString()} / 1,048,576`;
    return el;
  }

  async function triggerDomFallbackTurn(
    runBtn: HTMLButtonElement,
    nextTokens: number
  ): Promise<void> {
    await flushMutationsAndTimers(3000);
    runBtn.click();
    await flushMutationsAndTimers(200);
    mountTokenCounter(nextTokens);
    await flushMutationsAndTimers(4600);
  }

  it('warns only at >= 3 consecutive unreconciled dom_fallback turns and clears on UpdatePrompt/GenerateContent reconciliation', async () => {
    mountModelSelector('gemini-4-neon');
    const runBtn = mountRunButton();
    mountTokenCounter(1000);

    const health = new HealthMonitor();
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter, health });
    manager.register(usageMeterPlugin);
    await manager.boot();
    await flushMutationsAndTimers(500);

    const hasNetworkDrift = (): boolean =>
      health
        .getSummary()
        .anomalies.some((a) => a.id === 'usage-meter:network-drift');

    // Turn 1: unreconciled dom_fallback -> no warning yet
    await triggerDomFallbackTurn(runBtn, 1500);
    expect(hasNetworkDrift()).toBe(false);

    // Turn 2: 2nd consecutive unreconciled dom_fallback -> still no warning (threshold is 3)
    await triggerDomFallbackTurn(runBtn, 2200);
    expect(hasNetworkDrift()).toBe(false);

    // Reconcile Turn 2 via UpdatePrompt -> resets consecutive counter cleanly
    const nowSec = Math.floor(Date.now() / 1000);
    const updatePayload = JSON.stringify([
      'prompts/session:/',
      null,
      null,
      [null, null, 'models/gemini-4-neon'],
      ['Drift Test Chat'],
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      [
        [
          ['hello', null, null, null, null, null, null, null, 'user', null, null, null, null, null, null, null, null, null, 1800],
          ['world', null, null, null, null, null, null, null, 'model', null, null, null, null, null, null, null, null, null, 400, false, null, null, null, null, null, null, null, null, null, null, null, null, [nowSec]],
        ],
      ],
    ]);
    bus.emit('net:rpc-complete', {
      kind: 'update_prompt',
      url: UPDATE_URL,
      reqBodyText: '',
      status: 200,
      resText: updatePayload,
      preDomTokens: null,
      preModel: 'gemini-4-neon',
      chatId: 'session:/',
      chatTitle: 'Drift Test Chat',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(200);
    expect(hasNetworkDrift()).toBe(false);

    // Two more dom_fallback turns after reconciliation must NOT trigger drift (counter was reset to 0)
    await triggerDomFallbackTurn(runBtn, 3000);
    await triggerDomFallbackTurn(runBtn, 3800);
    expect(hasNetworkDrift()).toBe(false);

    // Third consecutive unreconciled dom_fallback turn DOES trigger usage-meter:network-drift
    await triggerDomFallbackTurn(runBtn, 4600);
    expect(hasNetworkDrift()).toBe(true);

    // A real GenerateContent network capture clears usage-meter:network-drift cleanly
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: GEN_URL,
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'hi']]]),
      status: 200,
      resText: JSON.stringify({
        usageMetadata: {
          promptTokenCount: 4700,
          candidatesTokenCount: 250,
          thoughtsTokenCount: 0,
        },
      }),
      preDomTokens: 4600,
      preModel: 'gemini-4-neon',
      chatId: 'session:/',
      chatTitle: 'Drift Test Chat',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(200);
    expect(hasNetworkDrift()).toBe(false);
  });
});

describe('Usage Meter editable per-model API pricing', () => {
  let manager: PluginManager | null = null;
  let storage: StorageManager;
  let bus: EventBus;
  let ui: ReturnType<typeof createMockUi>;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.textContent = '';
    storage = new StorageManager(createMemoryBackend());
    bus = new EventBus();
    ui = createMockUi();
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('usage-meter', false);
      manager = null;
    }
    document.body.textContent = '';
    vi.useRealTimers();
  });

  it('applies custom pricing overrides to turn costs, daily Est. API Value, ~75% cache, and Billing Audit with alias normalization', () => {
    const fixedDate = new Date('2026-12-21T16:30:00Z');
    const today = getPacificParts(fixedDate, 'pacific').dayStr;

    // Alias lookup: customPricing keyed by "gemini-neon" applies to "gemini-4-neon" and vice versa
    const customMap = {
      'gemini-neon': { inputPer1M: 6.0, outputPer1M: 30.0 },
    };
    const resolved = getModelPricing('gemini-4-neon', customMap);
    expect(resolved.isCustom).toBe(true);
    expect(resolved.inputPer1M).toBe(6.0);
    expect(resolved.outputPer1M).toBe(30.0);
    // Preserves neon's 5% cached input ratio (0.15 / 3.0 = 0.05 -> 6.0 * 0.05 = 0.30)
    expect(resolved.cachedInputPer1M).toBeCloseTo(0.3, 6);

    const aliasResolved = getModelPricing('gemini-neon', {
      'gemini-4-neon': { inputPer1M: 6.0, outputPer1M: 30.0 },
    });
    expect(aliasResolved.isCustom).toBe(true);
    expect(aliasResolved.inputPer1M).toBe(6.0);
    expect(aliasResolved.outputPer1M).toBe(30.0);

    // Turn cost calculation: 1M in, 500K out, 500K think -> 1M * $6 + 1M * $30 = $36 uncached
    const turnCosts = computeCosts('gemini-neon', 1_000_000, 500_000, 500_000, customMap);
    expect(turnCosts.costUncached).toBeCloseTo(36.0, 6);
    // ~75% cache: (0.25 * $6 + 0.75 * $0.30) + $30 = $1.50 + $0.225 + $30 = $31.725
    expect(turnCosts.costCached75).toBeCloseTo(31.725, 6);

    // Full analytics check (Today + History & Billing Audit)
    const state = createEmptyMeterState();
    state.settings.billingStart = '2026-12-01';
    state.turns.push({
      id: 'price-t1',
      ts: fixedDate.getTime(),
      pstDay: today,
      isWeekend: false,
      model: 'gemini-neon',
      chatId: 'pricing-chat-1',
      chatTitle: 'Pricing Chat',
      inTok: 1_000_000,
      outTok: 500_000,
      thinkTok: 500_000,
      status: 'ok',
      source: 'usage_metadata',
      note: '',
    });

    // Built-in default pricing first: 1M * $3 + 1M * $15 = $18 uncached
    const defaultAn = computeAnalytics(state, fixedDate);
    expect(defaultAn.todayCombined.costUncached).toBeCloseTo(18.0, 6);
    expect(defaultAn.todayCombined.costCached75).toBeCloseTo(15.8625, 6);
    expect(defaultAn.inCycle.costUncached).toBeCloseTo(18.0, 6);

    // Apply custom override -> doubles immediately everywhere
    state.settings.customPricing = {
      'gemini-4-neon': { inputPer1M: 6.0, outputPer1M: 30.0 },
    };
    const customAn = computeAnalytics(state, fixedDate);
    expect(customAn.todayCombined.costUncached).toBeCloseTo(36.0, 6);
    expect(customAn.todayCombined.costCached75).toBeCloseTo(31.725, 6);
    expect(customAn.todayByModel['gemini-4-neon'].costUncached).toBeCloseTo(36.0, 6);
    expect(customAn.inCycle.costUncached).toBeCloseTo(36.0, 6);
    expect(customAn.inCycle.costCached75).toBeCloseTo(31.725, 6);

    // Removing/resetting custom override cleanly falls back to built-in default
    delete state.settings.customPricing['gemini-4-neon'];
    const resetPricing = getModelPricing('gemini-4-neon', state.settings.customPricing);
    expect(resetPricing.isCustom).toBe(false);
    expect(resetPricing.inputPer1M).toBe(3.0);
    expect(resetPricing.outputPer1M).toBe(15.0);

    const resetAn = computeAnalytics(state, fixedDate);
    expect(resetAn.todayCombined.costUncached).toBeCloseTo(18.0, 6);
    expect(resetAn.todayCombined.costCached75).toBeCloseTo(15.8625, 6);
  });

  it('parseAndValidateMeterState preserves valid customPricing, normalizes aliases, drops invalid/negative values, and stays backward-compatible', () => {
    // Backward compatibility: older saved state without customPricing
    const legacy = createEmptyMeterState();
    delete legacy.settings.customPricing;
    const legacyRes = parseAndValidateMeterState(JSON.parse(JSON.stringify(legacy)));
    expect(legacyRes.ok).toBe(true);
    if (legacyRes.ok) {
      expect(legacyRes.state.settings.customPricing).toEqual({});
    }

    // Mix of valid, alias, negative, NaN, and malformed entries
    const mixedRaw = {
      ...createEmptyMeterState(),
      settings: {
        ...createEmptyMeterState().settings,
        customPricing: {
          'gemini-neon': { inputPer1M: 4.5, outputPer1M: 22.5 },
          'gemini-2.5-pro': { inputPer1M: 1.25, outputPer1M: 10, cachedInputPer1M: 0.1 },
          'gemini-4-hydrogen': { inputPer1M: -2, outputPer1M: 7.5 },
          'gemini-2.5-flash': { inputPer1M: Number.NaN, outputPer1M: 3.75 },
          'gemini-4-carbon': { inputPer1M: 4, outputPer1M: -1 },
          'gemini-4-argon': { inputPer1M: Number.POSITIVE_INFINITY, outputPer1M: 20 },
          'gemini-5-zero': { inputPer1M: 0, outputPer1M: 0 },
          'bad-null': null,
          'bad-str': 'invalid',
        },
      },
    };
    const parsed = parseAndValidateMeterState(mixedRaw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.state.settings.customPricing).toEqual({
        'gemini-4-neon': { inputPer1M: 4.5, outputPer1M: 22.5 },
        'gemini-2.5-pro': { inputPer1M: 1.25, outputPer1M: 10, cachedInputPer1M: 0.1 },
        'gemini-5-zero': { inputPer1M: 0, outputPer1M: 0 },
      });
    }
  });

  it('renders Model API Pricing in Settings, persists edits/add/reset, and recalculates Live + History views immediately', async () => {
    const now = Date.now();
    const today = getPacificParts(now, 'pacific').dayStr;
    const seed = createEmptyMeterState();
    seed.settings.billingStart = today;
    seed.turns.push({
      id: 'ui-pricing-turn-1',
      ts: now,
      pstDay: today,
      isWeekend: false,
      model: 'gemini-helium',
      chatId: 'chat-ui-pricing',
      chatTitle: 'UI Pricing Chat',
      inTok: 1_000_000,
      outTok: 0,
      thinkTok: 0,
      status: 'ok',
      source: 'usage_metadata',
      note: '',
    });
    const meterKey = STORAGE_KEYS.dataKey('usage-meter', 'state');
    await storage.set(meterKey, seed);

    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(usageMeterPlugin);
    await manager.boot();
    await flushMutationsAndTimers(100);

    const dlg = ui.mountedDialogs.get('usage-meter:dashboard');
    expect(dlg).toBeDefined();
    if (!dlg) return;
    dlg.showModal = vi.fn(() => dlg.setAttribute('open', ''));
    dlg.close = vi.fn(() => dlg.removeAttribute('open'));

    // Open dashboard via HUD click -> defaults to Live tab showing $1.50 (Dec 2026 gemini-helium rate)
    const hudBody = ui.mountedPanels.get('usage-meter:hud')?.querySelector<HTMLElement>('.asum-hud-body');
    hudBody?.click();
    expect(dlg.textContent).toContain('$1.50');

    // Switch to Settings tab
    const settingsTab = Array.from(dlg.querySelectorAll<HTMLButtonElement>('.asum-tab')).find(
      (b) => b.textContent === 'Settings'
    );
    settingsTab?.click();

    const pricingSection = dlg.querySelector<HTMLElement>('[data-section="model-api-pricing"]');
    expect(pricingSection).not.toBeNull();

    // Recently used model (gemini-helium) must be sorted first at the top of the pricing list
    const rows = Array.from(dlg.querySelectorAll<HTMLElement>('[data-pricing-model]'));
    expect(rows[0]?.getAttribute('data-pricing-model')).toBe('gemini-helium');

    // Edit gemini-helium In ($/1M) from 1.50 -> 10.00
    const heliumIn = rows[0].querySelector<HTMLInputElement>(
      'input[aria-label="gemini-helium input price per 1M tokens"]'
    );
    expect(heliumIn).not.toBeNull();
    if (heliumIn) {
      heliumIn.value = '10';
      heliumIn.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await flushMutationsAndTimers(100);

    // Persisted state should have customPricing['gemini-helium'] and show Custom badge + Reset All Pricing
    let persisted = await storage.get<UsageMeterState>(meterKey, createEmptyMeterState());
    expect(persisted.settings.customPricing?.['gemini-helium']).toEqual({
      inputPer1M: 10,
      outputPer1M: 7.5,
    });
    expect(dlg.textContent).toContain('Reset All Pricing');

    // Add a newly released model via "+ Add Model"
    const addModelInput = dlg.querySelector<HTMLInputElement>(
      'input[aria-label="Add custom pricing model ID"]'
    );
    const addInInput = dlg.querySelector<HTMLInputElement>(
      'input[aria-label="New model input price per 1M tokens"]'
    );
    const addOutInput = dlg.querySelector<HTMLInputElement>(
      'input[aria-label="New model output and thinking price per 1M tokens"]'
    );
    const addBtn = Array.from(dlg.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === 'Add'
    );
    if (addModelInput && addInInput && addOutInput && addBtn) {
      addModelInput.value = 'gemini-5-preview';
      addInInput.value = '2.5';
      addOutInput.value = '12.5';
      addBtn.click();
    }
    await flushMutationsAndTimers(100);

    persisted = await storage.get<UsageMeterState>(meterKey, createEmptyMeterState());
    expect(persisted.settings.customPricing?.['gemini-5-preview']).toEqual({
      inputPer1M: 2.5,
      outputPer1M: 12.5,
    });

    // Switch back to Live Today Meter -> Est. API Value Today must immediately reflect $10.00!
    const liveTab = Array.from(dlg.querySelectorAll<HTMLButtonElement>('.asum-tab')).find(
      (b) => b.textContent === 'Live Today Meter'
    );
    liveTab?.click();
    expect(dlg.textContent).toContain('$10.00');

    // Switch to History & Billing Audit -> must also reflect $10.00 and $10/$7.5 rate!
    const historyTab = Array.from(dlg.querySelectorAll<HTMLButtonElement>('.asum-tab')).find(
      (b) => b.textContent === 'History & Billing Audit'
    );
    historyTab?.click();
    expect(dlg.textContent).toContain('$10.00');
    expect(dlg.textContent).toContain('$10/$7.5');

    // Switch back to Settings and click "Reset All Pricing"
    Array.from(dlg.querySelectorAll<HTMLButtonElement>('.asum-tab'))
      .find((b) => b.textContent === 'Settings')
      ?.click();
    const resetAllBtn = Array.from(dlg.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === 'Reset All Pricing'
    );
    resetAllBtn?.click();
    await flushMutationsAndTimers(100);

    persisted = await storage.get<UsageMeterState>(meterKey, createEmptyMeterState());
    expect(persisted.settings.customPricing).toEqual({});
  });

  it('uses verified December 2026 default model pricing rates and validates bulk JSON pricing import/export strictly', () => {
    // 5 corrected December 2026 official rates
    expect(getDefaultModelPricing('gemini-helium')).toMatchObject({
      inputPer1M: 1.5,
      outputPer1M: 7.5,
    });
    expect(getDefaultModelPricing('gemini-omni-1.2-flash')).toMatchObject({
      inputPer1M: 1.5,
      outputPer1M: 9.0,
    });
    expect(getDefaultModelPricing('gemini-2.5-pro')).toMatchObject({
      inputPer1M: 1.25,
      outputPer1M: 10.0,
    });
    expect(getDefaultModelPricing('gemini-2.5-flash')).toMatchObject({
      inputPer1M: 0.3,
      outputPer1M: 2.5,
    });
    expect(getDefaultModelPricing('gemini-2.5-flash-lite')).toMatchObject({
      inputPer1M: 0.1,
      outputPer1M: 0.4,
    });

    // Kept rates + gemini-3.8-flash Jan 1, 2027 note
    expect(getDefaultModelPricing('gemini-4-neon')).toMatchObject({ inputPer1M: 3.0, outputPer1M: 15.0 });
    expect(getDefaultModelPricing('gemini-4-hydrogen')).toMatchObject({ inputPer1M: 1.5, outputPer1M: 7.5 });
    expect(getDefaultModelPricing('gemini-4-carbon')).toMatchObject({ inputPer1M: 4.0, outputPer1M: 20.0 });
    expect(getDefaultModelPricing('gemini-4-argon')).toMatchObject({ inputPer1M: 4.0, outputPer1M: 20.0 });
    expect(getDefaultModelPricing('gemini-3.8-flash')).toMatchObject({ inputPer1M: 0.75, outputPer1M: 3.75 });
    expect(MODEL_PRICING_NOTES['gemini-3.8-flash']).toContain('$1.50 / $7.50');
    expect(MODEL_PRICING_NOTES['gemini-3.8-flash']).toContain('Jan 1, 2027');

    // Serialize default table cleanly
    const serialized = serializePricingMapToJson(CORE_PRICING_MODELS, {});
    const roundTrip = parseAndValidatePricingJson(serialized);
    expect(roundTrip.ok).toBe(true);
    if (roundTrip.ok) {
      expect(roundTrip.totalModels).toBe(CORE_PRICING_MODELS.length);
      expect(roundTrip.customCount).toBe(0);
      expect(roundTrip.customPricing).toEqual({});
    }

    // Valid mixed update: unchanged rates stay Default, modified & new rates become Custom
    const mixedJson = JSON.stringify({
      'gemini-helium': { input: 1.5, output: 7.5 },
      'gemini-2.5-pro': { input: 2.25, output: 11.0 },
      'gemini-5-custom': { inputPer1M: 0.5, outputPer1M: 2.0 },
    });
    const mixedRes = parseAndValidatePricingJson(mixedJson);
    expect(mixedRes.ok).toBe(true);
    if (mixedRes.ok) {
      expect(mixedRes.totalModels).toBe(3);
      expect(mixedRes.customCount).toBe(2);
      expect(mixedRes.customPricing).toEqual({
        'gemini-2.5-pro': { inputPer1M: 2.25, outputPer1M: 11.0 },
        'gemini-5-custom': { inputPer1M: 0.5, outputPer1M: 2.0 },
      });
    }

    // Rejects invalid JSON, non-objects, negative/NaN/non-number rates, and empty/forbidden IDs
    expect(parseAndValidatePricingJson('{bad json').ok).toBe(false);
    expect(parseAndValidatePricingJson('[]').ok).toBe(false);
    expect(parseAndValidatePricingJson('null').ok).toBe(false);
    expect(parseAndValidatePricingJson(JSON.stringify({ '': { input: 1, output: 2 } })).ok).toBe(false);
    expect(parseAndValidatePricingJson(JSON.stringify({ '   ': { input: 1, output: 2 } })).ok).toBe(false);
    expect(parseAndValidatePricingJson('{"__proto__": {"input": 1, "output": 2}}').ok).toBe(false);
    expect(
      parseAndValidatePricingJson(JSON.stringify({ 'gemini-helium': { input: -1, output: 7.5 } })).ok
    ).toBe(false);
    expect(
      parseAndValidatePricingJson(JSON.stringify({ 'gemini-helium': { input: '1.5', output: 7.5 } })).ok
    ).toBe(false);
    expect(
      parseAndValidatePricingJson(JSON.stringify({ 'gemini-helium': { input: 1.5 } })).ok
    ).toBe(false);
  });

  it('supports inline Bulk JSON Edit / Import / Export panel in Model API Pricing without overwriting on error', async () => {
    const now = Date.now();
    const today = getPacificParts(now, 'pacific').dayStr;
    const seed = createEmptyMeterState();
    seed.settings.billingStart = today;
    seed.turns.push({
      id: 'json-pricing-turn-1',
      ts: now,
      pstDay: today,
      isWeekend: false,
      model: 'gemini-2.5-pro',
      chatId: 'chat-json-pricing',
      chatTitle: 'Project Alpha Pricing',
      inTok: 1_000_000,
      outTok: 0,
      thinkTok: 0,
      status: 'ok',
      source: 'usage_metadata',
      note: '',
    });
    const meterKey = STORAGE_KEYS.dataKey('usage-meter', 'state');
    await storage.set(meterKey, seed);

    const clipboardWrite = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardWrite },
    });

    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(usageMeterPlugin);
    await manager.boot();
    await flushMutationsAndTimers(100);

    const dlg = ui.mountedDialogs.get('usage-meter:dashboard')!;
    dlg.showModal = vi.fn(() => dlg.setAttribute('open', ''));
    dlg.close = vi.fn(() => dlg.removeAttribute('open'));

    ui.mountedPanels.get('usage-meter:hud')?.querySelector<HTMLElement>('.asum-hud-body')?.click();
    // Initial default for gemini-2.5-pro is $1.25 / 1M input
    expect(dlg.textContent).toContain('$1.25');

    // Open Settings tab
    Array.from(dlg.querySelectorAll<HTMLButtonElement>('.asum-tab'))
      .find((b) => b.textContent === 'Settings')
      ?.click();

    // Verify gemini-3.8-flash Jan 1, 2027 inline note is displayed
    const flash38Row = dlg.querySelector<HTMLElement>('[data-pricing-model="gemini-3.8-flash"]');
    expect(flash38Row?.textContent).toContain('Jan 1, 2027');

    // Open Edit JSON panel
    const editJsonBtn = Array.from(dlg.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === 'Edit JSON'
    );
    editJsonBtn?.click();

    const textarea = dlg.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Bulk model API pricing JSON"]'
    );
    expect(textarea).not.toBeNull();
    expect(textarea?.value).toContain('"gemini-2.5-pro"');

    // Copy JSON button copies current textarea contents
    Array.from(dlg.querySelectorAll<HTMLButtonElement>('button'))
      .find((b) => b.textContent === 'Copy JSON')
      ?.click();
    expect(clipboardWrite).toHaveBeenCalledWith(textarea?.value);

    // Invalid JSON shows inline error and does NOT overwrite saved pricing
    if (textarea) {
      textarea.value = '{"gemini-2.5-pro": {"input": -5, "output": 10}}';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    Array.from(dlg.querySelectorAll<HTMLButtonElement>('button'))
      .find((b) => b.textContent === 'Apply JSON')
      ?.click();
    await flushMutationsAndTimers(50);

    const errBox = dlg.querySelector<HTMLElement>('.asum-pricing-json-error');
    expect(errBox?.hidden).toBe(false);
    expect(errBox?.textContent).toContain('invalid input rate');
    let persisted = await storage.get<UsageMeterState>(meterKey, createEmptyMeterState());
    expect(persisted.settings.customPricing).toEqual({});

    // Valid JSON updates only modified models to Custom, keeps unchanged models Default, and recalculates costs
    if (textarea) {
      textarea.value = JSON.stringify(
        {
          'gemini-2.5-pro': { input: 2.5, output: 10 },
          'gemini-helium': { input: 1.5, output: 7.5 },
        },
        null,
        2
      );
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    Array.from(dlg.querySelectorAll<HTMLButtonElement>('button'))
      .find((b) => b.textContent === 'Apply JSON')
      ?.click();
    await flushMutationsAndTimers(100);

    persisted = await storage.get<UsageMeterState>(meterKey, createEmptyMeterState());
    expect(persisted.settings.customPricing).toEqual({
      'gemini-2.5-pro': { inputPer1M: 2.5, outputPer1M: 10 },
    });
    expect(dlg.querySelector('.asum-pricing-json-status')?.textContent).toContain('Applied 2 models');

    const proRow = dlg.querySelector<HTMLElement>('[data-pricing-model="gemini-2.5-pro"]');
    const heliumRow = dlg.querySelector<HTMLElement>('[data-pricing-model="gemini-helium"]');
    expect(proRow?.textContent).toContain('Custom');
    expect(heliumRow?.textContent).toContain('Default');

    // Live tab immediately recalculates to $2.50
    Array.from(dlg.querySelectorAll<HTMLButtonElement>('.asum-tab'))
      .find((b) => b.textContent === 'Live Today Meter')
      ?.click();
    expect(dlg.textContent).toContain('$2.50');

    // Reset All to Defaults & Close inside JSON panel
    Array.from(dlg.querySelectorAll<HTMLButtonElement>('.asum-tab'))
      .find((b) => b.textContent === 'Settings')
      ?.click();
    Array.from(dlg.querySelectorAll<HTMLButtonElement>('button'))
      .find((b) => b.textContent === 'Reset All to Defaults')
      ?.click();
    await flushMutationsAndTimers(100);
    persisted = await storage.get<UsageMeterState>(meterKey, createEmptyMeterState());
    expect(persisted.settings.customPricing).toEqual({});

    Array.from(dlg.querySelectorAll<HTMLButtonElement>('button'))
      .find((b) => b.textContent === 'Close')
      ?.click();
    expect(dlg.querySelector('[data-section="model-pricing-json-editor"]')).toBeNull();
  });
});

describe('Usage Meter grace-buffer turn status classification', () => {
  let manager: PluginManager | null = null;
  let storage: StorageManager;
  let bus: EventBus;
  let ui: ReturnType<typeof createMockUi>;
  const GEN_URL =
    'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent';
  const UPDATE_URL =
    'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/UpdatePrompt';

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.textContent = '';
    storage = new StorageManager(createMemoryBackend());
    bus = new EventBus();
    ui = createMockUi();
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('usage-meter', false);
      manager = null;
    }
    document.body.textContent = '';
    vi.useRealTimers();
  });

  async function boot(): Promise<void> {
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(usageMeterPlugin);
    await manager.boot();
  }

  async function readState(): Promise<UsageMeterState> {
    return await storage.get<UsageMeterState>(
      STORAGE_KEYS.dataKey('usage-meter', 'state'),
      createEmptyMeterState()
    );
  }

  function buildUpdatePromptPayload(opts: {
    chatId: string;
    model: string;
    inTok: number;
    outTok: number;
    thinkTok: number;
    replyText: string;
    tsSec: number;
    errorMeta?: string;
  }): string {
    const makeChunk = (
      role: string,
      text: string,
      toks: number,
      isThought: boolean,
      extraMeta?: string
    ) => {
      const ch: unknown[] = new Array(33).fill(null);
      ch[0] = text;
      ch[8] = role;
      ch[18] = toks;
      ch[19] = isThought;
      if (extraMeta) ch[25] = extraMeta;
      ch[32] = [opts.tsSec];
      return ch;
    };
    const chunks: unknown[] = [makeChunk('user', 'grace prompt', opts.inTok, false)];
    if (opts.thinkTok > 0) {
      chunks.push(makeChunk('model', 'thinking about rate limit behavior', opts.thinkTok, true));
    }
    chunks.push(makeChunk('model', opts.replyText, opts.outTok, false, opts.errorMeta));

    const root: unknown[] = new Array(14).fill(null);
    root[0] = `prompts/${opts.chatId}`;
    root[3] = [null, null, `models/${opts.model}`];
    root[4] = ['Grace Buffer Chat'];
    root[13] = [chunks];
    return JSON.stringify(root);
  }

  it('logs a successful grace-buffer turn (outTok > 0) as ok — NOT quota — even while model is locked today and after a prior 0-out quota failure', async () => {
    const now = Date.now();
    const todayParts = getPacificParts(now, 'pacific');
    const seed = createEmptyMeterState();
    seed.settings.plan = 'PRO';
    seed.lockouts.push({
      id: 'lo-existing-today',
      ts: now - 300_000,
      pstDay: todayParts.dayStr,
      dayOfWeek: 'Fri',
      isWeekend: todayParts.isWeekend,
      plan: 'PRO',
      model: 'gemini-4-neon',
      chats: 1,
      turns: 25,
      safetyBlocks: 0,
      crashes: 0,
      inTok: 3_500_000,
      outTok: 200_000,
      thinkTok: 100_000,
      rawTok: 3_800_000,
      w5Tok: 5_000_000,
      attemptedInTok: 0,
      triggerSource: 'rpc_daily_limit',
      reasonText: 'Daily limit reached',
      ignored: false,
    });
    await storage.set(STORAGE_KEYS.dataKey('usage-meter', 'state'), seed);

    mountModelSelector('gemini-4-neon');
    await boot();
    await flushMutationsAndTimers(100);

    // 1. A 0-output quota failure hits first -> must still log as rate_limited / quota
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: GEN_URL,
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'retry 1']]]),
      status: 429,
      resText: JSON.stringify({
        error: {
          code: 8,
          status: 'RESOURCE_EXHAUSTED',
          message: 'Quota exceeded: you have reached the daily limit of requests for this model.',
        },
      }),
      preDomTokens: 74_420,
      preModel: 'gemini-4-neon',
      chatId: 'grace-chat-1',
      chatTitle: 'Grace Buffer Chat',
      transport: 'fetch',
    });

    const tsSec1 = Math.floor(Date.now() / 1000);
    bus.emit('net:rpc-complete', {
      kind: 'update_prompt',
      url: UPDATE_URL,
      reqBodyText: '',
      status: 200,
      resText: buildUpdatePromptPayload({
        chatId: 'grace-chat-1',
        model: 'gemini-4-neon',
        inTok: 74_420,
        outTok: 0,
        thinkTok: 0,
        replyText: '',
        tsSec: tsSec1,
      }),
      preDomTokens: null,
      preModel: 'gemini-4-neon',
      chatId: 'grace-chat-1',
      chatTitle: 'Grace Buffer Chat',
      transport: 'xhr',
    });
    await flushMutationsAndTimers(150);

    let st = await readState();
    expect(st.turns).toHaveLength(1);
    expect(st.turns[0].status).toBe('rate_limited');
    expect(st.turns[0].note).toBe('quota');

    // 2. Immediately after (within 10s, while recentLimitByChat is still hot and prior turn was rate_limited),
    //    a grace-buffer turn succeeds with real output tokens (74,420 in | 1,423 out | 1,342 think)
    //    AND reply text mentions "daily quota" / "rate limit"!
    await vi.advanceTimersByTimeAsync(10_000);
    const tsSec2 = Math.floor(Date.now() / 1000);
    bus.emit('net:rpc-complete', {
      kind: 'update_prompt',
      url: UPDATE_URL,
      reqBodyText: '',
      status: 200,
      resText: buildUpdatePromptPayload({
        chatId: 'grace-chat-1',
        model: 'gemini-4-neon',
        inTok: 74_420,
        outTok: 1_423,
        thinkTok: 1_342,
        replyText: 'Here is how to handle rate limit and daily quota errors cleanly.',
        tsSec: tsSec2,
      }),
      preDomTokens: null,
      preModel: 'gemini-4-neon',
      chatId: 'grace-chat-1',
      chatTitle: 'Grace Buffer Chat',
      transport: 'xhr',
    });
    await flushMutationsAndTimers(150);

    st = await readState();
    const graceTurn1 = st.turns[st.turns.length - 1];
    expect(graceTurn1).toMatchObject({
      inTok: 74_420,
      outTok: 1_423,
      thinkTok: 1_342,
      status: 'ok',
      note: '',
    });

    // 3. Another successful grace-buffer turn via GenerateContent (HTTP 200) whose reply prose
    //    mentions "Quota exceeded" / "daily limit of tokens" must log as ok, NOT quota!
    await vi.advanceTimersByTimeAsync(60_000);
    bus.emit('net:rpc-complete', {
      kind: 'generate',
      url: GEN_URL,
      reqBodyText: JSON.stringify(['models/gemini-4-neon', [['user', 'explain quotas']]]),
      status: 200,
      resText: JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: 'When you see Quota exceeded or daily limit of tokens, wait until midnight Pacific.',
                },
              ],
            },
          },
        ],
        usageMetadata: {
          promptTokenCount: 83_656,
          candidatesTokenCount: 777,
          thoughtsTokenCount: 1_838,
          totalTokenCount: 86_271,
        },
      }),
      preDomTokens: 83_656,
      preModel: 'gemini-4-neon',
      chatId: 'grace-chat-1',
      chatTitle: 'Grace Buffer Chat',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(150);

    st = await readState();
    const graceTurn2 = st.turns[st.turns.length - 1];
    expect(graceTurn2).toMatchObject({
      inTok: 83_656,
      outTok: 777,
      thinkTok: 1_838,
      status: 'ok',
      note: '',
      source: 'usage_metadata',
    });

    // 4. A subsequent 0-output quota failure (without output tokens) still logs as rate_limited / quota
    await vi.advanceTimersByTimeAsync(60_000);
    const tsSec3 = Math.floor(Date.now() / 1000);
    bus.emit('net:rpc-complete', {
      kind: 'update_prompt',
      url: UPDATE_URL,
      reqBodyText: '',
      status: 200,
      resText: buildUpdatePromptPayload({
        chatId: 'grace-chat-2',
        model: 'gemini-4-neon',
        inTok: 50_000,
        outTok: 0,
        thinkTok: 0,
        replyText: '',
        tsSec: tsSec3,
        errorMeta: 'Quota exceeded: daily limit of requests reached',
      }),
      preDomTokens: null,
      preModel: 'gemini-4-neon',
      chatId: 'grace-chat-2',
      chatTitle: 'Grace Buffer Chat 2',
      transport: 'xhr',
    });
    await flushMutationsAndTimers(150);

    st = await readState();
    const zeroOutQuotaTurn = st.turns.find((t) => t.chatId === 'grace-chat-2');
    expect(zeroOutQuotaTurn).toMatchObject({
      inTok: 50_000,
      outTok: 0,
      thinkTok: 0,
      status: 'rate_limited',
      note: 'quota',
    });
  });
});

describe('Usage Meter network-drift clearing for resolved-model dom_fallback & count_tokens', () => {
  let manager: PluginManager | null = null;
  let storage: StorageManager;
  let bus: EventBus;
  let ui: ReturnType<typeof createMockUi>;
  let health: HealthMonitor;

  const COUNT_URL =
    'https://alkalimakersuite-pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/CountTokens';
  const UPDATE_URL =
    'https://alkalimakersuite-pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/UpdatePrompt';

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.textContent = '';
    storage = new StorageManager(createMemoryBackend());
    bus = new EventBus();
    ui = createMockUi();
    health = new HealthMonitor({ retryDelayMs: 0 });
  });

  afterEach(async () => {
    if (manager) {
      await manager.setEnabled('usage-meter', false);
      manager = null;
    }
    document.body.textContent = '';
    vi.useRealTimers();
  });

  async function bootWithHealth(): Promise<void> {
    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    manager = new PluginManager({
      bus,
      bridge,
      storage,
      ui,
      adapter: aistudioAdapter,
      health,
    });
    manager.register(usageMeterPlugin);
    await manager.boot();
  }

  function hasNetworkDrift(): boolean {
    return health.getSummary().anomalies.some((a) => a.id === 'usage-meter:network-drift');
  }

  function hasUnknownModelDrift(): boolean {
    return health.getSummary().anomalies.some((a) => a.id === 'usage-meter:unknown-model-drift');
  }

  function setHeaderTokens(count: number): void {
    let el = document.querySelector<HTMLElement>('.v3-token-count-value');
    if (!el) {
      const wrap = document.createElement('ms-token-count');
      el = document.createElement('span');
      el.className = 'v3-token-count-value';
      wrap.appendChild(el);
      document.body.appendChild(wrap);
    }
    el.textContent = `${count.toLocaleString()} / 1,048,576`;
  }

  async function triggerDomFallback(runBtn: HTMLButtonElement, nextTokens: number): Promise<void> {
    await flushMutationsAndTimers(3000);
    runBtn.click();
    await flushMutationsAndTimers(200);
    setHeaderTokens(nextTokens);
    await flushMutationsAndTimers(4600);
  }

  it('clears network-drift on update_prompt and count_tokens even when dom_fallback turns already have a resolved model, while still firing on 3+ pure dom_fallback turns', async () => {
    mountModelSelector('gemini-4-neon');
    const runBtn = mountRunButton();

    await bootWithHealth();
    setHeaderTokens(1000);
    await flushMutationsAndTimers(500);

    // 3 consecutive resolved-model dom_fallback turns (NOT 'unknown') trigger network-drift
    await triggerDomFallback(runBtn, 1600);
    await triggerDomFallback(runBtn, 2200);
    expect(hasNetworkDrift()).toBe(false);
    await triggerDomFallback(runBtn, 2800);
    expect(hasNetworkDrift()).toBe(true);

    // Advance 65s so recent.ts exceeds the old 45s window, then send a delayed UpdatePrompt
    await vi.advanceTimersByTimeAsync(65_000);
    const tsSec = Math.floor(Date.now() / 1000);
    const updatePayload = JSON.stringify([
      'prompts/session:/',
      null,
      null,
      [null, null, 'models/gemini-4-neon'],
      ['Project Alpha'],
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      [
        [
          ['prompt', null, null, null, null, null, null, null, 'user', null, null, null, null, null, null, null, null, null, 2400],
          ['reply', null, null, null, null, null, null, null, 'model', null, null, null, null, null, null, null, null, null, 400, false, null, null, null, null, null, null, null, null, null, null, null, null, [tsSec]],
        ],
      ],
    ]);

    bus.emit('net:rpc-complete', {
      kind: 'update_prompt',
      url: UPDATE_URL,
      reqBodyText: '',
      status: 200,
      resText: updatePayload,
      preDomTokens: null,
      preModel: 'gemini-4-neon',
      chatId: 'session:/',
      chatTitle: 'Project Alpha',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(200);

    // Drift MUST clear even though dom_fallback turns had resolved model 'gemini-4-neon'
    expect(hasNetworkDrift()).toBe(false);

    const stateAfterUpd = await storage.get<UsageMeterState>(
      STORAGE_KEYS.dataKey('usage-meter', 'state'),
      createEmptyMeterState()
    );
    const countBeforeDup = stateAfterUpd.turns.length;

    // Duplicate UpdatePrompt with same turnKey must NOT double-count tokens
    bus.emit('net:rpc-complete', {
      kind: 'update_prompt',
      url: UPDATE_URL,
      reqBodyText: '',
      status: 200,
      resText: updatePayload,
      preDomTokens: null,
      preModel: 'gemini-4-neon',
      chatId: 'session:/',
      chatTitle: 'Project Alpha',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(200);

    const stateAfterDup = await storage.get<UsageMeterState>(
      STORAGE_KEYS.dataKey('usage-meter', 'state'),
      createEmptyMeterState()
    );
    expect(stateAfterDup.turns.length).toBe(countBeforeDup);

    // 3 more pure dom_fallback turns MUST re-trigger network-drift (real drift detection intact)
    await triggerDomFallback(runBtn, 3400);
    await triggerDomFallback(runBtn, 4000);
    expect(hasNetworkDrift()).toBe(false);
    await triggerDomFallback(runBtn, 4600);
    expect(hasNetworkDrift()).toBe(true);

    // A valid CountTokens RPC clears network-drift cleanly without triggering unknown-model-drift
    bus.emit('net:rpc-complete', {
      kind: 'count_tokens',
      url: COUNT_URL,
      reqBodyText: '',
      status: 200,
      resText: JSON.stringify({ totalTokens: 4620 }),
      preDomTokens: null,
      preModel: null,
      chatId: 'session:/',
      chatTitle: 'Project Alpha',
      transport: 'fetch',
    });
    await flushMutationsAndTimers(150);

    expect(hasNetworkDrift()).toBe(false);
    expect(hasUnknownModelDrift()).toBe(false);
  });
});

describe('Usage Meter anonymous Turn Inspector & privacy-safe exports', () => {
  afterEach(() => {
    document.body.textContent = '';
  });

  it('computes same-chat turn count, missing promptId fallback, fallback short ID, and decoupled title + lineage resolution', () => {
    const today = getResetCountdown('pacific').todayStr;
    const now = Date.now();

    const alphaTurn1 = {
      id: 't_alpha_1',
      ts: now - 60_000,
      pstDay: today,
      isWeekend: false,
      model: 'gemini-4-neon',
      chatId: 'prompt_alpha_01',
      promptId: 'prompt_alpha_01',
      inTok: 100_000,
      outTok: 5_000,
      thinkTok: 2_000,
      status: 'ok' as const,
      source: 'usage_metadata',
      note: '',
    };
    const alphaTurn2 = {
      ...alphaTurn1,
      id: 't_alpha_2',
      ts: now - 10_000,
    };
    const betaTurn = {
      ...alphaTurn1,
      id: 't_beta_1',
      chatId: 'prompt_beta_99',
      promptId: 'prompt_beta_99',
    };
    const legacyTurn = {
      ...alphaTurn1,
      id: 't_legacy_1',
      chatId: 'session:legacy',
      promptId: undefined,
    };

    const todayTurns = [alphaTurn2, betaTurn, alphaTurn1, legacyTurn];

    expect(countTodayTurnsInSameChat(alphaTurn1, todayTurns)).toBe(2);
    expect(countTodayTurnsInSameChat(betaTurn, todayTurns)).toBe(1);
    expect(countTodayTurnsInSameChat(legacyTurn, todayTurns)).toBe(1);

    // Decoupled resolution from lineage store (with root walking)
    const resolvedAlpha = resolveChatMetadataFromSources('prompt_alpha_01', {
      lineageData: {
        nodes: {
          prompt_root_00: { id: 'prompt_root_00', title: 'Project Alpha Root' },
          prompt_alpha_01: { id: 'prompt_alpha_01', title: 'Project Alpha' },
        },
        edges: [{ fromId: 'prompt_root_00', toId: 'prompt_alpha_01' }],
      },
    });
    expect(resolvedAlpha).toEqual({
      promptId: 'prompt_alpha_01',
      title: 'Project Alpha',
      inLineage: true,
      lineageRootId: 'prompt_root_00',
    });

    const vmAlpha = buildTurnInspectorViewModel(alphaTurn2, todayTurns, resolvedAlpha);
    expect(vmAlpha.displayTitle).toBe('Project Alpha');
    expect(vmAlpha.hasChatLink).toBe(true);
    expect(vmAlpha.chatUrl).toBe('/prompts/prompt_alpha_01');
    expect(vmAlpha.inLineage).toBe(true);
    expect(vmAlpha.lineageRootId).toBe('prompt_root_00');
    expect(vmAlpha.todayTurnsInChat).toBe(2);
    expect(vmAlpha.rawTok).toBe(107_000);
    expect(vmAlpha.w5Tok).toBe(135_000);
    expect(vmAlpha.costUncachedUsd).toBeGreaterThan(0);

    // Unknown title falls back cleanly to `Chat <short-id>`
    const resolvedBeta = resolveChatMetadataFromSources('prompt_beta_99', {
      lineageData: null,
      pinnedChats: [],
      handoffHistory: [],
      learnedRoutes: {},
    });
    const vmBeta = buildTurnInspectorViewModel(betaTurn, todayTurns, resolvedBeta);
    expect(vmBeta.displayTitle).toBe('Chat prompt_b');
    expect(vmBeta.hasChatLink).toBe(true);
    expect(vmBeta.inLineage).toBe(false);

    // Legacy turn without promptId shows explicit no-chat-link fallback
    const resolvedLegacy = resolveChatMetadataFromSources(null, {});
    const vmLegacy = buildTurnInspectorViewModel(legacyTurn, todayTurns, resolvedLegacy);
    expect(vmLegacy.displayTitle).toBe(NO_CHAT_LINK_LABEL);
    expect(vmLegacy.hasChatLink).toBe(false);
    expect(vmLegacy.chatUrl).toBeNull();
    expect(vmLegacy.inLineage).toBe(false);
  });

  it('never includes chat titles in Usage Meter CSV or JSON exports (even if legacy turns carry chatTitle)', () => {
    const state = createEmptyMeterState();
    const today = getResetCountdown(state.settings.timezoneMode).todayStr;
    state.turns.push({
      id: 't_export_1',
      ts: Date.now(),
      pstDay: today,
      isWeekend: false,
      model: 'gemini-4-neon',
      chatId: 'prompt_alpha_01',
      promptId: 'prompt_alpha_01',
      chatTitle: 'Project Alpha Secret Title',
      inTok: 1200,
      outTok: 300,
      thinkTok: 100,
      status: 'ok',
      source: 'usage_metadata',
      note: '',
    });

    const csv = buildTurnsCsv(state);
    expect(csv).not.toContain('Project Alpha Secret Title');
    expect(csv).not.toContain('chat_title');
    expect(csv).not.toContain('chatTitle');

    const json = buildStateJsonBackup(state);
    expect(json).not.toContain('Project Alpha Secret Title');
    expect(json).not.toContain('chatTitle');
    const parsed = JSON.parse(json) as UsageMeterState;
    expect(parsed.turns).toHaveLength(1);
    expect('chatTitle' in parsed.turns[0]).toBe(false);
  });

  it('keeps Today Per-Turn Log anonymous by default and opens on-demand Turn Inspector popover with highlight, Open Chat link, and Lineage Map action', async () => {
    const state = createEmptyMeterState();
    const today = getResetCountdown(state.settings.timezoneMode).todayStr;
    const now = Date.now();
    state.turns.push(
      {
        id: 't_ui_1',
        ts: now - 30_000,
        pstDay: today,
        isWeekend: false,
        model: 'gemini-4-neon',
        chatId: 'prompt_alpha_01',
        promptId: 'prompt_alpha_01',
        inTok: 20_000,
        outTok: 1_500,
        thinkTok: 500,
        status: 'ok',
        source: 'usage_metadata',
        note: '',
      },
      {
        id: 't_ui_2',
        ts: now - 10_000,
        pstDay: today,
        isWeekend: false,
        model: 'gemini-4-neon',
        chatId: 'prompt_alpha_01',
        promptId: 'prompt_alpha_01',
        inTok: 25_000,
        outTok: 2_000,
        thinkTok: 1_000,
        status: 'ok',
        source: 'usage_metadata',
        note: '',
      },
      {
        id: 't_ui_3',
        ts: now - 5_000,
        pstDay: today,
        isWeekend: false,
        model: 'gemini-helium',
        chatId: 'prompt_beta_02',
        promptId: 'prompt_beta_02',
        inTok: 8_000,
        outTok: 500,
        thinkTok: 0,
        status: 'ok',
        source: 'usage_metadata',
        note: '',
      }
    );

    const openLineageSpy = vi.fn();
    const resolveMetaSpy = vi.fn(async (promptId: string | null) =>
      resolveChatMetadataFromSources(promptId, {
        lineageData: {
          nodes: {
            prompt_root_00: { id: 'prompt_root_00', title: 'Project Alpha Root' },
            prompt_alpha_01: { id: 'prompt_alpha_01', title: 'Project Alpha' },
          },
          edges: [{ fromId: 'prompt_root_00', toId: 'prompt_alpha_01' }],
        },
      })
    );

    const dashboard = new UsageMeterDashboard({
      getState: () => state,
      getDebugLog: () => [],
      getHookStats: () => ({
        fetchCalls: 0,
        xhrCalls: 0,
        responseStreams: 0,
        responseMethods: 0,
        matchedGen: 0,
        matchedCount: 0,
        matchedUpdate: 0,
        domFallbacks: 0,
        errors: 0,
      }),
      mutateState: async (fn) => {
        fn(state);
        dashboard.render();
        return state;
      },
      recordManualLockout: vi.fn(),
      syncPlanFromDom: () => null,
      getDomDiagnostics: () => ({ plan: null, model: 'gemini-4-neon', tokens: null, chatId: '' }),
      requestMainStats: vi.fn(),
      toast: vi.fn(),
      resolveTurnChatMetadata: resolveMetaSpy,
      openLineageMap: openLineageSpy,
    });

    const dlg = dashboard.getDialog();
    // jsdom <dialog> showModal polyfill
    if (typeof dlg.showModal !== 'function') {
      dlg.showModal = () => {
        dlg.setAttribute('open', '');
      };
    }
    if (typeof dlg.close !== 'function') {
      dlg.close = () => {
        dlg.removeAttribute('open');
      };
    }
    document.body.appendChild(dlg);
    dashboard.open('live');

    // Table must remain 100% anonymous by default: zero chat titles, zero prompt IDs, zero metadata lookups
    const table = dlg.querySelector('table.asum-table');
    expect(table).toBeTruthy();
    expect(table?.textContent).not.toContain('Project Alpha');
    expect(table?.textContent).not.toContain('prompt_alpha_01');
    expect(table?.textContent).not.toContain('prompt_beta_02');
    expect(resolveMetaSpy).not.toHaveBeenCalled();

    // Click ⋯ on one of Project Alpha's rows
    const alphaRow = dlg.querySelector('tr[data-turn-id="t_ui_2"]') as HTMLTableRowElement;
    expect(alphaRow).toBeTruthy();
    const inspectBtn = alphaRow.querySelector<HTMLButtonElement>('button.asum-inspect-btn');
    expect(inspectBtn?.title).toBe('Inspect turn / jump to chat');
    inspectBtn?.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(resolveMetaSpy).toHaveBeenCalledWith('prompt_alpha_01');

    const pop = dlg.querySelector<HTMLDivElement>('.asum-turn-popover');
    expect(pop).toBeTruthy();
    expect(pop?.textContent).toContain('Project Alpha');
    expect(pop?.textContent).toContain('2 turns today in this chat');
    expect(pop?.textContent).toContain('gemini-4-neon');

    const openChatLink = pop?.querySelector<HTMLAnchorElement>('a[href="/prompts/prompt_alpha_01"]');
    expect(openChatLink).toBeTruthy();

    // Toggle "Highlight chat's turns"
    const highlightBtn = pop?.querySelector<HTMLButtonElement>('[data-asum-highlight-toggle]');
    expect(highlightBtn?.textContent).toBe("Highlight chat's turns");
    highlightBtn?.click();

    expect(dlg.querySelectorAll('tr.asum-row-highlighted')).toHaveLength(2);
    const chip = dlg.querySelector<HTMLButtonElement>('.asum-highlight-chip');
    expect(chip?.textContent).toContain('Highlighting 2 chat turns');
    // Still zero chat titles inside the table or chip
    expect(table?.textContent).not.toContain('Project Alpha');
    expect(chip?.textContent).not.toContain('Project Alpha');

    // Escape closes ONLY the popover, NOT the dashboard dialog
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(dlg.querySelector('.asum-turn-popover')).toBeNull();
    expect(dlg.hasAttribute('open')).toBe(true);

    // Re-open popover and click "Open in Lineage Map"
    inspectBtn?.click();
    await Promise.resolve();
    await Promise.resolve();
    const pop2 = dlg.querySelector<HTMLDivElement>('.asum-turn-popover');
    const lineageBtn = Array.from(pop2?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('Open in Lineage Map')
    );
    expect(lineageBtn).toBeTruthy();
    lineageBtn?.click();
    expect(openLineageSpy).toHaveBeenCalledWith('prompt_alpha_01', 'prompt_root_00');
    expect(dlg.querySelector('.asum-turn-popover')).toBeNull();

    dashboard.close();
  });
});

describe('Usage Meter 3-state quota status (ok / locked / resumed)', () => {
  const fixedNow = new Date('2026-12-31T20:00:00Z'); // 2026-12-31 12:00:00 PST
  const today = '2026-12-31';

  function makeState(): UsageMeterState {
    const st = createEmptyMeterState();
    st.settings.plan = 'PRO';
    st.settings.timezoneMode = 'fixed_pst';
    return st;
  }

  function makeTurn(overrides: Partial<UsageMeterState['turns'][number]> & { id: string; ts: number }) {
    return {
      pstDay: today,
      isWeekend: false,
      model: 'gemini-helium',
      chatId: 'chat_1',
      inTok: 100_000,
      outTok: 5_000,
      thinkTok: 5_000,
      status: 'ok' as const,
      source: 'update_prompt',
      note: '',
      ...overrides,
    };
  }

  function makeLockout(overrides: Partial<UsageMeterState['lockouts'][number]> & { id: string; ts: number }) {
    return {
      pstDay: today,
      dayOfWeek: 'Thu',
      isWeekend: false,
      plan: 'PRO',
      model: 'gemini-helium',
      chats: 1,
      turns: 10,
      safetyBlocks: 0,
      crashes: 0,
      inTok: 3_000_000,
      outTok: 200_000,
      thinkTok: 110_000,
      rawTok: 3_310_000,
      w5Tok: 4_550_000,
      attemptedInTok: 11_000,
      triggerSource: 'rpc_daily_limit',
      reasonText: 'Daily limit reached',
      ignored: false,
      ...overrides,
    };
  }

  it('tracks full lifecycle: ok -> locked -> resumed (+1, +4) -> locked (2nd hit) -> resumed (+1) -> Clear Lock -> ok', () => {
    const state = makeState();
    const baseTs = Date.parse('2026-12-31T18:00:00Z');

    // 1. Normal day -> ok
    state.turns.push(
      makeTurn({ id: 't1', ts: baseTs, inTok: 3_000_000, outTok: 200_000, thinkTok: 110_000 })
    );
    expect(computeModelQuotaState(state, 'gemini-helium', fixedNow)).toEqual({
      status: 'ok',
      quotaHitsToday: 0,
      postLockOkCount: 0,
    });

    // 2. First quota hit at 3.31M -> locked (quotaHitsToday: 1, postLockOkCount: 0)
    const hit1Ts = baseTs + 60_000;
    state.turns.push(
      makeTurn({
        id: 'q1',
        ts: hit1Ts,
        inTok: 11_000,
        outTok: 0,
        thinkTok: 0,
        status: 'rate_limited',
        note: 'quota',
      })
    );
    upsertSameDayLockout(state, makeLockout({ id: 'lo1', ts: hit1Ts, rawTok: 3_310_000 }));
    recomputeLearnedCapsFromLockouts(state);

    expect(computeModelQuotaState(state, 'gemini-helium', fixedNow)).toEqual({
      status: 'locked',
      quotaHitsToday: 1,
      firstQuotaAt: hit1Ts,
      firstQuotaRaw: 3_310_000,
      lastLockAt: hit1Ts,
      lastQuotaRaw: 3_310_000,
      postLockOkCount: 0,
    });

    // Non-ok turns (safety_block, canceled, crash_5xx) after lockout do NOT flip to resumed
    state.turns.push(
      makeTurn({ id: 'sb1', ts: hit1Ts + 5_000, inTok: 10_000, outTok: 0, thinkTok: 0, status: 'safety_block' }),
      makeTurn({ id: 'can1', ts: hit1Ts + 10_000, inTok: 10_000, outTok: 0, thinkTok: 0, status: 'canceled' })
    );
    expect(computeModelQuotaState(state, 'gemini-helium', fixedNow).status).toBe('locked');
    expect(computeModelQuotaState(state, 'gemini-helium', fixedNow).postLockOkCount).toBe(0);

    // 3. Next ok turn after quota -> resumed (postLockOkCount: 1)
    state.turns.push(
      makeTurn({ id: 't2', ts: hit1Ts + 30_000, inTok: 50_000, outTok: 5_000, thinkTok: 5_000 })
    );
    expect(computeModelQuotaState(state, 'gemini-helium', fixedNow)).toMatchObject({
      status: 'resumed',
      quotaHitsToday: 1,
      firstQuotaRaw: 3_310_000,
      lastQuotaRaw: 3_310_000,
      postLockOkCount: 1,
    });

    // 4. Three more ok turns (+160K => 3.55M total) -> still resumed (postLockOkCount: 4)
    state.turns.push(
      makeTurn({ id: 't3', ts: hit1Ts + 60_000, inTok: 50_000, outTok: 5_000, thinkTok: 5_000 }),
      makeTurn({ id: 't4', ts: hit1Ts + 90_000, inTok: 40_000, outTok: 5_000, thinkTok: 5_000 }),
      makeTurn({ id: 't5', ts: hit1Ts + 120_000, inTok: 40_000, outTok: 5_000, thinkTok: 5_000 })
    );
    expect(computeModelQuotaState(state, 'gemini-helium', fixedNow)).toMatchObject({
      status: 'resumed',
      quotaHitsToday: 1,
      postLockOkCount: 4,
    });

    // 5. Second quota hit later same day (at 3.55M) -> flips back to locked, keeps single lockout & n=1
    const hit2Ts = hit1Ts + 180_000;
    state.turns.push(
      makeTurn({
        id: 'q2',
        ts: hit2Ts,
        inTok: 25_000,
        outTok: 0,
        thinkTok: 0,
        status: 'rate_limited',
        note: 'quota',
      })
    );
    upsertSameDayLockout(state, makeLockout({ id: 'lo2', ts: hit2Ts, rawTok: 3_550_000 }));
    recomputeLearnedCapsFromLockouts(state);

    // Same-day dedupe check: still 1 lockout row & n=1 in learnedCaps
    expect(state.lockouts).toHaveLength(1);
    expect(state.lockouts[0]).toMatchObject({
      id: 'lo2',
      rawTok: 3_550_000,
      firstQuotaAt: hit1Ts,
      firstQuotaRaw: 3_310_000,
      quotaHitCount: 2,
    });
    expect(state.learnedCaps['PRO::gemini-helium::wkday']).toMatchObject({
      samples: 1,
      raw: 3_550_000,
    });

    expect(computeModelQuotaState(state, 'gemini-helium', fixedNow)).toEqual({
      status: 'locked',
      quotaHitsToday: 2,
      firstQuotaAt: hit1Ts,
      firstQuotaRaw: 3_310_000,
      lastLockAt: hit2Ts,
      lastQuotaRaw: 3_550_000,
      postLockOkCount: 0,
    });

    // 6. Another ok turn after second quota -> resumed (quotaHitsToday: 2, postLockOkCount: 1)
    state.turns.push(
      makeTurn({ id: 't6', ts: hit2Ts + 60_000, inTok: 190_000, outTok: 10_000, thinkTok: 10_000 })
    );
    expect(computeModelQuotaState(state, 'gemini-helium', fixedNow)).toEqual({
      status: 'resumed',
      quotaHitsToday: 2,
      firstQuotaAt: hit1Ts,
      firstQuotaRaw: 3_310_000,
      lastLockAt: hit2Ts,
      lastQuotaRaw: 3_550_000,
      postLockOkCount: 1,
    });

    // 7. Clear Lock -> back to ok
    state.lockouts = state.lockouts.filter((lo) => lo.pstDay !== today);
    recomputeLearnedCapsFromLockouts(state);
    const afterClear = computeModelQuotaState(state, 'gemini-helium', fixedNow);
    expect(afterClear.status).toBe('ok');
    expect(afterClear.postLockOkCount).toBe(0);
    expect(afterClear.lastLockAt).toBeUndefined();
  });

  it('handles manual Hit Limit Now -> locked -> ok turn -> resumed and same-ms tie-breaking cleanly', () => {
    const state = makeState();
    const t0 = Date.parse('2026-12-31T18:00:00Z');

    // Manual lock with pre-lock turn at exact same ms stays locked (not falsely resumed)
    state.turns.push(makeTurn({ id: 't0', ts: t0, inTok: 900_000, outTok: 50_000, thinkTok: 50_000 }));
    upsertSameDayLockout(
      state,
      makeLockout({
        id: 'lo-manual',
        ts: t0,
        rawTok: 1_000_000,
        triggerSource: 'manual',
        reasonText: 'Manual limit snapshot',
      })
    );

    const lockedManual = computeModelQuotaState(state, 'gemini-helium', fixedNow);
    expect(lockedManual).toEqual({
      status: 'locked',
      quotaHitsToday: 0,
      lastLockAt: t0,
      postLockOkCount: 0,
    });

    // Subsequent ok turn -> resumed
    state.turns.push(makeTurn({ id: 't1', ts: t0 + 1000, inTok: 180_000, outTok: 10_000, thinkTok: 10_000 }));
    const resumedManual = computeModelQuotaState(state, 'gemini-helium', fixedNow);
    expect(resumedManual).toEqual({
      status: 'resumed',
      quotaHitsToday: 0,
      lastLockAt: t0,
      postLockOkCount: 1,
    });

    // Same-ms tie-breaking when a quota turn and subsequent ok turn share exact ms
    const qTs = t0 + 5000;
    state.turns.push(
      makeTurn({ id: 'q-same-ms', ts: qTs, inTok: 10_000, outTok: 0, thinkTok: 0, status: 'rate_limited', note: 'quota' })
    );
    expect(computeModelQuotaState(state, 'gemini-helium', fixedNow)).toMatchObject({
      status: 'locked',
      quotaHitsToday: 1,
      lastLockAt: qTs,
      postLockOkCount: 0,
    });

    state.turns.push(
      makeTurn({ id: 'ok-after-same-ms', ts: qTs, inTok: 20_000, outTok: 2_000, thinkTok: 0, source: 'dom_fallback' })
    );
    expect(computeModelQuotaState(state, 'gemini-helium', fixedNow)).toMatchObject({
      status: 'resumed',
      quotaHitsToday: 1,
      lastLockAt: qTs,
      postLockOkCount: 1,
    });
  });

  it('formats dashboard card and mini-pill resumed subtitles accurately for 1 hit, 2+ hits, and manual lock with zero "0 left" text', () => {
    const oneHit = {
      status: 'resumed' as const,
      quotaHitsToday: 1,
      firstQuotaRaw: 3_550_000,
      lastQuotaRaw: 3_550_000,
      postLockOkCount: 4,
    };
    const cardOne = formatResumedCardSubtitle(oneHit, 3_760_000);
    const hudOne = formatResumedHudSubtitle(oneHit);
    expect(cardOne).toBe('Hit quota at 3.55M • +4 ok since • Now 3.76M raw');
    expect(hudOne).toBe('Quota hit • +4 ok since');
    expect(cardOne).not.toContain('0 left');
    expect(hudOne).not.toContain('0 left');

    const twoHits = {
      status: 'resumed' as const,
      quotaHitsToday: 2,
      firstQuotaRaw: 3_310_000,
      lastQuotaRaw: 3_550_000,
      postLockOkCount: 4,
    };
    const cardTwo = formatResumedCardSubtitle(twoHits, 3_760_000);
    const hudTwo = formatResumedHudSubtitle(twoHits);
    expect(cardTwo).toBe('Hit quota 2× today (3.31M → 3.55M) • +4 ok since • Now 3.76M raw');
    expect(hudTwo).toBe('Quota ×2 • +4 ok since');
    expect(cardTwo).not.toContain('0 left');
    expect(hudTwo).not.toContain('0 left');

    const manual = {
      status: 'resumed' as const,
      quotaHitsToday: 0,
      postLockOkCount: 2,
    };
    const cardManual = formatResumedCardSubtitle(manual, 1_200_000);
    const cardManualZero = formatResumedCardSubtitle(manual, 0);
    const hudManual = formatResumedHudSubtitle(manual);
    expect(cardManual).toBe('Manual lock • +2 ok since • Now 1.20M raw');
    expect(cardManualZero).toBe('Manual lock • +2 ok since');
    expect(hudManual).toBe('Manual lock • +2 ok since');
    expect(cardManual).not.toContain('0 left');
    expect(hudManual).not.toContain('0 left');

    // computeModelMeterDisplay bar fill is 100% for resumed without claiming isLocked=true
    const an = computeAnalytics(makeState(), fixedNow);
    const disp = computeModelMeterDisplay(
      an.todayCombined,
      { raw: 4_000_000, weighted: 5_000_000, source: 'Test' },
      'raw',
      'resumed'
    );
    expect(disp.status).toBe('resumed');
    expect(disp.isLocked).toBe(false);
    expect(disp.barWidthPct).toBe(100);
  });

  it('renders amber RESUMED UI across Dashboard and HUD without toast spam on post-lock ok turns, flips back to red LOCKED on 2nd quota hit, and clears to ok', async () => {
    vi.useFakeTimers();
    const storage = new StorageManager(createMemoryBackend());
    const bus = new EventBus();
    const ui = createMockUi();
    const meterKey = STORAGE_KEYS.dataKey('usage-meter', 'state');

    const now = Date.now();
    const todayParts = getPacificParts(now, 'pacific');
    const seed = createEmptyMeterState();
    seed.settings.plan = 'PRO';
    seed.turns.push({
      id: 'seed-turn-1',
      ts: now - 120_000,
      pstDay: todayParts.dayStr,
      isWeekend: todayParts.isWeekend,
      model: 'gemini-helium',
      chatId: 'chat-a',
      inTok: 3_000_000,
      outTok: 200_000,
      thinkTok: 110_000,
      status: 'ok',
      source: 'usage_metadata',
      note: '',
    });
    await storage.set(meterKey, seed);
    mountModelSelector('gemini-helium');

    const bridge: MainBridgeClient = {
      setFlag: vi.fn(),
      setFlags: vi.fn(),
      requestStats: vi.fn(),
    };
    const manager = new PluginManager({ bus, bridge, storage, ui, adapter: aistudioAdapter });
    manager.register(usageMeterPlugin);
    try {
      await manager.boot();
      await flushMutationsAndTimers(100);

      const hud = ui.mountedPanels.get('usage-meter:hud')!;
      const dialog = ui.mountedDialogs.get('usage-meter:dashboard')!;
      if (typeof dialog.showModal !== 'function') {
        dialog.showModal = () => dialog.setAttribute('open', '');
        dialog.close = () => dialog.removeAttribute('open');
      }
      (hud.querySelector('.asum-hud-body') as HTMLElement | null)?.click();
      await flushMutationsAndTimers(50);

      const GEN_URL =
        'https://clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/GenerateContent';

      // 1. First quota hit at 3.31M -> red LOCKED + 1 lockout toast
      bus.emit('net:rpc-complete', {
        kind: 'generate',
        url: GEN_URL,
        reqBodyText: JSON.stringify(['models/gemini-helium', [['user', 'hit 1']]]),
        status: 429,
        resText: JSON.stringify({
          error: { message: 'You have reached your daily limit of requests for this model.' },
        }),
        preDomTokens: 3_310_000,
        preModel: 'gemini-helium',
        chatId: 'chat-a',
        chatTitle: '',
        transport: 'fetch',
      });
      await flushMutationsAndTimers(150);

      const toastSpy = ui.toast as ReturnType<typeof vi.fn>;
      const initialLockToastCount = toastSpy.mock.calls.filter((c) =>
        String(c[0]).includes('Daily limit')
      ).length;
      expect(initialLockToastCount).toBe(1);

      expect(hud.textContent).toContain('100% · LOCKED');
      expect(hud.querySelector('.asum-dot')?.className).toContain('asum-dot-crit');
      expect(dialog.querySelector('.asum-meter-item')?.className).toContain('locked');
      expect(dialog.textContent).toContain('LOCKED TODAY');

      // 2. Post-lock ok turn (+240K -> 3.55M) -> flips to amber RESUMED with ZERO extra lockout toasts
      await vi.advanceTimersByTimeAsync(15_000);
      bus.emit('net:rpc-complete', {
        kind: 'generate',
        url: GEN_URL,
        reqBodyText: JSON.stringify(['models/gemini-helium', [['user', 'worked!']]]),
        status: 200,
        resText: JSON.stringify({
          usageMetadata: {
            promptTokenCount: 200_000,
            candidatesTokenCount: 20_000,
            thoughtsTokenCount: 20_000,
            totalTokenCount: 240_000,
          },
        }),
        preDomTokens: 200_000,
        preModel: 'gemini-helium',
        chatId: 'chat-a',
        chatTitle: '',
        transport: 'fetch',
      });
      await flushMutationsAndTimers(150);

      expect(
        toastSpy.mock.calls.filter((c) => String(c[0]).includes('Daily limit')).length
      ).toBe(initialLockToastCount);

      // Dashboard card: amber resumed state, tooltip, subtitle, Clear Lock, zero "0 left"
      const resumedCard = dialog.querySelector('.asum-meter-item') as HTMLElement;
      expect(resumedCard.className).toContain('resumed');
      expect(resumedCard.className).not.toContain('locked');
      const resumedBadge = resumedCard.querySelector('.asum-badge-amber') as HTMLElement | null;
      expect(resumedBadge?.textContent).toBe('RESUMED AFTER QUOTA');
      expect(resumedBadge?.title).toBe(RESUMED_AFTER_QUOTA_TOOLTIP);
      expect(resumedCard.querySelector('.asum-bar-fill')?.className).toContain('asum-fill-warn');
      expect(resumedCard.textContent).toContain('RESUMED');
      expect(resumedCard.textContent).toContain('Hit quota at 3.31M • +1 ok since • Now 3.55M raw');
      expect(resumedCard.textContent).toContain('Clear Lock');
      expect(resumedCard.textContent).not.toContain('0 left');

      // HUD pill: amber dot/bar, RESUMED badge, subtitle without "0 left", Reset visible
      expect(hud.querySelector('.asum-dot')?.className).toContain('asum-dot-warn');
      expect(hud.querySelector('.asum-bar-fill')?.className).toContain('asum-fill-warn');
      expect(hud.textContent).toContain('RESUMED');
      expect(hud.textContent).toContain('Quota hit • +1 ok since');
      expect(hud.textContent).toContain('Reset ');
      expect(hud.textContent).not.toContain('0 left');

      // 3. Second quota hit at 3.55M (even within 10m debounce!) -> flips RIGHT BACK to red LOCKED
      await vi.advanceTimersByTimeAsync(15_000);
      bus.emit('net:rpc-complete', {
        kind: 'generate',
        url: GEN_URL,
        reqBodyText: JSON.stringify(['models/gemini-helium', [['user', 'hit 2']]]),
        status: 429,
        resText: JSON.stringify({
          error: { message: 'You have reached your daily limit of requests for this model.' },
        }),
        preDomTokens: 200_000,
        preModel: 'gemini-helium',
        chatId: 'chat-a',
        chatTitle: '',
        transport: 'fetch',
      });
      await flushMutationsAndTimers(150);

      expect(dialog.querySelector('.asum-meter-item')?.className).toContain('locked');
      expect(dialog.textContent).toContain('LOCKED TODAY');
      expect(hud.textContent).toContain('100% · LOCKED');
      expect(hud.querySelector('.asum-dot')?.className).toContain('asum-dot-crit');

      // Still only 1 lockout row and n=1 in learnedCaps
      const dayKey = todayParts.isWeekend ? 'wkend' : 'wkday';
      const persisted = await storage.get<UsageMeterState>(meterKey, createEmptyMeterState());
      expect(persisted.lockouts).toHaveLength(1);
      expect(persisted.learnedCaps[`PRO::gemini-helium::${dayKey}`]?.samples).toBe(1);

      // 4. Another ok turn after 2nd quota (+210K -> 3.76M) -> amber RESUMED with 2× range
      await vi.advanceTimersByTimeAsync(15_000);
      bus.emit('net:rpc-complete', {
        kind: 'generate',
        url: GEN_URL,
        reqBodyText: JSON.stringify(['models/gemini-helium', [['user', 'worked again']]]),
        status: 200,
        resText: JSON.stringify({
          usageMetadata: {
            promptTokenCount: 190_000,
            candidatesTokenCount: 10_000,
            thoughtsTokenCount: 10_000,
            totalTokenCount: 210_000,
          },
        }),
        preDomTokens: 190_000,
        preModel: 'gemini-helium',
        chatId: 'chat-a',
        chatTitle: '',
        transport: 'fetch',
      });
      await flushMutationsAndTimers(150);

      const resumedCard2 = dialog.querySelector('.asum-meter-item') as HTMLElement;
      expect(resumedCard2.className).toContain('resumed');
      expect(resumedCard2.textContent).toContain(
        'Hit quota 2× today (3.31M → 3.55M) • +1 ok since • Now 3.76M raw'
      );
      expect(hud.textContent).toContain('Quota ×2 • +1 ok since');

      // Collapsed HUD shows RESUMED in amber
      (hud.querySelector('button[title="Minimize"]') as HTMLButtonElement | null)?.click();
      await flushMutationsAndTimers(150);
      expect(hud.className).toContain('asum-collapsed');
      expect(hud.textContent).toContain('RESUMED');
      expect(hud.querySelector('.asum-dot')?.className).toContain('asum-dot-warn');

      // 5. Clicking Clear Lock while resumed returns model cleanly to ok
      const clearBtn = Array.from(resumedCard2.querySelectorAll('button')).find(
        (b) => b.textContent === 'Clear Lock'
      );
      expect(clearBtn).toBeDefined();
      clearBtn?.click();
      await flushMutationsAndTimers(150);

      const clearedCard = dialog.querySelector('.asum-meter-item') as HTMLElement;
      expect(clearedCard.className).not.toContain('resumed');
      expect(clearedCard.className).not.toContain('locked');
      expect(clearedCard.textContent).not.toContain('RESUMED AFTER QUOTA');
      expect(clearedCard.textContent).not.toContain('Clear Lock');
    } finally {
      await manager.setEnabled('usage-meter', false);
      document.body.textContent = '';
      vi.useRealTimers();
    }
  });
});
