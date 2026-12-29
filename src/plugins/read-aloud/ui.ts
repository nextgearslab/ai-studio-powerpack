import type { DisposableTracker, ShadowUiHost } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import {
  DEFAULT_VIEWPORT_MARGIN,
  applyDefaultEdgePosition,
  hasMeasuredLayout,
  listenViewportResize,
  observeElementResize,
  registerFloatingWidget,
  resolveFloatingWidgets,
  type EdgePosition,
} from '../../core/ui/position';
import {
  MAX_PITCH,
  MAX_RATE,
  MIN_PITCH,
  MIN_RATE,
  clampPitch,
  clampRate,
  formatDuration,
  formatSpeedLabel,
  type RankedVoice,
  type ReadAloudSettings,
  type SpeechPlaybackState,
} from './speech';

const PANEL_ID = 'player-dock';
const READ_ALOUD_WIDGET_ID = 'read-aloud-dock';
const READ_ALOUD_WIDGET_PRIORITY = 40;
const DOCK_FALLBACK_SIZE = { width: 416, height: 84 } as const;
const DEFAULT_DOCK_POS: EdgePosition = {
  anchorX: 'right',
  offsetX: 16,
  anchorY: 'bottom',
  offsetY: 186,
};
const SPEED_PRESETS = [0.85, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0] as const;
const SLIDER_DEBOUNCE_MS = 120;
const SCRUB_MAX = 1000;

export interface ReadAloudUiCallbacks {
  onTogglePlayPause(): void;
  onPrev(): void;
  onNext(): void;
  onStop(): void;
  onSeek(ratio: number): void;
  onRateChange(rate: number): void;
  onPitchChange(pitch: number): void;
  onVoiceChange(voiceURI: string): void;
  onTogglePreview(): void;
  onSettingChange<K extends keyof ReadAloudSettings>(key: K, value: ReadAloudSettings[K]): void;
}

function formatPitchLabel(pitch: number): string {
  return pitch.toFixed(2).replace(/(\.\d)0$/, '$1');
}

export class ReadAloudUi {
  private readonly ui: ShadowUiHost;
  private readonly callbacks: ReadAloudUiCallbacks;
  private readonly timers?: DisposableTracker;

  private mounted = false;
  private popoverOpen = false;
  private searchQuery = '';
  private settings: ReadAloudSettings;
  private state: SpeechPlaybackState;
  private voices: RankedVoice[] = [];
  private voiceChipName = 'Auto Voice';
  private lastVoiceSelectKey = '';

  // Live slider preview & debounce state (cleaned up on unmount/dispose)
  private pendingRate: number | null = null;
  private rateDebounceTimer: number | null = null;
  private pendingPitch: number | null = null;
  private pitchDebounceTimer: number | null = null;
  private isScrubbing = false;
  private scrubPreviewRatio: number | null = null;

  // DOM refs (pure h() inside Shadow DOM)
  private dockEl: HTMLDivElement | null = null;
  private unbindResize: (() => void) | null = null;
  private unbindElementResize: (() => void) | null = null;
  private unregisterCollisionWidget: (() => void) | null = null;
  private pendingClampRafId: number | null = null;
  private barEl: HTMLDivElement | null = null;
  private playPauseBtn: HTMLButtonElement | null = null;
  private prevBtn: HTMLButtonElement | null = null;
  private nextBtn: HTMLButtonElement | null = null;
  private progressEl: HTMLSpanElement | null = null;
  private elapsedTimeEl: HTMLSpanElement | null = null;
  private totalTimeEl: HTMLSpanElement | null = null;
  private scrubSlider: HTMLInputElement | null = null;
  private speedChipBtn: HTMLButtonElement | null = null;
  private miniSpeedSlider: HTMLInputElement | null = null;
  private voiceChipBtn: HTMLButtonElement | null = null;
  private voiceChipText: HTMLSpanElement | null = null;

  private popoverEl: HTMLElement | null = null;
  private searchInput: HTMLInputElement | null = null;
  private voiceSelect: HTMLSelectElement | null = null;
  private previewBtn: HTMLButtonElement | null = null;
  private emptyVoicesEl: HTMLDivElement | null = null;
  private rateSlider: HTMLInputElement | null = null;
  private rateReadout: HTMLSpanElement | null = null;
  private pitchSlider: HTMLInputElement | null = null;
  private pitchReadout: HTMLSpanElement | null = null;
  private skipCodeSwitch: HTMLInputElement | null = null;
  private announceCodeSwitch: HTMLInputElement | null = null;
  private escStopSwitch: HTMLInputElement | null = null;

  constructor(
    ui: ShadowUiHost,
    initialSettings: ReadAloudSettings,
    initialState: SpeechPlaybackState,
    callbacks: ReadAloudUiCallbacks,
    timers?: DisposableTracker
  ) {
    this.ui = ui;
    this.settings = { ...initialSettings };
    this.state = { ...initialState };
    this.callbacks = callbacks;
    this.timers = timers;
  }

  isPopoverOpen(): boolean {
    return this.popoverOpen;
  }

  openPopover(): void {
    this.popoverOpen = true;
    this.syncVisibilityAndRender();
    this.voiceSelect?.focus();
  }

  closePopover(): void {
    if (!this.popoverOpen) return;
    this.popoverOpen = false;
    this.syncVisibilityAndRender();
  }

  togglePopover(): void {
    if (this.popoverOpen) this.closePopover();
    else this.openPopover();
  }

  update(params: {
    state: SpeechPlaybackState;
    settings: ReadAloudSettings;
    voices: RankedVoice[];
    voiceChipName: string;
  }): void {
    this.state = { ...params.state };
    this.settings = { ...params.settings };
    this.voices = params.voices;
    this.voiceChipName = params.voiceChipName;
    this.syncVisibilityAndRender();
  }

  updateProgress(state: SpeechPlaybackState): void {
    this.state = { ...state };
    if (!this.mounted) return;
    this.renderProgressIntoDom();
  }

  dispose(): void {
    this.popoverOpen = false;
    this.clearPendingTimers();
    this.unmountDock();
  }

  private clearPendingTimers(): void {
    if (this.rateDebounceTimer !== null) {
      if (this.timers) this.timers.clearTimeout(this.rateDebounceTimer);
      else window.clearTimeout(this.rateDebounceTimer);
      this.rateDebounceTimer = null;
    }
    if (this.pitchDebounceTimer !== null) {
      if (this.timers) this.timers.clearTimeout(this.pitchDebounceTimer);
      else window.clearTimeout(this.pitchDebounceTimer);
      this.pitchDebounceTimer = null;
    }
    this.pendingRate = null;
    this.pendingPitch = null;
    this.isScrubbing = false;
    this.scrubPreviewRatio = null;
  }

  private scheduleTimeout(fn: () => void, ms: number): number {
    return this.timers ? this.timers.setTimeout(fn, ms) : window.setTimeout(fn, ms);
  }

  private cancelTimeout(id: number): void {
    if (this.timers) this.timers.clearTimeout(id);
    else window.clearTimeout(id);
  }

  private handleRateSliderInput(rawVal: number): void {
    if (!Number.isFinite(rawVal)) return;
    const clamped = clampRate(rawVal);
    this.pendingRate = clamped;
    this.renderSpeedReadouts(clamped);
    this.renderProgressIntoDom();

    if (this.rateDebounceTimer !== null) {
      this.cancelTimeout(this.rateDebounceTimer);
    }
    this.rateDebounceTimer = this.scheduleTimeout(() => {
      this.rateDebounceTimer = null;
      const toCommit = this.pendingRate;
      this.pendingRate = null;
      if (toCommit !== null && toCommit !== this.settings.rate) {
        this.callbacks.onRateChange(toCommit);
      }
    }, SLIDER_DEBOUNCE_MS);
  }

  private handleRateSliderCommit(rawVal: number): void {
    if (!Number.isFinite(rawVal)) return;
    const clamped = clampRate(rawVal);
    if (this.rateDebounceTimer !== null) {
      this.cancelTimeout(this.rateDebounceTimer);
      this.rateDebounceTimer = null;
    }
    this.pendingRate = null;
    this.renderSpeedReadouts(clamped);
    if (clamped !== this.settings.rate) {
      this.callbacks.onRateChange(clamped);
    }
  }

  private handlePitchSliderInput(rawVal: number): void {
    if (!Number.isFinite(rawVal)) return;
    const clamped = clampPitch(rawVal);
    this.pendingPitch = clamped;
    this.renderPitchReadouts(clamped);

    if (this.pitchDebounceTimer !== null) {
      this.cancelTimeout(this.pitchDebounceTimer);
    }
    this.pitchDebounceTimer = this.scheduleTimeout(() => {
      this.pitchDebounceTimer = null;
      const toCommit = this.pendingPitch;
      this.pendingPitch = null;
      if (toCommit !== null && toCommit !== this.settings.pitch) {
        this.callbacks.onPitchChange(toCommit);
      }
    }, SLIDER_DEBOUNCE_MS);
  }

  private handlePitchSliderCommit(rawVal: number): void {
    if (!Number.isFinite(rawVal)) return;
    const clamped = clampPitch(rawVal);
    if (this.pitchDebounceTimer !== null) {
      this.cancelTimeout(this.pitchDebounceTimer);
      this.pitchDebounceTimer = null;
    }
    this.pendingPitch = null;
    this.renderPitchReadouts(clamped);
    if (clamped !== this.settings.pitch) {
      this.callbacks.onPitchChange(clamped);
    }
  }

  private renderSpeedReadouts(rate: number): void {
    const speedText = formatSpeedLabel(rate);
    if (this.speedChipBtn) this.speedChipBtn.textContent = speedText;
    if (this.rateReadout) this.rateReadout.textContent = speedText;
    if (this.miniSpeedSlider && document.activeElement !== this.miniSpeedSlider) {
      this.miniSpeedSlider.value = String(rate);
    }
    if (this.rateSlider && document.activeElement !== this.rateSlider) {
      this.rateSlider.value = String(rate);
    }
  }

  private renderPitchReadouts(pitch: number): void {
    if (this.pitchReadout) this.pitchReadout.textContent = formatPitchLabel(pitch);
    if (this.pitchSlider && document.activeElement !== this.pitchSlider) {
      this.pitchSlider.value = String(pitch);
    }
  }

  private shouldBeMounted(): boolean {
    return this.state.status !== 'idle' || this.popoverOpen;
  }

  private syncVisibilityAndRender(): void {
    if (!this.shouldBeMounted()) {
      this.unmountDock();
      return;
    }

    if (!this.mounted) {
      this.mountDock();
    }
    this.renderIntoDom();
  }

  private mountDock(): void {
    if (this.mounted) return;

    // 1. Voice & Audio Popover
    const closePopBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-icon-btn',
        'aria-label': 'Close Voice & Audio settings',
        onClick: () => this.closePopover(),
      },
      '✕'
    );

    this.searchInput = h('input', {
      type: 'search',
      className: 'aispp-ra-search',
      placeholder: 'Filter voices by name or language…',
      'aria-label': 'Filter voices',
      value: this.searchQuery,
      onInput: (e: Event) => {
        this.searchQuery = (e.target as HTMLInputElement).value;
        this.populateVoiceDropdown();
      },
    });

    this.voiceSelect = h('select', {
      className: 'aispp-ra-select',
      'aria-label': 'Speech voice',
      onChange: (e: Event) => {
        this.callbacks.onVoiceChange((e.target as HTMLSelectElement).value);
      },
    });

    this.previewBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-btn-primary aispp-ra-preview-btn',
        'aria-label': 'Preview selected voice',
        onClick: () => this.callbacks.onTogglePreview(),
      },
      '▶ Preview'
    );

    this.emptyVoicesEl = h(
      'div',
      { className: 'aispp-ra-empty-voices', hidden: true },
      'Loading system voices…'
    );

    this.rateReadout = h('span', { className: 'aispp-ra-readout' }, formatSpeedLabel(this.settings.rate));
    this.rateSlider = h('input', {
      type: 'range',
      className: 'aispp-ra-slider',
      min: String(MIN_RATE),
      max: String(MAX_RATE),
      step: '0.05',
      value: String(this.settings.rate),
      'aria-label': 'Reading speed',
      onInput: (e: Event) => {
        this.handleRateSliderInput(parseFloat((e.target as HTMLInputElement).value));
      },
      onChange: (e: Event) => {
        this.handleRateSliderCommit(parseFloat((e.target as HTMLInputElement).value));
      },
    });

    this.pitchReadout = h('span', { className: 'aispp-ra-readout' }, formatPitchLabel(this.settings.pitch));
    this.pitchSlider = h('input', {
      type: 'range',
      className: 'aispp-ra-slider',
      min: String(MIN_PITCH),
      max: String(MAX_PITCH),
      step: '0.05',
      value: String(this.settings.pitch),
      'aria-label': 'Voice pitch',
      onInput: (e: Event) => {
        this.handlePitchSliderInput(parseFloat((e.target as HTMLInputElement).value));
      },
      onChange: (e: Event) => {
        this.handlePitchSliderCommit(parseFloat((e.target as HTMLInputElement).value));
      },
    });

    const makeSwitch = (
      label: string,
      key: 'skipCodeBlocks' | 'announceSkippedCode' | 'escToStop'
    ): { row: HTMLDivElement; input: HTMLInputElement } => {
      const checked = Boolean(this.settings[key]);
      const input = h('input', {
        type: 'checkbox',
        role: 'switch',
        className: 'aispp-switch',
        checked,
        'aria-checked': String(checked),
        'aria-label': label,
        onChange: (e: Event) => {
          const nextVal = (e.target as HTMLInputElement).checked;
          input.setAttribute('aria-checked', String(nextVal));
          this.callbacks.onSettingChange(key, nextVal);
        },
      });
      const row = h(
        'div',
        { className: 'aispp-ra-row' },
        h('span', { className: 'aispp-ra-row-label' }, label),
        input
      );
      return { row, input };
    };

    const skipRow = makeSwitch('Skip code blocks', 'skipCodeBlocks');
    const announceRow = makeSwitch('Announce skipped code', 'announceSkippedCode');
    const escRow = makeSwitch('Press Esc to stop', 'escToStop');
    this.skipCodeSwitch = skipRow.input;
    this.announceCodeSwitch = announceRow.input;
    this.escStopSwitch = escRow.input;

    this.popoverEl = h(
      'section',
      {
        className: 'aispp-ra-popover',
        role: 'dialog',
        'aria-label': 'Read Aloud Voice and Audio settings',
        hidden: !this.popoverOpen,
      },
      h(
        'div',
        { className: 'aispp-ra-pop-head' },
        h(
          'div',
          { className: 'aispp-ra-pop-title' },
          h('span', { 'aria-hidden': 'true' }, '🔊'),
          h('span', {}, 'Read Aloud · Voice & Audio')
        ),
        closePopBtn
      ),
      h(
        'div',
        { className: 'aispp-ra-pop-body' },
        h(
          'div',
          { className: 'aispp-ra-section' },
          h('span', { className: 'aispp-ra-label' }, 'Voice'),
          this.searchInput,
          h('div', { className: 'aispp-ra-voice-row' }, this.voiceSelect, this.previewBtn),
          this.emptyVoicesEl
        ),
        h(
          'div',
          { className: 'aispp-ra-row' },
          h('span', { className: 'aispp-ra-row-label' }, 'Speed'),
          h('div', { className: 'aispp-ra-slider-wrap' }, this.rateSlider, this.rateReadout)
        ),
        h(
          'div',
          { className: 'aispp-ra-row' },
          h('span', { className: 'aispp-ra-row-label' }, 'Pitch'),
          h('div', { className: 'aispp-ra-slider-wrap' }, this.pitchSlider, this.pitchReadout)
        ),
        h('div', { className: 'aispp-ra-divider-h' }),
        skipRow.row,
        announceRow.row,
        escRow.row
      )
    );

    // 2. Compact Mini-Player Bar (visible ONLY while speaking or paused)
    this.playPauseBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-ra-btn aispp-ra-btn-primary',
        title: 'Pause (Alt+R)',
        'aria-label': 'Pause reading (Alt+R)',
        onClick: () => this.callbacks.onTogglePlayPause(),
      },
      '⏸'
    );

    this.prevBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-ra-btn',
        title: 'Previous sentence',
        'aria-label': 'Previous sentence',
        onClick: () => this.callbacks.onPrev(),
      },
      '⏮'
    );

    this.nextBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-ra-btn',
        title: 'Next sentence',
        'aria-label': 'Next sentence',
        onClick: () => this.callbacks.onNext(),
      },
      '⏭'
    );

    const stopBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-ra-btn aispp-ra-btn-stop',
        title: 'Stop reading',
        'aria-label': 'Stop reading',
        onClick: () => this.callbacks.onStop(),
      },
      '⏹'
    );

    this.progressEl = h('span', { className: 'aispp-ra-progress', 'aria-live': 'off' }, '1 / 1');

    this.speedChipBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-ra-chip aispp-ra-chip-mono',
        title: 'Click to cycle speed presets',
        'aria-label': 'Cycle reading speed',
        onClick: () => {
          const cur = this.pendingRate ?? this.settings.rate;
          const next =
            SPEED_PRESETS.find((preset) => preset > cur + 0.02) ?? SPEED_PRESETS[0];
          this.handleRateSliderCommit(next);
        },
      },
      formatSpeedLabel(this.settings.rate)
    );

    this.miniSpeedSlider = h('input', {
      type: 'range',
      className: 'aispp-ra-speed-mini',
      min: String(MIN_RATE),
      max: String(MAX_RATE),
      step: '0.05',
      value: String(this.settings.rate),
      title: 'Adjust reading speed',
      'aria-label': 'Adjust reading speed',
      onInput: (e: Event) => {
        this.handleRateSliderInput(parseFloat((e.target as HTMLInputElement).value));
      },
      onChange: (e: Event) => {
        this.handleRateSliderCommit(parseFloat((e.target as HTMLInputElement).value));
      },
    });

    this.voiceChipText = h('span', { className: 'aispp-ra-chip-text' }, this.voiceChipName);
    this.voiceChipBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-ra-chip',
        title: 'Voice & Audio settings',
        'aria-label': 'Open Voice and Audio settings',
        'aria-expanded': String(this.popoverOpen),
        onClick: () => this.togglePopover(),
      },
      h('span', { 'aria-hidden': 'true' }, '⚙'),
      this.voiceChipText
    );

    this.elapsedTimeEl = h('span', { className: 'aispp-ra-time', 'aria-live': 'off' }, '0:00');
    this.totalTimeEl = h('span', { className: 'aispp-ra-time', 'aria-live': 'off' }, '0:00');
    this.scrubSlider = h('input', {
      type: 'range',
      className: 'aispp-ra-scrub-slider',
      min: '0',
      max: String(SCRUB_MAX),
      step: '1',
      value: '0',
      title: 'Seek playback position',
      'aria-label': 'Playback position',
      onPointerdown: () => {
        this.isScrubbing = true;
      },
      onMousedown: () => {
        this.isScrubbing = true;
      },
      onTouchstart: () => {
        this.isScrubbing = true;
      },
      onInput: (e: Event) => {
        const raw = parseFloat((e.target as HTMLInputElement).value);
        if (!Number.isFinite(raw)) return;
        this.isScrubbing = true;
        this.scrubPreviewRatio = Math.max(0, Math.min(1, raw / SCRUB_MAX));
        this.renderProgressIntoDom();
      },
      onChange: (e: Event) => {
        const raw = parseFloat((e.target as HTMLInputElement).value);
        this.isScrubbing = false;
        this.scrubPreviewRatio = null;
        if (Number.isFinite(raw)) {
          const ratio = Math.max(0, Math.min(1, raw / SCRUB_MAX));
          this.callbacks.onSeek(ratio);
        }
      },
      onPointerup: () => {
        this.isScrubbing = false;
      },
      onBlur: () => {
        if (this.isScrubbing) {
          this.isScrubbing = false;
          this.scrubPreviewRatio = null;
          this.renderProgressIntoDom();
        }
      },
    });

    const controlsRow = h(
      'div',
      { className: 'aispp-ra-controls-row' },
      this.playPauseBtn,
      this.prevBtn,
      this.nextBtn,
      stopBtn,
      this.progressEl,
      h('span', { className: 'aispp-ra-divider', 'aria-hidden': 'true' }),
      h('div', { className: 'aispp-ra-speed-wrap' }, this.speedChipBtn, this.miniSpeedSlider),
      this.voiceChipBtn
    );

    const scrubRow = h(
      'div',
      { className: 'aispp-ra-scrub-row' },
      this.elapsedTimeEl,
      this.scrubSlider,
      this.totalTimeEl
    );

    this.barEl = h(
      'div',
      {
        className: 'aispp-ra-bar',
        role: 'region',
        'aria-label': 'Read Aloud player',
        hidden: this.state.status === 'idle',
      },
      controlsRow,
      scrubRow
    );

    this.dockEl = h('div', { className: 'aispp-ra-dock' }, this.popoverEl, this.barEl);
    this.ui.mountFloatingPanel(PANEL_ID, this.dockEl);
    this.mounted = true;
    this.unregisterCollisionWidget?.();
    this.unregisterCollisionWidget = registerFloatingWidget({
      id: READ_ALOUD_WIDGET_ID,
      element: this.dockEl,
      priority: READ_ALOUD_WIDGET_PRIORITY,
      fallbackSize: DOCK_FALLBACK_SIZE,
      getDesiredPosition: () => DEFAULT_DOCK_POS,
      applyDesired: () => this.applyDockOwnPosition(),
    });
    this.unbindElementResize?.();
    this.unbindElementResize = observeElementResize(this.dockEl, () => {
      this.applyDockPosition();
    });
    this.applyDockPosition();
    this.unbindResize?.();
    this.unbindResize = listenViewportResize(() => {
      this.applyDockPosition();
    }, this.timers);
  }

  private applyDockOwnPosition(): void {
    if (!this.dockEl) return;
    applyDefaultEdgePosition(this.dockEl, DEFAULT_DOCK_POS, {
      fallbackSize: DOCK_FALLBACK_SIZE,
      margin: DEFAULT_VIEWPORT_MARGIN,
    });
  }

  private applyDockPosition(): void {
    if (!this.dockEl) return;
    this.applyDockOwnPosition();
    resolveFloatingWidgets();
    if (!hasMeasuredLayout(this.dockEl) && this.pendingClampRafId === null && typeof window.requestAnimationFrame === 'function') {
      this.pendingClampRafId = window.requestAnimationFrame(() => {
        this.pendingClampRafId = null;
        if (this.dockEl && hasMeasuredLayout(this.dockEl)) {
          this.applyDockPosition();
        }
      });
    }
  }

  private unmountDock(): void {
    this.clearPendingTimers();
    if (this.pendingClampRafId !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(this.pendingClampRafId);
      this.pendingClampRafId = null;
    }
    this.unregisterCollisionWidget?.();
    this.unregisterCollisionWidget = null;
    this.unbindResize?.();
    this.unbindResize = null;
    this.unbindElementResize?.();
    this.unbindElementResize = null;
    if (!this.mounted) return;
    this.ui.unmountFloatingPanel(PANEL_ID);
    this.mounted = false;
    this.lastVoiceSelectKey = '';
    this.dockEl = null;
    this.barEl = null;
    this.playPauseBtn = null;
    this.prevBtn = null;
    this.nextBtn = null;
    this.progressEl = null;
    this.elapsedTimeEl = null;
    this.totalTimeEl = null;
    this.scrubSlider = null;
    this.speedChipBtn = null;
    this.miniSpeedSlider = null;
    this.voiceChipBtn = null;
    this.voiceChipText = null;
    this.popoverEl = null;
    this.searchInput = null;
    this.voiceSelect = null;
    this.previewBtn = null;
    this.emptyVoicesEl = null;
    this.rateSlider = null;
    this.rateReadout = null;
    this.pitchSlider = null;
    this.pitchReadout = null;
    this.skipCodeSwitch = null;
    this.announceCodeSwitch = null;
    this.escStopSwitch = null;
  }

  private renderProgressIntoDom(): void {
    if (!this.mounted) return;
    const isActive = this.state.status !== 'idle';

    if (this.prevBtn) {
      this.prevBtn.disabled = !isActive || this.state.chunkIndex <= 0;
    }
    if (this.nextBtn) {
      this.nextBtn.disabled =
        !isActive || this.state.chunkIndex >= Math.max(0, this.state.totalChunks - 1);
    }
    if (this.progressEl) {
      const total = Math.max(1, this.state.totalChunks);
      const current = Math.min(total, this.state.chunkIndex + 1);
      this.progressEl.textContent = `${current} / ${total}`;
    }

    // Scale displayed duration live while dragging the speed slider before commit
    const activeRate = clampRate(this.state.rate || this.settings.rate);
    const displayRate = this.pendingRate ?? activeRate;
    const rateScale = displayRate > 0 ? activeRate / displayRate : 1;
    const totalSec = Math.max(0, this.state.totalDurationSec * rateScale);
    const ratio =
      this.isScrubbing && this.scrubPreviewRatio !== null
        ? this.scrubPreviewRatio
        : Math.max(0, Math.min(1, this.state.progress));
    const elapsedSec =
      this.isScrubbing && this.scrubPreviewRatio !== null
        ? ratio * totalSec
        : Math.min(totalSec, Math.max(0, this.state.elapsedSec * rateScale));

    const totalRounded = Math.max(0, Math.round(totalSec));
    const elapsedRounded = Math.min(totalRounded, Math.max(0, Math.round(elapsedSec)));

    if (this.elapsedTimeEl) {
      this.elapsedTimeEl.textContent = formatDuration(elapsedRounded);
    }
    if (this.totalTimeEl) {
      this.totalTimeEl.textContent = formatDuration(totalRounded);
    }
    if (this.scrubSlider) {
      this.scrubSlider.disabled = !isActive || this.state.totalChunks === 0;
      const pct = `${(ratio * 100).toFixed(2)}%`;
      this.scrubSlider.style.setProperty('--aispp-ra-progress', pct);
      this.scrubSlider.setAttribute(
        'aria-valuetext',
        `${formatDuration(elapsedRounded)} of ${formatDuration(totalRounded)}`
      );
      if (!this.isScrubbing) {
        this.scrubSlider.value = String(Math.round(ratio * SCRUB_MAX));
      }
    }
  }

  private renderIntoDom(): void {
    if (!this.mounted) return;

    const isPlaying = this.state.status === 'playing';
    const isActive = this.state.status !== 'idle';

    if (this.barEl) {
      this.barEl.hidden = !isActive;
    }
    if (this.popoverEl) {
      this.popoverEl.hidden = !this.popoverOpen;
    }

    if (this.playPauseBtn) {
      this.playPauseBtn.textContent = isPlaying ? '⏸' : '▶';
      this.playPauseBtn.title = isPlaying ? 'Pause (Alt+R)' : 'Resume (Alt+R)';
      this.playPauseBtn.setAttribute(
        'aria-label',
        isPlaying ? 'Pause reading (Alt+R)' : 'Resume reading (Alt+R)'
      );
    }

    this.renderProgressIntoDom();

    const displayRate = this.pendingRate ?? this.settings.rate;
    const speedText = formatSpeedLabel(displayRate);
    if (this.speedChipBtn) this.speedChipBtn.textContent = speedText;
    if (this.rateReadout) this.rateReadout.textContent = speedText;
    if (this.miniSpeedSlider && this.pendingRate === null) {
      this.miniSpeedSlider.value = String(displayRate);
    }
    if (this.rateSlider && this.pendingRate === null) {
      this.rateSlider.value = String(displayRate);
    }

    const displayPitch = this.pendingPitch ?? this.settings.pitch;
    if (this.pitchReadout) this.pitchReadout.textContent = formatPitchLabel(displayPitch);
    if (this.pitchSlider && this.pendingPitch === null) {
      this.pitchSlider.value = String(displayPitch);
    }

    if (this.voiceChipText) this.voiceChipText.textContent = this.voiceChipName;
    if (this.voiceChipBtn) {
      this.voiceChipBtn.setAttribute('aria-expanded', String(this.popoverOpen));
    }

    if (this.previewBtn) {
      this.previewBtn.textContent = this.state.previewing ? '⏹ Stop' : '▶ Preview';
      this.previewBtn.setAttribute(
        'aria-label',
        this.state.previewing ? 'Stop voice preview' : 'Preview selected voice'
      );
    }

    if (this.skipCodeSwitch) {
      this.skipCodeSwitch.checked = Boolean(this.settings.skipCodeBlocks);
      this.skipCodeSwitch.setAttribute('aria-checked', String(Boolean(this.settings.skipCodeBlocks)));
    }
    if (this.announceCodeSwitch) {
      this.announceCodeSwitch.checked = Boolean(this.settings.announceSkippedCode);
      this.announceCodeSwitch.setAttribute(
        'aria-checked',
        String(Boolean(this.settings.announceSkippedCode))
      );
    }
    if (this.escStopSwitch) {
      this.escStopSwitch.checked = Boolean(this.settings.escToStop);
      this.escStopSwitch.setAttribute('aria-checked', String(Boolean(this.settings.escToStop)));
    }

    this.populateVoiceDropdown();
    this.applyDockPosition();
  }

  private populateVoiceDropdown(): void {
    if (!this.voiceSelect) return;

    const query = this.searchQuery.trim().toLowerCase();
    const curVal = this.settings.voiceURI || '';
    const selectKey = `${query}\0${curVal}\0${this.voices.map((v) => v.voice.voiceURI).join('|')}`;
    if (selectKey === this.lastVoiceSelectKey) {
      if (this.emptyVoicesEl) {
        this.emptyVoicesEl.hidden = this.voices.length > 0;
      }
      return;
    }
    this.lastVoiceSelectKey = selectKey;
    const filtered = query
      ? this.voices.filter(
          (v) =>
            v.label.toLowerCase().includes(query) ||
            v.voice.name.toLowerCase().includes(query) ||
            v.voice.lang.toLowerCase().includes(query)
        )
      : this.voices;

    clearChildren(this.voiceSelect);

    this.voiceSelect.appendChild(
      h('option', { value: '', selected: curVal === '' }, 'Auto (Best Available)')
    );

    const recommended = filtered.filter((v) => v.recommended);
    const others = filtered.filter((v) => !v.recommended);

    if (recommended.length > 0 && others.length > 0) {
      const recGroup = h(
        'optgroup',
        { label: 'Recommended' },
        recommended.map((item) =>
          h(
            'option',
            {
              value: item.voice.voiceURI,
              selected: item.voice.voiceURI === curVal,
            },
            item.label
          )
        )
      );
      const otherGroup = h(
        'optgroup',
        { label: 'All Voices' },
        others.map((item) =>
          h(
            'option',
            {
              value: item.voice.voiceURI,
              selected: item.voice.voiceURI === curVal,
            },
            item.label
          )
        )
      );
      this.voiceSelect.append(recGroup, otherGroup);
    } else {
      for (const item of filtered) {
        this.voiceSelect.appendChild(
          h(
            'option',
            {
              value: item.voice.voiceURI,
              selected: item.voice.voiceURI === curVal,
            },
            item.label
          )
        );
      }
    }

    // Preserve currently saved voiceURI even if filtered out or voices are still loading
    if (
      curVal &&
      !filtered.some((item) => item.voice.voiceURI === curVal)
    ) {
      const exactMatch = this.voices.find((item) => item.voice.voiceURI === curVal);
      this.voiceSelect.appendChild(
        h('option', { value: curVal, selected: true }, exactMatch?.label ?? curVal)
      );
    }

    this.voiceSelect.value = curVal;

    if (this.emptyVoicesEl) {
      this.emptyVoicesEl.hidden = this.voices.length > 0;
    }
  }
}
