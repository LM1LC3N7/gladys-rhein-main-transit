// The optional reading window (Berlin time): outside it no request at all,
// the devices keep their last values and the status says so; a read at once
// when it opens; a window may pass midnight; the clock changes of Berlin.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES } from '../src/constants.js';
import { berlinParts, inWindow, nextWindowStart } from '../src/time.js';
import {
  F,
  HOME,
  HOUR,
  MINUTE,
  SECOND,
  apiError,
  createApi,
  defaultWorld,
  published,
  setup,
  statusEn,
} from './helpers/setup.js';

const S = (key) => F(1, '3000010', key);
/** The Berlin "HH:MM" of a wall time. */
const hm = (ms) => {
  const p = berlinParts(ms);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
};
/** Waits until the wall time `at`. */
const until = (s, at) => s.wait(at - s.clock.now());

test('inside the window: the rounds go on at the interval', async (t) => {
  const s = await setup({ config: { ...HOME, read_from: '08:00', read_until: '09:00' } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count(), 1);
  await s.wait(4 * MINUTE);
  assert.equal(s.api.count(), 3);
  assert.match(statusEn(s.fake), /Reading window 08:00–09:00 \(Berlin time\)\./);
});

test('outside the window: no request; a read at once when it opens; none after it closes', async (t) => {
  // START is 08:14:55 in Berlin.
  const s = await setup({ config: { ...HOME, read_from: '09:00', read_until: '10:00' } });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(40 * MINUTE);
  assert.equal(s.api.count(), 0);
  assert.match(
    statusEn(s.fake),
    /Outside the reading window \(09:00–10:00, Berlin time\): no request/,
  );
  assert.match(statusEn(s.fake), /Next read Dec 3, 09:00 \(Frankfurt\)/);
  const opens = Date.parse('2026-12-03T08:00:00Z');
  await until(s, opens + SECOND);
  assert.equal(s.api.count(), 1, 'read when the window opens');
  assert.ok(s.api.calls[0].wall - opens < SECOND, 'at once');
  await until(s, opens + 3 * HOUR);
  assert.equal(s.api.count(), 30, 'every 120 s within the hour, none after');
  assert.ok(s.api.calls.every((c) => ['09'].includes(hm(c.wall).slice(0, 2))));
});

test('after the window: the last values stay with their time; the status says so, not stale', async (t) => {
  const s = await setup({ config: { ...HOME, read_from: '08:00', read_until: '08:15' } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count(), 1);
  await s.wait(2 * HOUR);
  assert.equal(s.api.count(), 1, 'no request after 08:15');
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [2], 'nothing cleared');
  const status = statusEn(s.fake);
  assert.match(status, /Outside the reading window \(08:00–08:15, Berlin time\)/);
  assert.match(status, /keep their last values, with the time of their read/);
  assert.match(status, /read Dec 3, 08:14 \(Frankfurt\)\./);
  assert.doesNotMatch(status, /stale/);
  assert.equal(s.fake.connectionStatus.connected, true);
  assert.match(status, /Next read Dec 4, 08:00 \(Frankfurt\)/);
  await s.wait(22 * HOUR);
  // The next day: 08:00, 08:02 ... 08:14.
  assert.equal(s.api.count(), 9, 'read again when the window opens the next day');
  assert.equal(hm(s.api.calls[1].wall), '08:00');
  assert.equal(hm(s.api.calls[8].wall), '08:14');
});

test('a window that passes midnight', async (t) => {
  const s = await setup({ config: { ...HOME, read_from: '23:00', read_until: '01:00' } });
  t.after(() => s.app.stop());
  await s.begin();
  await until(s, Date.parse('2026-12-03T21:59:00Z'));
  assert.equal(s.api.count(), 0);
  await until(s, Date.parse('2026-12-04T01:30:00Z'));
  assert.equal(s.api.count(), 60);
  assert.equal(hm(s.api.calls[0].wall), '23:00');
  for (const call of s.api.calls) {
    const h = hm(call.wall).slice(0, 2);
    assert.ok(h === '23' || h === '00', hm(call.wall));
  }
  await until(s, Date.parse('2026-12-04T21:59:00Z'));
  assert.equal(s.api.count(), 60);
});

test('the clock changes of Berlin: the window opens at its local time', async (t) => {
  for (const [name, start, opens] of [
    // Saturday 08:14:55 CET; Sunday 07:00 is CEST (UTC+2).
    ['spring', '2027-03-27T07:14:55Z', '2027-03-28T05:00:00Z'],
    // Saturday 08:14:55 CEST; Sunday 07:00 is CET (UTC+1).
    ['fall', '2026-10-24T06:14:55Z', '2026-10-25T06:00:00Z'],
  ]) {
    const s = await setup({
      start: Date.parse(start),
      config: { ...HOME, read_from: '07:00', read_until: '07:10' },
    });
    await s.begin();
    assert.equal(s.api.count(), 0, name);
    await until(s, Date.parse(opens) + 20 * MINUTE);
    await s.app.stop();
    assert.equal(s.api.count(), 5, name);
    assert.ok(Math.abs(s.api.calls[0].wall - Date.parse(opens)) < SECOND, name);
    t.diagnostic(`${name}: ok`);
  }
  // A start in the hour skipped in spring is read in CET (03:30 CEST).
  const w = { from: 150, until: 240 };
  const day = Date.parse('2027-03-27T23:00:00Z');
  assert.equal(new Date(nextWindowStart(w, day)).toISOString(), '2027-03-28T01:30:00.000Z');
  assert.equal(inWindow(w, Date.parse('2027-03-28T01:30:00Z')), true);
  // The start is always strictly later than the time given.
  const at = Date.parse('2026-12-03T05:00:00Z');
  assert.equal(nextWindowStart({ from: 360, until: 420 }, at), at + 24 * HOUR);
  // End excluded, start included, both sides of midnight.
  const night = { from: 1380, until: 60 };
  for (const [iso, inside] of [
    ['2026-12-03T21:59:00Z', false],
    ['2026-12-03T22:00:00Z', true],
    ['2026-12-03T23:30:00Z', true],
    ['2026-12-03T23:59:00Z', true],
    ['2026-12-04T00:00:00Z', false],
  ]) {
    assert.equal(inWindow(night, Date.parse(iso)), inside, iso);
  }
  assert.equal(inWindow(null, Date.parse('2026-12-03T23:59:00Z')), true);
});

test('the interval fits the budget over the window only', async (t) => {
  const config = {
    access_key: HOME.access_key,
    stop1_id: '3000010',
    stop2_id: '3000001',
    stop3_id: '3000002',
    stop4_id: '3000003',
    daily_budget: '200',
  };
  const all = await setup({ config });
  t.after(() => all.app.stop());
  await all.app.start(config);
  // 4 requests a read, 180 a day: every 1920 s all day long.
  assert.equal(all.app.interval, 1920 * SECOND);
  const windowed = { ...config, read_from: '06:00', read_until: '08:00' };
  const s = await setup({ config: windowed });
  t.after(() => s.app.stop());
  await s.app.start(windowed);
  // 2 h, plus 1 h for a day of clock change: every 240 s.
  assert.equal(s.app.interval, 240 * SECOND);
});

test('the button may retry a refused key outside the window', async (t) => {
  let refuse = true;
  const api = createApi((call, a) => (refuse ? apiError('API_AUTH', 401) : defaultWorld(call, a)));
  const s = await setup({ api, config: { ...HOME, read_from: '08:00', read_until: '08:15' } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count(), 1);
  await s.wait(2 * MINUTE);
  refuse = false;
  const ok = s.app.testConnection();
  await s.wait(3 * SECOND);
  await ok;
  assert.equal(s.api.count(), 2);
  assert.deepEqual(published(s.fake, S(FEATURES.DEPARTURES)), [2]);
  await s.wait(HOUR);
  assert.equal(s.api.count(), 2, 'the rounds still wait for the window');
});

test('a window opening less than the interval after a round waits for the interval', async (t) => {
  const config = { ...HOME, read_from: '08:00', read_until: '08:15' };
  const s = await setup({ config });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count(), 1);
  const round = s.api.calls[0].wall;
  await s.wait(15 * SECOND);
  // A new stop and a window opening at 08:16: the round waits 120 s after the last.
  await s.app.start({ ...config, stop2_id: '3000001', read_from: '08:16', read_until: '09:00' });
  await s.wait(3 * MINUTE);
  assert.ok(s.api.count() >= 2);
  assert.ok(s.api.calls[1].wall - round >= 120 * SECOND - 10, 'not sooner than the interval');
  assert.ok(s.api.calls[1].wall - round < 121 * SECOND);
});
