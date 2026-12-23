import type { ShadowUiHost } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import {
  MAX_PITCH,
  MAX_RATE,
  MIN_PITCH,
  MIN_RATE,
  formatSpeedLabel,
  type RankedVoice,
  type ReadAloudSettings,
  type SpeechPlaybackState,
} from './speech';

const PANEL_ID = 'player-dock';
const SPEED_PRESETS = [0.85, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0] as const;

export interface ReadAloudUiCallbacks {
  onTogglePlayPause(): void;
  onPrev(): void;
  onNext(): void;
  onStop(): void;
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

  private mounted = false;
  private popoverOpen = false;
  private searchQuery = '';
  private settings: ReadAloudSettings;
  private state: SpeechPlaybackState;
  private voices: RankedVoice[] = [];
  private voiceChipName = 'Auto Voice';

  // DOM refs (pure h() inside Shadow DOM)
  private dockEl: HTMLDivElement | null = null;
  private barEl: HTMLDivElement | null = null;
  private playPauseBtn: HTMLButtonElement | null = null;
  private prevBtn: HTMLButtonElement | null = null;
  private nextBtn: HTMLButtonElement | null = null;
  private progressEl: HTMLSpanElement | null = null;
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
    callbacks: ReadAloudUiCallbacks
  ) {
    this.ui = ui;
    this.settings = { ...initialSettings };
    this.state = { ...initialState };
    this.callbacks = callbacks;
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

  dispose(): void {
    this.popoverOpen = false;
    this.unmountDock();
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
        const val = parseFloat((e.target as HTMLInputElement).value);
        if (Number.isFinite(val)) {
          this.callbacks.onRateChange(val);
        }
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
        const val = parseFloat((e.target as HTMLInputElement).value);
        if (Number.isFinite(val)) {
          this.callbacks.onPitchChange(val);
        }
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
        title: 'Pause',
        'aria-label': 'Pause reading',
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
          const cur = this.settings.rate;
          const next =
            SPEED_PRESETS.find((preset) => preset > cur + 0.02) ?? SPEED_PRESETS[0];
          this.callbacks.onRateChange(next);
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
        const val = parseFloat((e.target as HTMLInputElement).value);
        if (Number.isFinite(val)) {
          this.callbacks.onRateChange(val);
        }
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

    this.barEl = h(
      'div',
      {
        className: 'aispp-ra-bar',
        role: 'region',
        'aria-label': 'Read Aloud player',
        hidden: this.state.status === 'idle',
      },
      this.playPauseBtn,
      this.prevBtn,
      this.nextBtn,
      stopBtn,
      this.progressEl,
      h('span', { className: 'aispp-ra-divider', 'aria-hidden': 'true' }),
      h('div', { className: 'aispp-ra-speed-wrap' }, this.speedChipBtn, this.miniSpeedSlider),
      this.voiceChipBtn
    );

    this.dockEl = h('div', { className: 'aispp-ra-dock' }, this.popoverEl, this.barEl);
    this.ui.mountFloatingPanel(PANEL_ID, this.dockEl);
    this.mounted = true;
  }

  private unmountDock(): void {
    if (!this.mounted) return;
    this.ui.unmountFloatingPanel(PANEL_ID);
    this.mounted = false;
    this.dockEl = null;
    this.barEl = null;
    this.playPauseBtn = null;
    this.prevBtn = null;
    this.nextBtn = null;
    this.progressEl = null;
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
      this.playPauseBtn.title = isPlaying ? 'Pause' : 'Resume';
      this.playPauseBtn.setAttribute('aria-label', isPlaying ? 'Pause reading' : 'Resume reading');
    }
    if (this.prevBtn) {
      this.prevBtn.disabled = !isActive || this.state.chunkIndex <= 0;
    }
    if (this.nextBtn) {
      this.nextBtn.disabled = !isActive || this.state.chunkIndex >= Math.max(0, this.state.totalChunks - 1);
    }
    if (this.progressEl) {
      const total = Math.max(1, this.state.totalChunks);
      const current = Math.min(total, this.state.chunkIndex + 1);
      this.progressEl.textContent = `${current} / ${total}`;
    }

    const speedText = formatSpeedLabel(this.settings.rate);
    if (this.speedChipBtn) this.speedChipBtn.textContent = speedText;
    if (this.miniSpeedSlider) this.miniSpeedSlider.value = String(this.settings.rate);
    if (this.rateSlider) this.rateSlider.value = String(this.settings.rate);
    if (this.rateReadout) this.rateReadout.textContent = speedText;

    if (this.pitchSlider) this.pitchSlider.value = String(this.settings.pitch);
    if (this.pitchReadout) this.pitchReadout.textContent = formatPitchLabel(this.settings.pitch);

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
  }

  private populateVoiceDropdown(): void {
    if (!this.voiceSelect) return;

    const query = this.searchQuery.trim().toLowerCase();
    const curVal = this.settings.voiceURI || '';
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
