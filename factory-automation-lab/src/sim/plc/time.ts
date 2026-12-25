/**
 * IEC 61131-3 duration literals (`T#5s`, `TIME#1m30s`, `T#500ms`): parsing and formatting.
 * Every duration in the PLC module is a number of milliseconds (the `TIME` data type).
 */

const UNITS: { unit: string; ms: number }[] = [
  { unit: 'd', ms: 86_400_000 },
  { unit: 'h', ms: 3_600_000 },
  { unit: 'm', ms: 60_000 },
  { unit: 's', ms: 1000 },
  { unit: 'ms', ms: 1 },
];

/**
 * Parse a duration literal into milliseconds. Accepts the IEC forms `T#5s`, `TIME#1m30s`,
 * `t#1h_30m`, `T#1.5s`, `T#-250ms` and the same without the `T#` prefix (`3s`, `500ms`), which
 * is what the ladder text notation uses. Units are `d`, `h`, `m`, `s`, `ms` in descending order,
 * each at most once. Returns `null` for anything else (including sub-millisecond units, which
 * the model cannot represent).
 */
export function parseTimeLiteral(text: string): number | null {
  let s = text.trim().toLowerCase();
  const prefix = /^(?:time|t)#/.exec(s);
  if (prefix) s = s.slice(prefix[0].length);
  let sign = 1;
  if (s.startsWith('-')) { sign = -1; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  s = s.replace(/_/g, '');
  if (!s) return null;
  const re = /(\d+(?:\.\d+)?)(ms|d|h|m|s)/y;
  let total = 0;
  let lastRank = -1;
  let pos = 0;
  while (pos < s.length) {
    re.lastIndex = pos;
    const m = re.exec(s);
    if (!m) return null;
    const rank = UNITS.findIndex((u) => u.unit === m[2]);
    if (rank <= lastRank) return null; // units must go from large to small, without repeats
    lastRank = rank;
    total += Number(m[1]) * UNITS[rank].ms;
    pos = re.lastIndex;
  }
  const ms = Math.round(total) * sign;
  return Number.isFinite(ms) ? ms + 0 : null;
}

/**
 * Format milliseconds compactly without a prefix: 3000 → `3s`, 90500 → `1m30s500ms`,
 * 250 → `250ms`, 0 → `0s`. The result parses back with {@link parseTimeLiteral}.
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) return '0s';
  let rest = Math.round(Math.abs(ms));
  if (rest === 0) return '0s';
  let out = '';
  for (const u of UNITS) {
    const n = Math.floor(rest / u.ms);
    if (n > 0) { out += `${n}${u.unit}`; rest -= n * u.ms; }
  }
  return (ms < 0 ? '-' : '') + out;
}

/** Format milliseconds as an IEC literal: 3000 → `T#3s`. */
export function formatTimeLiteral(ms: number): string {
  return `T#${formatDuration(ms)}`;
}

/**
 * Short live read-out of a running time for displays: `0.00s` … `59.9s`, then `1m05s`.
 * Unlike {@link formatDuration} this keeps a stable width while a timer counts.
 */
export function formatElapsed(ms: number): string {
  const v = Math.max(0, ms);
  if (v < 10_000) return `${(Math.floor(v / 10) / 100).toFixed(2)}s`;
  if (v < 60_000) return `${(Math.floor(v / 100) / 10).toFixed(1)}s`;
  const totalS = Math.floor(v / 1000);
  if (totalS < 3600) return `${Math.floor(totalS / 60)}m${String(totalS % 60).padStart(2, '0')}s`;
  return `${Math.floor(totalS / 3600)}h${String(Math.floor((totalS % 3600) / 60)).padStart(2, '0')}m`;
}
