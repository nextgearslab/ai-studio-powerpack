# AI Studio Powerpack

[![CI](https://github.com/nextgearslab/ai-studio-powerpack/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nextgearslab/ai-studio-powerpack/actions/workflows/ci.yml)
[![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](public/manifest.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e)](LICENSE)
[![Privacy: Local-Only](https://img.shields.io/badge/Privacy-100%25%20Local--Only-10b981)](#privacy--security)

A modular, local-only Manifest V3 Chrome Extension that upgrades Google AI Studio with persistent run settings, system instruction presets, draft recovery, native sidebar links, `/library` history organization, chat lineage & handoff workflows, live daily quota & API cost tracking, turn navigation & Markdown export, slash-command snippets, background reply notifications, Command Palette (`Alt+K`), Zen Mode (`Alt+Z`), on-demand speech playback, and hands-free voice chat. Every feature is an isolated plugin you can toggle live without reloading the page.

<p align="center">
  <img src="docs/screenshots/usage-meter-dashboard.png" alt="AI Studio Powerpack — Live Usage Meter Dashboard" width="900" />
</p>

---

## Modular Plugins (13 Built-In — 12 Enabled by Default)

| Plugin | Default | What it does |
| :--- | :---: | :--- |
| **Config Save** (`config-save`) | **ON** | Auto-saves and restores your preferred model, thinking level, tool toggles, and **System Instruction Presets** on new chats, with zero-flash `document_start` model redirect. |
| **Draft Guard** (`draft-guard`) | **ON** | Saves unsent prompt drafts per chat and optionally carries your latest draft into new Playground tabs with Angular-safe restoration. |
| **Real Sidebar Links** (`real-links`) | **ON** | Turns AI Studio sidebar items into native `<a>` link overlays for middle-click, `Ctrl`/`Cmd`+click, and right-click, with lineage-aware **Pinned Chats** and automatic route learning. |
| **No Idle FX** (`no-idle-fx`) | **ON** | Disables seasonal frost, diorama, and idle prompt-box animations via `prefers-reduced-motion` spoofing, silent keep-alive, CSS kill-switch, and DOM shield. |
| **Wide Chat** (`wide-chat`) | **ON** | Expands AI Studio's chat column and prompt box horizontally without browser zoom (`Chat Column Width`, `Match Prompt Box`, `Text Scale`) and provides **Zen Mode** (`Alt+Z`) for distraction-free chats. |
| **Stale Tab Guard** (`stale-tab-guard`) | **ON** | Cross-tab revision watermark, hard-blocking stale-tab overwrite shield, Read-Only Peek mode, `main-world` network write firewall, and live duplicate-tab caution banner. |
| **Handoff Workflow** (`handoff-workflow`) | **ON** | Full-Chat Memory Transfer briefs (`Universal`, `Coding / Repo`, `Custom`) with modal draft persistence & drag-close guard, mid-run quota fallback model picker, **`/library` History Organizer** (chain folding, filters, date buckets, compact mode), and **Chat Lineage & Telemetry** (native `<a href>` links, `#1..#N` mini-timeline popover, Visual Lineage Map, chain rename, per-step notes, inline brief preview, and per-chat + chain telemetry). |
| **Usage Meter** (`usage-meter`) | **ON** | Live per-turn token tracker with draggable HUD pill, Midnight Pacific reset countdown, 5-tab analytics dashboard, learned weekday/weekend daily caps, lockout detection, `canceled` turn tracking, editable per-model API pricing with bulk **Edit JSON** panel, and Drive JSON / CSV import & export. |
| **Read Aloud** (`read-aloud`) | **ON** | On-demand speech playback button in each reply footer bar (`Alt+R` hotkey) with floating mini-player, scrub slider, mid-sentence rate-change resume, ranked voice picker, live voice preview, speed/pitch sliders, and code-block skipping. |
| **Reply Notify** (`reply-notify`) | **ON** | Plays a subtle completion chime and updates a background tab badge when replies finish, plus **Smart Tab Titles** that strip the `"Google AI Studio"` prefix/suffix with live `⏳`/`✅` indicators. |
| **Turn Navigator & Export** (`turn-navigator`) | **ON** | Searchable turn outline (`Alt+J`), instant jump-to-turn scrolling, single-turn copy, and virtualized Markdown (`.md`) full-chat export. |
| **Prompt Snippets** (`prompt-snippets`) | **ON** | Slash-command (`/`) prompt autocomplete directly in AI Studio's prompt textarea, backed by a built-in Snippet Manager. |
| **Voice Chat** (`voice-chat`) | **OFF** | Full-circle hands-free voice loop: auto-reads AI replies, activates AI Studio's microphone, and auto-sends after a configurable silence pause. Enable anytime from the popup or Settings Drawer. |

### Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| **`Alt+K`** | Open **Command Palette** — search and run any Powerpack action or toggle plugins from the keyboard |
| **`Alt+Z`** | Toggle **Zen Mode** (`wide-chat`) — hide surrounding chrome for focused reading & writing |
| **`Alt+J`** | Open **Turn Navigator & Markdown Export** (`turn-navigator`) — search turns, jump instantly, or export `.md` |
| **`Alt+R`** | Trigger **Read Aloud** (`read-aloud`) — play/pause reply speech from the keyboard |
| **`/`** | Trigger **Prompt Snippets** (`prompt-snippets`) — slash-command autocomplete inside the prompt box |

### Highlights in `v1.2.0`

- **3 New Plugins** — **Reply Notify** (chime, background badge, Smart Tab Titles), **Turn Navigator & Export** (`Alt+J`, virtualized `.md` export), and **Prompt Snippets** (`/` slash autocomplete & manager).
- **Command Palette (`Alt+K`), Zen Mode (`Alt+Z`), & Customizable `⋮` Quick Menu** — grouped quick actions with shortcut badges plus pin/reorder/hide customization.
- **`/library` History Organizer** — chain folding, `All / Active / Chains / Pinned / Transferred` filters, date-bucket section headers, exact/estimated dates, persisted `Compact` density mode, tracked single-chat stats, and timeline-matched chain popover.
- **Chat Lineage & Telemetry** — native `<a href>` links (middle-click / `Ctrl`+click), `#1..#N` mini-timeline popover, chain rename, per-step notes, inline brief preview, and per-chat + whole-chain telemetry (`turns`, `size`, `quota`, active time, estimated API cost).
- **Usage Meter API Pricing** — editable per-model API pricing, bulk **Edit JSON** import/export panel, updated Dec 2026 default rates, and improved reply-status accuracy.
- **Runtime Health & Performance** — AI Studio DOM drift probes, persistent PII-safe Issue History with build stamps, streaming reflow/observer storm elimination, and background-tab polling pauses.

See [`CHANGELOG.md`](CHANGELOG.md) for full release notes across `v1.2.0`, `v1.1.0`, and `v1.0.0`.

---

## Quick Install (20 seconds, no Node required)

1. Download **`ai-studio-powerpack-vX.Y.Z.zip`** from [GitHub Releases](https://github.com/nextgearslab/ai-studio-powerpack/releases/latest) and unzip it.
2. Open `chrome://extensions` in Chrome (or any Chromium browser) and enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the unzipped folder containing `manifest.json`.

Open `https://aistudio.google.com` — the floating Powerpack launcher and Usage Meter HUD appear immediately, and you can toggle plugins, open the Command Palette (`Alt+K`), or adjust settings from either the toolbar popup or the in-page Settings Drawer.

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

### Firefox (MV3)

Requires **Firefox 140+**.

```bash
npm run build:firefox
```

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on…** and select `dist-firefox/manifest.json` (or unzip `ai-studio-powerpack-vX.Y.Z-firefox.zip` from Releases and select its `manifest.json`).
3. Because Firefox MV3 treats `host_permissions` as user-granted, click the **AI Studio Powerpack** toolbar icon and click **Grant AI Studio Access** to enable `https://aistudio.google.com/*`, then reload any open AI Studio tab.

### Development & Verification Scripts

```bash
npm run dev            # Vite watch build -> dist/ with inline sourcemaps
npm run typecheck      # TypeScript strict check (tsc --noEmit)
npm run test           # Vitest unit & jsdom integration test suite
npm run build          # Production Chrome MV3 bundle -> dist/
npm run build:firefox  # Production Firefox MV3 bundle -> dist-firefox/
npm run build:all      # Build both Chrome (dist/) and Firefox (dist-firefox/)
npm run release        # Verify + build both + zip Chrome & Firefox + generate RELEASE_NOTES.md
```

---

## Privacy & Security

- **Minimal permissions:** Requests **`storage` only** in [`public/manifest.json`](public/manifest.json), with `host_permissions` scoped strictly to `https://aistudio.google.com/*`.
- **Zero external network calls:** Never contacts third-party servers, analytics endpoints, or telemetry backends.
- **100% local storage:** All settings, drafts, snippets, handoff history, lineage metadata, diagnostics history, and usage metrics stay inside `chrome.storage.local` on your machine.
- **Strict CSP & Trusted Types safe:** Zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, or `eval` usage anywhere in `src/`; all UI is constructed with pure DOM builders (`src/core/ui/dom.ts`).
- **Shadow DOM isolation:** All floating panels, dialogs, Command Palette, toasts, and the Settings Drawer render inside an isolated Shadow DOM host so AI Studio's styles never collide with the extension.

---

## Architecture & Drop-In Plugins

AI Studio Powerpack enforces a strict **3-layer separation** across MV3 `MAIN` and `ISOLATED` content-script worlds:

```text
src/entry/main-world.ts  ──(window.postMessage bridge)──▶  src/entry/content.ts
                                                                   │
                  ┌────────────────────────────────────────────────┴────────────────┐
                  ▼                                                                 ▼
           src/core/                                                         src/plugins/*/
   (EventBus, StorageManager,                                        (13 isolated feature plugins,
    PluginManager, Shadow UI,                                         auto-discovered via Vite
    Command Palette, Runtime Health,                                  import.meta.glob)
    Backup & Port, DisposableTracker)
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
