// ==UserScript==
// @name         AI Studio Config Save
// @namespace    https://aistudio.google.com/
// @version      1.1.0
// @description  Automatically saves & restores your last selected model, thinking level, tool toggles, and unsent prompt box drafts in localStorage.
// @match        https://aistudio.google.com/*
// @grant        GM_registerMenuCommand
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_KEY = 'aistudio_config_save_v1';
  const DRAFTS_STORAGE_KEY = 'aistudio_config_save_drafts_v1';
  const REDIRECT_GUARD_KEY = 'aistudio_config_save_redirect_guard';
  const MAX_SAVED_CHAT_DRAFTS = 25;

  const TOOL_LABELS = [
    'Structured outputs',
    'Code execution',
    'Function calling',
    'Grounding with Google Search',
    'URL context',
  ];

  // State flags so we never fight manual user changes or cause redirect loops
  let isApplyingConfig = false;
  let isApplyingDraft = false;
  let lastUserSettingsInteraction = 0;
  let lastNewChatClick = 0;
  let lastDraftTypingAt = 0;
  let lastSubmittedAt = 0;
  let restoredConfigForVisit = false;
  let restoredDraftForPath = null;
  let saveDebounceTimer = null;
  let draftDebounceTimer = null;
  let lastPathname = location.pathname;

  // -------------------- Storage Helpers --------------------

  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return {
          enabled: true,
          draftsEnabled: true,
          globalDrafts: true, // Carry last unsent draft into new Playground tabs
          model: null,
          thinkingLevel: null,
          tools: {},
        };
      }
      const parsed = JSON.parse(raw);
      return {
        enabled: parsed.enabled !== false,
        draftsEnabled: parsed.draftsEnabled !== false,
        globalDrafts: parsed.globalDrafts !== false,
        model: parsed.model || null,
        thinkingLevel: parsed.thinkingLevel || null,
        tools: parsed.tools && typeof parsed.tools === 'object' ? parsed.tools : {},
      };
    } catch {
      return {
        enabled: true,
        draftsEnabled: true,
        globalDrafts: true,
        model: null,
        thinkingLevel: null,
        tools: {},
      };
    }
  }

  function saveConfig(cfg) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch (e) {
      console.warn('[AI Studio Config Save] Failed to save config:', e);
    }
  }

  function loadDraftStore() {
    try {
      const raw = localStorage.getItem(DRAFTS_STORAGE_KEY);
      if (!raw) return { byChat: {}, lastActive: null };
      const parsed = JSON.parse(raw);
      return {
        byChat: parsed.byChat && typeof parsed.byChat === 'object' ? parsed.byChat : {},
        lastActive: parsed.lastActive || null,
      };
    } catch {
      return { byChat: {}, lastActive: null };
    }
  }

  function saveDraftStore(store) {
    try {
      // Prune oldest per-chat drafts so localStorage stays lean
      const keys = Object.keys(store.byChat);
      if (keys.length > MAX_SAVED_CHAT_DRAFTS) {
        keys
          .filter((k) => k !== 'new_chat')
          .sort((a, b) => (store.byChat[a]?.ts || 0) - (store.byChat[b]?.ts || 0))
          .slice(0, keys.length - MAX_SAVED_CHAT_DRAFTS)
          .forEach((k) => delete store.byChat[k]);
      }
      localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(store));
    } catch (e) {
      console.warn('[AI Studio Config Save] Failed to save draft:', e);
    }
  }

  function isNewChatPath(pathname = location.pathname) {
    return /^\/prompts\/new_chat\/?$/.test(pathname);
  }

  function isPromptPagePath(pathname = location.pathname) {
    return /^\/prompts\//.test(pathname);
  }

  function getChatDraftKey(pathname = location.pathname) {
    return isNewChatPath(pathname) ? 'new_chat' : pathname;
  }

  function getUrlModel(urlStr = location.href) {
    try {
      return new URL(urlStr, location.origin).searchParams.get('model') || null;
    } catch {
      return null;
    }
  }

  function canRedirectForModel(targetModel) {
    try {
      const raw = sessionStorage.getItem(REDIRECT_GUARD_KEY);
      if (raw) {
        const guard = JSON.parse(raw);
        if (guard.model === targetModel && Date.now() - guard.ts < 5000) {
          return false;
        }
      }
      sessionStorage.setItem(
        REDIRECT_GUARD_KEY,
        JSON.stringify({ model: targetModel, ts: Date.now() })
      );
      return true;
    } catch {
      return true;
    }
  }

  function redirectToSavedModel(targetModel) {
    if (!targetModel || !canRedirectForModel(targetModel)) return false;
    const url = new URL(location.href);
    url.pathname = '/prompts/new_chat';
    url.searchParams.set('model', targetModel);
    location.replace(url.toString());
    return true;
  }

  // -------------------- 1. Instant Redirect at document-start --------------------

  (function immediateModelOverride() {
    const cfg = loadConfig();
    if (!cfg.enabled || !cfg.model) return;
    if (isNewChatPath(location.pathname)) {
      const currentModel = getUrlModel();
      if (currentModel !== cfg.model) {
        redirectToSavedModel(cfg.model);
      }
    }
  })();

  // -------------------- UI Toast (subtle 2s feedback) --------------------

  function showToast(message) {
    if (!document.body) return;
    const existing = document.getElementById('aiscs-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'aiscs-toast';
    toast.textContent = message;
    Object.assign(toast.style, {
      position: 'fixed',
      bottom: '16px',
      left: '50%',
      transform: 'translateX(-50%)',
      background: 'rgba(28, 28, 32, 0.94)',
      color: '#e8eaed',
      border: '1px solid rgba(255, 255, 255, 0.14)',
      borderRadius: '8px',
      padding: '8px 14px',
      fontSize: '12px',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      zIndex: '999999',
      pointerEvents: 'none',
      boxShadow: '0 4px 16px rgba(0, 0, 0, 0.4)',
      transition: 'opacity 0.25s ease',
      opacity: '1',
    });
    document.body.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => toast.remove(), 260);
    }, 2200);
  }

  // -------------------- DOM Helpers: Run Settings --------------------

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function findRunSettingsPanel() {
    const candidates = document.querySelectorAll('h1, h2, h3, h4, span, div');
    for (const el of candidates) {
      if (el.children.length === 0 && el.textContent.trim() === 'Run settings') {
        let cur = el.parentElement;
        for (let i = 0; i < 8 && cur; i++) {
          const text = cur.textContent || '';
          if (
            (text.includes('Thinking level') || text.includes('Tools')) &&
            cur.offsetWidth >= 220 &&
            cur.offsetWidth <= 600
          ) {
            return cur;
          }
          cur = cur.parentElement;
        }
      }
    }
    return null;
  }

  function detectModelFromDom(panel) {
    const urlModel = getUrlModel();
    if (urlModel) return urlModel;
    if (!panel) return null;

    const nodes = panel.querySelectorAll('div, span, p');
    for (const node of nodes) {
      if (node.children.length > 0) continue;
      const txt = node.textContent.trim();
      if (/^(gemini|gemma|learnlm|imagen|veo)-[a-z0-9._-]+$/i.test(txt)) {
        return txt;
      }
    }
    return null;
  }

  function findThinkingLevelControl(panel) {
    if (!panel) return null;
    const labels = panel.querySelectorAll('div, span, label, h3, h4, p');
    for (const el of labels) {
      if (el.children.length === 0 && el.textContent.trim() === 'Thinking level') {
        let cur = el.parentElement;
        for (let i = 0; i < 5 && cur && cur !== panel; i++) {
          const ctrl = cur.querySelector(
            'mat-select, [role="combobox"], select, button[aria-haspopup="listbox"]'
          );
          if (ctrl) return ctrl;
          cur = cur.parentElement;
        }
      }
    }
    return null;
  }

  function readThinkingLevel(panel) {
    const ctrl = findThinkingLevelControl(panel);
    if (!ctrl) return null;
    if (ctrl.tagName === 'SELECT') {
      const opt = ctrl.options[ctrl.selectedIndex];
      return opt ? opt.textContent.trim() : null;
    }
    const text = ctrl.textContent.trim().replace(/\s+/g, ' ');
    return text || null;
  }

  function findToolToggleMap(panel) {
    const map = {};
    if (!panel) return map;

    const toggles = panel.querySelectorAll(
      'button[role="switch"], input[type="checkbox"], [role="switch"]'
    );

    for (const toggle of toggles) {
      let row = toggle.parentElement;
      for (let i = 0; i < 6 && row && row !== panel; i++) {
        const innerToggles = row.querySelectorAll(
          'button[role="switch"], input[type="checkbox"], [role="switch"]'
        );
        if (innerToggles.length > 1) break;

        const rowText = (row.textContent || '').toLowerCase();
        for (const label of TOOL_LABELS) {
          if (rowText.includes(label.toLowerCase()) && !map[label]) {
            map[label] = toggle;
          }
        }
        row = row.parentElement;
      }
    }
    return map;
  }

  function getToggleState(toggle) {
    if (!toggle) return null;
    if (toggle.tagName === 'INPUT') return !!toggle.checked;
    if (toggle.hasAttribute('aria-checked')) {
      return toggle.getAttribute('aria-checked') === 'true';
    }
    const inner = toggle.querySelector('button[role="switch"], input[type="checkbox"]');
    if (inner) return getToggleState(inner);
    return null;
  }

  function readCurrentSettings() {
    const panel = findRunSettingsPanel();
    const model = detectModelFromDom(panel);
    const thinkingLevel = readThinkingLevel(panel);
    const toggleMap = findToolToggleMap(panel);
    const tools = {};

    for (const [label, toggle] of Object.entries(toggleMap)) {
      const state = getToggleState(toggle);
      if (typeof state === 'boolean') {
        tools[label] = state;
      }
    }

    return { model, thinkingLevel, tools, hasPanel: !!panel };
  }

  // -------------------- DOM Helpers: Prompt Draft Box --------------------

  function isPromptTextarea(el) {
    if (!(el instanceof Element)) return false;
    if (el.tagName !== 'TEXTAREA' && !el.isContentEditable) return false;

    // Exclude dialogs/modals (System instructions, edit modals) and Run settings sidebar
    if (el.closest('[role="dialog"], .cdk-overlay-container, mat-dialog-container')) return false;
    const panel = findRunSettingsPanel();
    if (panel && panel.contains(el)) return false;

    const placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
    const aria = (el.getAttribute('aria-label') || '').toLowerCase();
    if (placeholder.includes('search') || aria.includes('search')) return false;
    if (placeholder.includes('system instruction') || aria.includes('system instruction')) return false;

    if (
      placeholder.includes('prompt') ||
      placeholder.includes('type something') ||
      aria.includes('prompt') ||
      aria.includes('type something') ||
      el.closest('ms-prompt-box, ms-chunk-input, footer')
    ) {
      return true;
    }

    // Fallback: main bottom composer textarea
    const rect = el.getBoundingClientRect();
    return el.tagName === 'TEXTAREA' && rect.width >= 240 && rect.bottom > window.innerHeight * 0.5;
  }

  function findPromptTextarea() {
    const candidates = document.querySelectorAll('textarea, [contenteditable="true"]');
    let best = null;
    let bestBottom = -1;

    for (const el of candidates) {
      if (!isPromptTextarea(el)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 16) continue;
      if (rect.bottom > bestBottom) {
        best = el;
        bestBottom = rect.bottom;
      }
    }
    return best;
  }

  function readPromptText(el) {
    if (!el) return '';
    return el.tagName === 'TEXTAREA' ? el.value || '' : el.textContent || '';
  }

  function writePromptText(el, text) {
    if (!el) return;
    if (el.tagName === 'TEXTAREA') {
      const nativeSetter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value'
      )?.set;
      if (nativeSetter) {
        nativeSetter.call(el, text);
      } else {
        el.value = text;
      }
    } else if (el.isContentEditable) {
      el.textContent = text;
    }

    // Fire Angular-compatible input + change events so Run button & autosize update
    try {
      el.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: text,
        })
      );
    } catch {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // -------------------- Draft Save / Clear / Restore --------------------

  function persistCurrentDraft(elOverride = null) {
    if (isApplyingDraft) return;
    if (Date.now() - lastSubmittedAt < 1200) return;

    const cfg = loadConfig();
    if (!cfg.draftsEnabled) return;

    const el = elOverride || findPromptTextarea();
    if (!el) return;

    const text = readPromptText(el);
    const chatKey = getChatDraftKey();
    const store = loadDraftStore();

    if (text.trim().length > 0) {
      const entry = { text, ts: Date.now(), from: chatKey };
      store.byChat[chatKey] = entry;
      store.lastActive = entry;
      saveDraftStore(store);
    } else {
      // User explicitly cleared the box -> delete saved draft so it doesn't come back
      let changed = false;
      if (store.byChat[chatKey]) {
        delete store.byChat[chatKey];
        changed = true;
      }
      if (store.lastActive && store.lastActive.from === chatKey) {
        store.lastActive = null;
        changed = true;
      }
      if (changed) saveDraftStore(store);
    }
  }

  function scheduleDraftSave(el) {
    if (isApplyingDraft) return;
    lastDraftTypingAt = Date.now();
    clearTimeout(draftDebounceTimer);
    draftDebounceTimer = setTimeout(() => {
      persistCurrentDraft(el);
    }, 300);
  }

  function clearDraftOnSubmit() {
    lastSubmittedAt = Date.now();
    clearTimeout(draftDebounceTimer);

    const chatKey = getChatDraftKey();
    const store = loadDraftStore();
    delete store.byChat[chatKey];
    delete store.byChat['new_chat'];
    store.lastActive = null;
    saveDraftStore(store);
  }

  async function waitForPromptTextarea(timeoutMs = 10000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const el = findPromptTextarea();
      if (el) return el;
      await sleep(250);
    }
    return null;
  }

  async function restoreDraftForCurrentChat() {
    const cfg = loadConfig();
    if (!cfg.draftsEnabled || !isPromptPagePath()) return;

    const currentPathKey = location.pathname;
    if (restoredDraftForPath === currentPathKey) return;

    const chatKey = getChatDraftKey(currentPathKey);
    const store = loadDraftStore();

    // Priority 1: Exact draft for this chat (or new_chat)
    let draftText = store.byChat[chatKey]?.text || '';

    // Priority 2: If opening a new Playground tab and Global Drafts is ON, pull last unsent draft
    if (!draftText && isNewChatPath(currentPathKey) && cfg.globalDrafts) {
      draftText = store.lastActive?.text || '';
    }

    if (!draftText || !draftText.trim()) {
      restoredDraftForPath = currentPathKey;
      return;
    }

    const el = await waitForPromptTextarea(10000);
    if (!el || location.pathname !== currentPathKey) return;

    // Give Angular reactive forms a moment to bind
    await sleep(350);

    // Don't overwrite if user already started typing or just submitted
    if (Date.now() - lastDraftTypingAt < 2000 || Date.now() - lastSubmittedAt < 2000) {
      restoredDraftForPath = currentPathKey;
      return;
    }

    if (readPromptText(el).trim().length > 0) {
      restoredDraftForPath = currentPathKey;
      return;
    }

    isApplyingDraft = true;
    restoredDraftForPath = currentPathKey;

    try {
      writePromptText(el, draftText);
      showToast(`Restored draft (${draftText.length} chars)`);

      // Re-verify once in case Angular hydrated/cleared the control right after mount
      setTimeout(() => {
        if (
          location.pathname === currentPathKey &&
          Date.now() - lastDraftTypingAt > 1500 &&
          Date.now() - lastSubmittedAt > 1500
        ) {
          const freshEl = findPromptTextarea();
          if (freshEl && readPromptText(freshEl).trim().length === 0) {
            isApplyingDraft = true;
            writePromptText(freshEl, draftText);
            setTimeout(() => {
              isApplyingDraft = false;
            }, 250);
          }
        }
      }, 650);
    } finally {
      setTimeout(() => {
        isApplyingDraft = false;
      }, 300);
    }
  }

  // -------------------- Capture & Save Run Settings --------------------

  function captureAndSave(showNotification = false) {
    if (isApplyingConfig) return;
    const cfg = loadConfig();
    const current = readCurrentSettings();

    let changed = false;

    if (current.model && current.model !== cfg.model) {
      cfg.model = current.model;
      changed = true;
    }

    if (current.thinkingLevel && current.thinkingLevel !== cfg.thinkingLevel) {
      cfg.thinkingLevel = current.thinkingLevel;
      changed = true;
    }

    if (Object.keys(current.tools).length > 0) {
      for (const [label, val] of Object.entries(current.tools)) {
        if (cfg.tools[label] !== val) {
          cfg.tools[label] = val;
          changed = true;
        }
      }
    }

    if (changed || showNotification) {
      saveConfig(cfg);
      showToast(`Config saved (${cfg.model || 'settings updated'})`);
    }
  }

  function scheduleSave() {
    if (isApplyingConfig) return;
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(() => {
      captureAndSave(false);
    }, 550);
  }

  // -------------------- Restore Settings on New Chat --------------------

  async function waitForRunSettings(timeoutMs = 10000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const panel = findRunSettingsPanel();
      if (panel) return panel;
      await sleep(250);
    }
    return null;
  }

  async function setThinkingLevel(panel, targetLevel) {
    if (!targetLevel) return;
    const ctrl = findThinkingLevelControl(panel);
    if (!ctrl) return;

    const current = readThinkingLevel(panel);
    if (current && current.toLowerCase() === targetLevel.toLowerCase()) return;

    if (ctrl.tagName === 'SELECT') {
      for (const opt of ctrl.options) {
        if (opt.textContent.trim().toLowerCase() === targetLevel.toLowerCase()) {
          ctrl.value = opt.value;
          ctrl.dispatchEvent(new Event('change', { bubbles: true }));
          return;
        }
      }
      return;
    }

    ctrl.click();
    const start = Date.now();
    let options = [];
    while (Date.now() - start < 1500) {
      options = Array.from(
        document.querySelectorAll('.cdk-overlay-container mat-option, .cdk-overlay-container [role="option"]')
      );
      if (options.length > 0) break;
      await sleep(80);
    }

    if (options.length > 0) {
      const match =
        options.find((o) => o.textContent.trim().toLowerCase() === targetLevel.toLowerCase()) ||
        options.find((o) => o.textContent.trim().toLowerCase().startsWith(targetLevel.toLowerCase()));

      if (match) {
        match.click();
        await sleep(150);
        return;
      }
    }

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }

  async function ensureToolsExpanded(panel) {
    const toggleMap = findToolToggleMap(panel);
    if (Object.keys(toggleMap).length > 0) return;

    const headers = panel.querySelectorAll('button, [role="button"], mat-expansion-panel-header');
    for (const header of headers) {
      if (header.textContent.trim().toLowerCase() === 'tools') {
        header.click();
        await sleep(250);
        break;
      }
    }
  }

  async function restoreSettingsForNewChat() {
    const cfg = loadConfig();
    if (!cfg.enabled || !isNewChatPath()) return;
    if (restoredConfigForVisit) return;

    const panel = await waitForRunSettings(12000);
    if (!panel || !isNewChatPath()) return;

    await sleep(450);

    if (!cfg.model && !cfg.thinkingLevel && Object.keys(cfg.tools).length === 0) {
      restoredConfigForVisit = true;
      return;
    }

    const activeModel = detectModelFromDom(panel);
    if (cfg.model && activeModel && activeModel !== cfg.model) {
      if (Date.now() - lastUserSettingsInteraction > 4000) {
        if (redirectToSavedModel(cfg.model)) return;
      }
    }

    isApplyingConfig = true;
    restoredConfigForVisit = true;

    try {
      if (cfg.thinkingLevel) {
        await setThinkingLevel(panel, cfg.thinkingLevel);
      }

      const savedTools = cfg.tools || {};
      if (Object.keys(savedTools).length > 0) {
        await ensureToolsExpanded(panel);
        const toggleMap = findToolToggleMap(panel);

        for (const [label, desiredState] of Object.entries(savedTools)) {
          const toggle = toggleMap[label];
          if (!toggle || typeof desiredState !== 'boolean') continue;

          const currentState = getToggleState(toggle);
          if (currentState !== null && currentState !== desiredState) {
            toggle.click();
            await sleep(140);
          }
        }
      }

      showToast(`Restored config (${cfg.model || 'saved settings'})`);
    } catch (e) {
      console.warn('[AI Studio Config Save] Error restoring config:', e);
    } finally {
      setTimeout(() => {
        isApplyingConfig = false;
      }, 400);
    }
  }

  // -------------------- SPA Navigation & Event Listeners --------------------

  function handleRouteChange(newUrlStr) {
    const cfg = loadConfig();

    let nextPath = location.pathname;
    try {
      nextPath = new URL(newUrlStr || location.href, location.origin).pathname;
    } catch {
      // fallback
    }

    const pathChanged = nextPath !== lastPathname;
    const enteredNewChat =
      isNewChatPath(nextPath) &&
      (!isNewChatPath(lastPathname) || Date.now() - lastNewChatClick < 2500);

    lastPathname = nextPath;

    if (pathChanged || enteredNewChat) {
      restoredDraftForPath = null;
    }

    if (cfg.enabled && enteredNewChat) {
      restoredConfigForVisit = false;
      const targetUrlModel = getUrlModel(newUrlStr || location.href);

      if (cfg.model && targetUrlModel !== cfg.model) {
        if (Date.now() - lastUserSettingsInteraction > 2000) {
          if (redirectToSavedModel(cfg.model)) return;
        }
      }

      restoreSettingsForNewChat();
    } else if (cfg.enabled && isNewChatPath(nextPath)) {
      if (!isApplyingConfig && Date.now() - lastUserSettingsInteraction < 10000) {
        scheduleSave();
      }
    }

    if (isPromptPagePath(nextPath)) {
      restoreDraftForCurrentChat();
    }
  }

  function hookHistory() {
    const origPush = history.pushState;
    const origReplace = history.replaceState;

    history.pushState = function (state, title, url) {
      const result = origPush.apply(this, arguments);
      handleRouteChange(url);
      return result;
    };

    history.replaceState = function (state, title, url) {
      const result = origReplace.apply(this, arguments);
      handleRouteChange(url);
      return result;
    };

    window.addEventListener('popstate', () => handleRouteChange(location.href));
  }

  hookHistory();

  // Draft auto-save listeners (debounced on typing/paste/cut)
  for (const evt of ['input', 'paste', 'cut']) {
    document.addEventListener(
      evt,
      (e) => {
        if (isApplyingDraft) return;
        if (isPromptTextarea(e.target)) {
          scheduleDraftSave(e.target);
        }
      },
      true
    );
  }

  // Detect Ctrl+Enter / Cmd+Enter submit inside the prompt box
  document.addEventListener(
    'keydown',
    (e) => {
      if (isApplyingDraft) return;
      if (!isPromptTextarea(e.target)) return;

      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        const text = readPromptText(e.target);
        if (text.trim().length > 0) {
          clearDraftOnSubmit();
        }
      }
    },
    true
  );

  // Flush any pending draft immediately if tab is closed, refreshed, or backgrounded
  window.addEventListener('beforeunload', () => persistCurrentDraft());
  window.addEventListener('pagehide', () => persistCurrentDraft());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      persistCurrentDraft();
    }
  });

  // Detect deliberate user clicks on Run button, Run settings, Model picker, or New Chat buttons
  document.addEventListener(
    'click',
    (e) => {
      if (isApplyingConfig) return;
      const target = e.target;
      if (!(target instanceof Element)) return;

      const btn = target.closest('button, a');
      if (btn) {
        const href = btn.getAttribute('href') || '';
        const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
        const txt = (btn.textContent || '').trim().toLowerCase();

        // Detect clicking the "Run" submit button inside the prompt area
        if (
          btn.tagName === 'BUTTON' &&
          !btn.disabled &&
          (txt === 'run' || txt.startsWith('run ctrl') || txt.startsWith('run ⌘') || aria === 'run') &&
          !findRunSettingsPanel()?.contains(btn)
        ) {
          clearDraftOnSubmit();
          return;
        }

        // Detect clicks on "Playground" or "+ New chat" buttons -> flush draft first!
        if (
          href.includes('new_chat') ||
          txt === 'playground' ||
          aria.includes('new chat') ||
          aria.includes('create new prompt')
        ) {
          persistCurrentDraft();
          lastNewChatClick = Date.now();
          return;
        }
      }

      // Detect clicks inside Run settings panel or Angular Material overlays
      const panel = findRunSettingsPanel();
      const inPanel = panel && panel.contains(target);
      const inOverlay = !!target.closest('.cdk-overlay-container, [role="dialog"], [role="listbox"]');

      if (inPanel || inOverlay) {
        lastUserSettingsInteraction = Date.now();
        scheduleSave();
        setTimeout(() => {
          if (!isApplyingConfig && Date.now() - lastUserSettingsInteraction < 5000) {
            captureAndSave(false);
          }
        }, 1600);
      }
    },
    true
  );

  document.addEventListener(
    'change',
    (e) => {
      if (isApplyingConfig) return;
      const panel = findRunSettingsPanel();
      if (panel && e.target instanceof Node && panel.contains(e.target)) {
        lastUserSettingsInteraction = Date.now();
        scheduleSave();
      }
    },
    true
  );

  // -------------------- Tampermonkey Menu Commands --------------------

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Save Current Settings Now', () => {
      captureAndSave(true);
    });

    GM_registerMenuCommand('Toggle Auto-Restore Settings (ON / OFF)', () => {
      const cfg = loadConfig();
      cfg.enabled = !cfg.enabled;
      saveConfig(cfg);
      showToast(`Settings Auto-Restore: ${cfg.enabled ? 'ENABLED' : 'DISABLED'}`);
    });

    GM_registerMenuCommand('Toggle Draft Auto-Save (ON / OFF)', () => {
      const cfg = loadConfig();
      cfg.draftsEnabled = !cfg.draftsEnabled;
      saveConfig(cfg);
      showToast(`Draft Auto-Save: ${cfg.draftsEnabled ? 'ENABLED' : 'DISABLED'}`);
    });

    GM_registerMenuCommand('Toggle Draft Mode (Global vs Per-Chat)', () => {
      const cfg = loadConfig();
      cfg.globalDrafts = !cfg.globalDrafts;
      saveConfig(cfg);
      showToast(
        `Draft Mode: ${cfg.globalDrafts ? 'GLOBAL (carries into New Playground)' : 'PER-CHAT ONLY'}`
      );
    });

    GM_registerMenuCommand('Clear All Saved Drafts', () => {
      localStorage.removeItem(DRAFTS_STORAGE_KEY);
      showToast('All saved drafts cleared');
    });

    GM_registerMenuCommand('View Saved Config & Drafts', () => {
      alert(
        JSON.stringify(
          {
            config: loadConfig(),
            drafts: loadDraftStore(),
          },
          null,
          2
        )
      );
    });

    GM_registerMenuCommand('Reset Everything', () => {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(DRAFTS_STORAGE_KEY);
      showToast('AI Studio saved config & drafts cleared');
    });
  }

  // -------------------- Boot --------------------

  function boot() {
    restoreSettingsForNewChat();
    restoreDraftForCurrentChat();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();