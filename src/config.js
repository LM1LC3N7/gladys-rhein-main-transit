// -----------------------------------------------------------------------------
// The configuration filled in by the user, read strictly: an empty field is
// absent (never 0), a number is a plain decimal, an id holds only what the
// RMV uses in its ids. A refused field is named by its key, never echoed
// back; the key is never echoed, logged nor kept anywhere but in memory.
// -----------------------------------------------------------------------------

import {
  BUDGET_DEFAULT,
  BUDGET_MAX,
  BUDGET_MIN,
  KEY_PATTERN,
  LINE_PATTERN,
  LINES_MAX,
  NAME_MAX,
  REFRESH_DEFAULT,
  REFRESH_MAX,
  REFRESH_MIN,
  STOP_ID,
  STOP_SLOTS,
} from './constants.js';
import { lineKey } from './rmv.js';

export const LANGUAGES = ['en', 'fr'];
/** The language of the texts of the RMV (`lang` of the API). */
export const RMV_LANGUAGES = ['de', 'en'];

// Any control character (C0, DEL, C1): never in a name, an id or a key.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** The keys of the fields of a watched stop (manifest `config_schema`). */
export const watchKeys = (slot) => ({
  name: `stop${slot}_name`,
  id: `stop${slot}_id`,
  lines: `stop${slot}_lines`,
});

const isBlank = (value) =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/**
 * A number typed by the user: `null` when blank, `NaN` when not a plain
 * decimal (`Number('')` is 0, `Number('1e3')` 1000: both refused here).
 */
export function readNumber(value) {
  if (isBlank(value)) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string') return NaN;
  const text = value.trim();
  return /^[-+]?\d{1,7}(\.\d{1,6})?$/.test(text) ? Number(text) : NaN;
}

/** A whole number in a range: the default when blank, `undefined` when refused. */
function readInteger(value, min, max, fallback) {
  const number = readNumber(value);
  if (number === null) return fallback;
  if (Number.isNaN(number) || !Number.isInteger(number) || number < min || number > max) {
    return undefined;
  }
  return number;
}

/** A free text: `null` when blank, `undefined` when refused (control byte). */
function readText(value) {
  if (isBlank(value)) return null;
  if (typeof value !== 'string' || CONTROL.test(value)) return undefined;
  return value.trim().replace(/\s+/g, ' ');
}

/** An access key: `null` when blank, `undefined` when refused (never echoed). */
export function readKey(value) {
  if (isBlank(value)) return null;
  if (typeof value !== 'string') return undefined;
  const key = value.trim();
  return KEY_PATTERN.test(key) ? key : undefined;
}

/** Lines, comma or semicolon separated, unique, bounded ("S8, U4, 51"). */
export function readLines(value) {
  if (isBlank(value)) return { lines: [] };
  if (typeof value !== 'string' || CONTROL.test(value)) return { error: 'lines_invalid' };
  const lines = [];
  for (const part of value.split(/[,;]/)) {
    const text = part.trim().replace(/\s+/g, '');
    if (!text) continue;
    if (!LINE_PATTERN.test(text)) return { error: 'lines_invalid' };
    const key = lineKey(text);
    if (!lines.includes(key)) lines.push(key);
  }
  if (lines.length > LINES_MAX) return { error: 'lines_too_many' };
  return { lines };
}

/** A Berlin clock time "HH:MM" in minutes of the day: `null` when blank, `undefined` when refused. */
export function readClock(value) {
  if (isBlank(value)) return null;
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return undefined;
  return hour * 60 + minute;
}

/**
 * The optional reading window: both ends or none. A refused window is no
 * window (the whole day), named in the errors.
 */
export function readWindow(raw) {
  const from = readClock(raw.read_from);
  const until = readClock(raw.read_until);
  const errors = [];
  if (from === undefined) errors.push({ field: 'read_from', code: 'window_time' });
  if (until === undefined) errors.push({ field: 'read_until', code: 'window_time' });
  if (errors.length > 0) return { window: null, errors };
  if (from === null && until === null) return { window: null, errors };
  if (from === null) return { window: null, errors: [{ field: 'read_from', code: 'window_pair' }] };
  if (until === null) {
    return { window: null, errors: [{ field: 'read_until', code: 'window_pair' }] };
  }
  if (from === until) {
    return { window: null, errors: [{ field: 'read_until', code: 'window_empty' }] };
  }
  return { window: { from, until }, errors };
}

function readWatch(raw, slot) {
  const keys = watchKeys(slot);
  const value = raw[keys.id];
  if (isBlank(value)) return {};
  const errors = [];
  const id = typeof value === 'number' ? String(value) : String(value).trim();
  if (!STOP_ID.test(id)) errors.push({ field: keys.id, code: 'stop_invalid' });
  const lines = readLines(raw[keys.lines]);
  if (lines.error) errors.push({ field: keys.lines, code: lines.error });
  const name = readText(raw[keys.name]);
  if (name === undefined || (name && [...name].length > NAME_MAX)) {
    errors.push({ field: keys.name, code: 'name_invalid' });
  }
  if (errors.length > 0) return { errors };
  return { watch: { slot, id, name: name || null, lines: lines.lines }, errors: [] };
}

/**
 * The configuration the app runs with. `watches` holds the valid ones only;
 * `errors` names each refused field (never its value). A refused key counts
 * as no key: the watches say so, nothing is sent with it.
 */
export function normalizeConfig(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const errors = [];
  const language = LANGUAGES.includes(source.language) ? source.language : 'en';
  const rmvLanguage = RMV_LANGUAGES.includes(source.rmv_language) ? source.rmv_language : 'de';
  let refreshSeconds = readInteger(source.refresh_seconds, REFRESH_MIN, REFRESH_MAX, null);
  if (refreshSeconds === undefined) errors.push({ field: 'refresh_seconds', code: 'refresh' });
  refreshSeconds = refreshSeconds ?? REFRESH_DEFAULT;
  let dailyBudget = readInteger(source.daily_budget, BUDGET_MIN, BUDGET_MAX, null);
  if (dailyBudget === undefined) errors.push({ field: 'daily_budget', code: 'budget' });
  dailyBudget = dailyBudget ?? BUDGET_DEFAULT;
  const window = readWindow(source);
  errors.push(...window.errors);
  const key = readKey(source.access_key);
  if (key === undefined) errors.push({ field: 'access_key', code: 'key_invalid' });
  const watches = [];
  for (const slot of STOP_SLOTS) {
    const result = readWatch(source, slot);
    if (result.watch) watches.push(result.watch);
    errors.push(...(result.errors ?? []));
  }
  return {
    language,
    rmvLanguage,
    refreshSeconds,
    dailyBudget,
    window: window.window,
    key: key ?? null,
    watches,
    errors,
  };
}

/** The key of a watch in the maps and in /data: `stop1`..`stop4`. */
export const watchKey = (watch) => `stop${watch.slot}`;
