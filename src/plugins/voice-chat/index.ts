import type { MicSnapshot } from '../../adapters/aistudio/types';
import type { PluginContext, PowerpackPlugin, SelectOption } from '../../core/types';
import { clearChildren, h } from '../../core/ui/dom';
import { chunkTextForSpeech, pickPreferredVoice } from './tts';

export interface VoiceChatSettings extends Record<string, unknown> {
  voiceMode: boolean;
  autoRead: boolean;
  autoMic: boolean;
  autoSend: boolean;
  skipCodeBlocks: boolean;
  escToStop: boolean;
  voiceName: string;
  rate: number;
  silenceSec: number;
  panelX: number | null;
  panelY: number | null;
}

type VoiceState = 'IDLE' | 'LISTENING' | 'GENERATING' | 'SPEAKING';

const DEFAULT_SETTINGS: VoiceChatSettings = {
  voiceMode: true,
  autoRead: true,
  autoMic: true,
  autoSend: true,
  skipCodeBlocks: true,
  escToStop: false,
  voiceName: '',
  rate: 1.1,
  silenceSec: 3.0,
  panelX: null,
  panelY: null,
};

const VOICE_CSS = `
.aispp-voice-panel {
  position: fixed;
  top: 14px;
  right: 330px;
  z-index: 2147483625;
  background: #1e1f20;
  color: #e3e3e3;
  border: 1px solid #3c4043;
  border-radius: 14px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
  font-family: var(--aispp-font);
  font-size: 13px;
  user-select: none;
  min-width: 270px;
  max-width: 325px;
  overflow: hidden;
}

.aispp-voice-header {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 8px 10px;
  cursor: grab;
  background: #252729;
  touch-action: none;
}

.aispp-voice-header:active { cursor: grabbing; }

.aispp-v-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #777;
  flex-shrink: 0;
  transition: background 0.2s, box-shadow 0.2s;
}
.aispp-v-dot.on { background: #34a853; box-shadow: 0 0 8px #34a853; }
.aispp-v-dot.speaking { background: #8ab4f8; box-shadow: 0 0 8px #8ab4f8; }
.aispp-v-dot.listening { background: #f28b82; box-shadow: 0 0 8px #f28b82; }
.aispp-v-dot.generating { background: #fdd663; box-shadow: 0 0 8px #fdd663; }

.aispp-voice-status {
  flex: 1;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12.5px;
}

.aispp-v-btn {
  background: #303134;
  color: #e3e3e3;
  border: 1px solid #44474a;
  border-radius: 8px;
  padding: 4px 7px;
  cursor: pointer;
  font-size: 12px;
  line-height: 1.2;
  transition: background 0.15s;
}
.aispp-v-btn:hover { background: #3c4043; }
.aispp-v-btn.primary-on { background: #1e4620; border-color: #34a853; color: #a8dab5; }
.aispp-v-btn.listening-on { background: #5c2427; border-color: #f28b82; color: #f6aea9; }
.aispp-v-btn.danger { background: #4c2326; border-color: #f28b82; color: #f6aea9; }

.aispp-voice-settings {
  display: none;
  padding: 10px 12px 12px;
  border-top: 1px solid #3c4043;
  flex-direction: column;
  gap: 9px;
}
.aispp-voice-settings.open { display: flex; }

.aispp-v-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aispp-v-row label {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  font-size: 12.5px;
}
.aispp-v-select {
  width: 100%;
  background: #131314;
  color: #e3e3e3;
  border: 1px solid #44474a;
  border-radius: 6px;
  padding: 4px 6px;
  font-size: 12px;
}
.aispp-v-range { width: 115px; accent-color: #8ab4f8; }
.aispp-v-diag {
  font-size: 11px;
  color: #a8dab5;
  background: #131314;
  padding: 6px;
  border-radius: 6px;
  white-space: pre-wrap;
  display: none;
  font-family: var(--aispp-mono);
}
`;

function getSpeechSynthesisSafe(): SpeechSynthesis | null {
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
    return window.speechSynthesis || null;
  } catch {
    return null;
  }
}

function getVoiceOptions(): SelectOption[] {
  const opts: SelectOption[] = [{ value: '', label: 'Auto (Best English)' }];
  const synth = getSpeechSynthesisSafe();
  if (!synth) return opts;
  let rawVoices: SpeechSynthesisVoice[] = [];
  try {
    rawVoices = synth.getVoices() || [];
  } catch {
    rawVoices = [];
  }
  const voices = [...rawVoices].sort((a, b) => {
    const aEn = /^en/i.test(a.lang) ? 0 : 1;
    const bEn = /^en/i.test(b.lang) ? 0 : 1;
    if (aEn !== bEn) return aEn - bEn;
    return a.name.localeCompare(b.name);
  });
  for (const v of voices) {
    opts.push({ value: v.name, label: `${v.name} (${v.lang})` });
  }
  return opts;
}

class VoiceChatController {
  private ctx: PluginContext<VoiceChatSettings> | null = null;
  private settings: VoiceChatSettings = { ...DEFAULT_SETTINGS };

  private state: VoiceState = 'IDLE';
  private lastSpokenSignature = '';
  private lastSpokenText = '';
  private wasGenerating = false;
  private generationEndTimerId = -1;

  private micKnownActive = false;
  private programmaticMicClick = false;
  private restingMicSnapshot: MicSnapshot | null = null;

  private listeningBaseline = '';
  private lastTextValue = '';
  private lastTextChangeTime = 0;
  private hasSpokenNewText = false;
  private manualTypingUntil = 0;

  private ttsQueue: string[] = [];
  private ttsActive = false;
  private ttsCancelledManually = false;
  private availableVoices: SpeechSynthesisVoice[] = [];

  // UI refs inside Shadow DOM
  private panelEl: HTMLElement | null = null;
  private uiDot: HTMLSpanElement | null = null;
  private uiStatus: HTMLSpanElement | null = null;
  private uiToggleBtn: HTMLButtonElement | null = null;
  private uiMicBtn: HTMLButtonElement | null = null;
  private uiVoiceSelect: HTMLSelectElement | null = null;
  private uiDiag: HTMLDivElement | null = null;

  async init(ctx: PluginContext<VoiceChatSettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();
    this.resetRuntimeState();

    ctx.ui.addStyleSheet('voice-chat', VOICE_CSS);
    this.buildFloatingBar();
    this.loadVoices();

    const synth = getSpeechSynthesisSafe();
    if (synth && typeof synth.addEventListener === 'function') {
      try {
        ctx.timers.addEventListener(synth, 'voiceschanged', () => {
          this.loadVoices();
        });
      } catch {
        // Ignore browsers where SpeechSynthesis lacks EventTarget support
      }
    }
    // Retry voice loading on browsers (e.g. Firefox) where voices populate asynchronously after boot
    if (this.availableVoices.length === 0 && synth) {
      for (const delayMs of [350, 1200]) {
        ctx.timers.setTimeout(() => {
          if (this.availableVoices.length === 0) {
            this.loadVoices();
          }
        }, delayMs);
      }
    }

    // Replace legacy URL polling with shared route:change event
    ctx.bus.on('route:change', () => {
      this.stopSpeaking(false);
      this.micKnownActive = false;
      this.restingMicSnapshot = null;
      this.state = 'IDLE';
      this.updateStatusUI();
      ctx.timers.setTimeout(() => {
        this.captureRestingMicSnapshot();
        this.markExistingTurnsAsRead();
      }, 1200);
    });

    // Keyboard hooks (Esc to stop & manual typing detection)
    ctx.timers.addEventListener(
      window,
      'keydown',
      (e) => {
        if (
          this.settings.escToStop &&
          e.key === 'Escape' &&
          (this.state === 'SPEAKING' || this.state === 'LISTENING')
        ) {
          this.stopAll();
          return;
        }
        if (
          ctx.adapter.selectors.isPromptTextarea(e.target) &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.metaKey
        ) {
          this.manualTypingUntil = Date.now() + 8000;
          if (this.state === 'SPEAKING') this.stopSpeaking(true);
        }
      },
      true
    );

    // Sync mic tracker if user clicks AI Studio's native mic button manually
    ctx.timers.addEventListener(
      document,
      'click',
      (e) => {
        if (this.programmaticMicClick) return;
        const micBtn = ctx.adapter.selectors.findMicButton();
        if (micBtn && e.target instanceof Node && (e.target === micBtn || micBtn.contains(e.target))) {
          if (this.state === 'SPEAKING') this.stopSpeaking(true);
          this.micKnownActive = !this.micKnownActive;
        }
      },
      true
    );

    ctx.timers.setTimeout(() => {
      this.captureRestingMicSnapshot();
      this.markExistingTurnsAsRead();
    }, 1500);

    // 250ms tick loop for generation, mic, and silence detection (no URL polling)
    ctx.timers.setInterval(() => {
      this.tick();
    }, 250);
  }

  onSettingsChange(next: VoiceChatSettings): void {
    const prevVoiceMode = this.settings.voiceMode;
    this.settings = next;
    if (prevVoiceMode && !next.voiceMode) {
      this.stopAll();
    }
    this.syncPanelControlsFromSettings();
    this.updateStatusUI();
  }

  dispose(): void {
    this.stopSpeaking(true);
    this.setMicOff();
    if (this.ctx) {
      if (this.generationEndTimerId !== -1) {
        this.ctx.timers.clearTimeout(this.generationEndTimerId);
        this.generationEndTimerId = -1;
      }
      this.ctx.ui.unmountFloatingPanel('bar');
      this.ctx.ui.removeStyleSheet('voice-chat');
    }
    this.panelEl = null;
    this.uiDot = null;
    this.uiStatus = null;
    this.uiToggleBtn = null;
    this.uiMicBtn = null;
    this.uiVoiceSelect = null;
    this.uiDiag = null;
    this.resetRuntimeState();
    this.ctx = null;
  }

  private resetRuntimeState(): void {
    this.state = 'IDLE';
    this.lastSpokenSignature = '';
    this.lastSpokenText = '';
    this.wasGenerating = false;
    this.micKnownActive = false;
    this.programmaticMicClick = false;
    this.restingMicSnapshot = null;
    this.listeningBaseline = '';
    this.lastTextValue = '';
    this.lastTextChangeTime = 0;
    this.hasSpokenNewText = false;
    this.manualTypingUntil = 0;
    this.ttsQueue = [];
    this.ttsActive = false;
    this.ttsCancelledManually = false;
  }

  private async persistPartialSettings(partial: Partial<VoiceChatSettings>): Promise<void> {
    this.settings = { ...this.settings, ...partial };
    if (this.ctx) {
      this.settings = await this.ctx.storage.setSettings(partial);
    }
  }

  private captureRestingMicSnapshot(): void {
    if (!this.ctx || this.restingMicSnapshot || this.micKnownActive || this.state === 'LISTENING') {
      return;
    }
    const btn = this.ctx.adapter.selectors.findMicButton();
    if (btn) {
      this.restingMicSnapshot = this.ctx.adapter.selectors.getMicSnapshot(btn);
    }
  }

  private isMicCurrentlyActive(btn: HTMLElement | null): boolean {
    if (!this.ctx) return this.micKnownActive;
    return this.ctx.adapter.selectors.isMicActive(btn, this.restingMicSnapshot, this.micKnownActive);
  }

  private clickMicProgrammatically(micBtn: HTMLElement | null): void {
    if (!micBtn) return;
    this.programmaticMicClick = true;
    try {
      micBtn.click();
    } finally {
      if (this.ctx) {
        this.ctx.timers.setTimeout(() => {
          this.programmaticMicClick = false;
        }, 80);
      } else {
        this.programmaticMicClick = false;
      }
    }
  }

  private setMicOff(): boolean {
    const micBtn = this.ctx?.adapter.selectors.findMicButton() ?? null;
    if (micBtn && (this.micKnownActive || this.isMicCurrentlyActive(micBtn))) {
      this.clickMicProgrammatically(micBtn);
      this.micKnownActive = false;
      return true;
    }
    this.micKnownActive = false;
    return false;
  }

  private loadVoices(): void {
    const synth = getSpeechSynthesisSafe();
    if (!synth) return;
    try {
      this.availableVoices = synth.getVoices() || [];
    } catch {
      this.availableVoices = [];
    }
    this.populateVoiceSelect();
  }

  private stopSpeaking(manual = true): void {
    this.ttsCancelledManually = manual;
    this.ttsQueue = [];
    this.ttsActive = false;
    try {
      getSpeechSynthesisSafe()?.cancel();
    } catch {}
    if (this.state === 'SPEAKING') {
      this.state = 'IDLE';
      this.updateStatusUI();
    }
  }

  private stopAll(): void {
    this.stopSpeaking(true);
    this.setMicOff();
    this.hasSpokenNewText = false;
    if (this.state === 'LISTENING') {
      this.state = 'IDLE';
    }
    this.updateStatusUI('Stopped');
    this.ctx?.timers.setTimeout(() => {
      if (this.state === 'IDLE') this.updateStatusUI();
    }, 900);
  }

  private speakText(text: string): void {
    const synth = getSpeechSynthesisSafe();
    if (!text || !synth || typeof SpeechSynthesisUtterance !== 'function') return;
    this.stopSpeaking(false);
    this.lastSpokenText = text;
    this.ttsCancelledManually = false;
    this.ttsQueue = chunkTextForSpeech(text);
    if (!this.ttsQueue.length) return;

    this.ttsActive = true;
    this.state = 'SPEAKING';
    this.updateStatusUI();
    this.speakNextChunk();
  }

  private speakNextChunk(): void {
    if (!this.ttsActive || this.ttsCancelledManually || !this.ctx) return;
    const synth = getSpeechSynthesisSafe();
    if (!synth || typeof SpeechSynthesisUtterance !== 'function') {
      this.ttsActive = false;
      this.ttsQueue = [];
      this.state = 'IDLE';
      this.updateStatusUI();
      return;
    }
    if (this.ttsQueue.length === 0) {
      this.ttsActive = false;
      this.state = 'IDLE';
      this.updateStatusUI();
      this.onSpeechFinishedNaturally();
      return;
    }

    const chunk = this.ttsQueue.shift();
    if (!chunk) return;
    try {
      const utter = new SpeechSynthesisUtterance(chunk);
      if (!this.availableVoices.length) {
        try {
          this.availableVoices = synth.getVoices() || [];
        } catch {
          this.availableVoices = [];
        }
      }
      const voice = pickPreferredVoice(this.availableVoices, this.settings.voiceName);
      if (voice) utter.voice = voice;
      utter.rate = this.settings.rate;

      utter.onend = () => {
        if (this.ttsActive && !this.ttsCancelledManually) this.speakNextChunk();
      };
      utter.onerror = (e) => {
        if (e.error !== 'interrupted' && e.error !== 'canceled') this.speakNextChunk();
      };

      synth.speak(utter);
    } catch {
      this.ttsActive = false;
      this.ttsQueue = [];
      this.state = 'IDLE';
      this.updateStatusUI();
    }
  }

  private onSpeechFinishedNaturally(): void {
    const ctx = this.ctx;
    if (!ctx || !this.settings.voiceMode || !this.settings.autoMic) return;
    ctx.timers.setTimeout(() => {
      if (!this.ctx || !this.settings.voiceMode || this.state !== 'IDLE' || this.ctx.adapter.selectors.isGenerating()) {
        return;
      }
      this.startListeningLoop();
    }, 450);
  }

  private startListeningLoop(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const micBtn = ctx.adapter.selectors.findMicButton();
    const ta = ctx.adapter.selectors.findPromptTextarea();
    if (!micBtn || !ta) {
      this.updateStatusUI('Mic button not found');
      return;
    }

    this.captureRestingMicSnapshot();
    const currentText = ctx.adapter.actions.readPromptText(ta);
    this.listeningBaseline = currentText.trim();
    this.lastTextValue = currentText;
    this.lastTextChangeTime = Date.now();
    this.hasSpokenNewText = false;

    if (!this.isMicCurrentlyActive(micBtn)) {
      this.clickMicProgrammatically(micBtn);
      this.micKnownActive = true;
    }

    this.state = 'LISTENING';
    this.updateStatusUI();
  }

  private toggleMicAction(): void {
    if (this.state === 'SPEAKING') {
      this.stopSpeaking(true);
      this.startListeningLoop();
      return;
    }
    const micBtn = this.ctx?.adapter.selectors.findMicButton() ?? null;
    if (this.state === 'LISTENING' || this.micKnownActive || this.isMicCurrentlyActive(micBtn)) {
      this.setMicOff();
      this.hasSpokenNewText = false;
      this.state = 'IDLE';
      this.updateStatusUI();
    } else {
      this.startListeningLoop();
    }
  }

  private triggerSend(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const turnedOffMic = this.setMicOff();
    this.state = 'IDLE';
    this.hasSpokenNewText = false;
    this.updateStatusUI('Sending...');

    ctx.timers.setTimeout(() => {
      void (async () => {
        if (!this.ctx) return;
        const text = this.ctx.adapter.actions.readPromptText();
        if (!text.trim()) {
          this.updateStatusUI();
          return;
        }
        await this.ctx.adapter.actions.submitPrompt({ waitForEnabledMs: 200 });
      })();
    }, turnedOffMic ? 450 : 100);
  }

  private markExistingTurnsAsRead(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const turns = ctx.adapter.selectors.findModelTurns();
    if (turns.length > 0) {
      const last = turns[turns.length - 1];
      const txt = ctx.adapter.selectors.extractCleanResponse(last, {
        skipCodeBlocks: this.settings.skipCodeBlocks,
      });
      this.lastSpokenSignature = ctx.adapter.selectors.getTurnSignature(last, txt);
      if (txt) this.lastSpokenText = txt;
    }
  }

  private tick(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    // Pause 250ms DOM polling in idle background tabs (keep active if generating/speaking/listening)
    if (document.hidden && this.state === 'IDLE' && !this.wasGenerating) {
      return;
    }
    const { selectors, actions } = ctx.adapter;

    this.captureRestingMicSnapshot();
    const genNow = selectors.isGenerating();

    if (genNow && !this.wasGenerating) {
      this.wasGenerating = true;
      this.micKnownActive = false;
      if (this.generationEndTimerId !== -1) {
        ctx.timers.clearTimeout(this.generationEndTimerId);
        this.generationEndTimerId = -1;
      }
      this.stopSpeaking(false);
      this.hasSpokenNewText = false;
      this.state = 'GENERATING';
      this.updateStatusUI();
    }

    if (!genNow && this.wasGenerating) {
      this.wasGenerating = false;
      if (this.generationEndTimerId !== -1) {
        ctx.timers.clearTimeout(this.generationEndTimerId);
      }
      this.generationEndTimerId = ctx.timers.setTimeout(() => {
        this.generationEndTimerId = -1;
        if (!this.ctx || selectors.isGenerating()) return;
        const turns = selectors.findModelTurns();
        if (turns.length > 0) {
          const lastTurn = turns[turns.length - 1];
          const cleanText = selectors.extractCleanResponse(lastTurn, {
            skipCodeBlocks: this.settings.skipCodeBlocks,
          });
          const sig = selectors.getTurnSignature(lastTurn, cleanText);

          if (cleanText && sig !== this.lastSpokenSignature) {
            this.lastSpokenSignature = sig;
            if (this.settings.voiceMode && this.settings.autoRead) {
              this.speakText(cleanText);
              return;
            }
            this.lastSpokenText = cleanText;
          }
        }
        this.state = 'IDLE';
        this.updateStatusUI();
      }, 850);
    }

    if (this.settings.voiceMode && !genNow && this.state !== 'SPEAKING') {
      const micBtn = selectors.findMicButton();
      const micOn = this.isMicCurrentlyActive(micBtn);
      const ta = selectors.findPromptTextarea();

      if (micOn && this.state === 'IDLE') {
        const curText = ta ? actions.readPromptText(ta) : '';
        this.listeningBaseline = curText.trim();
        this.lastTextValue = curText;
        this.lastTextChangeTime = Date.now();
        this.hasSpokenNewText = false;
        this.state = 'LISTENING';
        this.updateStatusUI();
      }

      if (this.state === 'LISTENING' && ta) {
        const currentVal = actions.readPromptText(ta);
        const trimmed = currentVal.trim();

        if (currentVal !== this.lastTextValue) {
          this.lastTextValue = currentVal;
          this.lastTextChangeTime = Date.now();
          if (trimmed.length > 0 && trimmed !== this.listeningBaseline) {
            this.hasSpokenNewText = true;
          }
        }

        if (!micOn && !this.hasSpokenNewText && Date.now() - this.lastTextChangeTime > 1500) {
          this.state = 'IDLE';
          this.updateStatusUI();
        } else if (
          this.settings.autoSend &&
          this.hasSpokenNewText &&
          Date.now() > this.manualTypingUntil
        ) {
          const elapsed = (Date.now() - this.lastTextChangeTime) / 1000;
          const remaining = Math.max(0, this.settings.silenceSec - elapsed);
          if (remaining <= 0) {
            this.triggerSend();
          } else {
            this.updateStatusUI(`Sending in ${remaining.toFixed(1)}s...`);
          }
        } else {
          this.updateStatusUI();
        }
      }
    }
  }

  private buildFloatingBar(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    this.uiDot = h('span', { className: 'aispp-v-dot' });
    this.uiStatus = h('span', { className: 'aispp-voice-status' }, 'Voice Ready');

    this.uiToggleBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-v-btn',
        title: 'Toggle Voice Chat Mode',
        onClick: () => {
          const nextMode = !this.settings.voiceMode;
          void this.persistPartialSettings({ voiceMode: nextMode });
          if (!nextMode) this.stopAll();
          this.updateStatusUI();
        },
      },
      this.settings.voiceMode ? 'ON' : 'OFF'
    );

    this.uiMicBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-v-btn',
        title: 'Start / Stop Talking (also interrupts AI)',
        onClick: () => this.toggleMicAction(),
      },
      '🎤'
    );

    const replayBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-v-btn',
        title: 'Read Latest Reply',
        onClick: () => {
          const turns = ctx.adapter.selectors.findModelTurns();
          const latest = turns.length
            ? ctx.adapter.selectors.extractCleanResponse(turns[turns.length - 1], {
                skipCodeBlocks: this.settings.skipCodeBlocks,
              })
            : this.lastSpokenText;
          if (latest) this.speakText(latest);
          else this.updateStatusUI('No reply found');
        },
      },
      '🔊'
    );

    const stopBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-v-btn danger',
        title: 'Stop Speaking / Stop Mic & Cancel Auto-Send',
        onClick: () => this.stopAll(),
      },
      '⏹'
    );

    const settingsBody = h('div', { className: 'aispp-voice-settings' });
    const gearBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-v-btn',
        title: 'Voice Settings',
        onClick: () => settingsBody.classList.toggle('open'),
      },
      '⚙'
    );

    const header = h(
      'div',
      { className: 'aispp-voice-header' },
      this.uiDot,
      this.uiStatus,
      this.uiToggleBtn,
      this.uiMicBtn,
      replayBtn,
      stopBtn,
      gearBtn
    );

    const makeCheckbox = (labelText: string, key: keyof VoiceChatSettings) => {
      const cb = h('input', {
        type: 'checkbox',
        checked: Boolean(this.settings[key]),
        dataset: { settingKey: String(key) },
        onChange: () => {
          void this.persistPartialSettings({ [key]: cb.checked } as Partial<VoiceChatSettings>);
        },
      });
      return h('div', { className: 'aispp-v-row' }, h('label', {}, cb, labelText));
    };

    this.uiVoiceSelect = h('select', {
      className: 'aispp-v-select',
      onChange: () => {
        if (this.uiVoiceSelect) {
          void this.persistPartialSettings({ voiceName: this.uiVoiceSelect.value });
        }
      },
    });

    const rateVal = h('span', {}, `${this.settings.rate.toFixed(1)}x`);
    const rateSlider = h('input', {
      type: 'range',
      className: 'aispp-v-range',
      min: '0.7',
      max: '2.0',
      step: '0.1',
      value: String(this.settings.rate),
      dataset: { settingKey: 'rate' },
      onInput: () => {
        const val = parseFloat(rateSlider.value);
        rateVal.textContent = `${val.toFixed(1)}x`;
        void this.persistPartialSettings({ rate: val });
      },
    });

    const silVal = h('span', {}, `${this.settings.silenceSec.toFixed(1)}s`);
    const silSlider = h('input', {
      type: 'range',
      className: 'aispp-v-range',
      min: '1.5',
      max: '6.0',
      step: '0.5',
      value: String(this.settings.silenceSec),
      dataset: { settingKey: 'silenceSec' },
      onInput: () => {
        const val = parseFloat(silSlider.value);
        silVal.textContent = `${val.toFixed(1)}s`;
        void this.persistPartialSettings({ silenceSec: val });
      },
    });

    this.uiDiag = h('div', { className: 'aispp-v-diag' });
    const diagBtn = h(
      'button',
      {
        type: 'button',
        className: 'aispp-v-btn',
        onClick: () => {
          if (!this.uiDiag) return;
          const { selectors } = ctx.adapter;
          const ta = selectors.findPromptTextarea();
          const run = selectors.findRunButton();
          const mic = selectors.findMicButton();
          const turns = selectors.findModelTurns();
          const sample = turns.length
            ? selectors
                .extractCleanResponse(turns[turns.length - 1], {
                  skipCodeBlocks: this.settings.skipCodeBlocks,
                })
                .slice(0, 70)
            : '(none)';
          this.uiDiag.style.display = 'block';
          this.uiDiag.textContent =
            `Prompt: ${ta ? 'OK' : 'NOT FOUND'}\n` +
            `Run: ${run ? 'OK (' + (run.textContent || '').trim().slice(0, 12) + ')' : 'NOT FOUND'}\n` +
            `Mic: ${mic ? 'OK' : 'NOT FOUND'} | Active: ${this.isMicCurrentlyActive(mic)} (tracked: ${this.micKnownActive})\n` +
            `Turns: ${turns.length} | Latest: ${sample}...`;
        },
      },
      'Check Page Hooks'
    );

    settingsBody.append(
      makeCheckbox('Auto-Read AI replies', 'autoRead'),
      makeCheckbox('Auto-Mic after speaking', 'autoMic'),
      makeCheckbox('Auto-Send after silence', 'autoSend'),
      makeCheckbox('Skip code blocks', 'skipCodeBlocks'),
      makeCheckbox('Press Esc to stop speaking/mic', 'escToStop'),
      h('div', { className: 'aispp-v-row' }, h('span', {}, 'Voice:')),
      this.uiVoiceSelect,
      h('div', { className: 'aispp-v-row' }, h('span', {}, 'Speed:'), rateSlider, rateVal),
      h('div', { className: 'aispp-v-row' }, h('span', {}, 'Send pause:'), silSlider, silVal),
      h('div', { className: 'aispp-v-row' }, diagBtn),
      this.uiDiag
    );

    const panel = h('div', { className: 'aispp-voice-panel' }, header, settingsBody);
    this.panelEl = panel;

    if (this.settings.panelX !== null && this.settings.panelY !== null) {
      panel.style.left = `${Math.max(4, Math.min(window.innerWidth - 100, this.settings.panelX))}px`;
      panel.style.top = `${Math.max(4, Math.min(window.innerHeight - 40, this.settings.panelY))}px`;
      panel.style.right = 'auto';
    }

    // Pointer-capture drag inside Shadow DOM
    let dragging = false;
    let offX = 0;
    let offY = 0;
    header.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      dragging = true;
      const rect = panel.getBoundingClientRect();
      offX = e.clientX - rect.left;
      offY = e.clientY - rect.top;
      try {
        header.setPointerCapture(e.pointerId);
      } catch {}
    });
    header.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const x = Math.max(4, Math.min(window.innerWidth - 100, e.clientX - offX));
      const y = Math.max(4, Math.min(window.innerHeight - 40, e.clientY - offY));
      panel.style.left = `${Math.round(x)}px`;
      panel.style.top = `${Math.round(y)}px`;
      panel.style.right = 'auto';
    });
    const endDrag = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      try {
        header.releasePointerCapture(e.pointerId);
      } catch {}
      const rect = panel.getBoundingClientRect();
      void this.persistPartialSettings({
        panelX: Math.round(rect.left),
        panelY: Math.round(rect.top),
      });
    };
    header.addEventListener('pointerup', endDrag);
    header.addEventListener('pointercancel', endDrag);

    ctx.ui.mountFloatingPanel('bar', panel);
    this.populateVoiceSelect();
    this.updateStatusUI();
  }

  private syncPanelControlsFromSettings(): void {
    if (!this.panelEl) return;
    this.panelEl.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-setting-key]').forEach((cb) => {
      const k = cb.dataset.settingKey as keyof VoiceChatSettings | undefined;
      if (k) cb.checked = Boolean(this.settings[k]);
    });
    if (this.uiVoiceSelect) {
      this.uiVoiceSelect.value = this.settings.voiceName;
    }
  }

  private populateVoiceSelect(): void {
    if (!this.uiVoiceSelect) return;
    clearChildren(this.uiVoiceSelect);

    for (const opt of getVoiceOptions()) {
      this.uiVoiceSelect.appendChild(
        h('option', { value: opt.value, selected: opt.value === this.settings.voiceName }, opt.label)
      );
    }
  }

  private updateStatusUI(customLabel: string | null = null): void {
    if (!this.uiDot || !this.uiStatus || !this.uiToggleBtn || !this.uiMicBtn) return;

    this.uiToggleBtn.textContent = this.settings.voiceMode ? 'ON' : 'OFF';
    this.uiToggleBtn.className = this.settings.voiceMode
      ? 'aispp-v-btn primary-on'
      : 'aispp-v-btn';
    this.uiMicBtn.className =
      this.state === 'LISTENING' ? 'aispp-v-btn listening-on' : 'aispp-v-btn';

    this.uiDot.className = 'aispp-v-dot';
    if (!this.settings.voiceMode) {
      this.uiStatus.textContent = customLabel || 'Voice Off';
      return;
    }

    if (this.state === 'SPEAKING') {
      this.uiDot.classList.add('speaking');
      this.uiStatus.textContent = customLabel || 'Speaking...';
    } else if (this.state === 'LISTENING') {
      this.uiDot.classList.add('listening');
      this.uiStatus.textContent = customLabel || 'Listening...';
    } else if (this.state === 'GENERATING') {
      this.uiDot.classList.add('generating');
      this.uiStatus.textContent = customLabel || 'AI Thinking...';
    } else {
      this.uiDot.classList.add('on');
      this.uiStatus.textContent = customLabel || 'Voice Ready';
    }
  }
}

const controller = new VoiceChatController();

export const plugin: PowerpackPlugin<VoiceChatSettings> = {
  id: 'voice-chat',
  name: 'Voice Chat',
  description: 'Full-circle hands-free voice loop: auto-reads replies, activates mic, and auto-sends on silence.',
  icon: '🎙️',
  order: 60,
  defaultEnabled: false,
  defaultSettings: { ...DEFAULT_SETTINGS },
  settingsSchema: [
    {
      type: 'boolean',
      key: 'voiceMode',
      label: 'Voice loop active',
    },
    {
      type: 'boolean',
      key: 'autoRead',
      label: 'Auto-read AI replies',
    },
    {
      type: 'boolean',
      key: 'autoMic',
      label: 'Auto-mic after speaking',
    },
    {
      type: 'boolean',
      key: 'autoSend',
      label: 'Auto-send after silence',
    },
    {
      type: 'boolean',
      key: 'skipCodeBlocks',
      label: 'Skip code blocks when reading',
    },
    {
      type: 'boolean',
      key: 'escToStop',
      label: 'Press Esc to stop speaking / mic',
    },
    {
      type: 'select',
      key: 'voiceName',
      label: 'Speech voice',
      options: getVoiceOptions,
    },
    {
      type: 'number',
      key: 'rate',
      label: 'Speech speed',
      min: 0.7,
      max: 2.0,
      step: 0.1,
      unit: 'x',
      control: 'range',
    },
    {
      type: 'number',
      key: 'silenceSec',
      label: 'Auto-send silence pause',
      min: 1.5,
      max: 6.0,
      step: 0.5,
      unit: 's',
      control: 'range',
    },
    {
      type: 'action',
      key: 'resetPanelPos',
      label: 'Reset floating voice bar position',
      buttonLabel: 'Reset Position',
      onClick: async (ctx) => {
        await ctx.storage.setSettings({ panelX: null, panelY: null });
        ctx.ui.toast('Voice bar position reset', { level: 'info', durationMs: 2000 });
      },
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
