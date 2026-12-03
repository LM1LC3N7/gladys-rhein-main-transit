// -----------------------------------------------------------------------------
// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, so a key renamed on one side only fails here.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import {
  ACTIONS,
  BUDGET_DEFAULT,
  BUDGET_MAX,
  BUDGET_MIN,
  REFRESH_DEFAULT,
  REFRESH_MAX,
  REFRESH_MIN,
  RMV_DAILY_LIMIT,
  SCENE_TRIGGER,
  STOP_SLOTS,
} from '../src/constants.js';
import { LANGUAGES, RMV_LANGUAGES, normalizeConfig, watchKeys } from '../src/config.js';
import { readMessage } from '../src/rmv.js';
import { buildDevices } from '../src/devices.js';
import { sceneData } from '../src/app.js';
import { START, message } from './helpers/setup.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const index = read('index.js');
const dockerfile = read('Dockerfile');
const SEMVER = /^\d+\.\d+\.\d+$/;

const ALL = Object.fromEntries(STOP_SLOTS.map((n) => [`stop${n}_id`, `300001${n}`]));

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, item] of node.entries()) yield* texts(item, `${path}[${i}]`);
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) yield* texts(value, `${path}.${key}`);
  }
}

test('the store basics; one version in the four places, never pinned', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  assert.match(manifest.version, SEMVER);
  assert.equal(
    manifest.docker_image,
    `ghcr.io/lm1lc3n7/gladys-rhein-main-transit:${manifest.version}`,
  );
  assert.equal(manifest.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(lock.name, pkg.name);
  assert.equal(pkg.name, 'gladys-rhein-main-transit');
  assert.equal(pkg.license, 'Apache-2.0');
  assert.equal(pkg.scripts.test, 'node --test --test-timeout=60000');
  assert.match(pkg.dependencies['@gladysassistant/integration-sdk'], /^\^\d+\.\d+\.\d+$/);
  assert.deepEqual(manifest.categories, ['transport']);
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.deepEqual(manifest.countries, ['DE']);
  assert.equal(manifest.gladys_version, '>=5.3.0', 'countries need 5.3.0');
  assert.equal(manifest.keywords, undefined);
  assert.equal(manifest.location, undefined, 'the house location is never asked');
  assert.match(
    manifest.cover_image,
    /^https:\/\/raw\.githubusercontent\.com\/LM1LC3N7\/gladys-rhein-main-transit\//,
  );
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
    assert.ok(read(`docs/${lang}.md`).length >= 300);
  }
  assert.match(manifest.description.en, /^Unofficial\./);
  assert.match(manifest.description.fr, /^Non officiel\./);
});

test('RMV terms: unofficial, RMV named as the data source, the quotas said', () => {
  assert.equal(manifest.name, 'Rhein-Main Transit (RMV data)');
  assert.doesNotMatch(manifest.name, /^RMV/);
  assert.ok(manifest.name.length <= 30, 'the store takes 30 characters at most');
  assert.match(manifest.description.en, /Data source: RMV/);
  assert.match(manifest.description.fr, /Source : RMV/);
  for (const file of ['README.md', 'docs/en.md']) {
    assert.match(read(file), /Data source: RMV/, file);
    assert.match(read(file), /not affiliated with/i, file);
    assert.match(read(file), /600 requests an hour and 5,?000 a day/, file);
  }
  assert.match(read('docs/fr.md'), /Source des données : RMV/);
  assert.match(read('docs/fr.md'), /600 requêtes par heure et 5 ?000 par jour/);
  assert.equal(BUDGET_MAX, RMV_DAILY_LIMIT);
  assert.match(read('THIRD_PARTY_NOTICES.md'), /Nutzungsbedingungen/);
});

test('the cover is an 800 x 534 PNG', () => {
  const png = readFileSync(new URL('../cover.png', import.meta.url));
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 800);
  assert.equal(png.readUInt32BE(20), 534);
});

test('every text is in English and French; placeholders too', () => {
  for (const [path, text] of texts(manifest)) {
    for (const lang of ['en', 'fr']) assert.ok(text[lang]?.trim(), `${path} needs ${lang}`);
  }
  for (const field of manifest.config_schema) {
    if ('placeholder' in field) assert.equal(typeof field.placeholder, 'object', field.key);
  }
});

test('the configuration matches the code; no key prefixed gladys_; the secret without default', () => {
  const fields = Object.fromEntries(manifest.config_schema.map((f) => [f.key, f]));
  const expected = [
    'intro',
    'access_key',
    'language',
    'rmv_language',
    'refresh_seconds',
    'daily_budget',
    'read_from',
    'read_until',
  ];
  for (const slot of STOP_SLOTS) {
    const keys = watchKeys(slot);
    expected.push(`stop${slot}`, keys.name, keys.id, keys.lines);
    assert.equal(fields[keys.id].required, false);
    assert.doesNotMatch(fields[keys.name].placeholder.en, /stop\d/);
  }
  assert.deepEqual(Object.keys(fields), expected);
  for (const key of Object.keys(fields)) assert.doesNotMatch(key, /^gladys_/i);
  const secret = fields.access_key;
  assert.equal(secret.type, 'secret');
  assert.equal('default' in secret, false);
  assert.equal(secret.required, false);
  assert.match(
    secret.description.en,
    /kept by Gladys in its database, never shown again, sent only to the RMV/,
  );
  assert.match(
    secret.description.fr,
    /gardée par Gladys dans sa base, jamais réaffichée, envoyée seulement au RMV/,
  );
  assert.equal(manifest.config_schema.filter((f) => f.type === 'secret').length, 1);
  assert.equal(fields.refresh_seconds.default, REFRESH_DEFAULT);
  assert.equal(fields.refresh_seconds.min, REFRESH_MIN);
  assert.equal(fields.refresh_seconds.max, REFRESH_MAX);
  assert.equal(fields.daily_budget.default, BUDGET_DEFAULT);
  assert.equal(fields.daily_budget.min, BUDGET_MIN);
  assert.equal(fields.daily_budget.max, BUDGET_MAX);
  assert.deepEqual(
    fields.language.options.map((o) => o.value),
    LANGUAGES,
  );
  assert.deepEqual(
    fields.rmv_language.options.map((o) => o.value),
    RMV_LANGUAGES,
  );
  for (const link of fields.intro.links) assert.match(link.url, /^https:\/\/www\.rmv\.de\//);
  const defaults = normalizeConfig({});
  assert.equal(defaults.refreshSeconds, fields.refresh_seconds.default);
  assert.equal(defaults.dailyBudget, fields.daily_budget.default);
  assert.equal(defaults.language, fields.language.default);
  assert.equal(defaults.rmvLanguage, fields.rmv_language.default);
  for (const field of manifest.config_schema.filter((f) => f.type === 'select')) {
    assert.ok(
      field.options.some((o) => o.value === field.default),
      field.key,
    );
  }
  // Every placeholder of an id and of the lines is a valid one.
  const id = fields.stop1_id.placeholder.en.replace(/^e\.g\. /, '');
  const lines = fields.stop1_lines.placeholder.en.replace(/^e\.g\. /, '');
  assert.deepEqual(normalizeConfig({ stop1_id: id, stop1_lines: lines }).errors, []);
});

test('actions, scene trigger and handlers agree; read-only', () => {
  assert.deepEqual(
    manifest.actions.map((a) => a.key),
    Object.values(ACTIONS),
  );
  assert.ok(manifest.actions[0].timeout_seconds >= 35, 'gap + 15 s request + Gladys');
  assert.ok(index.includes('onAction(ACTIONS.TEST'));
  assert.ok(index.includes("on('connected'"));
  assert.ok(index.includes('app.connected()'));
  assert.ok(!index.includes('onSetValue'), 'no command: read-only');
  assert.deepEqual(
    manifest.scene_triggers.map((s) => s.key),
    [SCENE_TRIGGER],
  );
  const trigger = manifest.scene_triggers[0];
  const device = trigger.fields.find((f) => f.key === 'device');
  assert.equal(device.required, true);
  assert.equal(device.source, 'devices');
  assert.deepEqual(
    trigger.fields.map((f) => f.key),
    ['device'],
  );
  assert.equal(manifest.scene_actions, undefined);
  assert.equal(manifest.widgets, undefined);
  for (const file of ['src/rmv.js', 'src/app.js']) {
    const code = read(file).replace(/\/\/.*$/gm, '');
    for (const word of ["'POST'", "'PUT'", "'DELETE'", 'Mozilla']) {
      assert.ok(!code.includes(word), `${file}: never ${word}`);
    }
  }
});

test('the scene data keys are declared (variables and fields), at most 30, flat', () => {
  const trigger = manifest.scene_triggers[0];
  const declared = new Set([...trigger.fields, ...trigger.variables].map((f) => f.key));
  for (const item of [
    message('HIM_1', START),
    message('HIM_2', START, { priority: undefined, text: undefined, messageCategory: undefined }),
  ]) {
    const data = sceneData('ext:rmv:stop:1-3000010', readMessage(item));
    for (const key of Object.keys(data)) assert.ok(declared.has(key), key);
    for (const key of declared) assert.ok(key in data, key);
    assert.ok(Object.keys(data).length <= 30);
    for (const value of Object.values(data)) {
      assert.ok(value === null || ['string', 'number', 'boolean'].includes(typeof value));
      if (typeof value === 'number') assert.ok(Number.isFinite(value));
      if (typeof value === 'string') assert.ok(value.length <= 1000);
    }
  }
});

test('the published devices follow the core rules (supported_options, units, NOT NULL)', () => {
  const gladys = createFakeGladys({ selector: 'rmv' });
  const devices = buildDevices(gladys, normalizeConfig(ALL));
  assert.equal(devices.length, 4);
  const core = new URL('../../../Gladys/server/utils/constants.js', import.meta.url);
  let unitsByCategory = null;
  if (existsSync(core)) {
    const require = createRequire(core);
    unitsByCategory = require(core.pathname).DEVICE_FEATURE_UNITS_BY_CATEGORY;
  }
  const ids = new Set();
  for (const device of devices) {
    assert.ok(!ids.has(device.external_id));
    ids.add(device.external_id);
    for (const feature of device.features) {
      assert.ok(!ids.has(feature.external_id));
      ids.add(feature.external_id);
      for (const key of ['name', 'min', 'max', 'read_only', 'has_feedback']) {
        assert.notEqual(feature[key], undefined, `${feature.external_id}.${key}`);
        assert.notEqual(feature[key], null, `${feature.external_id}.${key}`);
      }
      const options = feature.supported_options ?? [];
      const values = new Set();
      for (const option of options) {
        assert.deepEqual(Object.keys(option).sort(), ['label', 'value']);
        assert.equal(typeof option.label, 'string');
        assert.ok(option.label.length > 0 && option.label === option.label.trim());
        assert.ok(Number.isInteger(option.value) || typeof option.value === 'string');
        assert.ok(!values.has(String(option.value)));
        values.add(String(option.value));
      }
      assert.equal(feature.read_only, true);
      assert.notEqual(feature.type, 'binary');
      if (feature.unit && unitsByCategory) {
        assert.ok(unitsByCategory[feature.category]?.includes(feature.unit), feature.external_id);
      }
    }
  }
});

test('the licenses ship in the image; no name in LICENSE', () => {
  assert.match(dockerfile, /COPY LICENSE THIRD_PARTY_NOTICES\.md/);
  const license = read('LICENSE');
  assert.match(license, /Apache License\s+Version 2\.0/);
  assert.match(license, /Copyright \[yyyy\] \[name of copyright owner\]/);
  const notices = read('THIRD_PARTY_NOTICES.md');
  assert.match(notices, /RMV-Auskunft-API/);
});

test('the docs say what the data is not, and how it was tested', () => {
  for (const file of ['docs/en.md', 'README.md']) {
    assert.match(read(file), /never\s+tested\s+with\s+a\s+real\s+key/i, file);
  }
  assert.match(read('docs/fr.md'), /jamais\s+été\s+testée\s+avec\s+une\s+vraie\s+clé/i);
});
