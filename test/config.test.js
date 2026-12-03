// The configuration read strictly: a refused field is named, never echoed;
// the key is never echoed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, readClock, readLines, readNumber } from '../src/config.js';
import { configErrors } from '../src/i18n.js';

test('defaults; the stops in order', () => {
  const c = normalizeConfig({
    stop3_id: ' 3000001 ',
    stop1_id: 3000010,
    access_key: ' abcdef12-3456-78 ',
  });
  assert.equal(c.language, 'en');
  assert.equal(c.rmvLanguage, 'de');
  assert.equal(c.refreshSeconds, 120);
  assert.equal(c.dailyBudget, 4000);
  assert.equal(c.key, 'abcdef12-3456-78');
  assert.deepEqual(
    c.watches.map((w) => `${w.slot}:${w.id}`),
    ['1:3000010', '3:3000001'],
  );
  assert.deepEqual(c.errors, []);
  assert.equal(normalizeConfig({ rmv_language: 'en' }).rmvLanguage, 'en');
  assert.equal(normalizeConfig({ rmv_language: 'fr' }).rmvLanguage, 'de');
});

test('numbers are plain decimals in range; blank is the default, never 0', () => {
  assert.equal(readNumber(''), null);
  assert.equal(readNumber('  '), null);
  assert.ok(Number.isNaN(readNumber('1e3')));
  assert.ok(Number.isNaN(readNumber('0x10')));
  assert.equal(readNumber(' 90 '), 90);
  assert.equal(normalizeConfig({ refresh_seconds: '' }).refreshSeconds, 120);
  for (const [value, ok] of [
    ['59', false],
    ['60', true],
    ['900', true],
    ['901', false],
    ['90.5', false],
    ['0', false],
  ]) {
    const c = normalizeConfig({ refresh_seconds: value });
    assert.equal(c.errors.length === 0, ok, value);
    if (!ok) assert.equal(c.refreshSeconds, 120);
  }
  for (const [value, ok] of [
    ['199', false],
    ['200', true],
    ['5000', true],
    ['5001', false],
  ]) {
    const c = normalizeConfig({ daily_budget: value });
    assert.equal(c.errors.length === 0, ok, value);
    if (!ok) assert.equal(c.dailyBudget, 4000);
  }
});

test('stop ids: 6 to 9 digits only, never a name nor a HAFAS location string', () => {
  for (const [id, ok] of [
    ['3000010', true],
    ['300001', true],
    ['300001000', true],
    ['30000', false],
    ['3000010000', false],
    ['A=1@O=Frankfurt@L=3000010@', false],
    ['3000010;', false],
    ['30 00010', false],
  ]) {
    const c = normalizeConfig({ stop1_id: id });
    assert.equal(c.watches.length === 1, ok, id);
  }
});

test('lines: letters and digits, normalised, unique, bounded', () => {
  assert.deepEqual(readLines('S8, s 8; U4,51'), { lines: ['S8', 'U4', '51'] });
  assert.deepEqual(readLines(''), { lines: [] });
  assert.deepEqual(readLines('S8, U-4'), { error: 'lines_invalid' });
  assert.deepEqual(readLines('1,2,3,4,5,6,7,8,9'), { error: 'lines_too_many' });
  assert.deepEqual(readLines('S8\u0007'), { error: 'lines_invalid' });
});

test('a refused key or name is named, never echoed; a refused key is no key', () => {
  const c = normalizeConfig({
    stop1_id: '3000010',
    stop1_name: 'Home\u0000',
    access_key: 'secret key with spaces',
  });
  assert.equal(c.key, null);
  assert.equal(c.watches.length, 0);
  assert.deepEqual(
    c.errors.map((e) => e.field),
    ['access_key', 'stop1_name'],
  );
  const text = JSON.stringify(configErrors(c.errors));
  assert.ok(!text.includes('secret'));
  assert.match(text, /Field access_key is not an RMV access key/);
  assert.match(text, /Le champ stop1_name est invalide/);
});

test('the reading window: both ends HH:MM or none; a refused one reads all day', () => {
  assert.equal(normalizeConfig({}).window, null);
  assert.deepEqual(normalizeConfig({ read_from: ' 6:30 ', read_until: '09:00' }).window, {
    from: 390,
    until: 540,
  });
  assert.deepEqual(normalizeConfig({ read_from: '22:00', read_until: '01:00' }).window, {
    from: 1320,
    until: 60,
  });
  assert.equal(readClock('00:00'), 0);
  assert.equal(readClock('23:59'), 1439);
  for (const [from, to, errors] of [
    ['24:00', '09:00', ['read_from:window_time']],
    ['07:60', '09:00', ['read_from:window_time']],
    ['7h', '9h', ['read_from:window_time', 'read_until:window_time']],
    ['07:00:00', '09:00', ['read_from:window_time']],
    ['', '09:00', ['read_from:window_pair']],
    ['07:00', '', ['read_until:window_pair']],
    ['07:00', '07:00', ['read_until:window_empty']],
    ['07:00', 900, ['read_until:window_time']],
  ]) {
    const c = normalizeConfig({ read_from: from, read_until: to });
    assert.equal(c.window, null, `${from}-${to}`);
    assert.deepEqual(
      c.errors.map((e) => `${e.field}:${e.code}`),
      errors,
      `${from}-${to}`,
    );
  }
  const text = configErrors(normalizeConfig({ read_from: '25:00', read_until: '09:00' }).errors);
  assert.match(text.en, /Field read_from is not a time HH:MM .*: reads all day/);
  assert.match(text.fr, /Le champ read_from n'est pas une heure HH:MM/);
});
