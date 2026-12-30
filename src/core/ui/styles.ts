export const CORE_SHADOW_CSS = `
:host {
  all: initial;
  --aispp-bg: #18191c;
  --aispp-surface: #202126;
  --aispp-surface-2: #282a30;
  --aispp-border: #3c4043;
  --aispp-border-soft: rgba(255, 255, 255, 0.08);
  --aispp-text: #e8eaed;
  --aispp-muted: #9aa0a6;
  --aispp-accent: #8ab4f8;
  --aispp-accent-strong: #1a73e8;
  --aispp-green: #81c995;
  --aispp-amber: #fdd663;
  --aispp-red: #f28b82;
  --aispp-font: 'Google Sans', Roboto, system-ui, -apple-system, sans-serif;
  --aispp-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-family: var(--aispp-font);
  color: var(--aispp-text);
  color-scheme: dark;
}

*, *::before, *::after {
  box-sizing: border-box;
}

/* Standard thin scrollbars for Firefox & Chromium Shadow DOM containers */
.aispp-quick-body,
.aispp-drawer-body,
.aispp-backup-body,
.aispp-health-body,
.aispp-health-snapshot-pre,
.aispp-cmd-list {
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.22) transparent;
}

/* Shared Toast Stack */
.aispp-toast-wrap {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483640;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 400px;
  pointer-events: none;
}

.aispp-toast {
  pointer-events: auto;
  background: rgba(30, 31, 36, 0.96);
  backdrop-filter: blur(10px);
  color: var(--aispp-text);
  border: 1px solid var(--aispp-border);
  border-left: 4px solid var(--aispp-accent);
  border-radius: 10px;
  padding: 10px 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
  font-size: 12.5px;
  line-height: 1.4;
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition: opacity 0.2s ease, transform 0.2s ease;
}

.aispp-toast-warn { border-left-color: var(--aispp-amber); }
.aispp-toast-error { border-left-color: var(--aispp-red); }
.aispp-toast-actions { display: flex; gap: 6px; flex-wrap: wrap; }

/* Draggable Floating Powerpack Toolbar / Launcher */
.aispp-toolbar {
  position: fixed;
  bottom: 16px;
  right: 16px;
  z-index: 2147483630;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 999px;
  background: rgba(24, 25, 28, 0.92);
  backdrop-filter: blur(10px);
  border: 1px solid var(--aispp-border);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
  user-select: none;
  touch-action: none;
}

.aispp-toolbar:hover {
  border-color: var(--aispp-accent);
}

.aispp-toolbar-drag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--aispp-muted);
  cursor: grab;
  padding: 4px 3px 4px 4px;
  font-size: 12px;
  line-height: 1;
}

.aispp-toolbar-drag:active {
  cursor: grabbing;
}

.aispp-launcher-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: transparent;
  color: var(--aispp-text);
  border: none;
  border-radius: 999px;
  padding: 5px 10px 5px 6px;
  font-family: var(--aispp-font);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  line-height: 1;
  transition: background 0.15s ease;
}

.aispp-launcher-btn:hover {
  background: rgba(138, 180, 248, 0.14);
}

.aispp-launcher-btn:focus-visible,
.aispp-pill-badge:focus-visible,
.aispp-quick-btn:focus-visible,
.aispp-quick-item:focus-visible,
.aispp-btn:focus-visible,
.aispp-icon-btn:focus-visible,
.aispp-switch:focus-visible,
.aispp-input:focus-visible,
.aispp-textarea:focus-visible,
.aispp-select:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 2px;
}

.aispp-quick-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  background: transparent;
  color: var(--aispp-muted);
  border: none;
  border-left: 1px solid var(--aispp-border-soft);
  border-radius: 0 999px 999px 0;
  padding: 0 2px;
  font-family: var(--aispp-font);
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
  line-height: 1;
  transition: background 0.15s ease, color 0.15s ease;
}

.aispp-quick-btn:hover,
.aispp-quick-btn[aria-expanded='true'] {
  background: rgba(138, 180, 248, 0.14);
  color: var(--aispp-text);
}

.aispp-quick-btn[hidden] {
  display: none;
}

.aispp-quick-menu {
  position: fixed;
  z-index: 2147483635;
  min-width: 248px;
  max-width: 310px;
  padding: 5px;
  border-radius: 12px;
  background: rgba(28, 29, 34, 0.98);
  backdrop-filter: blur(12px);
  border: 1px solid var(--aispp-border);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.58);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.aispp-quick-menu.is-customizing {
  min-width: 292px;
  max-width: 348px;
}

.aispp-quick-menu[hidden] {
  display: none;
}

.aispp-quick-top {
  flex-shrink: 0;
}

.aispp-quick-body {
  max-height: min(65vh, 460px);
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding-right: 1px;
}

.aispp-quick-section-label {
  padding: 5px 10px 2px;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--aispp-muted);
  user-select: none;
}

.aispp-quick-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  background: transparent;
  color: var(--aispp-text);
  border: none;
  border-radius: 8px;
  padding: 7px 10px;
  font-family: var(--aispp-font);
  font-size: 12.5px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  line-height: 1.25;
  transition: background 0.12s ease;
}

.aispp-quick-item:hover,
.aispp-quick-item:focus-visible {
  background: rgba(138, 180, 248, 0.16);
}

.aispp-quick-item-icon {
  font-size: 13px;
  line-height: 1;
  flex-shrink: 0;
}

.aispp-quick-item-label {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-quick-item-kbd {
  display: inline-flex;
  align-items: center;
  padding: 1px 5px;
  border-radius: 5px;
  background: #272930;
  border: 1px solid #3f424b;
  color: var(--aispp-muted);
  font-family: var(--aispp-mono);
  font-size: 10px;
  line-height: 1.25;
  white-space: nowrap;
  flex-shrink: 0;
}

.aispp-quick-divider {
  height: 1px;
  margin: 4px 6px;
  background: var(--aispp-border-soft);
  flex-shrink: 0;
}

.aispp-quick-empty-hint {
  padding: 12px 10px;
  text-align: center;
  font-size: 11.5px;
  color: var(--aispp-muted);
  line-height: 1.35;
}

.aispp-quick-footer {
  flex-shrink: 0;
  margin-top: 4px;
  padding: 6px 6px 2px;
  border-top: 1px solid var(--aispp-border-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.aispp-quick-hidden-count {
  font-size: 11px;
  color: var(--aispp-muted);
  padding-left: 4px;
}

.aispp-quick-footer-btn {
  background: transparent;
  color: var(--aispp-muted);
  border: 1px solid transparent;
  border-radius: 7px;
  padding: 4px 8px;
  font-family: var(--aispp-font);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}

.aispp-quick-footer-btn:hover,
.aispp-quick-footer-btn:focus-visible {
  background: rgba(255, 255, 255, 0.08);
  color: var(--aispp-text);
  outline: none;
}

.aispp-quick-footer-btn.is-primary {
  background: rgba(138, 180, 248, 0.16);
  border-color: rgba(138, 180, 248, 0.4);
  color: var(--aispp-accent);
}

.aispp-quick-footer-btn.is-primary:hover {
  background: rgba(138, 180, 248, 0.25);
  color: #e8f1ff;
}

.aispp-quick-custom-head {
  flex-shrink: 0;
  padding: 4px 8px 6px;
  border-bottom: 1px solid var(--aispp-border-soft);
  margin-bottom: 3px;
}

.aispp-quick-custom-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--aispp-text);
}

.aispp-quick-custom-hint {
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--aispp-muted);
  line-height: 1.3;
}

.aispp-quick-custom-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 7px;
  border-radius: 7px;
}

.aispp-quick-custom-row:hover {
  background: rgba(255, 255, 255, 0.04);
}

.aispp-quick-custom-row.is-hidden .aispp-quick-custom-label {
  color: var(--aispp-muted);
  text-decoration: line-through;
  opacity: 0.72;
}

.aispp-quick-custom-label {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--aispp-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-quick-custom-controls {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.aispp-quick-ctrl-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 22px;
  padding: 0 5px;
  border-radius: 5px;
  background: #272930;
  border: 1px solid #3c3f47;
  color: var(--aispp-muted);
  font-family: var(--aispp-font);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  line-height: 1;
  transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}

.aispp-quick-ctrl-btn:hover:not(:disabled) {
  background: #343741;
  color: var(--aispp-text);
  border-color: #555966;
}

.aispp-quick-ctrl-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.aispp-quick-ctrl-btn.is-pinned {
  color: var(--aispp-amber);
  border-color: rgba(253, 214, 99, 0.45);
  background: rgba(253, 214, 99, 0.12);
}

.aispp-quick-ctrl-toggle {
  min-width: 40px;
  font-size: 10.5px;
}

.aispp-quick-ctrl-toggle.is-active {
  color: var(--aispp-accent);
  border-color: rgba(138, 180, 248, 0.42);
  background: rgba(138, 180, 248, 0.12);
}

.aispp-toolbar-slot {
  display: flex;
  align-items: center;
  gap: 4px;
}

.aispp-toolbar-slot:empty {
  display: none;
}

/* Plugin-Agnostic Pill Badges */
.aispp-pill-badges {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.aispp-pill-badges:empty {
  display: none;
}

.aispp-pill-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  font-family: var(--aispp-font);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.01em;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease, transform 0.12s ease;
}

.aispp-pill-badge:active {
  transform: scale(0.97);
}

.aispp-pill-badge--neutral {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid var(--aispp-border);
  color: var(--aispp-text);
}

.aispp-pill-badge--neutral:hover {
  background: rgba(255, 255, 255, 0.12);
  border-color: #5f6368;
}

.aispp-pill-badge--accent {
  background: linear-gradient(135deg, rgba(99, 102, 241, 0.2), rgba(56, 189, 248, 0.16));
  border: 1px solid rgba(125, 211, 252, 0.52);
  color: #cfe4ff;
}

.aispp-pill-badge--accent:hover {
  background: linear-gradient(135deg, rgba(99, 102, 241, 0.3), rgba(56, 189, 248, 0.24));
  border-color: rgba(147, 197, 253, 0.8);
  color: #eef6ff;
}

.aispp-pill-badge--warn {
  background: rgba(253, 214, 99, 0.16);
  border: 1px solid rgba(253, 214, 99, 0.55);
  color: var(--aispp-amber);
}

.aispp-pill-badge--warn:hover {
  background: rgba(253, 214, 99, 0.26);
  border-color: rgba(253, 214, 99, 0.85);
  color: #fff3c4;
}

.aispp-pill-badge--error {
  background: rgba(242, 139, 130, 0.18);
  border: 1px solid rgba(242, 139, 130, 0.6);
  color: var(--aispp-red);
}

.aispp-pill-badge--error:hover {
  background: rgba(242, 139, 130, 0.28);
  border-color: rgba(242, 139, 130, 0.9);
  color: #ffe2df;
}

/* Shared Buttons & Form Controls */
.aispp-btn {
  background: #2b2d33;
  color: var(--aispp-text);
  border: 1px solid #3f424a;
  border-radius: 8px;
  padding: 6px 11px;
  font-family: var(--aispp-font);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.aispp-btn:hover { background: #363942; border-color: #5f6368; }
.aispp-btn:disabled { opacity: 0.45; cursor: not-allowed; pointer-events: none; }
.aispp-btn-sm { padding: 4px 8px; font-size: 11.5px; border-radius: 6px; }
.aispp-btn-primary { background: var(--aispp-accent-strong); border-color: var(--aispp-accent-strong); color: #fff; }
.aispp-btn-primary:hover { background: #2b7de9; }
.aispp-btn-danger { background: #4a2323; border-color: #7d3232; color: var(--aispp-red); }
.aispp-btn-danger:hover { background: #5e2a2a; }

.aispp-icon-btn {
  background: transparent;
  border: none;
  color: var(--aispp-muted);
  cursor: pointer;
  font-size: 15px;
  padding: 4px 6px;
  border-radius: 6px;
  line-height: 1;
}
.aispp-icon-btn:hover { background: rgba(255, 255, 255, 0.1); color: #fff; }

.aispp-input,
.aispp-textarea,
.aispp-select {
  background: #131417;
  color: var(--aispp-text);
  border: 1px solid var(--aispp-border);
  border-radius: 8px;
  padding: 5px 9px;
  font-family: var(--aispp-font);
  font-size: 12px;
}

.aispp-textarea {
  resize: vertical;
  line-height: 1.4;
}

.aispp-field-col {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px 0;
}

.aispp-range {
  width: 118px;
  accent-color: var(--aispp-accent);
  cursor: pointer;
}

/* Accessible Pill Switch (styled checkbox with role="switch") */
.aispp-switch {
  appearance: none;
  -webkit-appearance: none;
  width: 36px;
  height: 20px;
  border-radius: 999px;
  background: #3c4043;
  position: relative;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.16s ease;
  margin: 0;
}

.aispp-switch::before {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #e8eaed;
  transition: transform 0.16s ease;
}

.aispp-switch:checked {
  background: var(--aispp-accent-strong);
}

.aispp-switch:checked::before {
  transform: translateX(16px);
  background: #ffffff;
}

/* Native Modal Dialog Defaults (Modern Web Guidance: overscroll containment) */
dialog.aispp-dialog {
  color: var(--aispp-text);
  background: transparent;
  border: none;
  padding: 0;
  margin: auto;
  max-width: none;
  max-height: none;
  font-family: var(--aispp-font);
}

dialog.aispp-dialog:modal {
  overscroll-behavior: contain;
}

dialog.aispp-dialog::backdrop {
  background: rgba(0, 0, 0, 0.58);
  backdrop-filter: blur(4px);
  overflow: hidden;
  overscroll-behavior: contain;
}

/* Slide-in Settings Drawer (<dialog>) */
dialog.aispp-drawer-dialog {
  margin: 0 0 0 auto;
  height: 100dvh;
  max-height: 100dvh;
  width: min(440px, 94vw);
  background: var(--aispp-bg);
  border-left: 1px solid var(--aispp-border);
  box-shadow: -14px 0 42px rgba(0, 0, 0, 0.6);
  display: none;
  flex-direction: column;
}

dialog.aispp-drawer-dialog[open] {
  display: flex;
}

.aispp-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
  gap: 10px;
}

.aispp-drawer-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
}

.aispp-drawer-body {
  flex: 1;
  overflow-y: auto;
  padding: 12px 14px 20px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.aispp-drawer-foot {
  padding: 10px 14px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--aispp-muted);
}

.aispp-drawer-foot-meta {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aispp-drawer-foot-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.aispp-plugin-card {
  background: var(--aispp-surface);
  border: 1px solid #303238;
  border-radius: 12px;
  overflow: hidden;
}

.aispp-plugin-card.is-error {
  border-color: var(--aispp-red);
}

.aispp-plugin-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 12px;
}

.aispp-plugin-meta {
  flex: 1;
  min-width: 0;
  cursor: pointer;
}

.aispp-plugin-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
}

.aispp-plugin-desc {
  font-size: 11.5px;
  color: var(--aispp-muted);
  margin-top: 2px;
  line-height: 1.35;
}

.aispp-pill {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: #2b2d33;
  color: var(--aispp-muted);
}

.aispp-pill-active { background: #1e3326; color: var(--aispp-green); }
.aispp-pill-error { background: #3d2020; color: var(--aispp-red); }

.aispp-plugin-error-box {
  margin: 0 12px 10px;
  padding: 7px 9px;
  border-radius: 8px;
  background: rgba(242, 139, 130, 0.12);
  border: 1px solid rgba(242, 139, 130, 0.35);
  color: var(--aispp-red);
  font-family: var(--aispp-mono);
  font-size: 11px;
  word-break: break-word;
}

.aispp-plugin-settings {
  border-top: 1px solid var(--aispp-border-soft);
  padding: 8px 12px 11px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: #1b1c21;
}

.aispp-field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 4px 0;
}

.aispp-field-label-wrap {
  flex: 1;
  min-width: 0;
}

.aispp-field-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--aispp-text);
}

.aispp-field-desc {
  font-size: 11px;
  color: var(--aispp-muted);
  margin-top: 1px;
  line-height: 1.3;
}

.aispp-field-control {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.aispp-info-val {
  font-family: var(--aispp-mono);
  font-size: 11.5px;
  color: var(--aispp-accent);
  text-align: right;
  max-width: 210px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Backup & Port Modal (<dialog>) */
dialog.aispp-backup-dialog {
  width: min(580px, 94vw);
  max-height: min(88dvh, 760px);
  background: var(--aispp-bg);
  border: 1px solid var(--aispp-border);
  border-radius: 14px;
  box-shadow: 0 22px 58px rgba(0, 0, 0, 0.72);
  display: none;
  flex-direction: column;
  overflow: hidden;
}

dialog.aispp-backup-dialog[open] {
  display: flex;
}

.aispp-backup-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
}

.aispp-backup-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
}

.aispp-backup-tabs {
  flex-shrink: 0;
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
  padding: 10px 16px;
  background: #1a1b1f;
  border-bottom: 1px solid var(--aispp-border-soft);
}

.aispp-backup-tab {
  background: var(--aispp-surface);
  color: var(--aispp-muted);
  border: 1px solid var(--aispp-border);
  border-radius: 8px;
  padding: 7px 10px;
  font-family: var(--aispp-font);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.aispp-backup-tab:hover {
  background: var(--aispp-surface-2);
  color: var(--aispp-text);
}

.aispp-backup-tab.is-active {
  background: rgba(138, 180, 248, 0.16);
  border-color: var(--aispp-accent);
  color: var(--aispp-accent);
}

.aispp-backup-tab:focus-visible,
.aispp-backup-preset-btn:focus-visible,
.aispp-backup-check-input:focus-visible,
.aispp-backup-dropzone:focus-visible,
.aispp-backup-paste-summary:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 2px;
}

.aispp-backup-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.aispp-backup-presets {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
}

.aispp-backup-preset-btn {
  text-align: left;
  background: var(--aispp-surface);
  color: var(--aispp-text);
  border: 1px solid var(--aispp-border);
  border-radius: 10px;
  padding: 9px 11px;
  cursor: pointer;
  font-family: var(--aispp-font);
  display: flex;
  flex-direction: column;
  gap: 2px;
  transition: background 0.14s ease, border-color 0.14s ease;
}

.aispp-backup-preset-btn:hover {
  background: var(--aispp-surface-2);
  border-color: #5f6368;
}

.aispp-backup-preset-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  pointer-events: none;
}

.aispp-backup-preset-btn.is-active {
  background: rgba(138, 180, 248, 0.14);
  border-color: var(--aispp-accent);
}

.aispp-backup-preset-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--aispp-text);
}

.aispp-backup-preset-btn.is-active .aispp-backup-preset-title {
  color: var(--aispp-accent);
}

.aispp-backup-preset-sub {
  font-size: 11px;
  color: var(--aispp-muted);
  line-height: 1.3;
}

.aispp-backup-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.aispp-backup-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 9px 11px;
  background: var(--aispp-surface);
  border: 1px solid #303238;
  border-radius: 10px;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.aispp-backup-row:hover {
  background: var(--aispp-surface-2);
  border-color: #464952;
}

.aispp-backup-row.is-checked {
  border-color: rgba(138, 180, 248, 0.45);
}

.aispp-backup-check-input {
  margin: 2px 0 0;
  width: 15px;
  height: 15px;
  accent-color: var(--aispp-accent-strong);
  flex-shrink: 0;
  cursor: pointer;
}

.aispp-backup-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.aispp-backup-row-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.aispp-backup-row-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--aispp-text);
}

.aispp-backup-badge {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.01em;
}

.aispp-backup-badge--portable {
  background: rgba(129, 201, 149, 0.16);
  color: var(--aispp-green);
}

.aispp-backup-badge--account {
  background: rgba(253, 214, 99, 0.15);
  color: var(--aispp-amber);
}

.aispp-backup-row-summary {
  font-size: 11px;
  color: var(--aispp-muted);
  line-height: 1.35;
}

.aispp-backup-row-size {
  font-family: var(--aispp-mono);
  font-size: 11px;
  color: var(--aispp-muted);
  white-space: nowrap;
  flex-shrink: 0;
  margin-top: 2px;
}

.aispp-backup-note {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid var(--aispp-border-soft);
  font-size: 11.5px;
  color: var(--aispp-muted);
  line-height: 1.4;
}

.aispp-backup-error {
  padding: 9px 11px;
  border-radius: 9px;
  background: rgba(242, 139, 130, 0.12);
  border: 1px solid rgba(242, 139, 130, 0.4);
  color: var(--aispp-red);
  font-size: 12px;
  line-height: 1.4;
}

.aispp-backup-success {
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(129, 201, 149, 0.13);
  border: 1px solid rgba(129, 201, 149, 0.42);
  color: var(--aispp-green);
  font-size: 12.5px;
  line-height: 1.4;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.aispp-backup-dropzone {
  border: 1.5px dashed var(--aispp-border);
  border-radius: 11px;
  background: var(--aispp-surface);
  padding: 20px 16px;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.aispp-backup-dropzone:hover,
.aispp-backup-dropzone.is-dragover {
  border-color: var(--aispp-accent);
  background: rgba(138, 180, 248, 0.08);
}

.aispp-backup-dropzone-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--aispp-text);
}

.aispp-backup-dropzone-sub {
  font-size: 11.5px;
  color: var(--aispp-muted);
}

.aispp-backup-paste {
  border: 1px solid var(--aispp-border-soft);
  border-radius: 10px;
  background: var(--aispp-surface);
  overflow: hidden;
}

.aispp-backup-paste-summary {
  list-style: none;
  padding: 8px 11px;
  font-size: 12px;
  font-weight: 600;
  color: var(--aispp-text);
  cursor: pointer;
  user-select: none;
  display: flex;
  align-items: center;
  gap: 6px;
}

.aispp-backup-paste-summary::-webkit-details-marker {
  display: none;
}

.aispp-backup-paste-body {
  border-top: 1px solid var(--aispp-border-soft);
  padding: 10px 11px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: #191a1e;
}

.aispp-backup-paste-textarea {
  width: 100%;
  min-height: 110px;
  max-height: 220px;
  resize: vertical;
  background: #131417;
  color: var(--aispp-text);
  border: 1px solid var(--aispp-border);
  border-radius: 8px;
  padding: 8px 10px;
  font-family: var(--aispp-mono);
  font-size: 11.5px;
  line-height: 1.4;
}

.aispp-backup-meta-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--aispp-surface);
  border: 1px solid #303238;
}

.aispp-backup-meta-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  font-size: 11.5px;
  color: var(--aispp-muted);
}

.aispp-backup-meta-val {
  color: var(--aispp-text);
  font-family: var(--aispp-mono);
  font-weight: 500;
}

.aispp-backup-foot {
  flex-shrink: 0;
  padding: 11px 16px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.aispp-backup-foot-summary {
  font-size: 11.5px;
  color: var(--aispp-muted);
  font-family: var(--aispp-mono);
}

.aispp-backup-foot-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.aispp-backup-empty {
  padding: 18px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--aispp-muted);
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
  border-radius: 10px;
}

/* Health Status Dot (Settings Drawer Footer) */
.aispp-health-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.aispp-health-dot.is-ok {
  background: var(--aispp-green);
  box-shadow: 0 0 6px rgba(129, 201, 149, 0.55);
}

.aispp-health-dot.is-warn {
  background: var(--aispp-amber);
  box-shadow: 0 0 6px rgba(253, 214, 99, 0.55);
}

.aispp-health-dot.is-error {
  background: var(--aispp-red);
  box-shadow: 0 0 6px rgba(242, 139, 130, 0.65);
}

/* Diagnostics Modal (<dialog>) */
dialog.aispp-health-dialog {
  width: min(640px, 94vw);
  max-height: min(88dvh, 780px);
  background: var(--aispp-bg);
  border: 1px solid var(--aispp-border);
  border-radius: 14px;
  box-shadow: 0 22px 58px rgba(0, 0, 0, 0.72);
  display: none;
  flex-direction: column;
  overflow: hidden;
}

dialog.aispp-health-dialog[open] {
  display: flex;
}

.aispp-health-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 13px 16px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
}

.aispp-health-head-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.aispp-health-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 7px;
}

.aispp-health-build-meta {
  font-family: var(--aispp-mono);
  font-size: 11px;
  color: var(--aispp-muted);
  white-space: nowrap;
}

.aispp-health-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.aispp-health-status-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.aispp-health-status-pill.is-ok {
  background: rgba(129, 201, 149, 0.16);
  border: 1px solid rgba(129, 201, 149, 0.4);
  color: var(--aispp-green);
}

.aispp-health-status-pill.is-warn {
  background: rgba(253, 214, 99, 0.15);
  border: 1px solid rgba(253, 214, 99, 0.45);
  color: var(--aispp-amber);
}

.aispp-health-status-pill.is-error {
  background: rgba(242, 139, 130, 0.16);
  border: 1px solid rgba(242, 139, 130, 0.48);
  color: var(--aispp-red);
}

.aispp-health-tabs {
  flex-shrink: 0;
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
  padding: 9px 16px;
  background: #1a1b1f;
  border-bottom: 1px solid var(--aispp-border-soft);
}

.aispp-health-tab {
  background: var(--aispp-surface);
  color: var(--aispp-muted);
  border: 1px solid var(--aispp-border);
  border-radius: 8px;
  padding: 7px 10px;
  font-family: var(--aispp-font);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.aispp-health-tab:hover {
  background: var(--aispp-surface-2);
  color: var(--aispp-text);
}

.aispp-health-tab.is-active {
  background: rgba(138, 180, 248, 0.16);
  border-color: var(--aispp-accent);
  color: var(--aispp-accent);
}

.aispp-health-tab:focus-visible,
.aispp-health-snapshot-summary:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 2px;
}

.aispp-health-history-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.aispp-health-history-note {
  flex: 1;
  min-width: 200px;
  font-size: 11.5px;
  color: var(--aispp-muted);
  line-height: 1.35;
}

.aispp-health-history-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.aispp-health-sev-pill {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.03em;
  font-family: var(--aispp-mono);
}

.aispp-health-sev-pill.is-warn {
  background: rgba(253, 214, 99, 0.18);
  border: 1px solid rgba(253, 214, 99, 0.45);
  color: var(--aispp-amber);
}

.aispp-health-sev-pill.is-error {
  background: rgba(242, 139, 130, 0.18);
  border: 1px solid rgba(242, 139, 130, 0.48);
  color: var(--aispp-red);
}

.aispp-health-source-id {
  font-family: var(--aispp-mono);
  font-size: 10.5px;
  color: var(--aispp-muted);
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid var(--aispp-border-soft);
  border-radius: 5px;
  padding: 0 5px;
  line-height: 1.45;
}

.aispp-health-state-chip {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
}

.aispp-health-state-chip.is-active {
  background: rgba(242, 139, 130, 0.16);
  color: var(--aispp-red);
}

.aispp-health-state-chip.is-past {
  background: rgba(255, 255, 255, 0.06);
  color: var(--aispp-muted);
}

.aispp-health-snapshot-details {
  margin-top: 4px;
  border: 1px solid var(--aispp-border-soft);
  border-radius: 7px;
  background: #141519;
  overflow: hidden;
}

.aispp-health-snapshot-summary {
  padding: 5px 8px;
  font-size: 11px;
  font-weight: 600;
  color: var(--aispp-accent);
  cursor: pointer;
  user-select: none;
}

.aispp-health-snapshot-pre {
  margin: 0;
  padding: 7px 9px;
  border-top: 1px solid var(--aispp-border-soft);
  font-family: var(--aispp-mono);
  font-size: 10.5px;
  line-height: 1.4;
  color: var(--aispp-muted);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 180px;
  overflow-y: auto;
}

.aispp-health-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.aispp-health-meta-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.aispp-health-meta-text {
  font-size: 11.5px;
  color: var(--aispp-muted);
  font-family: var(--aispp-mono);
}

.aispp-health-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.aispp-health-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.aispp-health-section-title {
  margin: 0;
  font-size: 11.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--aispp-muted);
}

.aispp-health-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.aispp-health-row {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--aispp-surface);
  border: 1px solid #303238;
}

.aispp-health-row.is-warn {
  border-color: rgba(253, 214, 99, 0.42);
  background: rgba(253, 214, 99, 0.05);
}

.aispp-health-row.is-error {
  border-color: rgba(242, 139, 130, 0.48);
  background: rgba(242, 139, 130, 0.06);
}

.aispp-health-row.is-skipped,
.aispp-health-row.is-dismissed {
  opacity: 0.65;
}

.aispp-health-row-icon {
  font-size: 13px;
  line-height: 1.3;
  flex-shrink: 0;
}

.aispp-health-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.aispp-health-row-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.aispp-health-row-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--aispp-text);
  word-break: break-word;
}

.aispp-health-row-meta {
  font-size: 11px;
  color: var(--aispp-muted);
  font-family: var(--aispp-mono);
}

.aispp-health-row-detail {
  font-size: 11.5px;
  color: var(--aispp-muted);
  line-height: 1.35;
  word-break: break-word;
}

.aispp-health-row-hint {
  font-size: 11px;
  color: var(--aispp-accent);
  font-family: var(--aispp-mono);
  line-height: 1.35;
  word-break: break-word;
}

.aispp-health-tag {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  background: #2b2d33;
  color: var(--aispp-muted);
}

.aispp-health-count-pill {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  font-family: var(--aispp-mono);
  background: rgba(253, 214, 99, 0.18);
  color: var(--aispp-amber);
}

.aispp-health-empty {
  padding: 14px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--aispp-muted);
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
  border-radius: 10px;
}

.aispp-health-foot {
  flex-shrink: 0;
  padding: 10px 16px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
  font-size: 11px;
  color: var(--aispp-muted);
  line-height: 1.35;
}

.aispp-health-privacy {
  display: block;
}

/* Command Palette (<dialog>, Alt+K) */
dialog.aispp-cmd-dialog {
  margin: min(12vh, 96px) auto auto;
  width: min(560px, 92vw);
  max-height: min(74dvh, 560px);
  background: rgba(24, 25, 29, 0.98);
  backdrop-filter: blur(14px);
  border: 1px solid var(--aispp-border);
  border-radius: 14px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.72);
  display: none;
  flex-direction: column;
  overflow: hidden;
}

dialog.aispp-cmd-dialog[open] {
  display: flex;
}

.aispp-cmd-search-wrap {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f24;
}

.aispp-cmd-search-icon {
  font-size: 14px;
  color: var(--aispp-accent);
  flex-shrink: 0;
  line-height: 1;
}

.aispp-cmd-input {
  flex: 1;
  min-width: 0;
  background: transparent;
  color: var(--aispp-text);
  border: none;
  outline: none;
  font-family: var(--aispp-font);
  font-size: 14px;
  line-height: 1.4;
}

.aispp-cmd-input::placeholder {
  color: var(--aispp-muted);
}

.aispp-cmd-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.aispp-cmd-group-label {
  padding: 6px 10px 3px;
  font-size: 10.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--aispp-muted);
  user-select: none;
}

.aispp-cmd-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--aispp-text);
  font-family: var(--aispp-font);
  text-align: left;
  cursor: pointer;
  transition: background 0.1s ease, border-color 0.1s ease;
}

.aispp-cmd-item.has-snippet {
  align-items: flex-start;
}

.aispp-cmd-item:hover {
  background: rgba(255, 255, 255, 0.05);
}

.aispp-cmd-item.is-active {
  background: rgba(138, 180, 248, 0.16);
  border-color: rgba(138, 180, 248, 0.42);
}

.aispp-cmd-item-icon {
  width: 20px;
  text-align: center;
  font-size: 14px;
  line-height: 1.2;
  flex-shrink: 0;
}

.aispp-cmd-item.has-snippet .aispp-cmd-item-icon {
  margin-top: 1px;
}

.aispp-cmd-item-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.aispp-cmd-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.aispp-cmd-item-label {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--aispp-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-cmd-item-sub {
  font-size: 11px;
  color: var(--aispp-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-cmd-item-snippet {
  font-size: 11.5px;
  color: var(--aispp-muted);
  line-height: 1.38;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.aispp-cmd-mark {
  background: rgba(138, 180, 248, 0.24);
  color: var(--aispp-text);
  border-radius: 3px;
  padding: 0 2px;
  font-weight: 600;
}

.aispp-cmd-item-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.aispp-cmd-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid var(--aispp-border-soft);
  color: var(--aispp-muted);
  font-size: 10px;
  font-weight: 600;
  line-height: 1.35;
  white-space: nowrap;
}

.aispp-cmd-kbd {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 5px;
  background: #272930;
  border: 1px solid #3f424b;
  color: var(--aispp-muted);
  font-family: var(--aispp-mono);
  font-size: 10.5px;
  line-height: 1.2;
  white-space: nowrap;
}

.aispp-cmd-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.03em;
}

.aispp-cmd-pill--on {
  background: rgba(129, 201, 149, 0.16);
  border: 1px solid rgba(129, 201, 149, 0.4);
  color: var(--aispp-green);
}

.aispp-cmd-pill--off {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid var(--aispp-border);
  color: var(--aispp-muted);
}

.aispp-cmd-empty {
  padding: 26px 14px;
  text-align: center;
  font-size: 12.5px;
  color: var(--aispp-muted);
}

.aispp-cmd-foot {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
  font-size: 11px;
  color: var(--aispp-muted);
}

.aispp-cmd-foot-hints {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
`;
