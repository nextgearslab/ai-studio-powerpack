import type { ComposerMicMountHandle, MicSnapshot } from '../../adapters/aistudio/types';
import type { PluginContext, PowerpackPlugin, SelectOption } from '../../core/types';
import type { EdgePosition } from '../../core/ui/position';
import {
  createInitialVoiceMachineState,
  transitionVoiceState,
  type VoiceEffect,
  type VoiceEvent,
  type VoiceMachineState,
  type VoiceState,
} from './state-machine';
import { VOICE_CHAT_CSS } from './styles';
import { chunkTextForSpeech, pickPreferredVoice } from './tts';
import { VoiceChatUi } from './ui';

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
  panelPos: EdgePosition | null;
  panelX: number | null;
  panelY: number | null;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultEventLike extends Event {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
}

export interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: ((ev: Event) => void) | null;
  onresult: ((ev: SpeechRecognitionResultEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: ((ev: Event) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

const STYLE_ID = 'voice-chat';
const COMPOSER_ACTION_ID = 'voice-chat-mic';

const NO_SPEECH_RECOGNITION_TOOLTIP =
  'Voice dictation unavailable in this browser (Web Speech Recognition not supported).';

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
  panelPos: null,
  panelX: null,
  panelY: null,
};

export function getSpeechRecognitionCtorSafe(): SpeechRecognitionCtor | null {
  try {
    if (typeof window === 'undefined') return null;
    const win = window as unknown as Record<string, unknown>;
    const ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    return typeof ctor === 'function' ? (ctor as SpeechRecognitionCtor) : null;
  } catch {
    return null;
  }
}

export function getSpeechSynthesisSafe(): SpeechSynthesis | null {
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

export class VoiceChatController {
  private ctx: PluginContext<VoiceChatSettings> | null = null;
  private settings: VoiceChatSettings = { ...DEFAULT_SETTINGS };
  private machine: VoiceMachineState = createInitialVoiceMachineState(false);

  private uiCtrl: VoiceChatUi | null = null;
  private composerMicHandle: ComposerMicMountHandle | null = null;

  private recognition: SpeechRecognitionLike | null = null;
  private recognitionToken = 0;

  private lastSpokenSignature = '';
  private lastSpokenText = '';
  private pendingReplyText = '';
  private wasGenerating = false;

  private nativeMicKnownActive = false;
  private programmaticMicClick = false;
  private restingMicSnapshot: MicSnapshot | null = null;

  private listeningBaseline = '';
  private lastTextValue = '';
  private lastTextChangeTime = 0;
  private hasSpokenNewText = false;
  private manualTypingUntil = 0;
  private statusDetail: string | null = null;

  private generationEndTimerId = -1;
  private autoMicTimerId = -1;
  private sendDelayTimerId = -1;

  private ttsQueue: string[] = [];
  private ttsActive = false;
  private ttsCancelledManually = false;
  private availableVoices: SpeechSynthesisVoice[] = [];

  getVoiceState(): VoiceState {
    return this.machine.voiceState;
  }

  getMachineState(): VoiceMachineState {
    return this.machine;
  }

  getUi(): VoiceChatUi | null {
    return this.uiCtrl;
  }

  async init(ctx: PluginContext<VoiceChatSettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();
    this.resetRuntimeState();
    this.machine = createInitialVoiceMachineState(Boolean(this.settings.voiceMode));

    ctx.ui.addStyleSheet(STYLE_ID, VOICE_CHAT_CSS);

    this.uiCtrl = new VoiceChatUi(
      ctx.ui,
      this.settings,
      {
        voiceState: this.machine.voiceState,
        statusDetail: null,
        speechRecognitionSupported: this.isSpeechInputAvailable(),
        speechSynthesisSupported: this.isSpeechOutputAvailable(),
      },
      {
        onTurnOn: () => {
          this.dispatch({ type: 'TURN_ON' });
          void this.persistPartialSettings({ voiceMode: true });
        },
        onTurnOff: () => {
          this.dispatch({ type: 'TURN_OFF' });
          void this.persistPartialSettings({ voiceMode: false });
        },
        onTalkClick: () => {
          this.dispatch({ type: 'PILL_TALK_CLICK' });
        },
        onReadClick: () => {
          this.dispatch({ type: 'PILL_READ_CLICK' });
        },
        onStopClick: () => {
          this.dispatch({ type: 'STOP_CLICK' });
        },
        onSettingChange: (partial) => {
          void this.persistPartialSettings(partial);
        },
        onPositionCommit: (pos) => {
          void this.persistPartialSettings({ panelPos: pos, panelX: null, panelY: null });
        },
        onResetPosition: () => {
          void this.resetPillPosition();
        },
        getVoiceOptions: () => getVoiceOptions(),
      },
      ctx.timers
    );
    this.uiCtrl.mount();

    this.composerMicHandle = ctx.adapter.actions.mountComposerMicButton({
      actionId: COMPOSER_ACTION_ID,
      getState: () => {
        const supported = this.isSpeechInputAvailable();
        const listening = this.machine.voiceState === 'listening';
        if (!supported) {
          return {
            listening: false,
            disabled: true,
            label: NO_SPEECH_RECOGNITION_TOOLTIP,
            title: NO_SPEECH_RECOGNITION_TOOLTIP,
          };
        }
        return {
          listening,
          disabled: false,
          label: listening ? 'Stop voice dictation' : 'Start voice dictation',
          title: listening ? 'Stop listening (click to stop mic)' : 'Voice input (click to talk)',
        };
      },
      onClick: () => {
        this.dispatch({ type: 'COMPOSER_MIC_CLICK' });
      },
    });
    ctx.timers.track(() => {
      this.composerMicHandle?.dispose();
      this.composerMicHandle = null;
    });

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
    if (this.availableVoices.length === 0 && synth) {
      for (const delayMs of [350, 1200]) {
        ctx.timers.setTimeout(() => {
          if (this.availableVoices.length === 0) {
            this.loadVoices();
          }
        }, delayMs);
      }
    }

    ctx.bus.on('route:change', () => {
      this.restingMicSnapshot = null;
      this.wasGenerating = false;
      this.dispatch({ type: 'ROUTE_CHANGE' });
      ctx.timers.setTimeout(() => {
        this.captureRestingMicSnapshot();
        this.markExistingTurnsAsRead();
        this.composerMicHandle?.refresh();
      }, 1200);
    });

    ctx.bus.on('ui:reset-positions', () => {
      void this.resetPillPosition();
    });

    ctx.timers.addEventListener(
      window,
      'keydown',
      (e) => {
        if (e.key === 'Escape') {
          this.dispatch({ type: 'ESCAPE_PRESSED', escToStop: this.settings.escToStop });
          return;
        }
        if (
          ctx.adapter.selectors.isPromptTextarea(e.target) &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.metaKey
        ) {
          this.manualTypingUntil = Date.now() + 8000;
          this.dispatch({ type: 'MANUAL_TYPING' });
        }
      },
      true
    );

    // Guarantee OS mic and TTS shut off immediately on tab hide/unload/navigation.
    const hardShutdown = () => {
      this.dispatch({ type: 'TURN_OFF' });
    };
    ctx.timers.addEventListener(window, 'pagehide', hardShutdown);
    ctx.timers.addEventListener(window, 'beforeunload', hardShutdown);

    // Track manual clicks on AI Studio's native mic button so Turn Off can always stop it too
    ctx.timers.addEventListener(
      document,
      'click',
      (e) => {
        if (this.programmaticMicClick) return;
        const micBtn = ctx.adapter.selectors.findMicButton();
        if (micBtn && e.target instanceof Node && (e.target === micBtn || micBtn.contains(e.target))) {
          this.nativeMicKnownActive = !this.nativeMicKnownActive;
          if (this.machine.voiceState === 'speaking') {
            this.dispatch({ type: 'STOP_CLICK' });
          }
        }
      },
      true
    );

    ctx.timers.setTimeout(() => {
      this.captureRestingMicSnapshot();
      this.markExistingTurnsAsRead();
      this.composerMicHandle?.refresh();
    }, 1500);

    ctx.timers.setInterval(() => {
      this.tick();
    }, 250);

    this.syncUi();
  }

  onSettingsChange(next: VoiceChatSettings): void {
    const prevVoiceMode = this.settings.voiceMode;
    this.settings = { ...next };
    this.uiCtrl?.updateSettings(this.settings);

    if (prevVoiceMode && !next.voiceMode) {
      this.dispatch({ type: 'TURN_OFF' });
    } else if (!prevVoiceMode && next.voiceMode && this.machine.voiceState === 'off') {
      this.dispatch({ type: 'TURN_ON' });
    } else {
      this.syncUi();
    }
  }

  dispose(): void {
    this.hardTeardownMediaAndTimers();
    this.machine = { voiceState: 'off', handsFreeActive: false };

    if (this.composerMicHandle) {
      this.composerMicHandle.dispose();
      this.composerMicHandle = null;
    }

    if (this.uiCtrl) {
      this.uiCtrl.dispose();
      this.uiCtrl = null;
    }

    if (this.ctx) {
      this.ctx.ui.removeStyleSheet(STYLE_ID);
    }

    this.resetRuntimeState();
    this.ctx = null;
  }

  async resetPillPosition(): Promise<void> {
    await this.persistPartialSettings({ panelPos: null, panelX: null, panelY: null });
    this.uiCtrl?.updateSettings(this.settings);
  }

  private resetRuntimeState(): void {
    this.machine = { voiceState: 'off', handsFreeActive: false };
    this.recognition = null;
    this.recognitionToken++;
    this.lastSpokenSignature = '';
    this.lastSpokenText = '';
    this.pendingReplyText = '';
    this.wasGenerating = false;
    this.nativeMicKnownActive = false;
    this.programmaticMicClick = false;
    this.restingMicSnapshot = null;
    this.listeningBaseline = '';
    this.lastTextValue = '';
    this.lastTextChangeTime = 0;
    this.hasSpokenNewText = false;
    this.manualTypingUntil = 0;
    this.statusDetail = null;
    this.generationEndTimerId = -1;
    this.autoMicTimerId = -1;
    this.sendDelayTimerId = -1;
    this.ttsQueue = [];
    this.ttsActive = false;
    this.ttsCancelledManually = false;
  }

  private isSpeechInputAvailable(): boolean {
    return getSpeechRecognitionCtorSafe() !== null;
  }

  private isSpeechOutputAvailable(): boolean {
    return getSpeechSynthesisSafe() !== null && typeof SpeechSynthesisUtterance === 'function';
  }

  private async persistPartialSettings(partial: Partial<VoiceChatSettings>): Promise<void> {
    this.settings = { ...this.settings, ...partial };
    this.uiCtrl?.updateSettings(this.settings);
    if (this.ctx) {
      this.settings = await this.ctx.storage.setSettings(partial);
      this.uiCtrl?.updateSettings(this.settings);
    }
  }

  private dispatch(event: VoiceEvent): void {
    const result = transitionVoiceState(this.machine, event);
    this.machine = result.next;
    this.statusDetail = null;
    this.executeEffects(result.effects);
    this.syncUi();
  }

  private executeEffects(effects: readonly VoiceEffect[]): void {
    for (const effect of effects) {
      switch (effect) {
        case 'ABORT_RECOGNITION':
          this.hardAbortRecognition();
          break;
        case 'STOP_NATIVE_MIC':
          this.setNativeMicOff();
          break;
        case 'CANCEL_SPEECH':
          this.cancelSpeech();
          break;
        case 'CLEAR_TIMERS':
          this.clearActionTimers();
          break;
        case 'START_LISTENING':
          this.startSpeechRecognition();
          break;
        case 'SPEAK_LATEST':
          this.speakLatestModelReply();
          break;
        case 'SPEAK_REPLY':
          this.speakText(this.pendingReplyText);
          this.pendingReplyText = '';
          break;
        case 'SCHEDULE_AUTO_MIC':
          this.scheduleAutoMic();
          break;
        case 'SUBMIT_PROMPT':
          this.submitDictatedPrompt();
          break;
      }
    }
  }

  private hardTeardownMediaAndTimers(): void {
    this.hardAbortRecognition();
    this.setNativeMicOff();
    this.cancelSpeech();
    this.clearActionTimers();
  }

  private clearActionTimers(): void {
    if (this.ctx) {
      if (this.generationEndTimerId !== -1) {
        this.ctx.timers.clearTimeout(this.generationEndTimerId);
      }
      if (this.autoMicTimerId !== -1) {
        this.ctx.timers.clearTimeout(this.autoMicTimerId);
      }
      if (this.sendDelayTimerId !== -1) {
        this.ctx.timers.clearTimeout(this.sendDelayTimerId);
      }
    }
    this.generationEndTimerId = -1;
    this.autoMicTimerId = -1;
    this.sendDelayTimerId = -1;
    this.hasSpokenNewText = false;
  }

  private hardAbortRecognition(): void {
    this.recognitionToken++;
    const rec = this.recognition;
    this.recognition = null;
    if (!rec) return;

    rec.onstart = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;

    try {
      rec.abort();
    } catch {
      // ignore invalid state errors on already-stopped instances
    }
    try {
      rec.stop();
    } catch {
      // ignore invalid state errors after abort
    }
  }

  private startSpeechRecognition(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    // Never start recording unless the state machine is actually in 'listening'.
    if (this.machine.voiceState !== 'listening') return;

    const Ctor = getSpeechRecognitionCtorSafe();
    if (!Ctor) {
      this.dispatch({ type: 'RECOGNITION_ERROR' });
      return;
    }

    this.hardAbortRecognition();

    const ta = ctx.adapter.selectors.findPromptTextarea();
    const initialText = ta ? ctx.adapter.actions.readPromptText(ta) : '';
    this.listeningBaseline = initialText.trim();
    this.lastTextValue = initialText;
    this.lastTextChangeTime = Date.now();
    this.hasSpokenNewText = false;

    const token = ++this.recognitionToken;
    let rec: SpeechRecognitionLike;
    try {
      rec = new Ctor();
    } catch {
      this.dispatch({ type: 'RECOGNITION_ERROR' });
      return;
    }

    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';

    rec.onresult = (ev) => {
      if (token !== this.recognitionToken || this.machine.voiceState !== 'listening') {
        return;
      }
      const parts: string[] = [];
      for (let i = 0; i < ev.results.length; i++) {
        const res = ev.results[i];
        if (res && res[0] && typeof res[0].transcript === 'string') {
          parts.push(res[0].transcript);
        }
      }
      const spoken = parts.join('').trim();
      if (!spoken) return;

      const combined = this.listeningBaseline ? `${this.listeningBaseline} ${spoken}` : spoken;
      const liveTa = this.ctx?.adapter.selectors.findPromptTextarea();
      if (liveTa && this.ctx) {
        this.ctx.adapter.actions.writePromptTextSync(liveTa, combined);
      }

      this.lastTextValue = combined;
      this.lastTextChangeTime = Date.now();
      this.hasSpokenNewText = true;
    };

    rec.onerror = (ev) => {
      if (token !== this.recognitionToken) return;
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        this.ctx?.ui.toast('Microphone permission denied.', {
          level: 'warn',
          durationMs: 2800,
        });
      }
      this.dispatch({ type: 'RECOGNITION_ERROR' });
    };

    rec.onend = () => {
      if (token !== this.recognitionToken) return;
      this.recognition = null;
      this.dispatch({ type: 'RECOGNITION_ENDED' });
    };

    this.recognition = rec;

    try {
      rec.start();
    } catch {
      this.hardAbortRecognition();
      this.dispatch({ type: 'RECOGNITION_ERROR' });
    }
  }

  private captureRestingMicSnapshot(): void {
    if (!this.ctx || this.restingMicSnapshot || this.nativeMicKnownActive) return;
    const btn = this.ctx.adapter.selectors.findMicButton();
    if (btn) {
      this.restingMicSnapshot = this.ctx.adapter.selectors.getMicSnapshot(btn);
    }
  }

  private isNativeMicCurrentlyActive(btn: HTMLElement | null): boolean {
    if (!this.ctx) return this.nativeMicKnownActive;
    return this.ctx.adapter.selectors.isMicActive(
      btn,
      this.restingMicSnapshot,
      this.nativeMicKnownActive
    );
  }

  private setNativeMicOff(): boolean {
    const micBtn = this.ctx?.adapter.selectors.findMicButton() ?? null;
    if (micBtn && (this.nativeMicKnownActive || this.isNativeMicCurrentlyActive(micBtn))) {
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
      this.nativeMicKnownActive = false;
      return true;
    }
    this.nativeMicKnownActive = false;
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
    this.uiCtrl?.refreshVoiceOptions();
  }

  private cancelSpeech(): void {
    this.ttsCancelledManually = true;
    this.ttsQueue = [];
    this.ttsActive = false;
    try {
      getSpeechSynthesisSafe()?.cancel();
    } catch {
      // ignore browser speechSynthesis errors
    }
  }

  private speakLatestModelReply(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const turns = ctx.adapter.selectors.findModelTurns();
    const latest = turns.length
      ? ctx.adapter.selectors.extractCleanResponse(turns[turns.length - 1], {
          skipCodeBlocks: this.settings.skipCodeBlocks,
        })
      : this.lastSpokenText;

    if (!latest) {
      ctx.ui.toast('No AI reply found to read.', { level: 'info', durationMs: 2000 });
      this.dispatch({ type: 'SPEECH_EMPTY' });
      return;
    }
    this.speakText(latest);
  }

  private speakText(text: string): void {
    const synth = getSpeechSynthesisSafe();
    if (!text || !synth || typeof SpeechSynthesisUtterance !== 'function') {
      this.dispatch({ type: 'SPEECH_EMPTY' });
      return;
    }

    this.cancelSpeech();
    this.lastSpokenText = text;
    this.ttsCancelledManually = false;
    this.ttsQueue = chunkTextForSpeech(text);
    if (!this.ttsQueue.length) {
      this.dispatch({ type: 'SPEECH_EMPTY' });
      return;
    }

    this.ttsActive = true;
    this.speakNextChunk();
  }

  private speakNextChunk(): void {
    if (
      !this.ttsActive ||
      this.ttsCancelledManually ||
      !this.ctx ||
      this.machine.voiceState !== 'speaking'
    ) {
      return;
    }

    const synth = getSpeechSynthesisSafe();
    if (!synth || typeof SpeechSynthesisUtterance !== 'function') {
      this.ttsActive = false;
      this.ttsQueue = [];
      this.dispatch({ type: 'SPEECH_EMPTY' });
      return;
    }

    if (this.ttsQueue.length === 0) {
      this.ttsActive = false;
      const generating = this.ctx.adapter.selectors.isGenerating();
      this.dispatch({
        type: 'SPEECH_ENDED',
        autoMic: this.settings.autoMic,
        isGenerating: generating,
      });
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
        if (this.ttsActive && !this.ttsCancelledManually && this.machine.voiceState === 'speaking') {
          this.speakNextChunk();
        }
      };
      utter.onerror = (e) => {
        if (
          e.error !== 'interrupted' &&
          e.error !== 'canceled' &&
          this.ttsActive &&
          !this.ttsCancelledManually &&
          this.machine.voiceState === 'speaking'
        ) {
          this.speakNextChunk();
        }
      };

      synth.speak(utter);
    } catch {
      this.ttsActive = false;
      this.ttsQueue = [];
      this.dispatch({ type: 'SPEECH_EMPTY' });
    }
  }

  private scheduleAutoMic(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.autoMicTimerId !== -1) {
      ctx.timers.clearTimeout(this.autoMicTimerId);
    }
    this.autoMicTimerId = ctx.timers.setTimeout(() => {
      this.autoMicTimerId = -1;
      if (!this.ctx) return;
      this.dispatch({
        type: 'AUTO_MIC_TRIGGER',
        isGenerating: this.ctx.adapter.selectors.isGenerating(),
      });
    }, 450);
  }

  private submitDictatedPrompt(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.sendDelayTimerId !== -1) {
      ctx.timers.clearTimeout(this.sendDelayTimerId);
    }
    this.sendDelayTimerId = ctx.timers.setTimeout(() => {
      this.sendDelayTimerId = -1;
      void (async () => {
        if (!this.ctx) return;
        const text = this.ctx.adapter.actions.readPromptText();
        if (!text.trim()) {
          if (this.machine.voiceState === 'waiting' && !this.ctx.adapter.selectors.isGenerating()) {
            this.dispatch({
              type: 'GENERATION_FINISHED',
              hasNewReply: false,
              autoRead: false,
            });
          }
          return;
        }
        await this.ctx.adapter.actions.submitPrompt({ waitForEnabledMs: 200 });
      })();
    }, 120);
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

    const vState = this.machine.voiceState;

    // Completely idle in 'off': zero polling, zero mic/generation activation.
    if (vState === 'off') {
      return;
    }

    // Pause 250ms DOM polling in idle background tabs (keep active while generating/listening/speaking).
    if (document.hidden && vState === 'ready' && !this.wasGenerating) {
      return;
    }

    const { selectors, actions } = ctx.adapter;
    const genNow = selectors.isGenerating();

    if (genNow && !this.wasGenerating) {
      this.wasGenerating = true;
      this.dispatch({ type: 'GENERATION_STARTED' });
      return;
    }

    if (!genNow && this.wasGenerating) {
      this.wasGenerating = false;
      if (this.generationEndTimerId !== -1) {
        ctx.timers.clearTimeout(this.generationEndTimerId);
      }
      this.generationEndTimerId = ctx.timers.setTimeout(() => {
        this.generationEndTimerId = -1;
        if (!this.ctx || selectors.isGenerating()) return;
        if (this.machine.voiceState === 'off') return;

        const turns = selectors.findModelTurns();
        let hasNewReply = false;
        if (turns.length > 0) {
          const lastTurn = turns[turns.length - 1];
          const cleanText = selectors.extractCleanResponse(lastTurn, {
            skipCodeBlocks: this.settings.skipCodeBlocks,
          });
          const sig = selectors.getTurnSignature(lastTurn, cleanText);

          if (cleanText && sig !== this.lastSpokenSignature) {
            this.lastSpokenSignature = sig;
            this.lastSpokenText = cleanText;
            this.pendingReplyText = cleanText;
            hasNewReply = true;
          }
        }
        this.dispatch({
          type: 'GENERATION_FINISHED',
          hasNewReply,
          autoRead: this.settings.autoRead,
        });
      }, 850);
    }

    if (this.machine.voiceState === 'listening') {
      const ta = selectors.findPromptTextarea();
      if (ta) {
        const currentVal = actions.readPromptText(ta);
        const trimmed = currentVal.trim();
        if (currentVal !== this.lastTextValue) {
          this.lastTextValue = currentVal;
          this.lastTextChangeTime = Date.now();
          if (trimmed.length > 0 && trimmed !== this.listeningBaseline) {
            this.hasSpokenNewText = true;
          }
        }
      }

      if (
        this.settings.autoSend &&
        this.hasSpokenNewText &&
        Date.now() > this.manualTypingUntil
      ) {
        const elapsed = (Date.now() - this.lastTextChangeTime) / 1000;
        const remaining = Math.max(0, this.settings.silenceSec - elapsed);
        if (remaining <= 0) {
          this.dispatch({ type: 'SILENCE_AUTO_SEND' });
        } else {
          this.statusDetail = `Sending in ${remaining.toFixed(1)}s…`;
          this.syncUi();
        }
      }
    }
  }

  private syncUi(): void {
    this.uiCtrl?.updateState({
      voiceState: this.machine.voiceState,
      statusDetail: this.statusDetail,
      speechRecognitionSupported: this.isSpeechInputAvailable(),
      speechSynthesisSupported: this.isSpeechOutputAvailable(),
    });
    this.composerMicHandle?.refresh();
  }
}

const controller = new VoiceChatController();

export const plugin: PowerpackPlugin<VoiceChatSettings> = {
  id: 'voice-chat',
  name: 'Voice Chat',
  description:
    'Hands-free voice loop: speak, pause to send, hear AI replies, and auto-listen again.',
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
      label: 'Reset floating voice pill position',
      buttonLabel: 'Reset Position',
      onClick: async (ctx) => {
        await controller.resetPillPosition();
        ctx.ui.toast('Voice pill position reset', { level: 'info', durationMs: 2000 });
      },
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
