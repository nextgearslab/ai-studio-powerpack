import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aistudioAdapter } from '../../src/adapters/aistudio';
import {
  findLockoutAlertElement,
  findLockoutAlertElements,
} from '../../src/adapters/aistudio/selectors';
import { EventBus } from '../../src/core/event-bus';
import { PluginManager } from '../../src/core/plugin-manager';
import { StorageManager, type StorageBackend } from '../../src/core/storage';
import {
  STORAGE_KEYS,
  type MainBridgeClient,
  type ShadowUiHost,
} from '../../src/core/types';
import { plugin as usageMeterPlugin } from '../../src/plugins/usage-meter';
import {
  computeAnalytics,
  recomputeLearnedCapsFromLockouts,
  resolveCapForModel,
} from '../../src/plugins/usage-meter/analytics';
import {
  extractUsageAndContentFromResponse,
  parseDrivePromptJson,
} from '../../src/plugins/usage-meter/parsers';
import { createEmptyMeterState } from '../../src/plugins/usage-meter/pricing';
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

function createMockUi(): ShadowUiHost {
  return {
    toast: vi.fn(),
    mountFloatingPanel: vi.fn(),
    unmountFloatingPanel: vi.fn(),
    registerToolbarButton: vi.fn(),
    unregisterToolbarButton: vi.fn(),
    mountDialog: vi.fn(),
    unmountDialog: vi.fn(),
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
    mountModelSelector('gemini-3-neon');
    const runBtn = mountRunButton();
    mountLockoutBanner();

    await bootUsageMeter();
    await flushMutationsAndTimers();

    // Even after clicking Run, the pre-existing banner marked stale on page load must not trigger
    runBtn.click();
    await flushMutationsAndTimers();

    let state = await readMeterState();
    expect(state.lockouts).toHaveLength(0);

    // Switch model and insert a brand-new banner node without attempting generation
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
