// ==UserScript==
// @name         AI Studio Disable Idle Frost Animation
// @namespace    https://aistudio.google.com/
// @version      1.0.0
// @description  Disables the Google AI Studio idle frost / frozen diorama inactivity animation over the prompt box.
// @match        https://aistudio.google.com/*
// @grant        unsafeWindow
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  // -------------------- Layer 1: Spoof prefers-reduced-motion --------------------
  // Google decorative/easter-egg animations check prefers-reduced-motion before starting.
  try {
    const origMatchMedia = pageWin.matchMedia.bind(pageWin);
    pageWin.matchMedia = function (query) {
      const mql = origMatchMedia(query);
      if (typeof query === 'string' && /prefers-reduced-motion/i.test(query)) {
        const wantsReduce = /\breduce\b/i.test(query);
        const wantsNoPref = /\bno-preference\b/i.test(query);
        if (wantsReduce || wantsNoPref) {
          const spoofed = wantsReduce;
          return new Proxy(mql, {
            get(target, prop) {
              if (prop === 'matches') return spoofed;
              const val = Reflect.get(target, prop);
              return typeof val === 'function' ? val.bind(target) : val;
            },
          });
        }
      }
      return mql;
    };
  } catch (e) {
    console.warn('[AI Studio No-Idle-FX] matchMedia hook failed:', e);
  }

  // -------------------- Layer 2: CSS Kill-Switch --------------------
  const css = `
    .ais-kill-idle-fx {
      display: none !important;
      visibility: hidden !important;
      opacity: 0 !important;
      pointer-events: none !important;
      animation: none !important;
    }

    /* Hide any frost/winter/ice/diorama/idle-overlay elements if Google names them */
    [class*="frost" i],
    [class*="diorama" i],
    [class*="ice-overlay" i],
    [class*="ice-rink" i],
    [class*="snow-overlay" i],
    [class*="winter-egg" i],
    [class*="idle-anim" i],
    [class*="idle-overlay" i],
    [class*="screensaver" i] {
      display: none !important;
      visibility: hidden !important;
      opacity: 0 !important;
      pointer-events: none !important;
    }
  `;

  if (typeof GM_addStyle === 'function') {
    GM_addStyle(css);
  } else {
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = css;
      document.head.appendChild(style);
    });
  }

  // -------------------- Layer 3: Silent Inactivity Timer Reset --------------------
  function startIdleKeepAlive() {
    setInterval(() => {
      if (document.hidden) return;
      try {
        const moveOpts = { bubbles: false, cancelable: false };
        pageWin.dispatchEvent(new MouseEvent('mousemove', moveOpts));
        document.dispatchEvent(new MouseEvent('mousemove', moveOpts));
        if (typeof PointerEvent === 'function') {
          pageWin.dispatchEvent(new PointerEvent('pointermove', moveOpts));
          document.dispatchEvent(new PointerEvent('pointermove', moveOpts));
        }
      } catch {
        // ignore
      }
    }, 20000);
  }

  // -------------------- Layer 4: Prompt Box Overlay Shield --------------------
  function findPromptBoxContainer() {
    const textarea = document.querySelector(
      'textarea[placeholder*="prompt" i], textarea[aria-label*="prompt" i], ms-prompt-box textarea, footer textarea'
    );
    if (!textarea) return null;

    // Walk up to the rounded prompt box wrapper
    let cur = textarea.parentElement;
    let best = cur;
    for (let i = 0; i < 8 && cur && cur !== document.body; i++) {
      const rect = cur.getBoundingClientRect();
      if (rect.width >= 350 && rect.height >= 60 && rect.height <= 320) {
        best = cur;
        const style = getComputedStyle(cur);
        if (parseFloat(style.borderRadius) >= 12 || cur.tagName.startsWith('MS-')) {
          return cur;
        }
      }
      cur = cur.parentElement;
    }
    return best;
  }

  function scrubPromptBoxOverlays() {
    const box = findPromptBoxContainer();
    if (!box) return;

    const boxRect = box.getBoundingClientRect();
    if (boxRect.width < 100 || boxRect.height < 40) return;

    // 1. Hide any large <canvas> inside the prompt box (frost / diorama renderer)
    const canvases = box.querySelectorAll('canvas');
    for (const c of canvases) {
      if (c.classList.contains('ais-kill-idle-fx')) continue;
      const r = c.getBoundingClientRect();
      const coversBox =
        r.width >= boxRect.width * 0.45 ||
        r.height >= boxRect.height * 0.45 ||
        c.width >= 200;
      if (coversBox) {
        c.classList.add('ais-kill-idle-fx');
      }
    }

    // 2. Hide any non-interactive absolute/fixed overlay covering the prompt box
    const children = box.querySelectorAll('*');
    for (const el of children) {
      if (el.classList.contains('ais-kill-idle-fx')) continue;
      // Never touch real interactive controls or anything containing them
      if (
        el.matches('textarea, input, button, [contenteditable]') ||
        el.querySelector('textarea, input, button, [contenteditable]')
      ) {
        continue;
      }

      const style = getComputedStyle(el);
      if (style.position !== 'absolute' && style.position !== 'fixed') continue;

      const r = el.getBoundingClientRect();
      const isFullOverlay =
        r.width >= boxRect.width * 0.65 && r.height >= boxRect.height * 0.65;

      if (!isFullOverlay) continue;

      const hasVisualFx =
        el.tagName === 'CANVAS' ||
        el.tagName === 'SVG' ||
        el.tagName === 'VIDEO' ||
        el.tagName === 'IMG' ||
        !!el.querySelector('canvas, svg, video, img') ||
        (style.backdropFilter && style.backdropFilter !== 'none') ||
        (style.backgroundImage && style.backgroundImage !== 'none');

      if (hasVisualFx) {
        el.classList.add('ais-kill-idle-fx');
      }
    }
  }

  function initDomShield() {
    startIdleKeepAlive();

    let timer = null;
    const scheduleScrub = () => {
      clearTimeout(timer);
      timer = setTimeout(scrubPromptBoxOverlays, 200);
    };

    const observer = new MutationObserver(scheduleScrub);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    scrubPromptBoxOverlays();
    setTimeout(scrubPromptBoxOverlays, 1500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDomShield);
  } else {
    initDomShield();
  }

  // -------------------- Debug Helper (just in case) --------------------
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Scan & Hide Idle Overlays Now', () => {
      scrubPromptBoxOverlays();
    });
  }
})();