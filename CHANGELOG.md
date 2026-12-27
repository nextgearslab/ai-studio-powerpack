# Changelog

All notable user-facing changes to **AI Studio Powerpack** are documented in this file.

## [1.2.0] - 2026-12-27

### New Plugins

AI Studio Powerpack now ships with **13 built-in plugins** (**12 enabled by default**, plus **Voice Chat** OFF by default):

- **Reply Notify (`reply-notify`)** — Plays a subtle completion chime when a reply finishes in a background tab, adds a background tab badge, and enables **Smart Tab Titles** that strip the `"Google AI Studio"` prefix/suffix and show live `⏳` / `✅` status indicators.
- **Turn Navigator & Export (`turn-navigator`, `Alt+J`)** — Opens a searchable outline of every turn in the active chat with instant jump-to-turn scrolling, single-turn copy, and a virtualized Markdown (`.md`) full-chat exporter.
- **Prompt Snippets (`prompt-snippets`, `/`)** — Adds slash-command prompt autocomplete directly inside AI Studio's prompt textarea, backed by a built-in Snippet Manager for creating, editing, and inserting reusable prompts.

### Major Upgrades

- **Command Palette (`Alt+K`), Zen Mode (`Alt+Z`), & Read Aloud Hotkey (`Alt+R`)** — Jump to any Powerpack action or plugin toggle from the keyboard via the Command Palette, hide AI Studio chrome for distraction-free focus with Zen Mode, and trigger Read Aloud playback with `Alt+R`.
- **Organized & Customizable `⋮` Quick Menu** — Quick actions are now grouped into clear sections with keyboard shortcut badges and a built-in customizer to pin, reorder, or hide items.
- **`/library` History Organizer (`handoff-workflow`)** — Organizes AI Studio's `/library` page with automatic chat-chain folding, `All / Active / Chains / Pinned / Transferred` filters, date-bucket section headers, exact/estimated dates, a persisted `Compact` density mode, tracked single-chat stats, and a timeline-matched chain popover.
- **Chat Lineage & Telemetry (`handoff-workflow`)** — Upgrades lineage links to native `<a href>` anchors (supporting middle-click and `Ctrl`/`Cmd`+click), adds a `#1..#N` mini-timeline popover, chain renaming, per-step notes, inline transfer brief previews, and per-chat + whole-chain telemetry (`turns`, `size`, `quota`, active time, and estimated API cost).
- **Usage Meter Pricing & Accuracy (`usage-meter`)** — Adds editable per-model API pricing, a bulk **Edit JSON** pricing import/export panel, updated Dec 2026 default rates, and a fix preventing spurious quota-limit tags on successful replies.
- **Quality-of-Life Improvements** — Adds lineage-aware **Pinned Chats** (`real-links`), **System Instruction Presets** (`config-save`), and `Continue in New Chat` modal draft persistence with a backdrop drag-close guard (`handoff-workflow`).
- **Runtime Health & Diagnostics** — Introduces AI Studio DOM drift probes, a persistent PII-safe Issue History (ring buffer with deduplication), build commit/timestamp stamps in diagnostic reports, and accurate probe handling for collapsed panels and sidebars.

### Fixes & Performance

- **Streaming & Background Efficiency** — Eliminated streaming `MutationObserver` and layout-reflow storms, paused non-essential polling in background tabs, and tightened `main-world.ts` hooks for lower overhead.
- **Handoff & Extraction Reliability** — Fixed premature mid-stream handoff extraction with reply-footer and text-stability gating, and prevented passive Read-Only peeks from bumping `lastActiveAt` timestamps.
- **Clearer Labels & Probes** — Replaced shorthand lineage labels with plain-English `size` and `quota` labels, and fixed `dom:turn-footer`, collapsed run-settings panel, and collapsed sidebar health probes for virtualized or folded UI states.

---

## [1.1.0] - 2026-12-25

### New Plugins

- **Wide Chat (`wide-chat`)** — Expands AI Studio's chat column and prompt box horizontally without browser zoom (`Chat Column Width`, `Match Prompt Box`, and `Text Scale` controls).
- **Stale Tab Guard (`stale-tab-guard`)** — Protects against accidental overwrites across duplicate tabs with a cross-tab revision watermark, hard-blocking overwrite shield, Read-Only Peek mode, `main-world` network write firewall, and live duplicate-tab caution banner.

### Major Upgrades & Fixes

- **Chat Lineage & Title Prefix (`handoff-workflow`)** — Added Chat Lineage Tracking, Powerpack pill quick-jump popover, Visual Lineage Map (`<dialog>`), and optional `[TRANSFERRED] ` title prefix on handoff.
- **Backup & Port (`core`)** — Added selective Export/Import modal with `Full Backup (Same Account)` and `Settings Only (New Account)` presets.
- **Usage Meter** — Added first-class `canceled` turn tracking separate from `safety` blocks while still counting toward daily limits.
- **Read Aloud** — Moved trigger cleanly into each reply's footer bar, fixed code-block skipping, preserved playback position across rate changes, and added a scrub slider.
- **Floating UI Positioning** — Switched to edge-anchored zoom-safe coordinates with full viewport clamping to eliminate HUD drift.

---

## [1.0.0] - 2026-12-23

### Initial Release

- **8 Modular Plugins (live-toggleable without page reload)**:
  - **Config Save (`config-save`)** — Auto-saves and restores model, thinking level, and tool toggles with zero-flash `document_start` model redirect.
  - **Draft Guard (`draft-guard`)** — Auto-saves unsent prompt drafts per chat and optionally carries drafts into new Playground tabs.
  - **Real Sidebar Links (`real-links`)** — Native `<a>` overlays on AI Studio sidebar links with self-learning route discovery.
  - **No Idle FX (`no-idle-fx`)** — Disables seasonal frost/diorama and idle prompt-box animations.
  - **Handoff Workflow (`handoff-workflow`)** — Structured Full-Chat Memory Transfer briefs (`Universal`, `Coding / Repo`, `Custom`), fallback model picker on quota errors, and autosave wait.
  - **Usage Meter (`usage-meter`)** — Live per-turn token/quota HUD pill, Midnight Pacific reset countdown, 5-tab analytics dashboard, learned daily caps, lockout detection, and Drive JSON / CSV import & export.
  - **Read Aloud (`read-aloud`)** — On-demand reply speech playback with floating mini-player, ranked voice picker, live preview, and speed/pitch controls.
  - **Voice Chat (`voice-chat`, OFF by default)** — Hands-free voice loop with auto-read, auto-mic, and silence auto-send.
- **Privacy & Architecture** — Manifest V3 with `storage`-only permission, strict `https://aistudio.google.com/*` host scope, zero external network calls, zero `innerHTML`, and Shadow DOM UI isolation.
