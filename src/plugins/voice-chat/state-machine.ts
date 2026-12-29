export type VoiceState = 'off' | 'ready' | 'listening' | 'speaking' | 'waiting';

export interface VoiceMachineState {
  readonly voiceState: VoiceState;
  /**
   * True while Voice Chat hands-free mode is ON.
   * False in `'off'` or during a one-shot composer mic tap started from `'off'`.
   */
  readonly handsFreeActive: boolean;
}

export type VoiceEffect =
  | 'ABORT_RECOGNITION'
  | 'STOP_NATIVE_MIC'
  | 'CANCEL_SPEECH'
  | 'CLEAR_TIMERS'
  | 'START_LISTENING'
  | 'SPEAK_LATEST'
  | 'SPEAK_REPLY'
  | 'SCHEDULE_AUTO_MIC'
  | 'SUBMIT_PROMPT';

export type VoiceEvent =
  | { type: 'TURN_ON' }
  | { type: 'TURN_OFF' }
  | { type: 'COMPOSER_MIC_CLICK' }
  | { type: 'PILL_TALK_CLICK' }
  | { type: 'PILL_READ_CLICK' }
  | { type: 'STOP_CLICK' }
  | { type: 'ESCAPE_PRESSED'; escToStop: boolean }
  | { type: 'SILENCE_AUTO_SEND' }
  | { type: 'RECOGNITION_ENDED' }
  | { type: 'RECOGNITION_ERROR' }
  | { type: 'GENERATION_STARTED' }
  | { type: 'GENERATION_FINISHED'; hasNewReply: boolean; autoRead: boolean }
  | { type: 'SPEECH_ENDED'; autoMic: boolean; isGenerating: boolean }
  | { type: 'SPEECH_EMPTY' }
  | { type: 'AUTO_MIC_TRIGGER'; isGenerating: boolean }
  | { type: 'MANUAL_TYPING' }
  | { type: 'ROUTE_CHANGE' };

export interface VoiceTransitionResult {
  readonly next: VoiceMachineState;
  readonly effects: readonly VoiceEffect[];
}

const FULL_TEARDOWN_EFFECTS: readonly VoiceEffect[] = [
  'ABORT_RECOGNITION',
  'STOP_NATIVE_MIC',
  'CANCEL_SPEECH',
  'CLEAR_TIMERS',
];

export function createInitialVoiceMachineState(voiceModeEnabled: boolean): VoiceMachineState {
  return voiceModeEnabled
    ? { voiceState: 'ready', handsFreeActive: true }
    : { voiceState: 'off', handsFreeActive: false };
}

/**
 * Pure single-source-of-truth reducer for Voice Chat.
 *
 * Invariants:
 * - `'off'` always pairs with `handsFreeActive: false` and immediately emits full teardown
 *   effects (`ABORT_RECOGNITION`, `STOP_NATIVE_MIC`, `CANCEL_SPEECH`, `CLEAR_TIMERS`).
 * - Nothing can start or remain listening while `voiceState === 'off'`.
 * - Clicking the composer mic from `'off'` enters `'listening'` with `handsFreeActive: false`
 *   (so status is NEVER `"Voice Off"` while mic is live); clicking it again returns cleanly to `'off'`.
 */
export function transitionVoiceState(
  state: VoiceMachineState,
  event: VoiceEvent
): VoiceTransitionResult {
  const restingState: VoiceState = state.handsFreeActive ? 'ready' : 'off';

  switch (event.type) {
    case 'TURN_ON': {
      if (state.voiceState === 'off') {
        return {
          next: { voiceState: 'ready', handsFreeActive: true },
          effects: [],
        };
      }
      return {
        next: { voiceState: state.voiceState, handsFreeActive: true },
        effects: [],
      };
    }

    case 'TURN_OFF': {
      return {
        next: { voiceState: 'off', handsFreeActive: false },
        effects: FULL_TEARDOWN_EFFECTS,
      };
    }

    case 'COMPOSER_MIC_CLICK': {
      if (state.voiceState === 'listening') {
        return {
          next: {
            voiceState: restingState,
            handsFreeActive: state.handsFreeActive,
          },
          effects: ['ABORT_RECOGNITION', 'STOP_NATIVE_MIC', 'CLEAR_TIMERS'],
        };
      }
      if (state.voiceState === 'off') {
        // One-shot dictation tap from standby: live listening, returns to 'off' when stopped.
        return {
          next: { voiceState: 'listening', handsFreeActive: false },
          effects: ['CANCEL_SPEECH', 'CLEAR_TIMERS', 'START_LISTENING'],
        };
      }
      if (state.voiceState === 'speaking') {
        return {
          next: { voiceState: 'listening', handsFreeActive: state.handsFreeActive },
          effects: ['CANCEL_SPEECH', 'CLEAR_TIMERS', 'START_LISTENING'],
        };
      }
      // 'ready' or 'waiting'
      return {
        next: { voiceState: 'listening', handsFreeActive: state.handsFreeActive },
        effects: ['CLEAR_TIMERS', 'START_LISTENING'],
      };
    }

    case 'PILL_TALK_CLICK': {
      if (state.voiceState === 'listening') {
        return {
          next: {
            voiceState: restingState,
            handsFreeActive: state.handsFreeActive,
          },
          effects: ['ABORT_RECOGNITION', 'STOP_NATIVE_MIC', 'CLEAR_TIMERS'],
        };
      }
      return {
        next: { voiceState: 'listening', handsFreeActive: true },
        effects: ['CANCEL_SPEECH', 'CLEAR_TIMERS', 'START_LISTENING'],
      };
    }

    case 'PILL_READ_CLICK': {
      if (state.voiceState === 'off') {
        return { next: state, effects: [] };
      }
      if (state.voiceState === 'listening') {
        return {
          next: { voiceState: 'speaking', handsFreeActive: state.handsFreeActive },
          effects: ['ABORT_RECOGNITION', 'STOP_NATIVE_MIC', 'CLEAR_TIMERS', 'SPEAK_LATEST'],
        };
      }
      return {
        next: { voiceState: 'speaking', handsFreeActive: state.handsFreeActive },
        effects: ['CLEAR_TIMERS', 'SPEAK_LATEST'],
      };
    }

    case 'STOP_CLICK': {
      if (state.voiceState === 'listening' || state.voiceState === 'speaking') {
        return {
          next: {
            voiceState: restingState,
            handsFreeActive: state.handsFreeActive,
          },
          effects: FULL_TEARDOWN_EFFECTS,
        };
      }
      return { next: state, effects: [] };
    }

    case 'ESCAPE_PRESSED': {
      if (!event.escToStop) {
        return { next: state, effects: [] };
      }
      if (state.voiceState === 'listening' || state.voiceState === 'speaking') {
        return {
          next: {
            voiceState: restingState,
            handsFreeActive: state.handsFreeActive,
          },
          effects: FULL_TEARDOWN_EFFECTS,
        };
      }
      return { next: state, effects: [] };
    }

    case 'SILENCE_AUTO_SEND': {
      if (state.voiceState !== 'listening') {
        return { next: state, effects: [] };
      }
      return {
        next: {
          voiceState: state.handsFreeActive ? 'waiting' : 'off',
          handsFreeActive: state.handsFreeActive,
        },
        effects: ['ABORT_RECOGNITION', 'STOP_NATIVE_MIC', 'CLEAR_TIMERS', 'SUBMIT_PROMPT'],
      };
    }

    case 'RECOGNITION_ENDED': {
      if (state.voiceState !== 'listening') {
        return { next: state, effects: [] };
      }
      return {
        next: {
          voiceState: restingState,
          handsFreeActive: state.handsFreeActive,
        },
        effects: ['CLEAR_TIMERS'],
      };
    }

    case 'RECOGNITION_ERROR': {
      if (state.voiceState !== 'listening') {
        return { next: state, effects: [] };
      }
      return {
        next: {
          voiceState: restingState,
          handsFreeActive: state.handsFreeActive,
        },
        effects: ['ABORT_RECOGNITION', 'STOP_NATIVE_MIC', 'CLEAR_TIMERS'],
      };
    }

    case 'GENERATION_STARTED': {
      if (state.voiceState === 'off') {
        return { next: state, effects: [] };
      }
      if (!state.handsFreeActive) {
        // One-shot mic session yields back to standby when user manually submits.
        return {
          next: { voiceState: 'off', handsFreeActive: false },
          effects: FULL_TEARDOWN_EFFECTS,
        };
      }
      return {
        next: { voiceState: 'waiting', handsFreeActive: true },
        effects: FULL_TEARDOWN_EFFECTS,
      };
    }

    case 'GENERATION_FINISHED': {
      if (state.voiceState === 'off' || !state.handsFreeActive) {
        return { next: state, effects: [] };
      }
      if (event.hasNewReply && event.autoRead) {
        return {
          next: { voiceState: 'speaking', handsFreeActive: true },
          effects: ['SPEAK_REPLY'],
        };
      }
      return {
        next: { voiceState: 'ready', handsFreeActive: true },
        effects: [],
      };
    }

    case 'SPEECH_EMPTY': {
      if (state.voiceState !== 'speaking') {
        return { next: state, effects: [] };
      }
      return {
        next: {
          voiceState: restingState,
          handsFreeActive: state.handsFreeActive,
        },
        effects: [],
      };
    }

    case 'SPEECH_ENDED': {
      if (state.voiceState !== 'speaking') {
        return { next: state, effects: [] };
      }
      if (state.handsFreeActive && event.autoMic && !event.isGenerating) {
        return {
          next: { voiceState: 'ready', handsFreeActive: true },
          effects: ['SCHEDULE_AUTO_MIC'],
        };
      }
      return {
        next: {
          voiceState: restingState,
          handsFreeActive: state.handsFreeActive,
        },
        effects: [],
      };
    }

    case 'AUTO_MIC_TRIGGER': {
      if (state.voiceState !== 'ready' || !state.handsFreeActive || event.isGenerating) {
        return { next: state, effects: [] };
      }
      return {
        next: { voiceState: 'listening', handsFreeActive: true },
        effects: ['START_LISTENING'],
      };
    }

    case 'MANUAL_TYPING': {
      if (state.voiceState !== 'speaking') {
        return { next: state, effects: [] };
      }
      return {
        next: {
          voiceState: restingState,
          handsFreeActive: state.handsFreeActive,
        },
        effects: ['CANCEL_SPEECH'],
      };
    }

    case 'ROUTE_CHANGE': {
      return {
        next: {
          voiceState: restingState,
          handsFreeActive: state.handsFreeActive,
        },
        effects: FULL_TEARDOWN_EFFECTS,
      };
    }
  }
}
