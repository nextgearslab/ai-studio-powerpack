# GEMINI.md — AI Studio Powerpack Architecture & Engineering Rules

This repository builds **AI Studio Powerpack**, a modular Manifest V3 Chrome Extension for `https://aistudio.google.com/*`.
Every change MUST uphold the strict architectural, security, and cleanup invariants below.

---

## 1. Strict 3-Layer Architecture

1. **`src/core/` — Framework & Infrastructure**
   - `types.ts`, `event-bus.ts`, `storage.ts`, `bridge.ts`, `disposables.ts`, `plugin-manager.ts`, `migration.ts`, `backup.ts`.
   - `src/core/ui/` (`dom.ts`, `shadow-host.ts`, `settings-drawer.ts`, `backup-modal.ts`, `position.ts`, `styles.ts`): Shadow DOM UI host, launcher, quick-actions menu, toast system, schema-driven Settings Drawer, selective Backup & Port modal (`Full Backup (Same Account)` / `Settings Only (New Account)` presets), and edge-anchored zoom-safe viewport-clamped positioning.
   - **Rule:** `src/core/` MUST NOT import from `src/plugins/` or hardcode AI Studio DOM selectors.

2. **`src/adapters/aistudio/` — Exclusive AI Studio DOM Boundary**
   - `selectors.ts`, `actions.ts`, `extraction.ts`, `layout.ts`, `types.ts`, `index.ts`.
   - **Rule:** This is the **ONLY** layer permitted to query or mutate Google AI Studio's Angular DOM (model selector, run settings panel, prompt textarea, run/stop/mic buttons, chat turns, sidebar nav, lockout banners/modals).
   - If a plugin needs new AI Studio DOM reads or actions, add typed helpers to `src/adapters/aistudio/` and consume them through `ctx.adapter`.

3. **`src/plugins/<id>/` — Self-Contained Feature Plugins**
   - Each plugin exports `plugin: PowerpackPlugin<TSettings>` from `src/plugins/<id>/index.ts`.
   - **Rule:** Plugins communicate with the page via `ctx.adapter`, with each other via typed `ctx.bus` events, with `MAIN`-world hooks via `ctx.bridge`, with persistence via `ctx.storage`, and render UI exclusively through `ctx.ui` (Shadow DOM) or adapter-mounted slots.

4. **Entrypoints (`src/entry/`, `src/popup/`)**
   - `src/entry/main-world.ts`: Runs at `document_start` in `world: "MAIN"` (lightweight fetch/XHR/stream/history/reduced-motion/keep-alive hooks gated by runtime flags).
   - `src/entry/content.ts`: Runs at `document_start` in `world: "ISOLATED"` (fast model redirect mirror, auto-discovers plugins, mounts Shadow DOM host, connects MAIN↔ISOLATED bridge).
   - `src/popup/`: Extension toolbar popup reading the auto-generated registry and toggling `aispp:enabled` in `chrome.storage.local`.

---

## 2. Drop-In Plugin Auto-Discovery

- `src/entry/content.ts` discovers plugins automatically via:
  ```ts
  import.meta.glob<PluginModule>('../plugins/*/index.ts', { eager: true })
  ```
- Adding a new plugin requires only creating `src/plugins/<new-id>/index.ts` exporting `plugin: PowerpackPlugin<TSettings>`.
- `PluginManager.boot()` registers the plugin, syncs its metadata to `aispp:registry` (for the popup), renders its `settingsSchema` in the Settings Drawer automatically, and isolates runtime errors per plugin.

### Built-In Plugins (10)

- `config-save` (ON) — persistent model, thinking level, and tool toggles with `document_start` model redirect.
- `draft-guard` (ON) — per-chat draft recovery and new-tab carry-over.
- `real-links` (ON) — native `<a>` sidebar link overlays with route learning.
- `no-idle-fx` (ON) — reduced-motion spoofing, keep-alive, and idle animation shield.
- `wide-chat` (ON) — horizontal chat column and prompt box expansion without browser zoom (`Chat Column Width`, `Match Prompt Box`, `Text Scale`).
- `stale-tab-guard` (ON) — cross-tab revision watermark, hard-blocking stale-tab overwrite shield, Read-Only Peek mode, `main-world` network write firewall, and live duplicate-tab caution banner.
- `handoff-workflow` (ON) — Full-Chat Memory Transfer briefs, fallback model picker, Chat Lineage Tracking, pill quick-jump popover, Visual Lineage Map (`<dialog>`), and optional current-chat title prefix (`[TRANSFERRED] `).
- `usage-meter` (ON) — per-turn token/quota tracker with first-class `canceled` turn tracking (separate from `safety` blocks, still counting toward limits), learned daily caps, lockout detection, and Drive JSON / CSV import & export.
- `read-aloud` (ON) — canonical footer-bar reply playback button, code-block skip fix, mid-sentence rate-change resume, scrub slider, ranked voice picker, and live preview.
- `voice-chat` (OFF) — hands-free voice loop (auto-read, auto-mic, silence auto-send).

---

## 3. Zero `innerHTML` / Strict CSP & Trusted Types Rule

- **NEVER** use `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, or `new Function` anywhere in `src/`.
- Build all DOM nodes with `h()`, `clearChildren()`, and safe `textContent` / attribute setters from `src/core/ui/dom.ts`.
- Keep all extension UI inside the Shadow DOM root (`ShadowHostManager`) so AI Studio styles and Powerpack styles never leak into each other.

---

## 4. Lifecycle & `DisposableTracker` Cleanup Invariant

- Every plugin must support live toggling ON and OFF without page reload and without leaking resources.
- Register all `setTimeout`, `setInterval`, `addEventListener`, `MutationObserver`, and `AbortController` instances through `ctx.timers` (`PluginDisposables` / `DisposableTracker`).
- EventBus (`ctx.bus.on`), storage watchers (`ctx.storage.onDataChange`), and Shadow UI slots (`ctx.ui.*`) are automatically tracked per plugin and torn down on `dispose()`, alongside explicit cleanup in `plugin.dispose()`.

---

## 5. Manifest & Privacy Constraints

- `public/manifest.json` MUST remain Manifest V3 with:
  - `"permissions": ["storage"]` **ONLY** (never add `tabs`, `scripting`, `activeTab`, `cookies`, etc.).
  - `"host_permissions": ["https://aistudio.google.com/*"]` **ONLY**.
- **Zero external network calls, zero telemetry, zero analytics.** All data stays local in `chrome.storage.local`.

---

## 6. Verification Commands

Run all checks before committing:

```bash
npm run typecheck   # TypeScript strict check (tsc --noEmit)
npm run test        # Vitest unit & jsdom integration suite
npm run build       # Production IIFE bundles -> dist/
npm run release     # Runs typecheck + test + build, zips dist/ & generates release notes
```
