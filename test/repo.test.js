'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CENTRES } = require('../functions/crm_reader/data-centres');

const dir = path.join(__dirname, '../functions/crm_reader');
const files = fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.js') && !f.includes('node_modules'));
const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');

test('the app and a scope are passed to the SDK every time', () => {
  assert.ok(files.length >= 9);
  for (const file of files) {
    const code = read(file);
    assert.doesNotMatch(code, /new (Cache|Connections|Datastore)\(\s*\)/, file);
    assert.doesNotMatch(code, /zcAuth\.init\(\s*\w+\s*\)/, file);
    if (!['catalyst.js', path.join('fallback', 'token-store.js')].includes(file)) assert.doesNotMatch(code, /@zcatalyst\//, file);
  }
});

test('no UPDATE decides who may refresh', () => {
  assert.doesNotMatch(read('fallback/token-store.js'), /UPDATE \w+ SET/i);
});

test('the SDK versions are pinned, installed as pinned, and at 1.x', () => {
  const { dependencies } = JSON.parse(read('package.json'));
  const { packages } = JSON.parse(read('package-lock.json'));
  for (const [name, version] of Object.entries(dependencies)) {
    assert.match(version, /^1\.\d+\.\d+$/);
    assert.equal(packages[`node_modules/${name}`].version, version);
  }
});

test('each data centre pairs an accounts server with the API domain of the same place', () => {
  for (const [name, { accounts, api }] of Object.entries(CENTRES)) {
    const ending = accounts.replace(/^https:\/\/accounts\.zoho(cloud)?/, '');
    assert.equal(api, `https://www.zohoapis${ending}`, name);
  }
});

test('without the fallback folder, the connection way still loads', () => {
  for (const file of files.filter((f) => !f.startsWith('fallback'))) {
    assert.doesNotMatch(read(file), /^(const|let|var) .*fallback/m, file);
  }
});
