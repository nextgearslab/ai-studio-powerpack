export const VOICE_CHAT_CSS = `
@keyframes aispp-vc-pulse-red {
  0%, 100% { box-shadow: 0 0 0 0 rgba(242, 139, 130, 0.7); }
  50% { box-shadow: 0 0 0 5px rgba(242, 139, 130, 0); }
}

@keyframes aispp-vc-pulse-blue {
  0%, 100% { box-shadow: 0 0 0 0 rgba(138, 180, 248, 0.7); }
  50% { box-shadow: 0 0 0 5px rgba(138, 180, 248, 0); }
}

@keyframes aispp-vc-pulse-amber {
  0%, 100% { box-shadow: 0 0 0 0 rgba(253, 214, 99, 0.7); }
  50% { box-shadow: 0 0 0 5px rgba(253, 214, 99, 0); }
}

/* Floating Voice Pill */
.aispp-vc-pill {
  position: fixed;
  bottom: 184px;
  right: 16px;
  z-index: 2147483629;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 7px 4px 5px;
  border-radius: 999px;
  background: rgba(24, 25, 28, 0.94);
  backdrop-filter: blur(10px);
  color: var(--aispp-text);
  border: 1px solid var(--aispp-border);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
  font-family: var(--aispp-font);
  font-size: 12px;
  line-height: 1;
  user-select: none;
  touch-action: none;
  max-width: calc(100vw - 24px);
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}

.aispp-vc-pill:hover {
  border-color: #5f6368;
}

.aispp-vc-pill.is-off {
  padding: 3px 5px 3px 4px;
  gap: 3px;
}

.aispp-vc-pill.is-listening {
  border-color: rgba(242, 139, 130, 0.72);
  box-shadow: 0 0 0 1px rgba(242, 139, 130, 0.2), 0 6px 22px rgba(0, 0, 0, 0.48);
}

.aispp-vc-pill.is-speaking {
  border-color: rgba(138, 180, 248, 0.65);
  box-shadow: 0 0 0 1px rgba(138, 180, 248, 0.16), 0 6px 20px rgba(0, 0, 0, 0.46);
}

.aispp-vc-pill.is-waiting {
  border-color: rgba(253, 214, 99, 0.55);
}

.aispp-vc-drag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--aispp-muted);
  cursor: grab;
  padding: 4px 2px 4px 3px;
  border-radius: 6px;
  flex-shrink: 0;
  touch-action: none;
}

.aispp-vc-drag:hover {
  color: var(--aispp-text);
}

.aispp-vc-drag:active {
  cursor: grabbing;
}

.aispp-vc-body {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.aispp-vc-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: #6c7078;
}

.aispp-vc-dot.is-ready {
  background: var(--aispp-green);
  box-shadow: 0 0 6px rgba(129, 201, 149, 0.6);
}

.aispp-vc-dot.is-listening {
  background: var(--aispp-red);
  animation: aispp-vc-pulse-red 1.4s ease-in-out infinite;
}

.aispp-vc-dot.is-speaking {
  background: var(--aispp-accent);
  animation: aispp-vc-pulse-blue 1.5s ease-in-out infinite;
}

.aispp-vc-dot.is-waiting {
  background: var(--aispp-amber);
  animation: aispp-vc-pulse-amber 1.6s ease-in-out infinite;
}

.aispp-vc-on-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px 0 6px;
  border-radius: 999px;
  border: none;
  background: transparent;
  color: var(--aispp-muted);
  font-family: var(--aispp-font);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s ease, color 0.14s ease;
}

.aispp-vc-on-chip:hover {
  background: rgba(255, 255, 255, 0.08);
  color: var(--aispp-text);
}

.aispp-vc-status-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 4px 0 2px;
  min-width: 0;
}

.aispp-vc-status {
  font-size: 12px;
  font-weight: 600;
  color: var(--aispp-text);
  white-space: nowrap;
}

.aispp-vc-pill.is-listening .aispp-vc-status {
  color: #f6aea9;
}

.aispp-vc-pill.is-speaking .aispp-vc-status {
  color: #aecbfa;
}

.aispp-vc-pill.is-waiting .aispp-vc-status {
  color: #fde293;
}

.aispp-vc-sep {
  width: 1px;
  height: 16px;
  background: var(--aispp-border-soft);
  flex-shrink: 0;
}

.aispp-vc-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid #3c4048;
  background: #25272d;
  color: var(--aispp-text);
  font-family: var(--aispp-font);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease, opacity 0.14s ease;
}

.aispp-vc-btn:hover:not(:disabled) {
  background: #30333b;
  border-color: #555964;
}

.aispp-vc-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.aispp-vc-btn.is-danger {
  background: rgba(242, 139, 130, 0.16);
  border-color: rgba(242, 139, 130, 0.58);
  color: #f6aea9;
}

.aispp-vc-btn.is-danger:hover:not(:disabled) {
  background: rgba(242, 139, 130, 0.26);
  border-color: rgba(242, 139, 130, 0.82);
  color: #ffe2df;
}

.aispp-vc-btn.is-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--aispp-muted);
  padding: 0 7px;
}

.aispp-vc-btn.is-ghost:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  border-color: transparent;
  color: var(--aispp-text);
}

.aispp-vc-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--aispp-muted);
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.14s ease, color 0.14s ease;
}

.aispp-vc-icon-btn:hover {
  background: rgba(255, 255, 255, 0.09);
  color: var(--aispp-text);
}

.aispp-vc-on-chip:focus-visible,
.aispp-vc-btn:focus-visible,
.aispp-vc-icon-btn:focus-visible,
.aispp-vc-select:focus-visible,
.aispp-vc-range:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 2px;
}

/* Centered Voice Chat Settings Modal (<dialog>) */
dialog.aispp-vc-dialog {
  width: min(480px, 94vw);
  max-height: min(86dvh, 680px);
  background: var(--aispp-bg);
  border: 1px solid var(--aispp-border);
  border-radius: 14px;
  box-shadow: 0 22px 58px rgba(0, 0, 0, 0.72);
  display: none;
  flex-direction: column;
  overflow: hidden;
}

dialog.aispp-vc-dialog[open] {
  display: flex;
}

.aispp-vc-modal-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
}

.aispp-vc-modal-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--aispp-text);
}

.aispp-vc-modal-intro {
  flex-shrink: 0;
  padding: 10px 16px;
  background: rgba(138, 180, 248, 0.07);
  border-bottom: 1px solid var(--aispp-border-soft);
  font-size: 12px;
  line-height: 1.45;
  color: #cbd5e1;
}

.aispp-vc-modal-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.22) transparent;
  padding: 12px 16px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.aispp-vc-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 10px;
  border-radius: 10px;
  background: var(--aispp-surface);
  border: 1px solid #2e3037;
}

.aispp-vc-setting-col {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--aispp-surface);
  border: 1px solid #2e3037;
}

.aispp-vc-setting-meta {
  flex: 1;
  min-width: 0;
}

.aispp-vc-setting-label {
  display: block;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--aispp-text);
  line-height: 1.3;
}

.aispp-vc-setting-sub {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  color: var(--aispp-muted);
  line-height: 1.35;
}

.aispp-vc-slider-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.aispp-vc-range {
  width: 112px;
  accent-color: var(--aispp-accent);
  cursor: pointer;
  margin: 0;
}

.aispp-vc-readout {
  font-family: var(--aispp-mono);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
  color: var(--aispp-accent);
  min-width: 38px;
  text-align: right;
}

.aispp-vc-select {
  width: 100%;
  background: #131417;
  color: var(--aispp-text);
  border: 1px solid var(--aispp-border);
  border-radius: 8px;
  padding: 6px 9px;
  font-family: var(--aispp-font);
  font-size: 12px;
}

.aispp-vc-modal-foot {
  flex-shrink: 0;
  padding: 10px 16px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

@media (prefers-reduced-motion: reduce) {
  .aispp-vc-dot.is-listening,
  .aispp-vc-dot.is-speaking,
  .aispp-vc-dot.is-waiting {
    animation: none;
  }
}
`;
