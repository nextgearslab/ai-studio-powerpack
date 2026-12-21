// ==UserScript==
// @name         AI Studio Usage Meter
// @namespace    https://aistudio.google.com/
// @version      1.1.0
// @description  Live per-turn model token tracker, Midnight Pacific reset meter, auto-learned daily caps (weekday/weekend), lockout history, and billing audit for Google AI Studio.
// @author       You
// @match        https://aistudio.google.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=aistudio.google.com
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_KEY = 'aistudio_usage_meter_state_v1';
  const PAGE_WIN = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  const IS_TOP_FRAME = (() => {
    try { return window.self === window.top; } catch (_e) { return true; }
  })();

  // =========================================================================
  // 1. CONSTANTS, DEFAULTS & PRICING
  // =========================================================================

  const DEFAULT_PLAN_CAPS = {
    FREE:  { raw: 4_500_000,  weighted: 5_100_000,  monthlyUsd: 0.00 },
    PRO:   { raw: 12_500_000, weighted: 15_000_000, monthlyUsd: 19.99 },
    ULTRA: { raw: 25_800_000, weighted: 31_700_000, monthlyUsd: 99.99 },
  };

  const DEFAULT_SETTINGS = {
    plan: 'FREE',               // 'FREE' | 'PRO' | 'ULTRA' (auto-detected from AI Studio UI when planSource === 'auto')
    planSource: 'auto',         // 'auto' | 'manual'
    detectedPlan: null,         // Last plan badge read from AI Studio UI
    billingStart: '2026-11-12', // YYYY-MM-DD
    primaryMetric: 'raw',       // 'raw' | 'w5'
    timezoneMode: 'pacific',    // 'pacific' (America/Los_Angeles) | 'fixed_pst' (UTC-8)
    countSafetyBlocks: true,    // Empirically proven to count toward daily quota
    countCrashes5xx: false,     // Tracked separately unless enabled
    autoSaveLockout: true,      // Auto-learn daily cap when daily lockout detected
    planCaps: JSON.parse(JSON.stringify(DEFAULT_PLAN_CAPS)),
    hudPos: null,               // { left, top }
    hudCollapsed: false,
  };

  function getModelRates(modelId) {
    // Returns [input_$/1M, cached_input_$/1M, output_$/1M]
    const m = normalizeModel(modelId);
    if (m.includes('carbon') || m.includes('argon')) return [4.00, 0.20, 20.00];
    if (m.includes('neon')) return [3.00, 0.15, 15.00];
    if (m.includes('hydrogen')) return [1.50, 0.075, 7.50];
    if (m.includes('flash-lite')) return [0.30, 0.03, 2.50];
    if (m.includes('flash')) return [0.75, 0.075, 3.75];
    if (m.includes('pro')) return [2.00, 0.20, 12.00];
    return [3.00, 0.15, 15.00];
  }

  function normalizeModel(modelId) {
    if (!modelId || typeof modelId !== 'string') return 'unknown';
    return modelId.trim().toLowerCase().replace(/^models\//, '').replace(/^publishers\/google\/models\//, '');
  }

  function computeCosts(modelId, inTok, outTok, thinkTok) {
    const [inRate, cacheRate, outRate] = getModelRates(modelId);
    const outTotal = (outTok || 0) + (thinkTok || 0);
    const uncachedIn = (inTok * inRate) / 1_000_000;
    const cachedIn = ((inTok * 0.25 * inRate) + (inTok * 0.75 * cacheRate)) / 1_000_000;
    const outCost = (outTotal * outRate) / 1_000_000;
    return {
      costUncached: uncachedIn + outCost,
      costCached75: cachedIn + outCost,
    };
  }

  // =========================================================================
  // 2. TIMEZONE (PACIFIC / PST) & FORMATTING HELPERS
  // =========================================================================

  function getPacificParts(dateObj, mode = 'pacific') {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    if (mode === 'fixed_pst') {
      const shifted = new Date(d.getTime() - 8 * 3600 * 1000);
      const y = shifted.getUTCFullYear();
      const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
      const day = String(shifted.getUTCDate()).padStart(2, '0');
      const hr = shifted.getUTCHours();
      const min = shifted.getUTCMinutes();
      const sec = shifted.getUTCSeconds();
      const dow = shifted.getUTCDay(); // 0=Sun..6=Sat
      return {
        dayStr: `${y}-${m}-${day}`,
        hour: hr,
        minute: min,
        second: sec,
        dow,
        isWeekend: dow === 0 || dow === 6,
      };
    }

    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    });
    const parts = {};
    for (const p of fmt.formatToParts(d)) parts[p.type] = p.value;
    const dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const dow = dowMap[parts.weekday] ?? 1;
    return {
      dayStr: `${parts.year}-${parts.month}-${parts.day}`,
      hour: Number(parts.hour) % 24,
      minute: Number(parts.minute),
      second: Number(parts.second),
      dow,
      weekdayShort: parts.weekday,
      isWeekend: dow === 0 || dow === 6,
    };
  }

  function getResetCountdown(mode = 'pacific') {
    const p = getPacificParts(new Date(), mode);
    const elapsedSec = p.hour * 3600 + p.minute * 60 + p.second;
    const remSec = Math.max(86400 - elapsedSec, 0);
    const h = Math.floor(remSec / 3600);
    const m = Math.floor((remSec % 3600) / 60);
    return { h, m, text: `${h}h ${m}m`, todayStr: p.dayStr, isWeekend: p.isWeekend, dow: p.dow };
  }

  function getIsoWeek(dayStr) {
    const [y, m, d] = dayStr.split('-').map(Number);
    if (!y || !m || !d) return 'unknown';
    const dt = new Date(Date.UTC(y, m - 1, d));
    const dayNum = dt.getUTCDay() || 7;
    dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
    return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  }

  function weekdayLabelFromDayStr(dayStr) {
    const [y, m, d] = dayStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const dow = dt.getUTCDay();
    return { dow, name: names[dow], isWeekend: dow === 0 || dow === 6 };
  }

  function fmtM(n) {
    if (!Number.isFinite(n)) return '0.00M';
    if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
    if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return String(Math.round(n));
  }

  function fmtInt(n) {
    return Math.round(n || 0).toLocaleString('en-US');
  }

  function fmtUsd(n) {
    return `$${(n || 0).toFixed(2)}`;
  }

  function uid(prefix = 't') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  // =========================================================================
  // 3. PERSISTENT STATE & CROSS-TAB SYNC
  // =========================================================================

  function createEmptyState() {
    return {
      version: 1,
      settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
      turns: [],        // Array of turn records
      lockouts: [],     // Array of lockout records
      customCaps: {},   // key: `${plan}::${model}` -> { raw, weighted }
      learnedCaps: {},  // key: `${plan}::${model}::${'wkday'|'wkend'}` -> { raw, weighted, samples, lastDate, lastLockoutId }
    };
  }

  function normalizeState(raw) {
    const base = createEmptyState();
    if (!raw || typeof raw !== 'object') return base;
    base.settings = Object.assign({}, base.settings, raw.settings || {});
    if (!raw.settings || !raw.settings.planSource) {
      // Upgrade from v1.0.0 where plan defaulted to hardcoded ULTRA without auto-detection
      base.settings.planSource = 'auto';
    }
    base.settings.planCaps = Object.assign(
      JSON.parse(JSON.stringify(DEFAULT_PLAN_CAPS)),
      (raw.settings && raw.settings.planCaps) || {}
    );
    base.turns = Array.isArray(raw.turns) ? raw.turns : [];
    base.lockouts = Array.isArray(raw.lockouts) ? raw.lockouts : [];
    base.customCaps = raw.customCaps && typeof raw.customCaps === 'object' ? raw.customCaps : {};
    base.learnedCaps = raw.learnedCaps && typeof raw.learnedCaps === 'object' ? raw.learnedCaps : {};
    return base;
  }

  function loadState() {
    try {
      const saved = GM_getValue(STORAGE_KEY, null);
      return normalizeState(saved);
    } catch (e) {
      console.error('[AI Studio Usage Meter] Failed to load state:', e);
      return createEmptyState();
    }
  }

  let appState = loadState();
  const debugLog = []; // In-memory wire capture inspector (last 40 events)
  const hookStats = {
    fetchCalls: 0,
    xhrCalls: 0,
    responseStreams: 0,
    responseMethods: 0,
    matchedGen: 0,
    matchedCount: 0,
    matchedUpdate: 0,
    domFallbacks: 0,
    errors: 0,
  };

  function pushDebug(entry) {
    debugLog.unshift({ time: new Date().toLocaleTimeString(), ...entry });
    if (debugLog.length > 40) debugLog.length = 40;
    if (modalOpen && activeTab === 'tools') scheduleUiRefresh();
  }

  // Atomic read-modify-write so multiple open AI Studio tabs never clobber each other
  function mutateState(mutatorFn) {
    const latest = loadState();
    mutatorFn(latest);
    appState = latest;
    try {
      GM_setValue(STORAGE_KEY, latest);
    } catch (e) {
      console.error('[AI Studio Usage Meter] Failed to save state:', e);
    }
    scheduleUiRefresh();
    return latest;
  }

  if (typeof GM_addValueChangeListener === 'function') {
    GM_addValueChangeListener(STORAGE_KEY, (_name, _oldVal, newVal, remote) => {
      if (remote && newVal) {
        appState = normalizeState(newVal);
        scheduleUiRefresh();
      }
    });
  }

  // =========================================================================
  // 4. ANALYTICS & CAP RESOLUTION ENGINE
  // =========================================================================

  function turnCountsTowardQuota(turn, settings) {
    if (turn.status === 'rate_limited') return false;
    if (turn.status === 'safety_block') return !!settings.countSafetyBlocks;
    if (turn.status === 'crash_5xx') return !!settings.countCrashes5xx;
    return true;
  }

  function resolveCapForModel(state, plan, model, isWeekend) {
    const p = (plan || state.settings.plan || 'ULTRA').toUpperCase();
    const m = normalizeModel(model);
    const customKey = `${p}::${m}`;
    if (state.customCaps[customKey] && state.customCaps[customKey].raw > 0) {
      return {
        raw: state.customCaps[customKey].raw,
        weighted: state.customCaps[customKey].weighted || Math.round(state.customCaps[customKey].raw * 1.2),
        source: 'Custom',
      };
    }

    const dayType = isWeekend ? 'wkend' : 'wkday';
    const exactKey = `${p}::${m}::${dayType}`;
    const otherKey = `${p}::${m}::${isWeekend ? 'wkday' : 'wkend'}`;
    if (state.learnedCaps[exactKey] && state.learnedCaps[exactKey].raw > 0) {
      const lc = state.learnedCaps[exactKey];
      return {
        raw: lc.raw,
        weighted: lc.weighted,
        source: `Learned (${isWeekend ? 'Wkend' : 'Wkday'} • n=${lc.samples || 1})`,
      };
    }
    if (state.learnedCaps[otherKey] && state.learnedCaps[otherKey].raw > 0) {
      const lc = state.learnedCaps[otherKey];
      return {
        raw: lc.raw,
        weighted: lc.weighted,
        source: `Learned (${isWeekend ? 'Wkday' : 'Wkend'} fallback)`,
      };
    }

    const planCap = state.settings.planCaps[p] || DEFAULT_PLAN_CAPS.ULTRA;
    return {
      raw: planCap.raw,
      weighted: planCap.weighted,
      source: `${p} Baseline`,
    };
  }

  function recomputeLearnedCapsFromLockouts(state) {
    // Rebuilds learnedCaps cleanly from lockouts (using average/median of recorded lockouts per bucket)
    const groups = {};
    for (const lo of state.lockouts) {
      if (lo.ignored) continue;
      if (!lo.rawTok || lo.rawTok <= 0) continue;
      const dayType = lo.isWeekend ? 'wkend' : 'wkday';
      const key = `${lo.plan.toUpperCase()}::${normalizeModel(lo.model)}::${dayType}`;
      if (!groups[key]) groups[key] = [];
      groups[key].push(lo);
    }
    const nextLearned = {};
    for (const [key, items] of Object.entries(groups)) {
      const raws = items.map(x => x.rawTok).sort((a, b) => a - b);
      const w5s = items.map(x => x.w5Tok).sort((a, b) => a - b);
      const mid = Math.floor(raws.length / 2);
      const medRaw = raws.length % 2 ? raws[mid] : Math.round((raws[mid - 1] + raws[mid]) / 2);
      const medW5 = w5s.length % 2 ? w5s[mid] : Math.round((w5s[mid - 1] + w5s[mid]) / 2);
      const latest = items[items.length - 1];
      nextLearned[key] = {
        raw: medRaw,
        weighted: medW5,
        samples: items.length,
        lastDate: latest.pstDay,
        lastLockoutId: latest.id,
      };
    }
    state.learnedCaps = nextLearned;
  }

  function newBucket() {
    return {
      chats: new Set(),
      turns: 0,
      safetyBlocks: 0,
      crashes: 0,
      inTok: 0,
      outTok: 0,
      thinkTok: 0,
      rawTok: 0,
      w5Tok: 0,
      costUncached: 0,
      costCached75: 0,
    };
  }

  function addTurnToBucket(b, t, countsForQuota) {
    if (t.chatId) b.chats.add(t.chatId);
    if (t.status === 'safety_block') b.safetyBlocks += 1;
    if (t.status === 'crash_5xx') b.crashes += 1;
    if (!countsForQuota) return;
    const inT = t.inTok || 0;
    const outT = t.outTok || 0;
    const thT = t.thinkTok || 0;
    const raw = inT + outT + thT;
    const w5 = inT + 5 * (outT + thT);
    const costs = computeCosts(t.model, inT, outT, thT);
    b.turns += 1;
    b.inTok += inT;
    b.outTok += outT;
    b.thinkTok += thT;
    b.rawTok += raw;
    b.w5Tok += w5;
    b.costUncached += costs.costUncached;
    b.costCached75 += costs.costCached75;
  }

  function computeAnalytics(state) {
    const settings = state.settings;
    const reset = getResetCountdown(settings.timezoneMode);
    const today = reset.todayStr;

    const todayByModel = {};
    const todayCombined = newBucket();
    const todayTurns = [];
    const daily = {};
    const weekly = {};
    const byModel = {};
    const inCycle = newBucket();
    const preCycle = newBucket();
    const activeCycleDays = new Set();

    for (const t of state.turns) {
      const counts = turnCountsTowardQuota(t, settings);
      const day = t.pstDay || getPacificParts(t.ts, settings.timezoneMode).dayStr;
      const model = normalizeModel(t.model);
      const wk = getIsoWeek(day);

      if (!daily[day]) daily[day] = newBucket();
      if (!weekly[wk]) weekly[wk] = newBucket();
      if (!byModel[model]) byModel[model] = newBucket();

      addTurnToBucket(daily[day], t, counts);
      addTurnToBucket(weekly[wk], t, counts);
      addTurnToBucket(byModel[model], t, counts);

      if (day >= settings.billingStart) {
        addTurnToBucket(inCycle, t, counts);
        if (counts) activeCycleDays.add(day);
      } else {
        addTurnToBucket(preCycle, t, counts);
      }

      if (day === today) {
        todayTurns.push(t);
        if (!todayByModel[model]) todayByModel[model] = newBucket();
        addTurnToBucket(todayByModel[model], t, counts);
        addTurnToBucket(todayCombined, t, counts);
      }
    }

    // Days elapsed in billing cycle
    const [sy, sm, sd] = (settings.billingStart || today).split('-').map(Number);
    const [ty, tm, td] = today.split('-').map(Number);
    const startUtc = Date.UTC(sy, (sm || 1) - 1, sd || 1);
    const todayUtc = Date.UTC(ty, (tm || 1) - 1, td || 1);
    const daysElapsed = Math.max(Math.floor((todayUtc - startUtc) / 86400000) + 1, 1);

    // Check which models are currently locked out today
    const lockedToday = new Set();
    for (const lo of state.lockouts) {
      if (!lo.ignored && lo.pstDay === today) lockedToday.add(normalizeModel(lo.model));
    }

    return {
      reset,
      today,
      todayByModel,
      todayCombined,
      todayTurns: todayTurns.sort((a, b) => (b.ts || 0) - (a.ts || 0)),
      lockedToday,
      daily,
      weekly,
      byModel,
      inCycle,
      preCycle,
      activeCycleDays: activeCycleDays.size,
      daysElapsed,
    };
  }

  // =========================================================================
  // 5. RECORDING TURNS & AUTO-LOCKOUT DETECTION
  // =========================================================================

  let lastDetectedModel = 'unknown';
  let lastCountTokensSnapshot = null; // { model, tokens, ts, chatId }
  let lastLockoutNoticeByModel = {};  // debounce map
  let lastActiveTurnIdByChat = {};    // for optional Drive autosave exact refinement

  function getCurrentChatId() {
    const m = location.pathname.match(/\/prompts\/([^/?#]+)/i);
    if (m) return m[1];
    return `session:${location.pathname || 'new'}`;
  }

  function getCurrentChatTitle() {
    const elTitle =
      document.querySelector('ms-prompt-header input') ||
      document.querySelector('[data-test-id="prompt-title"]') ||
      document.querySelector('h1');
    const txt = elTitle ? (elTitle.value || elTitle.textContent || '').trim() : '';
    return txt && txt !== 'Google AI Studio' ? txt.slice(0, 60) : getCurrentChatId();
  }

  function isOwnUiNode(node) {
    return !!(node && typeof node.closest === 'function' && (node.closest('#asum-hud') || node.closest('#asum-modal-backdrop') || node.closest('#asum-toast-wrap')));
  }

  function detectPlanFromDom() {
    // 1. Primary: leaf badge inside or adjacent to the account switcher button
    const accountBtns = document.querySelectorAll(
      'button.account-switcher-button, button[aria-label*="Google Account"], [class*="account-switcher"]'
    );
    for (const btn of accountBtns) {
      if (isOwnUiNode(btn)) continue;
      const leaves = btn.querySelectorAll('*');
      for (const node of leaves) {
        if (node.children && node.children.length > 0) continue;
        const txt = (node.textContent || '').trim().toUpperCase();
        if (txt === 'FREE' || txt === 'PRO' || txt === 'ULTRA') return txt;
      }
      // Also inspect immediate parent/siblings in case the badge sits next to the button
      const parent = btn.parentElement;
      if (parent && !isOwnUiNode(parent)) {
        for (const node of parent.querySelectorAll('*')) {
          if (node.children && node.children.length > 0) continue;
          const txt = (node.textContent || '').trim().toUpperCase();
          if (txt === 'FREE' || txt === 'PRO' || txt === 'ULTRA') return txt;
        }
      }
    }

    // 2. Fallback: navigation sidebar tier badge
    const navNodes = document.querySelectorAll('nav *, aside *, ms-navbar *, [class*="plan-badge"], [class*="tier-badge"], [class*="subscription"]');
    for (const node of navNodes) {
      if (isOwnUiNode(node)) continue;
      if (node.children && node.children.length > 0) continue;
      const txt = (node.textContent || '').trim().toUpperCase();
      if (txt === 'FREE' || txt === 'PRO' || txt === 'ULTRA') return txt;
    }

    return null;
  }

  function syncPlanFromDom(force = false) {
    const detected = detectPlanFromDom();
    if (!detected) return null;
    const cur = appState.settings;
    const shouldApply = force || cur.planSource !== 'manual';
    if (cur.detectedPlan !== detected || (shouldApply && (cur.plan !== detected || cur.planSource !== 'auto'))) {
      mutateState(st => {
        st.settings.detectedPlan = detected;
        if (force || st.settings.planSource !== 'manual') {
          st.settings.plan = detected;
          st.settings.planSource = 'auto';
        }
      });
    }
    return detected;
  }

  function readModelFromDom() {
    const selectors = [
      'ms-model-selector',
      'div.settings-model-selector',
      '[data-test-model-selector]',
      'ms-run-settings .model-selector',
      'ms-run-settings',
    ];
    let displayFallback = null;

    for (const sel of selectors) {
      const node = document.querySelector(sel);
      if (!node || isOwnUiNode(node) || !node.textContent) continue;
      const txt = node.textContent;

      // Priority 1: Exact hyphenated model slug (e.g. "gemini-3.8-flash")
      const slugMatch = txt.match(/\b((?:gemini|gemma|learnlm|imagen|veo)-[0-9][0-9a-z._-]*)\b/i);
      if (slugMatch) {
        return normalizeModel(slugMatch[1]);
      }

      // Priority 2: Multi-word display name (e.g. "Gemini 3.8 Flash" -> "gemini-3.8-flash")
      if (!displayFallback) {
        const dispMatch = txt.match(
          /\bgemini\s+[0-9]+(?:\.[0-9]+)?(?:\s+(?:flash-lite|flash|pro|ultra|lite|nano|exp|preview|thinking|experimental|carbon|neon|argon|hydrogen|[0-9]{2,4}))+/i
        );
        if (dispMatch) {
          displayFallback = normalizeModel(dispMatch[0].replace(/\s+/g, '-'));
        }
      }
    }

    if (displayFallback) return displayFallback;
    return lastDetectedModel || 'unknown';
  }

  function readTokenCountFromDom() {
    // AI Studio shows either "109 tokens" in top header (ms-token-count .v3-token-count-value)
    // or legacy "123,456 / 1,048,576" in sidebar
    const candidates = document.querySelectorAll(
      'ms-token-count .v3-token-count-value, ms-token-count, .v3-token-count-value, .token-count-container, .token-count'
    );
    for (const node of candidates) {
      if (isOwnUiNode(node)) continue;
      const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt) continue;
      const slashMatch = txt.match(/([\d,]+)\s*\/\s*[\d,]+/);
      if (slashMatch) {
        const val = parseInt(slashMatch[1].replace(/,/g, ''), 10);
        if (Number.isFinite(val) && val >= 0) return val;
      }
      const tokMatch = txt.match(/([\d,]+)\s*tokens?\b/i);
      if (tokMatch) {
        const val = parseInt(tokMatch[1].replace(/,/g, ''), 10);
        if (Number.isFinite(val) && val >= 0) return val;
      }
    }
    return null;
  }

  function recordTurn(turnData) {
    const now = turnData.ts || Date.now();
    const model = normalizeModel(turnData.model || readModelFromDom());
    lastDetectedModel = model;
    const pst = getPacificParts(now, appState.settings.timezoneMode);
    const id = turnData.id || uid('turn');

    const record = {
      id,
      ts: now,
      pstDay: turnData.pstDay || pst.dayStr,
      isWeekend: turnData.isWeekend !== undefined ? turnData.isWeekend : pst.isWeekend,
      model,
      chatId: turnData.chatId || getCurrentChatId(),
      chatTitle: turnData.chatTitle || getCurrentChatTitle(),
      inTok: Math.max(0, Math.round(turnData.inTok || 0)),
      outTok: Math.max(0, Math.round(turnData.outTok || 0)),
      thinkTok: Math.max(0, Math.round(turnData.thinkTok || 0)),
      status: turnData.status || 'ok', // 'ok' | 'safety_block' | 'crash_5xx' | 'rate_limited'
      source: turnData.source || 'estimate',
      note: turnData.note || '',
    };

    mutateState(st => {
      const idx = st.turns.findIndex(x => x.id === record.id);
      if (idx >= 0) st.turns[idx] = record;
      else st.turns.push(record);
    });

    lastActiveTurnIdByChat[record.chatId] = { id: record.id, ts: now, source: record.source };
    return record;
  }

  function recordLockoutEvent({ model, triggerSource, attemptedInTok = 0, autoConfirm = true, reasonText = '' }) {
    const m = normalizeModel(model || lastDetectedModel || readModelFromDom());
    if (!m || m === 'unknown') return null;

    const now = Date.now();
    const debounceKey = `${m}::${getResetCountdown(appState.settings.timezoneMode).todayStr}`;
    if (triggerSource !== 'manual' && lastLockoutNoticeByModel[debounceKey] && now - lastLockoutNoticeByModel[debounceKey] < 10 * 60 * 1000) {
      return null; // Already captured this lockout recently
    }
    lastLockoutNoticeByModel[debounceKey] = now;

    const analytics = computeAnalytics(appState);
    const bucket = analytics.todayByModel[m] || newBucket();
    const pst = getPacificParts(now, appState.settings.timezoneMode);
    const plan = appState.settings.plan.toUpperCase();

    // If autoConfirm is false (e.g., ambiguous 429 that might just be RPM), ask via toast first
    if (!autoConfirm || !appState.settings.autoSaveLockout) {
      showToast(
        `⚠️ Rate limit on ${m} (${fmtM(bucket.rawTok)} raw today). Save as daily cap?`,
        'warn',
        [
          {
            label: 'Save Daily Cap',
            onClick: () => recordLockoutEvent({ model: m, triggerSource: `${triggerSource}_confirmed`, attemptedInTok, autoConfirm: true, reasonText }),
          },
          { label: 'Just RPM', onClick: () => {} },
        ],
        18000
      );
      return null;
    }

    const lockout = {
      id: uid('lo'),
      ts: now,
      pstDay: pst.dayStr,
      dayOfWeek: weekdayLabelFromDayStr(pst.dayStr).name,
      isWeekend: pst.isWeekend,
      plan,
      model: m,
      chats: bucket.chats.size,
      turns: bucket.turns,
      safetyBlocks: bucket.safetyBlocks,
      crashes: bucket.crashes,
      inTok: bucket.inTok,
      outTok: bucket.outTok,
      thinkTok: bucket.thinkTok,
      rawTok: bucket.rawTok,
      w5Tok: bucket.w5Tok,
      attemptedInTok: Math.round(attemptedInTok || 0),
      triggerSource,
      reasonText: (reasonText || '').slice(0, 140),
      ignored: false,
    };

    mutateState(st => {
      st.lockouts.push(lockout);
      recomputeLearnedCapsFromLockouts(st);
    });

    const dayTag = lockout.isWeekend ? 'Weekend' : 'Weekday';
    const msg = lockout.rawTok > 0
      ? `🔒 Daily limit saved for ${m} (${plan} ${dayTag}): ${fmtM(lockout.rawTok)} raw / ${fmtM(lockout.w5Tok)} 5x`
      : `🔒 Daily lockout logged for ${m} (${plan} ${dayTag}) — 0 tracked tokens today`;

    showToast(
      msg,
      'error',
      [
        {
          label: 'Undo',
          onClick: () => {
            mutateState(st => {
              st.lockouts = st.lockouts.filter(x => x.id !== lockout.id);
              recomputeLearnedCapsFromLockouts(st);
            });
            showToast(`Removed lockout record for ${m}`, 'info', [], 3000);
          },
        },
      ],
      12000
    );

    return lockout;
  }

  // =========================================================================
  // 6. WIRE PAYLOAD PARSERS (PROTOBUF-JSON + STANDARD GEMINI JSON + DRIVE)
  // =========================================================================

  function extractModelFromRequest(url, bodyText) {
    // 1. Check URL (standard API)
    const urlMatch = String(url).match(/\/models\/([a-z0-9._-]+)(?:[:/?]|$)/i);
    if (urlMatch) return normalizeModel(urlMatch[1]);

    // 2. Check JSON body (MakerSuiteService JSON+protobuf or object)
    if (bodyText && typeof bodyText === 'string') {
      try {
        const parsed = JSON.parse(bodyText);
        if (Array.isArray(parsed)) {
          if (typeof parsed[0] === 'string' && parsed[0].includes('models/')) {
            return normalizeModel(parsed[0]);
          }
          for (const item of parsed.slice(0, 5)) {
            if (typeof item === 'string' && /^models\/[a-z0-9._-]+$/i.test(item)) {
              return normalizeModel(item);
            }
          }
        } else if (parsed && typeof parsed === 'object' && parsed.model) {
          return normalizeModel(parsed.model);
        }
      } catch (_e) {
        const m = bodyText.match(/"models\/([a-z0-9._-]+)"/i);
        if (m) return normalizeModel(m[1]);
      }
    }
    return readModelFromDom();
  }

  function estimateRequestInputTokens(bodyText) {
    if (!bodyText || typeof bodyText !== 'string') return 0;
    try {
      const parsed = JSON.parse(bodyText);
      let charSum = 0;

      if (Array.isArray(parsed)) {
        // MakerSuiteService GenerateContent protobuf-JSON:
        // body[1] = contents array, systemInstruction may appear in later slots
        const walkStrings = (node, depth = 0) => {
          if (depth > 12 || node == null) return;
          if (typeof node === 'string') {
            // Skip base64 opaque session tokens or short role/mime markers
            if (node.length > 16 && !node.startsWith('!wc') && !/^[A-Za-z0-9+/=_-]{80,}$/.test(node)) {
              charSum += node.length;
            } else if (node.length > 0 && node.length <= 16 && !['user', 'model', 'text/plain', 'function'].includes(node)) {
              charSum += node.length;
            }
          } else if (Array.isArray(node)) {
            for (const el of node) walkStrings(el, depth + 1);
          }
        };
        if (parsed[1]) walkStrings(parsed[1]);
        // System instructions often sit around index 4..6 in MakerSuite requests
        for (let i = 4; i < Math.min(parsed.length, 9); i++) {
          if (Array.isArray(parsed[i])) walkStrings(parsed[i]);
        }
        return Math.ceil(charSum / 4);
      }

      if (parsed && typeof parsed === 'object') {
        const collectParts = obj => {
          if (!obj) return;
          if (Array.isArray(obj)) {
            for (const x of obj) collectParts(x);
          } else if (typeof obj === 'object') {
            if (typeof obj.text === 'string') charSum += obj.text.length;
            if (obj.parts) collectParts(obj.parts);
            if (obj.contents) collectParts(obj.contents);
            if (obj.systemInstruction) collectParts(obj.systemInstruction);
          }
        };
        collectParts(parsed);
        return Math.ceil(charSum / 4);
      }
    } catch (_e) {
      // Rough fallback
      return Math.ceil(bodyText.length / 6);
    }
    return 0;
  }

  function safeParseStreamingJson(rawText) {
    if (!rawText || typeof rawText !== 'string') return [];
    let clean = rawText.trim();
    // Strip Google XSSI prefix if present
    if (clean.startsWith(")]}'")) clean = clean.slice(4).trim();
    if (!clean) return [];

    // Try direct JSON parse first
    try {
      const full = JSON.parse(clean);
      return Array.isArray(full) ? [full] : [full];
    } catch (_e) {
      // Handle SSE (`data: {...}`) or truncated JSON stream
      const results = [];
      if (clean.includes('data:')) {
        for (const line of clean.split('\n')) {
          const trimmed = line.trim();
          if (trimmed.startsWith('data:')) {
            try { results.push(JSON.parse(trimmed.slice(5).trim())); } catch (_err) {}
          }
        }
        if (results.length) return results;
      }

      // Extract balanced top-level [...] or {...} blocks
      let depth = 0;
      let inStr = false;
      let esc = false;
      let start = -1;
      for (let i = 0; i < clean.length; i++) {
        const ch = clean[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') { inStr = true; continue; }
        if (ch === '[' || ch === '{') {
          if (depth === 0) start = i;
          depth++;
        } else if (ch === ']' || ch === '}') {
          depth--;
          if (depth === 0 && start >= 0) {
            try { results.push(JSON.parse(clean.slice(start, i + 1))); } catch (_err) {}
            start = -1;
          }
        }
      }
      return results;
    }
  }

  function extractUsageAndContentFromResponse(rawText, expectedInTok) {
    const out = {
      inTok: null,
      outTok: null,
      thinkTok: null,
      source: null,
      safetyBlocked: false,
      dailyLimitHit: false,
      rateLimitHit: false,
      errorMessage: '',
      estOutChars: 0,
      estThinkChars: 0,
    };

    if (!rawText || typeof rawText !== 'string') return out;
    const lower = rawText.toLowerCase();

    // Detect error / rate limit strings in response body
    const dailyPatterns = [
      'daily limit of tokens',
      'out of free generations',
      'daily quota',
      'tokens per day',
      'daily token limit',
      'exceeded your daily',
    ];
    if (dailyPatterns.some(p => lower.includes(p))) {
      out.dailyLimitHit = true;
      out.rateLimitHit = true;
    } else if (lower.includes('resource_exhausted') || lower.includes('quota exceeded') || lower.includes('rate limit')) {
      out.rateLimitHit = true;
    }

    if (lower.includes('"finishreason":"safety"') || lower.includes('"blockreason":"safety"') || lower.includes('prohibited_content')) {
      out.safetyBlocked = true;
    }

    const roots = safeParseStreamingJson(rawText);
    let bestUsage = null;
    let bestTier = -1; // 3 = standard usageMetadata obj, 2 = modality-verified protobuf tuple, 1 = arithmetic protobuf tuple
    let bestTotal = -1;

    const considerUsage = (inTok, outTok, thinkTok, tot, tier) => {
      if (tot <= 0 || inTok < 0 || outTok < 0 || thinkTok < 0) return;
      if (tier > bestTier || (tier === bestTier && tot >= bestTotal)) {
        bestUsage = { inTok, outTok, thinkTok };
        bestTier = tier;
        bestTotal = tot;
      }
    };

    const inspectUsageTuple = node => {
      if (!Array.isArray(node) || node.length < 3 || node.length > 20) return false;
      const p = node[0];
      const c = node[1];
      const tot = node[2];
      if (
        typeof p !== 'number' || !Number.isInteger(p) || p <= 0 || p >= 20_000_000 ||
        !(c === null || c === undefined || (typeof c === 'number' && Number.isInteger(c) && c >= 0 && c < 2_000_000)) ||
        typeof tot !== 'number' || !Number.isInteger(tot) || tot < p || tot >= 22_000_000
      ) {
        return false;
      }

      const cVal = c || 0;
      // MakerSuite UsageMetadata protobuf fields:
      // [0] promptTokenCount, [1] candidatesTokenCount, [2] totalTokenCount,
      // [3] cachedContentTokenCount, [4] promptTokensDetails (e.g. [[1, p]]),
      // [7] toolUsePromptTokenCount, [9] thoughtsTokenCount
      const hasModalityBreakdown = node.some(
        el => Array.isArray(el) && el.some(sub => Array.isArray(sub) && sub.length >= 2 && typeof sub[0] === 'number' && sub[1] === p)
      );
      const toolUseVal = typeof node[7] === 'number' && Number.isInteger(node[7]) && node[7] > 0 && node[7] < 20_000_000 ? node[7] : 0;
      const thoughtsSlotVal = typeof node[9] === 'number' && Number.isInteger(node[9]) && node[9] >= 0 && node[9] < 2_000_000 ? node[9] : null;

      let matched = false;
      let inVal = p;
      let thinkVal = 0;

      if (thoughtsSlotVal !== null && p + cVal + thoughtsSlotVal + toolUseVal === tot) {
        matched = true;
        inVal = p + toolUseVal;
        thinkVal = thoughtsSlotVal;
      } else if (p + cVal + toolUseVal === tot && (hasModalityBreakdown || tot >= 4)) {
        matched = true;
        inVal = p + toolUseVal;
        thinkVal = 0;
      } else {
        const diff = tot - p - cVal - toolUseVal;
        if (diff > 0) {
          for (let i = 3; i < node.length; i++) {
            if (typeof node[i] === 'number' && Number.isInteger(node[i]) && node[i] === diff) {
              matched = true;
              inVal = p + toolUseVal;
              thinkVal = diff;
              break;
            }
          }
          if (!matched && hasModalityBreakdown) {
            // Modality breakdown guarantees this is a real UsageMetadata tuple even if extra token slots exist
            matched = true;
            inVal = p + toolUseVal;
            thinkVal = thoughtsSlotVal !== null ? thoughtsSlotVal : diff;
          }
        }
      }

      if (matched) {
        considerUsage(inVal, cVal, thinkVal, tot, hasModalityBreakdown ? 2 : 1);
      }
      return matched;
    };

    const inspectNode = (node, depth = 0) => {
      if (depth > 18 || node == null) return;

      // Case A: Standard Gemini API JSON object with usageMetadata
      if (!Array.isArray(node) && typeof node === 'object') {
        if (node.usageMetadata && typeof node.usageMetadata === 'object') {
          const u = node.usageMetadata;
          const p = Number(u.promptTokenCount || 0);
          const toolUse = Number(u.toolUsePromptTokenCount || 0);
          const c = Number(u.candidatesTokenCount || 0);
          const th = Number(u.thoughtsTokenCount || 0);
          const tot = Number(u.totalTokenCount || 0) || (p + toolUse + c + th);
          const inferredTh = th > 0 ? th : Math.max(0, tot - p - toolUse - c);
          if (p > 0 || tot > 0) {
            considerUsage(p + toolUse, c, inferredTh, tot, 3);
          }
        }
        if (node.finishReason === 'SAFETY' || node.blockReason === 'SAFETY') {
          out.safetyBlocked = true;
        }
        if (typeof node.text === 'string') {
          if (node.thought) out.estThinkChars += node.text.length;
          else out.estOutChars += node.text.length;
        }
        if (node.error && node.error.message) {
          out.errorMessage = String(node.error.message);
        }
        for (const v of Object.values(node)) inspectNode(v, depth + 1);
        return;
      }

      // Case B: Protobuf-JSON array (MakerSuiteService/GenerateContent)
      if (Array.isArray(node)) {
        inspectUsageTuple(node);

        // Collect streamed content & thought text chunks for fallback estimation
        // MakerSuite part chunk shape: [null, "text here", ..., (optional true for isThought)]
        if (node.length >= 2 && node[0] === null && typeof node[1] === 'string' && node[1].length > 0) {
          const isThoughtPart = node.slice(2).some(v => v === true || (v === 1 && node.length >= 10));
          // Avoid counting model names or mime strings
          if (!node[1].startsWith('models/') && !node[1].startsWith('text/')) {
            if (isThoughtPart) out.estThinkChars += node[1].length;
            else out.estOutChars += node[1].length;
          }
        }

        for (const item of node) inspectNode(item, depth + 1);
      }
    };

    for (const r of roots) inspectNode(r, 0);

    if (bestUsage) {
      out.inTok = bestUsage.inTok;
      out.outTok = bestUsage.outTok;
      out.thinkTok = bestUsage.thinkTok;
      out.source = 'usage_metadata';
    }

    return out;
  }

  function parseCountTokensResponse(rawText) {
    if (!rawText) return null;
    try {
      const parsed = safeParseStreamingJson(rawText);
      for (const root of parsed) {
        if (root && typeof root === 'object' && !Array.isArray(root) && typeof root.totalTokens === 'number') {
          return root.totalTokens;
        }
        if (Array.isArray(root)) {
          // Sometimes wrapped in base64 string or directly [1234, ...]
          if (typeof root[0] === 'number' && Number.isInteger(root[0]) && root[0] > 0) {
            return root[0];
          }
          if (typeof root[0] === 'string') {
            try {
              const dec = JSON.parse(atob(root[0]));
              if (Array.isArray(dec) && typeof dec[0] === 'number') return dec[0];
            } catch (_e) {}
          }
        }
      }
    } catch (_e) {}
    return null;
  }

  function tryRefineTurnFromDriveSave(bodyText) {
    // When AI Studio autosaves to Drive, the body includes chunkedPrompt.chunks with exact tokenCount
    if (!bodyText || typeof bodyText !== 'string' || !bodyText.includes('chunkedPrompt')) return;
    try {
      // Extract JSON payload even from multipart/related upload bodies
      const startIdx = bodyText.indexOf('{"');
      if (startIdx < 0) return;
      const jsonPart = bodyText.slice(startIdx);
      const endIdx = jsonPart.lastIndexOf('}');
      if (endIdx < 0) return;
      const data = JSON.parse(jsonPart.slice(0, endIdx + 1));
      const chunks = data?.chunkedPrompt?.chunks;
      if (!Array.isArray(chunks) || chunks.length === 0) return;

      const chatId = getCurrentChatId();
      const recent = lastActiveTurnIdByChat[chatId];
      if (!recent || Date.now() - recent.ts > 30_000) return;
      if (recent.source === 'usage_metadata') return; // Already exact!

      // Compute exact running context and last turn tokens from Drive JSON chunks
      const sysText = data?.systemInstruction?.text ||
        (Array.isArray(data?.systemInstruction?.parts) ? data.systemInstruction.parts.map(p => p?.text || '').join('') : '');
      let runningCtx = Math.floor(sysText.length / 4);
      let lastTurnIn = 0;
      let lastTurnOut = 0;
      let lastTurnThink = 0;
      let pendingUser = false;

      for (const ch of chunks) {
        const toks = ch.tokenCount != null
          ? Number(ch.tokenCount)
          : Math.floor(((ch.text || '') + (Array.isArray(ch.parts) ? ch.parts.map(p => p?.text || '').join('') : '')).length / 4);
        if (ch.role === 'user') {
          runningCtx += toks;
          pendingUser = true;
        } else if (ch.role === 'model') {
          if (ch.errorMessage) {
            pendingUser = false;
            continue;
          }
          if (pendingUser) {
            lastTurnIn = runningCtx;
            lastTurnOut = 0;
            lastTurnThink = 0;
            pendingUser = false;
          }
          if (ch.isThought) lastTurnThink += toks;
          else {
            lastTurnOut += toks;
            runningCtx += toks;
          }
        }
      }

      if (lastTurnIn > 0) {
        mutateState(st => {
          const t = st.turns.find(x => x.id === recent.id);
          if (t && t.source !== 'usage_metadata') {
            t.inTok = lastTurnIn;
            t.outTok = lastTurnOut;
            t.thinkTok = lastTurnThink;
            t.source = 'drive_sync';
          }
        });
        recent.source = 'drive_sync';
      }
    } catch (_e) {}
  }

  // =========================================================================
  // 7. MULTI-LAYER NETWORK INTERCEPTION (FETCH + RESPONSE STREAM + XHR + UPDATEPROMPT + DOM FALLBACK)
  // =========================================================================

  function extractUrlString(input) {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.href;
    if (input && typeof input.url === 'string') return input.url;
    if (input && typeof input.href === 'string') return input.href;
    try { return String(input || ''); } catch (_e) { return ''; }
  }

  function decodeBodySync(body) {
    if (!body) return '';
    if (typeof body === 'string') return body;
    try {
      if (body instanceof URLSearchParams) return body.toString();
      if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body));
      if (ArrayBuffer.isView(body)) return new TextDecoder().decode(body);
    } catch (_e) {}
    return '';
  }

  function isGenerateUrl(url) {
    const u = String(url || '');
    return (
      (u.includes('clients6.google.com') && /GenerateContent/i.test(u)) ||
      (u.includes('generativelanguage.googleapis.com') && /:(stream)?generateContent/i.test(u))
    );
  }

  function isCountTokensUrl(url) {
    const u = String(url || '');
    return (
      (u.includes('clients6.google.com') && /CountTokens/i.test(u)) ||
      (u.includes('generativelanguage.googleapis.com') && /:countTokens/i.test(u))
    );
  }

  function isUpdatePromptUrl(url) {
    const u = String(url || '');
    return u.includes('clients6.google.com') && /(?:UpdatePrompt|CreatePrompt)/i.test(u);
  }

  function isDriveSaveUrl(url) {
    const u = String(url || '');
    return u.includes('googleapis.com/upload/drive/') || u.includes('googleapis.com/drive/v3/files');
  }

  function isTrackedRpcUrl(url) {
    return isGenerateUrl(url) || isCountTokensUrl(url) || isUpdatePromptUrl(url);
  }

  function recordHookError(transport, url, err) {
    hookStats.errors++;
    const msg = err && err.message ? err.message : String(err || 'unknown error');
    try { console.warn(`[AI Studio Usage Meter] ${transport} hook error (${url}):`, err); } catch (_e) {}
    pushDebug({
      kind: `ERR (${transport})`,
      model: readModelFromDom(),
      http: 0,
      inTok: 0,
      outTok: 0,
      thinkTok: 0,
      source: msg.slice(0, 80),
    });
  }

  const seenUpdatePromptTurns = new Set();
  const lastGenSignature = { key: '', ts: 0 };

  function handleUpdatePromptComplete({ resText, transport = 'net', status = 200 }) {
    if (!resText || status >= 400) return;
    const roots = safeParseStreamingJson(resText);
    const root = roots && roots[0];
    if (!Array.isArray(root)) return;

    const rawPromptId = typeof root[0] === 'string' ? root[0] : '';
    const chatId = rawPromptId.replace(/^prompts\//i, '') || getCurrentChatId();
    const rpcModel = typeof root[3]?.[2] === 'string' ? normalizeModel(root[3][2]) : '';
    if (rpcModel && rpcModel !== 'unknown') lastDetectedModel = rpcModel;
    const chatTitle = typeof root[4]?.[0] === 'string' && root[4][0].trim()
      ? root[4][0].trim().slice(0, 60)
      : getCurrentChatTitle();
    const chunks = Array.isArray(root[13]?.[0]) ? root[13][0] : [];
    if (chunks.length === 0) return;

    let runningCtx = 0;
    let pendingUser = false;
    let lastIn = 0;
    let lastOut = 0;
    let lastThink = 0;
    let lastModelTsMs = 0;
    let lastModelIdx = -1;

    chunks.forEach((ch, idx) => {
      if (!Array.isArray(ch)) return;
      const role = ch[8];
      const textStr = typeof ch[0] === 'string' ? ch[0] : '';
      const toks = typeof ch[18] === 'number' && Number.isFinite(ch[18]) ? ch[18] : Math.floor(textStr.length / 4);
      const isThought = ch[19] === true || ch[19] === 1;
      const tsSec = Array.isArray(ch[32]) && ch[32][0] ? Number(ch[32][0]) : 0;
      const tsMs = tsSec > 1_000_000_000 ? tsSec * 1000 : 0;

      if (role === 'user') {
        runningCtx += toks;
        pendingUser = true;
      } else if (role === 'model') {
        if (pendingUser) {
          lastIn = runningCtx;
          lastOut = 0;
          lastThink = 0;
          pendingUser = false;
        }
        if (isThought) lastThink += toks;
        else {
          lastOut += toks;
          runningCtx += toks;
        }
        if (tsMs) lastModelTsMs = tsMs;
        lastModelIdx = idx;
      }
    });

    pushDebug({
      kind: `UpdatePrompt (${transport})`,
      model: rpcModel || readModelFromDom(),
      http: status,
      inTok: lastIn,
      outTok: lastOut,
      thinkTok: lastThink,
      source: 'update_prompt',
    });

    if (lastModelIdx < 0 || (lastIn === 0 && lastOut === 0)) return;

    const now = Date.now();
    const turnKey = `${chatId}::${lastModelIdx}::${Math.round(lastModelTsMs / 1000)}`;
    const recent = lastActiveTurnIdByChat[chatId];

    // Case 1: Recent turn already recorded for this chat -> backfill title/model or refine if non-exact
    if (recent && now - recent.ts < 45_000) {
      seenUpdatePromptTurns.add(turnKey);
      mutateState(st => {
        const t = st.turns.find(x => x.id === recent.id);
        if (!t) return;
        if (chatTitle && (!t.chatTitle || t.chatTitle === chatId)) t.chatTitle = chatTitle;
        if (rpcModel && rpcModel !== 'unknown' && (t.model === 'unknown' || !t.model.includes('-'))) {
          t.model = rpcModel;
        }
        if (t.source !== 'usage_metadata') {
          t.inTok = lastIn;
          t.outTok = lastOut;
          t.thinkTok = Math.max(t.thinkTok || 0, lastThink);
          t.source = 'update_prompt';
          recent.source = 'update_prompt';
        }
      });
      return;
    }

    // Case 2: Safety net — GenerateContent was missed, and this model chunk is fresh (< 2 min old)
    const isFresh = lastModelTsMs > 0 ? Math.abs(now - lastModelTsMs) < 120_000 : false;
    if (!isFresh || seenUpdatePromptTurns.has(turnKey)) return;

    const alreadyInState = appState.turns.some(
      t => t.chatId === chatId && Math.abs((t.ts || 0) - lastModelTsMs) < 20_000
    );
    seenUpdatePromptTurns.add(turnKey);
    if (alreadyInState) return;

    recordTurn({
      ts: lastModelTsMs || now,
      model: rpcModel || readModelFromDom(),
      chatId,
      chatTitle,
      inTok: lastIn,
      outTok: lastOut,
      thinkTok: lastThink,
      status: 'ok',
      source: 'update_prompt',
    });
  }

  function handleGenerateComplete({ url, reqBodyText, status, resText, preDomTokens, preModel, chatId, chatTitle, transport = 'net' }) {
    const model = extractModelFromRequest(url, reqBodyText) || preModel || readModelFromDom();
    const estReqIn = estimateRequestInputTokens(reqBodyText);

    // Note: AI Studio's CountTokens RPC often counts ONLY the new user message chunk (e.g. 5 tokens),
    // whereas ms-token-count (preDomTokens) holds the full conversation context.
    let bestFallbackIn = estReqIn;
    let fallbackSource = 'estimate';
    const recentCountTok = (
      lastCountTokensSnapshot &&
      Date.now() - lastCountTokensSnapshot.ts < 90_000 &&
      lastCountTokensSnapshot.chatId === chatId &&
      lastCountTokensSnapshot.tokens > 0
    ) ? lastCountTokensSnapshot.tokens : 0;

    if (preDomTokens != null && preDomTokens > 0) {
      bestFallbackIn = preDomTokens + (recentCountTok > 0 && recentCountTok < preDomTokens ? recentCountTok : 0);
      fallbackSource = 'ui_counter';
    } else if (recentCountTok > 0 && recentCountTok >= estReqIn) {
      bestFallbackIn = recentCountTok;
      fallbackSource = 'count_tokens';
    }

    const parsed = extractUsageAndContentFromResponse(resText, bestFallbackIn);

    pushDebug({
      kind: `GenerateContent (${transport})`,
      model,
      http: status,
      inTok: parsed.inTok ?? bestFallbackIn,
      outTok: parsed.outTok ?? Math.ceil(parsed.estOutChars / 4),
      thinkTok: parsed.thinkTok ?? Math.ceil(parsed.estThinkChars / 4),
      source: parsed.source || fallbackSource,
      dailyLimit: parsed.dailyLimitHit,
      rateLimit: parsed.rateLimitHit || status === 429,
      safety: parsed.safetyBlocked,
    });

    // 1. Rate Limit / Daily Lockout
    if (status === 429 || parsed.dailyLimitHit || parsed.rateLimitHit) {
      recordLockoutEvent({
        model,
        triggerSource: parsed.dailyLimitHit ? 'rpc_daily_limit' : `http_${status || '429'}`,
        attemptedInTok: parsed.inTok || bestFallbackIn,
        autoConfirm: parsed.dailyLimitHit, // Auto-save on explicit daily msg; confirm on generic 429
        reasonText: parsed.errorMessage || `HTTP ${status}`,
      });
      return;
    }

    // 2. Server Crash (500 / 503)
    if (status >= 500) {
      recordTurn({
        model,
        chatId,
        chatTitle,
        inTok: parsed.inTok || bestFallbackIn,
        outTok: parsed.outTok || Math.ceil(parsed.estOutChars / 4),
        thinkTok: parsed.thinkTok || Math.ceil(parsed.estThinkChars / 4),
        status: 'crash_5xx',
        source: parsed.source || fallbackSource,
        note: `HTTP ${status}`,
      });
      return;
    }

    // Ignore 4xx client errors (except 429 handled above)
    if (status >= 400) return;

    // 3. Normal completion or Safety Block
    const inTok = parsed.inTok !== null ? parsed.inTok : bestFallbackIn;
    const outTok = parsed.outTok !== null ? parsed.outTok : Math.ceil(parsed.estOutChars / 4);
    const thinkTok = parsed.thinkTok !== null ? parsed.thinkTok : Math.ceil(parsed.estThinkChars / 4);
    const source = parsed.source || fallbackSource;
    const isSafety = parsed.safetyBlocked || (outTok === 0 && thinkTok === 0 && parsed.estOutChars === 0 && inTok > 0);

    // Deduplicate in case multiple capture layers ever see the exact same response
    const now = Date.now();
    const sig = `${chatId}|${model}|${inTok}|${outTok}|${thinkTok}`;
    if (lastGenSignature.key === sig && now - lastGenSignature.ts < 2000) return;
    lastGenSignature.key = sig;
    lastGenSignature.ts = now;

    // If a fallback turn (dom_fallback / update_prompt) was just recorded for this turn, upgrade it in place
    const recent = lastActiveTurnIdByChat[chatId];
    const upgradeId = (
      recent &&
      now - recent.ts < 15_000 &&
      (recent.source === 'dom_fallback' || recent.source === 'update_prompt') &&
      source === 'usage_metadata'
    ) ? recent.id : undefined;

    recordTurn({
      id: upgradeId,
      model,
      chatId,
      chatTitle,
      inTok,
      outTok,
      thinkTok,
      status: isSafety ? 'safety_block' : 'ok',
      source,
    });
  }

  function dispatchCapturedRpc({ url, reqBodyText = '', status = 200, resText = '', preDomTokens = null, preModel = null, chatId = '', chatTitle = '', transport = 'net' }) {
    try {
      if (isCountTokensUrl(url)) {
        hookStats.matchedCount++;
        const toks = parseCountTokensResponse(resText);
        if (toks && toks > 0) {
          lastCountTokensSnapshot = {
            model: extractModelFromRequest(url, reqBodyText),
            tokens: toks,
            ts: Date.now(),
            chatId: chatId || getCurrentChatId(),
          };
          pushDebug({ kind: `CountTokens (${transport})`, model: lastCountTokensSnapshot.model, http: status, inTok: toks });
        }
      } else if (isGenerateUrl(url)) {
        hookStats.matchedGen++;
        handleGenerateComplete({
          url,
          reqBodyText,
          status,
          resText,
          preDomTokens,
          preModel,
          chatId: chatId || getCurrentChatId(),
          chatTitle: chatTitle || getCurrentChatTitle(),
          transport,
        });
      } else if (isUpdatePromptUrl(url)) {
        hookStats.matchedUpdate++;
        handleUpdatePromptComplete({ resText, transport, status });
      }
    } catch (err) {
      recordHookError(transport, url, err);
    }
  }

  async function readResponseStreamSafe(res) {
    if (!res) return '';
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let acc = '';
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (value) acc += decoder.decode(value, { stream: true });
          if (done) break;
        }
      } catch (_streamErr) {
        // Keep everything received prior to abort/cancel
      } finally {
        try { acc += decoder.decode(); } catch (_e) {}
      }
      return acc;
    }
    return await res.text();
  }

  const handledResponses = new WeakSet();
  const streamMetaMap = new WeakMap();

  // Layer 1: Hook window.fetch
  const origFetch = PAGE_WIN.fetch;
  if (typeof origFetch === 'function') {
    PAGE_WIN.fetch = function (input, init) {
      hookStats.fetchCalls++;
      const url = extractUrlString(input);
      let reqBodyText = init && init.body ? decodeBodySync(init.body) : '';
      let reqBodyPromise = null;
      if (!reqBodyText && input && typeof input === 'object' && typeof input.clone === 'function') {
        try { reqBodyPromise = input.clone().text().catch(() => ''); } catch (_e) {}
      }

      if (isDriveSaveUrl(url) && reqBodyText) {
        tryRefineTurnFromDriveSave(reqBodyText);
      }

      const tracked = isTrackedRpcUrl(url);
      const isGen = tracked && isGenerateUrl(url);
      const preDomTokens = isGen ? readTokenCountFromDom() : null;
      const preModel = isGen ? extractModelFromRequest(url, reqBodyText) : null;
      const chatId = tracked ? getCurrentChatId() : '';
      const chatTitle = isGen ? getCurrentChatTitle() : '';

      const promise = origFetch.apply(this, arguments);

      if (tracked && promise && typeof promise.then === 'function') {
        promise
          .then(async res => {
            try {
              const status = res.status;
              const cloned = res.clone();
              handledResponses.add(res);
              const [text, asyncReqBody] = await Promise.all([
                readResponseStreamSafe(cloned),
                reqBodyPromise || Promise.resolve(reqBodyText),
              ]);
              dispatchCapturedRpc({
                url,
                reqBodyText: asyncReqBody || reqBodyText,
                status,
                resText: text,
                preDomTokens,
                preModel,
                chatId,
                chatTitle,
                transport: 'fetch',
              });
            } catch (err) {
              recordHookError('fetch', url, err);
            }
          })
          .catch(err => {
            if (isGen) recordHookError('fetch-net', url, err);
          });
      }

      return promise;
    };
  }

  // Layer 2: Hook Response.prototype + ReadableStream.prototype.getReader
  // Catches fetch responses EVEN IF the page cached native window.fetch before Tampermonkey injected!
  try {
    const RespProto = PAGE_WIN.Response && PAGE_WIN.Response.prototype;
    const StreamProto = PAGE_WIN.ReadableStream && PAGE_WIN.ReadableStream.prototype;

    if (RespProto) {
      const bodyDesc = Object.getOwnPropertyDescriptor(RespProto, 'body');
      if (bodyDesc && typeof bodyDesc.get === 'function' && bodyDesc.configurable) {
        const origBodyGet = bodyDesc.get;
        Object.defineProperty(RespProto, 'body', {
          configurable: true,
          enumerable: bodyDesc.enumerable,
          get: function () {
            const stream = origBodyGet.call(this);
            try {
              if (stream && !handledResponses.has(this) && isTrackedRpcUrl(this.url)) {
                streamMetaMap.set(stream, {
                  res: this,
                  url: this.url,
                  status: this.status,
                  preDomTokens: isGenerateUrl(this.url) ? readTokenCountFromDom() : null,
                  preModel: isGenerateUrl(this.url) ? readModelFromDom() : null,
                  chatId: getCurrentChatId(),
                  chatTitle: isGenerateUrl(this.url) ? getCurrentChatTitle() : '',
                });
              }
            } catch (_e) {}
            return stream;
          },
        });
      }

      for (const methodName of ['text', 'json', 'arrayBuffer']) {
        const origMethod = RespProto[methodName];
        if (typeof origMethod !== 'function') continue;
        RespProto[methodName] = function () {
          const url = this && this.url ? String(this.url) : '';
          const shouldTap = !handledResponses.has(this) && isTrackedRpcUrl(url);
          const status = shouldTap ? this.status : 0;
          const preDomTokens = shouldTap && isGenerateUrl(url) ? readTokenCountFromDom() : null;
          const preModel = shouldTap && isGenerateUrl(url) ? readModelFromDom() : null;
          const chatId = shouldTap ? getCurrentChatId() : '';
          const chatTitle = shouldTap && isGenerateUrl(url) ? getCurrentChatTitle() : '';
          if (shouldTap) {
            handledResponses.add(this);
            hookStats.responseMethods++;
          }
          const p = origMethod.apply(this, arguments);
          if (shouldTap && p && typeof p.then === 'function') {
            p.then(val => {
              try {
                let resText = '';
                if (methodName === 'text') resText = typeof val === 'string' ? val : '';
                else if (methodName === 'json') resText = JSON.stringify(val);
                else if (methodName === 'arrayBuffer' && val instanceof ArrayBuffer) {
                  resText = new TextDecoder().decode(new Uint8Array(val));
                }
                dispatchCapturedRpc({
                  url,
                  status,
                  resText,
                  preDomTokens,
                  preModel,
                  chatId,
                  chatTitle,
                  transport: `resp.${methodName}`,
                });
              } catch (err) {
                recordHookError(`resp.${methodName}`, url, err);
              }
            }).catch(() => {});
          }
          return p;
        };
      }
    }

    if (StreamProto && typeof StreamProto.pipeThrough === 'function') {
      const origPipeThrough = StreamProto.pipeThrough;
      StreamProto.pipeThrough = function () {
        const outStream = origPipeThrough.apply(this, arguments);
        try {
          const meta = streamMetaMap.get(this);
          if (meta && outStream && typeof outStream === 'object') {
            streamMetaMap.set(outStream, meta);
          }
        } catch (_e) {}
        return outStream;
      };
    }

    if (StreamProto && typeof StreamProto.getReader === 'function') {
      const origGetReader = StreamProto.getReader;
      StreamProto.getReader = function () {
        const reader = origGetReader.apply(this, arguments);
        const meta = streamMetaMap.get(this);
        if (meta && !handledResponses.has(meta.res) && reader && typeof reader.read === 'function') {
          handledResponses.add(meta.res);
          hookStats.responseStreams++;
          const decoder = new TextDecoder();
          let acc = '';
          let finalized = false;

          const finalize = () => {
            if (finalized) return;
            finalized = true;
            try { acc += decoder.decode(); } catch (_e) {}
            if (acc || meta.status >= 400) {
              dispatchCapturedRpc({
                url: meta.url,
                status: meta.status,
                resText: acc,
                preDomTokens: meta.preDomTokens,
                preModel: meta.preModel,
                chatId: meta.chatId,
                chatTitle: meta.chatTitle,
                transport: 'resp.stream',
              });
            }
          };

          const origRead = reader.read.bind(reader);
          reader.read = function () {
            return origRead().then(
              chunk => {
                try {
                  if (chunk && chunk.value) {
                    acc += typeof chunk.value === 'string'
                      ? chunk.value
                      : decoder.decode(chunk.value, { stream: true });
                  }
                  if (chunk && chunk.done) finalize();
                } catch (_e) {}
                return chunk;
              },
              err => {
                try { if (acc) finalize(); } catch (_e) {}
                throw err;
              }
            );
          };

          if (typeof reader.cancel === 'function') {
            const origCancel = reader.cancel.bind(reader);
            reader.cancel = function () {
              try { if (acc) finalize(); } catch (_e) {}
              return origCancel.apply(this, arguments);
            };
          }
        }
        return reader;
      };
    }
  } catch (err) {
    recordHookError('ResponseProtoInit', '', err);
  }

  // Layer 3: Hook XMLHttpRequest (supports text, arraybuffer, blob, json, and chunk buffering against abort)
  function extractXhrTextSync(xhr) {
    try {
      const rt = xhr.responseType || '';
      if (rt === '' || rt === 'text') {
        return typeof xhr.responseText === 'string' ? xhr.responseText : '';
      }
      if (rt === 'arraybuffer' && xhr.response instanceof ArrayBuffer) {
        return new TextDecoder().decode(new Uint8Array(xhr.response));
      }
      if (rt === 'json' && xhr.response != null) {
        return JSON.stringify(xhr.response);
      }
    } catch (_e) {}
    return '';
  }

  const origXhrOpen = PAGE_WIN.XMLHttpRequest.prototype.open;
  const origXhrSend = PAGE_WIN.XMLHttpRequest.prototype.send;

  PAGE_WIN.XMLHttpRequest.prototype.open = function (_method, url) {
    this.__asumUrl = extractUrlString(url);
    this.__asumLastText = '';
    this.__asumDone = false;
    return origXhrOpen.apply(this, arguments);
  };

  PAGE_WIN.XMLHttpRequest.prototype.send = function (body) {
    hookStats.xhrCalls++;
    const url = this.__asumUrl || '';
    const reqBodyText = decodeBodySync(body);

    if (isDriveSaveUrl(url) && reqBodyText) {
      tryRefineTurnFromDriveSave(reqBodyText);
    }

    const tracked = isTrackedRpcUrl(url);
    const isGen = tracked && isGenerateUrl(url);

    if (tracked) {
      const preDomTokens = isGen ? readTokenCountFromDom() : null;
      const preModel = isGen ? extractModelFromRequest(url, reqBodyText) : null;
      const chatId = getCurrentChatId();
      const chatTitle = isGen ? getCurrentChatTitle() : '';

      const snapshotChunk = () => {
        const chunkText = extractXhrTextSync(this);
        if (chunkText && chunkText.length >= (this.__asumLastText || '').length) {
          this.__asumLastText = chunkText;
        }
      };

      const finishXhr = () => {
        if (this.__asumDone) return;
        this.__asumDone = true;
        try {
          const status = this.status;
          const rt = this.responseType || '';
          if (rt === 'blob' && this.response && typeof this.response.text === 'function') {
            this.response.text().then(text => {
              dispatchCapturedRpc({
                url,
                reqBodyText,
                status,
                resText: text || this.__asumLastText || '',
                preDomTokens,
                preModel,
                chatId,
                chatTitle,
                transport: 'xhr.blob',
              });
            }).catch(err => recordHookError('xhr.blob', url, err));
            return;
          }
          const text = extractXhrTextSync(this) || this.__asumLastText || '';
          dispatchCapturedRpc({
            url,
            reqBodyText,
            status,
            resText: text,
            preDomTokens,
            preModel,
            chatId,
            chatTitle,
            transport: rt ? `xhr.${rt}` : 'xhr',
          });
        } catch (err) {
          recordHookError('xhr', url, err);
        }
      };

      this.addEventListener('progress', snapshotChunk);
      this.addEventListener('readystatechange', () => {
        if (this.readyState >= 3) snapshotChunk();
      });
      this.addEventListener('loadend', finishXhr);
    }

    return origXhrSend.apply(this, arguments);
  };

  // Layer 4: DOM Observer for Plan Auto-Detection, Lockout Dialogs, Model Changes & Turn Fallback
  const domFallbackState = {
    chatId: '',
    baselineTokens: null,
    userTriggeredAt: 0,
    pendingTimer: null,
    lastDomModel: '',
  };

  function startDomObservers() {
    let checkTimer = null;

    const markUserSendTrigger = () => {
      const curChat = getCurrentChatId();
      if (domFallbackState.chatId !== curChat) {
        domFallbackState.chatId = curChat;
        domFallbackState.baselineTokens = readTokenCountFromDom();
      } else if (domFallbackState.baselineTokens === null) {
        domFallbackState.baselineTokens = readTokenCountFromDom();
      }
      domFallbackState.userTriggeredAt = Date.now();
    };

    document.addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (!e.shiftKey && e.target && (e.target.tagName === 'TEXTAREA' || e.target.isContentEditable)))) {
        markUserSendTrigger();
      }
    }, true);

    document.addEventListener('click', e => {
      const btn = e.target && typeof e.target.closest === 'function'
        ? e.target.closest('button, ms-run-button')
        : null;
      if (!btn || isOwnUiNode(btn)) return;
      const lbl = ((btn.getAttribute('aria-label') || '') + ' ' + (btn.textContent || '')).trim();
      if (/\b(run|send|submit)\b/i.test(lbl)) {
        markUserSendTrigger();
      }
    }, true);

    const scanForLockoutText = () => {
      const dialogNodes = document.querySelectorAll(
        'mat-dialog-container, [role="dialog"], [role="alertdialog"], [role="alert"], .mat-mdc-snack-bar-container, ms-error-banner, .error-message'
      );
      for (const node of dialogNodes) {
        if (isOwnUiNode(node)) continue;
        const txt = (node.textContent || '').trim();
        if (!txt) continue;
        const isDailyWall =
          /daily limit of tokens/i.test(txt) ||
          /out of free generations/i.test(txt) ||
          /reached (your|the) daily (token )?limit/i.test(txt) ||
          (/continue to upgrade/i.test(txt) && /(limit|quota|generations)/i.test(txt));
        if (isDailyWall) {
          const m = readModelFromDom();
          recordLockoutEvent({
            model: m,
            triggerSource: 'dom_lockout_modal',
            autoConfirm: true,
            reasonText: txt.slice(0, 120),
          });
          break;
        }
      }
    };

    const checkDomTokenFallback = () => {
      const curChat = getCurrentChatId();
      const curTok = readTokenCountFromDom();

      if (curChat !== domFallbackState.chatId) {
        domFallbackState.chatId = curChat;
        domFallbackState.baselineTokens = curTok;
        if (domFallbackState.pendingTimer) {
          clearTimeout(domFallbackState.pendingTimer);
          domFallbackState.pendingTimer = null;
        }
        return;
      }

      if (curTok === null) return;
      if (domFallbackState.baselineTokens === null) {
        domFallbackState.baselineTokens = curTok;
        return;
      }

      if (curTok > domFallbackState.baselineTokens && Date.now() - domFallbackState.userTriggeredAt < 120_000) {
        const snapBaseline = domFallbackState.baselineTokens;
        if (domFallbackState.pendingTimer) clearTimeout(domFallbackState.pendingTimer);
        domFallbackState.pendingTimer = setTimeout(() => {
          domFallbackState.pendingTimer = null;
          if (getCurrentChatId() !== curChat) return;
          const finalTok = readTokenCountFromDom();
          if (finalTok === null || finalTok <= snapBaseline) return;

          const recent = lastActiveTurnIdByChat[curChat];
          if (recent && recent.ts >= domFallbackState.userTriggeredAt - 2000) {
            domFallbackState.baselineTokens = finalTok;
            return;
          }

          // Network capture missed this turn — record a UI-counter fallback turn
          hookStats.domFallbacks++;
          const delta = finalTok - snapBaseline;
          const estIn = Math.max(snapBaseline, Math.round(snapBaseline + delta * 0.35));
          const estOut = Math.max(1, finalTok - estIn);
          domFallbackState.baselineTokens = finalTok;

          recordTurn({
            model: readModelFromDom(),
            chatId: curChat,
            chatTitle: getCurrentChatTitle(),
            inTok: estIn,
            outTok: estOut,
            thinkTok: 0,
            status: 'ok',
            source: 'dom_fallback',
            note: `UI ${snapBaseline}→${finalTok} tok`,
          });
          pushDebug({
            kind: 'DOM Fallback',
            model: readModelFromDom(),
            http: 200,
            inTok: estIn,
            outTok: estOut,
            thinkTok: 0,
            source: `dom_fallback (${snapBaseline}->${finalTok})`,
          });
        }, 4000);
      } else if (curTok !== domFallbackState.baselineTokens && Date.now() - domFallbackState.userTriggeredAt >= 120_000) {
        domFallbackState.baselineTokens = curTok;
      }
    };

    const obs = new MutationObserver(() => {
      if (checkTimer) return;
      checkTimer = setTimeout(() => {
        checkTimer = null;
        syncPlanFromDom();
        scanForLockoutText();
        checkDomTokenFallback();
        const curModel = readModelFromDom();
        if (curModel && curModel !== 'unknown' && curModel !== domFallbackState.lastDomModel) {
          domFallbackState.lastDomModel = curModel;
          scheduleUiRefresh();
        }
      }, 350);
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
  }

  // =========================================================================
  // 8. DRIVE PROMPT JSON IMPORTER & EXPORTERS (CSV / MARKDOWN / JSON)
  // =========================================================================

  function parseDrivePromptJson(fileName, rawText, fallbackMtimeMs) {
    let data;
    try { data = JSON.parse(rawText); } catch (_e) { return []; }
    const chunks = data?.chunkedPrompt?.chunks;
    if (!Array.isArray(chunks) || chunks.length === 0) return [];

    const model = normalizeModel(data?.runSettings?.model || 'unknown');
    const sysInst = data?.systemInstruction || {};
    const sysText = sysInst.text ||
      (Array.isArray(sysInst.parts) ? sysInst.parts.map(p => (p && p.text) || '').join('') : '');
    let runningCtx = Math.floor(sysText.length / 4);
    let pendingUser = false;

    const imported = [];
    let currentTurn = null;

    const chunkToks = ch => {
      if (ch.tokenCount != null) return Number(ch.tokenCount);
      const t = ch.text || (Array.isArray(ch.parts) ? ch.parts.map(p => (p && p.text) || '').join('') : '');
      return Math.floor(t.length / 4);
    };

    chunks.forEach((ch, idx) => {
      const role = ch.role;
      const toks = chunkToks(ch);
      const tsMs = ch.createTime ? Date.parse(ch.createTime) : (fallbackMtimeMs || Date.now());
      const validTs = Number.isFinite(tsMs) ? tsMs : Date.now();
      const pst = getPacificParts(validTs, appState.settings.timezoneMode);

      if (role === 'user') {
        runningCtx += toks;
        pendingUser = true;
        currentTurn = null;
      } else if (role === 'model') {
        if (ch.errorMessage) {
          pendingUser = false;
          currentTurn = null;
          return;
        }
        const isThought = Boolean(ch.isThought);
        if (pendingUser || !currentTurn) {
          const turnIn = pendingUser ? runningCtx : 0;
          pendingUser = false;
          currentTurn = {
            id: `drive:${fileName}:${idx}`,
            ts: validTs,
            pstDay: pst.dayStr,
            isWeekend: pst.isWeekend,
            model,
            chatId: `drive:${fileName}`,
            chatTitle: fileName,
            inTok: turnIn,
            outTok: 0,
            thinkTok: 0,
            status: 'ok',
            source: 'drive_import',
            note: 'Imported Drive JSON',
          };
          imported.push(currentTurn);
        }
        if (isThought) currentTurn.thinkTok += toks;
        else {
          currentTurn.outTok += toks;
          runningCtx += toks;
        }
      }
    });

    return imported;
  }

  function downloadTextFile(filename, content, mime = 'text/plain;charset=utf-8') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 500);
  }

  function exportDailyCsv() {
    const an = computeAnalytics(appState);
    const rows = [['date_pst', 'in_cycle', 'chats', 'turns', 'in_tok', 'out_tok', 'think_tok', 'raw_tok', 'w5_tok', 'api_uncached_usd', 'api_75pct_cached_usd']];
    for (const day of Object.keys(an.daily).sort()) {
      const d = an.daily[day];
      rows.push([
        day,
        day >= appState.settings.billingStart,
        d.chats.size,
        d.turns,
        d.inTok,
        d.outTok,
        d.thinkTok,
        d.rawTok,
        d.w5Tok,
        d.costUncached.toFixed(4),
        d.costCached75.toFixed(4),
      ]);
    }
    downloadTextFile(`aistudio_daily_usage_${an.today}.csv`, rows.map(r => r.join(',')).join('\n'), 'text/csv;charset=utf-8');
  }

  function exportTurnsCsv() {
    const rows = [['id', 'timestamp_iso', 'date_pst', 'model', 'chat_id', 'status', 'source', 'in_tok', 'out_tok', 'think_tok', 'raw_tok', 'w5_tok']];
    for (const t of appState.turns) {
      const raw = (t.inTok || 0) + (t.outTok || 0) + (t.thinkTok || 0);
      const w5 = (t.inTok || 0) + 5 * ((t.outTok || 0) + (t.thinkTok || 0));
      rows.push([
        t.id,
        new Date(t.ts).toISOString(),
        t.pstDay,
        t.model,
        `"${String(t.chatId || '').replace(/"/g, '""')}"`,
        t.status,
        t.source,
        t.inTok,
        t.outTok,
        t.thinkTok,
        raw,
        w5,
      ]);
    }
    downloadTextFile(`aistudio_turns_usage_${getResetCountdown(appState.settings.timezoneMode).todayStr}.csv`, rows.map(r => r.join(',')).join('\n'), 'text/csv;charset=utf-8');
  }

  function buildLockoutMarkdownTable() {
    const lines = [
      '| Plan | Date (PST) | Day | Model | Chats | Turns | Raw Total | 5x Weighted | Attempted Next |',
      '| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |',
    ];
    for (const lo of appState.lockouts.filter(x => !x.ignored)) {
      lines.push(
        `| ${lo.plan} | ${lo.pstDay} | ${lo.dayOfWeek} | ${lo.model} | ${lo.chats} | ${lo.turns} | ${fmtM(lo.rawTok)} | ${fmtM(lo.w5Tok)} | ${lo.attemptedInTok ? fmtM(lo.attemptedInTok) : '—'} |`
      );
    }
    return lines.join('\n');
  }

  // =========================================================================
  // 9. PURE DOM UI (ZERO innerHTML — 100% TRUSTED TYPES CSP SAFE)
  // =========================================================================

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    let deferredValue;
    let hasDeferredValue = false;
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'className') node.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value' && ('value' in node)) { deferredValue = v; hasDeferredValue = true; }
      else if (k === 'checked' && ('checked' in node)) node.checked = Boolean(v);
      else node.setAttribute(k, String(v));
    }
    for (const ch of children.flat()) {
      if (ch === null || ch === undefined || ch === false) continue;
      node.appendChild(typeof ch === 'string' || typeof ch === 'number' ? document.createTextNode(String(ch)) : ch);
    }
    if (hasDeferredValue) node.value = deferredValue;
    return node;
  }

  function injectStyles() {
    const css = `
      #asum-hud {
        position: fixed;
        bottom: 16px;
        right: 16px;
        z-index: 999990;
        background: rgba(24, 25, 28, 0.94);
        backdrop-filter: blur(10px);
        color: #e8eaed;
        border: 1px solid #3c4043;
        border-radius: 12px;
        box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
        font-family: 'Google Sans', Roboto, system-ui, -apple-system, sans-serif;
        font-size: 12px;
        min-width: 248px;
        max-width: 310px;
        user-select: none;
        transition: border-color 0.2s;
      }
      #asum-hud:hover { border-color: #8ab4f8; }
      #asum-hud.asum-collapsed { min-width: auto; padding: 6px 10px; }
      .asum-hud-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 7px 10px 5px;
        cursor: grab;
        border-bottom: 1px solid rgba(255,255,255,0.07);
        gap: 8px;
      }
      .asum-hud-head:active { cursor: grabbing; }
      .asum-hud-title {
        display: flex;
        align-items: center;
        gap: 6px;
        font-weight: 600;
        font-size: 12px;
        color: #e8eaed;
      }
      .asum-dot {
        width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex-shrink: 0;
      }
      .asum-dot-ok { background: #81c995; box-shadow: 0 0 6px #81c995; }
      .asum-dot-warn { background: #fdd663; box-shadow: 0 0 6px #fdd663; }
      .asum-dot-crit { background: #f28b82; box-shadow: 0 0 6px #f28b82; }
      .asum-hud-body {
        padding: 8px 10px 9px;
        cursor: pointer;
      }
      .asum-hud-row {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: 8px;
        margin-bottom: 4px;
      }
      .asum-mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-variant-numeric: tabular-nums;
      }
      .asum-bar-track {
        width: 100%;
        height: 7px;
        background: #2d2f34;
        border-radius: 99px;
        overflow: hidden;
        margin: 4px 0 6px;
      }
      .asum-bar-fill {
        height: 100%;
        border-radius: 99px;
        transition: width 0.25s ease;
      }
      .asum-fill-ok { background: linear-gradient(90deg, #4285f4, #8ab4f8); }
      .asum-fill-warn { background: linear-gradient(90deg, #f9ab00, #fdd663); }
      .asum-fill-crit { background: linear-gradient(90deg, #ea4335, #f28b82); }
      .asum-muted { color: #9aa0a6; font-size: 11px; }
      .asum-icon-btn {
        background: transparent;
        border: none;
        color: #9aa0a6;
        cursor: pointer;
        font-size: 13px;
        padding: 2px 5px;
        border-radius: 6px;
        line-height: 1;
      }
      .asum-icon-btn:hover { background: rgba(255,255,255,0.1); color: #fff; }

      /* Modal Overlay */
      #asum-modal-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.65);
        backdrop-filter: blur(4px);
        z-index: 999995;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
      }
      #asum-modal {
        background: #18191c;
        color: #e8eaed;
        border: 1px solid #3c4043;
        border-radius: 16px;
        width: 960px;
        max-width: 96vw;
        max-height: 90vh;
        display: flex;
        flex-direction: column;
        box-shadow: 0 20px 60px rgba(0,0,0,0.65);
        font-family: 'Google Sans', Roboto, system-ui, -apple-system, sans-serif;
        font-size: 13px;
        overflow: hidden;
      }
      .asum-m-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 18px;
        border-bottom: 1px solid #2d2f34;
        background: #1e1f23;
        gap: 12px;
      }
      .asum-m-title { font-size: 16px; font-weight: 600; display: flex; align-items: center; gap: 10px; }
      .asum-badge {
        display: inline-block;
        padding: 2px 8px;
        border-radius: 99px;
        font-size: 11px;
        font-weight: 600;
        background: #2a3140;
        color: #8ab4f8;
      }
      .asum-badge-green { background: #1e3326; color: #81c995; }
      .asum-badge-amber { background: #3b2f16; color: #fdd663; }
      .asum-badge-red { background: #3d2020; color: #f28b82; }
      .asum-tabs {
        display: flex;
        gap: 4px;
        padding: 8px 18px 0;
        border-bottom: 1px solid #2d2f34;
        background: #1b1c20;
        overflow-x: auto;
      }
      .asum-tab {
        background: transparent;
        border: none;
        border-bottom: 2px solid transparent;
        color: #9aa0a6;
        padding: 8px 14px;
        cursor: pointer;
        font-size: 13px;
        font-weight: 500;
        white-space: nowrap;
      }
      .asum-tab:hover { color: #e8eaed; }
      .asum-tab.active { color: #8ab4f8; border-bottom-color: #8ab4f8; }
      .asum-m-content {
        padding: 16px 18px;
        overflow-y: auto;
        flex: 1;
      }
      .asum-card {
        background: #202126;
        border: 1px solid #303238;
        border-radius: 12px;
        padding: 14px;
        margin-bottom: 14px;
      }
      .asum-card-title {
        font-size: 13px;
        font-weight: 600;
        color: #e8eaed;
        margin-bottom: 10px;
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
      }
      .asum-grid-4 {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
        gap: 10px;
        margin-bottom: 14px;
      }
      .asum-stat-box {
        background: #26282e;
        border: 1px solid #33363e;
        border-radius: 10px;
        padding: 10px 12px;
      }
      .asum-stat-label { font-size: 11px; color: #9aa0a6; margin-bottom: 4px; }
      .asum-stat-val { font-size: 17px; font-weight: 600; color: #fff; }
      .asum-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12px;
      }
      .asum-table th {
        text-align: left;
        color: #9aa0a6;
        font-weight: 500;
        padding: 7px 8px;
        border-bottom: 1px solid #33363e;
        white-space: nowrap;
      }
      .asum-table td {
        padding: 7px 8px;
        border-bottom: 1px solid rgba(255,255,255,0.05);
        vertical-align: middle;
      }
      .asum-table tr:hover td { background: rgba(255,255,255,0.03); }
      .asum-num { text-align: right !important; }
      .asum-btn {
        background: #2b2d33;
        color: #e8eaed;
        border: 1px solid #3f424a;
        border-radius: 8px;
        padding: 6px 11px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      .asum-btn:hover { background: #363942; border-color: #5f6368; }
      .asum-btn-primary { background: #1a73e8; border-color: #1a73e8; color: #fff; }
      .asum-btn-primary:hover { background: #2b7de9; }
      .asum-btn-danger { background: #4a2323; border-color: #7d3232; color: #f28b82; }
      .asum-btn-danger:hover { background: #5e2a2a; }
      .asum-btn-sm { padding: 3px 8px; font-size: 11px; border-radius: 6px; }
      .asum-input, .asum-select {
        background: #141518;
        color: #e8eaed;
        border: 1px solid #3c4043;
        border-radius: 8px;
        padding: 6px 9px;
        font-size: 12px;
      }
      .asum-flex { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .asum-meter-item {
        padding: 10px 12px;
        background: #25272d;
        border: 1px solid #32353d;
        border-radius: 10px;
        margin-bottom: 8px;
      }
      .asum-meter-item.locked { border-color: #f28b82; background: #2d2022; }
      #asum-toast-wrap {
        position: fixed;
        top: 16px;
        right: 16px;
        z-index: 999999;
        display: flex;
        flex-direction: column;
        gap: 8px;
        max-width: 420px;
      }
      .asum-toast {
        background: #202126;
        color: #e8eaed;
        border: 1px solid #3c4043;
        border-left: 4px solid #8ab4f8;
        border-radius: 10px;
        padding: 10px 12px;
        box-shadow: 0 8px 24px rgba(0,0,0,0.5);
        font-family: 'Google Sans', Roboto, system-ui, sans-serif;
        font-size: 12.5px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .asum-toast-warn { border-left-color: #fdd663; }
      .asum-toast-error { border-left-color: #f28b82; }
      .asum-form-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 8px 0;
        border-bottom: 1px solid rgba(255,255,255,0.06);
        gap: 12px;
      }
    `;

    if (typeof GM_addStyle === 'function') {
      GM_addStyle(css);
    } else {
      const style = document.createElement('style');
      style.textContent = css;
      (document.head || document.documentElement).appendChild(style);
    }
  }

  // Toast notifications
  let toastContainer = null;
  function ensureToastContainer() {
    if (!toastContainer || !document.body.contains(toastContainer)) {
      toastContainer = el('div', { id: 'asum-toast-wrap' });
      document.body.appendChild(toastContainer);
    }
    return toastContainer;
  }

  function showToast(message, level = 'info', actions = [], durationMs = 5000) {
    if (!document.body) return;
    const wrap = ensureToastContainer();
    const cls = level === 'error' ? 'asum-toast asum-toast-error' : level === 'warn' ? 'asum-toast asum-toast-warn' : 'asum-toast';
    const toast = el('div', { className: cls }, el('div', {}, message));
    if (actions.length) {
      const btnRow = el('div', { className: 'asum-flex' });
      for (const act of actions) {
        btnRow.appendChild(
          el('button', {
            className: 'asum-btn asum-btn-sm',
            onClick: () => {
              try { act.onClick(); } catch (_e) {}
              toast.remove();
            },
          }, act.label)
        );
      }
      toast.appendChild(btnRow);
    }
    wrap.appendChild(toast);
    if (durationMs > 0) setTimeout(() => toast.remove(), durationMs);
  }

  // Modal & HUD state
  let modalOpen = false;
  let activeTab = 'live'; // 'live' | 'caps' | 'history' | 'tools' | 'settings'
  let hudNode = null;
  let modalBackdrop = null;
  let refreshTimer = null;

  function scheduleUiRefresh() {
    if (!IS_TOP_FRAME) return;
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      renderHud();
      if (modalOpen) renderModal();
    }, 100);
  }

  function statusColorsForPct(pct, isLocked) {
    if (isLocked || pct >= 90) return { dot: 'asum-dot-crit', fill: 'asum-fill-crit' };
    if (pct >= 70) return { dot: 'asum-dot-warn', fill: 'asum-fill-warn' };
    return { dot: 'asum-dot-ok', fill: 'asum-fill-ok' };
  }

  // =========================================================================
  // 10. FLOATING DRAGGABLE HUD PILL
  // =========================================================================

  function attachHudDragOnce(target) {
    let dragging = false;
    let startX = 0, startY = 0, origLeft = 0, origTop = 0;

    target.addEventListener('mousedown', e => {
      const head = e.target && typeof e.target.closest === 'function' ? e.target.closest('.asum-hud-head') : null;
      if (!head) return;
      if (e.target.closest('button')) return;
      dragging = true;
      const rect = target.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      target.style.right = 'auto';
      target.style.bottom = 'auto';
      target.style.left = `${origLeft}px`;
      target.style.top = `${origTop}px`;
      e.preventDefault();
    });

    window.addEventListener('mousemove', e => {
      if (!dragging) return;
      const nx = Math.max(4, Math.min(window.innerWidth - target.offsetWidth - 4, origLeft + (e.clientX - startX)));
      const ny = Math.max(4, Math.min(window.innerHeight - target.offsetHeight - 4, origTop + (e.clientY - startY)));
      target.style.left = `${nx}px`;
      target.style.top = `${ny}px`;
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      const rect = target.getBoundingClientRect();
      mutateState(st => {
        st.settings.hudPos = { left: Math.round(rect.left), top: Math.round(rect.top) };
      });
    });
  }

  function renderHud() {
    if (!IS_TOP_FRAME || !document.body) return;
    const an = computeAnalytics(appState);
    const settings = appState.settings;
    const domModel = readModelFromDom();
    const activeModel = normalizeModel(domModel !== 'unknown' ? domModel : (an.todayTurns[0]?.model || lastDetectedModel));
    const displayModel = (activeModel !== 'unknown' && an.todayByModel[activeModel])
      ? activeModel
      : (Object.keys(an.todayByModel).sort((a, b) => an.todayByModel[b].rawTok - an.todayByModel[a].rawTok)[0] || activeModel);

    const bucket = an.todayByModel[displayModel] || newBucket();
    const cap = resolveCapForModel(appState, settings.plan, displayModel, an.reset.isWeekend);
    const useW5 = settings.primaryMetric === 'w5';
    const used = useW5 ? bucket.w5Tok : bucket.rawTok;
    const limit = useW5 ? cap.weighted : cap.raw;
    const pct = limit > 0 ? (used / limit) * 100 : 0;
    const isLocked = an.lockedToday.has(displayModel);
    const colors = statusColorsForPct(pct, isLocked);

    if (!hudNode) {
      hudNode = el('div', { id: 'asum-hud' });
      document.body.appendChild(hudNode);
      attachHudDragOnce(hudNode);
      if (settings.hudPos) {
        hudNode.style.right = 'auto';
        hudNode.style.bottom = 'auto';
        hudNode.style.left = `${Math.min(settings.hudPos.left, window.innerWidth - 120)}px`;
        hudNode.style.top = `${Math.min(settings.hudPos.top, window.innerHeight - 60)}px`;
      }
    }

    hudNode.textContent = '';
    hudNode.className = settings.hudCollapsed ? 'asum-collapsed' : '';

    if (settings.hudCollapsed) {
      const mini = el(
        'div',
        { className: 'asum-flex', style: { cursor: 'pointer', gap: '7px' }, onClick: () => openModal('live') },
        el('span', { className: `asum-dot ${colors.dot}` }),
        el('span', { className: 'asum-mono', style: { fontWeight: '600' } }, `${pct.toFixed(0)}%`),
        el('span', { className: 'asum-muted' }, fmtM(an.todayCombined.rawTok)),
        el('button', {
          className: 'asum-icon-btn',
          title: 'Expand',
          onClick: e => {
            e.stopPropagation();
            mutateState(st => { st.settings.hudCollapsed = false; });
          },
        }, '⤢')
      );
      hudNode.appendChild(mini);
      return;
    }

    const head = el(
      'div',
      { className: 'asum-hud-head' },
      el(
        'div',
        { className: 'asum-hud-title' },
        el('span', { className: `asum-dot ${colors.dot}` }),
        el('span', {}, 'AI Studio Meter'),
        el('span', { className: 'asum-badge' }, settings.plan)
      ),
      el(
        'div',
        { className: 'asum-flex', style: { gap: '2px' } },
        el('button', {
          className: 'asum-icon-btn',
          title: 'Open Dashboard',
          onClick: () => openModal('live'),
        }, '📊'),
        el('button', {
          className: 'asum-icon-btn',
          title: 'Minimize',
          onClick: () => mutateState(st => { st.settings.hudCollapsed = true; }),
        }, '–')
      )
    );

    const body = el(
      'div',
      { className: 'asum-hud-body', onClick: () => openModal('live') },
      el(
        'div',
        { className: 'asum-hud-row' },
        el('span', { style: { fontWeight: '500', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '170px' } },
          (isLocked ? '🔒 ' : '') + (displayModel === 'unknown' ? 'Waiting for turn…' : displayModel)
        ),
        el('span', { className: 'asum-mono', style: { fontWeight: '600' } }, `${pct.toFixed(1)}%`)
      ),
      el(
        'div',
        { className: 'asum-bar-track' },
        el('div', { className: `asum-bar-fill ${colors.fill}`, style: { width: `${Math.min(pct, 100)}%` } })
      ),
      el(
        'div',
        { className: 'asum-hud-row asum-muted asum-mono', style: { marginBottom: '2px' } },
        el('span', {}, `${fmtM(used)} / ${fmtM(limit)} ${useW5 ? '5x' : 'raw'}`),
        el('span', {}, `${bucket.turns} turns`)
      ),
      el(
        'div',
        { className: 'asum-hud-row asum-muted', style: { marginBottom: '0' } },
        el('span', {}, `All models: ${fmtM(an.todayCombined.rawTok)}`),
        el('span', { className: 'asum-mono' }, `Reset ${an.reset.text}`)
      )
    );

    hudNode.appendChild(head);
    hudNode.appendChild(body);
  }

  // =========================================================================
  // 11. FULL 5-TAB DASHBOARD MODAL
  // =========================================================================

  function openModal(tab = 'live') {
    activeTab = tab;
    modalOpen = true;
    renderModal();
  }

  function closeModal() {
    modalOpen = false;
    if (modalBackdrop) {
      modalBackdrop.remove();
      modalBackdrop = null;
    }
  }

  function renderModal() {
    if (!modalOpen || !document.body) return;
    if (!modalBackdrop) {
      modalBackdrop = el('div', {
        id: 'asum-modal-backdrop',
        onClick: e => { if (e.target === modalBackdrop) closeModal(); },
      });
      document.body.appendChild(modalBackdrop);
    }
    modalBackdrop.textContent = '';

    const an = computeAnalytics(appState);
    const settings = appState.settings;

    const header = el(
      'div',
      { className: 'asum-m-header' },
      el(
        'div',
        { className: 'asum-m-title' },
        el('span', {}, 'AI Studio Usage Meter'),
        el('span', { className: 'asum-badge' }, `${settings.plan} • ${an.today} ${an.reset.isWeekend ? 'Wkend' : 'Wkday'}`),
        el('span', { className: 'asum-muted asum-mono' }, `Resets in ${an.reset.text} (Pacific)`)
      ),
      el(
        'div',
        { className: 'asum-flex' },
        el('button', {
          className: 'asum-btn asum-btn-sm',
          onClick: () => mutateState(st => {
            st.settings.primaryMetric = st.settings.primaryMetric === 'raw' ? 'w5' : 'raw';
          }),
        }, settings.primaryMetric === 'raw' ? 'Bar: Raw Total (Switch to 5x)' : 'Bar: 5x Weighted (Switch to Raw)'),
        el('button', { className: 'asum-icon-btn', style: { fontSize: '18px' }, onClick: closeModal }, '✕')
      )
    );

    const tabDefs = [
      ['live', 'Live Today Meter'],
      ['caps', `Learned Caps & Lockouts (${appState.lockouts.filter(x => !x.ignored).length})`],
      ['history', 'History & Billing Audit'],
      ['tools', 'Import / Export & Debug'],
      ['settings', 'Settings'],
    ];

    const tabsBar = el(
      'div',
      { className: 'asum-tabs' },
      tabDefs.map(([id, label]) =>
        el('button', {
          className: `asum-tab ${activeTab === id ? 'active' : ''}`,
          onClick: () => { activeTab = id; renderModal(); },
        }, label)
      )
    );

    const content = el('div', { className: 'asum-m-content' });
    if (activeTab === 'live') renderTabLive(content, an);
    else if (activeTab === 'caps') renderTabCaps(content, an);
    else if (activeTab === 'history') renderTabHistory(content, an);
    else if (activeTab === 'tools') renderTabTools(content, an);
    else if (activeTab === 'settings') renderTabSettings(content, an);

    const modal = el('div', { id: 'asum-modal' }, header, tabsBar, content);
    modalBackdrop.appendChild(modal);
  }

  // --- TAB 1: LIVE TODAY METER ---
  function renderTabLive(container, an) {
    const settings = appState.settings;
    const useW5 = settings.primaryMetric === 'w5';
    const models = Object.keys(an.todayByModel).sort((a, b) => an.todayByModel[b].rawTok - an.todayByModel[a].rawTok);

    // Top summary stat boxes
    container.appendChild(
      el(
        'div',
        { className: 'asum-grid-4' },
        el('div', { className: 'asum-stat-box' },
          el('div', { className: 'asum-stat-label' }, 'Today Combined Raw'),
          el('div', { className: 'asum-stat-val asum-mono' }, fmtM(an.todayCombined.rawTok)),
          el('div', { className: 'asum-muted asum-mono' }, `5x Weighted: ${fmtM(an.todayCombined.w5Tok)}`)
        ),
        el('div', { className: 'asum-stat-box' },
          el('div', { className: 'asum-stat-label' }, 'Today Token Split'),
          el('div', { className: 'asum-stat-val asum-mono' }, `${fmtM(an.todayCombined.inTok)} in`),
          el('div', { className: 'asum-muted asum-mono' }, `${fmtM(an.todayCombined.outTok)} out + ${fmtM(an.todayCombined.thinkTok)} think`)
        ),
        el('div', { className: 'asum-stat-box' },
          el('div', { className: 'asum-stat-label' }, 'Activity Today'),
          el('div', { className: 'asum-stat-val asum-mono' }, `${an.todayCombined.turns} turns`),
          el('div', { className: 'asum-muted' }, `${an.todayCombined.chats.size} chats • ${an.todayCombined.safetyBlocks} safety • ${an.todayCombined.crashes} 5xx`)
        ),
        el('div', { className: 'asum-stat-box' },
          el('div', { className: 'asum-stat-label' }, 'Est. API Value Today'),
          el('div', { className: 'asum-stat-val asum-mono' }, fmtUsd(an.todayCombined.costUncached)),
          el('div', { className: 'asum-muted asum-mono' }, `~75% cache: ${fmtUsd(an.todayCombined.costCached75)}`)
        )
      )
    );

    // Per-Model Meters Card
    const metersCard = el(
      'div',
      { className: 'asum-card' },
      el(
        'div',
        { className: 'asum-card-title' },
        el('span', {}, `Per-Model Daily Usage (${an.today} Pacific • Separate Caps)`),
        el('span', { className: 'asum-muted' }, `Showing ${useW5 ? '5x Weighted' : 'Raw Total'} bars`)
      )
    );

    if (models.length === 0) {
      metersCard.appendChild(
        el('div', { className: 'asum-muted', style: { padding: '12px 0' } },
          '0.0% used across all models so far today. Send a prompt in AI Studio and it will appear here automatically with per-turn model tracking.'
        )
      );
    } else {
      for (const m of models) {
        const s = an.todayByModel[m];
        const cap = resolveCapForModel(appState, settings.plan, m, an.reset.isWeekend);
        const used = useW5 ? s.w5Tok : s.rawTok;
        const limit = useW5 ? cap.weighted : cap.raw;
        const pct = limit > 0 ? (used / limit) * 100 : 0;
        const remRaw = Math.max(cap.raw - s.rawTok, 0);
        const w5Pct = cap.weighted > 0 ? (s.w5Tok / cap.weighted) * 100 : 0;
        const rawPct = cap.raw > 0 ? (s.rawTok / cap.raw) * 100 : 0;
        const isLocked = an.lockedToday.has(m);
        const colors = statusColorsForPct(pct, isLocked);

        const capBadgeClass = cap.source.startsWith('Learned') ? 'asum-badge asum-badge-green' :
          cap.source === 'Custom' ? 'asum-badge asum-badge-amber' : 'asum-badge';

        metersCard.appendChild(
          el(
            'div',
            { className: `asum-meter-item ${isLocked ? 'locked' : ''}` },
            el(
              'div',
              { className: 'asum-flex', style: { justifyContent: 'space-between', marginBottom: '4px' } },
              el(
                'div',
                { className: 'asum-flex' },
                el('strong', { style: { fontSize: '13.5px' } }, (isLocked ? '🔒 ' : '') + m),
                el('span', { className: capBadgeClass }, cap.source),
                isLocked ? el('span', { className: 'asum-badge asum-badge-red' }, 'LOCKED TODAY') : null
              ),
              el(
                'div',
                { className: 'asum-flex' },
                el('span', { className: 'asum-mono', style: { fontWeight: '600', fontSize: '13px' } }, `${pct.toFixed(1)}%`),
                el('button', {
                  className: 'asum-btn asum-btn-sm',
                  title: 'Snapshot current usage as today\'s learned daily lockout cap for this model',
                  onClick: () => {
                    recordLockoutEvent({
                      model: m,
                      triggerSource: 'manual',
                      autoConfirm: true,
                      reasonText: 'Manual limit snapshot',
                    });
                  },
                }, '🔒 Hit Limit Now'),
                el('button', {
                  className: 'asum-btn asum-btn-sm',
                  onClick: () => promptEditModelCap(settings.plan, m, cap),
                }, 'Edit Cap')
              )
            ),
            el(
              'div',
              { className: 'asum-bar-track', style: { height: '9px' } },
              el('div', { className: `asum-bar-fill ${colors.fill}`, style: { width: `${Math.min(pct, 100)}%` } })
            ),
            el(
              'div',
              { className: 'asum-flex asum-muted asum-mono', style: { justifyContent: 'space-between', marginTop: '4px' } },
              el('span', {}, `Raw: ${fmtM(s.rawTok)} / ${fmtM(cap.raw)} (${rawPct.toFixed(1)}%) • ~${fmtM(remRaw)} left`),
              el('span', {}, `5x: ${fmtM(s.w5Tok)} / ${fmtM(cap.weighted)} (${w5Pct.toFixed(1)}%)`)
            ),
            el(
              'div',
              { className: 'asum-flex asum-muted asum-mono', style: { justifyContent: 'space-between', marginTop: '2px' } },
              el('span', {}, `In: ${fmtInt(s.inTok)} | Out: ${fmtInt(s.outTok)} | Think: ${fmtInt(s.thinkTok)}`),
              el('span', {}, `${s.turns} turns • ${s.chats.size} chats • API ${fmtUsd(s.costUncached)}`)
            )
          )
        );
      }
    }
    container.appendChild(metersCard);

    // Recent turns today
    const turnsCard = el(
      'div',
      { className: 'asum-card' },
      el(
        'div',
        { className: 'asum-card-title' },
        el('span', {}, `Today's Per-Turn Log (${an.todayTurns.length})`),
        el('span', { className: 'asum-muted' }, 'Exact model captured per turn')
      )
    );

    if (an.todayTurns.length === 0) {
      turnsCard.appendChild(el('div', { className: 'asum-muted' }, 'No turns recorded yet today.'));
    } else {
      const tbl = el('table', { className: 'asum-table' },
        el('thead', {},
          el('tr', {},
            el('th', {}, 'Time'),
            el('th', {}, 'Model'),
            el('th', { className: 'asum-num' }, 'Input'),
            el('th', { className: 'asum-num' }, 'Out'),
            el('th', { className: 'asum-num' }, 'Think'),
            el('th', { className: 'asum-num' }, 'Raw'),
            el('th', {}, 'Status / Src'),
            el('th', {}, '')
          )
        ),
        el('tbody', {},
          an.todayTurns.slice(0, 60).map(t => {
            const raw = (t.inTok || 0) + (t.outTok || 0) + (t.thinkTok || 0);
            const timeStr = new Date(t.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            const stBadge = t.status === 'safety_block'
              ? el('span', { className: 'asum-badge asum-badge-amber' }, 'safety')
              : t.status === 'crash_5xx'
                ? el('span', { className: 'asum-badge asum-badge-red' }, t.note || '5xx')
                : el('span', { className: 'asum-badge asum-badge-green' }, 'ok');
            return el('tr', {},
              el('td', { className: 'asum-mono asum-muted' }, timeStr),
              el('td', {}, t.model),
              el('td', { className: 'asum-num asum-mono' }, fmtInt(t.inTok)),
              el('td', { className: 'asum-num asum-mono' }, fmtInt(t.outTok)),
              el('td', { className: 'asum-num asum-mono' }, fmtInt(t.thinkTok)),
              el('td', { className: 'asum-num asum-mono' }, fmtInt(raw)),
              el('td', {}, el('div', { className: 'asum-flex', style: { gap: '4px' } }, stBadge, el('span', { className: 'asum-muted' }, t.source))),
              el('td', {},
                el('button', {
                  className: 'asum-icon-btn',
                  title: 'Delete turn',
                  onClick: () => {
                    mutateState(st => { st.turns = st.turns.filter(x => x.id !== t.id); });
                  },
                }, '🗑')
              )
            );
          })
        )
      );
      turnsCard.appendChild(tbl);
    }
    container.appendChild(turnsCard);
  }

  function promptEditModelCap(plan, model, currentCap) {
    const rawStr = window.prompt(
      `Custom RAW daily cap for ${model} on ${plan} (in millions, e.g. 11.3 — leave blank to clear override):`,
      (currentCap.raw / 1_000_000).toFixed(2)
    );
    if (rawStr === null) return;
    const key = `${plan.toUpperCase()}::${normalizeModel(model)}`;
    if (rawStr.trim() === '') {
      mutateState(st => { delete st.customCaps[key]; });
      showToast(`Cleared custom override for ${model}`, 'info');
      return;
    }
    const rawM = parseFloat(rawStr);
    if (!Number.isFinite(rawM) || rawM <= 0) return;
    const w5Str = window.prompt(
      `Custom 5x WEIGHTED daily cap for ${model} on ${plan} (in millions):`,
      (rawM * 1.22).toFixed(2)
    );
    const w5M = w5Str && Number.isFinite(parseFloat(w5Str)) && parseFloat(w5Str) > 0 ? parseFloat(w5Str) : rawM * 1.22;
    mutateState(st => {
      st.customCaps[key] = { raw: Math.round(rawM * 1_000_000), weighted: Math.round(w5M * 1_000_000) };
    });
  }

  // --- TAB 2: LEARNED CAPS & LOCKOUTS ---
  function renderTabCaps(container, an) {
    const settings = appState.settings;
    // Collect all known models
    const modelSet = new Set([
      ...Object.keys(an.byModel),
      ...Object.keys(an.todayByModel),
      ...appState.lockouts.map(l => normalizeModel(l.model)),
      ...Object.keys(appState.customCaps).map(k => k.split('::')[1]),
    ]);
    modelSet.delete('unknown');
    const allModels = Array.from(modelSet).sort();

    const learnedCard = el(
      'div',
      { className: 'asum-card' },
      el(
        'div',
        { className: 'asum-card-title' },
        el('span', {}, `Active & Learned Daily Caps (${settings.plan} Plan)`),
        el('span', { className: 'asum-muted' }, 'Weekday & Weekend caps are learned independently')
      )
    );

    if (allModels.length === 0) {
      learnedCard.appendChild(el('div', { className: 'asum-muted' }, 'No models tracked yet.'));
    } else {
      const tbl = el('table', { className: 'asum-table' },
        el('thead', {},
          el('tr', {},
            el('th', {}, 'Model'),
            el('th', {}, 'Weekday Learned'),
            el('th', {}, 'Weekend Learned'),
            el('th', {}, 'Custom Override'),
            el('th', {}, 'Active Today'),
            el('th', {}, '')
          )
        ),
        el('tbody', {},
          allModels.map(m => {
            const p = settings.plan.toUpperCase();
            const wkday = appState.learnedCaps[`${p}::${m}::wkday`];
            const wkend = appState.learnedCaps[`${p}::${m}::wkend`];
            const custom = appState.customCaps[`${p}::${m}`];
            const active = resolveCapForModel(appState, p, m, an.reset.isWeekend);
            return el('tr', {},
              el('td', { style: { fontWeight: '500' } }, m),
              el('td', { className: 'asum-mono' }, wkday ? `${fmtM(wkday.raw)} / ${fmtM(wkday.weighted)} 5x (n=${wkday.samples})` : '—'),
              el('td', { className: 'asum-mono' }, wkend ? `${fmtM(wkend.raw)} / ${fmtM(wkend.weighted)} 5x (n=${wkend.samples})` : '—'),
              el('td', { className: 'asum-mono' }, custom ? `${fmtM(custom.raw)} / ${fmtM(custom.weighted)} 5x` : '—'),
              el('td', { className: 'asum-mono' }, `${fmtM(active.raw)} (${active.source})`),
              el('td', {},
                el('button', {
                  className: 'asum-btn asum-btn-sm',
                  onClick: () => promptEditModelCap(p, m, active),
                }, 'Set Custom')
              )
            );
          })
        )
      );
      learnedCard.appendChild(tbl);
    }
    container.appendChild(learnedCard);

    // Lockout History Log
    const activeLockouts = appState.lockouts.slice().sort((a, b) => b.ts - a.ts);
    const lockCard = el(
      'div',
      { className: 'asum-card' },
      el(
        'div',
        { className: 'asum-card-title' },
        el('span', {}, `Recorded Daily Lockouts (${activeLockouts.filter(x => !x.ignored).length})`),
        el('button', {
          className: 'asum-btn asum-btn-sm',
          onClick: () => {
            navigator.clipboard?.writeText(buildLockoutMarkdownTable());
            showToast('Copied Markdown table to clipboard!', 'info', [], 3000);
          },
        }, '📋 Copy Markdown Table')
      )
    );

    if (activeLockouts.length === 0) {
      lockCard.appendChild(
        el('div', { className: 'asum-muted' },
          'No lockouts recorded yet. Whenever AI Studio triggers a daily limit (429 / lockout dialog) or you click "Hit Limit Now", it will be logged here and used to calibrate your progress bars.'
        )
      );
    } else {
      const tbl = el('table', { className: 'asum-table' },
        el('thead', {},
          el('tr', {},
            el('th', {}, 'Date (PST)'),
            el('th', {}, 'Plan'),
            el('th', {}, 'Model'),
            el('th', { className: 'asum-num' }, 'Chats / Turns'),
            el('th', { className: 'asum-num' }, 'Raw Total'),
            el('th', { className: 'asum-num' }, '5x Weighted'),
            el('th', { className: 'asum-num' }, 'Next Rejected'),
            el('th', {}, 'Trigger'),
            el('th', {}, '')
          )
        ),
        el('tbody', {},
          activeLockouts.map(lo =>
            el('tr', { style: lo.ignored ? { opacity: '0.45', textDecoration: 'line-through' } : {} },
              el('td', { className: 'asum-mono' }, `${lo.pstDay} (${lo.dayOfWeek})`),
              el('td', {}, lo.plan),
              el('td', {}, lo.model),
              el('td', { className: 'asum-num asum-mono' }, `${lo.chats} / ${lo.turns}`),
              el('td', { className: 'asum-num asum-mono' }, fmtM(lo.rawTok)),
              el('td', { className: 'asum-num asum-mono' }, fmtM(lo.w5Tok)),
              el('td', { className: 'asum-num asum-mono asum-muted' }, lo.attemptedInTok ? fmtM(lo.attemptedInTok) : '—'),
              el('td', { className: 'asum-muted' }, lo.triggerSource),
              el('td', {},
                el('div', { className: 'asum-flex', style: { gap: '4px' } },
                  el('button', {
                    className: 'asum-btn asum-btn-sm',
                    onClick: () => mutateState(st => {
                      const target = st.lockouts.find(x => x.id === lo.id);
                      if (target) target.ignored = !target.ignored;
                      recomputeLearnedCapsFromLockouts(st);
                    }),
                  }, lo.ignored ? 'Restore' : 'Ignore'),
                  el('button', {
                    className: 'asum-icon-btn',
                    title: 'Delete',
                    onClick: () => mutateState(st => {
                      st.lockouts = st.lockouts.filter(x => x.id !== lo.id);
                      recomputeLearnedCapsFromLockouts(st);
                    }),
                  }, '🗑')
                )
              )
            )
          )
        )
      );
      lockCard.appendChild(tbl);
    }
    container.appendChild(lockCard);
  }

  // --- TAB 3: HISTORY & BILLING AUDIT ---
  function renderTabHistory(container, an) {
    const settings = appState.settings;
    const planCap = settings.planCaps[settings.plan] || DEFAULT_PLAN_CAPS.ULTRA;
    const projUncached = (an.inCycle.costUncached / an.daysElapsed) * 30;
    const projCached = (an.inCycle.costCached75 / an.daysElapsed) * 30;

    // Billing cycle summary card
    container.appendChild(
      el(
        'div',
        { className: 'asum-card' },
        el(
          'div',
          { className: 'asum-card-title' },
          el('span', {}, `Billing Cycle Audit — ${settings.plan} (${fmtUsd(planCap.monthlyUsd)}/mo)`),
          el('span', { className: 'asum-muted' }, `Since ${settings.billingStart} (Day ${an.daysElapsed}/30 • ${an.activeCycleDays} active days)`)
        ),
        el(
          'div',
          { className: 'asum-grid-4', style: { marginBottom: '0' } },
          el('div', { className: 'asum-stat-box' },
            el('div', { className: 'asum-stat-label' }, 'Cycle Combined Tokens'),
            el('div', { className: 'asum-stat-val asum-mono' }, fmtM(an.inCycle.rawTok)),
            el('div', { className: 'asum-muted asum-mono' }, `${an.inCycle.turns} turns • ${an.inCycle.chats.size} chats`)
          ),
          el('div', { className: 'asum-stat-box' },
            el('div', { className: 'asum-stat-label' }, 'API Value (Uncached)'),
            el('div', { className: 'asum-stat-val asum-mono' }, fmtUsd(an.inCycle.costUncached)),
            el('div', { className: 'asum-muted asum-mono' }, `30d pace: ${fmtUsd(projUncached)}/mo`)
          ),
          el('div', { className: 'asum-stat-box' },
            el('div', { className: 'asum-stat-label' }, 'API Value (~75% Cache)'),
            el('div', { className: 'asum-stat-val asum-mono' }, fmtUsd(an.inCycle.costCached75)),
            el('div', { className: 'asum-muted asum-mono' }, `30d pace: ${fmtUsd(projCached)}/mo`)
          ),
          el('div', { className: 'asum-stat-box' },
            el('div', { className: 'asum-stat-label' }, `Pre-${settings.billingStart} History`),
            el('div', { className: 'asum-stat-val asum-mono' }, fmtUsd(an.preCycle.costUncached)),
            el('div', { className: 'asum-muted asum-mono' }, `${an.preCycle.turns} turns • ${fmtM(an.preCycle.rawTok)}`)
          )
        )
      )
    );

    // Daily Usage Table
    const sortedDays = Object.keys(an.daily).sort().reverse().slice(0, 60);
    const dailyCard = el(
      'div',
      { className: 'asum-card' },
      el('div', { className: 'asum-card-title' },
        el('span', {}, `Daily Usage in Pacific Time (* = in billing cycle since ${settings.billingStart})`),
        el('span', { className: 'asum-muted' }, `${sortedDays.length} days`)
      )
    );
    if (sortedDays.length === 0) {
      dailyCard.appendChild(el('div', { className: 'asum-muted' }, 'No daily history yet.'));
    } else {
      dailyCard.appendChild(
        el('table', { className: 'asum-table' },
          el('thead', {},
            el('tr', {},
              el('th', {}, 'Date (PST)'),
              el('th', { className: 'asum-num' }, 'Chats'),
              el('th', { className: 'asum-num' }, 'Turns'),
              el('th', { className: 'asum-num' }, 'Input Tok'),
              el('th', { className: 'asum-num' }, 'Out Tok'),
              el('th', { className: 'asum-num' }, 'Think Tok'),
              el('th', { className: 'asum-num' }, 'API (NoC)'),
              el('th', { className: 'asum-num' }, 'API (75%C)')
            )
          ),
          el('tbody', {},
            sortedDays.map(day => {
              const d = an.daily[day];
              const mark = day >= settings.billingStart ? '*' : '';
              const wk = weekdayLabelFromDayStr(day).name;
              return el('tr', {},
                el('td', { className: 'asum-mono' }, `${day}${mark} (${wk})`),
                el('td', { className: 'asum-num asum-mono' }, d.chats.size),
                el('td', { className: 'asum-num asum-mono' }, d.turns),
                el('td', { className: 'asum-num asum-mono' }, fmtInt(d.inTok)),
                el('td', { className: 'asum-num asum-mono' }, fmtInt(d.outTok)),
                el('td', { className: 'asum-num asum-mono' }, fmtInt(d.thinkTok)),
                el('td', { className: 'asum-num asum-mono' }, fmtUsd(d.costUncached)),
                el('td', { className: 'asum-num asum-mono' }, fmtUsd(d.costCached75))
              );
            })
          )
        )
      );
    }
    container.appendChild(dailyCard);

    // Weekly Usage Table
    const sortedWeeks = Object.keys(an.weekly).sort().reverse();
    const wkCard = el('div', { className: 'asum-card' },
      el('div', { className: 'asum-card-title' }, el('span', {}, 'Weekly Usage'))
    );
    if (sortedWeeks.length > 0) {
      wkCard.appendChild(
        el('table', { className: 'asum-table' },
          el('thead', {},
            el('tr', {},
              el('th', {}, 'Week'),
              el('th', { className: 'asum-num' }, 'Chats'),
              el('th', { className: 'asum-num' }, 'Turns'),
              el('th', { className: 'asum-num' }, 'Input Tok'),
              el('th', { className: 'asum-num' }, 'Out + Think'),
              el('th', { className: 'asum-num' }, 'API (NoC)'),
              el('th', { className: 'asum-num' }, 'API (75%C)')
            )
          ),
          el('tbody', {},
            sortedWeeks.map(wk => {
              const w = an.weekly[wk];
              return el('tr', {},
                el('td', { className: 'asum-mono' }, wk),
                el('td', { className: 'asum-num asum-mono' }, w.chats.size),
                el('td', { className: 'asum-num asum-mono' }, w.turns),
                el('td', { className: 'asum-num asum-mono' }, fmtInt(w.inTok)),
                el('td', { className: 'asum-num asum-mono' }, fmtInt(w.outTok + w.thinkTok)),
                el('td', { className: 'asum-num asum-mono' }, fmtUsd(w.costUncached)),
                el('td', { className: 'asum-num asum-mono' }, fmtUsd(w.costCached75))
              );
            })
          )
        )
      );
      container.appendChild(wkCard);
    }

    // All-time Model Breakdown
    const modelEntries = Object.entries(an.byModel).sort((a, b) => b[1].costUncached - a[1].costUncached);
    const modCard = el('div', { className: 'asum-card' },
      el('div', { className: 'asum-card-title' }, el('span', {}, 'All-Time Model Breakdown'))
    );
    if (modelEntries.length > 0) {
      modCard.appendChild(
        el('table', { className: 'asum-table' },
          el('thead', {},
            el('tr', {},
              el('th', {}, 'Model'),
              el('th', {}, '$/1M (In/Out)'),
              el('th', { className: 'asum-num' }, 'Chats'),
              el('th', { className: 'asum-num' }, 'Turns'),
              el('th', { className: 'asum-num' }, 'Input Tok'),
              el('th', { className: 'asum-num' }, 'Out + Think'),
              el('th', { className: 'asum-num' }, 'API (NoC)')
            )
          ),
          el('tbody', {},
            modelEntries.map(([m, s]) => {
              const [ir, , or] = getModelRates(m);
              return el('tr', {},
                el('td', {}, m),
                el('td', { className: 'asum-mono asum-muted' }, `$${ir}/$${or}`),
                el('td', { className: 'asum-num asum-mono' }, s.chats.size),
                el('td', { className: 'asum-num asum-mono' }, s.turns),
                el('td', { className: 'asum-num asum-mono' }, fmtInt(s.inTok)),
                el('td', { className: 'asum-num asum-mono' }, fmtInt(s.outTok + s.thinkTok)),
                el('td', { className: 'asum-num asum-mono' }, fmtUsd(s.costUncached))
              );
            })
          )
        )
      );
      container.appendChild(modCard);
    }
  }

  // --- TAB 4: IMPORT / EXPORT & DEBUG INSPECTOR ---
  function renderTabTools(container, an) {
    // Drive Prompt JSON Importer
    const fileInput = el('input', {
      type: 'file',
      multiple: true,
      style: { display: 'none' },
      onChange: async e => {
        const files = Array.from(e.target.files || []);
        if (!files.length) return;
        let importedCount = 0;
        let fileCount = 0;
        const newTurns = [];
        for (const f of files) {
          try {
            const text = await f.text();
            const parsed = parseDrivePromptJson(f.name, text, f.lastModified);
            if (parsed.length > 0) {
              fileCount++;
              newTurns.push(...parsed);
            }
          } catch (_err) {}
        }
        if (newTurns.length > 0) {
          mutateState(st => {
            const existing = new Set(st.turns.map(t => t.id));
            for (const t of newTurns) {
              if (!existing.has(t.id)) {
                st.turns.push(t);
                importedCount++;
              }
            }
          });
        }
        showToast(`Imported ${importedCount} new turns from ${fileCount} Drive prompt files (duplicates skipped).`, 'info', [], 6000);
        e.target.value = '';
      },
    });

    const jsonBackupInput = el('input', {
      type: 'file',
      accept: '.json,application/json',
      style: { display: 'none' },
      onChange: async e => {
        const f = e.target.files?.[0];
        if (!f) return;
        try {
          const parsed = JSON.parse(await f.text());
          const normalized = normalizeState(parsed);
          mutateState(st => {
            Object.assign(st, normalized);
          });
          showToast('Full backup restored!', 'info');
        } catch (_err) {
          showToast('Invalid JSON backup file.', 'error');
        }
        e.target.value = '';
      },
    });

    container.appendChild(
      el(
        'div',
        { className: 'asum-card' },
        el('div', { className: 'asum-card-title' }, el('span', {}, 'Backfill & Export Data')),
        el('p', { className: 'asum-muted', style: { marginBottom: '10px', lineHeight: '1.45' } },
          'You can backfill your historical Google Drive prompt files (downloaded from My Drive > Google AI Studio) right in the browser — duplicates are automatically skipped. Export CSVs or full JSON backups anytime.'
        ),
        el(
          'div',
          { className: 'asum-flex' },
          fileInput,
          jsonBackupInput,
          el('button', { className: 'asum-btn asum-btn-primary', onClick: () => fileInput.click() }, '📥 Import Drive Prompt JSONs'),
          el('button', { className: 'asum-btn', onClick: exportDailyCsv }, '📄 Export Daily CSV'),
          el('button', { className: 'asum-btn', onClick: exportTurnsCsv }, '📄 Export All Turns CSV'),
          el('button', {
            className: 'asum-btn',
            onClick: () => downloadTextFile(
              `aistudio_meter_backup_${an.today}.json`,
              JSON.stringify(appState, null, 2),
              'application/json'
            ),
          }, '💾 Export Full JSON Backup'),
          el('button', { className: 'asum-btn', onClick: () => jsonBackupInput.click() }, '📂 Restore JSON Backup')
        )
      )
    );

    // Hook Health & DOM Diagnostics
    const liveDomPlan = detectPlanFromDom();
    const liveDomModel = readModelFromDom();
    const liveDomTok = readTokenCountFromDom();
    container.appendChild(
      el(
        'div',
        { className: 'asum-card' },
        el('div', { className: 'asum-card-title' },
          el('span', {}, 'Interceptor & DOM Diagnostics'),
          el('span', { className: 'asum-muted asum-mono' }, `v1.1.0 • Errors: ${hookStats.errors}`)
        ),
        el('div', { className: 'asum-grid-4', style: { marginBottom: '0' } },
          el('div', { className: 'asum-stat-box' },
            el('div', { className: 'asum-stat-label' }, 'Network Hooks Seen'),
            el('div', { className: 'asum-stat-val asum-mono', style: { fontSize: '14px' } }, `fetch ${hookStats.fetchCalls} • xhr ${hookStats.xhrCalls}`),
            el('div', { className: 'asum-muted asum-mono' }, `resp stream ${hookStats.responseStreams} • method ${hookStats.responseMethods}`)
          ),
          el('div', { className: 'asum-stat-box' },
            el('div', { className: 'asum-stat-label' }, 'Matched AI Studio RPCs'),
            el('div', { className: 'asum-stat-val asum-mono', style: { fontSize: '14px' } }, `Gen ${hookStats.matchedGen} • Upd ${hookStats.matchedUpdate}`),
            el('div', { className: 'asum-muted asum-mono' }, `Count ${hookStats.matchedCount} • DOM fb ${hookStats.domFallbacks}`)
          ),
          el('div', { className: 'asum-stat-box' },
            el('div', { className: 'asum-stat-label' }, 'DOM Plan & Model'),
            el('div', { className: 'asum-stat-val asum-mono', style: { fontSize: '14px' } }, `${liveDomPlan || appState.settings.detectedPlan || 'not visible'} (${appState.settings.planSource})`),
            el('div', { className: 'asum-muted asum-mono' }, liveDomModel)
          ),
          el('div', { className: 'asum-stat-box' },
            el('div', { className: 'asum-stat-label' }, 'DOM Header Tokens'),
            el('div', { className: 'asum-stat-val asum-mono', style: { fontSize: '14px' } }, liveDomTok !== null ? `${fmtInt(liveDomTok)} tok` : 'null'),
            el('div', { className: 'asum-muted asum-mono' }, getCurrentChatId().slice(0, 22))
          )
        )
      )
    );

    // Wire Debug Inspector
    const dbgCard = el(
      'div',
      { className: 'asum-card' },
      el('div', { className: 'asum-card-title' },
        el('span', {}, `Live Network Capture Inspector (Last ${debugLog.length} RPCs)`),
        el('span', { className: 'asum-muted' }, 'Verifies live GenerateContent / CountTokens / UpdatePrompt extraction')
      )
    );

    if (debugLog.length === 0) {
      dbgCard.appendChild(el('div', { className: 'asum-muted' }, 'No AI Studio RPCs intercepted in this tab session yet. Send a message to see live captures.'));
    } else {
      dbgCard.appendChild(
        el('table', { className: 'asum-table' },
          el('thead', {},
            el('tr', {},
              el('th', {}, 'Time'),
              el('th', {}, 'RPC'),
              el('th', {}, 'Model'),
              el('th', { className: 'asum-num' }, 'HTTP'),
              el('th', { className: 'asum-num' }, 'In / Out / Think'),
              el('th', {}, 'Source / Flags')
            )
          ),
          el('tbody', {},
            debugLog.map(d =>
              el('tr', {},
                el('td', { className: 'asum-mono asum-muted' }, d.time),
                el('td', {}, d.kind),
                el('td', {}, d.model || '—'),
                el('td', { className: 'asum-num asum-mono' }, d.http || '—'),
                el('td', { className: 'asum-num asum-mono' }, `${fmtInt(d.inTok)} / ${fmtInt(d.outTok)} / ${fmtInt(d.thinkTok)}`),
                el('td', { className: 'asum-muted' }, [
                  d.source || '',
                  d.dailyLimit ? 'DAILY_LIMIT' : '',
                  d.rateLimit ? '429' : '',
                  d.safety ? 'SAFETY' : '',
                ].filter(Boolean).join(' • '))
              )
            )
          )
        )
      );
    }
    container.appendChild(dbgCard);
  }

  // --- TAB 5: SETTINGS ---
  function renderTabSettings(container) {
    const s = appState.settings;
    const card = el('div', { className: 'asum-card' },
      el('div', { className: 'asum-card-title' }, el('span', {}, 'Plan, Billing & Tracking Configuration'))
    );

    // Plan selector
    card.appendChild(
      el('div', { className: 'asum-form-row' },
        el('div', {},
          el('strong', {}, 'Current Plan Tier'),
          el('div', { className: 'asum-muted' },
            s.planSource === 'auto'
              ? `Auto-detected from AI Studio UI${s.detectedPlan ? ` (${s.detectedPlan})` : ' (open left sidebar to detect)'}`
              : `Manual override${s.detectedPlan ? ` (UI badge shows ${s.detectedPlan})` : ''}`
          )
        ),
        el('div', { className: 'asum-flex' },
          el('select', {
            className: 'asum-select',
            value: s.plan,
            onChange: e => mutateState(st => {
              st.settings.plan = e.target.value;
              st.settings.planSource = 'manual';
            }),
          },
            ['FREE', 'PRO', 'ULTRA'].map(p => el('option', { value: p, selected: s.plan === p }, `${p} ($${(s.planCaps[p]?.monthlyUsd ?? 0).toFixed(2)}/mo)`))
          ),
          el('button', {
            className: 'asum-btn asum-btn-sm',
            title: 'Detect plan tier from the AI Studio sidebar badge',
            onClick: () => {
              const found = syncPlanFromDom(true);
              if (found) showToast(`Detected plan tier from AI Studio: ${found}`, 'info', [], 3500);
              else {
                mutateState(st => { st.settings.planSource = 'auto'; });
                showToast('Auto-detect enabled — expand the left AI Studio sidebar if your plan badge is hidden.', 'warn', [], 5000);
              }
            },
          }, 'Auto-detect')
        )
      )
    );

    // Billing start date
    card.appendChild(
      el('div', { className: 'asum-form-row' },
        el('div', {}, el('strong', {}, 'Billing Cycle Start Date'), el('div', { className: 'asum-muted' }, 'Used for 30-day pace and cycle value audit')),
        el('input', {
          className: 'asum-input asum-mono',
          type: 'date',
          value: s.billingStart,
          onChange: e => { if (e.target.value) mutateState(st => { st.settings.billingStart = e.target.value; }); },
        })
      )
    );

    // Timezone alignment
    card.appendChild(
      el('div', { className: 'asum-form-row' },
        el('div', {}, el('strong', {}, 'Daily Reset Timezone'), el('div', { className: 'asum-muted' }, 'AI Studio resets daily quotas at midnight Pacific')),
        el('select', {
          className: 'asum-select',
          value: s.timezoneMode,
          onChange: e => mutateState(st => { st.settings.timezoneMode = e.target.value; }),
        },
          el('option', { value: 'pacific', selected: s.timezoneMode === 'pacific' }, 'America/Los_Angeles (Auto PST/PDT)'),
          el('option', { value: 'fixed_pst', selected: s.timezoneMode === 'fixed_pst' }, 'Fixed UTC-8 (PST year-round)')
        )
      )
    );

    // Checkboxes
    const addToggle = (title, desc, prop) => {
      card.appendChild(
        el('div', { className: 'asum-form-row' },
          el('div', {}, el('strong', {}, title), el('div', { className: 'asum-muted' }, desc)),
          el('input', {
            type: 'checkbox',
            checked: !!s[prop],
            style: { width: '16px', height: '16px', cursor: 'pointer' },
            onChange: e => mutateState(st => { st.settings[prop] = e.target.checked; }),
          })
        )
      );
    };

    addToggle('Count Safety Blocks toward daily cap', 'Empirically confirmed: safety-blocked prompts still deduct input tokens from your daily ceiling.', 'countSafetyBlocks');
    addToggle('Count 500/503 crashes toward daily cap', 'Off by default (tracked separately in stats).', 'countCrashes5xx');
    addToggle('Auto-learn cap on daily lockout detection', 'Automatically saves the daily cap when a daily limit RPC or lockout modal is detected (with Undo toast).', 'autoSaveLockout');

    container.appendChild(card);

    // Default Baseline Plan Caps Editor
    const capsCard = el('div', { className: 'asum-card' },
      el('div', { className: 'asum-card-title' }, el('span', {}, 'Baseline Plan Caps (Fallback before a model cap is learned)'))
    );
    for (const tier of ['FREE', 'PRO', 'ULTRA']) {
      const pc = s.planCaps[tier] || DEFAULT_PLAN_CAPS[tier];
      capsCard.appendChild(
        el('div', { className: 'asum-form-row' },
          el('strong', {}, tier),
          el('div', { className: 'asum-flex' },
            el('span', { className: 'asum-muted' }, 'Raw (M):'),
            el('input', {
              className: 'asum-input asum-mono',
              type: 'number',
              step: '0.1',
              style: { width: '80px' },
              value: (pc.raw / 1_000_000).toFixed(1),
              onChange: e => {
                const v = parseFloat(e.target.value);
                if (v > 0) mutateState(st => { st.settings.planCaps[tier].raw = Math.round(v * 1_000_000); });
              },
            }),
            el('span', { className: 'asum-muted' }, '5x (M):'),
            el('input', {
              className: 'asum-input asum-mono',
              type: 'number',
              step: '0.1',
              style: { width: '80px' },
              value: (pc.weighted / 1_000_000).toFixed(1),
              onChange: e => {
                const v = parseFloat(e.target.value);
                if (v > 0) mutateState(st => { st.settings.planCaps[tier].weighted = Math.round(v * 1_000_000); });
              },
            }),
            el('span', { className: 'asum-muted' }, '$/mo:'),
            el('input', {
              className: 'asum-input asum-mono',
              type: 'number',
              step: '0.01',
              style: { width: '75px' },
              value: pc.monthlyUsd.toFixed(2),
              onChange: e => {
                const v = parseFloat(e.target.value);
                if (v >= 0) mutateState(st => { st.settings.planCaps[tier].monthlyUsd = v; });
              },
            })
          )
        )
      );
    }
    container.appendChild(capsCard);

    // Danger zone
    container.appendChild(
      el('div', { className: 'asum-card' },
        el('div', { className: 'asum-card-title' }, el('span', {}, 'Data Management')),
        el('div', { className: 'asum-flex' },
          el('button', {
            className: 'asum-btn',
            onClick: () => mutateState(st => { st.settings.hudPos = null; st.settings.hudCollapsed = false; }),
          }, 'Reset HUD Position'),
          el('button', {
            className: 'asum-btn asum-btn-danger',
            onClick: () => {
              const today = getResetCountdown(appState.settings.timezoneMode).todayStr;
              if (window.confirm(`Clear all turns recorded for today (${today})?`)) {
                mutateState(st => { st.turns = st.turns.filter(t => t.pstDay !== today); });
              }
            },
          }, 'Clear Today\'s Turns'),
          el('button', {
            className: 'asum-btn asum-btn-danger',
            onClick: () => {
              if (window.confirm('Erase ALL turns, lockout history, learned caps, and settings?')) {
                mutateState(st => { Object.assign(st, createEmptyState()); });
                syncPlanFromDom(true);
              }
            },
          }, 'Factory Reset All Data')
        )
      )
    );
  }

  // =========================================================================
  // 12. BOOTSTRAP & MENU COMMANDS
  // =========================================================================

  function initUi() {
    if (!IS_TOP_FRAME) return;
    injectStyles();
    syncPlanFromDom();
    renderHud();
    startDomObservers();
    // Retry plan/model detection shortly after Angular hydration
    setTimeout(() => { syncPlanFromDom(); renderHud(); }, 1200);
    setTimeout(() => { syncPlanFromDom(); renderHud(); }, 4000);
    // Tick reset countdown & refresh active DOM model every 30s
    setInterval(() => {
      syncPlanFromDom();
      renderHud();
      if (modalOpen && activeTab === 'live') renderModal();
    }, 30_000);
  }

  if (IS_TOP_FRAME && typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Open AI Studio Usage Meter', () => openModal('live'));
    GM_registerMenuCommand('Learned Caps & Lockout Log', () => openModal('caps'));
    GM_registerMenuCommand('Export Daily CSV', exportDailyCsv);
  }

  if (IS_TOP_FRAME) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initUi, { once: true });
    } else {
      initUi();
    }
  }
})();