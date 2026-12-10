const test = require('node:test');
const assert = require('node:assert');
const { buildCalls } = require('../src/calls');
const { LinkStore } = require('../src/link');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('call log uses contact names and newest first', () => {
  const people = [{ name: 'Asha Rao', phones: ['+91 98765 43210'] }];
  const rows = buildCalls([
    { id: 1, number: '09876543210', name: '', kind: 'missed', time: 1, seconds: 0 },
    { id: 2, number: '5551234', name: 'Cached', kind: 'incoming', time: 2, seconds: 30 },
    { id: 3, number: '', name: '', kind: 'incoming', time: 3, seconds: 5 },
  ], people);
  assert.deepStrictEqual(rows.map((r) => r.name), ['Unknown', 'Cached', 'Asha Rao']);
  assert.strictEqual(rows[2].known, true);
  assert.strictEqual(rows[0].canCall, false);
});

test('link store names, renames and unlinks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'link-'));
  const store = new LinkStore(dir);
  assert.strictEqual(store.linked, false);
  assert.throws(() => store.rename('x'));
  assert.strictEqual(store.markLinked('Samsung SM-F976B'), true);
  store.rename('  My Fold  ');
  assert.strictEqual(new LinkStore(dir).view(false).name, 'My Fold');
  assert.strictEqual(store.markLinked('Samsung SM-F976B'), false); // reconnecting keeps the chosen name
  assert.strictEqual(store.view(true).name, 'My Fold');
  store.rename('');
  assert.strictEqual(store.view(true).name, 'Samsung SM-F976B');
  store.clear();
  assert.strictEqual(new LinkStore(dir).linked, false);
});
