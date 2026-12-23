# AI Studio Powerpack

[![CI](https://github.com/nextgearslab/ai-studio-powerpack/actions/workflows/ci.yml/badge.svg)](https://github.com/nextgearslab/ai-studio-powerpack/actions/workflows/ci.yml)
[![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](public/manifest.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e)](LICENSE)
[![Privacy: Local-Only](https://img.shields.io/badge/Privacy-100%25%20Local--Only-10b981)](#privacy--security)

A modular, local-only Manifest V3 Chrome Extension that upgrades Google AI Studio with persistent run settings, draft recovery, native sidebar links, live daily quota & token tracking, one-click chat handoff, on-demand speech playback, and hands-free voice chat. Every feature is an isolated plugin you can toggle live without reloading the page.

---

## Modular Plugins (8 Built-In)

| Plugin | Default | What it does |
| :--- | :---: | :--- |
| **Config Save** (`config-save`) | **ON** | Auto-saves and restores your preferred model, thinking level, and tool toggles on new chats, with zero-flash `document_start` model redirect. |
| **Draft Guard** (`draft-guard`) | **ON** | Saves unsent prompt drafts per chat and optionally carries your latest draft into new Playground tabs with Angular-safe restoration. |
| **Real Sidebar Links** (`real-links`) | **ON** | Turns AI Studio sidebar items into native `<a>` link overlays for middle-click, `Ctrl`/`Cmd`+click, and right-click, while self-learning new routes. |
| **No Idle FX** (`no-idle-fx`) | **ON** | Disables seasonal frost, diorama, and idle prompt-box animations via `prefers-reduced-motion` spoofing, silent keep-alive, CSS kill-switch, and DOM shield. |
| **Handoff Workflow** (`handoff-workflow`) | **ON** | Generates a structured Full-Chat Memory Transfer brief (`Universal`, `Coding / Repo`, or `Custom`), recovers mid-run from daily/rate limits via fallback model picker, waits for chat autosave, and injects the brief into a new chat. |
| **Usage Meter** (`usage-meter`) | **ON** | Live per-turn token tracker with draggable HUD pill, Midnight Pacific reset countdown, 5-tab analytics dashboard, learned weekday/weekend daily caps, lockout detection, and Drive JSON / CSV import & export. |
| **Read Aloud** (`read-aloud`) | **ON** | On-demand speech playback button on every model reply with a floating mini-player, ranked voice picker, live voice preview, speed/pitch sliders, and code-block skipping. |
| **Voice Chat** (`voice-chat`) | **OFF** | Full-circle hands-free voice loop: auto-reads AI replies, activates AI Studio's microphone, and auto-sends after a configurable silence pause. Enable anytime from the popup or Settings Drawer. |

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
   (EventBus, StorageManager,                                        (8 isolated feature plugins,
    PluginManager, Shadow UI,                                         auto-discovered via Vite
    DisposableTracker)                                                import.meta.glob)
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

<!--
Drop screenshots into docs/screenshots/ and uncomment below:

![Usage Meter Dashboard](docs/screenshots/usage-meter-dashboard.png)
![Settings Drawer & Quick Actions](docs/screenshots/settings-drawer.png)
![Handoff Workflow Dialog](docs/screenshots/handoff-workflow.png)
![Read Aloud Mini-Player](docs/screenshots/read-aloud-player.png)
-->

_Screenshots coming soon under `docs/screenshots/`._

---

## License

MIT © 2026 [Next Gears Lab](https://github.com/nextgearslab)
