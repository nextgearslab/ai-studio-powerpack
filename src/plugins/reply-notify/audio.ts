export type NotificationChimeKind = 'done' | 'error';

type AudioContextCtor = typeof AudioContext;

let sharedAudioCtx: AudioContext | null = null;

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as typeof globalThis & { webkitAudioContext?: AudioContextCtor };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

function getOrCreateAudioContext(): AudioContext | null {
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') {
    return sharedAudioCtx;
  }
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  try {
    sharedAudioCtx = new Ctor();
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function scheduleTone(
  ctx: AudioContext,
  opts: {
    type: OscillatorType;
    frequency: number;
    startTime: number;
    durationSec: number;
    peakGain: number;
  }
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = opts.type;
  osc.frequency.setValueAtTime(opts.frequency, opts.startTime);

  const attackEnd = opts.startTime + Math.min(0.015, opts.durationSec * 0.2);
  const endTime = opts.startTime + opts.durationSec;

  gain.gain.setValueAtTime(0.0001, opts.startTime);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, opts.peakGain), attackEnd);
  gain.gain.exponentialRampToValueAtTime(0.0001, endTime);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(opts.startTime);
  osc.stop(endTime + 0.01);
}

/**
 * Plays a short, non-jarring synthesized Web Audio API notification chime.
 * Gracefully no-ops and returns `false` if AudioContext is unavailable or blocked.
 */
export function playNotificationChime(
  kind: NotificationChimeKind,
  volumePercent: number
): boolean {
  const numericVol = typeof volumePercent === 'number' ? volumePercent : Number(volumePercent);
  const clamped = Number.isFinite(numericVol) ? Math.max(0, Math.min(100, numericVol)) : 35;
  if (clamped <= 0) return false;

  const ctx = getOrCreateAudioContext();
  if (!ctx) return false;

  try {
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      void Promise.resolve(ctx.resume()).catch(() => {});
    }

    const baseGain = (clamped / 100) * 0.24;
    const now = ctx.currentTime + 0.01;

    if (kind === 'done') {
      // Pleasant soft ascending two-note chime (C5 -> E5, ~260ms total)
      scheduleTone(ctx, {
        type: 'sine',
        frequency: 523.25,
        startTime: now,
        durationSec: 0.14,
        peakGain: baseGain,
      });
      scheduleTone(ctx, {
        type: 'sine',
        frequency: 659.25,
        startTime: now + 0.1,
        durationSec: 0.16,
        peakGain: baseGain * 0.92,
      });
    } else {
      // Soft muted descending two-note tone (A4 -> E4, ~260ms total)
      scheduleTone(ctx, {
        type: 'triangle',
        frequency: 440,
        startTime: now,
        durationSec: 0.13,
        peakGain: baseGain * 0.75,
      });
      scheduleTone(ctx, {
        type: 'triangle',
        frequency: 329.63,
        startTime: now + 0.11,
        durationSec: 0.15,
        peakGain: baseGain * 0.65,
      });
    }

    return true;
  } catch {
    return false;
  }
}

export function disposeAudioContext(): void {
  if (!sharedAudioCtx) return;
  const ctx = sharedAudioCtx;
  sharedAudioCtx = null;
  try {
    if (ctx.state !== 'closed' && typeof ctx.close === 'function') {
      void Promise.resolve(ctx.close()).catch(() => {});
    }
  } catch {
    // Ignore close errors
  }
}
