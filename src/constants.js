// -----------------------------------------------------------------------------
// The fixed values of the integration: the RMV timetable API ("RMV-Auskunft-
// API", HAFAS ReST `hapi`), the quotas of its terms of use, the bounds of what
// is read, and the keys shared with the manifest.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

/** The version of the package (the release bumps it): the User-Agent follows. */
export const VERSION = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;

/** The departure board of one stop (HAFAS ReST, dialect 2.39 on 2026-12-03). */
export const BOARD_URL = 'https://www.rmv.de/hapi/departureBoard';

/** An honest User-Agent naming the integration, never a browser's. */
export const USER_AGENT = `gladys-rhein-main-transit/${VERSION} (+https://github.com/LM1LC3N7/gladys-rhein-main-transit)`;

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** One request at a time, 2 s at least between the starts of two. */
export const REQUEST_GAP = 2 * SECOND;
/** One request never lasts longer (connection, answer and body). */
export const REQUEST_TIMEOUT = 15 * SECOND;
/** A body larger than this is cut before it is read in full (memory bound). */
export const MAX_BODY_BYTES = 1024 * 1024;
/** Items read per answer at most; a longer list is refused (never cut). */
export const MAX_ITEMS = 300;
/** Departures asked per board, and the minutes it covers. */
export const BOARD_JOURNEYS = 30;
export const BOARD_DURATION = 90;

/** The read interval of the departures, in seconds (config `refresh_seconds`). */
export const REFRESH_DEFAULT = 120;
export const REFRESH_MIN = 60;
export const REFRESH_MAX = 900;

/**
 * The terms of use of the RMV API (§5 b, read on 2026-12-03): 600 single
 * requests an hour and 5,000 a day at most, per access key. The integration
 * keeps its own budget under both: a daily budget (config `daily_budget`,
 * 4,000 by default, 5,000 at most) and a fixed hourly cap.
 */
export const RMV_DAILY_LIMIT = 5000;
export const RMV_HOURLY_LIMIT = 600;
export const BUDGET_DEFAULT = 4000;
export const BUDGET_MIN = 200;
export const BUDGET_MAX = RMV_DAILY_LIMIT;
/** Requests per Berlin clock hour at most (90 % of the RMV limit). */
export const HOURLY_CAP = 540;
/** With /data unreadable the counts are unknown: a low reserve per day and per hour. */
export const FALLBACK_DAILY = 200;
export const FALLBACK_HOURLY = 40;
/** The planned rounds use at most this share of the budget (room for the button). */
export const BUDGET_SHARE = 0.9;

/** A stop the RMV does not know is asked again after this. */
export const MISSING_RETRY = 30 * MINUTE;

/** Pauses after a 429 and a server error, doubled each time, bounded. */
export const PAUSE_429_FIRST = 2 * MINUTE;
export const PAUSE_5XX_FIRST = MINUTE;
export const PAUSE_MIN = MINUTE;
export const PAUSE_MAX = 6 * HOUR;
/** The RMV says the quota of the key is spent (API_QUOTA): 1 h, doubled, 6 h at most. */
export const QUOTA_PAUSE_FIRST = HOUR;

/** `getConfig()` failing on a connection: retried forever, spaced out. */
export const CONFIG_RETRY_FIRST = 5 * SECOND;
export const CONFIG_RETRY_MAX = 5 * MINUTE;

/**
 * A server `Date` further than this from the local clock is not believed: the
 * local clock is wrong, or the answer is an old copy. Nothing is published.
 */
export const CLOCK_SKEW = 5 * MINUTE;
/** Real-time data (`planRtTs`) older than this at the time of the answer: a frozen feed. */
export const REALTIME_STALE = 15 * MINUTE;
/** Departures counted on the counter: within this window. */
export const WINDOW_MINUTES = 30;
/** A departure further than this is ignored (an absurd time). */
export const HORIZON = 3 * HOUR;
/** A departure up to this much in the past is "due" (0 min). */
export const LEAVING_GRACE = MINUTE;

/** Disruption ids remembered per stop (scene trigger), and for how long. */
export const SEEN_MAX = 500;
export const SEEN_KEEP = 7 * DAY;
/** Scene events fired per stop and per read, at most. */
export const SCENE_EVENTS_PER_READ = 10;
/** A disruption is announced when it started (or changed) within this before the read. */
export const FRESH_MESSAGE = DAY;

/** Watched stops (one Gladys device each). */
export const STOP_SLOTS = [1, 2, 3, 4];
export const LINES_MAX = 8;
export const NAME_MAX = 60;
/** A stop id of the RMV (HAFAS `extId`, e.g. 3000010 for Frankfurt (Main) Hauptbahnhof). */
export const STOP_ID = /^\d{6,9}$/;
/** A line as typed by the user ("S8", "U4", "51", "RE30", "X17"). */
export const LINE_PATTERN = /^[A-Za-z0-9]{1,8}$/;
/** An access key (letters, digits, dashes; never echoed, never logged). */
export const KEY_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

/** Counters are bounded. */
export const COUNT_MAX = MAX_ITEMS;
/** The texts published on the device, in characters. */
export const SUMMARY_MAX = 600;
export const MESSAGE_TEXT_MAX = 600;
/** The texts handed to a scene (the core accepts 1000 characters). */
export const SCENE_TEXT_MAX = 900;

export const KIND = 'stop';
export const FEATURES = Object.freeze({
  NEXT: 'next',
  SECOND: 'second',
  DEPARTURES: 'departures',
  SUMMARY: 'summary',
  DISRUPTIONS: 'disruptions',
  DISRUPTION_TEXT: 'disruption_text',
});

export const ACTIONS = Object.freeze({ TEST: 'test' });
export const SCENE_TRIGGER = 'new_disruption';

/** The time zone of the RMV: its API gives local times without offset. */
export const TIME_ZONE = 'Europe/Berlin';

export const STATE_FILE = '/data/rmv-state.json';
