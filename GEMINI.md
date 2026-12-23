# GEMINI.md — AI Studio Powerpack Architecture & Engineering Rules

This repository builds **AI Studio Powerpack**, a modular Manifest V3 Chrome Extension for `https://aistudio.google.com/*`.
Every change MUST uphold the strict architectural, security, and cleanup invariants below.

---

## 1. Strict 3-Layer Architecture

1. **`src/core/` — Framework & Infrastructure**
   - `types.ts`, `event-bus.ts`, `storage.ts`, `bridge.ts`, `disposables.ts`, `plugin-manager.ts`, `migration.ts`.
   - `src/core/ui/` (`dom.ts`, `shadow-host.ts`, `settings-drawer.ts`, `styles.ts`): Shadow DOM UI host, launcher, quick-actions menu, toast system, and schema-driven Settings Drawer.
   - **Rule:** `src/core/` MUST NOT import from `src/plugins/` or hardcode AI Studio DOM selectors.

2. **`src/adapters/aistudio/` — Exclusive AI Studio DOM Boundary**
   - `selectors.ts`, `actions.ts`, `extraction.ts`, `types.ts`, `index.ts`.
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
