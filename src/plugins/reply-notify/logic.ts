import type { NotificationChimeKind } from './audio';

export type ReplyAlertKind = NotificationChimeKind;

export type TabTitleFormat = 'title-only' | 'title-suffix' | 'title-model';

export interface ReplyNotifySettings extends Record<string, unknown> {
  onlyWhenBackground: boolean;
  playSound: boolean;
  volume: number;
  flashTabTitle: boolean;
  minGenerationSeconds: number;
  cleanTabTitles: boolean;
  tabTitleFormat: TabTitleFormat;
  showGeneratingTitleIcon: boolean;
}

export const DEFAULT_REPLY_NOTIFY_SETTINGS: ReplyNotifySettings = {
  onlyWhenBackground: true,
  playSound: true,
  volume: 35,
  flashTabTitle: true,
  minGenerationSeconds: 3,
  cleanTabTitles: true,
  tabTitleFormat: 'title-only',
  showGeneratingTitleIcon: true,
};

export const DONE_TITLE_PREFIX = '✅ Ready — ';
export const COMPACT_DONE_TITLE_PREFIX = '✅ ';
export const ERROR_TITLE_PREFIX = '⚠️ Alert — ';
export const COMPACT_ERROR_TITLE_PREFIX = '⚠️ ';
export const GENERATING_TITLE_PREFIX = '⏳ ';

const KNOWN_ALERT_PREFIXES = [
  DONE_TITLE_PREFIX,
  ERROR_TITLE_PREFIX,
  COMPACT_DONE_TITLE_PREFIX,
  COMPACT_ERROR_TITLE_PREFIX,
  GENERATING_TITLE_PREFIX,
] as const;

const GENERIC_TITLES = new Set([
  'google ai studio',
  'ai studio',
  'untitled prompt',
  'untitled',
]);

const LEADING_BRAND_RE = /^Google AI Studio\s*[-–—|·]\s*/i;
const TRAILING_BRAND_RE = /\s*[-–—|·]\s*Google AI Studio$/i;
const CODENAME_MODEL_RE =
  /^(?:gemini-(?:\d+(?:\.\d+)?-)?)?(neon|helium|hydrogen|carbon|argon)(?:-(?:preview|exp|experimental|latest|\d+))*$/i;

export function getAlertPrefix(kind: ReplyAlertKind, compact = false): string {
  if (compact) {
    return kind === 'error' ? COMPACT_ERROR_TITLE_PREFIX : COMPACT_DONE_TITLE_PREFIX;
  }
  return kind === 'error' ? ERROR_TITLE_PREFIX : DONE_TITLE_PREFIX;
}

/**
 * Strips any active Powerpack status/alert prefix(es) from a tab title cleanly,
 * preserving whatever updated title AI Studio may have written in the meantime.
 * Backward-compatible with both compact (`✅ `, `⚠️ `, `⏳ `) and legacy
 * (`✅ Ready — `, `⚠️ Alert — `) prefixes, and idempotent against stacked prefixes.
 */
export function stripAlertPrefix(title: string): string {
  let clean = title;
  let changed = true;
  while (changed) {
    changed = false;
    for (const prefix of KNOWN_ALERT_PREFIXES) {
      if (clean.startsWith(prefix)) {
        clean = clean.slice(prefix.length).replace(/^\s+/, '');
        changed = true;
      }
    }
  }
  return clean;
}

function isGenericPageTitle(title: string): boolean {
  const normalized = title.replace(/\s+/g, ' ').trim().toLowerCase();
  return !normalized || GENERIC_TITLES.has(normalized);
}

function stripAiStudioBrand(raw: string): string {
  let clean = stripAlertPrefix(raw).replace(/\s+/g, ' ').trim();
  let changed = true;
  while (changed && clean) {
    changed = false;
    const withoutLead = clean.replace(LEADING_BRAND_RE, '').trim();
    if (withoutLead !== clean) {
      clean = withoutLead;
      changed = true;
    }
    const withoutTrail = clean.replace(TRAILING_BRAND_RE, '').trim();
    if (withoutTrail !== clean) {
      clean = withoutTrail;
      changed = true;
    }
  }
  return clean;
}

function mapPathnameToFallbackTitle(pathname: string): string {
  const cleanPath = (pathname || '').split(/[?#]/)[0].trim();
  if (/(?:^|\/)prompts\/new_chat(?:\/|$)/i.test(cleanPath)) {
    return 'New Chat';
  }
  if (/(?:^|\/)library(?:\/|$)/i.test(cleanPath)) {
    return 'My Library';
  }
  if (/(?:^|\/)api-?keys?(?:\/|$)/i.test(cleanPath)) {
    return 'API Keys';
  }
  if (/(?:^|\/)prompts\/[^/]+/i.test(cleanPath)) {
    return 'Untitled Chat';
  }
  return 'AI Studio';
}

/**
 * Extracts a clean, human-readable base title for an AI Studio tab:
 * 1. Prefers live `domChatTitle` when present and non-generic.
 * 2. Otherwise strips Powerpack prefixes and leading/trailing "Google AI Studio"
 *    boilerplate from `rawDocumentTitle`.
 * 3. Falls back to a concise route-based label when nothing meaningful remains.
 */
export function extractCleanBaseTitle(
  rawDocumentTitle: string,
  domChatTitle: string | null,
  pathname: string
): string {
  if (typeof domChatTitle === 'string') {
    const cleanedDom = stripAiStudioBrand(domChatTitle);
    if (!isGenericPageTitle(cleanedDom)) {
      return cleanedDom;
    }
  }

  const cleanedRaw = stripAiStudioBrand(rawDocumentTitle || '');
  if (!isGenericPageTitle(cleanedRaw)) {
    return cleanedRaw;
  }

  return mapPathnameToFallbackTitle(pathname);
}

/**
 * Formats a compact short model tag for `'title-model'` tab title mode
 * (e.g. `gemini-4-neon` -> `neon`, `gemini-helium` -> `helium`,
 * `gemini-2.5-pro` -> `2.5-pro`, `gemini-2.5-flash` -> `2.5-flash`).
 * Returns `null` when the model is absent or unknown.
 */
export function formatShortModelTag(modelId: string | null | undefined): string | null {
  if (!modelId || typeof modelId !== 'string') return null;

  let cleaned = modelId
    .trim()
    .toLowerCase()
    .replace(/^publishers\/google\/models\//, '')
    .replace(/^models\//, '')
    .replace(/\s+/g, '-');

  if (!cleaned || cleaned === 'unknown' || cleaned === 'none') {
    return null;
  }

  const codenameMatch = cleaned.match(CODENAME_MODEL_RE);
  if (codenameMatch) {
    return codenameMatch[1].toLowerCase();
  }

  if (cleaned.startsWith('gemini-')) {
    cleaned = cleaned.slice('gemini-'.length);
  }

  const trimmed = cleaned
    .replace(/-(?:preview|exp|experimental|latest)(?:-\d{2,4})*$|\-\d{2,4}(?:-\d{2,4})+$/i, '')
    .replace(/-\d{3,4}$/, '');

  const finalTag = trimmed || cleaned;
  return finalTag ? finalTag.slice(0, 24) : null;
}

export interface FormatTabTitleOptions {
  cleanTabTitles: boolean;
  format: TabTitleFormat;
  rawTitle: string;
  domChatTitle: string | null;
  pathname: string;
  modelId?: string | null;
  isGenerating: boolean;
  showGeneratingIcon: boolean;
  hasReadyAlert: boolean;
  alertKind?: ReplyAlertKind;
}

/**
 * Pure, idempotent formatter for the browser tab title combining Smart Tab Titles
 * formatting with live status prefixes (`✅ ` / `⚠️ ` / `⏳ `).
 */
export function formatTabTitle(opts: FormatTabTitleOptions): string {
  const alertKind: ReplyAlertKind = opts.alertKind === 'error' ? 'error' : 'done';
  let prefix = '';

  if (opts.hasReadyAlert) {
    prefix = getAlertPrefix(alertKind, opts.cleanTabTitles);
  } else if (opts.isGenerating && opts.showGeneratingIcon) {
    prefix = GENERATING_TITLE_PREFIX;
  }

  if (!opts.cleanTabTitles) {
    const cleanRaw = stripAlertPrefix(opts.rawTitle || '');
    if (!prefix) {
      return cleanRaw;
    }
    return `${prefix}${cleanRaw || 'Google AI Studio'}`;
  }

  const base = extractCleanBaseTitle(opts.rawTitle, opts.domChatTitle, opts.pathname);
  let formattedBase = base;

  if (opts.format === 'title-suffix') {
    formattedBase = base.toLowerCase() === 'ai studio' ? base : `${base} · AI Studio`;
  } else if (opts.format === 'title-model') {
    const tag = formatShortModelTag(opts.modelId);
    formattedBase = tag ? `${base} (${tag})` : base;
  }

  return `${prefix}${formattedBase}`;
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
  activeAlertKind: ReplyAlertKind | null;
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
  private activeAlertKind: ReplyAlertKind | null = null;
  private generating = false;

  getSnapshot(): ReplyNotifyStateSnapshot {
    return {
      startedAt: this.startedAt,
      notified: this.notified,
      originalTitle: this.originalTitle,
      activePrefix: this.activePrefix,
      activeAlertKind: this.activeAlertKind,
      generating: this.generating,
    };
  }

  hasActiveTitleAlert(): boolean {
    return this.activePrefix !== null;
  }

  getActiveAlertKind(): ReplyAlertKind | null {
    return this.activeAlertKind;
  }

  clearTitleAlert(): boolean {
    if (this.activePrefix === null && this.activeAlertKind === null) {
      return false;
    }
    this.activePrefix = null;
    this.activeAlertKind = null;
    this.originalTitle = null;
    return true;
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
      this.activeAlertKind = params.kind;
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
    this.activeAlertKind = null;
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
    this.activeAlertKind = null;
    this.generating = false;
  }
}
