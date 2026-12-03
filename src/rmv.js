// -----------------------------------------------------------------------------
// The RMV timetable API ("RMV-Auskunft-API", HAFAS ReST at www.rmv.de/hapi):
// one GET with an honest User-Agent, a bounded time and a bounded body (cut
// before it is read in full); then the departure board read strictly into
// small objects. Nothing here retries, waits or keeps state: the app paces
// the requests and decides.
//
// As published by the RMV (WADL of `departureBoard` and the schema
// `rest-2.39.xsd` linked from www.rmv.de/hapi/, read on 2026-12-03) and, for
// the keyless parts, checked on the live service the same day:
//   - JSON (`format=json`): the attributes of the XML schema become fields,
//     repeated elements become lists (`Departure`, `Product`, `Message`);
//   - an error is an object with `errorCode` and `errorText`; a wrong key
//     answers HTTP 401 with `errorCode: "API_AUTH"` (seen live). The
//     `errorText` repeats the key that was sent ("access denied for <key>"):
//     it is never read, logged nor shown, only the code is;
//   - the times are a local date and time of Europe/Berlin, with `tz` (the
//     offset in minutes) sometimes beside them.
//
// The key (`accessId`) travels in the query string, as the API requires: the
// URL of a request is never logged nor shown; an error says its kind only.
// -----------------------------------------------------------------------------

import {
  BOARD_DURATION,
  BOARD_JOURNEYS,
  BOARD_URL,
  MAX_BODY_BYTES,
  MAX_ITEMS,
  PAUSE_MAX,
  REQUEST_TIMEOUT,
  USER_AGENT,
} from './constants.js';
import { berlinOffset, readBerlinTime } from './time.js';

const RETRY_AFTER_MAX_SECONDS = PAUSE_MAX / 1000;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const TEXT_MAX = 2000;

/** The departure board of one stop, `lang` `de` or `en`. */
export function boardUrl(key, id, lang = 'de', base = BOARD_URL) {
  return `${base}?${new URLSearchParams({
    accessId: key,
    id,
    format: 'json',
    lang,
    duration: String(BOARD_DURATION),
    maxJourneys: String(BOARD_JOURNEYS),
  })}`;
}

/**
 * One GET. Resolves `{ ok: true, json, serverDate }` or `{ ok: false, kind,
 * status?, retryAfter?, errorCode?, serverDate }`, `kind` among `network`,
 * `timeout`, `rate` (429), `server` (5xx), `http` (other status), `format`,
 * `too_big`. An error answer in JSON (any status) gives its `errorCode` only.
 * Never throws, never says the URL.
 */
export async function getJson(target, { fetchImpl = fetch, timers = globalThis } = {}) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = timers.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT);
  let response;
  try {
    response = await fetchImpl(target, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      redirect: 'error',
      signal: controller.signal,
    });
  } catch {
    timers.clearTimeout(timer);
    return { ok: false, kind: timedOut ? 'timeout' : 'network', serverDate: null };
  }
  const serverDate = readHttpDate(response.headers.get('date'));
  const base = { serverDate };
  try {
    const type = response.headers.get('content-type') ?? '';
    const isJson = /\bjson\b/i.test(type);
    const declared = Number(response.headers.get('content-length'));
    const tooBig = Number.isFinite(declared) && declared > MAX_BODY_BYTES;
    // The body of an error is read (bounded) for its code only.
    let json;
    let parsed = false;
    if (isJson && !tooBig) {
      const text = await readBounded(response);
      if (text === null) {
        if (response.status === 200) return { ok: false, kind: 'too_big', status: 200, ...base };
      } else {
        try {
          json = JSON.parse(text);
          parsed = true;
        } catch {
          // unreadable: said below by the status or as `format`
        }
      }
    }
    const errorCode = parsed ? readErrorCode(json) : null;
    if (response.status === 429) {
      const retryAfter = readRetryAfter(response.headers.get('retry-after'), serverDate);
      return { ok: false, kind: 'rate', status: 429, retryAfter, errorCode, ...base };
    }
    if (response.status >= 500) {
      const retryAfter = readRetryAfter(response.headers.get('retry-after'), serverDate);
      return { ok: false, kind: 'server', status: response.status, retryAfter, errorCode, ...base };
    }
    if (response.status !== 200) {
      return { ok: false, kind: 'http', status: response.status, errorCode, ...base };
    }
    if (!isJson) return { ok: false, kind: 'format', status: 200, ...base };
    if (tooBig) return { ok: false, kind: 'too_big', status: 200, ...base };
    if (!parsed) return { ok: false, kind: 'format', status: 200, ...base };
    return { ok: true, json, ...base };
  } catch {
    return { ok: false, kind: timedOut ? 'timeout' : 'network', ...base };
  } finally {
    timers.clearTimeout(timer);
    // A body left unread is released, never kept open.
    response.body?.cancel?.().catch?.(() => {});
  }
}

/** The body as text, or `null` past `max` bytes (the rest never read). */
async function readBounded(response, max = MAX_BODY_BYTES) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

/** An HTTP date (`Thu, 03 Dec 2026 07:14:55 GMT`) in ms, or `null`. */
export function readHttpDate(value) {
  if (
    typeof value !== 'string' ||
    !/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value.trim())
  ) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** `Retry-After` in ms (seconds or an HTTP date read against the server's). */
export function readRetryAfter(value, serverDate) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Math.min(Number(text), RETRY_AFTER_MAX_SECONDS) * 1000;
  const at = readHttpDate(text);
  if (at !== null && serverDate !== null) return Math.max(0, at - serverDate);
  return null;
}

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * The `errorCode` of an answer (`API_AUTH`, `API_QUOTA`, `SVC_LOC`...), or
 * null. Only a plain code is kept: never the `errorText`, which repeats the key.
 */
export function readErrorCode(json) {
  if (!isObject(json)) return null;
  const code = json.errorCode;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,39}$/.test(code) ? code : null;
}

/** A text from the API, bounded, without control bytes; `''` when absent. */
export function readString(value, max = TEXT_MAX) {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
  if (typeof value !== 'string') return '';
  const clean = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return [...clean].slice(0, max).join('');
}

/**
 * A list as JSON from XML may send it: an array, one object (a list of one),
 * absent or null (empty). `null` when it is something else or too long.
 */
export function readList(value) {
  if (value === undefined || value === null) return [];
  if (isObject(value)) return [value];
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return null;
  return value;
}

/** A boolean field: absent gives `fallback`; `null` when it is something else. */
function readBool(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return null;
}

/** An integer field, or `fallback` when absent; `NaN` when unreadable. */
function readInt(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'number') return Number.isInteger(value) ? value : NaN;
  if (typeof value === 'string' && /^[-+]?\d{1,6}$/.test(value.trim())) return Number(value);
  return NaN;
}

/**
 * A local date and time with its optional `tz`: the Berlin reading, kept only
 * when `tz` is absent, 0, or the offset of Berlin at that time (whatever the
 * schema means by "+/- minutes", both readings then agree). `undefined` when
 * the time is absent, `null` when it cannot be trusted.
 */
export function readStamp(date, time, tz) {
  if (time === undefined || time === null) return undefined;
  const at = readBerlinTime(date, time);
  if (at === null) return null;
  const offset = readInt(tz, 0);
  if (Number.isNaN(offset)) return null;
  if (offset !== 0 && offset !== berlinOffset(at)) return null;
  return at;
}

/** The normalised form of a line, for the filter: "S 8" and "s8" are "S8". */
export const lineKey = (text) =>
  String(text ?? '')
    .replace(/\s+/g, '')
    .toUpperCase();

/** One message (HIM) attached to a board or a departure, or `null`. */
export function readMessage(item) {
  if (!isObject(item)) return null;
  const id = readString(item.id, 80);
  const head = readString(item.head, 300);
  if (!id || !/^[\w:.\-#]{1,80}$/.test(id) || !head) return null;
  const active = readBool(item.act, true);
  if (active === null) return null;
  const priority = readInt(item.priority, null);
  const start = readStamp(item.sDate, item.sTime, undefined);
  const modified = readStamp(item.modDate, item.modTime, undefined);
  const end = readStamp(item.eDate, item.eTime, undefined);
  const categories = readList(item.messageCategory) ?? [];
  const category =
    readString(categories.find(isObject)?.name, 60) || readString(item.category, 60) || '';
  return {
    id,
    head,
    text: readString(item.text ?? item.lead, 900),
    active,
    priority: Number.isInteger(priority) ? priority : null,
    category,
    start: start ?? null,
    modified: modified ?? null,
    end: end ?? null,
  };
}

/** One departure, or `null` when it lacks what places it. */
export function readDeparture(item) {
  if (!isObject(item)) return null;
  const planned = readStamp(item.date, item.time, item.tz);
  if (planned === undefined || planned === null) return null;
  let real = null;
  if (item.rtTime !== undefined && item.rtTime !== null) {
    real = readStamp(item.rtDate ?? item.date, item.rtTime, item.rtTz);
    if (real === null || real === undefined) return null;
  }
  const cancelled = readBool(item.cancelled, false);
  const partCancelled = readBool(item.partCancelled, false);
  const reachable = readBool(item.reachable, true);
  if (cancelled === null || partCancelled === null || reachable === null) return null;
  const products = readList(item.Product);
  if (!products) return null;
  const product =
    products.find(isObject) ?? (isObject(item.ProductAtStop) ? item.ProductAtStop : {});
  const name = readString(item.name, 40);
  const line = readString(product.line ?? product.displayNumber ?? product.num, 20) || name;
  if (!name && !line) return null;
  const messages = [];
  const listed = readList(isObject(item.Messages) ? item.Messages.Message : null);
  if (!listed) return null;
  for (const m of listed) {
    const message = readMessage(m);
    if (message) messages.push(message);
  }
  return {
    ref: readString(isObject(item.JourneyDetailRef) ? item.JourneyDetailRef.ref : '', 200),
    name: name || line,
    line,
    lineKeys: [...new Set([lineKey(line), lineKey(name)].filter(Boolean))],
    category: readString(product.catOutL ?? product.catOut, 40),
    direction: readString(item.direction, 80),
    stop: readString(item.stop, 80),
    stopExtId: readString(item.stopExtId, 12),
    planned,
    real,
    track: readString(item.rtTrack ?? item.track, 12),
    cancelled: cancelled || reachable === false,
    partCancelled,
    messages,
  };
}

/** Codes of a request the RMV could not place: the stop id is unknown or wrong. */
const STOP_UNKNOWN = /^SVC_LOC/;
/** Fields that mark an answer of the timetable server (HAFAS) without `Departure`. */
const HAFAS_MARKS = ['serverVersion', 'dialectVersion', 'planRtTs'];
/** No departure in the window: an empty board. */
const NO_RESULT = /^SVC_NO_RESULT$/;

/**
 * What an error code of the RMV means: `key_refused` (API_AUTH), `quota`
 * (API_QUOTA), `stop_missing` (SVC_LOC...), `empty` (SVC_NO_RESULT),
 * `server` (SVC_* and INT_*: the timetable server failed), `api_error`
 * (another code). The kind of answer it came in matters to the app.
 */
export function errorKind(code) {
  if (code === 'API_AUTH') return 'key_refused';
  if (code === 'API_QUOTA') return 'quota';
  if (STOP_UNKNOWN.test(code)) return 'stop_missing';
  if (NO_RESULT.test(code)) return 'empty';
  if (/^(SVC|INT)_/.test(code)) return 'server';
  return 'api_error';
}

/**
 * A departure board: `{ ok: true, departures, messages, realtimeAt }`
 * (`realtimeAt`: `planRtTs`, the time of the last real-time update, or null),
 * or `{ ok: false, kind, code? }` (`errorKind` of its `errorCode`, `format`,
 * `unreadable`: a departure that cannot be read, never published short).
 */
export function readBoard(json) {
  if (!isObject(json)) return { ok: false, kind: 'format' };
  const code = readErrorCode(json);
  if (json.errorCode !== undefined && code === null) return { ok: false, kind: 'format' };
  if (code) {
    const kind = errorKind(code);
    if (kind === 'empty') return { ok: true, departures: [], messages: [], realtimeAt: null };
    return { ok: false, kind, code };
  }
  // Without `Departure`, an object is an empty board only when it carries a mark of
  // a HAFAS answer; any other JSON (a gateway's error page) is not an answer.
  if (json.Departure === undefined && !HAFAS_MARKS.some((mark) => json[mark] !== undefined)) {
    return { ok: false, kind: 'format' };
  }
  const list = readList(json.Departure);
  const boardMessages = readList(
    json.Message ?? (isObject(json.Messages) ? json.Messages.Message : null),
  );
  if (!list || !boardMessages) return { ok: false, kind: 'format' };
  const departures = [];
  for (const item of list) {
    const departure = readDeparture(item);
    if (!departure) return { ok: false, kind: 'unreadable' };
    departures.push(departure);
  }
  const messages = [];
  for (const item of boardMessages) {
    const message = readMessage(item);
    if (message) messages.push(message);
  }
  let realtimeAt = null;
  if (json.planRtTs !== undefined) {
    // Present but unreadable (a text, a Unix number, another shape): nothing proves
    // the feed is fresh, so nothing is published.
    const at =
      typeof json.planRtTs === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(json.planRtTs)
        ? Date.parse(json.planRtTs)
        : NaN;
    if (!Number.isFinite(at)) return { ok: false, kind: 'format' };
    realtimeAt = at;
  }
  return { ok: true, departures, messages, realtimeAt };
}
