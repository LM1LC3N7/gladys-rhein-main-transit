// -----------------------------------------------------------------------------
// Local time of the Rhein-Main area. The RMV API gives its times as a local
// date ("2026-12-03") and a local time ("08:14:00") without an offset: they
// are placed on the UTC time line with the rules of Europe/Berlin (daylight
// saving time included). Pure functions, no clock read.
// -----------------------------------------------------------------------------

import { TIME_ZONE } from './constants.js';

const FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** The local fields of a UTC time in Berlin: `{ year, month, day, hour, minute, second }`. */
export function berlinParts(ms) {
  const p = {};
  for (const { type, value } of FORMAT.formatToParts(new Date(ms))) {
    if (type !== 'literal') p[type] = Number(value);
  }
  return p;
}

/** The offset of Berlin from UTC at `ms`, in minutes (60 or 120). */
export function berlinOffset(ms) {
  const p = berlinParts(ms);
  const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((local - Math.floor(ms / 1000) * 1000) / 60000);
}

/**
 * A local Berlin time to UTC ms. Berlin is 1 h (CET) or 2 h (CEST) ahead of
 * UTC: the reading that shows the same local time wins; in the hour repeated
 * in the fall, the first of the two (CEST); in the hour skipped in spring,
 * the offset before the change (CET).
 */
export function berlinToUtc(year, month, day, hour = 0, minute = 0, second = 0) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  for (const candidate of [guess - 2 * 3600 * 1000, guess - 3600 * 1000]) {
    const p = berlinParts(candidate);
    if (p.day === day && p.hour === hour && p.minute === minute) return candidate;
  }
  return guess - 3600 * 1000;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

function valid(y, mo, d, h, mi, s) {
  if (y < 2000 || y > 2200 || mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59) return false;
  const back = new Date(Date.UTC(y, mo - 1, d));
  return back.getUTCMonth() === mo - 1 && back.getUTCDate() === d;
}

/**
 * A local date and time of the RMV in UTC ms, or `null` when they cannot be
 * read. Any other format (an offset, a `Z`, another separator) is refused: a
 * different format means a change to look at, not a guess.
 */
export function readBerlinTime(date, time) {
  if (typeof date !== 'string' || typeof time !== 'string') return null;
  const d = DATE.exec(date.trim());
  const t = TIME.exec(time.trim());
  if (!d || !t) return null;
  const [y, mo, day] = d.slice(1, 4).map(Number);
  const [h, mi] = t.slice(1, 3).map(Number);
  const s = t[3] === undefined ? 0 : Number(t[3]);
  if (!valid(y, mo, day, h, mi, s)) return null;
  return berlinToUtc(y, mo, day, h, mi, s);
}

const pad = (n) => String(n).padStart(2, '0');

/** The local date in Berlin, `"2026-12-03"`: the day of the daily quota. */
export function berlinDay(ms) {
  const p = berlinParts(ms);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** The local clock hour in Berlin, `"2026-12-03T08"`: the hour of the hourly cap. */
export function berlinHour(ms) {
  const p = berlinParts(ms);
  // The hour repeated in the fall counts as one: the safe side.
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}`;
}

/** The minute of the Berlin day at `ms` (0 to 1439). */
export function berlinMinute(ms) {
  const p = berlinParts(ms);
  return p.hour * 60 + p.minute;
}

/**
 * Whether `ms` falls in a reading window `{ from, until }` (minutes of the
 * Berlin day, start included, end excluded; `from > until` passes midnight).
 * No window: the whole day.
 */
export function inWindow(window, ms) {
  if (!window) return true;
  const minute = berlinMinute(ms);
  if (window.from < window.until) return minute >= window.from && minute < window.until;
  return minute >= window.from || minute < window.until;
}

/**
 * The next start of a reading window strictly after `ms`, in UTC ms: the
 * local time `from` placed with the Berlin rules of its own date (a start in
 * the hour skipped in spring is read in CET, i.e. one hour later in local
 * time).
 */
export function nextWindowStart(window, ms) {
  const p = berlinParts(ms);
  const hour = Math.floor(window.from / 60);
  const minute = window.from % 60;
  for (let add = 0; add <= 2; add += 1) {
    const date = new Date(Date.UTC(p.year, p.month - 1, p.day + add));
    const start = berlinToUtc(
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      hour,
      minute,
    );
    if (start > ms) return start;
  }
  return ms + 24 * 3600 * 1000;
}
