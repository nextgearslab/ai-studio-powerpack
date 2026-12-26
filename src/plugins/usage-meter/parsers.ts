import { normalizeModel } from './pricing';
import { getPacificParts } from './timezone';
import type { TimezoneMode, TurnRecord } from './types';

export interface ParsedGenerateResponse {
  inTok: number | null;
  outTok: number | null;
  thinkTok: number | null;
  source: string | null;
  safetyBlocked: boolean;
  dailyLimitHit: boolean;
  rateLimitHit: boolean;
  errorMessage: string;
  resetText?: string;
  estOutChars: number;
  estThinkChars: number;
}

export function extractResetCountdownFromText(text: string): string | undefined {
  if (!text) return undefined;
  const m = text.match(
    /resets?\s+in\s+((?:\d+\s*(?:hours?|hrs?|h)\s*,?\s*)?(?:\d+\s*(?:minutes?|mins?|m))?(?:\s*,?\s*\d+\s*(?:seconds?|secs?|s))?)/i
  );
  if (!m) return undefined;
  const raw = m[1].trim().replace(/,\s*$/, '');
  if (!raw) return undefined;
  const hMatch = raw.match(/(\d+)\s*(?:hours?|hrs?|h)\b/i);
  const mMatch = raw.match(/(\d+)\s*(?:minutes?|mins?|m)\b/i);
  const sMatch = raw.match(/(\d+)\s*(?:seconds?|secs?|s)\b/i);
  const parts: string[] = [];
  if (hMatch) parts.push(`${hMatch[1]}h`);
  if (mMatch) parts.push(`${mMatch[1]}m`);
  if (sMatch && parts.length === 0) parts.push(`${sMatch[1]}s`);
  return parts.length > 0 ? parts.join(' ') : raw;
}

export function isDailyQuotaErrorText(text: string): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  const dailyPatterns = [
    'daily limit of tokens',
    'daily limit of requests',
    'out of free generations',
    'daily quota',
    'tokens per day',
    'requests per day',
    'daily token limit',
    'daily request limit',
    'daily limit for this model',
    'exceeded your daily',
    'reached your google ai pro limit',
    'reached your google ai ultra limit',
    'reached your google ai free limit',
  ];
  if (dailyPatterns.some((p) => lower.includes(p))) return true;
  if (/reached (?:your|the)\s+(?:[\w\s]{0,40}\s+)?daily\s+(?:(?:token|request)\s+)?limit/i.test(text)) {
    return true;
  }
  if (
    /quota exceeded|resource_exhausted/i.test(text) &&
    /(?:try again tomorrow|resets in \d+\s*(?:hours?|hrs?|h))/i.test(text)
  ) {
    return true;
  }
  return false;
}

export function isRateQuotaErrorText(text: string): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  return (
    lower.includes('resource_exhausted') ||
    lower.includes('quota exceeded') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests')
  );
}

const MODEL_RESOURCE_RE = /^(?:publishers\/google\/)?models\/([a-z0-9._-]+)$/i;
const KNOWN_MODEL_PREFIX_RE = /^(?:gemini|gemma|learnlm|imagen|veo)-[a-z0-9._-]+$/i;

function matchModelResourceString(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const m = val.trim().match(MODEL_RESOURCE_RE);
  if (!m) return null;
  const normalized = normalizeModel(m[1]);
  return normalized !== 'unknown' ? normalized : null;
}

function normalizeKnownModelString(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  const fromResource = matchModelResourceString(trimmed);
  if (fromResource) return fromResource;
  if (KNOWN_MODEL_PREFIX_RE.test(trimmed)) {
    const normalized = normalizeModel(trimmed);
    return normalized !== 'unknown' ? normalized : null;
  }
  return null;
}

const ANCHORED_ARRAY_MODEL_RE =
  /^\s*\[\s*(?:\[\s*)?"((?:publishers\/google\/)?models\/[a-z0-9._-]+)"/i;
const ANCHORED_OBJECT_MODEL_RE =
  /^\s*\{\s*"model(?:Version)?"\s*:\s*"([^"]+)"/i;
const LARGE_BASE64_QUOTED_RE = /"[A-Za-z0-9+/=_-]{4096,}"/g;
const LARGE_BODY_THRESHOLD = 256_000;

/**
 * Strips multi-kilobyte base64 media payloads from giant JSON request bodies so
 * MAIN->ISOLATED postMessage cloning and token/model parsing never stall on image uploads.
 */
export function stripLargeBase64Payloads(bodyText: string): string {
  if (!bodyText || bodyText.length <= LARGE_BODY_THRESHOLD) return bodyText;
  return bodyText.replace(LARGE_BASE64_QUOTED_RE, '""');
}

export function extractModelFromRequest(url: string, bodyText: string): string | null {
  const urlMatch = String(url).match(/\/models\/([a-z0-9._-]+)(?:[:/?]|$)/i);
  if (urlMatch) {
    const normalized = normalizeModel(urlMatch[1]);
    if (normalized !== 'unknown') return normalized;
  }

  if (bodyText && typeof bodyText === 'string') {
    // O(1) head check: handles standard Clients6 array & REST object payloads without JSON.parse
    const head = bodyText.length > 512 ? bodyText.slice(0, 512) : bodyText;
    const arrHead = head.match(ANCHORED_ARRAY_MODEL_RE);
    if (arrHead) {
      const normalized = matchModelResourceString(arrHead[1]);
      if (normalized) return normalized;
    }
    const objHead = head.match(ANCHORED_OBJECT_MODEL_RE);
    if (objHead) {
      const normalized = normalizeKnownModelString(objHead[1]);
      if (normalized) return normalized;
    }

    const safeBody = stripLargeBase64Payloads(bodyText);
    try {
      const parsed: unknown = JSON.parse(safeBody);
      if (Array.isArray(parsed)) {
        const direct0 = matchModelResourceString(parsed[0]);
        if (direct0) return direct0;
        if (Array.isArray(parsed[0])) {
          const nested0 = matchModelResourceString(parsed[0][0]);
          if (nested0) return nested0;
        }
        // Skip parsed[1] (prompt/conversation contents) to avoid false matches in user text.
        for (let i = 2; i < Math.min(parsed.length, 6); i++) {
          const itemMatch = matchModelResourceString(parsed[i]);
          if (itemMatch) return itemMatch;
          if (i === 3 && Array.isArray(parsed[3])) {
            const slotMatch = matchModelResourceString(parsed[3][2]);
            if (slotMatch) return slotMatch;
          }
        }
      } else if (parsed && typeof parsed === 'object') {
        const rec = parsed as Record<string, unknown>;
        if (typeof rec.model === 'string') {
          const normalized = normalizeModel(rec.model);
          if (normalized !== 'unknown') return normalized;
        }
        if (typeof rec.modelVersion === 'string') {
          const normalized = normalizeKnownModelString(rec.modelVersion);
          if (normalized) return normalized;
        }
      }
    } catch {
      const m = safeBody.match(
        /"(?:publishers\/google\/)?models\/((?:gemini|gemma|learnlm|imagen|veo)-[a-z0-9._-]+)"/i
      );
      if (m) {
        const normalized = normalizeModel(m[1]);
        if (normalized !== 'unknown') return normalized;
      }
    }
  }
  return null;
}

export function extractModelFromResponse(rawText: string): string | null {
  if (!rawText || typeof rawText !== 'string') return null;
  const roots = safeParseStreamingJson(rawText);

  const inspect = (node: unknown, depth: number): string | null => {
    if (depth > 4 || node == null || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 6)) {
        const found = inspect(item, depth + 1);
        if (found) return found;
      }
      return null;
    }
    const rec = node as Record<string, unknown>;
    if (typeof rec.modelVersion === 'string') {
      const fromVersion = normalizeKnownModelString(rec.modelVersion);
      if (fromVersion) return fromVersion;
    }
    if (typeof rec.model === 'string') {
      const fromModel = matchModelResourceString(rec.model);
      if (fromModel) return fromModel;
    }
    for (const v of Object.values(rec)) {
      const found = inspect(v, depth + 1);
      if (found) return found;
    }
    return null;
  };

  for (const r of roots) {
    const found = inspect(r, 0);
    if (found) return found;
  }
  return null;
}

export function estimateRequestInputTokens(bodyText: string): number {
  if (!bodyText || typeof bodyText !== 'string') return 0;
  const safeBody = stripLargeBase64Payloads(bodyText);
  try {
    const parsed: unknown = JSON.parse(safeBody);
    let charSum = 0;

    if (Array.isArray(parsed)) {
      const walkStrings = (node: unknown, depth = 0): void => {
        if (depth > 12 || node == null) return;
        if (typeof node === 'string') {
          if (
            node.length > 16 &&
            !node.startsWith('!wc') &&
            !/^[A-Za-z0-9+/=_-]{80,}$/.test(node)
          ) {
            charSum += node.length;
          } else if (
            node.length > 0 &&
            node.length <= 16 &&
            !['user', 'model', 'text/plain', 'function'].includes(node)
          ) {
            charSum += node.length;
          }
        } else if (Array.isArray(node)) {
          for (const el of node) walkStrings(el, depth + 1);
        }
      };
      if (parsed[1]) walkStrings(parsed[1]);
      for (let i = 4; i < Math.min(parsed.length, 9); i++) {
        if (Array.isArray(parsed[i])) walkStrings(parsed[i]);
      }
      return Math.ceil(charSum / 4);
    }

    if (parsed && typeof parsed === 'object') {
      const collectParts = (obj: unknown): void => {
        if (!obj) return;
        if (Array.isArray(obj)) {
          for (const x of obj) collectParts(x);
        } else if (typeof obj === 'object') {
          const rec = obj as Record<string, unknown>;
          if (typeof rec.text === 'string') charSum += rec.text.length;
          if (rec.parts) collectParts(rec.parts);
          if (rec.contents) collectParts(rec.contents);
          if (rec.systemInstruction) collectParts(rec.systemInstruction);
        }
      };
      collectParts(parsed);
      return Math.ceil(charSum / 4);
    }
  } catch {
    return Math.ceil(safeBody.length / 6);
  }
  return 0;
}

export function safeParseStreamingJson(rawText: string): unknown[] {
  if (!rawText || typeof rawText !== 'string') return [];
  let clean = rawText.trim();
  if (clean.startsWith(")]}'")) clean = clean.slice(4).trim();
  if (!clean) return [];

  try {
    return [JSON.parse(clean)];
  } catch {
    const results: unknown[] = [];
    if (clean.includes('data:')) {
      for (const line of clean.split('\n')) {
        const trimmed = line.trim();
        if (trimmed.startsWith('data:')) {
          try {
            results.push(JSON.parse(trimmed.slice(5).trim()));
          } catch {}
        }
      }
      if (results.length) return results;
    }

    // Extract balanced top-level [...] or {...} blocks
    let depth = 0;
    let inStr = false;
    let esc = false;
    let start = -1;
    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
        continue;
      }
      if (ch === '[' || ch === '{') {
        if (depth === 0) start = i;
        depth++;
      } else if (ch === ']' || ch === '}') {
        depth--;
        if (depth === 0 && start >= 0) {
          try {
            results.push(JSON.parse(clean.slice(start, i + 1)));
          } catch {}
          start = -1;
        }
      }
    }
    return results;
  }
}

export function extractUsageAndContentFromResponse(rawText: string): ParsedGenerateResponse {
  const out: ParsedGenerateResponse = {
    inTok: null,
    outTok: null,
    thinkTok: null,
    source: null,
    safetyBlocked: false,
    dailyLimitHit: false,
    rateLimitHit: false,
    errorMessage: '',
    estOutChars: 0,
    estThinkChars: 0,
  };

  if (!rawText || typeof rawText !== 'string') return out;
  const lower = rawText.toLowerCase();

  if (
    lower.includes('"finishreason":"safety"') ||
    lower.includes('"blockreason":"safety"') ||
    lower.includes('prohibited_content')
  ) {
    out.safetyBlocked = true;
  }

  const roots = safeParseStreamingJson(rawText);
  let bestUsage: { inTok: number; outTok: number; thinkTok: number } | null = null;
  let bestTier = -1;
  let bestTotal = -1;

  const considerUsage = (
    inTok: number,
    outTok: number,
    thinkTok: number,
    tot: number,
    tier: number
  ): void => {
    if (tot <= 0 || inTok < 0 || outTok < 0 || thinkTok < 0) return;
    if (tier > bestTier || (tier === bestTier && tot >= bestTotal)) {
      bestUsage = { inTok, outTok, thinkTok };
      bestTier = tier;
      bestTotal = tot;
    }
  };

  const inspectUsageTuple = (node: unknown[]): boolean => {
    if (node.length < 3 || node.length > 20) return false;
    const p = node[0];
    const c = node[1];
    const tot = node[2];
    if (
      typeof p !== 'number' ||
      !Number.isInteger(p) ||
      p <= 0 ||
      p >= 20_000_000 ||
      !(
        c === null ||
        c === undefined ||
        (typeof c === 'number' && Number.isInteger(c) && c >= 0 && c < 2_000_000)
      ) ||
      typeof tot !== 'number' ||
      !Number.isInteger(tot) ||
      tot < p ||
      tot >= 22_000_000
    ) {
      return false;
    }

    const cVal = c || 0;
    const hasModalityBreakdown = node.some(
      (el) =>
        Array.isArray(el) &&
        el.some(
          (sub) => Array.isArray(sub) && sub.length >= 2 && typeof sub[0] === 'number' && sub[1] === p
        )
    );
    const toolUseVal =
      typeof node[7] === 'number' &&
      Number.isInteger(node[7]) &&
      node[7] > 0 &&
      node[7] < 20_000_000
        ? node[7]
        : 0;
    const thoughtsSlotVal =
      typeof node[9] === 'number' &&
      Number.isInteger(node[9]) &&
      node[9] >= 0 &&
      node[9] < 2_000_000
        ? node[9]
        : null;

    let matched = false;
    let inVal = p;
    let thinkVal = 0;

    if (thoughtsSlotVal !== null && p + cVal + thoughtsSlotVal + toolUseVal === tot) {
      matched = true;
      inVal = p + toolUseVal;
      thinkVal = thoughtsSlotVal;
    } else if (p + cVal + toolUseVal === tot && (hasModalityBreakdown || tot >= 4)) {
      matched = true;
      inVal = p + toolUseVal;
      thinkVal = 0;
    } else {
      const diff = tot - p - cVal - toolUseVal;
      if (diff > 0) {
        for (let i = 3; i < node.length; i++) {
          if (typeof node[i] === 'number' && Number.isInteger(node[i]) && node[i] === diff) {
            matched = true;
            inVal = p + toolUseVal;
            thinkVal = diff;
            break;
          }
        }
        if (!matched && hasModalityBreakdown) {
          matched = true;
          inVal = p + toolUseVal;
          thinkVal = thoughtsSlotVal !== null ? thoughtsSlotVal : diff;
        }
      }
    }

    if (matched) {
      considerUsage(inVal, cVal, thinkVal, tot, hasModalityBreakdown ? 2 : 1);
    }
    return matched;
  };

  const inspectNode = (node: unknown, depth = 0): void => {
    if (depth > 18 || node == null) return;

    if (!Array.isArray(node) && typeof node === 'object') {
      const rec = node as Record<string, unknown>;
      if (rec.usageMetadata && typeof rec.usageMetadata === 'object') {
        const u = rec.usageMetadata as Record<string, unknown>;
        const p = Number(u.promptTokenCount || 0);
        const toolUse = Number(u.toolUsePromptTokenCount || 0);
        const c = Number(u.candidatesTokenCount || 0);
        const th = Number(u.thoughtsTokenCount || 0);
        const tot = Number(u.totalTokenCount || 0) || p + toolUse + c + th;
        const inferredTh = th > 0 ? th : Math.max(0, tot - p - toolUse - c);
        if (p > 0 || tot > 0) {
          considerUsage(p + toolUse, c, inferredTh, tot, 3);
        }
      }
      if (rec.finishReason === 'SAFETY' || rec.blockReason === 'SAFETY') {
        out.safetyBlocked = true;
      }
      if (typeof rec.text === 'string') {
        if (rec.thought) out.estThinkChars += rec.text.length;
        else out.estOutChars += rec.text.length;
      }
      if (rec.error && typeof rec.error === 'object') {
        const errRec = rec.error as { code?: unknown; status?: unknown; message?: unknown };
        if (typeof errRec.message === 'string' && errRec.message) {
          out.errorMessage = errRec.message;
          if (isDailyQuotaErrorText(errRec.message)) {
            out.dailyLimitHit = true;
            out.rateLimitHit = true;
          } else if (isRateQuotaErrorText(errRec.message)) {
            out.rateLimitHit = true;
          }
        }
        const errCode = Number(errRec.code);
        const errStatus = typeof errRec.status === 'string' ? errRec.status.toUpperCase() : '';
        if (errCode === 429 || errCode === 8 || errStatus === 'RESOURCE_EXHAUSTED') {
          out.rateLimitHit = true;
          if (isDailyQuotaErrorText(out.errorMessage)) {
            out.dailyLimitHit = true;
          }
        }
      }
      if (
        (rec.code === 8 || rec.code === 429 || rec.status === 'RESOURCE_EXHAUSTED') &&
        (typeof rec.message === 'string' || rec.status === 'RESOURCE_EXHAUSTED')
      ) {
        out.rateLimitHit = true;
        if (typeof rec.message === 'string' && rec.message) {
          out.errorMessage = rec.message;
          if (isDailyQuotaErrorText(rec.message)) {
            out.dailyLimitHit = true;
          }
        }
      }
      for (const v of Object.values(rec)) inspectNode(v, depth + 1);
      return;
    }

    if (Array.isArray(node)) {
      inspectUsageTuple(node);

      // Clients6 / gRPC-JSON error tuple: [8, "Quota exceeded: ..."] (gRPC code 8 = RESOURCE_EXHAUSTED)
      if (
        node.length >= 2 &&
        (node[0] === 8 || node[0] === 429) &&
        typeof node[1] === 'string' &&
        node[1].length > 0 &&
        (isRateQuotaErrorText(node[1]) ||
          isDailyQuotaErrorText(node[1]) ||
          /failed to generate|quota|limit/i.test(node[1]))
      ) {
        out.rateLimitHit = true;
        out.errorMessage = node[1];
        if (isDailyQuotaErrorText(node[1])) {
          out.dailyLimitHit = true;
        }
      }

      if (
        node.length >= 2 &&
        node[0] === null &&
        typeof node[1] === 'string' &&
        node[1].length > 0
      ) {
        const isThoughtPart = node
          .slice(2)
          .some((v) => v === true || (v === 1 && node.length >= 10));
        if (!node[1].startsWith('models/') && !node[1].startsWith('text/')) {
          if (isThoughtPart) out.estThinkChars += node[1].length;
          else out.estOutChars += node[1].length;
        }
      }

      for (const item of node) inspectNode(item, depth + 1);
    }
  };

  for (const r of roots) inspectNode(r, 0);

  if (bestUsage) {
    const found = bestUsage as { inTok: number; outTok: number; thinkTok: number };
    out.inTok = found.inTok;
    out.outTok = found.outTok;
    out.thinkTok = found.thinkTok;
    out.source = 'usage_metadata';
  }

  const hasRealOutput = (out.outTok !== null && out.outTok > 0) || out.estOutChars > 0;
  if (!hasRealOutput) {
    if (isDailyQuotaErrorText(rawText)) {
      out.dailyLimitHit = true;
      out.rateLimitHit = true;
    } else if (isRateQuotaErrorText(rawText)) {
      out.rateLimitHit = true;
    }
    if (!out.resetText) {
      out.resetText = extractResetCountdownFromText(rawText);
    }
  }

  if (out.errorMessage && !out.resetText) {
    out.resetText = extractResetCountdownFromText(out.errorMessage);
  }

  return out;
}

export function parseCountTokensResponse(rawText: string): number | null {
  if (!rawText) return null;
  try {
    const parsed = safeParseStreamingJson(rawText);
    for (const root of parsed) {
      if (
        root &&
        typeof root === 'object' &&
        !Array.isArray(root) &&
        typeof (root as { totalTokens?: unknown }).totalTokens === 'number'
      ) {
        return (root as { totalTokens: number }).totalTokens;
      }
      if (Array.isArray(root)) {
        if (typeof root[0] === 'number' && Number.isInteger(root[0]) && root[0] > 0) {
          return root[0];
        }
        if (typeof root[0] === 'string') {
          try {
            const dec: unknown = JSON.parse(atob(root[0]));
            if (Array.isArray(dec) && typeof dec[0] === 'number') return dec[0];
          } catch {}
        }
      }
    }
  } catch {}
  return null;
}

export interface ParsedDriveLastTurn {
  inTok: number;
  outTok: number;
  thinkTok: number;
}

export function extractLastTurnFromDriveSaveBody(bodyText: string): ParsedDriveLastTurn | null {
  if (!bodyText || typeof bodyText !== 'string' || !bodyText.includes('chunkedPrompt')) {
    return null;
  }
  try {
    const startIdx = bodyText.indexOf('{"');
    if (startIdx < 0) return null;
    const jsonPart = bodyText.slice(startIdx);
    const endIdx = jsonPart.lastIndexOf('}');
    if (endIdx < 0) return null;
    const data = JSON.parse(jsonPart.slice(0, endIdx + 1)) as {
      systemInstruction?: { text?: string; parts?: Array<{ text?: string }> };
      chunkedPrompt?: {
        chunks?: Array<{
          role?: string;
          text?: string;
          parts?: Array<{ text?: string }>;
          tokenCount?: number;
          isThought?: boolean;
          errorMessage?: string;
        }>;
      };
    };

    const chunks = data?.chunkedPrompt?.chunks;
    if (!Array.isArray(chunks) || chunks.length === 0) return null;

    const sysText =
      data.systemInstruction?.text ||
      (Array.isArray(data.systemInstruction?.parts)
        ? data.systemInstruction.parts.map((p) => p?.text || '').join('')
        : '');

    let runningCtx = Math.floor(sysText.length / 4);
    let lastTurnIn = 0;
    let lastTurnOut = 0;
    let lastTurnThink = 0;
    let pendingUser = false;

    for (const ch of chunks) {
      const toks =
        ch.tokenCount != null
          ? Number(ch.tokenCount)
          : Math.floor(
              ((ch.text || '') +
                (Array.isArray(ch.parts) ? ch.parts.map((p) => p?.text || '').join('') : ''))
                .length / 4
            );
      if (ch.role === 'user') {
        runningCtx += toks;
        pendingUser = true;
      } else if (ch.role === 'model') {
        if (ch.errorMessage) {
          pendingUser = false;
          continue;
        }
        if (pendingUser) {
          lastTurnIn = runningCtx;
          lastTurnOut = 0;
          lastTurnThink = 0;
          pendingUser = false;
        }
        if (ch.isThought) lastTurnThink += toks;
        else {
          lastTurnOut += toks;
          runningCtx += toks;
        }
      }
    }

    if (lastTurnIn > 0) {
      return { inTok: lastTurnIn, outTok: lastTurnOut, thinkTok: lastTurnThink };
    }
  } catch {}
  return null;
}

export function parseDrivePromptJson(
  fileName: string,
  rawText: string,
  fallbackMtimeMs: number,
  timezoneMode: TimezoneMode
): TurnRecord[] {
  let data: {
    runSettings?: { model?: string };
    systemInstruction?: { text?: string; parts?: Array<{ text?: string }> };
    chunkedPrompt?: {
      chunks?: Array<{
        role?: string;
        text?: string;
        parts?: Array<{ text?: string }>;
        tokenCount?: number;
        isThought?: boolean;
        errorMessage?: string;
        createTime?: string;
      }>;
    };
  };
  try {
    data = JSON.parse(rawText);
  } catch {
    return [];
  }
  const chunks = data?.chunkedPrompt?.chunks;
  if (!Array.isArray(chunks) || chunks.length === 0) return [];

  const model = normalizeModel(data?.runSettings?.model || 'unknown');
  const sysInst = data?.systemInstruction || {};
  const sysText =
    sysInst.text ||
    (Array.isArray(sysInst.parts) ? sysInst.parts.map((p) => p?.text || '').join('') : '');
  let runningCtx = Math.floor(sysText.length / 4);
  let pendingUser = false;

  const imported: TurnRecord[] = [];
  let currentTurn: TurnRecord | null = null;

  const chunkToks = (ch: NonNullable<NonNullable<typeof data.chunkedPrompt>['chunks']>[number]) => {
    if (ch.tokenCount != null) return Number(ch.tokenCount);
    const t =
      ch.text ||
      (Array.isArray(ch.parts) ? ch.parts.map((p) => p?.text || '').join('') : '');
    return Math.floor(t.length / 4);
  };

  chunks.forEach((ch, idx) => {
    const role = ch.role;
    const toks = chunkToks(ch);
    const tsMs = ch.createTime ? Date.parse(ch.createTime) : fallbackMtimeMs || Date.now();
    const validTs = Number.isFinite(tsMs) ? tsMs : Date.now();
    const pst = getPacificParts(validTs, timezoneMode);

    if (role === 'user') {
      runningCtx += toks;
      pendingUser = true;
      currentTurn = null;
    } else if (role === 'model') {
      if (ch.errorMessage) {
        pendingUser = false;
        currentTurn = null;
        return;
      }
      const isThought = Boolean(ch.isThought);
      if (pendingUser || !currentTurn) {
        const turnIn = pendingUser ? runningCtx : 0;
        pendingUser = false;
        currentTurn = {
          id: `drive:${fileName}:${idx}`,
          ts: validTs,
          pstDay: pst.dayStr,
          isWeekend: pst.isWeekend,
          model,
          chatId: `drive:${fileName}`,
          chatTitle: fileName,
          inTok: turnIn,
          outTok: 0,
          thinkTok: 0,
          status: 'ok',
          source: 'drive_import',
          note: 'Imported Drive JSON',
        };
        imported.push(currentTurn);
      }
      if (isThought) currentTurn.thinkTok += toks;
      else {
        currentTurn.outTok += toks;
        runningCtx += toks;
      }
    }
  });

  return imported;
}
