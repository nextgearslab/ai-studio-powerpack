import type { TranscriptTurn } from '../../adapters/aistudio/types';

export interface ExportMovedCheckpoint {
  movedAtTurnCount: number;
  accountLabel?: string;
}

export interface ExportOptions {
  includeThoughts: boolean;
  includeTimestamps: boolean;
  title?: string;
  model?: string;
  exportedAt?: Date;
  movedCheckpoint?: ExportMovedCheckpoint;
}

const WINDOWS_RESERVED_NAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1',
  'com2',
  'com3',
  'com4',
  'com5',
  'com6',
  'com7',
  'com8',
  'com9',
  'lpt1',
  'lpt2',
  'lpt3',
  'lpt4',
  'lpt5',
  'lpt6',
  'lpt7',
  'lpt8',
  'lpt9',
]);

function formatIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Produces a cross-platform safe Markdown filename: `<slug>-YYYY-MM-DD.md`.
 */
export function buildExportFilename(title?: string, date: Date = new Date()): string {
  const datePart = formatIsoDate(date);
  const raw = (title || '')
    .normalize('NFKD')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s._-]+/gu, ' ')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 64)
    .replace(/[.-]+$/g, '');

  const safeSlug =
    !raw || WINDOWS_RESERVED_NAMES.has(raw) ? 'ai-studio-chat' : raw;

  return `${safeSlug}-${datePart}.md`;
}

function formatRoleHeading(role: 'user' | 'model'): string {
  return role === 'user' ? 'User' : 'Model';
}

/**
 * Formats an ordered list of chat turns into clean, readable Markdown,
 * preserving fenced code blocks and optionally wrapping model thoughts
 * inside collapsible `<details>` blocks.
 */
export function formatChatAsMarkdown(
  turns: readonly TranscriptTurn[],
  opts: ExportOptions
): string {
  const title = (opts.title || '').trim() || 'Untitled Chat';
  const dateStr = formatIsoDate(opts.exportedAt ?? new Date());
  const modelClean = (opts.model || '').trim();
  const turnCountLabel = `${turns.length} ${turns.length === 1 ? 'turn' : 'turns'}`;

  const metaParts: string[] = ['Exported from Google AI Studio', dateStr];
  if (modelClean && modelClean.toLowerCase() !== 'unknown') {
    metaParts.push(`Model: ${modelClean}`);
  }
  metaParts.push(turnCountLabel);

  const metaLines: string[] = [`> ${metaParts.join(' · ')}`];
  if (
    opts.movedCheckpoint &&
    Number.isInteger(opts.movedCheckpoint.movedAtTurnCount) &&
    opts.movedCheckpoint.movedAtTurnCount > 0 &&
    turns.length > 0
  ) {
    const firstTurnNum =
      Number.isInteger(turns[0].index) && turns[0].index >= 0 ? turns[0].index + 1 : 1;
    const lastTurn = turns[turns.length - 1];
    const lastTurnNum =
      Number.isInteger(lastTurn.index) && lastTurn.index >= 0
        ? lastTurn.index + 1
        : turns.length;
    const rangeLabel =
      firstTurnNum === lastTurnNum
        ? `Turn ${firstTurnNum}`
        : `Turns ${firstTurnNum}–${lastTurnNum}`;
    metaLines.push(
      `> ${rangeLabel} (added after move checkpoint at turn ${opts.movedCheckpoint.movedAtTurnCount})`
    );
  }

  const sections: string[] = [`# ${title}`, metaLines.join('\n')];

  if (turns.length === 0) {
    sections.push('_No turns found in this conversation._');
    return `${sections.join('\n\n')}\n`;
  }

  turns.forEach((turn, idx) => {
    const turnNumber = Number.isInteger(turn.index) && turn.index >= 0 ? turn.index + 1 : idx + 1;
    const roleLabel = formatRoleHeading(turn.role);
    const tsSuffix =
      opts.includeTimestamps && turn.timestamp && turn.timestamp.trim()
        ? ` (${turn.timestamp.trim()})`
        : '';

    const turnBlocks: string[] = [`## Turn ${turnNumber} · ${roleLabel}${tsSuffix}`];

    if (opts.includeThoughts && turn.thought && turn.thought.trim()) {
      turnBlocks.push(
        `<details>\n<summary>Thought</summary>\n\n${turn.thought.trim()}\n\n</details>`
      );
    }

    const body = (turn.text || '').trim();
    if (body) {
      turnBlocks.push(body);
    } else if (turn.virtualized) {
      turnBlocks.push('_(Off-screen turn — not hydrated)_');
    } else if (turn.hasAttachment) {
      turnBlocks.push('_(Attachment / media turn)_');
    } else if (turn.thought?.trim()) {
      if (!opts.includeThoughts) {
        turnBlocks.push('_(Thought-only turn)_');
      }
    } else {
      turnBlocks.push('_(Empty turn)_');
    }

    sections.push(turnBlocks.join('\n\n'));
  });

  return `${sections.join('\n\n')}\n`;
}
