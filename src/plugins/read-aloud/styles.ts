export const READ_ALOUD_CSS = `
.aispp-ra-dock {
  position: fixed;
  bottom: 186px;
  right: 16px;
  z-index: 2147483632;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  max-width: calc(100vw - 32px);
  font-family: var(--aispp-font);
  color: var(--aispp-text);
  pointer-events: none;
}

.aispp-ra-dock > * {
  pointer-events: auto;
}

/* Compact floating mini-player card (controls + duration-weighted scrub bar) */
.aispp-ra-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px 11px 8px;
  border-radius: 16px;
  background: rgba(26, 27, 32, 0.96);
  backdrop-filter: blur(12px);
  border: 1px solid var(--aispp-border);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.52);
  width: min(416px, calc(100vw - 32px));
  max-width: calc(100vw - 32px);
}

.aispp-ra-bar[hidden] {
  display: none;
}

.aispp-ra-controls-row {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.aispp-ra-scrub-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 2px;
}

.aispp-ra-time {
  font-family: var(--aispp-mono);
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
  color: var(--aispp-muted);
  min-width: 32px;
  white-space: nowrap;
  user-select: none;
}

.aispp-ra-time:last-child {
  text-align: right;
}

.aispp-ra-scrub-slider {
  flex: 1;
  min-width: 80px;
  height: 4px;
  margin: 0;
  appearance: none;
  -webkit-appearance: none;
  border-radius: 999px;
  background: linear-gradient(
    to right,
    var(--aispp-accent) 0%,
    var(--aispp-accent) var(--aispp-ra-progress, 0%),
    rgba(255, 255, 255, 0.16) var(--aispp-ra-progress, 0%),
    rgba(255, 255, 255, 0.16) 100%
  );
  cursor: pointer;
}

.aispp-ra-scrub-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--aispp-accent);
  border: 2px solid #1a1b20;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
  transition: transform 0.12s ease;
}

.aispp-ra-scrub-slider:hover::-webkit-slider-thumb {
  transform: scale(1.16);
}

.aispp-ra-scrub-slider::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--aispp-accent);
  border: 2px solid #1a1b20;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
  transition: transform 0.12s ease;
}

.aispp-ra-scrub-slider:hover::-moz-range-thumb {
  transform: scale(1.16);
}

.aispp-ra-scrub-slider:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.aispp-ra-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  height: 28px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--aispp-text);
  font-family: var(--aispp-font);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease, opacity 0.14s ease;
}

.aispp-ra-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.1);
}

.aispp-ra-btn:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}

.aispp-ra-btn:focus-visible,
.aispp-ra-chip:focus-visible,
.aispp-ra-search:focus-visible,
.aispp-ra-select:focus-visible,
.aispp-ra-slider:focus-visible,
.aispp-ra-speed-mini:focus-visible,
.aispp-ra-scrub-slider:focus-visible {
  outline: 2px solid var(--aispp-accent);
  outline-offset: 2px;
}

.aispp-ra-btn-primary {
  background: rgba(138, 180, 248, 0.18);
  border-color: rgba(138, 180, 248, 0.4);
  color: var(--aispp-accent);
}

.aispp-ra-btn-primary:hover:not(:disabled) {
  background: rgba(138, 180, 248, 0.28);
}

.aispp-ra-btn-stop {
  color: var(--aispp-red);
}

.aispp-ra-btn-stop:hover:not(:disabled) {
  background: rgba(242, 139, 130, 0.16);
}

.aispp-ra-progress {
  font-family: var(--aispp-mono);
  font-size: 11.5px;
  color: var(--aispp-muted);
  padding: 0 4px;
  white-space: nowrap;
  user-select: none;
}

.aispp-ra-divider {
  width: 1px;
  height: 18px;
  background: var(--aispp-border-soft);
  flex-shrink: 0;
}

.aispp-ra-speed-wrap {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.aispp-ra-speed-mini {
  width: 58px;
  accent-color: var(--aispp-accent);
  cursor: pointer;
  margin: 0;
}

.aispp-ra-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid #3c4048;
  background: #25272d;
  color: var(--aispp-text);
  font-family: var(--aispp-font);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  max-width: 126px;
  margin-left: auto;
  transition: background 0.14s ease, border-color 0.14s ease;
}

.aispp-ra-chip:hover,
.aispp-ra-chip[aria-expanded='true'] {
  background: #30333b;
  border-color: var(--aispp-accent);
}

.aispp-ra-chip-mono {
  font-family: var(--aispp-mono);
  min-width: 44px;
  justify-content: center;
  margin-left: 0;
}

.aispp-ra-chip-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Voice & Audio Settings Popover */
.aispp-ra-popover {
  width: min(350px, calc(100vw - 32px));
  max-height: min(420px, calc(100dvh - 120px));
  background: rgba(26, 27, 32, 0.98);
  backdrop-filter: blur(14px);
  border: 1px solid var(--aispp-border);
  border-radius: 14px;
  box-shadow: 0 14px 38px rgba(0, 0, 0, 0.58);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.aispp-ra-popover[hidden] {
  display: none;
}

.aispp-ra-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  background: #202228;
  border-bottom: 1px solid var(--aispp-border-soft);
}

.aispp-ra-pop-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
}

.aispp-ra-pop-body {
  padding: 11px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow-y: auto;
}

.aispp-ra-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.aispp-ra-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--aispp-muted);
}

.aispp-ra-search {
  width: 100%;
  background: #131418;
  color: var(--aispp-text);
  border: 1px solid var(--aispp-border);
  border-radius: 8px;
  padding: 5px 9px;
  font-family: var(--aispp-font);
  font-size: 12px;
}

.aispp-ra-voice-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.aispp-ra-select {
  flex: 1;
  min-width: 0;
  background: #131418;
  color: var(--aispp-text);
  border: 1px solid var(--aispp-border);
  border-radius: 8px;
  padding: 6px 8px;
  font-family: var(--aispp-font);
  font-size: 12px;
}

.aispp-ra-preview-btn {
  flex-shrink: 0;
  white-space: nowrap;
}

.aispp-ra-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.aispp-ra-row-label {
  font-size: 12px;
  color: var(--aispp-text);
}

.aispp-ra-slider-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
}

.aispp-ra-slider {
  width: 124px;
  accent-color: var(--aispp-accent);
  cursor: pointer;
  margin: 0;
}

.aispp-ra-readout {
  font-family: var(--aispp-mono);
  font-size: 11.5px;
  color: var(--aispp-accent);
  min-width: 40px;
  text-align: right;
}

.aispp-ra-divider-h {
  height: 1px;
  background: var(--aispp-border-soft);
  margin: 2px 0;
}

.aispp-ra-empty-voices {
  font-size: 11px;
  color: var(--aispp-muted);
}
`;
