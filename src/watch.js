// -----------------------------------------------------------------------------
// What a watched stop sees: its departures in a departure board (its line
// filter), the minutes to wait counted against the time of the answer, its
// disruption messages, and the texts of the device. Pure functions, no clock
// read.
// -----------------------------------------------------------------------------

import {
  HORIZON,
  LEAVING_GRACE,
  MESSAGE_TEXT_MAX,
  MINUTE,
  SUMMARY_MAX,
  WINDOW_MINUTES,
} from './constants.js';
import { formatClock, t } from './i18n.js';

function place(at, time) {
  const ahead = time - at;
  if (ahead < -LEAVING_GRACE || ahead > HORIZON) return null;
  return Math.max(0, Math.floor(ahead / MINUTE));
}

const byTime = (a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The departures of a watch in a board read at `at` (the `Date` of the
 * answer): `{ departures, cancelled, name, messages }`. A cancelled departure
 * is never one (counted apart); a departure without real-time data keeps its
 * timetable time and says so. The messages are those of the board and of the
 * departures kept by the filter, active ones only, without duplicates.
 */
export function stopDepartures(watch, board, at) {
  const lines = new Set(watch.lines);
  const departures = [];
  const messages = new Map();
  let cancelled = 0;
  let name = null;
  for (const m of board.messages) if (m.active) messages.set(m.id, m);
  for (const [index, dep] of board.departures.entries()) {
    name = name ?? (dep.stop || null);
    if (lines.size > 0 && !dep.lineKeys.some((key) => lines.has(key))) continue;
    for (const m of dep.messages) if (m.active && !messages.has(m.id)) messages.set(m.id, m);
    const time = dep.real ?? dep.planned;
    const minutes = place(at, time);
    if (minutes === null) continue;
    if (dep.cancelled) {
      if (minutes < WINDOW_MINUTES) cancelled += 1;
      continue;
    }
    departures.push({
      id: dep.ref || `${dep.line}-${dep.planned}-${index}`,
      at: time,
      minutes,
      due: minutes === 0,
      label: dep.name,
      headsign: dep.direction,
      track: dep.track,
      delay: dep.real === null ? null : Math.round((dep.real - dep.planned) / MINUTE),
      scheduled: dep.real === null,
    });
  }
  departures.sort(byTime);
  return { departures, cancelled, name, messages: [...messages.values()] };
}

/** The departures counted on the counter: within the next 30 minutes. */
export const countWithin = (departures) =>
  departures.filter((d) => d.minutes < WINDOW_MINUTES).length;

const bound = (text, max) => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
};

const groupLabel = (d) => (d.headsign ? `${d.label} → ${d.headsign}` : d.label);

/**
 * The summary text: the read time (so that a summary left behind by a
 * failed read shows its age), then the departures by line and direction:
 * `"08:14 · S8 → Wiesbaden Hauptbahnhof 3, 18 min · U4 → Enkheim 6 min"`.
 */
export function summary(departures, at, language, cancelled = 0) {
  const head = formatClock(at);
  const tail = cancelled > 0 ? ` · ${t(language, 'cancelledCount', { count: cancelled })}` : '';
  if (departures.length === 0)
    return bound(`${head} · ${t(language, 'noDeparture')}${tail}`, SUMMARY_MAX);
  const shown = departures.filter((d) => d.minutes < WINDOW_MINUTES);
  if (shown.length === 0) {
    const first = departures[0];
    return bound(
      `${head} · ${t(language, 'nextIn', { label: groupLabel(first), minutes: first.minutes })}${tail}`,
      SUMMARY_MAX,
    );
  }
  const groups = new Map();
  for (const d of shown) {
    const key = `${d.label}\u0000${d.headsign}`;
    if (!groups.has(key)) groups.set(key, { label: groupLabel(d), minutes: [] });
    const group = groups.get(key);
    if (group.minutes.length < 3) group.minutes.push(d.minutes);
  }
  const parts = [...groups.values()].map((g) => `${g.label} ${g.minutes.join(', ')} min`);
  return bound(`${head} · ${parts.join(' · ')}${tail}`, SUMMARY_MAX);
}

/**
 * The text of the next or the following departure, with its clock time (so
 * that a text left behind by a failed read still tells the truth):
 * `"S8 → Wiesbaden Hauptbahnhof in 4 min (08:18, +2 min, track 103)"`.
 * Without that departure: `"No following departure (read 08:05)"`, never a number.
 */
export function departureText(d, at, language, which = 'next') {
  if (!d) {
    return t(language, which === 'next' ? 'noNext' : 'noSecond', { clock: formatClock(at) });
  }
  const label = groupLabel(d);
  const notes = [formatClock(d.at)];
  if (d.delay !== null && d.delay !== 0) notes.push(`${d.delay > 0 ? '+' : ''}${d.delay} min`);
  if (d.scheduled) notes.push(t(language, 'scheduled'));
  if (d.track) notes.push(t(language, 'track', { track: d.track }));
  const clock = notes.join(', ');
  return bound(
    d.due
      ? t(language, 'due', { label, clock })
      : t(language, 'departsIn', { label, minutes: d.minutes, clock }),
    SUMMARY_MAX,
  );
}

/** The messages sorted: the most important first (lower priority value), then by id. */
export function sortMessages(messages) {
  return [...messages].sort(
    (a, b) =>
      (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** The disruption text of the device: the first message, and how many more. */
export function messageText(messages, language) {
  if (messages.length === 0) return t(language, 'noDisruption');
  const [top] = sortMessages(messages);
  const more =
    messages.length > 1
      ? ` (${t(language, 'moreDisruptions', { count: messages.length - 1 })})`
      : '';
  return bound(`${top.head}${more}`, MESSAGE_TEXT_MAX);
}
