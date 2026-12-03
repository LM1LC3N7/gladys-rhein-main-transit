// The client of the RMV API: one bounded GET, the departure board read
// strictly, the error codes read without their text (which repeats the key).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify } from '../src/app.js';
import {
  boardUrl,
  errorKind,
  getJson,
  readBoard,
  readDeparture,
  readList,
  readMessage,
  readStamp,
} from '../src/rmv.js';
import { KEY, START, apiError, board, departure, json, message } from './helpers/setup.js';

const fetchOf = (response) => async () => response;

test('the board URL: the key, the stop, JSON, a bounded window', () => {
  const url = new URL(boardUrl(KEY, '3000010', 'en'));
  assert.equal(url.origin + url.pathname, 'https://www.rmv.de/hapi/departureBoard');
  assert.equal(url.searchParams.get('accessId'), KEY);
  assert.equal(url.searchParams.get('id'), '3000010');
  assert.equal(url.searchParams.get('format'), 'json');
  assert.equal(url.searchParams.get('lang'), 'en');
  assert.equal(url.searchParams.get('duration'), '90');
  assert.equal(url.searchParams.get('maxJourneys'), '30');
});

test('getJson: an honest User-Agent, JSON asked, no redirect', async () => {
  let seen;
  const result = await getJson('https://example.invalid/x', {
    fetchImpl: async (url, init) => {
      seen = init;
      return json({ Departure: [] }, { date: START });
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.serverDate, Math.floor(START / 1000) * 1000);
  assert.match(
    seen.headers['User-Agent'],
    /^gladys-rhein-main-transit\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/LM1LC3N7\/gladys-rhein-main-transit\)$/,
  );
  assert.equal(seen.headers.Accept, 'application/json');
  assert.equal(seen.redirect, 'error');
});

test('getJson: an error answer gives its code only, never its text (the key)', async () => {
  const result = await getJson('https://example.invalid/x', {
    fetchImpl: fetchOf(apiError('API_AUTH', 401)),
  });
  assert.equal(result.ok, false);
  assert.equal(result.kind, 'http');
  assert.equal(result.status, 401);
  assert.equal(result.errorCode, 'API_AUTH');
  assert.ok(!JSON.stringify(result).includes(KEY));
  // A code that is not a plain code is not kept.
  const odd = await getJson('https://example.invalid/x', {
    fetchImpl: fetchOf(json({ errorCode: `API_AUTH ${KEY}` }, { status: 401 })),
  });
  assert.equal(odd.errorCode, null);
  assert.ok(!JSON.stringify(odd).includes(KEY));
});

test('getJson: 429 with Retry-After, 5xx, HTML, a body too large cut before the end', async () => {
  const rate = await getJson('x', {
    fetchImpl: fetchOf(json({}, { status: 429, headers: { 'retry-after': '120' } })),
  });
  assert.deepEqual([rate.kind, rate.retryAfter], ['rate', 120000]);
  const server = await getJson('x', { fetchImpl: fetchOf(json('oops', { status: 503 })) });
  assert.deepEqual([server.kind, server.status], ['server', 503]);
  const html = await getJson('x', {
    fetchImpl: fetchOf(new Response('<html></html>', { headers: { 'content-type': 'text/html' } })),
  });
  assert.equal(html.kind, 'format');
  let pulled = 0;
  const big = new ReadableStream({
    pull(controller) {
      pulled += 1;
      if (pulled > 100) controller.close();
      else controller.enqueue(new Uint8Array(64 * 1024));
    },
  });
  const tooBig = await getJson('x', {
    fetchImpl: fetchOf(new Response(big, { headers: { 'content-type': 'application/json' } })),
  });
  assert.equal(tooBig.kind, 'too_big');
  assert.ok(pulled < 40, `${pulled} chunks pulled`);
  const declared = await getJson('x', {
    fetchImpl: fetchOf(
      new Response('{}', {
        headers: { 'content-type': 'application/json', 'content-length': '5000000' },
      }),
    ),
  });
  assert.equal(declared.kind, 'too_big');
});

test('getJson: a request that never answers is cut at 15 s, a refused one is "network"', async () => {
  const timers = {
    setTimeout: (fn) => {
      queueMicrotask(fn);
      return 1;
    },
    clearTimeout: () => {},
  };
  const hang = await getJson('x', {
    timers,
    fetchImpl: (url, init) =>
      new Promise((_, reject) =>
        init.signal.addEventListener('abort', () => reject(new Error('aborted'))),
      ),
  });
  assert.equal(hang.kind, 'timeout');
  const refused = await getJson('x', {
    fetchImpl: async () => {
      throw new TypeError('fetch failed');
    },
  });
  assert.equal(refused.kind, 'network');
});

test('what an error code means; API_AUTH is a refusal only with HTTP 401 or 403', () => {
  assert.equal(errorKind('API_AUTH'), 'key_refused');
  assert.equal(errorKind('API_QUOTA'), 'quota');
  assert.equal(errorKind('SVC_LOC'), 'stop_missing');
  assert.equal(errorKind('SVC_LOC_EQUAL'), 'stop_missing');
  assert.equal(errorKind('SVC_NO_RESULT'), 'empty');
  assert.equal(errorKind('SVC_FAILED_SEARCH'), 'server');
  assert.equal(errorKind('INT_ERR'), 'server');
  assert.equal(errorKind('API_PARAM'), 'api_error');
  const base = { ok: false, serverDate: 1 };
  assert.equal(
    classify({ ...base, kind: 'http', status: 401, errorCode: 'API_AUTH' }).kind,
    'key_refused',
  );
  assert.equal(
    classify({ ...base, kind: 'http', status: 403, errorCode: 'API_AUTH' }).kind,
    'key_refused',
  );
  assert.equal(
    classify({ ...base, kind: 'http', status: 400, errorCode: 'API_AUTH' }).kind,
    'http',
  );
  assert.equal(
    classify({ ...base, kind: 'server', status: 500, errorCode: 'API_AUTH' }).kind,
    'server',
  );
  assert.equal(classify({ ...base, kind: 'http', status: 401, errorCode: null }).kind, 'http');
  assert.equal(
    classify({ ...base, kind: 'http', status: 403, errorCode: 'API_QUOTA' }).kind,
    'quota',
  );
  assert.equal(
    classify({ ...base, kind: 'rate', status: 429, errorCode: 'API_QUOTA' }).kind,
    'quota',
  );
  assert.equal(
    classify({ ...base, kind: 'http', status: 400, errorCode: 'SVC_LOC' }).kind,
    'stop_missing',
  );
  assert.equal(
    classify({ ...base, kind: 'server', status: 500, errorCode: 'SVC_LOC' }).kind,
    'server',
  );
  assert.equal(
    classify({ ...base, kind: 'http', status: 400, errorCode: 'SVC_NO_RESULT' }).ok,
    true,
  );
  assert.equal(
    classify({ ...base, kind: 'http', status: 400, errorCode: 'API_PARAM' }).kind,
    'api_error',
  );
});

test('a departure: real-time and planned, Berlin times, the line, the track, the messages', () => {
  const now = START;
  const dep = readDeparture(
    departure(now, 10, { delay: 3, Messages: { Message: [message(7, now)] } }),
  );
  assert.equal(dep.planned, Math.floor((now + 10 * 60000) / 1000) * 1000);
  assert.equal(dep.real - dep.planned, 3 * 60000);
  assert.equal(dep.line, 'S8');
  assert.deepEqual(dep.lineKeys, ['S8']);
  assert.equal(dep.direction, 'Wiesbaden Hauptbahnhof');
  assert.equal(dep.track, '103');
  assert.equal(dep.cancelled, false);
  assert.equal(dep.messages[0].id, '7');
  const planned = readDeparture(departure(now, 10, { delay: null }));
  assert.equal(planned.real, null);
  // A bus: "Bus 51" as its name, "51" as its line.
  const bus = readDeparture(
    departure(now, 5, { line: '51', name: 'Bus 51', Product: [{ name: 'Bus 51', line: '51' }] }),
  );
  assert.deepEqual(bus.lineKeys, ['51', 'BUS51']);
  // Cancelled, unreachable.
  assert.equal(readDeparture(departure(now, 5, { cancelled: true })).cancelled, true);
  assert.equal(readDeparture(departure(now, 5, { reachable: false })).cancelled, true);
});

test('a departure that cannot be placed is refused, the whole board with it', () => {
  const now = START;
  for (const over of [
    { time: undefined },
    { date: '03.12.2026' },
    { time: '25:00:00' },
    { tz: 180 },
    { tz: 'x' },
    { rtTime: '8:15' },
    { rtTz: 30 },
    { cancelled: 'yes' },
    { Product: 'S8' },
    { Messages: { Message: 'x' } },
  ]) {
    assert.equal(readDeparture(departure(now, 5, over)), null, JSON.stringify(over));
    const read = readBoard(board(now, [departure(now, 3), departure(now, 5, over)]));
    assert.deepEqual(read, { ok: false, kind: 'unreadable' }, JSON.stringify(over));
  }
  // tz 0 or absent: the Berlin reading.
  assert.ok(readDeparture(departure(now, 5, { tz: 0, rtTz: undefined })));
  assert.equal(readStamp('2026-12-03', '08:00:00', 60), Date.parse('2026-12-03T07:00:00Z'));
  assert.equal(readStamp('2026-07-03', '08:00:00', 120), Date.parse('2026-07-03T06:00:00Z'));
  assert.equal(readStamp('2026-07-03', '08:00:00', 60), null);
});

test('a board: a list of one as an object, empty, messages of the board, the real-time stamp', () => {
  const now = START;
  const one = readBoard(board(now, departure(now, 3)));
  assert.equal(one.ok, true);
  assert.equal(one.departures.length, 1);
  assert.equal(one.realtimeAt, Math.floor(now / 1000) * 1000 - 30000);
  const empty = readBoard({ serverVersion: '2.39.1' });
  assert.deepEqual(empty, { ok: true, departures: [], messages: [], realtimeAt: null });
  const withMessages = readBoard(board(now, [], { Message: [message('a1', now), { id: 'x' }] }));
  assert.deepEqual(
    withMessages.messages.map((m) => m.id),
    ['a1'],
  );
  assert.equal(readBoard(board(now, 'x')).kind, 'format');
  assert.equal(readBoard([]).kind, 'format');
  // A real-time stamp that cannot be read proves nothing about the feed: never published as fresh.
  for (const planRtTs of ['yesterday', 1764740000, '1764740000', null, {}, '']) {
    assert.equal(readBoard(board(now, [], { planRtTs })).kind, 'format', JSON.stringify(planRtTs));
  }
  // No stamp at all: nothing says the feed is old (the board is read).
  assert.equal(readBoard({ Departure: [] }).ok, true);
  // A JSON object without `Departure` is an empty board only with a mark of the timetable server.
  for (const body of [{ message: 'Service Unavailable' }, {}, { errorText: 'x' }]) {
    assert.equal(readBoard(body).kind, 'format', JSON.stringify(body));
  }
  assert.equal(readBoard({ dialectVersion: '2.39' }).ok, true);
  assert.equal(readBoard({ planRtTs: 'x', serverVersion: '2.39' }).kind, 'format');
  // An error in a 200.
  assert.deepEqual(readBoard({ errorCode: 'API_AUTH', errorText: KEY }), {
    ok: false,
    kind: 'key_refused',
    code: 'API_AUTH',
  });
  assert.equal(readBoard({ errorCode: 'SVC_NO_RESULT' }).ok, true);
  assert.equal(readBoard({ errorCode: 42 }).kind, 'format');
  assert.equal(readList(new Array(301).fill({})), null);
});

test('a message: id and headline needed; inactive kept as such; start, change and priority', () => {
  const now = START;
  const m = readMessage(message('HIM_FREETEXT_123', now, { ago: 30, priority: '20' }));
  assert.equal(m.id, 'HIM_FREETEXT_123');
  assert.equal(m.active, true);
  assert.equal(m.priority, 20);
  assert.equal(m.category, 'Bauarbeiten');
  assert.equal(m.start, Math.floor((now - 30 * 60000) / 1000) * 1000);
  assert.equal(readMessage(message('1', now, { act: false })).active, false);
  assert.equal(readMessage(message('1', now, { act: 'maybe' })), null);
  assert.equal(readMessage(message('', now)), null);
  assert.equal(readMessage(message('a b', now)), null);
  assert.equal(readMessage(message('1', now, { head: '' })), null);
  assert.equal(readMessage(message('1', now, { sDate: 'x' })).start, null);
  assert.equal(readMessage(message('1', now, { head: 'A\u0007B' })).head, 'A B');
});
