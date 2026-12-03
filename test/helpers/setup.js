// -----------------------------------------------------------------------------
// The app against the SDK's fake Gladys, a scripted RMV and a virtual clock
// (gladys-testkit `testClock`: each clock read moves 1 µs, timers fire only
// through `advance`). The RMV answers through a `world(call, api)` function:
// a JSON body (200, dated by the virtual clock), a Response, 'timeout'
// (never answers), 'network' (refused), or a promise of one of them.
//
// The departure boards are built after the published schema of the API
// (`rest-2.39.xsd`, attributes as JSON fields) and the error answer seen live
// on 2026-12-03 (HTTP 401, `errorCode: "API_AUTH"`): no real key in this
// project.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { RmvApp } from '../../src/app.js';
import { normalizeConfig } from '../../src/config.js';
import { buildDevices } from '../../src/devices.js';
import { createMemoryStore } from '../../src/store.js';
import { berlinOffset, berlinParts } from '../../src/time.js';
import { settle, testClock } from '../kit/clock.mjs';

export const SELECTOR = 'rmv';
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/** A test key only (never a real one). */
export const KEY = 'test-0b7c9e2a41d34f5a8c6e';

/** Thursday 2026-12-03, 08:14:55 in Frankfurt (CET, UTC+1). */
export const START = Date.parse('2026-12-03T07:14:55Z');

export const HOME = { access_key: KEY, stop1_id: '3000010' };

/** The time `begin` lets the first round run. */
export const BEGIN = 20 * SECOND;

const pad = (n) => String(n).padStart(2, '0');
/** The local Berlin date and time of `ms`, as the API sends them. */
export const localDate = (ms) => {
  const p = berlinParts(ms);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
};
export const localTime = (ms) => {
  const p = berlinParts(ms);
  return `${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
};

/** A feature id and a device id. */
export const F = (slot, id, key) => `ext:${SELECTOR}:stop:${slot}-${id}:${key}`;
export const D = (slot, id) => `ext:${SELECTOR}:stop:${slot}-${id}`;

/**
 * One departure of the board, planned `minutes` ahead of `now`, with a
 * real-time time `delay` minutes later (null: no real-time data).
 */
export function departure(now, minutes, over = {}) {
  const { delay = 0, line = 'S8', direction = 'Wiesbaden Hauptbahnhof', ...rest } = over;
  const planned = now + minutes * MINUTE;
  const dep = {
    JourneyDetailRef: { ref: `1|${line}|${Math.round(minutes)}|80|3122026` },
    JourneyStatus: 'P',
    ProductAtStop: { name: line, line, catOut: 'S', catOutL: 'S-Bahn' },
    Product: [
      {
        name: line,
        internalName: line,
        displayNumber: line,
        num: '35842',
        line,
        catOut: 'S',
        catOutS: 's',
        catOutL: 'S-Bahn',
        operator: 'DB Regio AG S-Bahn Rhein-Main',
      },
    ],
    name: line,
    type: 'ST',
    stop: 'Frankfurt (Main) Hauptbahnhof tief',
    stopid: 'A=1@O=Frankfurt (Main) Hauptbahnhof tief@X=8663785@Y=50107149@U=80@L=3000010@',
    stopExtId: '3000010',
    prognosisType: 'PROGNOSED',
    time: localTime(planned),
    date: localDate(planned),
    tz: berlinOffset(planned),
    track: '103',
    reachable: true,
    direction,
    directionFlag: '1',
  };
  if (delay !== null) {
    const real = planned + delay * MINUTE;
    Object.assign(dep, {
      rtTime: localTime(real),
      rtDate: localDate(real),
      rtTz: berlinOffset(real),
      rtTrack: '103',
    });
  }
  return { ...dep, ...rest };
}

/** One HIM message, started `ago` minutes before `now`. */
export function message(id, now, over = {}) {
  const { ago = 10, ...rest } = over;
  const start = now - ago * MINUTE;
  return {
    affectedProduct: [{ name: 'S8', line: 'S8' }],
    messageCategory: [{ id: 2, name: 'Bauarbeiten' }],
    id: String(id),
    act: true,
    head: `Synthetic disruption ${id}`,
    text: 'Trains run with delays between Frankfurt and Wiesbaden.',
    priority: 50,
    sTime: localTime(start),
    sDate: localDate(start),
    eTime: '23:59:00',
    eDate: '2026-12-31',
    modTime: localTime(start),
    modDate: localDate(start),
    ...rest,
  };
}

/** A departure board dated `now` (`planRtTs` 30 s before). */
export function board(now, departures, over = {}) {
  return {
    Departure: departures,
    TechnicalMessages: { TechnicalMessage: [{ value: 'test', key: 'requestTime' }] },
    serverVersion: '2.39.1',
    dialectVersion: '2.39',
    planRtTs: new Date(now - 30 * SECOND).toISOString().replace(/\.\d{3}Z$/, '+00:00'),
    requestId: 'test',
    ...over,
  };
}

/** An error answer as the API sends it (the text repeats the key, as live). */
export function apiError(code, status = 400, key = KEY) {
  return json(
    {
      serverVersion: '2.39.1',
      dialectVersion: '2.39',
      errorCode: code,
      errorText: `access denied for ${key} on departureBoard identified by departureBoard`,
      requestId: 'default-request-id',
    },
    { status },
  );
}

export function json(body, { status = 200, date, headers = {} } = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=UTF-8',
      ...(date === null || date === undefined ? {} : { date: new Date(date).toUTCString() }),
      ...headers,
    },
  });
}

const abortable = (signal, kind) =>
  new Promise((_, reject) => {
    if (kind === 'network') reject(new TypeError('fetch failed'));
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });

/** The default RMV: an S8 in 4 min (+1), an U4 in 11 min, one board message. */
export function defaultWorld(call, api) {
  const now = api.clock.now();
  return board(now, [
    departure(now, 4, { delay: 1 }),
    departure(now, 11, { line: 'U4', direction: 'Enkheim' }),
  ]);
}

/** A scripted RMV: every request is recorded with the virtual time. */
export function createApi(world = defaultWorld) {
  const api = { world, calls: [], open: 0, peak: 0, clock: null };
  api.fetch = async (url, init) => {
    const u = new URL(String(url));
    const call = {
      url: String(url),
      params: u.searchParams,
      stop: u.searchParams.get('id'),
      init,
      at: api.clock.elapsed,
      wall: api.clock.now(),
    };
    api.calls.push(call);
    api.open += 1;
    api.peak = Math.max(api.peak, api.open);
    try {
      const answer = await api.world(call, api);
      if (answer === 'timeout' || answer === 'network') {
        return await abortable(init?.signal, answer);
      }
      if (answer instanceof Response) {
        if (!answer.headers.has('date'))
          answer.headers.set('date', new Date(api.clock.now()).toUTCString());
        return answer;
      }
      return json(answer, { date: api.clock.now() });
    } finally {
      api.open -= 1;
    }
  };
  api.count = () => api.calls.length;
  return api;
}

/** The devices of a configuration as created by the user in Gladys. */
export function createdDevices(config) {
  const gladys = createFakeGladys({ selector: SELECTOR });
  return buildDevices(gladys, normalizeConfig(config));
}

export async function setup({
  config = HOME,
  devices,
  store = createMemoryStore(),
  api = createApi(),
  created = true,
  start = START,
  wall = { offset: 0 },
} = {}) {
  const gladys = createFakeGladys({
    selector: SELECTOR,
    config,
    devices: devices ?? (created ? createdDevices(config) : []),
  });
  await gladys.connect();
  const clock = testClock({ start });
  clock.wall = () => clock.now() + wall.offset;
  api.clock = clock;
  const lines = [];
  const log = (...args) => lines.push(args.map(String).join(' '));
  const app = new RmvApp({
    gladys,
    logger: { lines, info: log, warn: log, error: log, debug: log },
    now: () => clock.wall(),
    monotonic: clock.monotonic,
    timers: clock.timers,
    store,
    fetchImpl: api.fetch,
  });
  const wait = async (ms) => {
    await clock.advance(ms);
    await settle(10);
  };
  /** Starts and lets the first round end. */
  const begin = async (cfg = config) => {
    await app.start(cfg);
    await wait(0);
    await wait(BEGIN);
  };
  return { app, gladys, fake: gladys.fake, clock, store, api, wait, begin, lines, wall };
}

/** The values published for a feature, in order. */
export const published = (fake, id) =>
  fake.states
    .filter((s) => s.device_feature_external_id === id)
    .map((s) => (s.text !== undefined ? s.text : s.state));

/** The "new disruption" scene events. */
export const disruptionEvents = (fake) =>
  fake.sceneEvents.filter((e) => e.key === 'new_disruption');

/** The status message in English. */
export const statusEn = (fake) => fake.connectionStatus?.message?.en ?? '';
