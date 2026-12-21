export const RESPONSE_JUNK_SELECTORS = [
  'ms-thought-chunk',
  '[class*="thought"]',
  'mat-expansion-panel',
  'ms-grounding-sources',
  'ms-search-entry-point',
  '[class*="grounding"]',
  '[class*="citation"]',
  '[class*="source-chip"]',
  '[class*="turn-footer"]',
  '[class*="actions-container"]',
  '[class*="turn-options"]',
  '[class*="turn-actions"]',
  '[class*="role-label"]',
  '.author-label',
  '[class*="turn-header"]',
  '[class*="turn-metadata"]',
  '[class*="timestamp"]',
  'time',
  '[class*="model-response-time"]',
  '[class*="elapsed"]',
  '[class*="code-block-header"]',
  '[class*="code-header"]',
  '.code-block-decoration',
  'ms-code-block header',
  'ms-code-block [class*="toolbar"]',
  'ms-code-block [class*="actions"]',
  'ms-code-block [class*="header"]',
  '.copy-button',
  '.download-button',
  'button',
  'mat-icon',
  '.material-symbols-outlined',
  '.material-symbols-rounded',
  '.material-icons',
  'sup',
  'svg',
  'style',
  'script',
] as const;

const OUTER_WRAPPER_LANGS = new Set([
  '',
  'markdown',
  'md',
  'text',
  'txt',
  'plain',
  'plaintext',
]);

const CHROME_LINE_PATTERNS: RegExp[] = [
  /^(?:model|assistant|thought|thoughts|thinking)$/i,
  /^(?:text|copy|content_copy|download|thumb_up|thumb_down|more_vert|more_horiz|expand_less|expand_more|check|edit|refresh|delete|close_fullscreen|open_in_full)$/i,
  /^(?:thought for\s+[\d.]+\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes))$/i,
  /^\d+(?:\.\d+)?\s*(?:s|sec|secs|seconds)$/i,
  /^\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?$/i,
];

function isChromeLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  return CHROME_LINE_PATTERNS.some((re) => re.test(trimmed));
}

export function stripLeadingTrailingChromeLines(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let start = 0;
  let end = lines.length - 1;

  while (start <= end && isChromeLine(lines[start])) start++;
  while (end >= start && isChromeLine(lines[end])) end--;

  if (start > end) return '';
  return lines.slice(start, end + 1).join('\n').trim();
}

export function unwrapSingleFencedBlock(raw: string): string {
  const trimmed = raw.replace(/\r\n/g, '\n').trim();
  if (!trimmed) return '';

  const lines = trimmed.split('\n');
  if (lines.length < 2) return trimmed;

  const openMatch = lines[0].match(/^(`{3,}|~{3,})[ \t]*([^\r\n]*)$/);
  if (!openMatch) return trimmed;

  const fenceChar = openMatch[1][0];
  const openLen = openMatch[1].length;
  const infoToken = openMatch[2].trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!OUTER_WRAPPER_LANGS.has(infoToken)) return trimmed;

  let depth = 1;
  let closeIdx = -1;

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const fenceLineMatch = line.match(
      fenceChar === '`'
        ? /^(`{3,})[ \t]*([^\r\n]*)$/
        : /^(~{3,})[ \t]*([^\r\n]*)$/
    );
    if (!fenceLineMatch) continue;

    const len = fenceLineMatch[1].length;
    const trailing = fenceLineMatch[2].trim();

    if (trailing.length > 0) {
      // Nested opening fence (e.g. ```ts inside an outer ```markdown block)
      depth++;
      continue;
    }

    if (depth > 1 && len < openLen) {
      // Closes a nested shorter fence
      depth--;
      continue;
    }

    if (depth > 1 && len >= openLen) {
      // Closes a nested same-length fence
      depth--;
      continue;
    }

    if (len >= openLen) {
      depth--;
      if (depth === 0) {
        closeIdx = i;
        break;
      }
    }
  }

  // Must close at the very end (ignoring trailing blank lines)
  if (closeIdx === -1) return trimmed;
  for (let i = closeIdx + 1; i < lines.length; i++) {
    if (lines[i].trim().length > 0) {
      return trimmed;
    }
  }

  return lines.slice(1, closeIdx).join('\n').trim();
}

function longestFenceRun(content: string, ch: '`' | '~'): number {
  const re = ch === '`' ? /`+/g : /~+/g;
  let max = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (m[0].length > max) max = m[0].length;
  }
  return max;
}

function detectCodeBlockLang(container: Element): string {
  const codeEl = container.querySelector('code');
  const codeCls = typeof codeEl?.className === 'string' ? codeEl.className : '';
  const langMatch = codeCls.match(/(?:^|\s)(?:language|lang)-([a-z0-9_+-]+)/i);
  if (langMatch) return langMatch[1].toLowerCase();

  const dataLang = container.getAttribute('data-language') || codeEl?.getAttribute('data-language');
  if (dataLang) return dataLang.trim().toLowerCase();

  return '';
}

function formatCodeBlock(container: Element): string {
  const pre = container.tagName === 'PRE' ? container : container.querySelector('pre');
  const codeEl = pre?.querySelector('code') ?? container.querySelector('code');
  const raw = (codeEl?.textContent ?? pre?.textContent ?? '').replace(/\r\n/g, '\n');
  const body = raw.replace(/\n+$/, '');
  const lang = detectCodeBlockLang(container);
  const fenceLen = Math.max(3, longestFenceRun(body, '`') + 1);
  const fence = '`'.repeat(fenceLen);
  return `\n\n${fence}${lang}\n${body}\n${fence}\n\n`;
}

function serializeInline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.textContent || '').replace(/[ \t\r\n]+/g, ' ');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node as Element;
  const tag = el.tagName;

  if (tag === 'BR') return '\n';
  if (tag === 'CODE') {
    const txt = el.textContent || '';
    if (!txt) return '';
    const ticks = '`'.repeat(Math.max(1, longestFenceRun(txt, '`') + 1));
    return `${ticks}${txt}${ticks}`;
  }

  let inner = '';
  for (const child of Array.from(el.childNodes)) {
    inner += serializeInline(child);
  }

  if (tag === 'STRONG' || tag === 'B') return inner.trim() ? `**${inner.trim()}**` : inner;
  if (tag === 'EM' || tag === 'I') return inner.trim() ? `*${inner.trim()}*` : inner;
  if (tag === 'A') {
    const href = el.getAttribute('href') || '';
    const label = inner.trim();
    if (href && label && label !== href && !href.startsWith('javascript:')) {
      return `[${label}](${href})`;
    }
    return inner;
  }
  return inner;
}

function serializeList(listEl: Element, ordered: boolean, depth: number): string {
  const indent = '  '.repeat(depth);
  let out = '';
  let idx = 1;

  for (const child of Array.from(listEl.children)) {
    if (child.tagName !== 'LI') continue;
    const prefix = ordered ? `${idx}. ` : '- ';
    idx++;

    const textParts: string[] = [];
    const nestedLists: string[] = [];
    for (const liChild of Array.from(child.childNodes)) {
      if (liChild.nodeType === Node.ELEMENT_NODE) {
        const tag = (liChild as Element).tagName;
        if (tag === 'UL') {
          nestedLists.push(serializeList(liChild as Element, false, depth + 1));
          continue;
        }
        if (tag === 'OL') {
          nestedLists.push(serializeList(liChild as Element, true, depth + 1));
          continue;
        }
        if (tag === 'MS-CODE-BLOCK' || tag === 'PRE') {
          nestedLists.push(formatCodeBlock(liChild as Element));
          continue;
        }
      }
      textParts.push(serializeInline(liChild));
    }

    const lineText = textParts.join('').replace(/[ \t]+/g, ' ').trim();
    out += `${indent}${prefix}${lineText}\n`;
    for (const nested of nestedLists) {
      out += nested;
    }
  }
  return depth === 0 ? `\n${out}\n` : out;
}

function serializeTable(tableEl: Element): string {
  const rows = Array.from(tableEl.querySelectorAll('tr'));
  if (rows.length === 0) return '';
  const lines: string[] = [];
  rows.forEach((row, rIdx) => {
    const cells = Array.from(row.querySelectorAll('th, td')).map((c) =>
      serializeInline(c).replace(/\|/g, '\\|').trim()
    );
    if (cells.length === 0) return;
    lines.push(`| ${cells.join(' | ')} |`);
    if (rIdx === 0 && row.querySelector('th')) {
      lines.push(`| ${cells.map(() => '---').join(' | ')} |`);
    }
  });
  return `\n\n${lines.join('\n')}\n\n`;
}

function serializeBlock(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.textContent || '').replace(/\r\n/g, '\n');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node as Element;
  const tag = el.tagName;

  if (tag === 'MS-CODE-BLOCK') {
    const pre = el.querySelector('pre');
    if (pre) return formatCodeBlock(el);
    return Array.from(el.childNodes).map(serializeBlock).join('');
  }
  if (tag === 'PRE') {
    return formatCodeBlock(el);
  }
  if (/^H[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    const text = serializeInline(el).trim();
    return text ? `\n\n${'#'.repeat(level)} ${text}\n\n` : '';
  }
  if (tag === 'UL') return serializeList(el, false, 0);
  if (tag === 'OL') return serializeList(el, true, 0);
  if (tag === 'TABLE') return serializeTable(el);
  if (tag === 'BLOCKQUOTE') {
    const inner = Array.from(el.childNodes).map(serializeBlock).join('').trim();
    if (!inner) return '';
    return `\n\n${inner
      .split('\n')
      .map((l) => `> ${l}`)
      .join('\n')}\n\n`;
  }
  if (tag === 'HR') return '\n\n---\n\n';
  if (tag === 'BR') return '\n';
  if (tag === 'P') {
    const text = serializeInline(el).trim();
    return text ? `\n\n${text}\n\n` : '';
  }
  if (tag === 'STRONG' || tag === 'B' || tag === 'EM' || tag === 'I' || tag === 'CODE' || tag === 'A') {
    return serializeInline(el);
  }

  // Generic container (div, section, article, span, etc.)
  const hasBlockChild = Array.from(el.children).some((c) =>
    /^(DIV|P|PRE|MS-CODE-BLOCK|UL|OL|TABLE|BLOCKQUOTE|H[1-6]|SECTION|ARTICLE|HR)$/.test(c.tagName)
  );
  if (hasBlockChild) {
    return `${Array.from(el.childNodes).map(serializeBlock).join('')}\n`;
  }
  const text = serializeInline(el).trim();
  return text ? `${text}\n` : '';
}

function parseStreamingJsonPayload(rawText: string): unknown[] {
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
      if (results.length > 0) return results;
    }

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

export function extractMarkdownFromRpcPayload(rawText: string): string {
  if (!rawText || typeof rawText !== 'string') return '';
  const roots = parseStreamingJsonPayload(rawText);
  if (roots.length === 0) return '';

  // 1. Prefer structured REST JSON candidates[].content.parts[]
  const restChunks: string[] = [];
  let sawCandidates = false;

  const walkRest = (node: unknown, depth = 0): void => {
    if (depth > 16 || node == null) return;
    if (Array.isArray(node)) {
      for (const item of node) walkRest(item, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;
    const rec = node as Record<string, unknown>;
    if (Array.isArray(rec.candidates)) {
      sawCandidates = true;
      for (const cand of rec.candidates) {
        if (!cand || typeof cand !== 'object') continue;
        const content = (cand as { content?: { parts?: unknown[] } }).content;
        if (!content || !Array.isArray(content.parts)) continue;
        for (const part of content.parts) {
          if (!part || typeof part !== 'object') continue;
          const p = part as { text?: unknown; thought?: unknown };
          if (p.thought === true) continue;
          if (typeof p.text === 'string' && p.text.length > 0) {
            restChunks.push(p.text);
          }
        }
      }
      return;
    }
    for (const v of Object.values(rec)) walkRest(v, depth + 1);
  };

  for (const r of roots) walkRest(r);
  if (sawCandidates && restChunks.length > 0) {
    return unwrapSingleFencedBlock(restChunks.join(''));
  }

  // 2. Fallback: AI Studio clients6 protobuf-array streaming format ([null, "text", ...])
  const protoChunks: string[] = [];
  const walkProto = (node: unknown, depth = 0): void => {
    if (depth > 18 || node == null) return;
    if (!Array.isArray(node)) return;

    if (
      node.length >= 2 &&
      node[0] === null &&
      typeof node[1] === 'string' &&
      node[1].length > 0
    ) {
      const isThoughtPart = node
        .slice(2)
        .some((v) => v === true || (v === 1 && node.length >= 10));
      const val = node[1];
      if (!isThoughtPart && !val.startsWith('models/') && !val.startsWith('text/')) {
        protoChunks.push(val);
      }
      return;
    }

    for (const item of node) walkProto(item, depth + 1);
  };

  for (const r of roots) walkProto(r);
  if (protoChunks.length === 0) return '';
  return unwrapSingleFencedBlock(protoChunks.join(''));
}

export function extractResponseMarkdown(turnEl: Element | null): string {
  if (!turnEl) return '';
  const clone = turnEl.cloneNode(true) as Element;

  // Strip thought chunks, headers, footers, buttons, icons, timestamps, citations
  clone.querySelectorAll(RESPONSE_JUNK_SELECTORS.join(',')).forEach((el) => el.remove());

  const serialized = Array.from(clone.childNodes).map(serializeBlock).join('');
  const collapsed = serialized.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const scrubbed = stripLeadingTrailingChromeLines(collapsed);
  return unwrapSingleFencedBlock(scrubbed);
}
