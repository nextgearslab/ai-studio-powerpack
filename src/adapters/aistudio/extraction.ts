import type { ReadableTurnTextOptions, ReadableTurnTextResult } from './types';

const EXPLICIT_JUNK_SELECTORS = [
  '[data-aispp-turn-action]',
  '[data-aispp-turn-fallback-bar]',
  '#aispp-shadow-host',
  '[data-aispp-root="1"]',
  'ms-chat-turn-options',
  'ms-thought-chunk',
  '[class*="thought-chunk"]',
  '[class*="thought-container"]',
  '[class*="thought-panel"]',
  '[data-test-id*="thought" i]',
  'ms-grounding-sources',
  'ms-search-entry-point',
  'ms-search-suggestions',
  'ms-grounding-attributions',
  'ms-web-search-results',
  'ms-source-chips',
  'ms-grounding-chunk',
  '[class*="grounding-source"]',
  '[class*="grounding-attribution"]',
  '[class*="grounding-chip"]',
  '[class*="grounding-carousel"]',
  '[class*="grounding-card"]',
  '[class*="search-entry-point"]',
  '[class*="search-suggestion"]',
  '[class*="search-chip"]',
  '[class*="source-chip"]',
  '[class*="sources-container"]',
  '[class*="sources-list"]',
  '[class*="web-search-queries"]',
  '[class*="citation-chip"]',
  '[class*="citation-pill"]',
  '[class*="citation-badge"]',
  '[class*="citation-number"]',
  '[class*="citation-link"]',
  '[class*="citation-list"]',
  '[class*="citation-source"]',
  '.author-label',
  'time',
  '.code-block-decoration',
  'ms-code-block header',
  'ms-code-block mat-expansion-panel-header',
  'ms-code-block [class*="toolbar"]',
  'ms-code-block [class*="actions"]',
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

const AMBIENT_CHROME_SELECTORS = [
  '[class*="turn-footer"]',
  '[class*="model-turn-footer"]',
  '[class*="actions-container"]',
  '[class*="turn-options"]',
  '[class*="turn-actions"]',
  '[class*="role-label"]',
  '[class*="turn-header"]',
  '[class*="turn-metadata"]',
  '[class*="turn-badge"]',
  '[class*="model-badge"]',
  '[class*="status-badge"]',
  '[class*="turn-timestamp"]',
  '[class*="timestamp"]',
  '[class*="model-response-time"]',
  '[class*="elapsed"]',
  '[class*="code-block-header"]',
  '[class*="code-header"]',
] as const;

export const RESPONSE_JUNK_SELECTORS = [
  ...EXPLICIT_JUNK_SELECTORS,
  ...AMBIENT_CHROME_SELECTORS,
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

const DURATION_UNIT_PATTERN =
  '\\d+(?:\\.\\d+)?\\s*(?:h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|seconds)';
const COMPOUND_DURATION_PATTERN = `${DURATION_UNIT_PATTERN}(?:\\s+${DURATION_UNIT_PATTERN})*`;

const TIMESTAMP_DURATION_RE = new RegExp(
  `^\\d{1,2}:\\d{2}(?::\\d{2})?\\s*(?:am|pm)?(?:[\\s·•\\-–—|]+${COMPOUND_DURATION_PATTERN})?$`,
  'i'
);

const CHROME_LINE_PATTERNS: RegExp[] = [
  /^(?:model|assistant|thought|thoughts|thinking)$/i,
  /^(?:<>\s*)?(?:markdown|md|text|txt|plain|code)$/i,
  /^(?:copy|content_copy|download|thumb_up|thumb_down|more_vert|more_horiz|expand_less|expand_more|check|edit|refresh|delete|close_fullscreen|open_in_full|code_blocks?)$/i,
  /^(?:sources|google search suggestions|search suggestions|learn more)$/i,
  new RegExp(`^(?:thought for\\s+${COMPOUND_DURATION_PATTERN})$`, 'i'),
  new RegExp(`^${COMPOUND_DURATION_PATTERN}$`, 'i'),
  TIMESTAMP_DURATION_RE,
];

function isChromeLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  return CHROME_LINE_PATTERNS.some((re) => re.test(trimmed));
}

export function isTimestampOrChromeOnly(text: string): boolean {
  const lines = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return true;
  return lines.every((line) => isChromeLine(line));
}

function getHeaderLabelText(el: Element): string {
  const clone = el.cloneNode(true) as Element;
  clone.querySelectorAll('mat-icon, svg, button, .material-symbols-outlined, .material-symbols-rounded, .material-icons').forEach((n) => n.remove());
  return (clone.textContent || '').replace(/\s+/g, ' ').trim();
}

function isThoughtExpansionPanel(panel: Element): boolean {
  if (panel.closest('ms-code-block')) return false;
  const header = panel.querySelector('mat-expansion-panel-header, [class*="panel-header"], summary');
  if (header) {
    const label = getHeaderLabelText(header);
    if (/^(?:thoughts?|thinking|thought for\b)/i.test(label)) {
      return true;
    }
  }
  if (panel.querySelector('ms-thought-chunk, [class*="thought-chunk"], [class*="thought-container"], [class*="thought-panel"]')) {
    return !panel.querySelector('ms-code-block');
  }
  const cls = typeof panel.className === 'string' ? panel.className : '';
  return /\bthought/i.test(cls) && !panel.querySelector('ms-code-block');
}

const PROSE_OR_CODE_DESCENDANT_SELECTOR =
  'p, ul, ol, h1, h2, h3, h4, h5, h6, table, blockquote, ms-text-chunk, ms-cmark-node, ms-prompt-chunk, ms-code-block, pre';

const PROSE_ONLY_DESCENDANT_SELECTOR =
  'p, ul, ol, h1, h2, h3, h4, h5, h6, table, blockquote, ms-text-chunk, ms-cmark-node, ms-prompt-chunk';

function containsSubstantiveProseOrCode(el: Element): boolean {
  return Boolean(el.querySelector(PROSE_OR_CODE_DESCENDANT_SELECTOR));
}

function hasNonCodeProse(el: Element): boolean {
  const proseNodes = Array.from(el.querySelectorAll(PROSE_ONLY_DESCENDANT_SELECTOR));
  return proseNodes.some((node) => !node.closest('pre, ms-code-block'));
}

function isDomainOrCitationChipText(text: string): boolean {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (!trimmed) return true;
  if (/^(?:\[\d+(?:\s*[,–—-]\s*\d+)*\]|\d+)+$/.test(trimmed)) return true;
  if (/^(?:[a-z0-9-]+\.)+[a-z]{2,12}$/i.test(trimmed)) return true;
  if (/^(?:sources?|google search suggestions?|search suggestions?|learn more|web results?)$/i.test(trimmed)) {
    return true;
  }
  return false;
}

function isGroundingOrCitationChromeNode(el: Element): boolean {
  if (containsSubstantiveProseOrCode(el)) return false;

  const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
  if (isDomainOrCitationChipText(text)) return true;

  // Container whose non-empty leaf elements are exclusively links/source chips/domain badges
  const links = Array.from(el.querySelectorAll('a'));
  if (links.length > 0) {
    const clone = el.cloneNode(true) as Element;
    clone.querySelectorAll('a, button, mat-icon, svg, img').forEach((n) => n.remove());
    const leftover = (clone.textContent || '').replace(/[\s·•|,/:;-]+/g, ' ').trim();
    if (!leftover || /^(?:sources?|google search suggestions?|search suggestions?|learn more)$/i.test(leftover)) {
      const allLinksLookLikeSources = links.every((a) => {
        const href = (a.getAttribute('href') || '').toLowerCase();
        const label = (a.textContent || '').trim();
        return (
          href.includes('google.com/search') ||
          href.includes('vertexaisearch.cloud.google.com') ||
          isDomainOrCitationChipText(label) ||
          a.matches('[class*="chip"], [class*="pill"], [class*="source"], [class*="grounding"], [class*="citation"]')
        );
      });
      if (allLinksLookLikeSources) return true;
    }
  }

  return false;
}

function isCodeBlockContainer(el: Element): boolean {
  if (el.tagName === 'MS-CODE-BLOCK' || el.tagName === 'PRE') return true;
  return (
    el.classList.contains('code-block') &&
    Boolean(el.querySelector('pre')) &&
    !hasNonCodeProse(el)
  );
}

function isTurnWrapper(el: Element): boolean {
  return Boolean(
    el.querySelector('ms-code-block, ms-turn-footer, [class*="turn-footer"], .chat-turn-footer, .turn-footer')
  );
}

/**
 * Removes thought panels, grounding/source bars, and UI chrome WITHOUT deleting
 * reply prose or collapsible code-block cards (AI Studio wraps `ms-code-block`
 * inside `mat-expansion-panel`).
 */
export function stripResponseJunk(root: Element): void {
  // 1. Remove thought expansion panels explicitly, and strip headers on collapsible code-block panels
  Array.from(root.querySelectorAll('mat-expansion-panel')).forEach((panel) => {
    if (isThoughtExpansionPanel(panel)) {
      panel.remove();
      return;
    }
    if (panel.querySelector('ms-code-block, pre') && !hasNonCodeProse(panel)) {
      panel.querySelectorAll('mat-expansion-panel-header').forEach((hdr) => {
        if (!hdr.querySelector('pre, code, ms-code-block')) {
          hdr.remove();
        }
      });
    }
  });

  // 2. Remove code-block header/chrome bars safely (never remove a node holding <pre>/<code> or prose)
  Array.from(
    root.querySelectorAll(
      'ms-code-block [class*="header"], .code-block mat-expansion-panel-header, .code-block [class*="toolbar"], .code-block [class*="actions"], .code-block header'
    )
  ).forEach((el) => {
    if (!el.querySelector('pre, code, ms-code-block') && !hasNonCodeProse(el)) {
      el.remove();
    }
  });

  // 3. Remove dedicated grounding/search-suggestion bars & explicit non-content junk
  root.querySelectorAll(EXPLICIT_JUNK_SELECTORS.join(',')).forEach((el) => {
    if (!root.contains(el)) return;
    if (isCodeBlockContainer(el)) return;
    if (
      el.matches(
        'ms-code-block header, ms-code-block mat-expansion-panel-header, ms-code-block [class*="toolbar"], ms-code-block [class*="actions"]'
      ) &&
      el.querySelector('pre, code, ms-code-block')
    ) {
      return;
    }

    const tag = el.tagName;
    const isExplicitThoughtTag = tag === 'MS-THOUGHT-CHUNK';
    const isExplicitGroundingTag =
      tag === 'MS-GROUNDING-SOURCES' ||
      tag === 'MS-SEARCH-ENTRY-POINT' ||
      tag === 'MS-SEARCH-SUGGESTIONS' ||
      tag === 'MS-GROUNDING-ATTRIBUTIONS' ||
      tag === 'MS-WEB-SEARCH-RESULTS' ||
      tag === 'MS-SOURCE-CHIPS' ||
      tag === 'MS-GROUNDING-CHUNK';

    // Guard class/attribute-based thought selectors against accidentally matching whole-turn wrappers
    if (
      !isExplicitThoughtTag &&
      el.matches('[class*="thought-chunk"], [class*="thought-container"], [class*="thought-panel"], [data-test-id*="thought" i]')
    ) {
      if (isTurnWrapper(el)) return;
      el.remove();
      return;
    }

    // Guard class-based grounding/source selectors against deleting containers that wrap prose or code
    if (
      !isExplicitGroundingTag &&
      el.matches(
        '[class*="grounding-source"], [class*="grounding-attribution"], [class*="grounding-chip"], [class*="grounding-carousel"], [class*="grounding-card"], [class*="search-entry-point"], [class*="search-suggestion"], [class*="search-chip"], [class*="source-chip"], [class*="sources-container"], [class*="sources-list"], [class*="web-search-queries"], [class*="citation-chip"], [class*="citation-pill"], [class*="citation-badge"], [class*="citation-number"], [class*="citation-link"], [class*="citation-list"], [class*="citation-source"]'
      )
    ) {
      if (containsSubstantiveProseOrCode(el)) return;
      el.remove();
      return;
    }

    el.remove();
  });

  // 4. Remove generic thought elements ONLY if they do not wrap a full turn / code blocks / footer
  Array.from(root.querySelectorAll('[class*="thought"]')).forEach((el) => {
    if (!root.contains(el)) return;
    if (el.tagName === 'MS-THOUGHT-CHUNK') {
      el.remove();
      return;
    }
    if (isTurnWrapper(el)) return;
    if (
      el.matches(
        '[class*="thought-chunk"], [class*="thought-container"], [class*="thought-panel"], [data-test-id*="thought" i]'
      )
    ) {
      el.remove();
      return;
    }
    if (!containsSubstantiveProseOrCode(el)) {
      el.remove();
    }
  });

  // 5. Remove generic grounding/citation badges and source-chip rows WITHOUT ever nuking grounded prose
  Array.from(root.querySelectorAll('[class*="grounding"], [class*="citation"]')).forEach((el) => {
    if (!root.contains(el)) return;
    if (isCodeBlockContainer(el)) return;
    if (isGroundingOrCitationChromeNode(el)) {
      el.remove();
    }
  });

  // 6. Remove trailing Google Search suggestion pill links / source-chip rows even if class names change
  Array.from(root.querySelectorAll('a[href*="google.com/search"], a[href*="vertexaisearch.cloud.google.com"]')).forEach((link) => {
    if (!root.contains(link)) return;
    const parent = link.parentElement;
    if (
      parent &&
      parent !== root &&
      !containsSubstantiveProseOrCode(parent) &&
      isGroundingOrCitationChromeNode(parent)
    ) {
      parent.remove();
      return;
    }
    if (
      link.matches('[class*="chip"], [class*="pill"], [class*="suggestion"], [class*="source"], [class*="grounding"]') ||
      isDomainOrCitationChipText(link.textContent || '')
    ) {
      link.remove();
    }
  });

  // 7. Remove ambient chrome containers ONLY when they do not wrap reply prose or code blocks
  root.querySelectorAll(AMBIENT_CHROME_SELECTORS.join(',')).forEach((el) => {
    if (!root.contains(el)) return;
    if (isCodeBlockContainer(el) || containsSubstantiveProseOrCode(el)) {
      return;
    }
    el.remove();
  });
}

function readSinglePreText(pre: Element): string {
  const codes = Array.from(pre.querySelectorAll('code'));
  let target: Element = pre;

  if (codes.length === 1) {
    const onlyCode = codes[0];
    const outsideClone = pre.cloneNode(true) as Element;
    const clonedCode = outsideClone.querySelector('code');
    clonedCode?.remove();
    if ((outsideClone.textContent || '').trim().length === 0) {
      target = onlyCode;
    }
  }

  const clone = target.cloneNode(true) as Element;
  clone.querySelectorAll('br').forEach((br) => br.replaceWith(document.createTextNode('\n')));
  return (clone.textContent || '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
}

function readCodeElementText(container: Element): string {
  if (container.tagName === 'PRE') {
    return readSinglePreText(container);
  }

  const allPres = Array.from(container.querySelectorAll('pre'));
  const outermostPres = allPres.filter(
    (p) => !allPres.some((other) => other !== p && other.contains(p))
  );
  if (outermostPres.length > 0) {
    return outermostPres
      .map((pre) => readSinglePreText(pre))
      .join('\n')
      .replace(/\n+$/, '');
  }

  const allCodes = Array.from(container.querySelectorAll('code'));
  const outermostCodes = allCodes.filter(
    (c) => !allCodes.some((other) => other !== c && other.contains(c))
  );
  if (outermostCodes.length === 0) return '';

  return outermostCodes
    .map((codeEl) => {
      const clone = codeEl.cloneNode(true) as Element;
      clone.querySelectorAll('br').forEach((br) => br.replaceWith(document.createTextNode('\n')));
      return (clone.textContent || '').replace(/\r\n/g, '\n').replace(/\n+$/, '');
    })
    .join('\n')
    .replace(/\n+$/, '');
}

function collectOutermostCodeBlocks(root: Element): Element[] {
  const candidates = Array.from(
    root.querySelectorAll('ms-code-block, pre, .code-block')
  ).filter((el) => {
    if (el.tagName === 'PRE') {
      return readCodeElementText(el).trim().length > 0;
    }
    if (el.tagName === 'MS-CODE-BLOCK') {
      if (!el.querySelector('pre, code')) return false;
      return readCodeElementText(el).trim().length > 0;
    }
    // Generic `.code-block` wrapper must contain an actual <pre> and NEVER sibling prose
    if (!el.querySelector('pre') || hasNonCodeProse(el)) return false;
    return readCodeElementText(el).trim().length > 0;
  });

  // Keep only outermost matching containers so `ms-code-block` + inner `pre` aren't double-counted
  return candidates.filter(
    (node) => !candidates.some((other) => other !== node && other.contains(node))
  );
}

export function hasCodeBlockCopyButton(turnEl: Element | null): boolean {
  if (!turnEl) return false;
  const codeBlock = turnEl.querySelector('ms-code-block, [class*="code-block"]');
  if (!codeBlock) return false;
  return Array.from(codeBlock.querySelectorAll('button')).some((btn) => {
    const meta = [
      btn.getAttribute('aria-label'),
      btn.getAttribute('title'),
      btn.getAttribute('mattooltip'),
      btn.textContent,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return meta.includes('copy') || meta.includes('content_copy');
  });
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
        ? /^[ ]{0,3}(`{3,})[ \t]*([^\r\n]*)$/
        : /^[ ]{0,3}(~{3,})[ \t]*([^\r\n]*)$/
    );
    if (!fenceLineMatch) continue;

    const len = fenceLineMatch[1].length;
    const trailing = fenceLineMatch[2].trim();

    // A fence shorter than the opening fence (e.g. ``` inside ````) can never close it
    if (len < openLen) continue;
    // Inline backtick code spans (e.g. ```foo```) are not fence delimiters
    if (fenceChar === '`' && trailing.includes('`')) continue;

    if (trailing.length > 0) {
      // Nested opening fence of length >= openLen
      depth++;
      continue;
    }

    depth--;
    if (depth === 0) {
      closeIdx = i;
      break;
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

  const header = container.querySelector(
    'mat-expansion-panel-header, [class*="code-block-header"], [class*="code-header"], header'
  );
  if (header) {
    const label = getHeaderLabelText(header).replace(/^<>\s*/, '').toLowerCase();
    if (/^[a-z0-9_+-]+$/.test(label)) return label;
  }

  return '';
}

function formatCodeBlock(container: Element, langHints?: Map<Element, string>): string {
  const body = readCodeElementText(container);
  const lang = langHints?.get(container) || detectCodeBlockLang(container);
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

function serializeList(
  listEl: Element,
  ordered: boolean,
  depth: number,
  langHints?: Map<Element, string>
): string {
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
          nestedLists.push(serializeList(liChild as Element, false, depth + 1, langHints));
          continue;
        }
        if (tag === 'OL') {
          nestedLists.push(serializeList(liChild as Element, true, depth + 1, langHints));
          continue;
        }
        if (tag === 'MS-CODE-BLOCK' || tag === 'PRE') {
          nestedLists.push(formatCodeBlock(liChild as Element, langHints));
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

function serializeBlock(node: Node, langHints?: Map<Element, string>): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.textContent || '').replace(/\r\n/g, '\n');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node as Element;
  const tag = el.tagName;

  if (tag === 'MS-CODE-BLOCK') {
    const pre = el.querySelector('pre');
    if (pre) return formatCodeBlock(el, langHints);
    return Array.from(el.childNodes)
      .map((child) => serializeBlock(child, langHints))
      .join('');
  }
  if (tag === 'PRE') {
    return formatCodeBlock(el, langHints);
  }
  if (/^H[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    const text = serializeInline(el).trim();
    return text ? `\n\n${'#'.repeat(level)} ${text}\n\n` : '';
  }
  if (tag === 'UL') return serializeList(el, false, 0, langHints);
  if (tag === 'OL') return serializeList(el, true, 0, langHints);
  if (tag === 'TABLE') return serializeTable(el);
  if (tag === 'BLOCKQUOTE') {
    const inner = Array.from(el.childNodes)
      .map((child) => serializeBlock(child, langHints))
      .join('')
      .trim();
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

  // Generic container (div, section, article, custom Angular elements like ms-prompt-chunk / ms-text-chunk / ms-cmark-node)
  const hasBlockChild =
    Array.from(el.children).some(
      (c) =>
        /^(DIV|P|PRE|MS-CODE-BLOCK|UL|OL|TABLE|BLOCKQUOTE|H[1-6]|SECTION|ARTICLE|HR)$/.test(c.tagName) ||
        c.tagName.includes('-')
    ) ||
    Boolean(
      el.querySelector(
        'div, p, pre, ms-code-block, ul, ol, table, blockquote, h1, h2, h3, h4, h5, h6, section, article, hr'
      )
    );
  if (hasBlockChild) {
    return `${Array.from(el.childNodes)
      .map((child) => serializeBlock(child, langHints))
      .join('')}\n`;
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
      if (
        !isThoughtPart &&
        !val.startsWith('models/') &&
        !val.startsWith('text/') &&
        !/^[A-Za-z0-9+/=_-]{120,}$/.test(val)
      ) {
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

const FENCED_CODE_BLOCK_RE =
  /(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n(?:([\s\S]*?)\n)?[ \t]*\2[ \t]*(?=\n|$)/g;

/**
 * Returns true only when `text` contains a non-empty fenced code block
 * (opening and closing triple backtick or tilde fence lines).
 */
export function hasFencedCodeBlock(text: string): boolean {
  if (!text || (!text.includes('```') && !text.includes('~~~'))) return false;
  const normalized = text.replace(/\r\n/g, '\n');
  const re = /(?:^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n[ \t]*\1[ \t]*(?=\n|$)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(normalized)) !== null) {
    if (match[2].trim().length > 0) return true;
  }
  return false;
}

/**
 * Returns true only when `turnEl` contains a genuine rendered code block inside
 * its cleaned turn content (an `ms-code-block` with non-empty `<pre>`/`<code>`
 * text, or a `<pre><code>` element with non-empty code text) — ignoring thought
 * panels, footers, hidden controls, generic UI wrapper classes, and bare `<pre>`
 * elements without `<code>`.
 */
export function hasRenderedCodeBlock(turnEl: Element | null): boolean {
  if (!turnEl) return false;
  const rootEl = resolveCanonicalTurnRoot(turnEl);
  const clone = rootEl.cloneNode(true) as Element;
  stripResponseJunk(clone);
  clone
    .querySelectorAll('textarea, input, select, template, [hidden], [aria-hidden="true"]')
    .forEach((el) => el.remove());

  for (const block of Array.from(clone.querySelectorAll('ms-code-block'))) {
    if (block.querySelector('pre, code') && readCodeElementText(block).trim().length > 0) {
      return true;
    }
  }

  for (const pre of Array.from(clone.querySelectorAll('pre'))) {
    if (pre.querySelector('code') && readCodeElementText(pre).trim().length > 0) {
      return true;
    }
  }

  return false;
}

function resolveCanonicalTurnRoot(turnEl: Element): Element {
  for (const selector of [
    'ms-chat-turn',
    '[data-turn-role="Model"]',
    '.chat-turn-container.model, .model-prompt-container',
  ]) {
    const match = turnEl.closest(selector);
    if (match) {
      let top: Element = match;
      let parent = top.parentElement?.closest(selector) ?? null;
      while (parent) {
        top = parent;
        parent = top.parentElement?.closest(selector) ?? null;
      }
      return top;
    }
  }
  return turnEl;
}

export interface CleanTurnMarkdownResult {
  markdown: string;
  hasCodeBlocks: boolean;
  codeBlockCount: number;
  singleCodeBlockUnwrapped: string | null;
}

/**
 * Shared full-turn extraction pipeline used by `extractResponseMarkdown`
 * (handoff-workflow), `extractReadableTurnText` (read-aloud), and
 * `readRenderedTurns` (turn-navigator).
 */
export function serializeCleanTurnMarkdown(turnEl: Element): CleanTurnMarkdownResult {
  const rootEl = resolveCanonicalTurnRoot(turnEl);
  const clone = rootEl.cloneNode(true) as Element;

  // Capture code-block header language hints BEFORE stripping header chrome
  const preHints = new Map<Element, string>();
  Array.from(clone.querySelectorAll('ms-code-block, [class*="code-block"]')).forEach((el) => {
    const lang = detectCodeBlockLang(el);
    if (lang) preHints.set(el, lang);
  });

  // Strip thought panels, headers, footers, buttons, icons, timestamps, citations
  // while preserving collapsible code-block cards (mat-expansion-panel wrapping pre/code).
  stripResponseJunk(clone);

  const codeBlocks = collectOutermostCodeBlocks(clone);
  const hasCodeBlocks = codeBlocks.length > 0;
  let singleCodeBlockUnwrapped: string | null = null;

  if (codeBlocks.length === 1) {
    const blockEl = codeBlocks[0];
    const blockText = readCodeElementText(blockEl).trim();
    if (blockText.length > 0) {
      const outsideClone = clone.cloneNode(true) as Element;
      const outsideBlocks = collectOutermostCodeBlocks(outsideClone);
      for (const ob of outsideBlocks) ob.remove();
      const outsideRaw = Array.from(outsideClone.childNodes)
        .map((child) => serializeBlock(child))
        .join('')
        .replace(/\r\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      const outsideClean = stripLeadingTrailingChromeLines(outsideRaw);

      if (outsideClean.length === 0 || isTimestampOrChromeOnly(outsideClean)) {
        singleCodeBlockUnwrapped = unwrapSingleFencedBlock(blockText);
      }
    }
  }

  // Serialize full cleaned response body in order (preserves sibling prose, inline code & fenced blocks)
  const serialized = Array.from(clone.childNodes)
    .map((child) => serializeBlock(child, preHints))
    .join('');
  const collapsed = serialized.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const scrubbed = stripLeadingTrailingChromeLines(collapsed);

  return {
    markdown: !scrubbed || isTimestampOrChromeOnly(scrubbed) ? '' : scrubbed,
    hasCodeBlocks,
    codeBlockCount: codeBlocks.length,
    singleCodeBlockUnwrapped,
  };
}

export function extractResponseMarkdown(turnEl: Element | null): string {
  if (!turnEl) return '';
  const result = serializeCleanTurnMarkdown(turnEl);
  if (result.singleCodeBlockUnwrapped !== null) {
    return result.singleCodeBlockUnwrapped;
  }
  return result.markdown ? unwrapSingleFencedBlock(result.markdown) : '';
}

/**
 * Extracts clean, readable structured text from a canonical model turn element
 * by reusing the exact same `serializeCleanTurnMarkdown` pipeline as `handoff-workflow`.
 * When `skipCodeBlocks` is true, strips ONLY fenced code blocks — never inline `` `code` ``,
 * sibling paragraphs, or the turn container.
 */
export function extractReadableTurnText(
  turnEl: Element | null,
  opts: ReadableTurnTextOptions = {}
): ReadableTurnTextResult {
  if (!turnEl) {
    return { text: '', hasCodeBlocks: false, skippedCodeBlockCount: 0, rawLength: 0 };
  }

  const skipCodeBlocks = opts.skipCodeBlocks ?? true;
  const announceSkippedCode = opts.announceSkippedCode ?? false;

  const extracted = serializeCleanTurnMarkdown(turnEl);
  const rawMarkdown = extracted.markdown;
  const rawLength = rawMarkdown.length;

  if (!rawMarkdown) {
    return {
      text: '',
      hasCodeBlocks: extracted.hasCodeBlocks,
      skippedCodeBlockCount: 0,
      rawLength: 0,
    };
  }

  let fencedCount = 0;
  const processed = rawMarkdown.replace(
    FENCED_CODE_BLOCK_RE,
    (_m, lead: string, _fence: string, body: string | undefined) => {
      fencedCount++;
      if (skipCodeBlocks) {
        return announceSkippedCode ? `${lead}Code block skipped.\n` : `${lead}\n`;
      }
      const trimmedBody = (body ?? '').trim();
      return trimmedBody ? `${lead}${trimmedBody}\n` : `${lead}\n`;
    }
  );

  // If the entire reply was a single unwrapped fenced block (no surrounding prose)
  const skippedCodeBlockCount = skipCodeBlocks
    ? Math.max(fencedCount, extracted.singleCodeBlockUnwrapped !== null ? 1 : 0)
    : 0;

  const collapsed = processed.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const scrubbed = stripLeadingTrailingChromeLines(collapsed);

  if (!scrubbed || isTimestampOrChromeOnly(scrubbed)) {
    return {
      text: '',
      hasCodeBlocks: extracted.hasCodeBlocks || fencedCount > 0,
      skippedCodeBlockCount,
      rawLength,
    };
  }

  return {
    text: scrubbed,
    hasCodeBlocks: extracted.hasCodeBlocks || fencedCount > 0,
    skippedCodeBlockCount,
    rawLength,
  };
}
