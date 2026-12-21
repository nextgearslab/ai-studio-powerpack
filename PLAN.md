# AI Studio Powerpack — Architecture & Implementation Plan

## Goal
Build **AI Studio Powerpack**, a modular, plugin-based Manifest V3 Chrome Extension (TypeScript, Vite, vanilla TS + Shadow DOM, zero frontend frameworks) exclusively for `https://aistudio.google.com/*`.

## 3-Layer Architecture
1. **`src/core/`** — Typed event bus, `MAIN ↔ ISOLATED` `postMessage` bridge (with early boot queue & synchronous `__aispp_main_flags`), `chrome.storage.local` wrapper with per-key async mutex + cross-tab `onChanged` sync + one-time `localStorage` migration, Plugin Manager with per-plugin error isolation & `DisposableTracker` strict `init()`/`dispose()` cleanup, and an open Shadow DOM UI host (`adoptedStyleSheets`, zero `innerHTML` for Trusted Types CSP safety) with draggable persisted launcher, auto-generated Settings Drawer, Toast stack, Toolbar slot, Floating-panel slot, and native `<dialog>` modal layer.
2. **`src/adapters/aistudio/`** — The **only** layer containing AI Studio DOM selectors (`selectors.ts`) and reusable, `AbortSignal`-aware high-level actions (`actions.ts`: `setPromptText`, `submitPrompt`, `waitForStreamComplete`, `getLastResponseText`, `getModelTurns`, `navigateToNewChat`, etc.).
3. **`src/plugins/`** — Auto-discovered (`import.meta.glob('../plugins/*/index.ts', { eager: true })`) drop-in plugins:
   - `config-save` (default **ON**): `document_start` instant model redirect (via `__aispp_fast_model_redirect` + 5s `sessionStorage` loop guard), saves & restores model, thinking level, and all 5 tool toggles.
   - `draft-guard` (default **ON**): Per-chat (max 25 pruned) + Global prompt drafts, Angular-safe native setter + `InputEvent` + hydration re-verify, flushes on unload/visibilitychange/New Chat click, clears on submit/empty.
   - `real-links` (default **ON**): Native `<a>` sidebar overlays for right-click/middle-click/Ctrl+click, self-learning routes on `route:change`, live Playground `?model=` sync.
   - `no-idle-fx` (default **ON**): 4-layer shield (`matchMedia` `prefers-reduced-motion` spoof in MAIN, CSS kill-switch, 20s silent `mousemove`/`pointermove` keep-alive in MAIN, prompt-box canvas & overlay scrubber).
   - `usage-meter` (default **ON**): 3-layer MAIN network interception (`fetch`, `Response.prototype` + `ReadableStream`, `XHR`), protobuf-JSON + Gemini JSON + Drive save parsers, DOM plan/lockout/token fallback, Pacific/Fixed-PST countdown, weekday/weekend median learned caps, draggable Shadow DOM HUD pill, and full 5-tab Shadow DOM `<dialog>` dashboard.
   - `voice-chat` (default **OFF**): Chunked `speechSynthesis` TTS loop, resting-state mic detection, auto-send on silence, turn read tracking via shared `route:change` (no URL polling), draggable Shadow DOM control bar, and complete `dispose()` teardown.

## Refinements Included
- **Draggable Persisted Launcher**: Powerpack gear launcher defaults clear of both AI Studio's left sidebar and Usage Meter's bottom-right pill (`bottom: 16px; right: 336px`), is draggable anywhere on screen, and persists `{ left, top }` in `chrome.storage.local` (clamped on viewport resize, with reset action).
- **Synchronous `document_start` MAIN Flags**: Mirrors `{ noIdleMatchMedia, noIdleKeepAlive, usageMeterNet }` into `localStorage` (`__aispp_main_flags`) whenever those plugins/settings change so `main-world.ts` respects disabled states synchronously before `chrome.storage.local` resolves.
- **Auto-Discovering Popup + Safe Messaging**: Content script persists discovered plugin metadata (`id`, `name`, `description`, `icon`, `order`, `defaultEnabled`) to `chrome.storage.local` (`aispp:registry`) so `popup.ts` automatically lists future drop-in plugins without hardcoding or importing plugin bundles, and gracefully ignores `chrome.tabs.sendMessage` errors on non-AI Studio tabs.

## Permissions & Build
- Minimal MV3 manifest: `"permissions": ["storage"]`, `"host_permissions": ["https://aistudio.google.com/*"]`, zero external network calls, zero service worker.
- Separate self-contained IIFE bundles (`dist/main-world.js`, `dist/content.js`, `dist/popup/popup.js`) built via Vite with fast `npm run dev` watch mode outputting to `dist/`.
- `reference/` excluded from `tsconfig.json` and Vite build output.
