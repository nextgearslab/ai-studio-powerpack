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
  right: 336px;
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
  min-width: 204px;
  max-width: 280px;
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

.aispp-quick-menu[hidden] {
  display: none;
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
  padding: 8px 10px;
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
`;
