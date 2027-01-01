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
  flex: 1 1 auto;
  min-height: 0;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.22) transparent;
}

.aispp-handoff-body > * {
  flex-shrink: 0;
}

.aispp-handoff-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--aispp-text);
  margin-bottom: 5px;
  display: block;
}

.aispp-handoff-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 5px;
}

.aispp-handoff-label-row .aispp-handoff-label {
  margin-bottom: 0;
}

.aispp-handoff-draft-controls {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.aispp-handoff-draft-controls[hidden] {
  display: none;
}

.aispp-handoff-draft-badge {
  font-size: 10.5px;
  font-weight: 500;
  color: var(--aispp-green);
  opacity: 0.9;
}

.aispp-handoff-draft-clear {
  background: transparent;
  color: var(--aispp-muted);
  border: 1px solid var(--aispp-border);
  border-radius: 5px;
  padding: 1px 6px;
  font-family: var(--aispp-font);
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
  line-height: 1.4;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.aispp-handoff-draft-clear:hover {
  background: rgba(255, 255, 255, 0.08);
  color: var(--aispp-text);
  border-color: #5f6368;
}

.aispp-handoff-draft-clear:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 2px;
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
  flex-shrink: 0;
  border: 1px solid var(--aispp-border-soft);
  border-radius: 10px;
  background: var(--aispp-surface);
}

.aispp-handoff-editor-summary {
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 11px;
  border-radius: 9px;
  cursor: pointer;
  user-select: none;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--aispp-text);
  transition: background 0.14s ease;
}

.aispp-handoff-editor[open] .aispp-handoff-editor-summary {
  border-radius: 9px 9px 0 0;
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
  min-width: 0;
}

.aispp-handoff-editor-chevron {
  display: inline-block;
  flex-shrink: 0;
  font-size: 10px;
  color: var(--aispp-muted);
  transition: transform 0.14s ease;
}

.aispp-handoff-editor[open] .aispp-handoff-editor-chevron {
  transform: rotate(90deg);
}

.aispp-handoff-editor-badge {
  flex-shrink: 0;
  white-space: nowrap;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.35;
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
  border-radius: 0 0 9px 9px;
  padding: 10px 11px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: #191a1e;
}

.aispp-handoff-prompt-editor {
  flex-shrink: 0;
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
  flex-shrink: 0;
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
  flex-shrink: 0;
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
  flex-shrink: 0;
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

.aispp-handoff-foot-lineage-btn {
  margin-right: auto;
}

.aispp-handoff-history {
  flex-shrink: 0;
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
  gap: 8px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--aispp-muted);
}

.aispp-handoff-history-head .aispp-btn {
  flex-shrink: 0;
}

.aispp-handoff-history-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.aispp-handoff-history-item {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
}

.aispp-handoff-history-item .aispp-btn {
  flex-shrink: 0;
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

/* =========================================================================
   Chat Lineage: Quick-Jump Popover
   ========================================================================= */
.aispp-lineage-popover {
  position: fixed;
  z-index: 2147483636;
  width: min(376px, calc(100vw - 20px));
  max-height: min(460px, calc(100dvh - 24px));
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 11px 12px;
  border-radius: 13px;
  background: rgba(24, 25, 29, 0.98);
  backdrop-filter: blur(14px);
  border: 1px solid var(--aispp-border);
  box-shadow: 0 14px 38px rgba(0, 0, 0, 0.62);
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.aispp-lineage-pop-chain-name {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--aispp-accent);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-top: -3px;
}

.aispp-lineage-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.aispp-lineage-pop-title-group {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex-wrap: wrap;
}

.aispp-lineage-pop-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--aispp-text);
}

.aispp-lineage-step-chip {
  font-size: 10.5px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(138, 180, 248, 0.14);
  color: var(--aispp-accent);
  white-space: nowrap;
}

.aispp-lineage-jump-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.aispp-lineage-jump-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 9px;
  border-radius: 8px;
  background: var(--aispp-surface-2);
  border: 1px solid var(--aispp-border);
  color: var(--aispp-text);
  font-size: 11.5px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.aispp-lineage-jump-btn:hover {
  background: #353842;
  border-color: #5f6368;
}

.aispp-lineage-jump-btn.is-accent {
  background: linear-gradient(135deg, rgba(99, 102, 241, 0.24), rgba(56, 189, 248, 0.2));
  border-color: rgba(125, 211, 252, 0.58);
  color: #e0f2fe;
  font-weight: 600;
}

.aispp-lineage-jump-btn.is-accent:hover {
  background: linear-gradient(135deg, rgba(99, 102, 241, 0.36), rgba(56, 189, 248, 0.3));
  border-color: rgba(147, 197, 253, 0.85);
}

.aispp-lineage-jump-btn:focus-visible,
.aispp-lineage-pop-row:focus-visible,
.aispp-lineage-tl-link:focus-visible,
.aispp-lineage-tl-copy:focus-visible,
.aispp-lineage-chain-item:focus-visible,
.aispp-lineage-node-title:focus-visible,
.aispp-lineage-open-link:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 2px;
}

.aispp-lineage-timeline {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 280px;
  overflow-y: auto;
  overscroll-behavior: contain;
  border-top: 1px solid var(--aispp-border-soft);
  padding-top: 8px;
  padding-right: 2px;
}

.aispp-lineage-tl-item {
  position: relative;
  display: flex;
  align-items: stretch;
  gap: 8px;
  padding: 5px 6px;
  border-radius: 8px;
  transition: background 0.13s ease;
}

.aispp-lineage-tl-item:hover {
  background: rgba(255, 255, 255, 0.04);
}

.aispp-lineage-tl-item.is-current {
  background: rgba(56, 189, 248, 0.1);
}

.aispp-lineage-tl-item.is-latest {
  background: rgba(129, 201, 149, 0.09);
  box-shadow: inset 0 0 0 1px rgba(129, 201, 149, 0.22);
}

.aispp-lineage-tl-rail {
  position: relative;
  width: 14px;
  flex-shrink: 0;
  display: flex;
  justify-content: center;
}

.aispp-lineage-tl-rail::before {
  content: '';
  position: absolute;
  top: -5px;
  bottom: -5px;
  left: 50%;
  width: 2px;
  transform: translateX(-50%);
  background: #353946;
}

.aispp-lineage-tl-item:first-child .aispp-lineage-tl-rail::before {
  top: 11px;
}

.aispp-lineage-tl-item:last-child .aispp-lineage-tl-rail::before {
  bottom: calc(100% - 11px);
}

.aispp-lineage-tl-item:only-child .aispp-lineage-tl-rail::before {
  display: none;
}

.aispp-lineage-tl-dot {
  position: relative;
  z-index: 1;
  width: 8px;
  height: 8px;
  margin-top: 6px;
  border-radius: 50%;
  background: #5f6678;
  border: 2px solid #18191d;
  flex-shrink: 0;
}

.aispp-lineage-tl-dot.is-current {
  width: 10px;
  height: 10px;
  margin-top: 5px;
  background: #7dd3fc;
  box-shadow: 0 0 8px rgba(125, 211, 252, 0.85);
}

.aispp-lineage-tl-dot.is-latest {
  width: 10px;
  height: 10px;
  margin-top: 5px;
  background: var(--aispp-green);
  box-shadow: 0 0 8px rgba(129, 201, 149, 0.78);
}

.aispp-lineage-tl-content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.aispp-lineage-tl-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.aispp-lineage-tl-link {
  flex: 1;
  min-width: 0;
  color: var(--aispp-text);
  text-decoration: none;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-lineage-tl-link:hover {
  color: var(--aispp-accent);
  text-decoration: underline;
}

.aispp-lineage-tl-item.is-current .aispp-lineage-tl-link {
  color: #e0f2fe;
  font-weight: 600;
}

.aispp-lineage-tl-item.is-latest .aispp-lineage-tl-link {
  color: #dcfce7;
  font-weight: 600;
}

.aispp-lineage-tl-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.aispp-lineage-tl-copy {
  background: var(--aispp-surface-2);
  color: var(--aispp-muted);
  border: 1px solid var(--aispp-border);
  border-radius: 5px;
  padding: 1px 6px;
  font-family: var(--aispp-font);
  font-size: 10px;
  font-weight: 600;
  line-height: 1.4;
  cursor: pointer;
  transition: background 0.13s ease, color 0.13s ease, border-color 0.13s ease;
}

.aispp-lineage-tl-copy:hover {
  background: #353842;
  color: var(--aispp-text);
  border-color: var(--aispp-accent);
}

.aispp-lineage-tl-copy.is-copied {
  background: rgba(129, 201, 149, 0.16);
  border-color: rgba(129, 201, 149, 0.48);
  color: var(--aispp-green);
}

.aispp-lineage-tl-pills {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.aispp-lineage-tl-stats {
  font-size: 10px;
  font-family: var(--aispp-mono);
  color: var(--aispp-muted);
  white-space: nowrap;
}

.aispp-lineage-tl-note {
  font-size: 11px;
  color: var(--aispp-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.3;
}

.aispp-lineage-step-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 1px 6px;
  border-radius: 6px;
  background: rgba(138, 180, 248, 0.14);
  border: 1px solid rgba(138, 180, 248, 0.28);
  color: var(--aispp-accent);
  font-family: var(--aispp-mono);
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.35;
  flex-shrink: 0;
}

.aispp-lineage-step-badge.is-mini {
  padding: 0 5px;
  font-size: 10px;
}

.aispp-lineage-pop-section {
  display: flex;
  flex-direction: column;
  gap: 5px;
  border-top: 1px solid var(--aispp-border-soft);
  padding-top: 8px;
}

.aispp-lineage-pop-section-label {
  font-size: 10.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--aispp-muted);
}

.aispp-lineage-pop-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.aispp-lineage-pop-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
  color: var(--aispp-text);
  text-decoration: none;
  font-size: 12px;
  transition: background 0.13s ease, border-color 0.13s ease;
}

.aispp-lineage-pop-row:hover {
  background: var(--aispp-surface-2);
  border-color: rgba(138, 180, 248, 0.45);
}

.aispp-lineage-pop-row-title {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 500;
}

.aispp-lineage-pop-row-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.aispp-lineage-mini-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(138, 180, 248, 0.14);
  color: var(--aispp-accent);
}

.aispp-lineage-pop-row-meta {
  font-size: 10.5px;
  color: var(--aispp-muted);
  font-family: var(--aispp-mono);
  white-space: nowrap;
  flex-shrink: 0;
}

/* =========================================================================
   Chat Lineage: Full Visual Map <dialog>
   ========================================================================= */
dialog.aispp-lineage-dialog {
  width: min(940px, 94vw);
  height: min(760px, 88dvh);
  background: var(--aispp-bg);
  border: 1px solid var(--aispp-border);
  border-radius: 15px;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.72);
  display: none;
  flex-direction: column;
  overflow: hidden;
}

dialog.aispp-lineage-dialog[open] {
  display: flex;
}

.aispp-lineage-map-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 13px 16px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
}

.aispp-lineage-map-title-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.aispp-lineage-map-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 7px;
}

.aispp-lineage-stats {
  font-size: 11px;
  font-weight: 600;
  color: var(--aispp-muted);
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--aispp-surface-2);
  border: 1px solid var(--aispp-border-soft);
  white-space: nowrap;
}

.aispp-lineage-map-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.aispp-lineage-search {
  width: 260px;
  max-width: 52vw;
}

.aispp-lineage-link-panel {
  flex-shrink: 0;
  padding: 12px 16px;
  background: #1b1c21;
  border-bottom: 1px solid var(--aispp-border-soft);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.aispp-lineage-link-panel[hidden] {
  display: none;
}

.aispp-lineage-link-grid {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.aispp-lineage-link-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.aispp-lineage-link-label {
  width: 48px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--aispp-muted);
  flex-shrink: 0;
}

.aispp-lineage-link-input {
  flex: 2 1 240px;
  min-width: 180px;
}

.aispp-lineage-link-title-input {
  flex: 1 1 160px;
  min-width: 140px;
}

.aispp-lineage-link-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}

.aispp-lineage-link-error {
  margin-right: auto;
  font-size: 11.5px;
  color: var(--aispp-red);
}

.aispp-lineage-link-error[hidden] {
  display: none;
}

.aispp-lineage-main {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 270px 1fr;
}

.aispp-lineage-main[hidden] {
  display: none;
}

.aispp-lineage-sidebar {
  border-right: 1px solid var(--aispp-border-soft);
  background: #1a1b1f;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.aispp-lineage-chain-item {
  width: 100%;
  text-align: left;
  text-decoration: none;
  background: var(--aispp-surface);
  border: 1px solid var(--aispp-border-soft);
  border-radius: 10px;
  padding: 9px 10px;
  color: var(--aispp-text);
  font-family: var(--aispp-font);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 5px;
  transition: background 0.14s ease, border-color 0.14s ease;
}

.aispp-lineage-chain-subtitle {
  font-size: 11px;
  color: var(--aispp-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.25;
}

.aispp-lineage-chain-item:hover {
  background: var(--aispp-surface-2);
  border-color: #525660;
}

.aispp-lineage-chain-item.is-selected {
  background: rgba(138, 180, 248, 0.13);
  border-color: rgba(138, 180, 248, 0.65);
}

.aispp-lineage-chain-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.aispp-lineage-current-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #7dd3fc;
  box-shadow: 0 0 8px rgba(125, 211, 252, 0.8);
  flex-shrink: 0;
}

.aispp-lineage-chain-title {
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-lineage-chain-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.aispp-lineage-meta-pill {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.07);
  color: var(--aispp-muted);
}

.aispp-lineage-meta-pill.is-branch {
  background: rgba(129, 140, 248, 0.18);
  color: #c7d2fe;
}

.aispp-lineage-meta-pill.is-brief-match {
  background: rgba(253, 214, 99, 0.18);
  color: var(--aispp-amber);
}

.aispp-lineage-meta-pill.is-custom-name {
  background: rgba(138, 180, 248, 0.16);
  color: var(--aispp-accent);
}

.aispp-lineage-canvas-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 0 0 12px 0;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--aispp-border-soft);
  flex-wrap: wrap;
}

.aispp-lineage-summary-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 8px 10px;
  margin-bottom: 12px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--aispp-border-soft);
}

.aispp-lineage-node-stats {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.aispp-lineage-stat-chip {
  display: inline-flex;
  align-items: center;
  padding: 1.5px 7px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.08);
  color: var(--aispp-text);
  font-family: var(--aispp-mono);
  font-size: 10.5px;
  line-height: 1.4;
  white-space: nowrap;
}

.aispp-lineage-stat-chip.is-cost {
  background: rgba(129, 201, 149, 0.12);
  border-color: rgba(129, 201, 149, 0.3);
  color: var(--aispp-green);
}

.aispp-lineage-stat-chip.is-model {
  background: rgba(138, 180, 248, 0.12);
  border-color: rgba(138, 180, 248, 0.28);
  color: var(--aispp-accent);
}

.aispp-lineage-canvas-head.is-editing {
  flex-wrap: nowrap;
}

.aispp-lineage-canvas-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.aispp-lineage-canvas-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 600;
  color: var(--aispp-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-lineage-rename-input,
.aispp-lineage-note-input {
  flex: 1;
  min-width: 0;
}

.aispp-lineage-inline-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.aispp-lineage-chain-time {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--aispp-muted);
  font-family: var(--aispp-mono);
  white-space: nowrap;
}

.aispp-lineage-canvas {
  overflow: auto;
  overscroll-behavior: contain;
  padding: 16px 18px 24px;
  background: radial-gradient(circle at top right, rgba(99, 102, 241, 0.05), transparent 55%), var(--aispp-bg);
}

.aispp-lineage-tree {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.aispp-lineage-branch {
  position: relative;
}

.aispp-lineage-children {
  position: relative;
  margin-left: 22px;
  padding-left: 22px;
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.aispp-lineage-children > .aispp-lineage-branch::before {
  content: '';
  position: absolute;
  left: -22px;
  top: -10px;
  width: 22px;
  height: 36px;
  border-left: 2px solid #3c4252;
  border-bottom: 2px solid #3c4252;
  border-bottom-left-radius: 10px;
  pointer-events: none;
}

.aispp-lineage-children > .aispp-lineage-branch:not(:last-child)::after {
  content: '';
  position: absolute;
  left: -22px;
  top: 24px;
  bottom: -10px;
  border-left: 2px solid #3c4252;
  pointer-events: none;
}

.aispp-lineage-node-card {
  background: var(--aispp-surface);
  border: 1px solid #323640;
  border-radius: 11px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
}

.aispp-lineage-node-card:hover {
  border-color: #4f5565;
  background: #24262d;
}

.aispp-lineage-node-card.is-current {
  border-color: rgba(125, 211, 252, 0.78);
  box-shadow: 0 0 0 1px rgba(99, 102, 241, 0.35), 0 6px 20px rgba(56, 189, 248, 0.14);
  background: linear-gradient(180deg, rgba(56, 189, 248, 0.08), rgba(32, 33, 38, 0.98));
}

.aispp-lineage-node-card.is-match {
  border-color: var(--aispp-amber);
}

.aispp-lineage-node-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.aispp-lineage-node-heading {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1 1 200px;
}

.aispp-lineage-node-note {
  font-size: 11.5px;
  color: var(--aispp-muted);
  background: rgba(255, 255, 255, 0.03);
  border-left: 2px solid rgba(138, 180, 248, 0.45);
  border-radius: 0 6px 6px 0;
  padding: 4px 8px;
  line-height: 1.35;
  word-break: break-word;
}

.aispp-lineage-note-editor {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.aispp-lineage-brief-preview {
  margin-top: 2px;
  border-radius: 8px;
  border: 1px solid var(--aispp-border);
  background: #141519;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.aispp-lineage-brief-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1b1d23;
}

.aispp-lineage-brief-preview-meta {
  font-size: 11px;
  font-weight: 600;
  color: var(--aispp-muted);
  font-family: var(--aispp-mono);
}

.aispp-lineage-brief-body {
  margin: 0;
  padding: 9px 10px;
  max-height: 260px;
  overflow-y: auto;
  overscroll-behavior: contain;
  font-family: var(--aispp-mono);
  font-size: 11.5px;
  line-height: 1.48;
  color: var(--aispp-text);
  white-space: pre-wrap;
  word-break: break-word;
}

.aispp-lineage-node-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--aispp-text);
  text-decoration: none;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.aispp-lineage-node-title:hover {
  color: var(--aispp-accent);
  text-decoration: underline;
}

.aispp-lineage-node-pills {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.aispp-lineage-pill {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
  letter-spacing: 0.02em;
}

.aispp-lineage-pill.is-og {
  background: rgba(167, 139, 250, 0.18);
  color: #ddd6fe;
  border: 1px solid rgba(167, 139, 250, 0.35);
}

.aispp-lineage-pill.is-here {
  background: rgba(56, 189, 248, 0.22);
  color: #bae6fd;
  border: 1px solid rgba(125, 211, 252, 0.55);
}

.aispp-lineage-pill.is-latest {
  background: rgba(129, 201, 149, 0.16);
  color: var(--aispp-green);
  border: 1px solid rgba(129, 201, 149, 0.38);
}

.aispp-lineage-pill.is-transferred {
  background: rgba(255, 255, 255, 0.06);
  color: var(--aispp-muted);
  border: 1px solid var(--aispp-border-soft);
}

.aispp-lineage-pill.is-brief-match {
  background: rgba(253, 214, 99, 0.16);
  color: var(--aispp-amber);
  border: 1px solid rgba(253, 214, 99, 0.42);
}

.aispp-lineage-pill.is-micro {
  font-size: 9.5px;
  padding: 0 5px;
  line-height: 1.5;
}

.aispp-lineage-node-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.aispp-lineage-node-meta {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--aispp-muted);
}

.aispp-lineage-node-date,
.aispp-lineage-node-size {
  font-family: var(--aispp-mono);
  white-space: nowrap;
}

.aispp-lineage-node-tag {
  padding: 1px 6px;
  border-radius: 6px;
  background: rgba(138, 180, 248, 0.12);
  color: var(--aispp-accent);
  font-weight: 500;
}

.aispp-lineage-node-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.aispp-lineage-open-link {
  text-decoration: none;
}

.aispp-lineage-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 36px 24px;
  gap: 10px;
}

.aispp-lineage-empty[hidden] {
  display: none;
}

.aispp-lineage-empty-icon {
  font-size: 30px;
  opacity: 0.85;
}

.aispp-lineage-empty-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

.aispp-lineage-empty-copy {
  margin: 0;
  max-width: 420px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--aispp-muted);
}

.aispp-lineage-no-match {
  padding: 14px 10px;
  font-size: 12px;
  color: var(--aispp-muted);
}

@media (max-width: 720px) {
  .aispp-lineage-main {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(120px, 34%) 1fr;
  }

  .aispp-lineage-sidebar {
    border-right: none;
    border-bottom: 1px solid var(--aispp-border-soft);
  }

  .aispp-lineage-children {
    margin-left: 14px;
    padding-left: 16px;
  }

  .aispp-lineage-children > .aispp-lineage-branch::before,
  .aispp-lineage-children > .aispp-lineage-branch:not(:last-child)::after {
    left: -16px;
  }

  .aispp-lineage-children > .aispp-lineage-branch::before {
    width: 16px;
  }
}

/* =========================================================================
   History Page Organizer: Expandable Chain Popover (Shadow DOM)
   ========================================================================= */
.aispp-ho-popover {
  position: fixed;
  z-index: 2147483636;
  width: min(392px, calc(100vw - 20px));
  max-height: min(480px, calc(100dvh - 24px));
  border-radius: 13px;
  background: rgba(24, 25, 29, 0.98);
  backdrop-filter: blur(14px);
  border: 1px solid var(--aispp-border);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.64);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.aispp-ho-pop-head {
  flex-shrink: 0;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
}

.aispp-ho-pop-head-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.aispp-ho-pop-head-copy {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.aispp-ho-pop-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--aispp-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-ho-pop-subtitle {
  font-size: 11px;
  color: var(--aispp-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.25;
}

.aispp-ho-pop-summary {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  padding: 6px 12px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: rgba(255, 255, 255, 0.025);
}

.aispp-ho-pop-timeline {
  flex: 1;
  min-height: 0;
  max-height: 300px;
  border-top: none;
  padding: 8px 10px;
}

.aispp-ho-pop-pin {
  font-size: 10.5px;
  line-height: 1;
  flex-shrink: 0;
}

.aispp-ho-pop-step-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  line-height: 1.3;
}

.aispp-ho-pop-meta-sep {
  font-size: 10px;
  color: var(--aispp-muted);
  opacity: 0.7;
}

.aispp-ho-pop-foot {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 8px 10px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
}

/* ==================== Chat Tags Popovers & Dialog ==================== */
.aispp-tag-popover {
  position: fixed;
  z-index: 2147483645;
  width: 276px;
  max-width: calc(100vw - 20px);
  max-height: min(400px, calc(100vh - 20px));
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  background: #1f2025;
  border: 1px solid var(--aispp-border);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.65);
  color: var(--aispp-text);
  font-family: var(--aispp-font);
  overflow: hidden;
  pointer-events: auto;
}

.aispp-tag-popover.is-assign {
  width: 258px;
}

.aispp-tag-pop-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 9px 11px 6px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1b1c21;
}

.aispp-tag-pop-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--aispp-text);
  line-height: 1.25;
}

.aispp-tag-pop-caption {
  font-size: 10.5px;
  color: var(--aispp-accent);
  line-height: 1.25;
}

.aispp-tag-pop-section {
  display: flex;
  flex-direction: column;
  padding: 5px;
  gap: 2px;
}

.aispp-tag-pop-divider {
  height: 1px;
  background: var(--aispp-border-soft);
  flex-shrink: 0;
}

.aispp-tag-pop-search-wrap {
  padding: 7px 8px 4px;
}

.aispp-tag-pop-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px;
  overflow-y: auto;
  max-height: 220px;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.22) transparent;
}

.aispp-tag-pop-list.is-dialog-list {
  max-height: 260px;
  padding: 2px 0;
}

.aispp-tag-pop-empty {
  padding: 10px 8px;
  font-size: 11.5px;
  color: var(--aispp-muted);
  text-align: center;
}

.aispp-tag-pop-option {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--aispp-text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.aispp-tag-pop-option:hover {
  background: rgba(255, 255, 255, 0.07);
}

.aispp-tag-pop-option.is-selected {
  background: rgba(138, 180, 248, 0.12);
  color: #e8eaed;
}

.aispp-tag-pop-option:focus-visible,
.aispp-tag-pop-select:focus-visible,
.aispp-tag-pop-dot-btn:focus-visible,
.aispp-tag-pop-icon-btn:focus-visible,
.aispp-tag-pop-add-btn:focus-visible,
.aispp-tag-pop-create-opt:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: -1px;
}

.aispp-tag-pop-row {
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 2px 4px;
  border-radius: 8px;
  transition: background 0.12s ease;
}

.aispp-tag-pop-row:hover {
  background: rgba(255, 255, 255, 0.06);
}

.aispp-tag-pop-row.is-selected {
  background: rgba(138, 180, 248, 0.12);
}

.aispp-tag-pop-row.is-editing {
  background: rgba(255, 255, 255, 0.06);
  padding: 4px;
  gap: 4px;
}

.aispp-tag-pop-dot-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.aispp-tag-pop-dot-btn:hover {
  background: rgba(255, 255, 255, 0.1);
  border-color: rgba(255, 255, 255, 0.16);
}

.aispp-tag-pop-dot {
  width: 9px;
  height: 9px;
  border-radius: 999px;
  display: inline-block;
  flex-shrink: 0;
}

.aispp-tag-pop-select {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--aispp-text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}

.aispp-tag-pop-check {
  width: 13px;
  font-size: 11px;
  font-weight: 700;
  color: var(--aispp-accent);
  text-align: center;
  flex-shrink: 0;
}

.aispp-tag-pop-box {
  width: 15px;
  height: 15px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  background: rgba(255, 255, 255, 0.04);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10.5px;
  font-weight: 700;
  color: #0b1b34;
  flex-shrink: 0;
}

.aispp-tag-pop-box.is-checked,
.aispp-tag-pop-box.is-mixed {
  background: var(--aispp-accent);
  border-color: var(--aispp-accent);
}

.aispp-tag-pop-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aispp-tag-pop-count {
  font-size: 11px;
  color: var(--aispp-muted);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.aispp-tag-pop-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.aispp-tag-pop-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 22px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--aispp-muted);
  font-family: inherit;
  font-size: 11.5px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}

.aispp-tag-pop-icon-btn:hover {
  background: rgba(255, 255, 255, 0.1);
  color: var(--aispp-text);
}

.aispp-tag-pop-icon-btn.is-accent {
  color: var(--aispp-accent);
}

.aispp-tag-pop-icon-btn.is-danger:hover {
  color: #f28b82;
  background: rgba(242, 139, 130, 0.14);
}

.aispp-tag-pop-icon-btn.is-danger-confirm {
  color: #f28b82;
  background: rgba(242, 139, 130, 0.18);
  border-color: rgba(242, 139, 130, 0.5);
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 6px;
}

.aispp-tag-pop-rename-input,
.aispp-tag-pop-input {
  width: 100%;
  min-width: 0;
  height: 28px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--aispp-border);
  background: #141519;
  color: var(--aispp-text);
  font-family: inherit;
  font-size: 12px;
  outline: none;
  box-sizing: border-box;
  transition: border-color 0.12s ease;
}

.aispp-tag-pop-rename-input {
  flex: 1 1 auto;
  height: 24px;
  padding: 0 6px;
}

.aispp-tag-pop-rename-input:focus,
.aispp-tag-pop-input:focus {
  border-color: var(--aispp-accent);
}

.aispp-tag-pop-create {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 8px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c21;
}

.aispp-tag-pop-add-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 7px;
  border: 1px solid rgba(138, 180, 248, 0.45);
  background: rgba(138, 180, 248, 0.16);
  color: var(--aispp-accent);
  font-family: inherit;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.12s ease;
}

.aispp-tag-pop-add-btn:hover {
  background: rgba(138, 180, 248, 0.28);
}

.aispp-tag-pop-create-opt {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 6px 8px;
  border: 1px dashed rgba(138, 180, 248, 0.45);
  border-radius: 8px;
  background: rgba(138, 180, 248, 0.1);
  color: var(--aispp-accent);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  margin-bottom: 3px;
  transition: background 0.12s ease;
}

.aispp-tag-pop-create-opt:hover {
  background: rgba(138, 180, 248, 0.2);
}

.aispp-tag-pop-error {
  padding: 4px 10px;
  font-size: 11px;
  color: #f28b82;
  background: rgba(242, 139, 130, 0.1);
  border-top: 1px solid rgba(242, 139, 130, 0.25);
}

.aispp-tag-pop-error[hidden] {
  display: none;
}

/* Centered lightweight <dialog> for Tag this chat… */
dialog.aispp-tag-dialog {
  width: min(360px, 92vw);
  max-height: min(80dvh, 460px);
  background: var(--aispp-bg);
  border: 1px solid var(--aispp-border);
  border-radius: 14px;
  box-shadow: 0 20px 56px rgba(0, 0, 0, 0.68);
  display: none;
  flex-direction: column;
  overflow: hidden;
  padding: 0;
}

dialog.aispp-tag-dialog[open] {
  display: flex;
}

.aispp-tag-dialog-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
}

.aispp-tag-dialog-head-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.aispp-tag-dialog-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--aispp-text);
}

.aispp-tag-dialog-sub {
  font-size: 11.5px;
  color: var(--aispp-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-tag-dialog-sub[hidden] {
  display: none;
}

.aispp-tag-dialog-body {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  flex: 1 1 auto;
}

.aispp-tag-dialog-notice {
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--aispp-muted);
  padding: 8px 4px;
}

.aispp-tag-dialog-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 10px 14px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
}

/* =========================================================================
   External / Cross-Account Chat Continuation: Modal, Popover & Lineage Row
   ========================================================================= */
dialog.aispp-ext-dialog {
  width: min(470px, 94vw);
  max-height: min(86dvh, 620px);
  background: var(--aispp-bg);
  border: 1px solid var(--aispp-border);
  border-radius: 14px;
  box-shadow: 0 20px 56px rgba(0, 0, 0, 0.68);
  display: none;
  flex-direction: column;
  overflow: hidden;
  padding: 0;
}

dialog.aispp-ext-dialog[open] {
  display: flex;
}

.aispp-ext-dialog-head {
  flex-shrink: 0;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 15px;
  border-bottom: 1px solid var(--aispp-border-soft);
  background: #1e1f23;
}

.aispp-ext-dialog-head-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.aispp-ext-dialog-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--aispp-text);
}

.aispp-ext-dialog-sub {
  font-size: 11.5px;
  color: var(--aispp-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-ext-dialog-sub[hidden] {
  display: none;
}

.aispp-ext-dialog-body {
  padding: 14px 15px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
  overscroll-behavior: contain;
  min-height: 0;
  flex: 1 1 auto;
}

.aispp-ext-dialog-notice {
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--aispp-muted);
  padding: 6px 2px;
}

.aispp-ext-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.aispp-ext-field-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--aispp-text);
}

.aispp-ext-dir-group {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.aispp-ext-dir-btn {
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid var(--aispp-border);
  background: var(--aispp-surface);
  color: var(--aispp-muted);
  font-family: var(--aispp-font);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  text-align: center;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.aispp-ext-dir-btn:hover {
  background: var(--aispp-surface-2);
  color: var(--aispp-text);
}

.aispp-ext-dir-btn.is-moved-out.is-active {
  background: rgba(253, 214, 99, 0.16);
  border-color: rgba(253, 214, 99, 0.65);
  color: #fdd663;
  font-weight: 600;
}

.aispp-ext-dir-btn.is-continued-from.is-active {
  background: rgba(56, 189, 248, 0.16);
  border-color: rgba(56, 189, 248, 0.65);
  color: #7dd3fc;
  font-weight: 600;
}

.aispp-ext-dir-btn:focus-visible,
.aispp-ext-quick-chip:focus-visible,
.aispp-ext-quick-chip-remove:focus-visible,
.aispp-ext-pop-link:focus-visible,
.aispp-lineage-ext-pill:focus-visible,
.aispp-lineage-ext-link:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 2px;
}

.aispp-ext-quick-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 2px;
}

.aispp-ext-quick-chip {
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid var(--aispp-border);
  background: var(--aispp-surface);
  color: var(--aispp-muted);
  font-family: var(--aispp-font);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.aispp-ext-quick-chip:hover {
  background: var(--aispp-surface-2);
  color: var(--aispp-text);
}

.aispp-ext-quick-chip.is-active {
  background: rgba(138, 180, 248, 0.18);
  border-color: var(--aispp-accent);
  color: var(--aispp-accent);
  font-weight: 600;
}

.aispp-ext-quick-chip-wrap {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  border: 1px solid var(--aispp-border);
  background: var(--aispp-surface);
  overflow: hidden;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.aispp-ext-quick-chip-wrap:hover {
  background: var(--aispp-surface-2);
}

.aispp-ext-quick-chip-wrap.is-active {
  background: rgba(138, 180, 248, 0.18);
  border-color: var(--aispp-accent);
}

.aispp-ext-quick-chip.is-custom-main {
  border: none;
  background: transparent;
  border-radius: 999px 0 0 999px;
  padding: 2px 5px 2px 9px;
  color: var(--aispp-text);
}

.aispp-ext-quick-chip-wrap.is-active .aispp-ext-quick-chip.is-custom-main {
  color: var(--aispp-accent);
  font-weight: 600;
}

.aispp-ext-quick-chip-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0 6px 0 3px;
  height: 100%;
  border: none;
  background: transparent;
  color: var(--aispp-muted);
  font-family: var(--aispp-font);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.72;
  transition: opacity 0.12s ease, color 0.12s ease, background 0.12s ease;
}

.aispp-ext-quick-chip-remove:hover {
  opacity: 1;
  color: #f28b82;
  background: rgba(242, 139, 130, 0.16);
}

.aispp-ext-tip {
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(138, 180, 248, 0.08);
  border: 1px solid rgba(138, 180, 248, 0.24);
  color: var(--aispp-muted);
  font-size: 11.5px;
  line-height: 1.45;
}

.aispp-ext-checkpoint-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 7px 10px;
  border-radius: 8px;
  background: rgba(253, 214, 99, 0.09);
  border: 1px solid rgba(253, 214, 99, 0.34);
  font-size: 11.5px;
  color: #fde49b;
}

.aispp-ext-checkpoint-row[hidden] {
  display: none;
}

.aispp-ext-checkpoint-text {
  font-weight: 500;
  line-height: 1.35;
}

.aispp-ext-checkpoint-btn {
  padding: 3px 8px;
  font-size: 11px;
  border-color: rgba(253, 214, 99, 0.5);
  background: rgba(253, 214, 99, 0.16);
  color: #fef3c7;
}

.aispp-ext-checkpoint-btn:hover {
  background: rgba(253, 214, 99, 0.28);
}

.aispp-ext-field-error,
.aispp-ext-form-error {
  font-size: 11.5px;
  color: #f28b82;
  line-height: 1.35;
}

.aispp-ext-form-error {
  padding: 6px 9px;
  border-radius: 7px;
  background: rgba(242, 139, 130, 0.12);
  border: 1px solid rgba(242, 139, 130, 0.35);
}

.aispp-ext-field-error[hidden],
.aispp-ext-form-error[hidden] {
  display: none;
}

.aispp-ext-dialog-foot {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 15px;
  border-top: 1px solid var(--aispp-border-soft);
  background: #1b1c20;
}

.aispp-ext-foot-left,
.aispp-ext-foot-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* /library Row External Chip Popover */
.aispp-ext-popover {
  position: fixed;
  z-index: 2147483637;
  width: min(320px, calc(100vw - 20px));
  border-radius: 12px;
  background: rgba(24, 25, 29, 0.98);
  backdrop-filter: blur(14px);
  border: 1px solid rgba(253, 214, 99, 0.42);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.66);
  padding: 11px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.aispp-ext-popover.is-continued-from {
  border-color: rgba(56, 189, 248, 0.42);
}

.aispp-ext-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.aispp-ext-pop-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  background: rgba(253, 214, 99, 0.16);
  border: 1px solid rgba(253, 214, 99, 0.48);
  color: #fdd663;
}

.aispp-ext-pop-badge.is-continued-from {
  background: rgba(56, 189, 248, 0.16);
  border-color: rgba(56, 189, 248, 0.48);
  color: #7dd3fc;
}

.aispp-ext-pop-close {
  width: 24px;
  height: 24px;
  font-size: 12px;
}

.aispp-ext-pop-note {
  font-size: 12px;
  line-height: 1.4;
  color: var(--aispp-text);
  word-break: break-word;
}

.aispp-ext-pop-link-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.aispp-ext-pop-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid rgba(253, 214, 99, 0.45);
  background: rgba(253, 214, 99, 0.15);
  color: #fdd663;
  font-size: 12px;
  font-weight: 600;
  text-decoration: none;
  transition: background 0.12s ease;
}

.aispp-ext-pop-link:hover {
  background: rgba(253, 214, 99, 0.26);
  text-decoration: underline;
}

.aispp-ext-pop-link.is-continued-from {
  border-color: rgba(56, 189, 248, 0.45);
  background: rgba(56, 189, 248, 0.15);
  color: #7dd3fc;
}

.aispp-ext-pop-link.is-continued-from:hover {
  background: rgba(56, 189, 248, 0.26);
}

.aispp-ext-pop-url {
  font-size: 10.5px;
  font-family: var(--aispp-mono);
  color: var(--aispp-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-ext-pop-hint {
  font-size: 11px;
  color: var(--aispp-muted);
}

.aispp-ext-pop-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px solid var(--aispp-border-soft);
}

.aispp-ext-pop-actions .is-copied,
.aispp-lineage-ext-copy.is-copied {
  color: var(--aispp-green);
  border-color: rgba(129, 201, 149, 0.5);
}

/* Lineage Map Node External Continuation Row */
.aispp-lineage-ext-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 8px;
  padding: 5px 8px;
  border-radius: 8px;
  background: rgba(253, 214, 99, 0.08);
  border: 1px solid rgba(253, 214, 99, 0.32);
}

.aispp-lineage-ext-row.is-continued-from {
  background: rgba(56, 189, 248, 0.08);
  border-color: rgba(56, 189, 248, 0.32);
}

.aispp-lineage-ext-pill {
  display: inline-flex;
  align-items: center;
  padding: 1.5px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: rgba(253, 214, 99, 0.16);
  border: 1px solid rgba(253, 214, 99, 0.45);
  color: #fdd663;
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.aispp-lineage-ext-pill:hover {
  background: rgba(253, 214, 99, 0.26);
  border-color: rgba(253, 214, 99, 0.72);
  text-decoration: none;
}

.aispp-lineage-ext-pill.is-continued-from {
  background: rgba(56, 189, 248, 0.16);
  border-color: rgba(56, 189, 248, 0.45);
  color: #7dd3fc;
}

.aispp-lineage-ext-pill.is-continued-from:hover {
  background: rgba(56, 189, 248, 0.26);
  border-color: rgba(56, 189, 248, 0.72);
  text-decoration: none;
}

.aispp-lineage-ext-note {
  flex: 1 1 120px;
  min-width: 0;
  font-size: 11px;
  color: var(--aispp-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.aispp-lineage-ext-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  flex-shrink: 0;
}

.aispp-lineage-ext-link {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid rgba(253, 214, 99, 0.42);
  background: rgba(253, 214, 99, 0.14);
  color: #fdd663;
  font-size: 11px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
}

.aispp-lineage-ext-link:hover {
  background: rgba(253, 214, 99, 0.25);
  text-decoration: underline;
}

.aispp-lineage-ext-link.is-continued-from {
  border-color: rgba(56, 189, 248, 0.42);
  background: rgba(56, 189, 248, 0.14);
  color: #7dd3fc;
}

.aispp-lineage-ext-link.is-continued-from:hover {
  background: rgba(56, 189, 248, 0.25);
}

.aispp-lineage-ext-edit-btn {
  border-color: rgba(253, 214, 99, 0.36);
  color: #fdd663;
}
`;
