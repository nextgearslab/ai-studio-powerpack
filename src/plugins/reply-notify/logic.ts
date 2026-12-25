import type { NotificationChimeKind } from './audio';

export type ReplyAlertKind = NotificationChimeKind;

export interface ReplyNotifySettings extends Record<string, unknown> {
  onlyWhenBackground: boolean;
  playSound: boolean;
  volume: number;
  flashTabTitle: boolean;
  minGenerationSeconds: number;
}

export const DEFAULT_REPLY_NOTIFY_SETTINGS: ReplyNotifySettings = {
  onlyWhenBackground: true,
  playSound: true,
  volume: 35,
  flashTabTitle: true,
  minGenerationSeconds: 3,
};

export const DONE_TITLE_PREFIX = '✅ Ready — ';
export const ERROR_TITLE_PREFIX = '⚠️ Alert — ';

const KNOWN_ALERT_PREFIXES = [DONE_TITLE_PREFIX, ERROR_TITLE_PREFIX] as const;

export function getAlertPrefix(kind: ReplyAlertKind): string {
  return kind === 'error' ? ERROR_TITLE_PREFIX : DONE_TITLE_PREFIX;
}

/**
 * Strips any active Powerpack reply-notify prefix(es) from a tab title cleanly,
 * preserving whatever updated title AI Studio may have written in the meantime.
 */
export function stripAlertPrefix(title: string): string {
  let clean = title;
  let changed = true;
  while (changed) {
    changed = false;
    for (const prefix of KNOWN_ALERT_PREFIXES) {
      if (clean.startsWith(prefix)) {
        clean = clean.slice(prefix.length);
        changed = true;
      }
    }
  }
  return clean;
}

/**
 * Formats an alert tab title with `✅ Ready — ` or `⚠️ Alert — ` idempotently,
 * guaranteeing it never double-prefixes even if called repeatedly or across kinds.
 */
export function formatAlertTitle(baseTitle: string, kind: ReplyAlertKind): string {
  const clean = stripAlertPrefix(baseTitle);
  const prefix = getAlertPrefix(kind);
  return `${prefix}${clean || 'Google AI Studio'}`;
}

export interface ShouldNotifyInput {
  isBackground: boolean;
  elapsedMs: number;
  settings: Pick<ReplyNotifySettings, 'onlyWhenBackground' | 'minGenerationSeconds'> & {
    playSound?: boolean;
    flashTabTitle?: boolean;
  };
}

/**
 * Enforces background-tab gating, minimum generation duration, and channel availability.
 */
export function shouldNotify({ isBackground, elapsedMs, settings }: ShouldNotifyInput): boolean {
  const soundEnabled = settings.playSound !== false;
  const titleEnabled = settings.flashTabTitle !== false;
  if (!soundEnabled && !titleEnabled) {
    return false;
  }

  if (settings.onlyWhenBackground && !isBackground) {
    return false;
  }

  const minSec =
    typeof settings.minGenerationSeconds === 'number' && Number.isFinite(settings.minGenerationSeconds)
      ? Math.max(0, settings.minGenerationSeconds)
      : 0;
  const safeElapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;

  return safeElapsed >= minSec * 1000;
}

export interface ReplyNotifyCompleteParams {
  now: number;
  kind: ReplyAlertKind;
  isBackground: boolean;
  currentTitle: string;
  settings: ReplyNotifySettings;
}

export interface ReplyNotifyCompleteOutcome {
  shouldAlert: boolean;
  kind: ReplyAlertKind;
  playSound: boolean;
  nextTitle: string | null;
  elapsedMs: number;
}

export interface ReplyNotifyStateSnapshot {
  startedAt: number | null;
  notified: boolean;
  originalTitle: string | null;
  activePrefix: string | null;
  generating: boolean;
}

/**
 * Pure state machine tracking generation lifecycle and tab-title alert state.
 */
export class ReplyNotifyStateMachine {
  private startedAt: number | null = null;
  private notified = false;
  private originalTitle: string | null = null;
  private activePrefix: string | null = null;
  private generating = false;

  getSnapshot(): ReplyNotifyStateSnapshot {
    return {
      startedAt: this.startedAt,
      notified: this.notified,
      originalTitle: this.originalTitle,
      activePrefix: this.activePrefix,
      generating: this.generating,
    };
  }

  hasActiveTitleAlert(): boolean {
    return this.activePrefix !== null;
  }

  onGenerationStart(now: number): void {
    if (!this.generating || this.startedAt === null) {
      this.startedAt = now;
    }
    this.generating = true;
    this.notified = false;
  }

  onGenerationComplete(params: ReplyNotifyCompleteParams): ReplyNotifyCompleteOutcome {
    const elapsedMs =
      this.startedAt !== null ? Math.max(0, params.now - this.startedAt) : 0;
    const alreadyNotified = this.notified;

    this.generating = false;
    this.startedAt = null;

    if (alreadyNotified) {
      return {
        shouldAlert: false,
        kind: params.kind,
        playSound: false,
        nextTitle: null,
        elapsedMs,
      };
    }

    const allowed = shouldNotify({
      isBackground: params.isBackground,
      elapsedMs,
      settings: params.settings,
    });

    if (!allowed) {
      return {
        shouldAlert: false,
        kind: params.kind,
        playSound: false,
        nextTitle: null,
        elapsedMs,
      };
    }

    this.notified = true;
    let nextTitle: string | null = null;

    if (params.settings.flashTabTitle) {
      const cleanCurrent = stripAlertPrefix(params.currentTitle);
      if (this.originalTitle === null) {
        this.originalTitle = cleanCurrent;
      }
      this.activePrefix = getAlertPrefix(params.kind);
      nextTitle = formatAlertTitle(params.currentTitle, params.kind);
    }

    return {
      shouldAlert: true,
      kind: params.kind,
      playSound: Boolean(params.settings.playSound),
      nextTitle,
      elapsedMs,
    };
  }

  /**
   * Computes the clean restored title when the user returns to the tab or disables the alert.
   * Returns `null` if no title prefix was active.
   */
  restoreTitle(currentTitle: string): string | null {
    if (this.activePrefix === null) {
      return null;
    }
    const stripped = stripAlertPrefix(currentTitle);
    const fallback = this.originalTitle ?? '';
    this.activePrefix = null;
    this.originalTitle = null;
    return stripped || fallback;
  }

  clearRun(): void {
    this.generating = false;
    this.startedAt = null;
    this.notified = false;
  }

  reset(): void {
    this.startedAt = null;
    this.notified = false;
    this.originalTitle = null;
    this.activePrefix = null;
    this.generating = false;
  }
}
