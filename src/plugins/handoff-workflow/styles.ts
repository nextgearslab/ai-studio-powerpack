export const HANDOFF_WORKFLOW_CSS = `
dialog.aispp-handoff-dialog {
  width: min(490px, 94vw);
  max-height: min(86dvh, 720px);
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
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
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

.aispp-handoff-foot {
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

/* Live 5-step Floating Progress Panel */
.aispp-handoff-progress {
  position: fixed;
  bottom: 66px;
  right: 336px;
  z-index: 2147483632;
  width: min(320px, 90vw);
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

.aispp-handoff-progress-msg {
  font-size: 11.5px;
  color: var(--aispp-muted);
  line-height: 1.35;
}

.aispp-handoff-progress-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}
`;
