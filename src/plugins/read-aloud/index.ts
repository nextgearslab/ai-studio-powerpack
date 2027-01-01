import type { TurnActionMountHandle } from '../../adapters/aistudio/types';
import type { PluginContext, PowerpackPlugin, SelectOption } from '../../core/types';
import { isEditableEventTarget } from '../../core/ui/dom';
import {
  DEFAULT_READ_ALOUD_SETTINGS,
  MAX_PITCH,
  MAX_RATE,
  MIN_PITCH,
  MIN_RATE,
  SpeechEngine,
  chunkTextForReadAloud,
  clampPitch,
  clampRate,
  normalizeMarkdownForSpeech,
  rankVoices,
  type ReadAloudSettings,
} from './speech';
import { READ_ALOUD_CSS } from './styles';
import { ReadAloudUi } from './ui';

const STYLE_ID = 'read-aloud';
const TURN_ACTION_ID = 'read-aloud';
const QUICK_READ_LATEST_ID = 'read-latest';
const QUICK_VOICE_SETTINGS_ID = 'voice-settings';

export function isAltRHotkeyEvent(e: KeyboardEvent): boolean {
  if (e.repeat) return false;
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  if (typeof e.getModifierState === 'function' && e.getModifierState('AltGraph')) return false;
  return e.key.toLowerCase() === 'r' || e.code === 'KeyR';
}

export function getVoiceSelectOptions(): SelectOption[] {
  const opts: SelectOption[] = [{ value: '', label: 'Auto (Best Available)' }];
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return opts;
  let voices: SpeechSynthesisVoice[] = [];
  try {
    voices = window.speechSynthesis.getVoices() || [];
  } catch {
    voices = [];
  }
  for (const ranked of rankVoices(voices)) {
    opts.push({ value: ranked.voice.voiceURI, label: ranked.label });
  }
  return opts;
}

class ReadAloudController {
  private ctx: PluginContext<ReadAloudSettings> | null = null;
  private settings: ReadAloudSettings = { ...DEFAULT_READ_ALOUD_SETTINGS };
  private engine: SpeechEngine | null = null;
  private uiCtrl: ReadAloudUi | null = null;
  private turnButtonsHandle: TurnActionMountHandle | null = null;
  private activeTurnEl: Element | null = null;
  private progressTickId: number | null = null;

  async init(ctx: PluginContext<ReadAloudSettings>): Promise<void> {
    this.ctx = ctx;
    this.settings = await ctx.storage.getSettings();
    this.activeTurnEl = null;

    ctx.ui.addStyleSheet(STYLE_ID, READ_ALOUD_CSS);

    this.engine = new SpeechEngine();
    this.engine.configure({
      rate: this.settings.rate,
      pitch: this.settings.pitch,
      voiceURI: this.settings.voiceURI,
    });

    this.uiCtrl = new ReadAloudUi(
      ctx.ui,
      this.settings,
      this.engine.getState(),
      {
        onTogglePlayPause: () => this.togglePlayPause(),
        onPrev: () => this.engine?.prevChunk(),
        onNext: () => this.engine?.nextChunk(),
        onStop: () => this.stopReading(),
        onSeek: (ratio) => this.engine?.seekToProgress(ratio),
        onRateChange: (rate) => {
          const clamped = clampRate(rate);
          this.settings = { ...this.settings, rate: clamped };
          this.engine?.setRate(clamped);
          void this.persistPartial({ rate: clamped });
          this.syncAllUi();
        },
        onPitchChange: (pitch) => {
          const clamped = clampPitch(pitch);
          this.settings = { ...this.settings, pitch: clamped };
          this.engine?.setPitch(clamped);
          void this.persistPartial({ pitch: clamped });
          this.syncAllUi();
        },
        onVoiceChange: (voiceURI) => {
          this.settings = { ...this.settings, voiceURI };
          this.engine?.setVoice(voiceURI);
          void this.persistPartial({ voiceURI });
          this.syncAllUi();
        },
        onTogglePreview: () => {
          if (!this.engine) return;
          if (this.engine.getState().previewing) {
            this.engine.stopPreview();
          } else {
            this.engine.previewVoice(
              this.settings.voiceURI,
              this.settings.rate,
              this.settings.pitch
            );
          }
        },
        onSettingChange: (key, value) => {
          this.settings = { ...this.settings, [key]: value };
          void this.persistPartial({ [key]: value } as Partial<ReadAloudSettings>);
          this.syncAllUi();
        },
      },
      ctx.timers
    );

    const unsubState = this.engine.onStateChange((state) => {
      if (state.status === 'idle') {
        this.activeTurnEl = null;
      }
      this.syncProgressTicker(state.status === 'playing');
      this.syncAllUi();
    });
    const unsubVoices = this.engine.onVoicesChange(() => {
      this.syncAllUi();
    });
    ctx.timers.track(unsubState);
    ctx.timers.track(unsubVoices);

    this.turnButtonsHandle = ctx.adapter.actions.mountModelTurnActionButtons({
      actionId: TURN_ACTION_ID,
      getState: (turnEl) => {
        const state = this.engine?.getState();
        const isCurrent = Boolean(state && state.status !== 'idle' && this.activeTurnEl === turnEl);
        if (isCurrent) {
          return {
            label: state?.status === 'paused' ? 'Stop paused reading' : 'Stop reading',
            title: state?.status === 'paused' ? 'Stop reading (paused)' : 'Stop reading',
            active: true,
            paused: state?.status === 'paused',
          };
        }
        return {
          label: 'Read aloud',
          title: 'Read aloud',
          active: false,
          paused: false,
        };
      },
      onClick: (turnEl) => {
        this.handleTurnButtonClick(turnEl);
      },
    });
    ctx.timers.track(() => {
      this.turnButtonsHandle?.dispose();
      this.turnButtonsHandle = null;
    });

    ctx.health.registerCheck({
      id: 'plugin:read-aloud-buttons',
      name: 'Read Aloud Turn Buttons',
      category: 'plugin',
      applies: () => {
        if (!ctx.adapter.selectors.getPromptIdFromLocation()) return false;
        if (ctx.adapter.selectors.isGenerating()) return false;
        return ctx.adapter.selectors
          .findModelTurns()
          .some((t) => ctx.adapter.selectors.hasCompletedModelTurnFooter(t));
      },
      run: () => {
        const inspect = () => {
          const completed = ctx.adapter.selectors
            .findModelTurns()
            .filter((t) => ctx.adapter.selectors.hasCompletedModelTurnFooter(t));
          let missing = 0;
          let duplicates = 0;
          for (const turn of completed) {
            const btnCount = ctx.adapter.selectors.countTurnActionButtons(turn, TURN_ACTION_ID);
            if (btnCount === 0) missing++;
            else if (btnCount > 1) duplicates++;
          }
          return { total: completed.length, missing, duplicates };
        };

        let result = inspect();
        if (result.missing > 0 || result.duplicates > 0) {
          this.turnButtonsHandle?.refresh();
          result = inspect();
        }

        if (result.missing === 0 && result.duplicates === 0) {
          return {
            status: 'ok',
            details: `1 speaker button mounted cleanly across ${result.total} completed model turn(s)`,
          };
        }

        return {
          status: 'warn',
          details: `${result.missing} completed turn(s) missing speaker button, ${result.duplicates} with duplicates (total ${result.total})`,
        };
      },
    });

    ctx.ui.registerQuickAction({
      id: QUICK_READ_LATEST_ID,
      label: 'Read Latest Reply',
      icon: '🔊',
      shortcut: 'Alt+R',
      group: 'view',
      onClick: () => this.readLatestReply(),
    });

    ctx.ui.registerQuickAction({
      id: QUICK_VOICE_SETTINGS_ID,
      label: 'Read Aloud Voice & Audio…',
      icon: '🎚️',
      group: 'view',
      onClick: () => this.openVoicePopover(),
    });

    ctx.bus.on('route:change', () => {
      this.stopReading();
      ctx.timers.setTimeout(() => {
        this.turnButtonsHandle?.refresh();
      }, 400);
    });

    ctx.timers.addEventListener(
      window,
      'keydown',
      (e) => {
        if (isAltRHotkeyEvent(e)) {
          if (ctx.ui.isOwnNode(e.target) && isEditableEventTarget(e)) return;
          e.preventDefault();
          e.stopPropagation();
          this.handleAltRHotkey();
          return;
        }
        if (e.key !== 'Escape') return;
        const state = this.engine?.getState();
        if (this.settings.escToStop && state && (state.status !== 'idle' || state.previewing)) {
          this.stopReading();
          return;
        }
        if (this.uiCtrl?.isPopoverOpen() && (!state || state.status === 'idle')) {
          this.uiCtrl.closePopover();
        }
      },
      true
    );

    ctx.timers.addEventListener(window, 'beforeunload', () => {
      this.engine?.stop();
    });
  }

  onSettingsChange(next: ReadAloudSettings): void {
    this.settings = { ...next };
    this.engine?.configure({
      rate: next.rate,
      pitch: next.pitch,
      voiceURI: next.voiceURI,
    });
    this.syncAllUi();
  }

  dispose(): void {
    this.activeTurnEl = null;
    this.syncProgressTicker(false);

    if (this.turnButtonsHandle) {
      this.turnButtonsHandle.dispose();
      this.turnButtonsHandle = null;
    }

    if (this.engine) {
      this.engine.dispose();
      this.engine = null;
    }

    if (this.uiCtrl) {
      this.uiCtrl.dispose();
      this.uiCtrl = null;
    }

    if (this.ctx) {
      this.ctx.ui.unregisterQuickAction(QUICK_READ_LATEST_ID);
      this.ctx.ui.unregisterQuickAction(QUICK_VOICE_SETTINGS_ID);
      this.ctx.ui.removeStyleSheet(STYLE_ID);
    }

    this.ctx = null;
  }

  openVoicePopover(ctxFallback?: PluginContext<ReadAloudSettings>): void {
    if (!this.uiCtrl || !this.engine) {
      ctxFallback?.ui.toast('Enable Read Aloud to open the in-page voice picker.', {
        level: 'info',
        durationMs: 2400,
      });
      return;
    }
    this.uiCtrl.openPopover();
    this.syncAllUi();
  }

  async previewFromSettings(ctx: PluginContext<ReadAloudSettings>): Promise<void> {
    const latest = await ctx.storage.getSettings();
    if (this.engine) {
      this.settings = latest;
      const ok = this.engine.previewVoice(latest.voiceURI, latest.rate, latest.pitch);
      if (!ok) {
        ctx.ui.toast('Speech synthesis is unavailable in this browser.', {
          level: 'warn',
          durationMs: 2600,
        });
      }
      return;
    }

    // Support preview directly from the Settings Drawer even if the plugin is toggled OFF,
    // and dispose the ephemeral SpeechEngine cleanly as soon as preview finishes.
    const tempEngine = new SpeechEngine();
    if (!tempEngine.isSupported()) {
      ctx.ui.toast('Speech synthesis is unavailable in this browser.', {
        level: 'warn',
        durationMs: 2600,
      });
      tempEngine.dispose();
      return;
    }
    const cleanupTimer = window.setTimeout(() => tempEngine.dispose(), 12_000);
    tempEngine.onStateChange((state) => {
      if (!state.previewing) {
        window.clearTimeout(cleanupTimer);
        tempEngine.dispose();
      }
    });
    tempEngine.previewVoice(latest.voiceURI, latest.rate, latest.pitch);
  }

  private handleTurnButtonClick(turnEl: Element): void {
    const state = this.engine?.getState();
    if (state && state.status !== 'idle' && this.activeTurnEl === turnEl) {
      this.stopReading();
      return;
    }
    this.readTurn(turnEl);
  }

  private handleAltRHotkey(): void {
    const status = this.engine?.getState().status ?? 'idle';
    if (status === 'playing') {
      this.engine?.pause();
    } else if (status === 'paused') {
      this.engine?.resume();
    } else {
      this.readLatestReply();
    }
  }

  private readLatestReply(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const turns = ctx.adapter.selectors.findModelTurns();
    if (turns.length === 0) {
      ctx.ui.toast('No model reply found on this page.', { level: 'info', durationMs: 2200 });
      return;
    }
    const completed = turns.filter((t) => ctx.adapter.selectors.hasCompletedModelTurnFooter(t));
    const latest = completed.length > 0 ? completed[completed.length - 1] : turns[turns.length - 1];
    const state = this.engine?.getState();
    if (state && state.status !== 'idle' && this.activeTurnEl === latest) {
      this.stopReading();
      return;
    }
    this.readTurn(latest);
  }

  private readTurn(turnEl: Element): void {
    const ctx = this.ctx;
    const engine = this.engine;
    if (!ctx || !engine) return;

    if (!engine.isSupported()) {
      ctx.ui.toast('Browser speech synthesis is unavailable.', { level: 'warn', durationMs: 2800 });
      return;
    }

    const extracted = ctx.adapter.selectors.extractReadableTurnText(turnEl, {
      skipCodeBlocks: this.settings.skipCodeBlocks,
      announceSkippedCode: this.settings.announceSkippedCode,
    });

    const normalized = normalizeMarkdownForSpeech(extracted.text, {
      skipCodeBlocks: this.settings.skipCodeBlocks,
      announceSkippedCode: this.settings.announceSkippedCode,
    });

    const chunks = chunkTextForReadAloud(normalized);
    ctx.logger.debug('Extracted turn for read-aloud:', {
      rawLength: extracted.rawLength ?? extracted.text.length,
      afterStripLength: normalized.length,
      hasCodeBlocks: extracted.hasCodeBlocks,
      skippedCodeBlockCount: extracted.skippedCodeBlockCount,
      chunkCount: chunks.length,
    });
    if (chunks.length === 0) {
      const msg =
        extracted.skippedCodeBlockCount > 0
          ? 'Nothing to read in this reply (code blocks skipped).'
          : 'No readable text found in this reply.';
      ctx.ui.toast(msg, { level: 'info', durationMs: 2400 });
      return;
    }

    this.activeTurnEl = turnEl;
    engine.configure({
      rate: this.settings.rate,
      pitch: this.settings.pitch,
      voiceURI: this.settings.voiceURI,
    });
    engine.play(chunks, 0);
    this.syncAllUi();
  }

  private togglePlayPause(): void {
    if (!this.engine) return;
    const status = this.engine.getState().status;
    if (status === 'playing') {
      this.engine.pause();
    } else if (status === 'paused') {
      this.engine.resume();
    }
  }

  private stopReading(): void {
    this.activeTurnEl = null;
    this.engine?.stop();
    this.syncAllUi();
  }

  private async persistPartial(partial: Partial<ReadAloudSettings>): Promise<void> {
    if (!this.ctx) return;
    this.settings = await this.ctx.storage.setSettings(partial);
  }

  private syncProgressTicker(running: boolean): void {
    if (running) {
      if (this.progressTickId !== null || !this.ctx) return;
      this.progressTickId = this.ctx.timers.setInterval(() => {
        if (!this.engine || !this.uiCtrl) return;
        const st = this.engine.getState();
        if (st.status !== 'playing') {
          this.syncProgressTicker(false);
          return;
        }
        if (document.hidden) return;
        this.uiCtrl.updateProgress(st);
      }, 250);
    } else if (this.progressTickId !== null) {
      if (this.ctx) {
        this.ctx.timers.clearInterval(this.progressTickId);
      } else {
        window.clearInterval(this.progressTickId);
      }
      this.progressTickId = null;
    }
  }

  private syncAllUi(): void {
    if (this.uiCtrl && this.engine) {
      this.uiCtrl.update({
        state: this.engine.getState(),
        settings: this.settings,
        voices: this.engine.getRankedVoices(),
        voiceChipName: this.engine.getResolvedVoiceLabel(this.settings.voiceURI),
      });
    }
    this.turnButtonsHandle?.refresh();
  }
}

const controller = new ReadAloudController();

export const plugin: PowerpackPlugin<ReadAloudSettings> = {
  id: 'read-aloud',
  name: 'Read Aloud',
  description:
    'On-demand speech playback per model reply with floating mini-player, voice picker, and live preview.',
  icon: '🔊',
  order: 55,
  defaultEnabled: true,
  defaultSettings: { ...DEFAULT_READ_ALOUD_SETTINGS },
  settingsSchema: [
    {
      type: 'select',
      key: 'voiceURI',
      label: 'Voice',
      description: 'Prioritizes Natural, Neural, Google, and Microsoft Online voices.',
      options: getVoiceSelectOptions,
    },
    {
      type: 'action',
      key: 'previewVoice',
      label: 'Test selected voice',
      description: 'Plays a short sample at your current speed and pitch.',
      buttonLabel: '▶ Preview Voice',
      variant: 'primary',
      onClick: async (ctx) => {
        await controller.previewFromSettings(ctx);
      },
    },
    {
      type: 'action',
      key: 'openVoicePicker',
      label: 'In-page Voice & Audio popover',
      description: 'Search voices, live-preview, and tune speed/pitch right on the page.',
      buttonLabel: 'Open Voice Picker',
      onClick: (ctx) => {
        ctx.ui.closeSettingsDrawer();
        controller.openVoicePopover(ctx);
      },
    },
    {
      type: 'number',
      key: 'rate',
      label: 'Reading speed',
      min: MIN_RATE,
      max: MAX_RATE,
      step: 0.05,
      unit: 'x',
      control: 'range',
    },
    {
      type: 'number',
      key: 'pitch',
      label: 'Voice pitch',
      min: MIN_PITCH,
      max: MAX_PITCH,
      step: 0.05,
      control: 'range',
    },
    {
      type: 'boolean',
      key: 'skipCodeBlocks',
      label: 'Skip code blocks',
      description: 'Do not read fenced or DOM code blocks aloud.',
    },
    {
      type: 'boolean',
      key: 'announceSkippedCode',
      label: 'Announce skipped code',
      description: 'Say "Code block skipped" instead of skipping silently.',
    },
    {
      type: 'boolean',
      key: 'escToStop',
      label: 'Press Esc to stop',
      description: 'Press Escape anywhere on the page to stop reading.',
    },
  ],
  init: (ctx) => controller.init(ctx),
  dispose: () => controller.dispose(),
  onSettingsChange: (next) => controller.onSettingsChange(next),
};
