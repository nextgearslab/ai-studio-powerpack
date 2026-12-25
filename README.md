# AI Studio Powerpack

[![CI](https://github.com/nextgearslab/ai-studio-powerpack/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nextgearslab/ai-studio-powerpack/actions/workflows/ci.yml)
[![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](public/manifest.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e)](LICENSE)
[![Privacy: Local-Only](https://img.shields.io/badge/Privacy-100%25%20Local--Only-10b981)](#privacy--security)

A modular, local-only Manifest V3 Chrome Extension that upgrades Google AI Studio with persistent run settings, draft recovery, native sidebar links, live daily quota & token tracking, one-click chat handoff, on-demand speech playback, and hands-free voice chat. Every feature is an isolated plugin you can toggle live without reloading the page.

<p align="center">
  <img src="docs/screenshots/usage-meter-dashboard.png" alt="AI Studio Powerpack — Live Usage Meter Dashboard" width="900" />
</p>

---

## Modular Plugins (10 Built-In)

| Plugin | Default | What it does |
| :--- | :---: | :--- |
| **Config Save** (`config-save`) | **ON** | Auto-saves and restores your preferred model, thinking level, and tool toggles on new chats, with zero-flash `document_start` model redirect. |
| **Draft Guard** (`draft-guard`) | **ON** | Saves unsent prompt drafts per chat and optionally carries your latest draft into new Playground tabs with Angular-safe restoration. |
| **Real Sidebar Links** (`real-links`) | **ON** | Turns AI Studio sidebar items into native `<a>` link overlays for middle-click, `Ctrl`/`Cmd`+click, and right-click, while self-learning new routes. |
| **No Idle FX** (`no-idle-fx`) | **ON** | Disables seasonal frost, diorama, and idle prompt-box animations via `prefers-reduced-motion` spoofing, silent keep-alive, CSS kill-switch, and DOM shield. |
| **Wide Chat** (`wide-chat`) | **ON** | Expands AI Studio's chat column and prompt box horizontally without browser zoom (`Chat Column Width`, `Match Prompt Box`, `Text Scale`). |
| **Stale Tab Guard** (`stale-tab-guard`) | **ON** | Cross-tab revision watermark, hard-blocking stale-tab overwrite shield, Read-Only Peek mode, `main-world` network write firewall, and live duplicate-tab caution banner. |
| **Handoff Workflow** (`handoff-workflow`) | **ON** | Generates a structured Full-Chat Memory Transfer brief (`Universal`, `Coding / Repo`, or `Custom`), recovers mid-run from daily/rate limits via fallback model picker, waits for chat autosave, injects the brief into a new chat, tracks chat lineage with pill quick-jump and visual map, and optionally prefixes the source title (`[TRANSFERRED] `). |
| **Usage Meter** (`usage-meter`) | **ON** | Live per-turn token tracker with draggable HUD pill, Midnight Pacific reset countdown, 5-tab analytics dashboard, learned weekday/weekend daily caps, lockout detection, first-class `canceled` turn tracking, and Drive JSON / CSV import & export. |
| **Read Aloud** (`read-aloud`) | **ON** | On-demand speech playback button in each reply footer bar with floating mini-player, scrub slider, mid-sentence rate-change resume, ranked voice picker, live voice preview, speed/pitch sliders, and code-block skipping. |
| **Voice Chat** (`voice-chat`) | **OFF** | Full-circle hands-free voice loop: auto-reads AI replies, activates AI Studio's microphone, and auto-sends after a configurable silence pause. Enable anytime from the popup or Settings Drawer. |

### Highlights in `v1.1.0`

- **Wide Chat** — expands AI Studio's chat column and prompt box horizontally without browser zoom (`Chat Column Width`, `Match Prompt Box`, `Text Scale`).
- **Stale Tab Guard** — cross-tab revision watermark, hard-blocking stale-tab overwrite shield, Read-Only Peek mode, `main-world` network write firewall, and live duplicate-tab caution banner.
- **Handoff Workflow** — adds Chat Lineage Tracking, Powerpack pill quick-jump popover, Visual Lineage Map (`<dialog>`), and optional current-chat title prefix (`[TRANSFERRED] `).
- **Core Backup & Port** — selective `Export`/`Import` modal with `Full Backup (Same Account)` and `Settings Only (New Account)` presets.
- **Usage Meter** — first-class `canceled` turn tracking (separate from `safety` blocks, still counting toward limits).
- **Read Aloud** — canonical footer-bar placement, code-block skip fix, mid-sentence rate-change resume, and scrub slider.
- **UI Positioning** — edge-anchored zoom-safe floating positions with full viewport clamping.

---

## Quick Install (20 seconds, no Node required)

1. Download **`ai-studio-powerpack-vX.Y.Z.zip`** from [GitHub Releases](https://github.com/nextgearslab/ai-studio-powerpack/releases/latest) and unzip it.
2. Open `chrome://extensions` in Chrome (or any Chromium browser) and enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the unzipped folder containing `manifest.json`.

Open `https://aistudio.google.com` — the floating Powerpack launcher and Usage Meter HUD appear immediately, and you can toggle plugins or adjust settings from either the toolbar popup or the in-page Settings Drawer.

---

## Build from Source

Requires **Node.js 20+**.

```bash
git clone https://github.com/nextgearslab/ai-studio-powerpack.git
cd ai-studio-powerpack
npm install
npm run build
```

Load the generated `dist/` directory via `chrome://extensions` → **Developer mode** → **Load unpacked**.

### Development & Verification Scripts

```bash
npm run dev        # Vite watch build -> dist/ with inline sourcemaps
npm run typecheck  # TypeScript strict check (tsc --noEmit)
npm run test       # Vitest unit & jsdom integration test suite
npm run build      # Production minified IIFE bundles -> dist/
npm run release    # Verify + build + zip dist/ + generate RELEASE_NOTES.md
```

---

## Privacy & Security

- **Minimal permissions:** Requests **`storage` only** in [`public/manifest.json`](public/manifest.json), with `host_permissions` scoped strictly to `https://aistudio.google.com/*`.
- **Zero external network calls:** Never contacts third-party servers, analytics endpoints, or telemetry backends.
- **100% local storage:** All settings, drafts, handoff history, and usage metrics stay inside `chrome.storage.local` on your machine.
- **Strict CSP & Trusted Types safe:** Zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `eval` usage anywhere in `src/`; all UI is constructed with pure DOM builders (`src/core/ui/dom.ts`).
- **Shadow DOM isolation:** All floating panels, dialogs, toasts, and the Settings Drawer render inside an isolated Shadow DOM host so AI Studio's styles never collide with the extension.

---

## Architecture & Drop-In Plugins

AI Studio Powerpack enforces a strict **3-layer separation** across MV3 `MAIN` and `ISOLATED` content-script worlds:

```text
src/entry/main-world.ts  ──(window.postMessage bridge)──▶  src/entry/content.ts
                                                                   │
                  ┌────────────────────────────────────────────────┴────────────────┐
                  ▼                                                                 ▼
           src/core/                                                         src/plugins/*/
   (EventBus, StorageManager,                                        (10 isolated feature plugins,
    PluginManager, Shadow UI,                                         auto-discovered via Vite
    Backup & Port, DisposableTracker)                                 import.meta.glob)
                  ▲                                                                 │
                  └─────────────────── src/adapters/aistudio/ ◀─────────────────────┘
                                   (Sole AI Studio DOM boundary:
                                    selectors, actions, extraction)
```

### Adding a New Plugin

Drop a new file at `src/plugins/<your-plugin>/index.ts` exporting `plugin: PowerpackPlugin`. `src/entry/content.ts` auto-discovers it via `import.meta.glob('../plugins/*/index.ts', { eager: true })`, adds it to the toolbar popup, and generates its Settings Drawer UI automatically:

```ts
import type { PowerpackPlugin } from '../../core/types';

export const plugin: PowerpackPlugin<{ showBadge: boolean }> = {
  id: 'my-plugin',
  name: 'My Plugin',
  description: 'Short description shown in the popup and Settings Drawer.',
  icon: '✨',
  order: 70,
  defaultEnabled: true,
  defaultSettings: { showBadge: true },
  settingsSchema: [
    { type: 'boolean', key: 'showBadge', label: 'Show badge' },
  ],
  init(ctx) {
    ctx.bus.on('route:change', ({ pathname }) => {
      ctx.logger.debug('Navigated to', pathname);
    });
  },
  dispose() {
    // Tracked timers, listeners, observers, and UI slots are also auto-cleaned.
  },
};
```

See [`GEMINI.md`](GEMINI.md) for the complete architecture contract and invariants.

---

## Screenshots

| Live Usage Meter Dashboard | Full-Chat Memory Transfer (`Continue in New Chat`) |
| :---: | :---: |
| ![Usage Meter Dashboard](docs/screenshots/usage-meter-dashboard.png) | ![Continue in New Chat Handoff Modal](docs/screenshots/handoff-modal.png) |
| **Per-model daily quota bars, learned caps, lockout badge, token split & turn log** | **`Universal` / `Coding / Repo` / `Custom` templates, live prompt editor, Auto-send & history** |

| Read Aloud Mini-Player & Voice Picker | Extension Popup & In-Page Settings Drawer |
| :---: | :---: |
| ![Read Aloud Mini-Player and Voice Picker](docs/screenshots/read-aloud.png) | ![Toolbar Popup and Settings Drawer](docs/screenshots/popup-and-drawer.png) |
| **On-demand reply playback with ranked voices, preview, speed/pitch sliders & code skipping** | **Modular plugins toggleable live from both the popup and Shadow DOM drawer** |

---

## License

MIT © 2026 [Next Gears Lab](https://github.com/nextgearslab)
