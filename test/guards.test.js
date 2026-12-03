// The guards toward the RMV: the daily budget and the hourly cap of the key
// (counted before each request, kept in /data, per Berlin day and hour), a
// refused key never sent again on its own, the pauses, the restart pace, and
// the secret.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { FEATURES } from '../src/constants.js';
import { createMemoryStore } from '../src/store.js';
import {
  BEGIN,
  F,
  HOME,
  HOUR,
  KEY,
  MINUTE,
  SECOND,
  START,
  apiError,
  board,
  createApi,
  defaultWorld,
  departure,
  json,
  message,
  published,
  setup,
  statusEn,
} from './helpers/setup.js';

const S = (key) => F(1, '3000010', key);
const TODAY = '2026-12-03';
const HOUR_NOW = '2026-12-03T08';

/** The salt and the print of a key, as a previous run would have written them. */
async function printOf(key = KEY) {
  const probe = await setup();
  probe.app.load();
  const salt = probe.app.persisted.salt;
  const print = probe.app.keyPrint(key);
  await probe.app.stop();
  return { salt, print, app: probe.app };
}

/** The print of a refused key in /data: two 8-bit prints under two labels. */
const refused = (salt, key) =>
  ['a', 'b']
    .map((label) =>
      createHash('sha256')
        .update(`${salt}\u0000refused-${label}\u0000${key}`)
        .digest('hex')
        .slice(0, 2),
    )
    .join('');

const quota = (print, over = {}) => ({
  day: TODAY,
  count: 0,
  hour: HOUR_NOW,
  hourCount: 0,
  key: print,
  ...over,
});

test('each request is counted in /data before it leaves; the key never is', async (t) => {
  const store = createMemoryStore();
  const counts = [];
  const api = createApi((call, a) => {
    counts.push([store.data?.quota?.count, store.data?.quota?.hourCount]);
    return defaultWorld(call, a);
  });
  const s = await setup({ store, api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(120 * SECOND);
  assert.deepEqual(counts, [
    [1, 1],
    [2, 2],
  ]);
  assert.equal(store.data.quota.day, TODAY);
  assert.equal(store.data.quota.hour, HOUR_NOW);
  // A salted 8-bit print only.
  assert.match(store.data.quota.key, /^[0-9a-f]{2}$/);
});

test('a spent budget stops the key until the next Berlin day; the count survives a restart', async (t) => {
  const config = { ...HOME, daily_budget: '200', refresh_seconds: '900' };
  const { salt, print } = await printOf();
  const store = createMemoryStore({
    salt,
    lastAttemptAt: START - HOUR,
    quota: quota(print, { count: 199, hourCount: 3 }),
  });
  const s = await setup({ store, config });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(30 * MINUTE);
  // One request left: sent; the next rounds find the budget spent.
  assert.equal(s.api.count(), 1);
  assert.equal(store.data.quota.count, 200);
  assert.match(statusEn(s.fake), /daily budget of the key is spent/);
  assert.match(statusEn(s.fake), /RMV access key: 200 of 200 requests today/);
  // At the next Berlin midnight (23:00 UTC), a new day.
  const midnight = Date.parse('2026-12-03T23:00:00Z');
  await s.wait(midnight - s.clock.now() + 16 * MINUTE);
  assert.equal(s.api.count(), 2);
  assert.equal(store.data.quota.day, '2026-12-04');
  assert.equal(store.data.quota.count, 1);
});

test('the hourly cap: 540 requests in a Berlin clock hour at most, then the next hour', async (t) => {
  const { salt, print } = await printOf();
  const store = createMemoryStore({
    salt,
    lastAttemptAt: START - HOUR,
    quota: quota(print, { count: 600, hourCount: 540 }),
  });
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(40 * MINUTE);
  assert.equal(s.api.count(), 0);
  assert.match(statusEn(s.fake), /hourly cap of the key is reached/);
  // 09:00 in Frankfurt is 08:00 UTC.
  await s.wait(Date.parse('2026-12-03T08:00:00Z') - s.clock.now() + 2 * MINUTE + 5 * SECOND);
  assert.equal(s.api.count(), 1);
  assert.equal(store.data.quota.hour, '2026-12-03T09');
  assert.equal(store.data.quota.hourCount, 1);
  assert.equal(store.data.quota.count, 601);
});

test('the interval is stretched to fit 90 % of the budget; never over the RMV limits', async (t) => {
  const config = {
    ...HOME,
    stop2_id: '3000001',
    stop3_id: '3000002',
    stop4_id: '3000003',
    daily_budget: '1000',
    refresh_seconds: '60',
  };
  const s = await setup({ config });
  t.after(() => s.app.stop());
  await s.begin();
  // 4 stops: 4 x 86400 / 900 = 384 s.
  assert.equal(s.app.interval, 384 * SECOND);
  assert.match(statusEn(s.fake), /Reads every 384 s \(not 60 s\) to fit the daily budget/);
  await s.wait(24 * HOUR);
  const today = s.api.calls.filter((c) => c.wall < Date.parse('2026-12-03T23:00:00Z'));
  assert.ok(today.length <= 900, `${today.length} requests`);
  // At most 600 an hour, whatever the window.
  const times = s.api.calls.map((c) => c.wall);
  for (const [i, at] of times.entries()) {
    assert.ok(times.filter((x) => x >= at && x < at + HOUR).length <= 600, `hour from ${i}`);
  }
  // With the largest budget and four stops, still under 600 an hour.
  const max = await setup({ config: { ...config, daily_budget: '5000' } });
  await max.app.start({ ...config, daily_budget: '5000' });
  assert.ok((4 * 3600 * SECOND) / max.app.interval <= 540);
  await max.app.stop();
});

test('a refused key (HTTP 401, API_AUTH): never sent again on its own; a new key is tried', async (t) => {
  const store = createMemoryStore();
  const api = createApi((call, a) =>
    call.params.get('accessId') === KEY ? apiError('API_AUTH', 401) : defaultWorld(call, a),
  );
  const s = await setup({ store, api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(30 * MINUTE);
  assert.equal(s.api.count(), 1);
  assert.match(statusEn(s.fake), /refused the access key/);
  assert.match(store.data.refused, /^[0-9a-f]{4}$/);
  // A restart: still refused (the print in /data), nothing sent.
  const again = await setup({ store, api: createApi(api.world) });
  t.after(() => again.app.stop());
  await again.begin();
  await again.wait(5 * MINUTE);
  assert.equal(again.api.count(), 0);
  // A new key: tried at the next round.
  await again.app.start({ ...HOME, access_key: 'ffff0000ffff0000' });
  await again.wait(BEGIN + 120 * SECOND);
  assert.equal(again.api.count(), 1);
  assert.equal(store.data.refused, null);
  // API_AUTH in a 200 is a refusal too (the API said so in its body).
  const ok200 = await setup({
    api: createApi(() => ({ errorCode: 'API_AUTH', errorText: `access denied for ${KEY}` })),
  });
  await ok200.begin();
  await ok200.app.stop();
  assert.match(ok200.store.data.refused, /^[0-9a-f]{4}$/);
});

test('API_AUTH with HTTP 400 or 5xx, a 401 or 403 without it: never a refusal, a pause', async (t) => {
  for (const [name, answer, kind] of [
    ['401 HTML', () => new Response('Unauthorized', { status: 401 }), 'http'],
    ['403 JSON without code', () => json({ message: 'Forbidden' }, { status: 403 }), 'http'],
    ['400 API_AUTH', () => apiError('API_AUTH', 400), 'http'],
    ['500 API_AUTH', () => apiError('API_AUTH', 500), 'server'],
    // A 400 with a code of its own is the stop's (see app.test.js): no pause of the key.
    ['400 API_PARAM', () => apiError('API_PARAM', 400), null],
  ]) {
    const s = await setup({ api: createApi(answer) });
    await s.begin();
    await s.app.stop();
    assert.equal(s.store.data.refused, null, name);
    assert.equal(s.store.data.pause?.kind ?? null, kind, name);
    assert.doesNotMatch(statusEn(s.fake), /refused the access key/, name);
    t.diagnostic(`${name}: ok`);
  }
});

test('the button retries a refused key once, 60 s apart; a success lifts the refusal', async (t) => {
  let refuse = true;
  const api = createApi((call, a) => (refuse ? apiError('API_AUTH', 401) : defaultWorld(call, a)));
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count(), 1);
  // Too soon after the refused request: nothing sent.
  await s.app.testConnection();
  assert.equal(s.api.count(), 1);
  await s.wait(60 * SECOND);
  const failed = s.app.testConnection();
  await s.wait(3 * SECOND);
  const message = await failed;
  assert.equal(s.api.count(), 2);
  assert.match(message.en, /refused the access key/);
  await s.wait(70 * SECOND);
  refuse = false;
  const ok = s.app.testConnection();
  await s.wait(3 * SECOND);
  await ok;
  assert.equal(s.api.count(), 3);
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [2]);
  await s.wait(120 * SECOND);
  assert.equal(s.api.count(), 4, 'the rounds read the key again');
  // Without a refused key, the button never reads (even 60 s after the last request).
  await s.wait(70 * SECOND);
  await s.app.testConnection();
  await s.wait(3 * SECOND);
  assert.equal(s.api.count(), 4);
  assert.equal(s.store.data.quota.count, 4, 'the button is counted in the budget');
});

test('API_QUOTA pauses 1 h, then 2 h; the status says so', async (t) => {
  const store = createMemoryStore();
  const api = createApi(() => apiError('API_QUOTA', 403));
  const s = await setup({ store, api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(store.data.pause.kind, 'quota');
  assert.equal(store.data.refused, null);
  assert.match(
    statusEn(s.fake),
    /RMV: The RMV says the quota of the key is spent; paused until Dec 3, 09:14/,
  );
  await s.wait(HOUR - 2 * MINUTE);
  assert.equal(s.api.count(), 1);
  await s.wait(4 * MINUTE);
  assert.equal(s.api.count(), 2);
  assert.equal(store.data.pause.levelQuota, 2);
  await s.wait(2 * HOUR - 4 * MINUTE);
  assert.equal(s.api.count(), 2);
  await s.wait(7 * MINUTE);
  assert.equal(s.api.count(), 3);
});

test('a 429 pauses the reads, doubled; a 5xx too; kept in /data; then lifted', async (t) => {
  const store = createMemoryStore();
  let mode = 429;
  const api = createApi((call, a) => (mode ? json({}, { status: mode }) : defaultWorld(call, a)));
  const s = await setup({ store, api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(store.data.pause.kind, 'rate');
  await s.wait(30 * MINUTE);
  const at = s.api.calls.map((c) => c.at);
  assert.ok(at.length >= 3 && at.length <= 5, `${at.length} requests`);
  for (let i = 1; i < at.length; i += 1) {
    const pause = 2 * MINUTE * 2 ** (i - 1);
    const gap = at[i] - at[i - 1];
    assert.ok(gap >= pause && gap <= pause + 2 * MINUTE + SECOND, `gap ${i}: ${gap}`);
  }
  assert.equal(store.data.pause.level429, at.length);
  mode = 503;
  await s.wait(40 * MINUTE);
  assert.equal(store.data.pause.kind, 'server');
  assert.ok(store.data.pause.level5xx >= 2);
  mode = 0;
  await s.wait(7 * HOUR);
  assert.equal(store.data.pause, null);
  assert.ok(published(s.fake, S(FEATURES.DEPARTURES)).length > 0);
});

test('a restart never reads sooner than the interval; /data future or unreadable waits 60 s', async (t) => {
  const store = createMemoryStore({ lastAttemptAt: START - 20 * SECOND });
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.app.start(HOME);
  await s.wait(99 * SECOND);
  assert.equal(s.api.calls.length, 0);
  await s.wait(2 * SECOND);
  assert.equal(s.api.count(), 1);
  for (const st of [
    createMemoryStore({ lastAttemptAt: START + HOUR }),
    createMemoryStore(undefined, { status: 'unreadable' }),
  ]) {
    const r = await setup({ store: st });
    await r.app.start(HOME);
    await r.wait(59 * SECOND);
    assert.equal(r.api.calls.length, 0);
    await r.wait(2 * SECOND);
    assert.equal(r.api.count(), 1);
    await r.app.stop();
  }
});

test('an unreadable /data is never overwritten', async (t) => {
  const store = createMemoryStore(undefined, { status: 'unreadable' });
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.app.start(HOME);
  await s.wait(3 * MINUTE);
  assert.equal(store.saves, 0);
  assert.match(statusEn(s.fake), /unreadable: left untouched/);
  assert.doesNotMatch(statusEn(s.fake), /could not be written/);
  // An older failure is never read back as the outcome of a save not attempted.
  s.app.lastSaveFailed = true;
  assert.equal(await s.app.persist(), false);
  assert.equal(s.app.lastSaveFailed, false);
  assert.equal(store.saves, 0);
});

test('the key never reaches the logs, /data, the status nor Gladys, even when the RMV repeats it', async (t) => {
  const store = createMemoryStore();
  let n = 0;
  const api = createApi((call, a) => {
    n += 1;
    if (n === 1) return 'network';
    if (n === 2) return apiError('API_PARAM', 500);
    if (n === 3) return apiError('API_AUTH', 401);
    return defaultWorld(call, a);
  });
  const s = await setup({ store, api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(10 * MINUTE);
  await s.app.testConnection();
  await s.wait(5 * SECOND);
  const everything = JSON.stringify([
    s.lines,
    store.data,
    s.fake.connectionStatuses,
    s.fake.states,
    s.fake.discoveredDevices,
    s.fake.sceneEvents,
  ]);
  assert.ok(!everything.includes(KEY));
  assert.ok(!everything.includes(KEY.slice(0, 8)));
  assert.ok(!everything.includes('access denied'));
  assert.ok(s.api.calls.length >= 3);
  assert.ok(s.api.calls.every((c) => c.params.get('accessId') === KEY));
});

test('the 8-bit print cannot tell the key back: 1 key in 256 shares it', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  s.app.load();
  const target = s.app.keyPrint(KEY);
  let same = 0;
  for (let i = 0; i < 4096; i += 1) {
    if (s.app.keyPrint(`k${i.toString(16).padStart(15, '0')}`) === target) same += 1;
  }
  assert.ok(same > 4 && same < 40, `${same} of 4096`);
});

test('no key: the stops say so, nothing is sent', async (t) => {
  const s = await setup({ config: { ...HOME, access_key: '' } });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(5 * MINUTE);
  assert.equal(s.api.count(), 0);
  assert.match(statusEn(s.fake), /RMV: No RMV access key in the configuration/);
  assert.deepEqual(published(s.fake, S(FEATURES.NEXT)), []);
});

test('another key has its own count; a quota day after tomorrow in /data is not believed', async () => {
  const { salt, print, app } = await printOf();
  // Another key with another print (the 8-bit print may collide: pick one that differs).
  let other = 'abcdef0123456789';
  for (let i = 0; app.keyPrint(other) === print; i += 1) other = `abcdef012345678${i}`;
  for (const [q, key, sent] of [
    [quota(print, { count: 200 }), KEY, 0],
    [quota(print, { count: 200 }), other, 1],
    [quota(print, { count: 200, day: '2027-01-15' }), KEY, 1],
    [quota(print, { hourCount: 540 }), KEY, 0],
    [quota(print, { hourCount: 540, hour: '2026-12-03T07' }), KEY, 1],
  ]) {
    const store = createMemoryStore({ salt, quota: q });
    const s = await setup({ store, config: { ...HOME, access_key: key, daily_budget: '200' } });
    await s.begin();
    await s.app.stop();
    assert.equal(s.api.count(), sent, `${key === KEY ? 'same' : 'other'} key, ${q.day} ${q.hour}`);
  }
});

test('in the process, any key change lifts a refusal, even one with the same prints', async (t) => {
  const api = createApi((call, a) =>
    call.params.get('accessId') === KEY ? apiError('API_AUTH', 401) : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  // A twin key with the same refused print (16 bits): found in some 65,536 tries.
  const print = s.app.refusedPrint(KEY);
  let twin = null;
  for (let i = 0; !twin; i += 1) {
    const candidate = `twin${String(i).padStart(12, '0')}`;
    if (s.app.refusedPrint(candidate) === print) twin = candidate;
  }
  assert.equal(s.app.isRefused(), true);
  await s.app.start({ ...HOME, access_key: twin });
  await s.wait(121 * SECOND);
  assert.equal(s.api.count(), 2);
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [2]);
});

test('a pause is never longer than 6 h, whatever the level kept in /data', async (t) => {
  const store = createMemoryStore({
    pause: { until: null, kind: 'rate', status: 429, level429: 25, level5xx: 25, levelQuota: 25 },
  });
  const api = createApi(() => json({}, { status: 429 }));
  const s = await setup({ store, api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.ok(store.data.pause.until - s.clock.now() <= 6 * HOUR);
  await s.wait(6 * HOUR + 3 * MINUTE);
  assert.equal(s.api.count(), 2);
});

test('an unreadable /data is read again every 10 s; once readable, merged on the safe side', async (t) => {
  const SALT = 'ab'.repeat(16);
  const print = createHash('sha256').update(`${SALT}\u0000${KEY}`).digest('hex').slice(0, 2);
  let readable = false;
  let data = null;
  let loads = 0;
  let saves = 0;
  const store = {
    load() {
      loads += 1;
      return readable
        ? { status: 'ok', data: structuredClone(data) }
        : { status: 'unreadable', data: {} };
    },
    async save(next) {
      saves += 1;
      data = structuredClone(next);
    },
  };
  const config = { ...HOME, daily_budget: '200' };
  const s = await setup({ store, config });
  t.after(() => s.app.stop());
  await s.app.start(config);
  await s.wait(61 * SECOND);
  assert.equal(s.api.count(), 1);
  assert.equal(saves, 0, 'never written while unreadable');
  const before = loads;
  await s.wait(30 * SECOND);
  assert.ok(loads - before >= 2 && loads - before <= 4, `${loads - before} reads in 30 s`);
  readable = true;
  data = { salt: SALT, quota: quota(print, { count: 180, hourCount: 5 }) };
  await s.wait(10 * SECOND);
  assert.equal(data.salt, SALT);
  assert.equal(data.quota.key, print);
  assert.ok(data.quota.count >= 180);
  assert.ok(data.quota.hourCount >= 5);
  // 200 - 180: 20 requests left today, never more.
  await s.wait(10 * HOUR);
  assert.ok(s.api.count() <= 1 + 20, `${s.api.count()} requests`);
  assert.equal(data.quota.count, 200);
  assert.doesNotMatch(statusEn(s.fake), /unreadable/);
});

test('a refusal found in /data once readable again holds, unless the RMV accepted the key meanwhile', async () => {
  const SALT = 'cd'.repeat(16);
  const print = refused(SALT, KEY);
  for (const [answer, sentAfter, inFile] of [
    ['network', 0, true],
    ['refused', 0, true],
    ['ok', 'some', true],
    // Refused in memory only: the merge keeps it.
    ['refused', 0, false],
  ]) {
    let readable = false;
    const store = {
      load: () =>
        readable
          ? { status: 'ok', data: inFile ? { salt: SALT, refused: print } : { salt: SALT } }
          : { status: 'unreadable', data: {} },
      save: async () => {},
    };
    const api = createApi((call, a) => {
      if (answer === 'network') return 'network';
      if (answer === 'refused') return apiError('API_AUTH', 401);
      return defaultWorld(call, a);
    });
    const s = await setup({ store, api });
    await s.app.start(HOME);
    await s.wait(61 * SECOND);
    assert.equal(s.api.count(), 1);
    readable = true;
    await s.wait(10 * SECOND);
    await s.wait(10 * MINUTE);
    await s.app.stop();
    const after = s.api.count() - 1;
    if (sentAfter === 0) assert.equal(after, 0, `${answer}: still refused`);
    else assert.ok(after >= 4, `${after} reads after the merge`);
  }
});

test('a paused key spends nothing of its budget; a pause in /data holds after a restart', async () => {
  const store = createMemoryStore();
  const api = createApi(() => json({}, { status: 429 }));
  const s = await setup({ store, api });
  await s.begin();
  await s.wait(20 * MINUTE);
  await s.app.stop();
  assert.equal(store.data.quota.count, s.api.count());
  // A restart within the pause: nothing sent before its end.
  const until = store.data.pause.until;
  const again = await setup({ store, start: s.clock.now() });
  await again.begin();
  await again.wait(until - again.clock.now() - 30 * SECOND);
  assert.equal(again.api.count(), 0);
  await again.wait(3 * MINUTE);
  assert.ok(again.api.count() >= 1);
  await again.app.stop();
});

test('a round that fails still arms the next one', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  const devices = s.gladys.devices;
  Object.defineProperty(s.gladys, 'devices', {
    configurable: true,
    get() {
      throw new Error('broken');
    },
  });
  await s.wait(7 * MINUTE);
  assert.ok(s.api.count() >= 4, `${s.api.count()} rounds`);
  Object.defineProperty(s.gladys, 'devices', { configurable: true, value: devices });
});

test('a pause in /data longer than 12 h is not believed', async (t) => {
  const store = createMemoryStore({
    pause: { until: START + 10 * 24 * HOUR, kind: 'rate', level429: 1 },
  });
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count(), 1);
});

test('a quota day later than today (the clock went back) keeps counting on it', async (t) => {
  const { salt, print } = await printOf();
  const store = createMemoryStore({
    salt,
    quota: quota(print, { day: '2026-12-04', hour: '2026-12-04T08', count: 200 }),
  });
  const s = await setup({ store, config: { ...HOME, daily_budget: '200' } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count(), 0);
  assert.equal(store.data.quota.day, '2026-12-04');
});

test('the message ids reach /data before the scene events leave', async (t) => {
  const store = createMemoryStore();
  const extra = [];
  const s = await setup({
    store,
    api: createApi((call, a) => {
      const now = a.clock.now();
      return board(now, [departure(now, 5)], { Message: extra });
    }),
  });
  t.after(() => s.app.stop());
  await s.begin();
  let seenAtSend = null;
  const publish = s.gladys.publishSceneEvent.bind(s.gladys);
  s.gladys.publishSceneEvent = (key, data) => {
    seenAtSend = store.data.watches.stop1.seen[data.message_id];
    return publish(key, data);
  };
  extra.push(message('HIM_7', s.clock.now()));
  await s.wait(2 * MINUTE);
  assert.ok(Number.isFinite(seenAtSend), 'the id was saved before the event');
});

test('a new key typed while stopped is tried even when one 8-bit print of the refused key matches', async () => {
  const SALT = 'ef'.repeat(16);
  const target = refused(SALT, KEY);
  // A key whose first print is the refused key's, not its second (fixed salt).
  let twin = null;
  for (let i = 0; !twin; i += 1) {
    const candidate = `twin${String(i).padStart(12, '0')}`;
    const print = refused(SALT, candidate);
    if (print.slice(0, 2) === target.slice(0, 2) && print !== target) twin = candidate;
  }
  for (const [key, sent] of [
    [KEY, 0],
    [twin, 1],
  ]) {
    const store = createMemoryStore({ salt: SALT, refused: target });
    const s = await setup({ store, config: { ...HOME, access_key: key } });
    await s.begin();
    await s.app.stop();
    assert.equal(s.api.count(), sent, key === KEY ? 'the refused key' : 'the twin');
  }
});

test('a shorter pause never replaces a longer one', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  s.app.startPause({ kind: 'quota' });
  const long = s.app.pausedFor();
  s.app.startPause({ kind: 'server', status: 503 });
  assert.ok(s.app.pausedFor() >= long - SECOND, 'still the hour of the quota');
  assert.ok(s.app.persisted.pause.until - s.clock.now() >= HOUR - SECOND);
});

test('a pause started by the late answer of an older round holds the next request', async (t) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let first = true;
  const api = createApi(async (call, a) => {
    if (first) {
      first = false;
      await gate;
      return json({}, { status: 429 });
    }
    return defaultWorld(call, a);
  });
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.app.start(HOME);
  await s.wait(0);
  assert.equal(s.api.open, 1);
  // Another stop while the request is out: a new round waits for it.
  await s.app.start({ ...HOME, stop1_id: '3000001' });
  await s.wait(SECOND);
  release();
  await s.wait(5 * SECOND);
  // The 429 of the old request paused the reads: the new request never left.
  assert.equal(s.api.count(), 1);
  assert.match(statusEn(s.fake), /asked to slow down/);
  await s.wait(3 * MINUTE);
  assert.ok(s.api.count() >= 2);
});

test('the last check before a request: a pause started meanwhile holds it', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  const before = s.api.count();
  // A pause that began while the request waited for its turn (the rounds and
  // the button check it earlier too; this is the check right before sending).
  s.app.startPause({ kind: 'rate', status: 429 });
  const job = s.app.call('https://www.rmv.de/hapi/departureBoard?id=3000010', s.app.gen);
  await s.wait(3 * SECOND);
  assert.deepEqual(await job, { ok: false, kind: 'paused' });
  assert.equal(s.api.count(), before);
});

test('A then B then A: the count of A comes back the same day, through /data too', async (t) => {
  const { salt, print, app } = await printOf();
  let other = 'abcdef0123456789';
  for (let i = 0; app.keyPrint(other) === print; i += 1) other = `abcdef012345678${i}`;
  const store = createMemoryStore({ salt, quota: quota(print, { count: 3900, hourCount: 3 }) });
  const s = await setup({ store, config: { ...HOME, access_key: KEY, refresh_seconds: '900' } });
  t.after(() => s.app.stop());
  s.app.load();
  s.app.config = { ...s.app.config, key: other };
  assert.equal(s.app.quotaFor().count, 0);
  s.app.config = { ...s.app.config, key: KEY };
  assert.equal(s.app.quotaFor().count, 3900);
  // Through /data: B in use, A kept aside, read back.
  s.app.config = { ...s.app.config, key: other };
  s.app.quotaFor().count = 5;
  const read = s.app.readStore.call(
    Object.assign(Object.create(s.app), {
      store: createMemoryStore(JSON.parse(JSON.stringify(s.app.persisted))),
    }),
  );
  assert.equal(read.persisted.quota.others[0].count, 3900);
  s.app.config = { ...s.app.config, key: KEY };
  assert.equal(s.app.quotaFor().count, 3900);
});

test('a quota out of bounds in /data reads as an unreadable /data: a low reserve, never a count from 0', async (t) => {
  const { salt, print } = await printOf();
  for (const bad of [{ count: 99999 }, { hourCount: 5000 }, { count: -1 }, { count: 1.5 }]) {
    const store = createMemoryStore({ salt, quota: quota(print, bad) });
    const s = await setup({ store, config: { ...HOME, refresh_seconds: '60' } });
    await s.begin();
    assert.equal(s.app.storeStatus, 'unreadable', JSON.stringify(bad));
    await s.app.stop();
  }
  // The reserve: 40 requests in the Berlin hour (08:14 to 09:00), 200 a day.
  const store = createMemoryStore({ salt, quota: quota(print, { count: 99999 }) });
  const s = await setup({ store, config: { ...HOME, refresh_seconds: '60' } });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(44 * MINUTE);
  assert.equal(s.api.count(), 40);
  assert.match(statusEn(s.fake), /limited to 200 a day and 40 an hour/);
  assert.match(statusEn(s.fake), /hourly cap of the key is reached/);
});

test('API_AUTH or API_QUOTA in a 200 without a Date header still refuses the key or pauses', async () => {
  for (const [code, check] of [
    ['API_AUTH', (st) => assert.ok(st.refused)],
    ['API_QUOTA', (st) => assert.equal(st.pause.kind, 'quota')],
  ]) {
    const api = createApi(() =>
      json({ errorCode: code, errorText: `denied ${KEY}` }, { date: null }),
    );
    api.fetch = (
      (inner) =>
      async (...args) => {
        const r = await inner(...args);
        r.headers.delete('date');
        return r;
      }
    )(api.fetch);
    const s = await setup({ api });
    await s.begin();
    await s.wait(10 * MINUTE);
    check(s.store.data);
    assert.equal(s.api.count(), 1, code);
    await s.app.stop();
  }
});
