// -----------------------------------------------------------------------------
// The integration: reads the departure board of each watched stop on the RMV
// API, publishes what each one sees (next departures and the disruption
// messages of the board), fires the "new disruption" scene trigger, and tells
// in the status exactly where each stands.
//
// Pace and courtesy toward the RMV (terms of use, §5 b: 600 requests an hour
// and 5,000 a day at most per key):
//   - one request at a time, 2 s at least between the starts of two; one
//     request per watched stop and per round, the disruptions come in the
//     same answer (no other request);
//   - a daily budget (4,000 by default, 5,000 at most) counted per Berlin
//     date and an hourly cap (540 per Berlin clock hour); the count reaches
//     /data before each request, so a restart keeps it; the interval is
//     stretched when the planned rounds would not fit 90 % of the budget;
//   - the period is measured from the start of a round, never shorter than
//     the interval: neither a restart (the time of the last attempt is in
//     /data, written before the round), nor a reconnection, a saved but
//     unchanged configuration, Discovery or the button reads sooner;
//   - a 429, a 5xx or an unexpected answer pauses the reads (bounded, doubled,
//     kept in /data); "quota spent" (API_QUOTA) pauses 1 h, doubled; a refused
//     key (API_AUTH with HTTP 401/403, or in a 200) is never sent again until
//     it changes or the button's retry succeeds (two salted 8-bit prints in
//     /data, never the key).
//
// Never a value without proof: a departure is counted against the time of
// the answer that carries it; a failed, stale or unreadable read publishes
// nothing (never 0), and the status says since when.
//
// Clocks: the decisions (gap, pause, period) use the monotonic clock, read
// once per decision; the wall clock serves /data (restart), the Berlin date
// and hour of the quotas and the times shown.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import {
  BUDGET_SHARE,
  CLOCK_SKEW,
  CONFIG_RETRY_FIRST,
  CONFIG_RETRY_MAX,
  DAY,
  FEATURES,
  FRESH_MESSAGE,
  FALLBACK_DAILY,
  FALLBACK_HOURLY,
  HOURLY_CAP,
  MINUTE,
  MISSING_RETRY,
  PAUSE_429_FIRST,
  PAUSE_5XX_FIRST,
  PAUSE_MAX,
  PAUSE_MIN,
  QUOTA_PAUSE_FIRST,
  REALTIME_STALE,
  REFRESH_MIN,
  REQUEST_GAP,
  RMV_DAILY_LIMIT,
  SCENE_EVENTS_PER_READ,
  SCENE_TEXT_MAX,
  SCENE_TRIGGER,
  SECOND,
  SEEN_KEEP,
  SEEN_MAX,
} from './constants.js';
import { normalizeConfig, watchKey } from './config.js';
import { boardUrl, errorKind, getJson, readBoard } from './rmv.js';
import { buildDevices, isWatchDevice, watchIds } from './devices.js';
import { M, configErrors, failure, formatTime, watchLabel } from './i18n.js';
import { createFileStore } from './store.js';
import { berlinDay, berlinHour, inWindow, nextWindowStart } from './time.js';
import {
  countWithin,
  departureText,
  messageText,
  sortMessages,
  stopDepartures,
  summary,
} from './watch.js';

const SAVE_BOUND = 2 * SECOND;
/** An unreadable /data is read again this often. */
const RELOAD_DELAY = 10 * SECOND;
const GLADYS_BOUND = 10 * SECOND;
const STATUS_MAX = 1500;
const LANGS = ['en', 'fr'];
/** A persisted pause longer than this is not believed. */
const PAUSE_BELIEVED = 2 * PAUSE_MAX;
const PAUSE_KINDS = ['rate', 'server', 'http', 'api_error', 'quota'];
const KEY_PRINT = /^[0-9a-f]{2}$/;
const WATCH_KEY = /^stop[1-4]$/;
const MESSAGE_ID = /^[\w:.\-#]{1,80}$/;

const isTime = (value) => Number.isFinite(value) && value > 0;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const HOUR_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}$/;
/** Counts of the keys used before the current one, kept the same day (A, B, A). */
const OTHERS_MAX = 4;
/** A minute of the Berlin day as "HH:MM". */
const clockText = (minute) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/**
 * One count of /data: `{ bad: true }` when its numbers are out of bounds (the
 * file cannot be trusted), `{ quota: null }` when it is not usable, else
 * `{ quota }`.
 */
function readQuotaEntry(q, tomorrow) {
  if (!q || typeof q !== 'object' || Array.isArray(q) || Object.keys(q).length === 0) {
    return { quota: null };
  }
  const inside = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
  if (!inside(q.count, 2 * RMV_DAILY_LIMIT) || !inside(q.hourCount, 2 * HOURLY_CAP)) {
    return { bad: true };
  }
  if (
    typeof q.day === 'string' &&
    DAY_PATTERN.test(q.day) &&
    // A day after tomorrow is not believed (a wrong clock wrote it).
    q.day <= tomorrow &&
    typeof q.hour === 'string' &&
    HOUR_PATTERN.test(q.hour) &&
    q.hour.slice(0, 10) <= tomorrow &&
    typeof q.key === 'string' &&
    KEY_PRINT.test(q.key)
  ) {
    return {
      quota: { day: q.day, count: q.count, hour: q.hour, hourCount: q.hourCount, key: q.key },
    };
  }
  return { quota: null };
}

export class RmvApp {
  constructor({
    gladys,
    logger = console,
    now = () => Date.now(),
    monotonic = () => performance.now(),
    timers = globalThis,
    store = createFileStore(),
    fetchImpl = (...args) => fetch(...args),
    urls = {},
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.store = store;
    this.fetchImpl = fetchImpl;
    this.urls = urls;

    /** Bumped by every start and stop: an older round goes quiet. */
    this.gen = 0;
    /** Bumped by every connection and disconnection (config retry loop). */
    this.connGen = 0;
    this.config = null;
    this.interval = null;
    this.cycleTimer = null;
    this.reloadTimer = null;
    this.sleeps = new Set();
    this.pendingStart = undefined;
    this.starting = null;

    this.lastRequestMono = -Infinity;
    this.inflight = null;
    /** The monotonic end of the pause of the reads, or null. */
    this.pauseUntilMono = null;
    /** The monotonic time of the last keyed request (button spacing). */
    this.lastKeyedMono = null;
    /** The key the RMV last accepted in this process. */
    this.accepted = null;
    /** Whether the button retries a refused key (it may go once). */
    this.probing = false;
    this.nextDueMono = null;
    this.lastStatus = null;
    this.lastFingerprints = null;
    this.lastKey = undefined;
    this.publishedNames = null;
    /** Whether a round (or the button's retry) runs. */
    this.inRound = false;

    /** Per watch: `{ fingerprint, name }`, what the RMV told of it. */
    this.learnt = new Map();
    /** Per watch: `{ fingerprint, mono }`, an id the RMV does not know (asked again later). */
    this.missing = new Map();
    /** Per watch: `{ fingerprint, dep }`, what the status tells. */
    this.results = new Map();

    this.loaded = false;
    this.storeStatus = 'absent';
    this.persisted = this.emptyState();

    /** The start of the process, and the last round started in it. */
    this.startMono = this.monotonic();
    this.lastAttemptMono = null;
    /** Whether /data tells the last attempt (null: not known yet). */
    this.dataTells = null;
    /** A save to /data failed (the status says so); a slow one is only late. */
    this.saveFailed = false;
    /** Whether the last `persist()` failed, not only came late. */
    this.lastSaveFailed = false;
  }

  emptyState() {
    return {
      salt: randomBytes(16).toString('hex'),
      quota: null,
      refused: null,
      pause: null,
      confirmed: {},
      watches: {},
    };
  }

  // --- Lifecycle -------------------------------------------------------------

  /**
   * A connection to Gladys: read the configuration, then start. A failing
   * `getConfig()` is retried forever, spaced out (5 s doubled up to 5 min),
   * with the status saying so.
   */
  async connected() {
    const conn = ++this.connGen;
    // A new connection: Gladys gets the status again, even unchanged.
    this.lastStatus = null;
    let delay = CONFIG_RETRY_FIRST;
    for (;;) {
      let raw;
      try {
        raw = await this.bounded(() => this.gladys.getConfig());
      } catch (err) {
        if (conn !== this.connGen) return;
        this.logger.warn(
          `Configuration not read (${err?.name ?? 'Error'}); retry in ${delay / SECOND} s`,
        );
        await this.setStatus(
          false,
          M.configRetry({ seconds: Math.round(delay / SECOND) }),
          this.gen,
        );
        await this.sleep(delay);
        if (conn !== this.connGen) return;
        delay = Math.min(delay * 2, CONFIG_RETRY_MAX);
        continue;
      }
      if (conn !== this.connGen) return;
      await this.start(raw);
      return;
    }
  }

  async disconnected() {
    this.connGen += 1;
    await this.stop();
  }

  /**
   * Apply a configuration. Configurations saved in a row apply one after the
   * other, the last one winning.
   */
  start(raw) {
    this.pendingStart = { raw };
    if (!this.starting) {
      this.starting = (async () => {
        try {
          while (this.pendingStart) {
            const { raw: next } = this.pendingStart;
            this.pendingStart = undefined;
            await this.applyConfig(next);
          }
        } finally {
          this.starting = null;
        }
      })();
    }
    return this.starting;
  }

  async stop() {
    this.gen += 1;
    this.cancelTimers();
    await this.persist();
  }

  /** Waits for the start in progress and the request in flight (tests). */
  async idle() {
    while (this.starting || this.inflight) {
      await this.starting;
      await this.inflight;
    }
  }

  cancelTimers() {
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = null;
    if (this.reloadTimer) this.timers.clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
    for (const sleep of this.sleeps) {
      this.timers.clearTimeout(sleep.timer);
      sleep.resolve();
    }
    this.sleeps.clear();
  }

  /** A wait on the injected timers, released at once by a stop. */
  sleep(ms) {
    return new Promise((resolve) => {
      const entry = { resolve };
      entry.timer = this.timers.setTimeout(
        () => {
          this.sleeps.delete(entry);
          resolve();
        },
        Math.max(0, ms),
      );
      this.sleeps.add(entry);
    });
  }

  /**
   * The interval of the rounds, in ms: the one configured, stretched when the
   * planned requests would not fit 90 % of the daily budget or of the hourly cap.
   * With a reading window, only its length is read in a day (one hour more
   * for a day of clock change).
   */
  plannedInterval(config) {
    let seconds = config.refreshSeconds;
    const perRound = config.watches.length;
    if (perRound > 0 && config.key) {
      const window = config.window;
      const length = window ? (window.until - window.from + 1440) % 1440 : 1440;
      const daySeconds = Math.min(86400, (length + (window ? 60 : 0)) * 60);
      const daily = Math.ceil((daySeconds * perRound) / (config.dailyBudget * BUDGET_SHARE));
      const hourly = Math.ceil((3600 * perRound) / (HOURLY_CAP * BUDGET_SHARE));
      seconds = Math.max(seconds, daily, hourly);
    }
    return seconds * SECOND;
  }

  async applyConfig(raw) {
    this.gen += 1;
    const gen = this.gen;
    this.cancelTimers();
    const config = normalizeConfig(raw);
    this.config = config;
    this.interval = this.plannedInterval(config);
    this.load();
    this.scheduleReload(gen);
    for (const error of config.errors) {
      this.logger.warn(`Configuration: field ${error.field} refused (${error.code})`);
    }
    // The key changed since the previous configuration: a refusal or a pause
    // of the old one never holds the new one.
    if (this.lastKey !== undefined && this.lastKey !== config.key) {
      this.persisted.refused = null;
      this.pauseUntilMono = null;
      this.persisted.pause = null;
    }
    this.lastKey = config.key;
    await this.publishDevices();
    if (gen !== this.gen) return;
    if (config.watches.length === 0) {
      const errors = configErrors(config.errors);
      await this.setStatus(
        false,
        { en: `${M.noWatch.en} ${errors.en}`.trim(), fr: `${M.noWatch.fr} ${errors.fr}`.trim() },
        gen,
      );
      return;
    }
    // Forget what the changed watches saw; keep what the others saw.
    const fingerprints = new Map(
      config.watches.map((watch) => [watchKey(watch), this.fingerprint(watch)]),
    );
    for (const map of [this.results, this.learnt, this.missing]) {
      for (const [key, entry] of [...map]) {
        if (entry.fingerprint !== fingerprints.get(key)) map.delete(key);
      }
    }
    if (this.dataTells === null) await this.checkData();
    if (gen !== this.gen) return;
    const changed =
      this.lastFingerprints !== null &&
      JSON.stringify([...fingerprints]) !== JSON.stringify([...this.lastFingerprints]);
    this.lastFingerprints = fingerprints;

    // When is the first round due? One clock read for the decision.
    const wall = this.now();
    const mono = this.monotonic();
    let wait = 0;
    const last = this.persisted.lastAttemptAt;
    if (!changed) {
      if (this.lastAttemptMono !== null) {
        // A round already ran in this process: its monotonic time decides.
        wait = Math.max(0, this.lastAttemptMono + this.interval - mono);
      } else if (!this.dataTells) {
        // /data cannot tell the last attempt: a restart never reads at once.
        wait = Math.max(0, this.startMono + REFRESH_MIN * SECOND - mono);
      } else if (isTime(last)) {
        wait = Math.max(0, last + this.interval - wall);
      }
    }
    const pause = this.persisted.pause;
    if (
      pause &&
      isTime(pause.until) &&
      pause.until > wall &&
      pause.until - wall <= PAUSE_BELIEVED
    ) {
      const until = mono + (pause.until - wall);
      if (this.pauseUntilMono === null || this.pauseUntilMono < until) this.pauseUntilMono = until;
    }
    this.nextDueMono = mono + wait;
    await this.updateStatus(gen);
    if (gen !== this.gen) return;
    this.scheduleCycle(Math.min(wait, this.interval), gen);
  }

  /**
   * Whether /data tells when the RMV was last read: readable, with no date in
   * the future, and writable (checked by writing it back before any read).
   */
  async checkData() {
    const last = this.persisted.lastAttemptAt;
    if (this.storeStatus === 'unreadable') this.dataTells = false;
    else if (isTime(last) && last > this.now()) {
      this.logger.warn('The last attempt in /data is in the future: not believed');
      this.dataTells = false;
    } else {
      // Readable is not enough: a /data that cannot be written would keep an
      // old attempt time and let every restart read. A slow save does not
      // tell either (the safe side), but only a failure is said as one.
      this.dataTells = await this.persist();
      if (this.lastSaveFailed) this.saveFailed = true;
    }
  }

  scheduleCycle(delay, gen) {
    if (gen !== this.gen) return;
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = this.timers.setTimeout(
      () => {
        this.cycleTimer = null;
        this.runCycle(gen).catch((err) => {
          this.logger.error(`Read failed (${err?.name ?? 'Error'})`);
          // Never left without a next round: armed again at the interval.
          if (gen === this.gen && this.config) {
            this.nextDueMono = this.monotonic() + this.interval;
            this.scheduleCycle(this.interval, gen);
          }
        });
      },
      Math.max(0, delay),
    );
  }

  load() {
    if (this.loaded) return;
    this.loaded = true;
    const { status, persisted } = this.readStore();
    this.storeStatus = status;
    if (status === 'unreadable') {
      this.logger.warn(
        'The state file of /data is unreadable: left untouched, running from memory',
      );
    }
    this.persisted = persisted;
  }

  /** One read of /data, checked field by field: `{ status, persisted }`. */
  readStore() {
    let result;
    try {
      result = this.store.load();
    } catch {
      result = { status: 'unreadable', data: {} };
    }
    const data = result.status === 'unreadable' ? {} : (result.data ?? {});
    const persisted = this.emptyState();
    const object = (value) =>
      value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    if (typeof data.salt === 'string' && /^[0-9a-f]{32}$/.test(data.salt)) {
      persisted.salt = data.salt;
    }
    if (isTime(data.lastAttemptAt)) persisted.lastAttemptAt = data.lastAttemptAt;
    const wall = this.now();
    const today = berlinDay(wall);
    const tomorrow = berlinDay(wall + DAY);
    const thisHour = berlinHour(wall);
    const q = object(data.quota);
    const main = readQuotaEntry(q, tomorrow);
    const others = Array.isArray(q.others) ? q.others.slice(0, OTHERS_MAX) : [];
    const kept = others.map((entry) => readQuotaEntry(entry, tomorrow));
    // A count out of bounds: /data cannot be trusted, read as unreadable (the
    // low reserve applies), never thrown away as a count from 0.
    if (main.bad || kept.some((entry) => entry.bad)) {
      return { status: 'unreadable', persisted: this.emptyState() };
    }
    const fresh = (quota) => {
      const next = { ...quota };
      if (next.day < today) Object.assign(next, { day: today, count: 0 });
      if (next.hour < thisHour) Object.assign(next, { hour: thisHour, hourCount: 0 });
      return next;
    };
    if (main.quota) {
      persisted.quota = fresh(main.quota);
      const seen = new Set([main.quota.key]);
      persisted.quota.others = [];
      for (const entry of kept) {
        if (!entry.quota || seen.has(entry.quota.key)) continue;
        seen.add(entry.quota.key);
        persisted.quota.others.push(fresh(entry.quota));
      }
    }
    if (typeof data.refused === 'string' && /^[0-9a-f]{4}$/.test(data.refused)) {
      persisted.refused = data.refused;
    }
    const p = object(data.pause);
    if (Object.keys(p).length > 0) {
      const level = (n) => (Number.isInteger(n) && n >= 0 && n <= 30 ? n : 0);
      persisted.pause = {
        until: isTime(p.until) ? p.until : null,
        kind: PAUSE_KINDS.includes(p.kind) ? p.kind : 'rate',
        status: Number.isInteger(p.status) && p.status >= 100 && p.status <= 599 ? p.status : null,
        level429: level(p.level429),
        level5xx: level(p.level5xx),
        levelQuota: level(p.levelQuota),
      };
    }
    for (const [key, print] of Object.entries(object(data.confirmed))) {
      if (WATCH_KEY.test(key) && typeof print === 'string' && /^[0-9a-f]{32}$/.test(print)) {
        persisted.confirmed[key] = print;
      }
    }
    for (const [key, watch] of Object.entries(object(data.watches))) {
      if (!WATCH_KEY.test(key) || !watch || typeof watch.fingerprint !== 'string') continue;
      const seen = {};
      for (const [id, at] of Object.entries(object(watch.seen)).slice(0, SEEN_MAX)) {
        if (MESSAGE_ID.test(id) && isTime(at)) seen[id] = at;
      }
      persisted.watches[key] = { fingerprint: watch.fingerprint, seen };
    }
    return { status: result.status, persisted };
  }

  /**
   * An unreadable /data is read again every 10 s, one read at a time, on its
   * own timer (never on the path of a read or of the button). Once readable,
   * its state and the memory's are merged on the safe side.
   */
  scheduleReload(gen) {
    if (this.storeStatus !== 'unreadable' || this.reloadTimer || gen !== this.gen) return;
    this.reloadTimer = this.timers.setTimeout(() => {
      this.reloadTimer = null;
      if (gen !== this.gen) return;
      const { status, persisted } = this.readStore();
      if (status === 'unreadable') {
        this.scheduleReload(gen);
        return;
      }
      this.adopt(persisted);
      this.storeStatus = status;
      this.logger.info('The state file of /data is readable again: merged');
      this.persist().catch(() => {});
    }, RELOAD_DELAY);
  }

  /**
   * Takes the state read from /data (and its salt), keeping what memory
   * learnt meanwhile: the larger counts of the day and of the hour, the later
   * pause, a refusal seen in memory, a refusal of the file lifted by a
   * success in memory.
   */
  adopt(file) {
    const mem = this.persisted;
    const config = this.config;
    const wall = this.now();
    const today = berlinDay(wall);
    const thisHour = berlinHour(wall);
    const memFingerprints = new Map(
      (config?.watches ?? []).map((w) => [watchKey(w), this.fingerprint(w)]),
    );
    const before = this.keyPrint(config?.key);
    const refusedBefore = this.refusedPrint(config?.key);
    this.persisted = file;
    const key = config?.key;
    const print = this.keyPrint(key);
    const count = (q, p) => (q && q.key === p && q.day === today ? q.count : 0);
    const hourCount = (q, p) => (q && q.key === p && q.hour === thisHour ? q.hourCount : 0);
    if (key) {
      file.quota = {
        day: today,
        count: Math.max(count(mem.quota, before), count(file.quota, print)),
        hour: thisHour,
        hourCount: Math.max(hourCount(mem.quota, before), hourCount(file.quota, print)),
        key: print,
        others: [...(file.quota?.others ?? []), ...(mem.quota?.others ?? [])]
          .filter(
            (entry, i, all) =>
              entry.key !== print && all.findIndex((e) => e.key === entry.key) === i,
          )
          .slice(0, OTHERS_MAX),
      };
      if (mem.refused && mem.refused === refusedBefore) file.refused = this.refusedPrint(key);
      else if (this.accepted === key) {
        // The RMV accepted the current key in this process: the refusal is old.
        file.refused = null;
      }
    }
    const m = mem.pause;
    const f = file.pause;
    if (m && isTime(m.until) && (!f || !isTime(f.until) || f.until < m.until)) file.pause = m;
    if (isTime(mem.lastAttemptAt) && !(file.lastAttemptAt >= mem.lastAttemptAt)) {
      file.lastAttemptAt = mem.lastAttemptAt;
    }
    // The maps of memory follow the salt of the file.
    for (const watch of config?.watches ?? []) {
      const wkey = watchKey(watch);
      const next = this.fingerprint(watch);
      for (const map of [this.results, this.learnt, this.missing]) {
        const entry = map.get(wkey);
        if (entry && entry.fingerprint === memFingerprints.get(wkey)) entry.fingerprint = next;
      }
      if (mem.confirmed[wkey] === memFingerprints.get(wkey)) file.confirmed[wkey] = next;
      const seen = mem.watches[wkey];
      if (seen && seen.fingerprint === memFingerprints.get(wkey)) {
        const fileSeen = file.watches[wkey];
        const merged = fileSeen && fileSeen.fingerprint === next ? { ...fileSeen.seen } : {};
        for (const [id, at] of Object.entries(seen.seen)) {
          if (!(merged[id] >= at)) merged[id] = at;
        }
        file.watches[wkey] = { fingerprint: next, seen: merged };
      }
      this.lastFingerprints?.set(wkey, next);
    }
  }

  /** A salted fingerprint of a watch: never its id in clear in /data. */
  fingerprint(watch) {
    return createHash('sha256')
      .update(JSON.stringify([this.persisted.salt, 'stop', watch.id]))
      .digest('hex')
      .slice(0, 32);
  }

  /**
   * A salted 8-bit print of a key: enough to tell "another key" after a
   * restart, far too short to find the key back (256 values for any key).
   */
  keyPrint(key) {
    if (!key) return null;
    return createHash('sha256')
      .update(`${this.persisted.salt}\u0000${key}`)
      .digest('hex')
      .slice(0, 2);
  }

  /**
   * The print of a refused key in /data: two 8-bit prints under two labels.
   * Another key typed while the integration was stopped shares both with the
   * refused one once in 65,536 (it is always tried in the process, see
   * `applyConfig`), and 16 bits still cannot tell a key back.
   */
  refusedPrint(key) {
    if (!key) return null;
    const part = (label) =>
      createHash('sha256')
        .update(`${this.persisted.salt}\u0000refused-${label}\u0000${key}`)
        .digest('hex')
        .slice(0, 2);
    return `${part('a')}${part('b')}`;
  }

  /**
   * A call to Gladys, never waited for more than 10 s: a Gladys that does
   * not answer never holds a round. Rejects when late, as a failed call.
   */
  async bounded(fn) {
    let timer;
    const late = new Promise((_, reject) => {
      timer = this.timers.setTimeout(
        () => reject(new Error('Gladys did not answer')),
        GLADYS_BOUND,
      );
    });
    try {
      return await Promise.race([Promise.resolve().then(fn), late]);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  /**
   * Saves /data without ever waiting more than SAVE_BOUND for it: true once
   * written. `lastSaveFailed` tells a failure from a save that is only late
   * (or not attempted: /data unreadable, left untouched); a late save that
   * fails afterwards is a failure, said when it does.
   */
  async persist() {
    this.lastSaveFailed = false;
    if (!this.loaded || this.storeStatus === 'unreadable') return false;
    let timer;
    const bound = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve('late'), SAVE_BOUND);
    });
    const failed = (err) =>
      this.logger.warn(`Saving /data failed (${err?.code ?? err?.name ?? 'Error'})`);
    try {
      const saving = Promise.resolve(this.store.save(this.persisted));
      const outcome = await Promise.race([saving.then(() => 'saved'), bound]);
      if (outcome === 'saved') return true;
      this.logger.warn('Saving /data is slow: going on without waiting');
      saving.catch((err) => {
        failed(err);
        this.saveFailed = true;
      });
      return false;
    } catch (err) {
      failed(err);
      this.lastSaveFailed = true;
      return false;
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  // --- Discovery, button -----------------------------------------------------

  /** The RMV names of the watches learnt so far. */
  names() {
    const names = new Map();
    for (const [key, info] of this.learnt) if (info.name) names.set(key, info.name);
    return names;
  }

  async publishDevices() {
    const config = this.config ?? normalizeConfig(this.gladys.config);
    try {
      const names = this.names();
      this.publishedNames = JSON.stringify([...names]);
      await this.bounded(() =>
        this.gladys.publishDiscoveredDevices(buildDevices(this.gladys, config, names)),
      );
    } catch (err) {
      this.logger.warn(`Discovery not published (${err?.name ?? 'Error'})`);
    }
  }

  /** Discovery: the watches of the configuration, never a read. */
  scan() {
    return this.publishDevices();
  }

  /**
   * The button: what the last read of each watch gave. When the RMV refused
   * the key, it sends one request with it (counted in the budget, 60 s at
   * least after the previous one): a success lifts the refusal. It never
   * reads otherwise.
   */
  async testConnection() {
    const config = this.config;
    if (!config) return M.starting;
    if (!config.key || !this.isRefused() || config.watches.length === 0) {
      return this.composeStatus().message;
    }
    if (this.inRound) return M.busy;
    const last = this.lastKeyedMono;
    if (last !== null && this.monotonic() - last < REFRESH_MIN * SECOND) {
      return this.composeStatus().message;
    }
    const gen = this.gen;
    this.inRound = true;
    this.probing = true;
    try {
      await this.readStops(gen, [config.watches[0]]);
    } finally {
      this.probing = false;
      this.inRound = false;
    }
    await this.persist();
    await this.updateStatus(gen);
    return this.composeStatus().message;
  }

  // --- The read round --------------------------------------------------------

  async runCycle(gen) {
    if (gen !== this.gen) return;
    const mono0 = this.monotonic();
    const left = (this.nextDueMono ?? mono0) - mono0;
    if (left > 0) {
      this.scheduleCycle(Math.min(left + 5, this.interval), gen);
      await this.updateStatus(gen);
      return;
    }
    // Outside the reading window: no request, the devices keep their last
    // values; the round comes at the start of the window, never sooner than
    // the interval after the last one.
    const window = this.config.window;
    const wall = window ? this.now() : null;
    if (window && !inWindow(window, wall)) {
      const start = mono0 + (nextWindowStart(window, wall) - wall);
      const after = this.lastAttemptMono === null ? start : this.lastAttemptMono + this.interval;
      this.nextDueMono = Math.max(start, after);
      this.scheduleCycle(Math.min(this.nextDueMono - mono0 + 5, this.interval), gen);
      await this.updateStatus(gen);
      return;
    }
    // A round (or the button) still running: this one comes right after it.
    if (this.inRound) {
      this.scheduleCycle(SECOND, gen);
      return;
    }
    this.inRound = true;
    try {
      await this.round(gen);
    } finally {
      this.inRound = false;
    }
  }

  /** One round: the board of every watched stop. */
  async round(gen) {
    const start = this.monotonic();
    this.lastAttemptMono = start;
    this.nextDueMono = start + this.interval;
    // The time of the attempt is in /data before the first request.
    this.persisted.lastAttemptAt = this.now();
    // The next round is armed first: neither a slow /data nor a Gladys that
    // does not answer a publication holds it back.
    this.scheduleCycle(this.interval, gen);
    // Only a failure is said: neither a slow save (late, not lost) nor an
    // unreadable /data (left untouched, said on its own).
    await this.persist();
    this.saveFailed = this.lastSaveFailed;
    if (gen !== this.gen) return;
    await this.readStops(gen);
    if (gen !== this.gen) return;
    await this.persist();
    if (this.lastSaveFailed) this.saveFailed = true;
    if (gen !== this.gen) return;
    if (this.publishedNames !== JSON.stringify([...this.names()])) {
      await this.publishDevices();
      if (gen !== this.gen) return;
    }
    await this.updateStatus(gen);
  }

  /** The pause left, in ms (0 when none). */
  pausedFor(mono = this.monotonic()) {
    const until = this.pauseUntilMono;
    return until === null ? 0 : Math.max(0, until - mono);
  }

  isRefused() {
    const print = this.persisted.refused;
    return !!print && print === this.refusedPrint(this.config?.key);
  }

  /** Why the RMV cannot be asked now (before its budget), or null. */
  keyGuard() {
    if (!this.config.key) return 'no_key';
    if (this.isRefused() && !this.probing) return 'key_refused';
    if (this.pausedFor() > 0) return 'paused';
    return null;
  }

  /** Today's and this hour's counts of the key, reset on a new Berlin day, hour, or key. */
  quotaFor(wall = this.now()) {
    const day = berlinDay(wall);
    const hour = berlinHour(wall);
    const print = this.keyPrint(this.config.key);
    let q = this.persisted.quota;
    if (!q || q.key !== print) {
      // The count of a key used earlier the same day comes back with it (A, B, A).
      const others = (q?.others ?? []).filter((entry) => entry.key !== print);
      const back = (q?.others ?? []).find((entry) => entry.key === print);
      if (q)
        others.unshift({
          day: q.day,
          count: q.count,
          hour: q.hour,
          hourCount: q.hourCount,
          key: q.key,
        });
      q = back ?? { day, count: 0, hour, hourCount: 0, key: print };
      q.others = others.slice(0, OTHERS_MAX);
      this.persisted.quota = q;
    }
    // A date before today starts a new day; a later one (the clock went back)
    // keeps counting on it, the safe side. The same for the hour.
    if (q.day < day) Object.assign(q, { day, count: 0 });
    if (q.hour < hour) Object.assign(q, { hour, hourCount: 0 });
    return q;
  }

  /**
   * A request with the key: refused when the budget of the day or the cap of
   * the hour is spent; else counted, and the count saved to /data, before it
   * leaves.
   */
  async keyedCall(url, gen) {
    const q = this.quotaFor();
    // /data unreadable: the counts are not known, a low reserve stands in.
    const lost = this.storeStatus === 'unreadable';
    const dailyLimit = lost
      ? Math.min(this.config.dailyBudget, FALLBACK_DAILY)
      : this.config.dailyBudget;
    const hourlyLimit = lost ? Math.min(HOURLY_CAP, FALLBACK_HOURLY) : HOURLY_CAP;
    if (q.count >= dailyLimit) return { ok: false, kind: 'budget' };
    if (q.hourCount >= hourlyLimit) return { ok: false, kind: 'hourly' };
    q.count += 1;
    q.hourCount += 1;
    // Not written (the status says so): a restart may count the day from less.
    // A slow save (more than 2 s) is only late: not a failure.
    await this.persist();
    if (this.lastSaveFailed) this.saveFailed = true;
    if (gen !== this.gen) return null;
    this.lastKeyedMono = this.monotonic();
    return this.call(url, gen);
  }

  /**
   * One request, when its turn comes: after the one in flight, 2 s after the
   * start of the previous one. `null` when stopped meanwhile. A 429, a 5xx
   * or another unexpected answer pauses the reads, even when the
   * configuration changed while the request was out.
   */
  async call(url, gen) {
    for (;;) {
      if (gen !== this.gen) return null;
      if (this.inflight) {
        await this.inflight;
        continue;
      }
      const wait = this.lastRequestMono + REQUEST_GAP - this.monotonic();
      if (wait > 0) {
        await this.sleep(wait);
        continue;
      }
      break;
    }
    // A pause started meanwhile (a late answer of an older round) holds this one.
    if (this.pausedFor() > 0) return { ok: false, kind: 'paused' };
    this.lastRequestMono = this.monotonic();
    const job = getJson(url, { fetchImpl: this.fetchImpl, timers: this.timers });
    this.inflight = job.then(
      () => {},
      () => {},
    );
    let result;
    try {
      result = classify(await job);
    } finally {
      this.inflight = null;
    }
    // A 400 with a code of its own concerns the stop asked, not the key: no pause of the others.
    const ofTheStop = result.status === 400 && ['server', 'api_error'].includes(result.kind);
    if (!result.ok && !ofTheStop && ['rate', 'server', 'http', 'api_error'].includes(result.kind)) {
      this.startPause(result);
      if (gen !== this.gen) await this.persist();
    }
    return result;
  }

  /** Whether the `Date` of an answer is believable: `{ at }` or `{ kind }`. */
  freshness(answer) {
    const at = answer.serverDate;
    if (at === null || at === undefined) return { kind: 'no_date' };
    const skew = at - this.now();
    if (Math.abs(skew) > CLOCK_SKEW) {
      this.logger.warn('The Date of the RMV answer differs from the local clock: not used');
      return { kind: 'clock', detail: Math.round(skew / MINUTE) };
    }
    return { at };
  }

  /** The RMV answered with the key: the pause and the refusal end. */
  answered() {
    this.accepted = this.config.key;
    this.pauseUntilMono = null;
    this.persisted.pause = null;
    if (this.persisted.refused) {
      this.persisted.refused = null;
      this.logger.info('The access key was accepted again');
    }
  }

  /** An error the RMV gave: refusal, quota, or a pause. */
  apiFailure(read) {
    if (read.kind === 'key_refused') {
      this.persisted.refused = this.refusedPrint(this.config.key);
      this.logger.warn('The RMV refused the access key: not sent again until it changes');
    } else if (read.kind === 'quota') {
      this.startPause({ kind: 'quota' });
      this.logger.warn('The RMV says the quota of the access key is spent');
    } else if (['server', 'api_error'].includes(read.kind)) {
      this.startPause({ kind: read.kind });
    }
  }

  /** Whether the watch's id was found unknown less than 30 min ago. */
  isMissing(watch, mono) {
    const entry = this.missing.get(watchKey(watch));
    // A round within 5 s of the 30 min asks again (rounds come at the interval).
    return !!entry && mono - entry.mono < MISSING_RETRY - 5 * SECOND;
  }

  /** `stop_missing` (unknown id) or the kind of a 400 with another code: that stop only. */
  setMissing(watch, kind = 'stop_missing') {
    this.missing.set(watchKey(watch), {
      fingerprint: this.fingerprint(watch),
      mono: this.monotonic(),
      kind,
    });
    this.logger.warn(
      kind === 'stop_missing'
        ? `Watch ${watchKey(watch)}: the RMV does not know its id`
        : `Watch ${watchKey(watch)}: the RMV answered 400 (${kind}), asked again later`,
    );
  }

  learn(watch, name) {
    const key = watchKey(watch);
    const fingerprint = this.fingerprint(watch);
    const before = this.learnt.get(key);
    const entry =
      before && before.fingerprint === fingerprint ? before : { fingerprint, name: null };
    if (name) entry.name = name;
    this.learnt.set(key, entry);
  }

  confirm(watch) {
    this.persisted.confirmed[watchKey(watch)] = this.fingerprint(watch);
  }

  isConfirmed(watch) {
    return this.persisted.confirmed[watchKey(watch)] === this.fingerprint(watch);
  }

  /** The departure board of each watched stop: one request each. */
  async readStops(gen, watches = this.config.watches) {
    for (const watch of watches) {
      if (gen !== this.gen) return;
      const guard = this.keyGuard();
      if (guard) {
        this.recordFailure(watch, { kind: guard });
        continue;
      }
      if (this.isMissing(watch, this.monotonic())) {
        this.recordFailure(watch, {
          kind: this.missing.get(watchKey(watch)).kind ?? 'stop_missing',
        });
        continue;
      }
      const url = boardUrl(this.config.key, watch.id, this.config.rmvLanguage, this.urls.board);
      const answer = await this.keyedCall(url, gen);
      if (answer === null || gen !== this.gen) return;
      let read = answer.ok ? null : answer;
      let fresh = null;
      if (answer.ok) {
        fresh = this.freshness(answer);
        read = fresh.kind ? fresh : readBoard(answer.json);
        if (fresh.kind === 'no_date') {
          // A refusal or a spent quota is told by its code, with or without a `Date`.
          const coded = readBoard(answer.json);
          if (!coded.ok && ['key_refused', 'quota'].includes(coded.kind)) {
            read = coded;
            fresh = { at: null };
          }
        }
      } else if (['key_refused', 'quota', 'stop_missing'].includes(answer.kind)) {
        // An error code the RMV gave outside a 200: the key reached the RMV.
        fresh = { at: null };
      }
      if (!read.ok) {
        this.logger.warn(`Watch ${watchKey(watch)}: departures not read (${read.kind})`);
        if (fresh && !fresh.kind) this.apiFailure(read);
        // An unknown stop never lifts a refusal: the RMV may check the stop first.
        if (read.kind === 'stop_missing') this.setMissing(watch);
        else if (read.status === 400 && ['server', 'api_error'].includes(read.kind)) {
          this.setMissing(watch, read.kind);
        }
        this.recordFailure(watch, read);
        continue;
      }
      this.answered();
      // The real-time data must be fresh too: a frozen feed publishes nothing.
      if (read.realtimeAt !== null && fresh.at - read.realtimeAt > REALTIME_STALE) {
        this.recordFailure(watch, { kind: 'stale' });
        continue;
      }
      const result = stopDepartures(watch, read, fresh.at);
      // A departure in the board confirms the stop id.
      if (read.departures.length > 0) this.confirm(watch);
      this.learn(watch, result.name);
      // "No departure" is only told for a stop id a departure has confirmed:
      // a mistyped id would read as an empty stop.
      if (read.departures.length === 0 && !this.isConfirmed(watch)) {
        this.recordFailure(watch, { kind: 'stop_unchecked' });
        continue;
      }
      await this.onBoard(watch, result, fresh.at, gen);
    }
  }

  async onBoard(watch, result, at, gen) {
    const { departures, cancelled, messages } = result;
    const count = countWithin(departures);
    const language = this.config.language;
    this.setResult(watch, {
      ok: true,
      readAt: at,
      readMono: this.monotonic(),
      count,
      next: departures[0] ?? null,
      messages: messages.length,
    });
    const ids = watchIds(this.gladys, watch);
    if (this.isCreated(ids) && gen === this.gen) {
      // Every value at every read: a departure gone is replaced by its text
      // "no departure", never left behind.
      const states = [
        {
          device_feature_external_id: ids.feature(FEATURES.NEXT),
          text: departureText(departures[0], at, language, 'next'),
        },
        {
          device_feature_external_id: ids.feature(FEATURES.SECOND),
          text: departureText(departures[1], at, language, 'second'),
        },
        { device_feature_external_id: ids.feature(FEATURES.DEPARTURES), state: count },
        {
          device_feature_external_id: ids.feature(FEATURES.SUMMARY),
          text: summary(departures, at, language, cancelled),
        },
        { device_feature_external_id: ids.feature(FEATURES.DISRUPTIONS), state: messages.length },
        {
          device_feature_external_id: ids.feature(FEATURES.DISRUPTION_TEXT),
          text: messageText(messages, language),
        },
      ];
      try {
        await this.bounded(() => this.gladys.publishStates(states));
      } catch (err) {
        this.logger.warn(
          `Watch ${watchKey(watch)}: departures not published (${err?.name ?? 'Error'})`,
        );
      }
    }
    if (gen !== this.gen) return;
    await this.announceNew(watch, messages, at, gen);
  }

  isCreated(ids) {
    return !!this.gladys.devices?.some((device) => device.external_id === ids.device);
  }

  /**
   * The scene trigger: a disruption message seen for the first time at this
   * stop whose start (or last change) is known and within the 24 h before the
   * read. The first read of a watch (or of a changed one, or after an
   * unreadable /data) only learns what is there.
   */
  async announceNew(watch, messages, at, gen) {
    const key = watchKey(watch);
    const fingerprint = this.fingerprint(watch);
    const wall = this.now();
    const previous = this.persisted.watches[key];
    const baseline = !previous || previous.fingerprint !== fingerprint;
    const seen = baseline ? {} : previous.seen;
    const fresh = [];
    if (!baseline) {
      for (const message of sortMessages(messages)) {
        if (seen[message.id] !== undefined) continue;
        const since = [message.start, message.modified].filter(
          (t) => t !== null && t <= at + 5 * MINUTE,
        );
        if (since.some((t) => at - t <= FRESH_MESSAGE)) fresh.push(message);
      }
    }
    for (const message of messages) seen[message.id] = wall;
    // Bounded: entries not seen for 7 days go, then the oldest past SEEN_MAX.
    const kept = Object.entries(seen)
      .filter(([, when]) => wall - when <= SEEN_KEEP)
      .sort((a, b) => b[1] - a[1])
      .slice(0, SEEN_MAX);
    this.persisted.watches[key] = { fingerprint, seen: Object.fromEntries(kept) };
    // The ids reach /data before the events leave: a process killed while
    // sending never announces them a second time.
    if (fresh.length > 0) await this.persist();
    const device = watchIds(this.gladys, watch).device;
    for (const message of fresh.slice(0, SCENE_EVENTS_PER_READ)) {
      if (gen !== this.gen) return;
      try {
        await this.bounded(() =>
          this.gladys.publishSceneEvent(SCENE_TRIGGER, sceneData(device, message)),
        );
      } catch (err) {
        this.logger.warn(`Watch ${key}: scene event not sent (${err?.name ?? 'Error'})`);
      }
    }
  }

  setResult(watch, value) {
    this.results.set(watchKey(watch), { fingerprint: this.fingerprint(watch), dep: value });
  }

  recordFailure(watch, result) {
    const before = this.results.get(watchKey(watch));
    const kept = before && before.fingerprint === this.fingerprint(watch) ? before.dep : null;
    this.setResult(watch, {
      ok: false,
      failure: { kind: result.kind, status: result.status, detail: result.detail },
      // The last success, for the status: data from then.
      lastOkAt: kept?.ok ? kept.readAt : (kept?.lastOkAt ?? null),
      lastOkMono: kept?.ok ? kept.readMono : (kept?.lastOkMono ?? null),
    });
  }

  startPause(result) {
    const pause = this.persisted.pause ?? {
      until: null,
      kind: null,
      status: null,
      level429: 0,
      level5xx: 0,
      levelQuota: 0,
    };
    const wall = this.now();
    let duration;
    if (result.kind === 'quota') {
      pause.levelQuota = Math.min(pause.levelQuota + 1, 30);
      duration = QUOTA_PAUSE_FIRST * 2 ** (pause.levelQuota - 1);
    } else if (result.kind === 'rate') {
      pause.level429 = Math.min(pause.level429 + 1, 30);
      duration = PAUSE_429_FIRST * 2 ** (pause.level429 - 1);
    } else {
      pause.level5xx = Math.min(pause.level5xx + 1, 30);
      duration = PAUSE_5XX_FIRST * 2 ** (pause.level5xx - 1);
    }
    if (Number.isFinite(result.retryAfter) && result.retryAfter > duration) {
      duration = result.retryAfter;
    }
    duration = Math.min(PAUSE_MAX, Math.max(PAUSE_MIN, duration));
    pause.kind = result.kind;
    pause.status = Number.isInteger(result.status) ? result.status : null;
    const mono = this.monotonic();
    // A shorter pause never replaces a longer one.
    this.pauseUntilMono = Math.max(this.pauseUntilMono ?? 0, mono + duration);
    pause.until = wall + (this.pauseUntilMono - mono);
    this.persisted.pause = pause;
  }

  // --- Status ----------------------------------------------------------------

  /** Departures older than this are said stale: 3 intervals, 5 minutes at least. */
  staleAfter() {
    return Math.max(3 * this.interval, 5 * MINUTE);
  }

  composeStatus() {
    const config = this.config;
    if (!config) return { connected: false, message: M.starting };
    const lines = { en: [], fr: [] };
    const push = (en, fr) => {
      lines.en.push(en);
      lines.fr.push(fr);
    };
    const mono = this.monotonic();
    const wall = this.now();
    const toWall = (m) => wall + (m - mono);
    const staleAfter = this.staleAfter();
    // Outside the reading window the last values are kept on purpose: not stale.
    const outside = !inWindow(config.window, wall);
    const isStale = (readMono) => !outside && mono - readMono > staleAfter;
    let anyOk = false;
    const paused = this.pausedFor(mono);
    if (paused > 0) {
      const kind = this.persisted.pause?.kind ?? 'rate';
      const status = this.persisted.pause?.status ?? null;
      push(
        `RMV: ${failure(kind, status, 'en')}; paused until ${formatTime(wall + paused, 'en')}.`,
        `RMV : ${failure(kind, status, 'fr')} ; en pause jusqu'à ${formatTime(wall + paused, 'fr')}.`,
      );
    }
    if (!config.key) {
      push(`RMV: ${failure('no_key', null, 'en')}.`, `RMV : ${failure('no_key', null, 'fr')}.`);
    } else {
      if (this.isRefused()) {
        push(
          `RMV: ${failure('key_refused', null, 'en')}.`,
          `RMV : ${failure('key_refused', null, 'fr')}.`,
        );
      }
      const q = this.persisted.quota;
      const print = this.keyPrint(config.key);
      const used = q && q.day === berlinDay(wall) && q.key === print ? q.count : 0;
      push(
        `RMV access key: ${used} of ${config.dailyBudget} requests today (Berlin date).`,
        `Clé d'accès RMV : ${used} requêtes sur ${config.dailyBudget} aujourd'hui (date de Berlin).`,
      );
    }
    if (config.window) {
      const range = `${clockText(config.window.from)}–${clockText(config.window.until)}`;
      if (outside) {
        push(
          `Outside the reading window (${range}, Berlin time): no request to the RMV; the devices keep their last values, with the time of their read.`,
          `Hors de la plage de lecture (${range}, heure de Berlin) : aucune requête au RMV ; les appareils gardent leurs dernières valeurs, avec l'heure de leur lecture.`,
        );
      } else {
        push(
          `Reading window ${range} (Berlin time).`,
          `Plage de lecture ${range} (heure de Berlin).`,
        );
      }
    }
    const why = (f) => {
      const text = { en: failure(f.kind, f.status, 'en'), fr: failure(f.kind, f.status, 'fr') };
      if (f.kind === 'clock' && Number.isFinite(f.detail)) {
        text.en += ` (${f.detail > 0 ? '+' : ''}${f.detail} min)`;
        text.fr += ` (${f.detail > 0 ? '+' : ''}${f.detail} min)`;
      }
      return text;
    };
    const names = this.names();
    for (const watch of config.watches) {
      const key = watchKey(watch);
      const name = {
        en: watchLabel(watch, 'en', names.get(key)),
        fr: watchLabel(watch, 'fr', names.get(key)),
      };
      const dep = this.results.get(key)?.dep ?? null;
      let text;
      if (!dep) text = { en: 'not read yet', fr: 'pas encore lu' };
      else if (dep.ok) {
        const stale = isStale(dep.readMono);
        if (!stale) anyOk = true;
        const next = dep.next
          ? {
              en: `next in ${dep.next.minutes} min (${dep.next.label})`,
              fr: `prochain dans ${dep.next.minutes} min (${dep.next.label})`,
            }
          : { en: 'no departure', fr: 'aucun départ' };
        text = {
          en: `${next.en}, ${dep.count} departure(s) within 30 min, ${dep.messages} disruption(s), read ${formatTime(dep.readAt, 'en')}${stale ? ' (stale)' : ''}`,
          fr: `${next.fr}, ${dep.count} départ(s) dans les 30 min, ${dep.messages} perturbation(s), lu ${formatTime(dep.readAt, 'fr')}${stale ? ' (périmé)' : ''}`,
        };
      } else {
        const w = why(dep.failure);
        const s =
          dep.lastOkAt !== null
            ? {
                en: `; last data ${formatTime(dep.lastOkAt, 'en')}${isStale(dep.lastOkMono) ? ', stale' : ''}, nothing published since`,
                fr: ` ; dernières données ${formatTime(dep.lastOkAt, 'fr')}${isStale(dep.lastOkMono) ? ', périmées' : ''}, rien publié depuis`,
              }
            : { en: '; no data yet', fr: ' ; pas encore de données' };
        text = { en: `${w.en}${s.en}`, fr: `${w.fr}${s.fr}` };
      }
      push(`${name.en}: ${text.en}.`, `${name.fr} : ${text.fr}.`);
    }
    // Devices of ids no longer watched: never updated again.
    const current = new Set(config.watches.map((w) => watchIds(this.gladys, w).device));
    const old = (this.gladys.devices ?? []).filter(
      (d) => isWatchDevice(this.gladys, d?.external_id) && !current.has(d.external_id),
    );
    if (old.length > 0) {
      const list = old.map((d) => d.name).join(', ');
      push(
        `Not updated any more (no longer in the configuration), delete in Gladys: ${list}.`,
        `Plus mis à jour (retiré de la configuration), à supprimer dans Gladys : ${list}.`,
      );
    }
    if (this.interval > config.refreshSeconds * SECOND) {
      const seconds = Math.round(this.interval / SECOND);
      push(
        `Reads every ${seconds} s (not ${config.refreshSeconds} s) to fit the daily budget of the key.`,
        `Lectures toutes les ${seconds} s (pas ${config.refreshSeconds} s) pour tenir le budget quotidien de la clé.`,
      );
    }
    if (this.nextDueMono !== null) {
      push(
        `Next read ${formatTime(toWall(this.nextDueMono), 'en')}.`,
        `Prochaine lecture ${formatTime(toWall(this.nextDueMono), 'fr')}.`,
      );
    }
    if (config.errors.length > 0) {
      const errors = configErrors(config.errors);
      push(`Configuration: ${errors.en}.`, `Configuration : ${errors.fr}.`);
    }
    if (this.dataTells === false && this.lastAttemptMono === null) {
      push(
        '/data does not tell when the RMV was last read: the first read waits 60 s after the start.',
        '/data ne dit pas quand le RMV a été lu : la première lecture attend 60 s après le démarrage.',
      );
    }
    if (this.saveFailed) {
      push(
        'The state could not be written in /data: a restart may read sooner than the interval and count the requests of the day from 0.',
        "L'état n'a pas pu être écrit dans /data : un redémarrage peut lire plus tôt que l'intervalle et recompter les requêtes du jour depuis 0.",
      );
    }
    if (this.storeStatus === 'unreadable') {
      push(
        `The state file of /data is unreadable: left untouched, the integration runs from memory (requests limited to ${FALLBACK_DAILY} a day and ${FALLBACK_HOURLY} an hour until it is readable).`,
        `Le fichier d'état de /data est illisible : laissé tel quel, l'intégration tourne en mémoire (requêtes limitées à ${FALLBACK_DAILY} par jour et ${FALLBACK_HOURLY} par heure tant qu'il est illisible).`,
      );
    }
    const message = {};
    for (const lang of LANGS) {
      message[lang] = [...lines[lang].join(' ')].slice(0, STATUS_MAX).join('');
    }
    return { connected: anyOk, message };
  }

  async updateStatus(gen) {
    const { connected, message } = this.composeStatus();
    await this.setStatus(connected, message, gen);
  }

  async setStatus(connected, message, gen) {
    if (gen !== this.gen) return;
    const key = JSON.stringify([connected, message]);
    if (key === this.lastStatus) return;
    try {
      await this.bounded(() => this.gladys.setConnectionStatus(connected, message));
      this.lastStatus = key;
    } catch (err) {
      this.logger.warn(`Status not published (${err?.name ?? 'Error'})`);
    }
  }
}

/**
 * What a failed answer means, from its HTTP status and its `errorCode`:
 * API_AUTH is a refused key only with HTTP 401 or 403 (a 400 or a 5xx with
 * it is not); API_QUOTA the quota; SVC_LOC an unknown stop; SVC_NO_RESULT an
 * empty board; anything else keeps its HTTP kind (a pause).
 */
export function classify(answer) {
  if (answer.ok || !answer.errorCode) return answer;
  const kind = errorKind(answer.errorCode);
  const { serverDate, status } = answer;
  if (kind === 'key_refused') {
    return [401, 403].includes(status) ? { ok: false, kind, status, serverDate } : answer;
  }
  if (kind === 'quota') return { ok: false, kind, status, serverDate };
  if (answer.kind !== 'http') return answer;
  if (kind === 'stop_missing') return { ok: false, kind, status, serverDate };
  if (kind === 'empty') return { ok: true, json: { errorCode: 'SVC_NO_RESULT' }, serverDate };
  if (kind === 'server') return { ok: false, kind: 'server', status, serverDate };
  return { ok: false, kind: 'api_error', status, serverDate };
}

/** The flat data of the scene trigger (≤ 30 keys, texts bounded). */
export function sceneData(device, message) {
  const text = (value) => [...String(value ?? '')].slice(0, SCENE_TEXT_MAX).join('');
  return {
    device,
    message_id: text(message.id),
    head: text(message.head),
    text: text(message.text),
    category: text(message.category),
    priority: Number.isInteger(message.priority) ? message.priority : null,
  };
}
