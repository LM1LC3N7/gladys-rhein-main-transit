// Berlin local times of the RMV placed on the UTC time line, daylight saving
// time included; the day and hour of the quotas are Berlin ones.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { berlinDay, berlinHour, berlinOffset, readBerlinTime } from '../src/time.js';

const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());

test('the date and time of the RMV, in winter (CET) and in summer (CEST)', () => {
  assert.equal(iso(readBerlinTime('2026-12-03', '08:14:55')), '2026-12-03T07:14:55.000Z');
  assert.equal(iso(readBerlinTime('2026-12-03', '08:14')), '2026-12-03T07:14:00.000Z');
  assert.equal(iso(readBerlinTime('2026-07-01', '12:00:00')), '2026-07-01T10:00:00.000Z');
  assert.equal(iso(readBerlinTime(' 2026-07-01 ', ' 00:00:00 ')), '2026-06-30T22:00:00.000Z');
  assert.equal(berlinOffset(Date.parse('2026-12-03T07:14:55.123Z')), 60);
  assert.equal(berlinOffset(Date.parse('2026-07-01T10:00:00Z')), 120);
});

test('the hours of the changes: the skipped one read in CET, the repeated one the first', () => {
  // 29 March 2026, 02:00 CET -> 03:00 CEST.
  assert.equal(iso(readBerlinTime('2026-03-29', '01:59:00')), '2026-03-29T00:59:00.000Z');
  assert.equal(iso(readBerlinTime('2026-03-29', '02:30:00')), '2026-03-29T01:30:00.000Z');
  assert.equal(iso(readBerlinTime('2026-03-29', '03:00:00')), '2026-03-29T01:00:00.000Z');
  // 25 October 2026, 03:00 CEST -> 02:00 CET: 02:30 happens twice, the first wins.
  assert.equal(iso(readBerlinTime('2026-10-25', '02:30:00')), '2026-10-25T00:30:00.000Z');
  assert.equal(iso(readBerlinTime('2026-10-25', '03:30:00')), '2026-10-25T02:30:00.000Z');
});

test('what is not an RMV time is refused, never guessed', () => {
  for (const [date, time] of [
    ['2026-12-03', '08:14:55+01:00'],
    ['2026-12-03T08:14:55', '08:14'],
    ['03.12.2026', '08:14'],
    ['2026-02-30', '08:14'],
    ['2026-12-03', '24:00'],
    ['2026-12-03', '8:14'],
    ['2026-12-03', ''],
    [null, '08:14'],
    ['2026-12-03', 814],
  ]) {
    assert.equal(readBerlinTime(date, time), null, `${date} ${time}`);
  }
});

test('the Berlin day and hour, west and east of midnight UTC', () => {
  // 23:30 UTC on 3 December is 00:30 on the 4th in Berlin.
  assert.equal(berlinDay(Date.parse('2026-12-03T23:30:00Z')), '2026-12-04');
  assert.equal(berlinDay(Date.parse('2026-12-03T22:59:59Z')), '2026-12-03');
  assert.equal(berlinHour(Date.parse('2026-12-03T22:59:59Z')), '2026-12-03T23');
  // Summer: 22:30 UTC on 1 July is 00:30 on the 2nd.
  assert.equal(berlinDay(Date.parse('2026-07-01T22:30:00Z')), '2026-07-02');
  assert.equal(berlinHour(Date.parse('2026-07-01T22:30:00Z')), '2026-07-02T00');
});
