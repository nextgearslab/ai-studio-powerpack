// ==UserScript==
// @name         AI Studio Real Sidebar Links
// @namespace    https://aistudio.google.com/
// @version      1.0.0
// @description  Turns Google AI Studio's non-link sidebar buttons (Playground, Images, Video, Apps, etc.) into real links so right-click "Open in new tab/window", middle-click, and Ctrl+click work.
// @match        https://aistudio.google.com/*
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const LEARNED_ROUTES_KEY = 'aistudio_real_links_routes_v1';
  const CONFIG_SAVE_KEY = 'aistudio_config_save_v1'; // Reads saved model from AI Studio Config Save if installed

  // Default known AI Studio sidebar routes (normalized lowercase labels)
  const DEFAULT_ROUTES = {
    'playground': '/prompts/new_chat',
    'images': '/generate-image',
    'video': '/generate-video',
    'audio': '/generate-speech',
    'decisions': '/decisions',
    'history': '/library',
    'new app': '/apps',
    'my apps': '/apps',
    'gallery': '/apps?source=showcase',
    'dashboard': '/usage',
    'documentation': '/docs',
    'api keys': '/api-keys',
  };

  // Labels we should ignore (section headers or non-navigation toggles)
  const IGNORED_LABELS = new Set([
    'explore',
    'build',
    'manage',
    'collapse',
    'expand',
    'menu',
    'search',
    'notifications',
  ]);

  let lastClickedSidebarItem = null; // { label, ts }
  let scanTimer = null;

  // -------------------- Storage Helpers --------------------

  function getLearnedRoutes() {
    try {
      const raw = localStorage.getItem(LEARNED_ROUTES_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function saveLearnedRoute(label, pathWithQuery) {
    if (!label || !pathWithQuery) return;
    try {
      const routes = getLearnedRoutes();
      if (routes[label] !== pathWithQuery) {
        routes[label] = pathWithQuery;
        localStorage.setItem(LEARNED_ROUTES_KEY, JSON.stringify(routes));
      }
    } catch {
      // ignore storage errors
    }
  }

  function getSavedPlaygroundModel() {
    try {
      const raw = localStorage.getItem(CONFIG_SAVE_KEY);
      if (!raw) return null;
      const cfg = JSON.parse(raw);
      return cfg && cfg.enabled !== false && cfg.model ? cfg.model : null;
    } catch {
      return null;
    }
  }

  function normalizeLabel(raw) {
    if (!raw) return '';
    return raw
      .replace(/^\+\s*/, '') // "+ New app" -> "New app"
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function resolveHrefForLabel(label) {
    const learned = getLearnedRoutes();

    // Special handling for Playground: attach saved model if AI Studio Config Save has one
    if (label === 'playground') {
      const base = learned[label] || DEFAULT_ROUTES[label] || '/prompts/new_chat';
      const savedModel = getSavedPlaygroundModel();
      if (savedModel) {
        try {
          const url = new URL(base, location.origin);
          url.searchParams.set('model', savedModel);
          return url.pathname + url.search;
        } catch {
          return `/prompts/new_chat?model=${encodeURIComponent(savedModel)}`;
        }
      }
      return base;
    }

    return learned[label] || DEFAULT_ROUTES[label] || null;
  }

  // -------------------- Extract Clean Text (Ignore Material Icons) --------------------

  function getCleanItemLabel(el) {
    const parts = [];

    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        const t = node.textContent.trim();
        if (t) parts.push(t);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;

      const tag = node.tagName;
      if (tag === 'MAT-ICON' || tag === 'SVG' || tag === 'STYLE' || tag === 'SCRIPT') return;
      if (node.classList.contains('ais-real-link-overlay')) return;

      const cls = typeof node.className === 'string' ? node.className : '';
      if (
        cls.includes('material-symbols') ||
        cls.includes('material-icons') ||
        cls.includes('mat-mdc-button-ripple') ||
        cls.includes('mdc-button__ripple')
      ) {
        return;
      }

      for (const child of node.childNodes) {
        walk(child);
      }
    }

    walk(el);

    let text = parts.join(' ').trim();
    if (!text) {
      text =
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.getAttribute('mattooltip') ||
        '';
    }
    return normalizeLabel(text);
  }

  // -------------------- Locate Left Sidebar --------------------

  function findLeftSidebar() {
    const candidates = document.querySelectorAll('nav, aside, ms-navbar, mat-sidenav, [role="navigation"]');
    for (const el of candidates) {
      const rect = el.getBoundingClientRect();
      if (rect.left < 50 && rect.width >= 48 && rect.width <= 340 && rect.height > 200) {
        const txt = (el.textContent || '').toLowerCase();
        if (txt.includes('playground') || txt.includes('history')) {
          return el;
        }
      }
    }

    // Fallback: locate via "Playground" text node and walk up
    const all = document.querySelectorAll('span, div, a, button');
    for (const el of all) {
      if (el.children.length === 0 && el.textContent.trim() === 'Playground') {
        let cur = el.parentElement;
        for (let i = 0; i < 10 && cur; i++) {
          const rect = cur.getBoundingClientRect();
          const txt = (cur.textContent || '').toLowerCase();
          if (
            rect.left < 50 &&
            rect.width >= 48 &&
            rect.width <= 340 &&
            rect.height > 250 &&
            txt.includes('history')
          ) {
            return cur;
          }
          cur = cur.parentElement;
        }
      }
    }

    return null;
  }

  // -------------------- Inject Real <a> Overlay --------------------

  function isAlreadyNativeLink(el) {
    if (el.tagName === 'A' && el.hasAttribute('href')) return true;
    if (el.closest('a[href]')) return true;
    if (el.querySelector('a[href]:not(.ais-real-link-overlay)')) return true;
    return false;
  }

  function patchNavItem(el, label, href) {
    if (!el || !href || isAlreadyNativeLink(el)) return;

    let overlay = el.querySelector(':scope > a.ais-real-link-overlay');
    if (overlay) {
      if (overlay.getAttribute('href') !== href) {
        overlay.setAttribute('href', href);
      }
      return;
    }

    // Ensure the host item is positioned so the <a> overlay covers it cleanly
    const computedPos = getComputedStyle(el).position;
    if (computedPos === 'static') {
      el.style.position = 'relative';
    }

    overlay = document.createElement('a');
    overlay.className = 'ais-real-link-overlay';
    overlay.href = href;
    overlay.dataset.aisLabel = label;
    overlay.setAttribute('aria-label', el.getAttribute('aria-label') || label);
    overlay.tabIndex = -1; // Avoid duplicate keyboard tab stops

    Object.assign(overlay.style, {
      position: 'absolute',
      inset: '0',
      display: 'block',
      zIndex: '5',
      background: 'transparent',
      textDecoration: 'none',
      cursor: 'pointer',
      pointerEvents: 'auto',
      borderRadius: 'inherit',
    });

    // Middle-click / right-click / modifier-click: let the browser handle the real <a>
    // and stop propagation so Angular doesn't also trigger a click in the current tab
    overlay.addEventListener('mousedown', (e) => {
      if (e.button === 1 || e.button === 2 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
        e.stopPropagation();
      }
    });

    overlay.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.stopPropagation();
      }
    });

    overlay.addEventListener('click', (e) => {
      // Ctrl+Click, Cmd+Click, Shift+Click, Middle-Click -> native new tab/window!
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
        e.stopPropagation();
        return;
      }

      // Normal left-click -> prevent hard reload and let Angular's SPA click handler run
      e.preventDefault();
      lastClickedSidebarItem = { label, ts: Date.now() };
    });

    el.appendChild(overlay);
  }

  function scanSidebar() {
    const sidebar = findLeftSidebar();
    if (!sidebar) return;

    const candidates = sidebar.querySelectorAll(
      'button, [role="button"], [role="menuitem"], [role="link"], a:not([href]), li'
    );

    const seen = new Set();

    for (const el of candidates) {
      if (seen.has(el)) continue;
      if (el.classList.contains('ais-real-link-overlay')) continue;
      if (isAlreadyNativeLink(el)) continue;

      const rect = el.getBoundingClientRect();
      // Filter to actual sidebar row items
      if (rect.height < 24 || rect.height > 64 || rect.width < 32) continue;

      const label = getCleanItemLabel(el);
      if (!label || IGNORED_LABELS.has(label) || label.length > 40) continue;

      // Avoid patching a wrapper if a more specific child button has the same label
      const childInteractive = el.querySelector('button, [role="button"], a[href]');
      if (childInteractive && childInteractive !== el) continue;

      seen.add(el);

      // Check if Angular left a routerlink attribute on it
      const attrRoute =
        el.getAttribute('routerlink') ||
        el.getAttribute('ng-reflect-router-link') ||
        null;

      let href = resolveHrefForLabel(label);
      if (!href && attrRoute && attrRoute.startsWith('/')) {
        href = attrRoute;
      }

      if (href) {
        patchNavItem(el, label, href);
      } else {
        // Not yet known (e.g. "2026 Passport" or new items): attach a one-time click tracker
        // so the first time you click it, we learn its real URL and turn it into a link!
        if (!el.dataset.aisLearnBound) {
          el.dataset.aisLearnBound = '1';
          el.addEventListener(
            'click',
            () => {
              lastClickedSidebarItem = { label, ts: Date.now() };
            },
            true
          );
        }
      }
    }
  }

  function scheduleScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scanSidebar, 250);
  }

  // -------------------- Auto-Learn Exact Routes on SPA Navigation --------------------

  function onUrlChanged() {
    if (lastClickedSidebarItem && Date.now() - lastClickedSidebarItem.ts < 2500) {
      const { label } = lastClickedSidebarItem;
      lastClickedSidebarItem = null;

      // Don't overwrite Playground with a specific saved prompt ID; keep clean new_chat
      let learnedPath = location.pathname + location.search;
      if (label === 'playground') {
        learnedPath = '/prompts/new_chat';
      }

      saveLearnedRoute(label, learnedPath);
      scheduleScan();
    } else {
      // Refresh Playground href in case saved model changed
      scheduleScan();
    }
  }

  (function hookHistory() {
    const origPush = history.pushState;
    const origReplace = history.replaceState;

    history.pushState = function () {
      const res = origPush.apply(this, arguments);
      onUrlChanged();
      return res;
    };

    history.replaceState = function () {
      const res = origReplace.apply(this, arguments);
      onUrlChanged();
      return res;
    };

    window.addEventListener('popstate', onUrlChanged);
    window.addEventListener('storage', (e) => {
      if (e.key === CONFIG_SAVE_KEY || e.key === LEARNED_ROUTES_KEY) {
        scheduleScan();
      }
    });
  })();

  // -------------------- Observer & Periodic Refresh --------------------

  const observer = new MutationObserver(() => {
    scheduleScan();
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
  });

  // Initial scans while Angular finishes booting
  scanSidebar();
  setTimeout(scanSidebar, 800);
  setTimeout(scanSidebar, 2000);

  // -------------------- Tampermonkey Menu Commands --------------------

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('View Sidebar Link Mappings', () => {
      const merged = { ...DEFAULT_ROUTES, ...getLearnedRoutes() };
      merged.playground = resolveHrefForLabel('playground');
      alert(JSON.stringify(merged, null, 2));
    });

    GM_registerMenuCommand('Reset Learned Sidebar Routes', () => {
      localStorage.removeItem(LEARNED_ROUTES_KEY);
      document.querySelectorAll('a.ais-real-link-overlay').forEach((a) => a.remove());
      scanSidebar();
      alert('Learned sidebar routes reset to defaults.');
    });
  }
})();