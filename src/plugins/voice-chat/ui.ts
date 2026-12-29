import type { DisposableTracker, SelectOption, ShadowUiHost } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import {
  DEFAULT_VIEWPORT_MARGIN,
  DRAG_THRESHOLD_PX,
  applyClampedEdgePosition,
  applyDefaultEdgePosition,
  getViewportSize,
  hasMeasuredLayout,
  listenViewportResize,
  measureBoxSize,
  observeElementResize,
  parseStoredPosition,
  registerFloatingWidget,
  resolveFloatingWidgetDragEnd,
  resolveFloatingWidgets,
  type BoxSize,
  type EdgePosition,
} from '../../core/ui/position';
import {
  createCloseIcon,
  createGearIcon,
  createGripIcon,
  createMicIcon,
  createSpeakerIcon,
  createStopIcon,
} from './icons';
import type { VoiceState } from './state-machine';

export interface VoiceChatUiSettings {
  autoRead: boolean;
  autoMic: boolean;
  autoSend: boolean;
  skipCodeBlocks: boolean;
  escToStop: boolean;
  voiceName: string;
  rate: number;
  silenceSec: number;
  panelPos?: EdgePosition | null;
  panelX: number | null;
  panelY: number | null;
}

export interface VoiceChatUiCallbacks {
  onTurnOn(): void;
  onTurnOff(): void;
  onTalkClick(): void;
  onReadClick(): void;
  onStopClick(): void;
  onSettingChange(partial: Partial<VoiceChatUiSettings>): void;
  onPositionCommit(pos: EdgePosition): void;
  onResetPosition(): void;
  getVoiceOptions(): SelectOption[];
}

export interface VoiceChatUiRenderState {
  voiceState: VoiceState;
  statusDetail: string | null;
  speechRecognitionSupported: boolean;
  speechSynthesisSupported: boolean;
}

const PILL_PANEL_ID = 'bar';
const SETTINGS_DIALOG_ID = 'settings';
const VOICE_WIDGET_ID = 'voice-chat-pill';
const VOICE_WIDGET_PRIORITY = 30;
const OFF_PILL_FALLBACK_SIZE: BoxSize = { width: 122, height: 34 };
const ACTIVE_PILL_FALLBACK_SIZE: BoxSize = { width: 296, height: 36 };
export const DEFAULT_VOICE_PILL_POS: EdgePosition = {
  anchorX: 'right',
  offsetX: 16,
  anchorY: 'bottom',
  offsetY: 64,
};

const NO_SPEECH_RECOGNITION_TIP =
  'Voice dictation unavailable in this browser (Web Speech Recognition not supported).';
const NO_SPEECH_SYNTHESIS_TIP = 'Speech playback unavailable in this browser.';

export class VoiceChatUi {
  private readonly ui: ShadowUiHost;
  private readonly callbacks: VoiceChatUiCallbacks;
  private readonly timers?: DisposableTracker;

  private settings: VoiceChatUiSettings;
  private renderState: VoiceChatUiRenderState;

  private pillEl: HTMLDivElement | null = null;
  private bodyEl: HTMLDivElement | null = null;
  private statusTextEl: HTMLSpanElement | null = null;
  private lastRenderedStateKey: VoiceState | null = null;

  private dialogEl: HTMLDialogElement | null = null;
  private voiceSelectEl: HTMLSelectElement | null = null;
  private rateSliderEl: HTMLInputElement | null = null;
  private rateValEl: HTMLSpanElement | null = null;
  private silenceSliderEl: HTMLInputElement | null = null;
  private silenceValEl: HTMLSpanElement | null = null;
  private readonly switchRefs = new Map<string, HTMLInputElement>();

  private savedEdgePos: EdgePosition | null = null;
  private isDragging = false;
  private unbindResize: (() => void) | null = null;
  private unbindElementResize: (() => void) | null = null;
  private unregisterCollision: (() => void) | null = null;
  private pendingClampRafId: number | null = null;

  constructor(
    ui: ShadowUiHost,
    initialSettings: VoiceChatUiSettings,
    initialRenderState: VoiceChatUiRenderState,
    callbacks: VoiceChatUiCallbacks,
    timers?: DisposableTracker
  ) {
    this.ui = ui;
    this.settings = { ...initialSettings };
    this.renderState = { ...initialRenderState };
    this.callbacks = callbacks;
    this.timers = timers;
  }

  mount(): void {
    if (this.pillEl) return;

    this.savedEdgePos = this.parseSettingsPosition(this.settings);

    const dragHandle = h(
      'span',
      {
        className: 'aispp-vc-drag',
        title: 'Drag to reposition Voice Chat',
        'aria-hidden': 'true',
      },
      createGripIcon()
    );

    this.bodyEl = h('div', { className: 'aispp-vc-body' });

    this.pillEl = h(
      'div',
      {
        className: 'aispp-vc-pill is-off',
        role: 'region',
        'aria-label': 'Voice Chat',
      },
      dragHandle,
      this.bodyEl
    );

    this.attachDrag(this.pillEl, dragHandle);
    this.ui.mountFloatingPanel(PILL_PANEL_ID, this.pillEl);

    this.renderPill(true);

    this.unregisterCollision = registerFloatingWidget({
      id: VOICE_WIDGET_ID,
      element: this.pillEl,
      priority: VOICE_WIDGET_PRIORITY,
      fallbackSize: this.getFallbackSize(),
      getDesiredPosition: () => this.savedEdgePos ?? DEFAULT_VOICE_PILL_POS,
      isActive: () => !this.isDragging,
      applyDesired: () => this.applyOwnPosition(),
    });

    this.unbindElementResize = observeElementResize(this.pillEl, () => {
      if (!this.isDragging) {
        this.applyPosition();
      }
    });

    this.unbindResize = listenViewportResize(() => {
      if (!this.isDragging) {
        this.applyPosition();
      }
    }, this.timers);

    this.applyPosition();
  }

  updateState(next: VoiceChatUiRenderState): void {
    const prevVoiceState = this.renderState.voiceState;
    const prevSr = this.renderState.speechRecognitionSupported;
    const prevTts = this.renderState.speechSynthesisSupported;
    this.renderState = { ...next };

    const structureChanged =
      prevVoiceState !== next.voiceState ||
      prevSr !== next.speechRecognitionSupported ||
      prevTts !== next.speechSynthesisSupported;

    this.renderPill(structureChanged);

    if (structureChanged) {
      // Pill width changes cleanly between compact 'off' chip and active pill; re-check collisions.
      this.applyPosition();
    }
  }

  updateSettings(next: VoiceChatUiSettings): void {
    this.settings = { ...next };
    this.savedEdgePos = this.parseSettingsPosition(next);
    this.syncModalControlsFromSettings();
    if (!this.isDragging) {
      this.applyPosition();
    }
  }

  refreshVoiceOptions(): void {
    this.populateVoiceSelect();
  }

  openSettingsModal(): void {
    this.ensureSettingsDialog();
    if (!this.dialogEl) return;
    this.populateVoiceSelect();
    this.syncModalControlsFromSettings();

    if (!this.dialogEl.open) {
      if (typeof this.dialogEl.showModal === 'function') {
        this.dialogEl.showModal();
      } else {
        this.dialogEl.setAttribute('open', '');
      }
    }
  }

  closeSettingsModal(): void {
    if (this.dialogEl?.open) {
      if (typeof this.dialogEl.close === 'function') {
        this.dialogEl.close();
      } else {
        this.dialogEl.removeAttribute('open');
      }
    }
  }

  isSettingsModalOpen(): boolean {
    return Boolean(this.dialogEl?.open);
  }

  getPillElement(): HTMLDivElement | null {
    return this.pillEl;
  }

  getDialogElement(): HTMLDialogElement | null {
    return this.dialogEl;
  }

  dispose(): void {
    if (
      this.pendingClampRafId !== null &&
      typeof window !== 'undefined' &&
      typeof window.cancelAnimationFrame === 'function'
    ) {
      window.cancelAnimationFrame(this.pendingClampRafId);
      this.pendingClampRafId = null;
    }
    this.unregisterCollision?.();
    this.unregisterCollision = null;
    this.unbindElementResize?.();
    this.unbindElementResize = null;
    this.unbindResize?.();
    this.unbindResize = null;
    this.closeSettingsModal();
    this.ui.unmountDialog(SETTINGS_DIALOG_ID);
    this.ui.unmountFloatingPanel(PILL_PANEL_ID);
    this.switchRefs.clear();
    this.pillEl = null;
    this.bodyEl = null;
    this.statusTextEl = null;
    this.lastRenderedStateKey = null;
    this.dialogEl = null;
    this.voiceSelectEl = null;
    this.rateSliderEl = null;
    this.rateValEl = null;
    this.silenceSliderEl = null;
    this.silenceValEl = null;
    this.isDragging = false;
  }

  private getFallbackSize(): BoxSize {
    return this.renderState.voiceState === 'off'
      ? OFF_PILL_FALLBACK_SIZE
      : ACTIVE_PILL_FALLBACK_SIZE;
  }

  private parseSettingsPosition(settings: VoiceChatUiSettings): EdgePosition | null {
    const viewport = getViewportSize();
    const fallback = this.getFallbackSize();
    if (settings.panelPos) {
      return parseStoredPosition(settings.panelPos, fallback, viewport, DEFAULT_VIEWPORT_MARGIN);
    }
    if (typeof settings.panelX === 'number' && typeof settings.panelY === 'number') {
      return parseStoredPosition(
        { x: settings.panelX, y: settings.panelY },
        fallback,
        viewport,
        DEFAULT_VIEWPORT_MARGIN
      );
    }
    return null;
  }

  private applyOwnPosition(): void {
    if (!this.pillEl) return;
    const fallbackSize = this.getFallbackSize();
    if (!this.savedEdgePos) {
      applyDefaultEdgePosition(this.pillEl, DEFAULT_VOICE_PILL_POS, {
        fallbackSize,
        margin: DEFAULT_VIEWPORT_MARGIN,
      });
    } else {
      applyClampedEdgePosition(this.pillEl, this.savedEdgePos, {
        fallbackSize,
        margin: DEFAULT_VIEWPORT_MARGIN,
      });
    }
  }

  private applyPosition(): void {
    if (!this.pillEl) return;
    this.applyOwnPosition();
    resolveFloatingWidgets();

    if (
      !hasMeasuredLayout(this.pillEl) &&
      this.pendingClampRafId === null &&
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      this.pendingClampRafId = window.requestAnimationFrame(() => {
        this.pendingClampRafId = null;
        if (this.pillEl && !this.isDragging && hasMeasuredLayout(this.pillEl)) {
          this.applyPosition();
        }
      });
    }
  }

  private defaultStatusText(voiceState: VoiceState): string {
    switch (voiceState) {
      case 'off':
        return 'Voice';
      case 'ready':
        return 'Voice Ready';
      case 'listening':
        return 'Listening…';
      case 'speaking':
        return 'Speaking…';
      case 'waiting':
        return 'AI replying…';
    }
  }

  private renderPill(forceRebuild: boolean): void {
    if (!this.pillEl || !this.bodyEl) return;
    const { voiceState, statusDetail, speechRecognitionSupported, speechSynthesisSupported } =
      this.renderState;

    this.pillEl.className = `aispp-vc-pill is-${voiceState}`;
    this.pillEl.dataset.voiceState = voiceState;

    const statusLabel = statusDetail || this.defaultStatusText(voiceState);

    if (!forceRebuild && this.lastRenderedStateKey === voiceState && this.statusTextEl) {
      this.statusTextEl.textContent = statusLabel;
      return;
    }

    this.lastRenderedStateKey = voiceState;
    clearChildren(this.bodyEl);
    this.statusTextEl = null;

    if (voiceState === 'off') {
      // Compact standby chip (~115–125px): muted dot + mic SVG + "Voice" + gear icon only
      const turnOnBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-vc-on-chip',
          dataset: { vcAction: 'turn-on' },
          title: 'Turn on Voice Chat',
          'aria-label': 'Turn on Voice Chat',
          onClick: () => this.callbacks.onTurnOn(),
        },
        h('span', { className: 'aispp-vc-dot is-off', 'aria-hidden': 'true' }),
        createMicIcon(13),
        h('span', {}, 'Voice')
      );

      const gearBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-vc-icon-btn',
          dataset: { vcAction: 'settings' },
          title: 'Voice Chat settings',
          'aria-label': 'Voice Chat settings',
          onClick: () => this.openSettingsModal(),
        },
        createGearIcon(13)
      );

      this.bodyEl.append(turnOnBtn, gearBtn);
      return;
    }

    // Active states: 'ready' | 'listening' | 'speaking' | 'waiting'
    const dot = h('span', {
      className: `aispp-vc-dot is-${voiceState}`,
      'aria-hidden': 'true',
    });
    this.statusTextEl = h('span', { className: 'aispp-vc-status' }, statusLabel);
    const statusWrap = h('span', { className: 'aispp-vc-status-wrap' }, dot, this.statusTextEl);
    const sep = h('span', { className: 'aispp-vc-sep', 'aria-hidden': 'true' });

    const offBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-vc-btn is-ghost',
        dataset: { vcAction: 'turn-off' },
        title: 'Turn Voice Chat off immediately',
        'aria-label': 'Turn Voice Chat off',
        onClick: () => this.callbacks.onTurnOff(),
      },
      'Off'
    );

    if (voiceState === 'ready') {
      const talkBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-vc-btn',
          dataset: { vcAction: 'talk' },
          disabled: !speechRecognitionSupported,
          title: speechRecognitionSupported ? 'Start listening' : NO_SPEECH_RECOGNITION_TIP,
          'aria-label': speechRecognitionSupported
            ? 'Start talking'
            : NO_SPEECH_RECOGNITION_TIP,
          onClick: () => this.callbacks.onTalkClick(),
        },
        createMicIcon(13),
        h('span', {}, 'Talk')
      );

      const readBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-vc-btn',
          dataset: { vcAction: 'read' },
          disabled: !speechSynthesisSupported,
          title: speechSynthesisSupported ? 'Read latest AI reply' : NO_SPEECH_SYNTHESIS_TIP,
          'aria-label': speechSynthesisSupported
            ? 'Read latest AI reply'
            : NO_SPEECH_SYNTHESIS_TIP,
          onClick: () => this.callbacks.onReadClick(),
        },
        createSpeakerIcon(13),
        h('span', {}, 'Read')
      );

      const gearBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-vc-icon-btn',
          dataset: { vcAction: 'settings' },
          title: 'Voice Chat settings',
          'aria-label': 'Voice Chat settings',
          onClick: () => this.openSettingsModal(),
        },
        createGearIcon(13)
      );

      this.bodyEl.append(statusWrap, sep, talkBtn, readBtn, gearBtn, offBtn);
      return;
    }

    if (voiceState === 'listening' || voiceState === 'speaking') {
      const stopBtn = h(
        'button',
        {
          type: 'button',
          className: 'aispp-vc-btn is-danger',
          dataset: { vcAction: 'stop' },
          title: voiceState === 'listening' ? 'Stop listening' : 'Stop speaking',
          'aria-label': voiceState === 'listening' ? 'Stop listening' : 'Stop speaking',
          onClick: () => this.callbacks.onStopClick(),
        },
        createStopIcon(11),
        h('span', {}, 'Stop')
      );

      this.bodyEl.append(statusWrap, sep, stopBtn, offBtn);
      return;
    }

    // 'waiting'
    this.bodyEl.append(statusWrap, sep, offBtn);
  }

  private ensureSettingsDialog(): void {
    if (this.dialogEl) return;

    const titleId = 'aispp-vc-settings-title';

    const closeBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-vc-icon-btn',
        'aria-label': 'Close Voice Chat settings',
        autofocus: true,
        onClick: () => this.closeSettingsModal(),
      },
      createCloseIcon(15)
    );

    const head = h(
      'div',
      { className: 'aispp-vc-modal-head' },
      h(
        'h2',
        { id: titleId, className: 'aispp-vc-modal-title' },
        createMicIcon(15),
        h('span', {}, 'Voice Chat Settings')
      ),
      closeBtn
    );

    const intro = h(
      'div',
      { className: 'aispp-vc-modal-intro' },
      'Hands-free loop: speak → pause to send → hear reply → auto-listen again. Turning Voice Off stops mic and audio immediately.'
    );

    const makeToggleRow = (
      key: 'autoRead' | 'autoMic' | 'autoSend' | 'skipCodeBlocks' | 'escToStop',
      label: string,
      subtitle: string
    ): HTMLDivElement => {
      const checked = Boolean(this.settings[key]);
      const sw = h('input', {
        type: 'checkbox',
        role: 'switch',
        className: 'aispp-switch',
        checked,
        'aria-checked': String(checked),
        'aria-label': label,
        dataset: { settingKey: key },
        onChange: () => {
          const val = sw.checked;
          sw.setAttribute('aria-checked', String(val));
          this.settings = { ...this.settings, [key]: val };
          this.callbacks.onSettingChange({ [key]: val });
        },
      });
      this.switchRefs.set(key, sw);
      return h(
        'div',
        { className: 'aispp-vc-setting-row' },
        h(
          'div',
          { className: 'aispp-vc-setting-meta' },
          h('span', { className: 'aispp-vc-setting-label' }, label),
          h('span', { className: 'aispp-vc-setting-sub' }, subtitle)
        ),
        sw
      );
    };

    this.voiceSelectEl = h('select', {
      className: 'aispp-vc-select',
      'aria-label': 'Speech voice',
      onChange: () => {
        if (!this.voiceSelectEl) return;
        const val = this.voiceSelectEl.value;
        this.settings = { ...this.settings, voiceName: val };
        this.callbacks.onSettingChange({ voiceName: val });
      },
    });

    const voiceRow = h(
      'div',
      { className: 'aispp-vc-setting-col' },
      h(
        'div',
        { className: 'aispp-vc-setting-meta' },
        h('span', { className: 'aispp-vc-setting-label' }, 'Voice'),
        h(
          'span',
          { className: 'aispp-vc-setting-sub' },
          'Browser speech voice used to read AI replies aloud.'
        )
      ),
      this.voiceSelectEl
    );

    this.rateValEl = h('span', { className: 'aispp-vc-readout' }, `${this.settings.rate.toFixed(1)}x`);
    this.rateSliderEl = h('input', {
      type: 'range',
      className: 'aispp-vc-range',
      min: '0.7',
      max: '2.0',
      step: '0.1',
      value: String(this.settings.rate),
      'aria-label': 'Speech speed',
      onInput: () => {
        if (!this.rateSliderEl || !this.rateValEl) return;
        const val = Number.parseFloat(this.rateSliderEl.value);
        if (!Number.isFinite(val)) return;
        this.rateValEl.textContent = `${val.toFixed(1)}x`;
        this.settings = { ...this.settings, rate: val };
        this.callbacks.onSettingChange({ rate: val });
      },
    });

    const speedRow = h(
      'div',
      { className: 'aispp-vc-setting-row' },
      h(
        'div',
        { className: 'aispp-vc-setting-meta' },
        h('span', { className: 'aispp-vc-setting-label' }, 'Speed'),
        h('span', { className: 'aispp-vc-setting-sub' }, 'Playback speed for spoken AI replies.')
      ),
      h('div', { className: 'aispp-vc-slider-wrap' }, this.rateSliderEl, this.rateValEl)
    );

    this.silenceValEl = h(
      'span',
      { className: 'aispp-vc-readout' },
      `${this.settings.silenceSec.toFixed(1)}s`
    );
    this.silenceSliderEl = h('input', {
      type: 'range',
      className: 'aispp-vc-range',
      min: '1.5',
      max: '6.0',
      step: '0.5',
      value: String(this.settings.silenceSec),
      'aria-label': 'Silence timeout',
      onInput: () => {
        if (!this.silenceSliderEl || !this.silenceValEl) return;
        const val = Number.parseFloat(this.silenceSliderEl.value);
        if (!Number.isFinite(val)) return;
        this.silenceValEl.textContent = `${val.toFixed(1)}s`;
        this.settings = { ...this.settings, silenceSec: val };
        this.callbacks.onSettingChange({ silenceSec: val });
      },
    });

    const silenceRow = h(
      'div',
      { className: 'aispp-vc-setting-row' },
      h(
        'div',
        { className: 'aispp-vc-setting-meta' },
        h('span', { className: 'aispp-vc-setting-label' }, 'Silence timeout'),
        h(
          'span',
          { className: 'aispp-vc-setting-sub' },
          'Seconds of quiet after speaking before auto-sending.'
        )
      ),
      h('div', { className: 'aispp-vc-slider-wrap' }, this.silenceSliderEl, this.silenceValEl)
    );

    const body = h(
      'div',
      { className: 'aispp-vc-modal-body' },
      makeToggleRow(
        'autoRead',
        'Auto-Read AI replies',
        'Automatically read each new AI response aloud as soon as it finishes.'
      ),
      makeToggleRow(
        'autoMic',
        'Auto-Mic after speaking',
        'Re-open the microphone automatically after an AI reply finishes reading.'
      ),
      makeToggleRow(
        'autoSend',
        'Auto-Send after silence',
        'Submit your dictated message after you pause for the silence timeout.'
      ),
      makeToggleRow(
        'skipCodeBlocks',
        'Skip code blocks',
        'Summarize code blocks instead of reading raw syntax aloud.'
      ),
      makeToggleRow(
        'escToStop',
        'Press Esc to stop',
        'Press Escape anywhere on the page to stop listening or speaking.'
      ),
      voiceRow,
      speedRow,
      silenceRow
    );

    const resetPosBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm',
        onClick: () => this.callbacks.onResetPosition(),
      },
      'Reset Pill Position'
    );

    const doneBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-btn aispp-btn-sm aispp-btn-primary',
        onClick: () => this.closeSettingsModal(),
      },
      'Done'
    );

    const foot = h('div', { className: 'aispp-vc-modal-foot' }, resetPosBtn, doneBtn);

    const dialog = h(
      'dialog',
      {
        className: 'aispp-dialog aispp-vc-dialog',
        'aria-labelledby': titleId,
        closedby: 'any',
      },
      head,
      intro,
      body,
      foot
    );

    // Light-dismiss backdrop click fallback for browsers without native closedby support
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e)) {
          this.closeSettingsModal();
        }
      });
    }

    this.dialogEl = dialog;
    this.ui.mountDialog(SETTINGS_DIALOG_ID, dialog);
  }

  private populateVoiceSelect(): void {
    if (!this.voiceSelectEl) return;
    clearChildren(this.voiceSelectEl);
    for (const opt of this.callbacks.getVoiceOptions()) {
      this.voiceSelectEl.appendChild(
        h('option', { value: opt.value, selected: opt.value === this.settings.voiceName }, opt.label)
      );
    }
    this.voiceSelectEl.value = this.settings.voiceName;
  }

  private syncModalControlsFromSettings(): void {
    for (const [key, sw] of this.switchRefs.entries()) {
      const checked = Boolean(this.settings[key as keyof VoiceChatUiSettings]);
      sw.checked = checked;
      sw.setAttribute('aria-checked', String(checked));
    }
    if (this.voiceSelectEl) {
      this.voiceSelectEl.value = this.settings.voiceName;
    }
    if (this.rateSliderEl && this.rateValEl) {
      this.rateSliderEl.value = String(this.settings.rate);
      this.rateValEl.textContent = `${this.settings.rate.toFixed(1)}x`;
    }
    if (this.silenceSliderEl && this.silenceValEl) {
      this.silenceSliderEl.value = String(this.settings.silenceSec);
      this.silenceValEl.textContent = `${this.settings.silenceSec.toFixed(1)}s`;
    }
  }

  private attachDrag(pill: HTMLDivElement, handle: HTMLElement): void {
    let pointerActive = false;
    let hasDragged = false;
    let pointerId = -1;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      pointerActive = true;
      hasDragged = false;
      pointerId = e.pointerId;
      const rect = pill.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      e.preventDefault();
    });

    handle.addEventListener('pointermove', (e) => {
      if (!pointerActive || e.pointerId !== pointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      if (!hasDragged) {
        if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
        hasDragged = true;
        this.isDragging = true;
        pill.style.right = 'auto';
        pill.style.bottom = 'auto';
        pill.style.left = `${Math.round(origLeft)}px`;
        pill.style.top = `${Math.round(origTop)}px`;
        try {
          handle.setPointerCapture(pointerId);
        } catch {}
      }

      const viewport = getViewportSize();
      const size = measureBoxSize(pill, this.getFallbackSize());
      const maxLeft = Math.max(DEFAULT_VIEWPORT_MARGIN, viewport.width - size.width - DEFAULT_VIEWPORT_MARGIN);
      const maxTop = Math.max(DEFAULT_VIEWPORT_MARGIN, viewport.height - size.height - DEFAULT_VIEWPORT_MARGIN);
      const nx = Math.max(DEFAULT_VIEWPORT_MARGIN, Math.min(maxLeft, origLeft + dx));
      const ny = Math.max(DEFAULT_VIEWPORT_MARGIN, Math.min(maxTop, origTop + dy));
      pill.style.left = `${Math.round(nx)}px`;
      pill.style.top = `${Math.round(ny)}px`;
    });

    const finishDrag = (e: PointerEvent, canceled: boolean) => {
      if (!pointerActive || e.pointerId !== pointerId) return;
      const didDrag = hasDragged;
      pointerActive = false;
      hasDragged = false;
      this.isDragging = false;
      if (didDrag) {
        try {
          handle.releasePointerCapture(pointerId);
        } catch {}
      }
      pointerId = -1;

      if (!didDrag) return;
      if (canceled) {
        this.applyPosition();
        return;
      }

      const rect = pill.getBoundingClientRect();
      const fallback = this.getFallbackSize();
      const size = measureBoxSize(pill, {
        width: rect.width >= 16 ? Math.round(rect.width) : fallback.width,
        height: rect.height >= 16 ? Math.round(rect.height) : fallback.height,
      });

      const { edgePos } = resolveFloatingWidgetDragEnd(
        VOICE_WIDGET_ID,
        { left: rect.left, top: rect.top },
        size
      );
      this.savedEdgePos = edgePos;
      this.applyPosition();
      this.callbacks.onPositionCommit(edgePos);
    };

    handle.addEventListener('pointerup', (e) => finishDrag(e, false));
    handle.addEventListener('pointercancel', (e) => finishDrag(e, true));
  }
}
