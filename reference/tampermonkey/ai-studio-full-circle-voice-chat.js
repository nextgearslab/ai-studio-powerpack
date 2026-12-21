// ==UserScript==
// @name         AI Studio Full-Circle Voice Chat
// @namespace    https://aistudio.google.com/
// @version      1.2
// @description  Auto-reads AI Studio replies (skipping thoughts/citations), auto-triggers built-in Speech-to-Text, and auto-sends on pause.
// @match        https://aistudio.google.com/*
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // ==================== SETTINGS & STORAGE ====================
  const STORAGE_KEY = 'aistudio_voice_loop_settings_v1';
  const defaultSettings = {
    voiceMode: true,
    autoRead: true,
    autoMic: true,
    autoSend: true,
    skipCodeBlocks: true,
    escToStop: false,
    voiceName: '',
    rate: 1.1,
    silenceSec: 3.0,
    panelX: null,
    panelY: null,
  };

  let settings = loadSettings();
  function loadSettings() {
    try {
      return { ...defaultSettings, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') };
    } catch {
      return { ...defaultSettings };
    }
  }
  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {}
  }

  // ==================== STATE ====================
  let state = 'IDLE'; // IDLE | LISTENING | GENERATING | SPEAKING
  let lastSpokenSignature = '';
  let lastSpokenText = '';
  let wasGenerating = false;
  let generationEndTimer = null;

  // Mic tracking
  let micKnownActive = false;
  let programmaticMicClick = false;
  let restingMicSnapshot = null;

  let listeningBaseline = '';
  let lastTextValue = '';
  let lastTextChangeTime = 0;
  let hasSpokenNewText = false;
  let manualTypingUntil = 0;

  let ttsQueue = [];
  let ttsActive = false;
  let ttsCancelledManually = false;
  let availableVoices = [];

  // ==================== STYLES ====================
  const css = `
    #ais-voice-panel {
      position: fixed;
      top: 14px;
      right: 330px;
      z-index: 999999;
      background: #1e1f20;
      color: #e3e3e3;
      border: 1px solid #3c4043;
      border-radius: 14px;
      box-shadow: 0 8px 28px rgba(0,0,0,0.45);
      font-family: 'Google Sans', Roboto, Arial, sans-serif;
      font-size: 13px;
      user-select: none;
      min-width: 270px;
      max-width: 325px;
      overflow: hidden;
    }
    #ais-voice-header {
      display: flex;
      align-items: center;
      gap: 5px;
      padding: 8px 10px;
      cursor: grab;
      background: #252729;
    }
    #ais-voice-header:active { cursor: grabbing; }
    .ais-v-dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: #777;
      flex-shrink: 0;
      transition: background 0.2s, box-shadow 0.2s;
    }
    .ais-v-dot.on { background: #34a853; box-shadow: 0 0 8px #34a853; }
    .ais-v-dot.speaking { background: #8ab4f8; box-shadow: 0 0 8px #8ab4f8; }
    .ais-v-dot.listening { background: #f28b82; box-shadow: 0 0 8px #f28b82; }
    .ais-v-dot.generating { background: #fdd663; box-shadow: 0 0 8px #fdd663; }

    #ais-voice-status {
      flex: 1;
      font-weight: 500;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      font-size: 12.5px;
    }
    .ais-v-btn {
      background: #303134;
      color: #e3e3e3;
      border: 1px solid #44474a;
      border-radius: 8px;
      padding: 4px 7px;
      cursor: pointer;
      font-size: 12px;
      line-height: 1.2;
      transition: background 0.15s;
    }
    .ais-v-btn:hover { background: #3c4043; }
    .ais-v-btn.primary-on { background: #1e4620; border-color: #34a853; color: #a8dab5; }
    .ais-v-btn.listening-on { background: #5c2427; border-color: #f28b82; color: #f6aea9; }
    .ais-v-btn.danger { background: #4c2326; border-color: #f28b82; color: #f6aea9; }

    #ais-voice-settings {
      display: none;
      padding: 10px 12px 12px;
      border-top: 1px solid #3c4043;
      flex-direction: column;
      gap: 9px;
    }
    #ais-voice-settings.open { display: flex; }
    .ais-v-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ais-v-row label {
      display: flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      font-size: 12.5px;
    }
    .ais-v-select {
      width: 100%;
      background: #131314;
      color: #e3e3e3;
      border: 1px solid #44474a;
      border-radius: 6px;
      padding: 4px 6px;
      font-size: 12px;
    }
    .ais-v-range { width: 115px; accent-color: #8ab4f8; }
    #ais-v-diag {
      font-size: 11px;
      color: #a8dab5;
      background: #131314;
      padding: 6px;
      border-radius: 6px;
      white-space: pre-wrap;
      display: none;
    }
  `;

  if (typeof GM_addStyle === 'function') {
    GM_addStyle(css);
  } else {
    const s = document.createElement('style');
    s.textContent = css;
    document.head.appendChild(s);
  }

  // ==================== DOM HELPERS ====================
  function findTextarea() {
    const selectors = [
      'textarea[placeholder*="Start typing"]',
      'ms-prompt-box textarea',
      'footer textarea',
      'textarea[aria-label*="prompt" i]',
      'textarea'
    ];
    for (const sel of selectors) {
      const els = Array.from(document.querySelectorAll(sel)).filter(el => el.offsetParent !== null);
      if (els.length > 0) return els[els.length - 1];
    }
    return null;
  }

  function findRunButton() {
    const direct = document.querySelector('ms-run-button button, button.run-button');
    if (direct && direct.offsetParent !== null) return direct;

    const textarea = findTextarea();
    const container = textarea
      ? (textarea.closest('ms-prompt-box, form, footer') || textarea.parentElement?.parentElement?.parentElement)
      : document;
    const buttons = Array.from((container || document).querySelectorAll('button')).filter(b => b.offsetParent !== null);

    return buttons.find(b => {
      const txt = (b.textContent || '').trim().toLowerCase();
      const aria = (b.getAttribute('aria-label') || '').toLowerCase();
      return txt.startsWith('run') || txt.startsWith('stop') || aria === 'run' || aria.includes('stop');
    }) || null;
  }

  function findMicButton() {
    const buttons = Array.from(document.querySelectorAll('button')).filter(b => b.offsetParent !== null);

    let btn = buttons.find(b => {
      const meta = [
        b.getAttribute('aria-label'),
        b.getAttribute('title'),
        b.getAttribute('mattooltip'),
        b.getAttribute('data-tooltip')
      ].filter(Boolean).join(' ').toLowerCase();
      return (
        meta.includes('speech to text') ||
        meta.includes('stop speech') ||
        meta.includes('stop recording') ||
        meta.includes('stop listening') ||
        meta.includes('dictat') ||
        meta.includes('voice input') ||
        meta.includes('microphone')
      );
    });
    if (btn) return btn;

    const textarea = findTextarea();
    const scope = textarea
      ? (textarea.closest('ms-prompt-box, form, footer') || textarea.parentElement?.parentElement?.parentElement)
      : document.body;
    if (scope) {
      const localBtns = Array.from(scope.querySelectorAll('button')).filter(b => b.offsetParent !== null);
      btn = localBtns.find(b => {
        const iconTxt = (b.textContent || '').trim().toLowerCase();
        return ['mic', 'mic_none', 'mic_off', 'graphic_eq', 'stop', 'stop_circle', 'keyboard_voice'].includes(iconTxt);
      });
      if (btn) return btn;

      const runBtn = findRunButton();
      if (runBtn) {
        const idx = localBtns.indexOf(runBtn);
        if (idx > 0) return localBtns[idx - 1];
      }
    }
    return null;
  }

  function getMicSnapshot(btn) {
    if (!btn) return null;
    const style = window.getComputedStyle(btn);
    const icon = btn.querySelector('mat-icon, span, svg');
    const iconColor = icon ? window.getComputedStyle(icon).color : style.color;
    return {
      aria: (btn.getAttribute('aria-label') || '').trim(),
      txt: (btn.textContent || '').trim(),
      color: style.color,
      iconColor
    };
  }

  function captureRestingMicSnapshot() {
    if (restingMicSnapshot || micKnownActive || state === 'LISTENING') return;
    const btn = findMicButton();
    if (btn) restingMicSnapshot = getMicSnapshot(btn);
  }

  function isMicActive(btn) {
    if (!btn) return micKnownActive;

    const meta = [
      btn.getAttribute('aria-label'),
      btn.getAttribute('title'),
      btn.getAttribute('mattooltip')
    ].filter(Boolean).join(' ').toLowerCase();
    const txt = (btn.textContent || '').trim().toLowerCase();
    const cls = (btn.className || '').toLowerCase();

    if (
      meta.includes('stop') ||
      meta.includes('listening') ||
      meta.includes('recording') ||
      meta.includes('turn off') ||
      btn.getAttribute('aria-pressed') === 'true' ||
      txt === 'stop' ||
      txt === 'stop_circle' ||
      txt === 'graphic_eq' ||
      cls.includes('recording') ||
      cls.includes('listening') ||
      cls.includes('active-mic') ||
      cls.includes('pulsing')
    ) {
      return true;
    }

    // Compare against resting state (detects icon swap or red/blue active tint)
    if (restingMicSnapshot) {
      const now = getMicSnapshot(btn);
      if (
        now.aria !== restingMicSnapshot.aria ||
        now.txt !== restingMicSnapshot.txt ||
        now.color !== restingMicSnapshot.color ||
        now.iconColor !== restingMicSnapshot.iconColor
      ) {
        return true;
      }
    }

    return micKnownActive;
  }

  function clickMicProgrammatically(micBtn) {
    if (!micBtn) return;
    programmaticMicClick = true;
    try {
      micBtn.click();
    } finally {
      setTimeout(() => { programmaticMicClick = false; }, 80);
    }
  }

  function setMicOff() {
    const micBtn = findMicButton();
    if (micBtn && (micKnownActive || isMicActive(micBtn))) {
      clickMicProgrammatically(micBtn);
      micKnownActive = false;
      return true;
    }
    micKnownActive = false;
    return false;
  }

  function isGenerating() {
    const runBtn = findRunButton();
    if (!runBtn) return false;
    const txt = (runBtn.textContent || '').trim().toLowerCase();
    const aria = (runBtn.getAttribute('aria-label') || '').toLowerCase();
    const cls = (runBtn.className || '').toLowerCase();
    return txt.includes('stop') || aria.includes('stop') || cls.includes('stoppable') || cls.includes('running');
  }

  function findModelTurns() {
    let turns = Array.from(document.querySelectorAll('ms-chat-turn')).filter(t => {
      return Boolean(
        t.querySelector('[data-turn-role="Model"], .chat-turn-container.model, .model-prompt-container') ||
        (t.getAttribute('data-turn-role') || '').toLowerCase() === 'model'
      );
    });
    if (turns.length > 0) return turns;

    turns = Array.from(document.querySelectorAll('[data-turn-role="Model"]'));
    if (turns.length > 0) return turns;

    return Array.from(document.querySelectorAll('.chat-turn-container.model, .model-prompt-container'));
  }

  function extractCleanResponse(turnEl) {
    if (!turnEl) return '';
    const clone = turnEl.cloneNode(true);

    const junkSelectors = [
      'ms-thought-chunk',
      '[class*="thought"]',
      'mat-expansion-panel',
      'ms-grounding-sources',
      'ms-search-entry-point',
      '[class*="grounding"]',
      '[class*="citation"]',
      '[class*="source-chip"]',
      '[class*="turn-footer"]',
      '[class*="actions-container"]',
      '[class*="turn-options"]',
      '[class*="role-label"]',
      '.author-label',
      'button',
      'mat-icon',
      '.material-symbols-outlined',
      'sup',
      'svg',
      'style',
      'script'
    ];
    clone.querySelectorAll(junkSelectors.join(',')).forEach(el => el.remove());

    if (settings.skipCodeBlocks) {
      clone.querySelectorAll('pre').forEach(pre => {
        const span = document.createElement('span');
        span.textContent = ' Code block on screen. ';
        pre.replaceWith(span);
      });
    }

    clone.querySelectorAll('br').forEach(br => br.replaceWith(document.createTextNode('\n')));
    clone.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, tr, blockquote').forEach(el => {
      el.appendChild(document.createTextNode('\n'));
    });

    let text = clone.textContent || '';
    text = text
      .replace(/\[\d+\]/g, '')
      .replace(/https?:\/\/\S+/g, 'a link')
      .replace(/[*_~`#]+/g, '')
      .replace(/\n{2,}/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .trim();

    return text;
  }

  function getTurnSignature(turnEl, text) {
    const turns = findModelTurns();
    const idx = turns.indexOf(turnEl);
    return `${idx}:${text.slice(0, 60)}:${text.length}`;
  }

  // ==================== TEXT-TO-SPEECH (CHUNKED) ====================
  function loadVoices() {
    availableVoices = window.speechSynthesis.getVoices() || [];
    populateVoiceSelect();
  }

  function pickVoice() {
    if (!availableVoices.length) availableVoices = window.speechSynthesis.getVoices() || [];
    if (settings.voiceName) {
      const exact = availableVoices.find(v => v.name === settings.voiceName);
      if (exact) return exact;
    }
    const preferred = [
      v => /natural/i.test(v.name) && /^en/i.test(v.lang),
      v => /google us english/i.test(v.name),
      v => /google uk english/i.test(v.name),
      v => /microsoft.*online/i.test(v.name) && /^en/i.test(v.lang),
      v => /^en-US/i.test(v.lang),
      v => /^en/i.test(v.lang)
    ];
    for (const check of preferred) {
      const found = availableVoices.find(check);
      if (found) return found;
    }
    return availableVoices[0] || null;
  }

  function chunkTextForSpeech(text) {
    const rawParts = text
      .split(/\n+/)
      .flatMap(line => line.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) || [line])
      .map(s => s.trim())
      .filter(Boolean);

    const chunks = [];
    let current = '';
    for (const part of rawParts) {
      if ((current + ' ' + part).trim().length <= 210) {
        current = (current + ' ' + part).trim();
      } else {
        if (current) chunks.push(current);
        if (part.length > 240) {
          const words = part.split(/\s+/);
          let buf = '';
          for (const w of words) {
            if ((buf + ' ' + w).trim().length > 190) {
              if (buf) chunks.push(buf);
              buf = w;
            } else {
              buf = (buf + ' ' + w).trim();
            }
          }
          current = buf;
        } else {
          current = part;
        }
      }
    }
    if (current) chunks.push(current);
    return chunks;
  }

  function stopSpeaking(manual = true) {
    ttsCancelledManually = manual;
    ttsQueue = [];
    ttsActive = false;
    try {
      window.speechSynthesis.cancel();
    } catch {}
    if (state === 'SPEAKING') {
      state = 'IDLE';
      updateStatusUI();
    }
  }

  function stopAll() {
    stopSpeaking(true);
    setMicOff();
    hasSpokenNewText = false;
    if (state === 'LISTENING') {
      state = 'IDLE';
    }
    updateStatusUI('Stopped');
    setTimeout(() => {
      if (state === 'IDLE') updateStatusUI();
    }, 900);
  }

  function speakText(text) {
    if (!text) return;
    stopSpeaking(false);
    lastSpokenText = text;
    ttsCancelledManually = false;
    ttsQueue = chunkTextForSpeech(text);
    if (!ttsQueue.length) return;

    ttsActive = true;
    state = 'SPEAKING';
    updateStatusUI();
    speakNextChunk();
  }

  function speakNextChunk() {
    if (!ttsActive || ttsCancelledManually) return;
    if (ttsQueue.length === 0) {
      ttsActive = false;
      state = 'IDLE';
      updateStatusUI();
      onSpeechFinishedNaturally();
      return;
    }

    const chunk = ttsQueue.shift();
    const utter = new SpeechSynthesisUtterance(chunk);
    const voice = pickVoice();
    if (voice) utter.voice = voice;
    utter.rate = settings.rate;

    utter.onend = () => {
      if (ttsActive && !ttsCancelledManually) speakNextChunk();
    };
    utter.onerror = (e) => {
      if (e.error !== 'interrupted' && e.error !== 'canceled') speakNextChunk();
    };

    window.speechSynthesis.speak(utter);
  }

  function onSpeechFinishedNaturally() {
    if (!settings.voiceMode || !settings.autoMic) return;
    setTimeout(() => {
      if (!settings.voiceMode || state !== 'IDLE' || isGenerating()) return;
      startListeningLoop();
    }, 450);
  }

  // ==================== MIC & AUTO-SEND LOOP ====================
  function startListeningLoop() {
    const micBtn = findMicButton();
    const ta = findTextarea();
    if (!micBtn || !ta) {
      updateStatusUI('Mic button not found');
      return;
    }

    captureRestingMicSnapshot();
    listeningBaseline = (ta.value || '').trim();
    lastTextValue = ta.value || '';
    lastTextChangeTime = Date.now();
    hasSpokenNewText = false;

    if (!isMicActive(micBtn)) {
      clickMicProgrammatically(micBtn);
      micKnownActive = true;
    }

    state = 'LISTENING';
    updateStatusUI();
  }

  function toggleMicAction() {
    if (state === 'SPEAKING') {
      stopSpeaking(true);
      startListeningLoop();
      return;
    }
    const micBtn = findMicButton();
    if (state === 'LISTENING' || micKnownActive || isMicActive(micBtn)) {
      setMicOff();
      hasSpokenNewText = false;
      state = 'IDLE';
      updateStatusUI();
    } else {
      startListeningLoop();
    }
  }

  function triggerSend() {
    const turnedOffMic = setMicOff();

    state = 'IDLE';
    hasSpokenNewText = false;
    updateStatusUI('Sending...');

    setTimeout(() => {
      const ta = findTextarea();
      if (!ta || !ta.value.trim()) {
        updateStatusUI();
        return;
      }

      const runBtn = findRunButton();
      const canClickRun = runBtn && !runBtn.disabled && runBtn.getAttribute('aria-disabled') !== 'true';
      if (canClickRun) {
        runBtn.click();
      } else {
        ta.focus();
        ta.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          ctrlKey: true,
          bubbles: true,
          cancelable: true
        }));
      }
    }, turnedOffMic ? 450 : 100);
  }

  // ==================== MAIN POLLING LOOP ====================
  function markExistingTurnsAsRead() {
    const turns = findModelTurns();
    if (turns.length > 0) {
      const last = turns[turns.length - 1];
      const txt = extractCleanResponse(last);
      lastSpokenSignature = getTurnSignature(last, txt);
      if (txt) lastSpokenText = txt;
    }
  }

  function tick() {
    captureRestingMicSnapshot();
    const genNow = isGenerating();

    if (genNow && !wasGenerating) {
      wasGenerating = true;
      micKnownActive = false;
      clearTimeout(generationEndTimer);
      stopSpeaking(false);
      hasSpokenNewText = false;
      state = 'GENERATING';
      updateStatusUI();
    }

    if (!genNow && wasGenerating) {
      wasGenerating = false;
      clearTimeout(generationEndTimer);
      generationEndTimer = setTimeout(() => {
        if (isGenerating()) return;
        const turns = findModelTurns();
        if (turns.length > 0) {
          const lastTurn = turns[turns.length - 1];
          const cleanText = extractCleanResponse(lastTurn);
          const sig = getTurnSignature(lastTurn, cleanText);

          if (cleanText && sig !== lastSpokenSignature) {
            lastSpokenSignature = sig;
            if (settings.voiceMode && settings.autoRead) {
              speakText(cleanText);
              return;
            } else {
              lastSpokenText = cleanText;
            }
          }
        }
        state = 'IDLE';
        updateStatusUI();
      }, 850);
    }

    if (settings.voiceMode && !genNow && state !== 'SPEAKING') {
      const micBtn = findMicButton();
      const micOn = isMicActive(micBtn);
      const ta = findTextarea();

      if (micOn && state === 'IDLE') {
        listeningBaseline = ta ? (ta.value || '').trim() : '';
        lastTextValue = ta ? (ta.value || '') : '';
        lastTextChangeTime = Date.now();
        hasSpokenNewText = false;
        state = 'LISTENING';
        updateStatusUI();
      }

      if (state === 'LISTENING' && ta) {
        const currentVal = ta.value || '';
        const trimmed = currentVal.trim();

        if (currentVal !== lastTextValue) {
          lastTextValue = currentVal;
          lastTextChangeTime = Date.now();
          if (trimmed.length > 0 && trimmed !== listeningBaseline) {
            hasSpokenNewText = true;
          }
        }

        if (!micOn && !hasSpokenNewText && Date.now() - lastTextChangeTime > 1500) {
          state = 'IDLE';
          updateStatusUI();
        } else if (settings.autoSend && hasSpokenNewText && Date.now() > manualTypingUntil) {
          const elapsed = (Date.now() - lastTextChangeTime) / 1000;
          const remaining = Math.max(0, settings.silenceSec - elapsed);
          if (remaining <= 0) {
            triggerSend();
          } else {
            updateStatusUI(`Sending in ${remaining.toFixed(1)}s...`);
          }
        } else {
          updateStatusUI();
        }
      }
    }
  }

  // ==================== FLOATING UI ====================
  let uiDot, uiStatus, uiToggleBtn, uiMicBtn, uiStopBtn, uiVoiceSelect, uiDiag;

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className') node.className = v;
      else if (k === 'textContent') node.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else node.setAttribute(k, v);
    }
    for (const c of children) {
      if (typeof c === 'string') node.appendChild(document.createTextNode(c));
      else if (c) node.appendChild(c);
    }
    return node;
  }

  function buildUI() {
    if (document.getElementById('ais-voice-panel')) return;

    uiDot = el('span', { className: 'ais-v-dot' });
    uiStatus = el('span', { id: 'ais-voice-status', textContent: 'Voice Ready' });

    uiToggleBtn = el('button', {
      className: 'ais-v-btn',
      title: 'Toggle Voice Chat Mode',
      textContent: settings.voiceMode ? 'ON' : 'OFF',
      onClick: () => {
        settings.voiceMode = !settings.voiceMode;
        saveSettings();
        if (!settings.voiceMode) stopAll();
        updateStatusUI();
      }
    });

    uiMicBtn = el('button', {
      className: 'ais-v-btn',
      title: 'Start / Stop Talking (also interrupts AI)',
      textContent: '🎤',
      onClick: toggleMicAction
    });

    const replayBtn = el('button', {
      className: 'ais-v-btn',
      title: 'Read Latest Reply',
      textContent: '🔊',
      onClick: () => {
        const turns = findModelTurns();
        const latest = turns.length ? extractCleanResponse(turns[turns.length - 1]) : lastSpokenText;
        if (latest) speakText(latest);
        else updateStatusUI('No reply found');
      }
    });

    uiStopBtn = el('button', {
      className: 'ais-v-btn danger',
      title: 'Stop Speaking / Stop Mic & Cancel Auto-Send',
      textContent: '⏹',
      onClick: stopAll
    });

    const settingsBody = el('div', { id: 'ais-voice-settings' });
    const gearBtn = el('button', {
      className: 'ais-v-btn',
      title: 'Settings',
      textContent: '⚙',
      onClick: () => settingsBody.classList.toggle('open')
    });

    const header = el('div', { id: 'ais-voice-header' }, [
      uiDot, uiStatus, uiToggleBtn, uiMicBtn, replayBtn, uiStopBtn, gearBtn
    ]);

    function makeCheckbox(labelText, key) {
      const cb = el('input', { type: 'checkbox' });
      cb.checked = !!settings[key];
      cb.addEventListener('change', () => {
        settings[key] = cb.checked;
        saveSettings();
      });
      return el('div', { className: 'ais-v-row' }, [
        el('label', {}, [cb, labelText])
      ]);
    }

    uiVoiceSelect = el('select', { className: 'ais-v-select' });
    uiVoiceSelect.addEventListener('change', () => {
      settings.voiceName = uiVoiceSelect.value;
      saveSettings();
    });

    const rateVal = el('span', { textContent: `${settings.rate.toFixed(1)}x` });
    const rateSlider = el('input', {
      type: 'range', className: 'ais-v-range', min: '0.7', max: '2.0', step: '0.1', value: String(settings.rate)
    });
    rateSlider.addEventListener('input', () => {
      settings.rate = parseFloat(rateSlider.value);
      rateVal.textContent = `${settings.rate.toFixed(1)}x`;
      saveSettings();
    });

    const silVal = el('span', { textContent: `${settings.silenceSec.toFixed(1)}s` });
    const silSlider = el('input', {
      type: 'range', className: 'ais-v-range', min: '1.5', max: '6.0', step: '0.5', value: String(settings.silenceSec)
    });
    silSlider.addEventListener('input', () => {
      settings.silenceSec = parseFloat(silSlider.value);
      silVal.textContent = `${settings.silenceSec.toFixed(1)}s`;
      saveSettings();
    });

    uiDiag = el('div', { id: 'ais-v-diag' });
    const diagBtn = el('button', {
      className: 'ais-v-btn',
      textContent: 'Check Page Hooks',
      onClick: () => {
        const ta = findTextarea();
        const run = findRunButton();
        const mic = findMicButton();
        const turns = findModelTurns();
        const sample = turns.length ? extractCleanResponse(turns[turns.length - 1]).slice(0, 70) : '(none)';
        uiDiag.style.display = 'block';
        uiDiag.textContent =
          `Prompt: ${ta ? 'OK' : 'NOT FOUND'}\n` +
          `Run: ${run ? 'OK (' + (run.textContent || '').trim().slice(0, 12) + ')' : 'NOT FOUND'}\n` +
          `Mic: ${mic ? 'OK' : 'NOT FOUND'} | Active: ${isMicActive(mic)} (tracked: ${micKnownActive})\n` +
          `Turns: ${turns.length} | Latest: ${sample}...`;
      }
    });

    settingsBody.append(
      makeCheckbox('Auto-Read AI replies', 'autoRead'),
      makeCheckbox('Auto-Mic after speaking', 'autoMic'),
      makeCheckbox('Auto-Send after silence', 'autoSend'),
      makeCheckbox('Skip code blocks', 'skipCodeBlocks'),
      makeCheckbox('Press Esc to stop speaking/mic', 'escToStop'),
      el('div', { className: 'ais-v-row' }, [el('span', { textContent: 'Voice:' })]),
      uiVoiceSelect,
      el('div', { className: 'ais-v-row' }, [el('span', { textContent: 'Speed:' }), rateSlider, rateVal]),
      el('div', { className: 'ais-v-row' }, [el('span', { textContent: 'Send pause:' }), silSlider, silVal]),
      el('div', { className: 'ais-v-row' }, [diagBtn]),
      uiDiag
    );

    const panel = el('div', { id: 'ais-voice-panel' }, [header, settingsBody]);

    if (settings.panelX !== null && settings.panelY !== null) {
      panel.style.left = `${settings.panelX}px`;
      panel.style.top = `${settings.panelY}px`;
      panel.style.right = 'auto';
    }

    let dragging = false, offX = 0, offY = 0;
    header.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      dragging = true;
      const rect = panel.getBoundingClientRect();
      offX = e.clientX - rect.left;
      offY = e.clientY - rect.top;
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const x = Math.max(4, Math.min(window.innerWidth - 100, e.clientX - offX));
      const y = Math.max(4, Math.min(window.innerHeight - 40, e.clientY - offY));
      panel.style.left = `${x}px`;
      panel.style.top = `${y}px`;
      panel.style.right = 'auto';
      settings.panelX = x;
      settings.panelY = y;
    });
    window.addEventListener('mouseup', () => {
      if (dragging) {
        dragging = false;
        saveSettings();
      }
    });

    document.body.appendChild(panel);
    populateVoiceSelect();
    updateStatusUI();
  }

  function populateVoiceSelect() {
    if (!uiVoiceSelect) return;
    while (uiVoiceSelect.firstChild) uiVoiceSelect.removeChild(uiVoiceSelect.firstChild);

    uiVoiceSelect.appendChild(el('option', { value: '', textContent: 'Auto (Best English)' }));

    const sorted = [...availableVoices].sort((a, b) => {
      const aEn = /^en/i.test(a.lang) ? 0 : 1;
      const bEn = /^en/i.test(b.lang) ? 0 : 1;
      if (aEn !== bEn) return aEn - bEn;
      return a.name.localeCompare(b.name);
    });

    for (const v of sorted) {
      const opt = el('option', { value: v.name, textContent: `${v.name} (${v.lang})` });
      if (v.name === settings.voiceName) opt.selected = true;
      uiVoiceSelect.appendChild(opt);
    }
  }

  function updateStatusUI(customLabel = null) {
    if (!uiDot || !uiStatus || !uiToggleBtn || !uiMicBtn) return;

    uiToggleBtn.textContent = settings.voiceMode ? 'ON' : 'OFF';
    uiToggleBtn.className = settings.voiceMode ? 'ais-v-btn primary-on' : 'ais-v-btn';
    uiMicBtn.className = state === 'LISTENING' ? 'ais-v-btn listening-on' : 'ais-v-btn';

    uiDot.className = 'ais-v-dot';
    if (!settings.voiceMode) {
      uiStatus.textContent = customLabel || 'Voice Off';
      return;
    }

    if (state === 'SPEAKING') {
      uiDot.classList.add('speaking');
      uiStatus.textContent = customLabel || 'Speaking...';
    } else if (state === 'LISTENING') {
      uiDot.classList.add('listening');
      uiStatus.textContent = customLabel || 'Listening...';
    } else if (state === 'GENERATING') {
      uiDot.classList.add('generating');
      uiStatus.textContent = customLabel || 'AI Thinking...';
    } else {
      uiDot.classList.add('on');
      uiStatus.textContent = customLabel || 'Voice Ready';
    }
  }

  // ==================== KEYBOARD & MANUAL CLICK HOOKS ====================
  window.addEventListener('keydown', (e) => {
    if (settings.escToStop && e.key === 'Escape' && (state === 'SPEAKING' || state === 'LISTENING')) {
      stopAll();
      return;
    }
    if (e.target && e.target.tagName === 'TEXTAREA' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      manualTypingUntil = Date.now() + 8000;
      if (state === 'SPEAKING') stopSpeaking(true);
    }
  }, true);

  // Sync our mic tracker if the user clicks AI Studio's native mic button manually
  document.addEventListener('click', (e) => {
    if (programmaticMicClick) return;
    const micBtn = findMicButton();
    if (micBtn && (e.target === micBtn || micBtn.contains(e.target))) {
      if (state === 'SPEAKING') stopSpeaking(true);
      micKnownActive = !micKnownActive;
    }
  }, true);

  // ==================== INIT ====================
  function init() {
    buildUI();
    loadVoices();
    if ('onvoiceschanged' in window.speechSynthesis) {
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }

    setTimeout(() => {
      captureRestingMicSnapshot();
      markExistingTurnsAsRead();
    }, 1500);

    let lastUrl = location.href;
    setInterval(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        stopSpeaking(false);
        micKnownActive = false;
        restingMicSnapshot = null;
        state = 'IDLE';
        setTimeout(() => {
          captureRestingMicSnapshot();
          markExistingTurnsAsRead();
        }, 1200);
      }
      if (!document.getElementById('ais-voice-panel')) buildUI();
      tick();
    }, 250);
  }

  init();
})();