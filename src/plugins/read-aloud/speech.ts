export interface ReadAloudSettings extends Record<string, unknown> {
  voiceURI: string;
  rate: number;
  pitch: number;
  skipCodeBlocks: boolean;
  announceSkippedCode: boolean;
  escToStop: boolean;
}

export const DEFAULT_READ_ALOUD_SETTINGS: ReadAloudSettings = {
  voiceURI: '',
  rate: 1.1,
  pitch: 1.0,
  skipCodeBlocks: true,
  announceSkippedCode: false,
  escToStop: true,
};

export const MIN_RATE = 0.75;
export const MAX_RATE = 2.0;
export const MIN_PITCH = 0.7;
export const MAX_PITCH = 1.4;
export const BASE_CHARS_PER_SEC = 15;

export interface NormalizeMarkdownOptions {
  skipCodeBlocks?: boolean;
  announceSkippedCode?: boolean;
}

export interface ChunkOptions {
  targetMaxChars?: number;
  hardMaxChars?: number;
}

export interface ChunkTimingSegment {
  index: number;
  charLength: number;
  startChar: number;
  endChar: number;
}

export interface SpeechTimeline {
  segments: ChunkTimingSegment[];
  totalChars: number;
}

export interface SeekTarget {
  chunkIndex: number;
  charOffset: number;
  globalChar: number;
}

export interface RankedVoice {
  voice: SpeechSynthesisVoice;
  score: number;
  recommended: boolean;
  label: string;
  shortName: string;
}

export type PlaybackStatus = 'idle' | 'playing' | 'paused';

export interface SpeechPlaybackState {
  status: PlaybackStatus;
  chunkIndex: number;
  totalChunks: number;
  chunkCharOffset: number;
  currentChunkText: string;
  rate: number;
  pitch: number;
  voiceURI: string;
  previewing: boolean;
  elapsedSec: number;
  totalDurationSec: number;
  progress: number;
}

export interface SpeechEngineDeps {
  synth?: SpeechSynthesis | null;
  UtteranceCtor?: typeof SpeechSynthesisUtterance | null;
  getUserLocale?: () => string;
  now?: () => number;
}

export function clampRate(rate: number): number {
  if (!Number.isFinite(rate)) return DEFAULT_READ_ALOUD_SETTINGS.rate;
  return Math.round(Math.max(MIN_RATE, Math.min(MAX_RATE, rate)) * 100) / 100;
}

export function clampPitch(pitch: number): number {
  if (!Number.isFinite(pitch)) return DEFAULT_READ_ALOUD_SETTINGS.pitch;
  return Math.round(Math.max(MIN_PITCH, Math.min(MAX_PITCH, pitch)) * 100) / 100;
}

export function formatSpeedLabel(rate: number): string {
  const clamped = clampRate(rate);
  const fixed = clamped.toFixed(2).replace(/(\.\d)0$/, '$1');
  return `${fixed}x`;
}

export function formatDuration(seconds: number): string {
  const totalSec = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const secStr = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${secStr}`;
  }
  return `${mins}:${secStr}`;
}

export function estimateDurationSec(charCount: number, rate: number): number {
  if (!Number.isFinite(charCount) || charCount <= 0) return 0;
  return charCount / (BASE_CHARS_PER_SEC * clampRate(rate));
}

export function buildSpeechTimeline(chunks: readonly string[]): SpeechTimeline {
  const segments: ChunkTimingSegment[] = [];
  let cursor = 0;
  for (let i = 0; i < chunks.length; i++) {
    const charLength = Math.max(1, chunks[i].length);
    segments.push({
      index: i,
      charLength,
      startChar: cursor,
      endChar: cursor + charLength,
    });
    cursor += charLength;
  }
  return { segments, totalChars: cursor };
}

/**
 * Aligns a character offset safely to a word start so speech never slices a word in half
 * and always leaves non-empty text remaining in the chunk.
 */
export function alignToWordStart(text: string, rawOffset: number): number {
  if (!text || !Number.isFinite(rawOffset) || rawOffset <= 0) return 0;
  const len = text.length;
  let idx = Math.min(Math.floor(rawOffset), len - 1);

  const findPrevWordStart = (from: number): number => {
    let i = Math.min(from, len - 1);
    while (i > 0 && /\s/.test(text[i])) i--;
    while (i > 0 && !/\s/.test(text[i - 1])) i--;
    return Math.max(0, i);
  };

  // If landing on whitespace, step forward to next word; if only trailing whitespace remains, step back to last word
  if (/\s/.test(text[idx])) {
    let next = idx;
    while (next < len && /\s/.test(text[next])) next++;
    if (next < len) return next;
    return findPrevWordStart(idx);
  }

  // If landing mid-word, step back to the beginning of this word
  while (idx > 0 && !/\s/.test(text[idx - 1])) {
    idx--;
  }

  if (text.slice(idx).trim().length === 0) {
    return findPrevWordStart(idx);
  }
  return idx;
}

export function resolveSeekTarget(
  timeline: SpeechTimeline,
  chunks: readonly string[],
  ratio: number
): SeekTarget {
  if (timeline.segments.length === 0 || timeline.totalChars <= 0) {
    return { chunkIndex: 0, charOffset: 0, globalChar: 0 };
  }

  const clampedRatio = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const targetGlobal = Math.min(
    timeline.totalChars - 1,
    Math.floor(clampedRatio * timeline.totalChars)
  );

  let matched = timeline.segments[timeline.segments.length - 1];
  for (const seg of timeline.segments) {
    if (targetGlobal >= seg.startChar && targetGlobal < seg.endChar) {
      matched = seg;
      break;
    }
  }

  const chunkText = chunks[matched.index] ?? '';
  const rawOffset = targetGlobal - matched.startChar;
  const charOffset = rawOffset <= 0 ? 0 : alignToWordStart(chunkText, rawOffset);

  return {
    chunkIndex: matched.index,
    charOffset,
    globalChar: matched.startChar + charOffset,
  };
}

function formatBareUrlForSpeech(rawUrl: string): string {
  const trimmed = rawUrl.replace(/[),.;:!?]+$/, '');
  const trailing = rawUrl.slice(trimmed.length);
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./i, '');
    if (host && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) && host.length <= 42) {
      return `${host}${trailing}`;
    }
  } catch {
    // Fall back to generic spoken word
  }
  return `link${trailing}`;
}

/**
 * Converts markdown-formatted model output into clean, natural spoken prose.
 */
export function normalizeMarkdownForSpeech(
  input: string,
  opts: NormalizeMarkdownOptions = {}
): string {
  if (!input || typeof input !== 'string') return '';

  const skipCodeBlocks = opts.skipCodeBlocks ?? true;
  const announceSkippedCode = opts.announceSkippedCode ?? false;

  let text = input.replace(/\r\n/g, '\n');

  // 1. Handle fenced code blocks (``` or ~~~, including empty blocks)
  text = text.replace(
    /(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n(?:([\s\S]*?)\n)?[ \t]*\2[ \t]*(?=\n|$)/g,
    (_m, lead: string, _fence: string, body: string | undefined) => {
      if (skipCodeBlocks) {
        return announceSkippedCode ? `${lead}Code block skipped.\n` : `${lead}\n`;
      }
      const trimmedBody = (body ?? '').trim();
      return trimmedBody ? `${lead}${trimmedBody}\n` : `${lead}\n`;
    }
  );

  // 2. Strip markdown images -> alt text
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_m, alt: string) => alt.trim());

  // 3. Markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((?:[^()\s]+|\([^)]*\))+\)/g, '$1');

  // 4. Bare URLs -> clean domain or "link"
  text = text.replace(/\bhttps?:\/\/[^\s<>()]+/gi, (url) => formatBareUrlForSpeech(url));

  // 5. Inline bracketed footnote citations like [1], [11][13], [11, 13], [11-13], [5]. -> .
  text = text.replace(/(?:[ \t]*\[\d+(?:\s*[,–—-]\s*\d+)*\])+/g, '');

  // 6. Process line-by-line for headings, tables, blockquotes, horizontal rules, and bullets
  const lines = text.split('\n');
  const processedLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      processedLines.push('');
      continue;
    }

    // Horizontal rules
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      processedLines.push('');
      continue;
    }

    // Markdown table separator rows like | --- | :---: |
    if (/^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(trimmed)) {
      continue;
    }

    // Markdown table data/header rows -> natural comma-separated phrase
    if (trimmed.includes('|') && (/^\|/.test(trimmed) || /\|$/.test(trimmed) || (trimmed.match(/\|/g)?.length ?? 0) >= 2)) {
      const cells = trimmed
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean);
      if (cells.length > 0) {
        const joined = cells.join(', ');
        processedLines.push(/[.!?:]$/.test(joined) ? joined : `${joined}.`);
      }
      continue;
    }

    // Strip blockquote > and heading # prefixes
    let line = trimmed
      .replace(/^(?:>\s*)+/, '')
      .replace(/^#{1,6}\s+/, '');

    // Convert unordered bullets cleanly without reading asterisks/hyphens aloud
    line = line.replace(/^[-*+•]\s+/, '');

    // Strip checkbox markers like [ ] / [x]
    line = line.replace(/^\[[ xX]\]\s+/, '');

    processedLines.push(line);
  }

  text = processedLines.join('\n');

  // 7. Inline code spans (`code`) -> code
  text = text.replace(/`+([^`\n]+?)`+/g, '$1');

  // 8. Bold / italic / strikethrough markers (preserving snake_case identifiers)
  text = text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?!\*)/g, '$1$2')
    .replace(/(^|[^\w])_([^_\n]+)_(?![\w])/g, '$1$2');

  // 9. Remove leftover stray markdown tokens & collapse whitespace cleanly around punctuation
  text = text
    .replace(/[*`~#]+/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();

  return text;
}

function splitLongSegment(segment: string, hardMax: number): string[] {
  const trimmed = segment.trim();
  if (!trimmed) return [];
  if (trimmed.length <= hardMax) return [trimmed];

  // Try splitting on natural clause boundaries first
  const clauses = trimmed.match(/[^,;:—–]+[,;:—–]?(?:\s+|$)/g) ?? [trimmed];
  const packed: string[] = [];
  let current = '';

  const flushWords = (text: string) => {
    const words = text.trim().split(/\s+/).filter(Boolean);
    let buf = '';
    for (const word of words) {
      if (word.length > hardMax) {
        if (buf) {
          packed.push(buf);
          buf = '';
        }
        for (let i = 0; i < word.length; i += hardMax) {
          packed.push(word.slice(i, i + hardMax));
        }
        continue;
      }
      const candidate = buf ? `${buf} ${word}` : word;
      if (candidate.length > hardMax) {
        if (buf) packed.push(buf);
        buf = word;
      } else {
        buf = candidate;
      }
    }
    if (buf) packed.push(buf);
  };

  for (const rawClause of clauses) {
    const clause = rawClause.trim();
    if (!clause) continue;
    const candidate = current ? `${current} ${clause}` : clause;
    if (candidate.length <= hardMax) {
      current = candidate;
    } else {
      if (current) {
        packed.push(current);
        current = '';
      }
      if (clause.length <= hardMax) {
        current = clause;
      } else {
        flushWords(clause);
      }
    }
  }
  if (current) packed.push(current);
  return packed;
}

function splitIntoSentences(line: string): string[] {
  const sentences: string[] = [];
  let start = 0;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const isAsciiEnd = ch === '.' || ch === '!' || ch === '?';
    const isCjkEnd = ch === '。' || ch === '！' || ch === '？';
    if (!isAsciiEnd && !isCjkEnd) continue;

    // Avoid splitting decimals like 1.1x or 3.14 or domains like example.com
    if (ch === '.') {
      const prev = i > 0 ? line[i - 1] : '';
      const next = i + 1 < line.length ? line[i + 1] : '';
      if (/\d/.test(prev) && /\d/.test(next)) continue;
      if (/[a-z0-9]/i.test(prev) && /[a-z0-9]/i.test(next)) continue;
    }

    // Consume consecutive punctuation / closing quotes
    let end = i + 1;
    while (end < line.length && /[.!?。！？"'”’)\]]/.test(line[end])) {
      end++;
    }

    // Require whitespace or end-of-line after ASCII sentence enders
    if (isAsciiEnd && end < line.length && !/\s/.test(line[end])) {
      continue;
    }

    const piece = line.slice(start, end).trim();
    if (piece) sentences.push(piece);
    while (end < line.length && /\s/.test(line[end])) end++;
    start = end;
    i = end - 1;
  }

  const tail = line.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences;
}

/**
 * Sentence-aware chunker targeting ~180–240 chars per chunk to avoid Chrome's
 * ~15-second Web Speech synthesis cutoff on long utterances.
 */
export function chunkTextForReadAloud(
  text: string,
  opts: ChunkOptions = {}
): string[] {
  const targetMax = Math.max(80, opts.targetMaxChars ?? 210);
  const hardMax = Math.max(targetMax, opts.hardMaxChars ?? 240);

  const lines = text
    .replace(/\r\n/g, '\n')
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];

  const chunks: string[] = [];
  let current = '';

  for (const line of lines) {
    const sentences = splitIntoSentences(line);
    for (const sentence of sentences) {
      const candidate = current ? `${current} ${sentence}` : sentence;
      if (candidate.length <= targetMax) {
        current = candidate;
        continue;
      }

      if (current) {
        chunks.push(current);
        current = '';
      }

      if (sentence.length <= hardMax) {
        current = sentence;
      } else {
        const subChunks = splitLongSegment(sentence, hardMax);
        for (let i = 0; i < subChunks.length; i++) {
          const part = subChunks[i];
          if (i === subChunks.length - 1 && part.length <= targetMax * 0.75) {
            current = part;
          } else {
            chunks.push(part);
          }
        }
      }
    }

    // Flush at line/paragraph boundary if current is already substantial
    if (current.length >= Math.round(targetMax * 0.75)) {
      chunks.push(current);
      current = '';
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

export function cleanVoiceDisplayName(name: string): string {
  return name
    .replace(/\s*\(Natural\)\s*-\s*English.*$/i, ' (Natural)')
    .replace(/\s*Online\s*\(Natural\)/i, ' Natural')
    .replace(/^Microsoft\s+/i, 'MS ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatVoiceLabel(voice: SpeechSynthesisVoice): string {
  const baseName = cleanVoiceDisplayName(voice.name || voice.voiceURI || 'Voice');
  const lang = voice.lang || 'unknown';
  const locality = voice.localService ? 'Local' : 'Online';
  return `${baseName} · ${lang} (${locality})`;
}

function getDefaultUserLocale(): string {
  try {
    if (typeof navigator !== 'undefined' && navigator.language) {
      return navigator.language;
    }
  } catch {
    // ignore
  }
  return 'en-US';
}

function normalizeLocale(locale: string): string {
  return locale.trim().replace(/_/g, '-').toLowerCase();
}

export function scoreVoiceQuality(
  voice: SpeechSynthesisVoice,
  userLocale: string = getDefaultUserLocale()
): number {
  const name = voice.name || '';
  const lang = normalizeLocale(voice.lang || '');
  const target = normalizeLocale(userLocale || 'en-US');
  const targetBase = target.split('-')[0] || 'en';
  const voiceBase = lang.split('-')[0] || '';

  let score = 0;

  // Locale affinity
  if (lang === target) score += 400;
  else if (voiceBase && voiceBase === targetBase) score += 260;
  else if (voiceBase === 'en') score += 80;

  // High-quality voice families
  const isNatural = /\b(natural|neural)\b/i.test(name);
  const isGoogle = /\bgoogle\b/i.test(name);
  const isMicrosoftOnline = /\bmicrosoft\b/i.test(name) && (/\bonline\b/i.test(name) || !voice.localService);
  const isAppleEnhanced = /\b(enhanced|premium|siri)\b/i.test(name);

  if (isNatural) score += 220;
  if (isGoogle) score += 165;
  if (isMicrosoftOnline) score += 150;
  if (isAppleEnhanced) score += 130;

  // Prefer US/UK English Google defaults slightly over generic system voices
  if (/google us english/i.test(name)) score += 30;
  if (/google uk english/i.test(name)) score += 20;

  // Slight tie-breaker for browser default voice
  if (voice.default) score += 15;

  return score;
}

export function rankVoices(
  voices: SpeechSynthesisVoice[],
  userLocale: string = getDefaultUserLocale()
): RankedVoice[] {
  const seen = new Set<string>();
  const unique: SpeechSynthesisVoice[] = [];
  for (const v of voices) {
    const key = v.voiceURI || `${v.name}|${v.lang}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(v);
  }

  return unique
    .map((voice) => {
      const score = scoreVoiceQuality(voice, userLocale);
      return {
        voice,
        score,
        recommended: score >= 380,
        label: formatVoiceLabel(voice),
        shortName: cleanVoiceDisplayName(voice.name || voice.voiceURI || 'Voice'),
      };
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.voice.name.localeCompare(b.voice.name);
    });
}

export function resolveVoice(
  voices: SpeechSynthesisVoice[],
  voiceURI: string,
  userLocale: string = getDefaultUserLocale()
): SpeechSynthesisVoice | null {
  if (!voices.length) return null;
  if (voiceURI) {
    const byUri = voices.find((v) => v.voiceURI === voiceURI);
    if (byUri) return byUri;
    const byName = voices.find((v) => v.name === voiceURI);
    if (byName) return byName;
  }
  const ranked = rankVoices(voices, userLocale);
  return ranked[0]?.voice ?? voices[0] ?? null;
}

export function buildPreviewSampleText(rate: number): string {
  return `This is how your AI Studio replies will sound at ${formatSpeedLabel(rate)} speed.`;
}

const VOICE_RETRY_DELAYS_MS = [100, 350, 1000, 2500] as const;

export class SpeechEngine {
  private readonly synth: SpeechSynthesis | null;
  private readonly UtteranceCtor: typeof SpeechSynthesisUtterance | null;
  private readonly getUserLocale: () => string;
  private readonly now: () => number;

  private voices: SpeechSynthesisVoice[] = [];
  private chunks: string[] = [];
  private timeline: SpeechTimeline = { segments: [], totalChars: 0 };
  private chunkIndex = 0;
  private chunkCharOffset = 0;
  private hasBoundaryForUtterance = false;
  private utteranceStartedAtMs: number | null = null;
  private displayBaseExtraChars = 0;
  private status: PlaybackStatus = 'idle';
  private rate: number = DEFAULT_READ_ALOUD_SETTINGS.rate;
  private pitch: number = DEFAULT_READ_ALOUD_SETTINGS.pitch;
  private voiceURI: string = DEFAULT_READ_ALOUD_SETTINGS.voiceURI;
  private previewing = false;
  private restartOnResume = false;
  private activeSessionToken = 0;
  private previewToken = 0;
  private disposed = false;

  private readonly stateListeners = new Set<(state: SpeechPlaybackState) => void>();
  private readonly voiceListeners = new Set<(voices: RankedVoice[]) => void>();
  private readonly retryTimerIds = new Set<number>();
  private voicesChangedHandler: (() => void) | null = null;

  constructor(deps: SpeechEngineDeps = {}) {
    this.synth =
      deps.synth !== undefined
        ? deps.synth
        : typeof window !== 'undefined' && 'speechSynthesis' in window
          ? window.speechSynthesis
          : null;
    this.UtteranceCtor =
      deps.UtteranceCtor !== undefined
        ? deps.UtteranceCtor
        : typeof window !== 'undefined' && typeof window.SpeechSynthesisUtterance === 'function'
          ? window.SpeechSynthesisUtterance
          : null;
    this.getUserLocale = deps.getUserLocale ?? getDefaultUserLocale;
    this.now = deps.now ?? (() => Date.now());

    this.initVoiceLoading();
  }

  isSupported(): boolean {
    return Boolean(this.synth && this.UtteranceCtor);
  }

  getTimeline(): SpeechTimeline {
    return this.timeline;
  }

  getState(): SpeechPlaybackState {
    const totalChars = this.timeline.totalChars;
    const totalDurationSec = estimateDurationSec(totalChars, this.rate);
    const currentGlobalChar = this.getCurrentGlobalChar();
    const elapsedSec = Math.min(totalDurationSec, estimateDurationSec(currentGlobalChar, this.rate));
    const progress = totalChars > 0 ? Math.max(0, Math.min(1, currentGlobalChar / totalChars)) : 0;

    return {
      status: this.status,
      chunkIndex: this.chunkIndex,
      totalChunks: this.chunks.length,
      chunkCharOffset: this.chunkCharOffset,
      currentChunkText: this.chunks[this.chunkIndex] ?? '',
      rate: this.rate,
      pitch: this.pitch,
      voiceURI: this.voiceURI,
      previewing: this.previewing,
      elapsedSec,
      totalDurationSec,
      progress,
    };
  }

  getRankedVoices(): RankedVoice[] {
    if (this.voices.length === 0) {
      this.refreshVoicesNow();
    }
    return rankVoices(this.voices, this.getUserLocale());
  }

  getResolvedVoiceLabel(voiceURI: string = this.voiceURI): string {
    const ranked = this.getRankedVoices();
    if (!voiceURI) {
      const auto = ranked[0];
      return auto ? `Auto · ${auto.shortName}` : 'Auto Voice';
    }
    const match = ranked.find(
      (r) => r.voice.voiceURI === voiceURI || r.voice.name === voiceURI
    );
    return match ? match.shortName : cleanVoiceDisplayName(voiceURI);
  }

  onStateChange(listener: (state: SpeechPlaybackState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onVoicesChange(listener: (voices: RankedVoice[]) => void): () => void {
    this.voiceListeners.add(listener);
    return () => this.voiceListeners.delete(listener);
  }

  play(chunks: string[], startIndex = 0, startCharOffset = 0): boolean {
    if (this.disposed || !this.synth || !this.UtteranceCtor) return false;
    const cleanChunks = chunks.map((c) => c.trim()).filter(Boolean);
    if (cleanChunks.length === 0) return false;

    this.stopPreviewInternal(false);
    this.activeSessionToken++;
    this.chunks = cleanChunks;
    this.timeline = buildSpeechTimeline(cleanChunks);
    this.chunkIndex = Math.max(0, Math.min(cleanChunks.length - 1, Math.floor(startIndex)));
    this.chunkCharOffset = alignToWordStart(cleanChunks[this.chunkIndex], startCharOffset);
    this.hasBoundaryForUtterance = false;
    this.utteranceStartedAtMs = null;
    this.displayBaseExtraChars = 0;
    this.status = 'playing';
    this.restartOnResume = false;

    this.safeCancel();
    this.speakCurrentChunk();
    this.emitState();
    return true;
  }

  pause(): void {
    if (this.disposed || this.status !== 'playing') return;
    this.displayBaseExtraChars = this.computeWithinChunkExtraChars();
    this.utteranceStartedAtMs = null;
    this.status = 'paused';

    const voice = this.resolveCurrentVoice();
    // Chrome online/remote voices often stall permanently after synth.pause();
    // cancel & replay from the saved chunk/word offset cleanly on resume instead.
    if (voice && !voice.localService) {
      this.activeSessionToken++;
      this.restartOnResume = true;
      this.safeCancel();
    } else if (this.synth && typeof this.synth.pause === 'function') {
      try {
        this.synth.pause();
        this.restartOnResume = false;
      } catch {
        this.activeSessionToken++;
        this.restartOnResume = true;
        this.safeCancel();
      }
    } else {
      this.activeSessionToken++;
      this.restartOnResume = true;
      this.safeCancel();
    }

    this.emitState();
  }

  resume(): void {
    if (this.disposed || this.status !== 'paused' || this.chunks.length === 0) return;

    this.stopPreviewInternal(false);
    this.status = 'playing';

    if (
      !this.restartOnResume &&
      this.synth &&
      typeof this.synth.resume === 'function' &&
      this.synth.paused
    ) {
      try {
        this.synth.resume();
        this.utteranceStartedAtMs = this.now();
        this.emitState();
        return;
      } catch {
        // Fall through to clean re-speak from saved chunk/word offset
      }
    }

    this.restartOnResume = false;
    this.displayBaseExtraChars = 0;
    this.activeSessionToken++;
    this.safeCancel();
    this.speakCurrentChunk();
    this.emitState();
  }

  prevChunk(): void {
    if (this.disposed || this.chunks.length === 0 || this.status === 'idle') return;
    const nextIdx = Math.max(0, this.chunkIndex - 1);
    this.jumpToPosition(nextIdx, 0);
  }

  nextChunk(): void {
    if (this.disposed || this.chunks.length === 0 || this.status === 'idle') return;
    if (this.chunkIndex + 1 >= this.chunks.length) {
      this.stop();
      return;
    }
    this.jumpToPosition(this.chunkIndex + 1, 0);
  }

  seekToProgress(ratio: number): void {
    if (this.disposed || this.chunks.length === 0 || this.status === 'idle') return;
    const target = resolveSeekTarget(this.timeline, this.chunks, ratio);
    this.jumpToPosition(target.chunkIndex, target.charOffset);
  }

  seekToTime(targetSec: number): void {
    if (this.disposed || this.chunks.length === 0 || this.status === 'idle') return;
    const totalSec = estimateDurationSec(this.timeline.totalChars, this.rate);
    const ratio = totalSec > 0 ? targetSec / totalSec : 0;
    this.seekToProgress(ratio);
  }

  stop(): void {
    if (this.disposed) return;
    const wasActive = this.status !== 'idle' || this.chunks.length > 0 || this.previewing;
    this.activeSessionToken++;
    this.previewToken++;
    this.previewing = false;
    this.resetPlaybackToIdle();
    this.safeCancel();
    if (wasActive) {
      this.emitState();
    }
  }

  setRate(rate: number): void {
    const nextRate = clampRate(rate);
    if (nextRate === this.rate) return;
    this.rate = nextRate;
    this.applyLiveVoiceParamChange();
  }

  setPitch(pitch: number): void {
    const nextPitch = clampPitch(pitch);
    if (nextPitch === this.pitch) return;
    this.pitch = nextPitch;
    this.applyLiveVoiceParamChange();
  }

  setVoice(voiceURI: string): void {
    const nextUri = String(voiceURI || '');
    if (nextUri === this.voiceURI) return;
    this.voiceURI = nextUri;
    this.applyLiveVoiceParamChange();
  }

  configure(opts: { rate?: number; pitch?: number; voiceURI?: string }): void {
    let changed = false;
    if (typeof opts.rate === 'number') {
      const r = clampRate(opts.rate);
      if (r !== this.rate) {
        this.rate = r;
        changed = true;
      }
    }
    if (typeof opts.pitch === 'number') {
      const p = clampPitch(opts.pitch);
      if (p !== this.pitch) {
        this.pitch = p;
        changed = true;
      }
    }
    if (typeof opts.voiceURI === 'string' && opts.voiceURI !== this.voiceURI) {
      this.voiceURI = opts.voiceURI;
      changed = true;
    }
    if (changed) {
      this.applyLiveVoiceParamChange();
    }
  }

  /**
   * Plays a crisp sample sentence at the specified voice/rate/pitch without
   * clobbering active playback queue or position (cleanly pauses active playback first).
   */
  previewVoice(
    voiceURI: string = this.voiceURI,
    rate: number = this.rate,
    pitch: number = this.pitch
  ): boolean {
    if (this.disposed || !this.synth || !this.UtteranceCtor) return false;

    // Pause active playback cleanly without losing chunks, chunkIndex, or word offset
    if (this.status === 'playing') {
      this.displayBaseExtraChars = this.computeWithinChunkExtraChars();
      this.utteranceStartedAtMs = null;
      this.activeSessionToken++;
      this.status = 'paused';
      this.restartOnResume = true;
    } else if (this.status === 'paused') {
      this.restartOnResume = true;
    }

    const token = ++this.previewToken;
    this.previewing = true;
    this.safeCancel();

    const clampedRate = clampRate(rate);
    const clampedPitch = clampPitch(pitch);
    const utter = new this.UtteranceCtor(buildPreviewSampleText(clampedRate));
    if (this.voices.length === 0) {
      this.refreshVoicesNow();
    }
    const voice = resolveVoice(this.voices, voiceURI, this.getUserLocale());
    if (voice) {
      utter.voice = voice;
      if (voice.lang) utter.lang = voice.lang;
    }
    utter.rate = clampedRate;
    utter.pitch = clampedPitch;

    const finishPreview = () => {
      if (this.disposed || token !== this.previewToken) return;
      this.previewing = false;
      this.emitState();
    };

    utter.onend = finishPreview;
    utter.onerror = finishPreview;

    try {
      this.synth.speak(utter);
    } catch {
      this.previewing = false;
      this.emitState();
      return false;
    }
    this.emitState();
    return true;
  }

  stopPreview(): void {
    this.stopPreviewInternal(true);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activeSessionToken++;
    this.previewToken++;
    this.previewing = false;
    this.resetPlaybackToIdle();

    for (const id of this.retryTimerIds) {
      window.clearTimeout(id);
    }
    this.retryTimerIds.clear();

    if (this.synth && this.voicesChangedHandler) {
      try {
        this.synth.removeEventListener?.('voiceschanged', this.voicesChangedHandler);
      } catch {
        // ignore
      }
      this.voicesChangedHandler = null;
    }

    this.safeCancel();
    this.stateListeners.clear();
    this.voiceListeners.clear();
  }

  private initVoiceLoading(): void {
    if (!this.synth) return;
    this.refreshVoicesNow();

    this.voicesChangedHandler = () => {
      if (this.disposed) return;
      this.refreshVoicesNow(true);
    };

    try {
      this.synth.addEventListener?.('voiceschanged', this.voicesChangedHandler);
    } catch {
      // Fallback for environments where SpeechSynthesis lacks EventTarget methods
    }

    // Retry fallback so voices are never left empty on cold browser boot
    if (this.voices.length === 0) {
      for (const delayMs of VOICE_RETRY_DELAYS_MS) {
        const id = window.setTimeout(() => {
          this.retryTimerIds.delete(id);
          if (this.disposed || this.voices.length > 0) return;
          const prevCount = this.voices.length;
          this.refreshVoicesNow(false);
          if (this.voices.length > prevCount) {
            this.emitVoices();
          }
        }, delayMs);
        this.retryTimerIds.add(id);
      }
    }
  }

  private refreshVoicesNow(notifyIfChanged = false): void {
    if (!this.synth) return;
    let next: SpeechSynthesisVoice[] = [];
    try {
      next = this.synth.getVoices() || [];
    } catch {
      next = [];
    }
    const prevKey = this.voices.map((v) => v.voiceURI).join('|');
    const nextKey = next.map((v) => v.voiceURI).join('|');
    this.voices = next;
    if (notifyIfChanged && nextKey !== prevKey) {
      this.emitVoices();
    }
  }

  private resolveCurrentVoice(): SpeechSynthesisVoice | null {
    if (this.voices.length === 0) {
      this.refreshVoicesNow();
    }
    return resolveVoice(this.voices, this.voiceURI, this.getUserLocale());
  }

  private computeWithinChunkExtraChars(): number {
    const seg = this.timeline.segments[this.chunkIndex];
    if (!seg) return 0;
    const maxExtra = Math.max(0, seg.charLength - this.chunkCharOffset - 1);
    if (this.hasBoundaryForUtterance) return 0;
    let extra = this.displayBaseExtraChars;
    if (this.status === 'playing' && this.utteranceStartedAtMs !== null) {
      const elapsedSec = Math.max(0, (this.now() - this.utteranceStartedAtMs) / 1000);
      extra += elapsedSec * BASE_CHARS_PER_SEC * clampRate(this.rate);
    }
    return Math.min(maxExtra, extra);
  }

  private getCurrentGlobalChar(): number {
    if (this.status === 'idle' || this.timeline.totalChars <= 0) return 0;
    const seg = this.timeline.segments[this.chunkIndex];
    if (!seg) return 0;
    const withinChunk = Math.min(
      seg.charLength,
      this.chunkCharOffset + this.computeWithinChunkExtraChars()
    );
    return Math.min(this.timeline.totalChars, seg.startChar + withinChunk);
  }

  private applyLiveVoiceParamChange(): void {
    if (this.status === 'playing') {
      const currentChunk = this.chunks[this.chunkIndex] ?? '';
      this.chunkCharOffset = alignToWordStart(currentChunk, this.chunkCharOffset);
      this.displayBaseExtraChars = 0;
      this.activeSessionToken++;
      this.restartOnResume = false;
      this.safeCancel();
      this.speakCurrentChunk();
    } else if (this.status === 'paused') {
      // Preserve exact chunkIndex & chunkCharOffset while paused; cancel any stale paused utterance
      // so hitting Play resumes cleanly from this exact position with the new voice/rate/pitch.
      this.activeSessionToken++;
      this.restartOnResume = true;
      this.safeCancel();
    }
    this.emitState();
  }

  private jumpToPosition(nextIdx: number, charOffset: number): void {
    this.stopPreviewInternal(false);
    const clampedIdx = Math.max(0, Math.min(this.chunks.length - 1, nextIdx));
    const chunkText = this.chunks[clampedIdx] ?? '';
    this.chunkIndex = clampedIdx;
    this.chunkCharOffset = alignToWordStart(chunkText, charOffset);
    this.hasBoundaryForUtterance = false;
    this.utteranceStartedAtMs = null;
    this.displayBaseExtraChars = 0;
    this.activeSessionToken++;

    if (this.status === 'playing') {
      this.restartOnResume = false;
      this.safeCancel();
      this.speakCurrentChunk();
    } else if (this.status === 'paused') {
      this.restartOnResume = true;
      this.safeCancel();
    }

    this.emitState();
  }

  private resetPlaybackToIdle(): void {
    this.status = 'idle';
    this.chunks = [];
    this.timeline = { segments: [], totalChars: 0 };
    this.chunkIndex = 0;
    this.chunkCharOffset = 0;
    this.hasBoundaryForUtterance = false;
    this.utteranceStartedAtMs = null;
    this.displayBaseExtraChars = 0;
    this.restartOnResume = false;
  }

  private speakCurrentChunk(): void {
    if (this.disposed || !this.synth || !this.UtteranceCtor) return;
    if (this.status !== 'playing') return;

    if (this.chunkIndex >= this.chunks.length) {
      this.resetPlaybackToIdle();
      this.emitState();
      return;
    }

    const token = this.activeSessionToken;
    const fullText = this.chunks[this.chunkIndex];
    const baseOffset = alignToWordStart(fullText, this.chunkCharOffset);
    this.chunkCharOffset = baseOffset;
    this.hasBoundaryForUtterance = false;
    this.displayBaseExtraChars = 0;
    this.utteranceStartedAtMs = this.now();

    const textToSpeak = baseOffset > 0 ? fullText.slice(baseOffset) : fullText;
    const utter = new this.UtteranceCtor(textToSpeak);
    const voice = this.resolveCurrentVoice();
    if (voice) {
      utter.voice = voice;
      if (voice.lang) utter.lang = voice.lang;
    }
    utter.rate = this.rate;
    utter.pitch = this.pitch;

    utter.onboundary = (ev) => {
      if (this.disposed || token !== this.activeSessionToken || this.status !== 'playing') return;
      const boundaryEv = ev as SpeechSynthesisEvent | undefined;
      if (!boundaryEv || typeof boundaryEv.charIndex !== 'number' || boundaryEv.charIndex < 0) {
        return;
      }
      if (boundaryEv.name && boundaryEv.name !== 'word' && boundaryEv.name !== 'sentence') {
        return;
      }
      const absOffset = Math.min(fullText.length - 1, baseOffset + boundaryEv.charIndex);
      this.chunkCharOffset = alignToWordStart(fullText, absOffset);
      this.hasBoundaryForUtterance = true;
      this.displayBaseExtraChars = 0;
      this.emitState();
    };

    utter.onend = () => {
      if (this.disposed || token !== this.activeSessionToken || this.status !== 'playing') return;
      if (this.chunkIndex + 1 < this.chunks.length) {
        this.chunkIndex++;
        this.chunkCharOffset = 0;
        this.hasBoundaryForUtterance = false;
        this.displayBaseExtraChars = 0;
        this.utteranceStartedAtMs = null;
        this.speakCurrentChunk();
        this.emitState();
      } else {
        this.resetPlaybackToIdle();
        this.emitState();
      }
    };

    utter.onerror = (ev) => {
      if (this.disposed || token !== this.activeSessionToken || this.status !== 'playing') return;
      const errCode = (ev as SpeechSynthesisErrorEvent | undefined)?.error;
      if (errCode === 'canceled' || errCode === 'interrupted') return;
      if (this.chunkIndex + 1 < this.chunks.length) {
        this.chunkIndex++;
        this.chunkCharOffset = 0;
        this.hasBoundaryForUtterance = false;
        this.displayBaseExtraChars = 0;
        this.utteranceStartedAtMs = null;
        this.speakCurrentChunk();
        this.emitState();
      } else {
        this.resetPlaybackToIdle();
        this.emitState();
      }
    };

    try {
      this.synth.speak(utter);
    } catch {
      this.resetPlaybackToIdle();
      this.emitState();
    }
  }

  private stopPreviewInternal(emit: boolean): void {
    if (!this.previewing) return;
    this.previewToken++;
    this.previewing = false;
    this.safeCancel();
    if (emit) this.emitState();
  }

  private safeCancel(): void {
    try {
      this.synth?.cancel();
    } catch {
      // ignore
    }
  }

  private emitState(): void {
    const snap = this.getState();
    for (const fn of Array.from(this.stateListeners)) {
      try {
        fn(snap);
      } catch (err) {
        console.error('[AISPP:read-aloud] State listener error:', err);
      }
    }
  }

  private emitVoices(): void {
    const ranked = this.getRankedVoices();
    for (const fn of Array.from(this.voiceListeners)) {
      try {
        fn(ranked);
      } catch (err) {
        console.error('[AISPP:read-aloud] Voice listener error:', err);
      }
    }
  }
}
