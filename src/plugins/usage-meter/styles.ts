export const USAGE_METER_CSS = `
.asum-hud {
  position: fixed;
  bottom: 16px;
  right: 16px;
  z-index: 2147483628;
  background: rgba(24, 25, 28, 0.94);
  backdrop-filter: blur(10px);
  color: #e8eaed;
  border: 1px solid #3c4043;
  border-radius: 12px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
  font-family: var(--aispp-font);
  font-size: 12px;
  min-width: 248px;
  max-width: 310px;
  user-select: none;
  transition: border-color 0.2s;
}
.asum-hud:hover { border-color: #8ab4f8; }
.asum-hud.asum-collapsed { min-width: auto; padding: 6px 10px; }

.asum-hud-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 10px 5px;
  cursor: grab;
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
  gap: 8px;
  touch-action: none;
}
.asum-hud-head:active { cursor: grabbing; }
.asum-hud-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
  font-size: 12px;
  color: #e8eaed;
}
.asum-dot {
  width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex-shrink: 0;
}
.asum-dot-ok { background: #81c995; box-shadow: 0 0 6px #81c995; }
.asum-dot-warn { background: #fdd663; box-shadow: 0 0 6px #fdd663; }
.asum-dot-crit { background: #f28b82; box-shadow: 0 0 6px #f28b82; }
.asum-hud-body {
  padding: 8px 10px 9px;
  cursor: pointer;
}
.asum-hud-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 4px;
}
.asum-mono {
  font-family: var(--aispp-mono);
  font-variant-numeric: tabular-nums;
}
.asum-bar-track {
  width: 100%;
  height: 7px;
  background: #2d2f34;
  border-radius: 99px;
  overflow: hidden;
  margin: 4px 0 6px;
}
.asum-bar-fill {
  height: 100%;
  border-radius: 99px;
  transition: width 0.25s ease;
}
.asum-fill-ok { background: linear-gradient(90deg, #4285f4, #8ab4f8); }
.asum-fill-warn { background: linear-gradient(90deg, #f9ab00, #fdd663); }
.asum-fill-crit { background: linear-gradient(90deg, #ea4335, #f28b82); }
.asum-muted { color: #9aa0a6; font-size: 11px; }
.asum-icon-btn {
  background: transparent;
  border: none;
  color: #9aa0a6;
  cursor: pointer;
  font-size: 13px;
  padding: 2px 5px;
  border-radius: 6px;
  line-height: 1;
}
.asum-icon-btn:hover { background: rgba(255, 255, 255, 0.1); color: #fff; }

/* Native Modal Dashboard Dialog */
dialog.asum-modal-dialog {
  width: min(960px, 96vw);
  max-height: 90vh;
  max-height: 90dvh;
  background: #18191c;
  color: #e8eaed;
  border: 1px solid #3c4043;
  border-radius: 16px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.65);
  font-size: 13px;
  display: none;
  flex-direction: column;
  overflow: hidden;
}
dialog.asum-modal-dialog[open] {
  display: flex;
}

.asum-m-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 0 0 auto;
  overflow-x: auto;
  overflow-y: hidden;
  padding: 14px 18px;
  border-bottom: 1px solid #2d2f34;
  background: #1e1f23;
  gap: 12px;
}
.asum-m-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.asum-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 99px;
  font-size: 11px;
  font-weight: 600;
  background: #2a3140;
  color: #8ab4f8;
}
.asum-badge-green { background: #1e3326; color: #81c995; }
.asum-badge-amber { background: #3b2f16; color: #fdd663; }
.asum-badge-red { background: #3d2020; color: #f28b82; }
.asum-badge-slate { background: #26303b; color: #a8b8c8; }

.asum-tabs {
  display: flex;
  align-items: stretch;
  flex: 0 0 auto;
  gap: 4px;
  padding: 8px 18px 0;
  border-bottom: 1px solid #2d2f34;
  background: #1b1c20;
  overflow-x: auto;
  overflow-y: hidden;
}
.asum-tab {
  flex: 0 0 auto;
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  color: #9aa0a6;
  padding: 8px 14px 10px;
  cursor: pointer;
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.25;
  white-space: nowrap;
}
.asum-tab:hover { color: #e8eaed; }
.asum-tab.active { color: #8ab4f8; border-bottom-color: #8ab4f8; }

.asum-m-content {
  padding: 16px 18px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}
.asum-card {
  background: #202126;
  border: 1px solid #303238;
  border-radius: 12px;
  padding: 14px;
  margin-bottom: 14px;
}
.asum-card-title {
  font-size: 13px;
  font-weight: 600;
  color: #e8eaed;
  margin-bottom: 10px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.asum-grid-4 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: 10px;
  margin-bottom: 14px;
}
.asum-stat-box {
  background: #26282e;
  border: 1px solid #33363e;
  border-radius: 10px;
  padding: 10px 12px;
}
.asum-stat-label { font-size: 11px; color: #9aa0a6; margin-bottom: 4px; }
.asum-stat-val { font-size: 17px; font-weight: 600; color: #fff; }

.asum-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.asum-table th {
  text-align: left;
  color: #9aa0a6;
  font-weight: 500;
  padding: 7px 8px;
  border-bottom: 1px solid #33363e;
  white-space: nowrap;
}
.asum-table td {
  padding: 7px 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.05);
  vertical-align: middle;
}
.asum-table tr:hover td { background: rgba(255, 255, 255, 0.03); }
.asum-table tr.asum-row-highlighted td {
  background: rgba(138, 180, 248, 0.1);
}
.asum-table tr.asum-row-highlighted td:first-child {
  box-shadow: inset 3px 0 0 #8ab4f8;
}
.asum-table tr.asum-row-highlighted:hover td {
  background: rgba(138, 180, 248, 0.15);
}
.asum-num { text-align: right !important; }

.asum-row-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  white-space: nowrap;
}
.asum-inspect-btn {
  font-weight: 700;
  letter-spacing: 0.5px;
}
.asum-inspect-btn[aria-expanded="true"] {
  background: rgba(138, 180, 248, 0.18);
  color: #8ab4f8;
}

.asum-highlight-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: 99px;
  font-size: 11px;
  font-weight: 500;
  background: rgba(138, 180, 248, 0.15);
  border: 1px solid rgba(138, 180, 248, 0.4);
  color: #aecbfa;
  cursor: pointer;
}
.asum-highlight-chip:hover {
  background: rgba(138, 180, 248, 0.24);
  color: #fff;
}

.asum-turn-popover {
  position: fixed;
  z-index: 2147483640;
  width: min(328px, calc(100vw - 24px));
  background: #1d1f24;
  color: #e8eaed;
  border: 1px solid #444852;
  border-radius: 12px;
  box-shadow: 0 14px 38px rgba(0, 0, 0, 0.65);
  padding: 12px 13px;
  font-size: 12px;
  line-height: 1.4;
  box-sizing: border-box;
}
.asum-turn-pop-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.asum-turn-pop-title {
  font-size: 13px;
  font-weight: 600;
  color: #fff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1 1 auto;
  min-width: 0;
}
.asum-turn-pop-title.is-muted {
  color: #9aa0a6;
  font-weight: 500;
  font-style: italic;
}
.asum-turn-pop-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 10px;
}
.asum-turn-pop-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
}
.asum-turn-pop-label {
  color: #9aa0a6;
  font-size: 11px;
  flex: 0 0 auto;
}
.asum-turn-pop-val {
  color: #e8eaed;
  font-size: 11.5px;
  text-align: right;
  word-break: break-word;
}
.asum-turn-pop-tokens {
  background: #14161a;
  border: 1px solid #2d3038;
  border-radius: 8px;
  padding: 7px 9px;
  margin-bottom: 10px;
  font-size: 11px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.asum-turn-pop-context {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 0;
  margin-bottom: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.07);
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
}
.asum-turn-pop-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.asum-turn-pop-actions a.asum-btn {
  text-decoration: none;
}

.asum-btn {
  background: #2b2d33;
  color: #e8eaed;
  border: 1px solid #3f424a;
  border-radius: 8px;
  padding: 6px 11px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.asum-btn:hover { background: #363942; border-color: #5f6368; }
.asum-btn-primary { background: #1a73e8; border-color: #1a73e8; color: #fff; }
.asum-btn-primary:hover { background: #2b7de9; }
.asum-btn-danger { background: #4a2323; border-color: #7d3232; color: #f28b82; }
.asum-btn-danger:hover { background: #5e2a2a; }
.asum-btn-success,
.asum-btn-primary.asum-btn-success {
  background: #1e4620;
  border-color: #34a853;
  color: #81c995;
}
.asum-btn-success:hover,
.asum-btn-primary.asum-btn-success:hover {
  background: #255728;
  border-color: #46b863;
  color: #a8dab5;
}
.asum-btn-sm { padding: 3px 8px; font-size: 11px; border-radius: 6px; }
.asum-btn-svg {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  display: inline-block;
}

.asum-report-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  background: #202126;
  border: 1px solid #303238;
  border-radius: 12px;
  padding: 10px 14px;
  margin-bottom: 14px;
}
.asum-report-bar-label {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.asum-report-bar-title {
  font-size: 13px;
  font-weight: 600;
  color: #e8eaed;
  white-space: nowrap;
}
.asum-report-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.asum-input, .asum-select {
  background: #141518;
  color: #e8eaed;
  border: 1px solid #3c4043;
  border-radius: 8px;
  padding: 6px 9px;
  font-size: 12px;
}
.asum-flex { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

.asum-meter-item {
  padding: 10px 12px;
  background: #25272d;
  border: 1px solid #32353d;
  border-radius: 10px;
  margin-bottom: 8px;
}
.asum-meter-item.locked { border-color: #f28b82; background: #2d2022; }

.asum-form-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  gap: 12px;
}

.asum-pricing-list {
  display: flex;
  flex-direction: column;
}
.asum-pricing-row,
.asum-pricing-add-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 14px;
  padding: 8px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
}
.asum-pricing-add-row {
  margin-top: 6px;
  padding-top: 12px;
  border-top: 1px dashed rgba(255, 255, 255, 0.14);
  border-bottom: none;
}
.asum-pricing-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 200px;
  min-width: 180px;
  flex-wrap: wrap;
}
.asum-pricing-model {
  font-size: 12.5px;
  font-weight: 500;
  color: #e8eaed;
}
.asum-pricing-model-input {
  flex: 1 1 160px;
  min-width: 150px;
  max-width: 240px;
}
.asum-pricing-controls {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.asum-pricing-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.asum-pricing-input {
  width: 78px;
  text-align: right;
}
.asum-pricing-action-slot {
  min-width: 56px;
  display: inline-flex;
  justify-content: flex-end;
}
.asum-pricing-note {
  font-size: 10.5px;
  color: #fdd663;
  opacity: 0.9;
  line-height: 1.3;
  flex-basis: 100%;
}
.asum-pricing-json-panel {
  background: #17181c;
  border: 1px solid #353842;
  border-radius: 10px;
  padding: 10px 12px;
  margin-bottom: 12px;
}
.asum-pricing-json-textarea {
  width: 100%;
  min-height: 170px;
  resize: vertical;
  font-size: 11.5px;
  line-height: 1.45;
  box-sizing: border-box;
}
.asum-pricing-json-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
.asum-pricing-json-error {
  margin-top: 7px;
  padding: 6px 9px;
  border-radius: 7px;
  background: rgba(242, 139, 130, 0.14);
  border: 1px solid rgba(242, 139, 130, 0.42);
  color: #f28b82;
  font-size: 11.5px;
  line-height: 1.35;
}
.asum-pricing-json-status {
  margin-top: 7px;
  padding: 5px 9px;
  border-radius: 7px;
  background: rgba(129, 201, 149, 0.14);
  border: 1px solid rgba(129, 201, 149, 0.38);
  color: #81c995;
  font-size: 11.5px;
  line-height: 1.35;
}
`;
