import { computeAnalytics } from './analytics';
import { fmtM, getResetCountdown } from './timezone';
import type { TurnRecord, UsageMeterState } from './types';

export function downloadTextFile(
  filename: string,
  content: string,
  mime = 'text/plain;charset=utf-8'
): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 500);
}

export function buildDailyCsv(state: UsageMeterState): string {
  const an = computeAnalytics(state);
  const rows: Array<Array<string | number | boolean>> = [
    [
      'date_pst',
      'in_cycle',
      'chats',
      'turns',
      'in_tok',
      'out_tok',
      'think_tok',
      'raw_tok',
      'w5_tok',
      'api_uncached_usd',
      'api_75pct_cached_usd',
    ],
  ];

  for (const day of Object.keys(an.daily).sort()) {
    const d = an.daily[day];
    rows.push([
      day,
      day >= state.settings.billingStart,
      d.chats.size,
      d.turns,
      d.inTok,
      d.outTok,
      d.thinkTok,
      d.rawTok,
      d.w5Tok,
      d.costUncached.toFixed(4),
      d.costCached75.toFixed(4),
    ]);
  }

  return rows.map((r) => r.join(',')).join('\n');
}

export function exportDailyCsv(state: UsageMeterState): void {
  const an = computeAnalytics(state);
  downloadTextFile(
    `aistudio_daily_usage_${an.today}.csv`,
    buildDailyCsv(state),
    'text/csv;charset=utf-8'
  );
}

export function buildTurnsCsv(state: UsageMeterState): string {
  const rows: Array<Array<string | number>> = [
    [
      'id',
      'timestamp_iso',
      'date_pst',
      'model',
      'chat_id',
      'status',
      'source',
      'in_tok',
      'out_tok',
      'think_tok',
      'raw_tok',
      'w5_tok',
    ],
  ];

  for (const t of state.turns) {
    const raw = (t.inTok || 0) + (t.outTok || 0) + (t.thinkTok || 0);
    const w5 = (t.inTok || 0) + 5 * ((t.outTok || 0) + (t.thinkTok || 0));
    rows.push([
      t.id,
      new Date(t.ts).toISOString(),
      t.pstDay,
      t.model,
      `"${String(t.chatId || '').replace(/"/g, '""')}"`,
      t.status,
      t.source,
      t.inTok,
      t.outTok,
      t.thinkTok,
      raw,
      w5,
    ]);
  }

  return rows.map((r) => r.join(',')).join('\n');
}

export function exportTurnsCsv(state: UsageMeterState): void {
  downloadTextFile(
    `aistudio_turns_usage_${getResetCountdown(state.settings.timezoneMode).todayStr}.csv`,
    buildTurnsCsv(state),
    'text/csv;charset=utf-8'
  );
}

function stripTurnTitleForExport(turn: TurnRecord): Omit<TurnRecord, 'chatTitle'> {
  const { chatTitle: _ignored, ...rest } = turn;
  return rest;
}

/**
 * Serializes Usage Meter state as a JSON backup with all legacy `chatTitle` fields stripped
 * so exports never leak chat titles.
 */
export function buildStateJsonBackup(state: UsageMeterState): string {
  const sanitized = {
    ...state,
    turns: state.turns.map(stripTurnTitleForExport),
  };
  return JSON.stringify(sanitized, null, 2);
}

export function exportFullJsonBackup(state: UsageMeterState, todayStr?: string): void {
  const day = todayStr || getResetCountdown(state.settings.timezoneMode).todayStr;
  downloadTextFile(
    `aistudio_meter_backup_${day}.json`,
    buildStateJsonBackup(state),
    'application/json'
  );
}

export function buildLockoutMarkdownTable(state: UsageMeterState): string {
  const lines = [
    '| Plan | Date (PST) | Day | Model | Chats | Turns | Raw Total | 5x Weighted | Attempted Next |',
    '| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const lo of state.lockouts.filter((x) => !x.ignored)) {
    lines.push(
      `| ${lo.plan} | ${lo.pstDay} | ${lo.dayOfWeek} | ${lo.model} | ${lo.chats} | ${lo.turns} | ${fmtM(lo.rawTok)} | ${fmtM(lo.w5Tok)} | ${lo.attemptedInTok ? fmtM(lo.attemptedInTok) : '—'} |`
    );
  }
  return lines.join('\n');
}
