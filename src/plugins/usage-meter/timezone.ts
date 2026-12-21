import type { ResetCountdown, TimezoneMode } from './types';

export interface PacificParts {
  dayStr: string;
  hour: number;
  minute: number;
  second: number;
  dow: number;
  weekdayShort?: string;
  isWeekend: boolean;
}

export function getPacificParts(
  dateObj: Date | number,
  mode: TimezoneMode = 'pacific'
): PacificParts {
  const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
  if (mode === 'fixed_pst') {
    const shifted = new Date(d.getTime() - 8 * 3600 * 1000);
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const day = String(shifted.getUTCDate()).padStart(2, '0');
    const hr = shifted.getUTCHours();
    const min = shifted.getUTCMinutes();
    const sec = shifted.getUTCSeconds();
    const dow = shifted.getUTCDay();
    return {
      dayStr: `${y}-${m}-${day}`,
      hour: hr,
      minute: min,
      second: sec,
      dow,
      isWeekend: dow === 0 || dow === 6,
    };
  }

  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const parts: Record<string, string> = {};
  for (const p of fmt.formatToParts(d)) parts[p.type] = p.value;
  const dowMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const dow = dowMap[parts.weekday] ?? 1;
  return {
    dayStr: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
    dow,
    weekdayShort: parts.weekday,
    isWeekend: dow === 0 || dow === 6,
  };
}

export function getResetCountdown(
  mode: TimezoneMode = 'pacific',
  now: Date = new Date()
): ResetCountdown {
  const p = getPacificParts(now, mode);
  const elapsedSec = p.hour * 3600 + p.minute * 60 + p.second;
  const remSec = Math.max(86400 - elapsedSec, 0);
  const h = Math.floor(remSec / 3600);
  const m = Math.floor((remSec % 3600) / 60);
  return {
    h,
    m,
    text: `${h}h ${m}m`,
    todayStr: p.dayStr,
    isWeekend: p.isWeekend,
    dow: p.dow,
  };
}

export function getIsoWeek(dayStr: string): string {
  const [y, m, d] = dayStr.split('-').map(Number);
  if (!y || !m || !d) return 'unknown';
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function weekdayLabelFromDayStr(dayStr: string): {
  dow: number;
  name: string;
  isWeekend: boolean;
} {
  const [y, m, d] = dayStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12, 0, 0));
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dow = dt.getUTCDay();
  return { dow, name: names[dow] ?? 'Mon', isWeekend: dow === 0 || dow === 6 };
}

export function fmtM(n: number): string {
  if (!Number.isFinite(n)) return '0.00M';
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function fmtInt(n: number | undefined): string {
  return Math.round(n || 0).toLocaleString('en-US');
}

export function fmtUsd(n: number | undefined): string {
  return `$${(n || 0).toFixed(2)}`;
}

export function uid(prefix = 't'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
