// The app on a virtual clock against a scripted RMV: what each stop
// publishes, the disruptions and their scene trigger, and what it never
// publishes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES } from '../src/constants.js';
import {
  BEGIN,
  D,
  F,
  HOME,
  MINUTE,
  SECOND,
  START,
  apiError,
  board,
  createApi,
  defaultWorld,
  departure,
  disruptionEvents,
  json,
  message,
  published,
  setup,
  statusEn,
} from './helpers/setup.js';

const S = (key) => F(1, '3000010', key);

test('first round: one board per stop; texts and counters published', async (t) => {
  const s = await setup({ config: { ...HOME, stop2_id: '3000001' } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(
    s.api.calls.map((c) => c.stop),
    ['3000010', '3000001'],
  );
  // One request at a time, 2 s apart at least.
  assert.equal(s.api.peak, 1);
  assert.ok(s.api.calls[1].at - s.api.calls[0].at >= 2 * SECOND - 1);
  assert.equal(s.api.calls[0].params.get('lang'), 'de');
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), [
    'S8 → Wiesbaden Hauptbahnhof in 5 min (08:19, +1 min, track 103)',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.SECOND)), [
    'U4 → Enkheim in 11 min (08:25, track 103)',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [2]);
  assert.deepEqual(published(s.fake, S(FEATURES.SUMMARY)), [
    '08:14 · S8 → Wiesbaden Hauptbahnhof 5 min · U4 → Enkheim 11 min',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.DISRUPTIONS)), [0]);
  assert.deepEqual(published(s.fake, S(FEATURES.DISRUPTION_TEXT)), ['No disruption']);
  assert.equal(s.fake.connectionStatus.connected, true);
  assert.match(statusEn(s.fake), /RMV access key: 2 of 4000 requests today \(Berlin date\)/);
  // The device names follow the RMV names once read.
  const names = s.fake.discoveredDevices.map((d) => d.name);
  assert.deepEqual(names, [
    'Frankfurt (Main) Hauptbahnhof tief (departures)',
    'Frankfurt (Main) Hauptbahnhof tief (departures)',
  ]);
});

test('the next rounds come at the interval, measured from the start of a round', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(120 * SECOND - BEGIN);
  assert.equal(s.api.count(), 2);
  await s.wait(10 * MINUTE);
  assert.equal(s.api.count(), 7);
  for (let i = 1; i < s.api.calls.length; i += 1) {
    const gap = s.api.calls[i].at - s.api.calls[i - 1].at;
    assert.ok(Math.abs(gap - 120 * SECOND) < 2 * SECOND, `gap ${gap}`);
  }
});

test('a departure gone is replaced by its text, never left as a number', async (t) => {
  let empty = false;
  const s = await setup({
    api: createApi((call, api) => {
      const now = api.clock.now();
      return board(now, empty ? [] : [departure(now, 4)]);
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  empty = true;
  await s.wait(120 * SECOND);
  assert.equal(published(s.fake, S(FEATURES.NEXT)).at(-1), 'No departure (read 08:16)');
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [1, 0]);
  assert.match(published(s.fake, S(FEATURES.SUMMARY)).at(-1), /No departure$/);
});

test('line filter, cancelled, timetable only, due, early and past departures', async (t) => {
  const s = await setup({
    config: { ...HOME, stop1_lines: 's8, 51' },
    api: createApi((call, api) => {
      const now = api.clock.now();
      return board(now, [
        departure(now, -3),
        departure(now, 0.5, { delay: 0 }),
        departure(now, 2, { cancelled: true }),
        departure(now, 6, { delay: null }),
        departure(now, 7, { line: 'U4', direction: 'Enkheim' }),
        departure(now, 8, {
          line: '51',
          name: 'Bus 51',
          direction: 'Schwanheim',
          track: undefined,
          rtTrack: undefined,
          Product: [{ name: 'Bus 51', line: '51', catOutL: 'Bus' }],
        }),
        departure(now, 20, { delay: -2 }),
        departure(now, 200),
      ]);
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), [
    'S8 → Wiesbaden Hauptbahnhof now (08:15, track 103)',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.SECOND)), [
    'S8 → Wiesbaden Hauptbahnhof in 6 min (08:20, timetable, no real-time data, track 103)',
  ]);
  // Due, timetable, bus 51, the early one; never the cancelled, the U4, the past, the far one.
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [4]);
  assert.equal(
    published(s.fake, S(FEATURES.SUMMARY))[0],
    '08:14 · S8 → Wiesbaden Hauptbahnhof 0, 6, 18 min · Bus 51 → Schwanheim 8 min · 1 cancelled',
  );
});

test('French texts, Frankfurt time, RMV texts in English when asked', async (t) => {
  const config = { ...HOME, language: 'fr', rmv_language: 'en' };
  const s = await setup({ config });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.calls[0].params.get('lang'), 'en');
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), [
    'S8 → Wiesbaden Hauptbahnhof dans 5 min (08:19, +1 min, voie 103)',
  ]);
  assert.deepEqual(published(s.fake, S(FEATURES.DISRUPTION_TEXT)), ['Aucune perturbation']);
  assert.match(s.fake.connectionStatus.message.fr, /lu 3 déc\., 08 h 14 \(heure de Francfort\)/);
});

test('nothing is published for a device the user has not created', async (t) => {
  const s = await setup({ created: false });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.fake.states.length, 0);
  assert.equal(s.fake.connectionStatus.connected, true);
});

test('a frozen feed, a wrong clock, an unreadable answer: nothing published, never 0', async (t) => {
  for (const [name, world, wall, expect] of [
    [
      'real-time 20 min old',
      (call, api) => {
        const now = api.clock.now();
        return board(now, [departure(now, 4)], {
          planRtTs: new Date(now - 20 * MINUTE).toISOString(),
        });
      },
      0,
      /real-time data is not updated/,
    ],
    [
      'local clock 10 min late',
      defaultWorld,
      -10 * MINUTE,
      /differs from the clock of this machine.*\(\+10 min\)/,
    ],
    [
      'unreadable departure',
      (call, api) => {
        const now = api.clock.now();
        return board(now, [departure(now, 4), { name: 'S8' }]);
      },
      0,
      /cannot be read/,
    ],
    [
      'no Date header',
      (call, api) => json(board(api.clock.now(), []), { date: null }),
      0,
      /no usable time/,
    ],
    [
      'HTML',
      () => new Response('<html>', { headers: { 'content-type': 'text/html' } }),
      0,
      /not readable/,
    ],
  ]) {
    // The server keeps the true time (`clock.now`); the local clock is offset.
    const api = createApi(world);
    const s = await setup({ api, wall: { offset: wall } });
    if (name === 'no Date header') {
      api.fetch = (
        (inner) =>
        async (...args) => {
          const r = await inner(...args);
          r.headers.delete('date');
          return r;
        }
      )(api.fetch);
      s.app.fetchImpl = api.fetch;
    }
    await s.begin();
    await s.app.stop();
    assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), [], name);
    assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [], name);
    assert.deepEqual(published(s.fake, S(FEATURES.DISRUPTIONS)), [], name);
    assert.match(statusEn(s.fake), expect, name);
    t.diagnostic(`${name}: ok`);
  }
});

test('an unknown stop (SVC_LOC) is asked again after 30 min only; the other stop goes on', async (t) => {
  const s = await setup({
    config: { ...HOME, stop2_id: '3000001' },
    api: createApi((call, api) =>
      call.stop === '3000010' ? apiError('SVC_LOC', 400) : defaultWorld(call, api),
    ),
  });
  t.after(() => s.app.stop());
  await s.begin();
  assert.match(statusEn(s.fake), /does not know this stop id/);
  const first = () => s.api.calls.filter((c) => c.stop === '3000010').length;
  await s.wait(28 * MINUTE);
  assert.equal(first(), 1);
  assert.equal(s.api.count() - first(), 15);
  await s.wait(4 * MINUTE);
  assert.equal(first(), 2);
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), []);
  // Never a pause nor a refusal.
  assert.equal(s.store.data.pause, null);
  assert.equal(s.store.data.refused, null);
});

test('a stop never confirmed by a departure: "no departure" is not published', async (t) => {
  let service = false;
  const s = await setup({
    api: createApi((call, api) => {
      const now = api.clock.now();
      if (service) return board(now, [departure(now, 6)]);
      return apiError('SVC_NO_RESULT', 400);
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), []);
  assert.match(statusEn(s.fake), /no departure has confirmed this stop id yet/);
  assert.equal(s.store.data.pause, null);
  service = true;
  await s.wait(120 * SECOND);
  service = false;
  await s.wait(120 * SECOND);
  // Once confirmed, an empty stop is told.
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [1, 0]);
  assert.match(published(s.fake, S(FEATURES.NEXT)).at(-1), /^No departure \(read/);
});

test('disruptions: of the board and of the departures kept, active only, once each', async (t) => {
  const s = await setup({
    config: { ...HOME, stop1_lines: 'S8' },
    api: createApi((call, api) => {
      const now = api.clock.now();
      return board(
        now,
        [
          departure(now, 4, {
            Messages: {
              Message: [
                message('m2', now),
                message('m3', now, { priority: 10, head: 'Signal failure' }),
              ],
            },
          }),
          departure(now, 9, { Messages: { Message: [message('m2', now)] } }),
          departure(now, 6, { line: 'U4', Messages: { Message: [message('m9', now)] } }),
        ],
        { Message: [message('m1', now, { priority: 80 }), message('m0', now, { act: false })] },
      );
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, S(FEATURES.DISRUPTIONS)), [3]);
  assert.deepEqual(published(s.fake, S(FEATURES.DISRUPTION_TEXT)), ['Signal failure (2 more)']);
  assert.match(statusEn(s.fake), /3 disruption\(s\)/);
});

test('the scene trigger: the first read learns, a new disruption fires once', async (t) => {
  let list = [];
  const s = await setup({
    api: createApi((call, api) =>
      board(api.clock.now(), [departure(api.clock.now(), 5)], { Message: list }),
    ),
  });
  t.after(() => s.app.stop());
  const now = START;
  list = [message('HIM_1', now)];
  await s.begin();
  assert.equal(disruptionEvents(s.fake).length, 0);
  list = [
    message('HIM_1', now),
    message('HIM_2', now, { priority: 5, head: 'S8: no trains to Wiesbaden', category: 'Störung' }),
    // Started a week ago and never changed since: learnt, not announced.
    message('HIM_3', now, { ago: 7 * 24 * 60 }),
  ];
  await s.wait(120 * SECOND);
  const events = disruptionEvents(s.fake);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].data, {
    device: D(1, '3000010'),
    message_id: 'HIM_2',
    head: 'S8: no trains to Wiesbaden',
    text: 'Trains run with delays between Frankfurt and Wiesbaden.',
    category: 'Bauarbeiten',
    priority: 5,
  });
  await s.wait(120 * SECOND);
  assert.equal(disruptionEvents(s.fake).length, 1);
  // A message started long ago but changed now: announced.
  const changed = message('HIM_4', now, { ago: 10 * 24 * 60 });
  Object.assign(changed, { modDate: '2026-12-03', modTime: '08:10:00' });
  list = [...list, changed];
  await s.wait(120 * SECOND);
  assert.deepEqual(
    disruptionEvents(s.fake).map((e) => e.data.message_id),
    ['HIM_2', 'HIM_4'],
  );
});

test('the scene trigger: flapping, a storm of 40, a start in the future or unknown', async (t) => {
  let list = [];
  const s = await setup({
    api: createApi((call, api) =>
      board(api.clock.now(), [departure(api.clock.now(), 5)], { Message: list }),
    ),
  });
  t.after(() => s.app.stop());
  const now = START;
  list = [message('1', now)];
  await s.begin();
  // Gone for a read, then back: not new.
  list = [];
  await s.wait(120 * SECOND);
  list = [message('1', now)];
  await s.wait(120 * SECOND);
  assert.equal(disruptionEvents(s.fake).length, 0);
  // A start in the future, an unknown start: learnt, not announced.
  const future = message('2', now, { ago: -60 });
  Object.assign(future, { modDate: undefined, modTime: undefined });
  const unknown = message('3', now, {
    sDate: undefined,
    sTime: undefined,
    modDate: undefined,
    modTime: undefined,
  });
  list = [message('1', now), future, unknown];
  await s.wait(120 * SECOND);
  assert.equal(disruptionEvents(s.fake).length, 0);
  // 40 new messages at once: 10 events, none at the next read.
  list = Array.from({ length: 40 }, (_, i) => message(`n${i}`, now));
  await s.wait(120 * SECOND);
  assert.equal(disruptionEvents(s.fake).length, 10);
  await s.wait(120 * SECOND);
  assert.equal(disruptionEvents(s.fake).length, 10);
});

test('a stamp that cannot be read, or a JSON page without departures: nothing published, pause and refusal untouched', async (t) => {
  let mode = 'ok';
  const s = await setup({
    api: createApi((call, api) => {
      const now = api.clock.now();
      if (mode === 'text') return board(now, [departure(now, 4)], { planRtTs: 'garbage' });
      if (mode === 'unix') {
        return board(now, [departure(now, 4)], { planRtTs: Math.floor(now / 1000) - 7200 });
      }
      if (mode === 'page') return { message: 'Service Unavailable' };
      return board(now, [departure(now, 4)]);
    }),
  });
  t.after(() => s.app.stop());
  let answered = 0;
  const inner = s.app.answered.bind(s.app);
  s.app.answered = () => {
    answered += 1;
    inner();
  };
  await s.begin();
  assert.equal(answered, 1);
  const before = published(s.fake, S(FEATURES.NEXT)).length;
  assert.equal(before, 1);
  for (const [bad, expect] of [
    ['text', /not readable/],
    ['unix', /not readable/],
    ['page', /not readable/],
  ]) {
    mode = bad;
    await s.wait(120 * SECOND);
    assert.equal(published(s.fake, S(FEATURES.NEXT)).length, before, bad);
    assert.match(statusEn(s.fake), expect, bad);
    assert.equal(answered, 1, `${bad}: not an answer of the RMV`);
    assert.equal(s.store.data.pause, null, bad);
    assert.equal(s.store.data.refused, null, bad);
  }
  mode = 'ok';
  await s.wait(120 * SECOND);
  assert.equal(answered, 2);
});

test('a 400 of a stop with another code than SVC_LOC pauses that stop only', async () => {
  for (const [code, expect] of [
    ['SVC_ODD', /server error/],
    ['API_PARAM', /refused the request/],
  ]) {
    const s = await setup({
      config: { ...HOME, stop2_id: '3000001' },
      api: createApi((call, api) =>
        call.stop === '3000010' ? apiError(code, 400) : defaultWorld(call, api),
      ),
    });
    await s.begin();
    const first = () => s.api.calls.filter((c) => c.stop === '3000010').length;
    await s.wait(10 * MINUTE);
    assert.equal(first(), 1, `${code}: asked again only after 30 min`);
    assert.ok(s.api.count() - first() >= 4, `${code}: the other stop goes on`);
    assert.equal(s.store.data.pause, null, code);
    assert.equal(s.store.data.refused, null, code);
    assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), []);
    assert.match(statusEn(s.fake), expect, code);
    await s.app.stop();
  }
});
