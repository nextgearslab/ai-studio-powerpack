export const HANDOFF_WORKFLOW_CSS = `
dialog.aispp-handoff-dialog {
  width: min(560px, 94vw);
  max-height: min(88dvh, 780px);
  background: var(--aispp-bg);
  border: 1px solid var(--aispp-border);
  border-radius: 14px;
  box-shadow: 0 20px 56px rgba(0, 0, 0, 0.68);
  display: none;
  flex-direction: column;
  overflow: hidden;
}

dialog.aispp-handoff-dialog[open] {
  display: flex;
}

.aispp-handoff-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
}

.aispp-handoff-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
}

.aispp-handoff-body {
  flex: 1;
  min-height: 0;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.aispp-handoff-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--aispp-text);
  margin-bottom: 5px;
  display: block;
}

.aispp-handoff-hint {
  font-size: 11px;
  color: var(--aispp-muted);
  margin-top: 3px;
  line-height: 1.35;
}

.aispp-handoff-seg {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}

.aispp-handoff-seg-btn {
  background: var(--aispp-surface);
  color: var(--aispp-muted);
  border: 1px solid var(--aispp-border);
  border-radius: 8px;
  padding: 7px 8px;
  font-family: var(--aispp-font);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.aispp-handoff-seg-btn:hover {
  background: var(--aispp-surface-2);
  color: var(--aispp-text);
}

.aispp-handoff-seg-btn.is-active {
  background: rgba(138, 180, 248, 0.16);
  border-color: var(--aispp-accent);
  color: var(--aispp-accent);
  font-weight: 600;
}

.aispp-handoff-seg-btn:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 2px;
}

.aispp-handoff-dialog .aispp-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  pointer-events: none;
}

.aispp-handoff-editor {
  border: 1px solid var(--aispp-border-soft);
  border-radius: 10px;
  background: var(--aispp-surface);
  overflow: hidden;
}

.aispp-handoff-editor-summary {
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 11px;
  cursor: pointer;
  user-select: none;
  font-size: 12px;
  font-weight: 600;
  color: var(--aispp-text);
  transition: background 0.14s ease;
}

.aispp-handoff-editor-summary::-webkit-details-marker {
  display: none;
}

.aispp-handoff-editor-summary:hover {
  background: var(--aispp-surface-2);
}

.aispp-handoff-editor-summary:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: -2px;
}

.aispp-handoff-editor-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.aispp-handoff-editor-chevron {
  display: inline-block;
  font-size: 10px;
  color: var(--aispp-muted);
  transition: transform 0.14s ease;
}

.aispp-handoff-editor[open] .aispp-handoff-editor-chevron {
  transform: rotate(90deg);
}

.aispp-handoff-editor-badge {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: 999px;
  background: #2b2d33;
  color: var(--aispp-muted);
}

.aispp-handoff-editor-badge.is-override {
  background: rgba(138, 180, 248, 0.16);
  color: var(--aispp-accent);
}

.aispp-handoff-editor-badge.is-dirty {
  background: rgba(253, 214, 99, 0.16);
  color: var(--aispp-amber);
}

.aispp-handoff-editor-panel {
  border-top: 1px solid var(--aispp-border-soft);
  padding: 10px 11px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: #191a1e;
}

.aispp-handoff-prompt-editor {
  width: 100%;
  min-height: 150px;
  height: 210px;
  max-height: 360px;
  resize: vertical;
  background: #131417;
  color: var(--aispp-text);
  border: 1px solid var(--aispp-border);
  border-radius: 8px;
  padding: 8px 10px;
  font-family: var(--aispp-mono);
  font-size: 11.5px;
  line-height: 1.45;
}

.aispp-handoff-prompt-editor:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 2px;
}

.aispp-handoff-editor-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.aispp-handoff-editor-status {
  font-size: 11px;
  color: var(--aispp-muted);
  line-height: 1.3;
}

.aispp-handoff-editor-status.is-dirty {
  color: var(--aispp-amber);
}

.aispp-handoff-editor-status.is-saved {
  color: var(--aispp-green);
}

.aispp-handoff-editor-status.is-override {
  color: var(--aispp-accent);
}

.aispp-handoff-editor-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.aispp-handoff-note {
  width: 100%;
  min-height: 68px;
  max-height: 180px;
  resize: vertical;
  background: #131417;
  color: var(--aispp-text);
  border: 1px solid var(--aispp-border);
  border-radius: 8px;
  padding: 8px 10px;
  font-family: var(--aispp-font);
  font-size: 12px;
  line-height: 1.45;
}

.aispp-handoff-note:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 2px;
}

.aispp-handoff-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
}

.aispp-handoff-toggle-copy {
  flex: 1;
  min-width: 0;
}

.aispp-handoff-toggle-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--aispp-text);
}

.aispp-handoff-rename-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 11px;
  border-radius: 10px;
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
}

.aispp-handoff-rename-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.aispp-handoff-rename-detail {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-top: 8px;
  border-top: 1px solid var(--aispp-border-soft);
}

.aispp-handoff-rename-detail[hidden] {
  display: none;
}

.aispp-handoff-rename-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.aispp-handoff-rename-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--aispp-text);
  white-space: nowrap;
}

.aispp-handoff-rename-input {
  flex: 1;
  min-width: 0;
  max-width: 220px;
  background: #131417;
  color: var(--aispp-text);
  border: 1px solid var(--aispp-border);
  border-radius: 7px;
  padding: 5px 8px;
  font-family: var(--aispp-mono);
  font-size: 11.5px;
}

.aispp-handoff-rename-input:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 1px;
}

.aispp-handoff-rename-preview {
  font-size: 11px;
  color: var(--aispp-muted);
  font-family: var(--aispp-mono);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-handoff-rename-preview.is-warn {
  color: var(--aispp-amber);
}

.aispp-handoff-foot {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 11px 16px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
}

.aispp-handoff-history {
  border-top: 1px solid var(--aispp-border-soft);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.aispp-handoff-history-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--aispp-muted);
}

.aispp-handoff-history-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 165px;
  overflow-y: auto;
}

.aispp-handoff-history-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
}

.aispp-handoff-history-meta {
  flex: 1;
  min-width: 0;
}

.aispp-handoff-history-title {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--aispp-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-handoff-history-sub {
  font-size: 10.5px;
  color: var(--aispp-muted);
  font-family: var(--aispp-mono);
}

.aispp-handoff-empty {
  font-size: 11.5px;
  color: var(--aispp-muted);
  padding: 4px 2px;
}

/* Live 6-step Floating Progress Panel */
.aispp-handoff-progress {
  position: fixed;
  bottom: 66px;
  right: 336px;
  z-index: 2147483632;
  width: min(340px, 92vw);
  padding: 12px 13px;
  border-radius: 12px;
  background: rgba(24, 25, 28, 0.96);
  backdrop-filter: blur(12px);
  border: 1px solid var(--aispp-border);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.aispp-handoff-progress-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
  font-weight: 600;
}

.aispp-handoff-progress-elapsed {
  font-family: var(--aispp-mono);
  font-size: 11px;
  color: var(--aispp-muted);
}

.aispp-handoff-steps {
  display: flex;
  gap: 4px;
}

.aispp-handoff-step-bar {
  flex: 1;
  height: 4px;
  border-radius: 999px;
  background: #303238;
  transition: background 0.18s ease;
}

.aispp-handoff-step-bar.is-done {
  background: var(--aispp-green);
}

.aispp-handoff-step-bar.is-active {
  background: var(--aispp-accent);
}

.aispp-handoff-step-bar.is-error {
  background: var(--aispp-red);
}

.aispp-handoff-progress-msg {
  font-size: 11.5px;
  color: var(--aispp-muted);
  line-height: 1.35;
}

.aispp-handoff-live-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
}

.aispp-handoff-live-toggle[hidden] {
  display: none;
}

.aispp-handoff-live-toggle-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.aispp-handoff-live-toggle-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--aispp-text);
  cursor: pointer;
}

.aispp-handoff-live-toggle-status {
  font-size: 10.5px;
  color: var(--aispp-muted);
}

.aispp-handoff-live-toggle-status.is-on {
  color: var(--aispp-accent);
}

.aispp-handoff-limit-box {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border-radius: 9px;
  background: rgba(242, 139, 130, 0.08);
  border: 1px solid rgba(242, 139, 130, 0.35);
}

.aispp-handoff-limit-box[hidden] {
  display: none;
}

.aispp-handoff-limit-detail {
  font-size: 11px;
  color: var(--aispp-text);
  line-height: 1.35;
}

.aispp-handoff-limit-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.aispp-handoff-limit-field-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--aispp-muted);
}

.aispp-handoff-fallback-select {
  width: 100%;
  font-size: 11.5px;
  padding: 5px 8px;
}

.aispp-handoff-limit-error {
  font-size: 11px;
  color: var(--aispp-amber);
  line-height: 1.35;
}

.aispp-handoff-limit-error[hidden] {
  display: none;
}

.aispp-handoff-limit-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 6px;
}

.aispp-handoff-progress .aispp-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  pointer-events: none;
}

.aispp-handoff-progress-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 6px;
}
`;
