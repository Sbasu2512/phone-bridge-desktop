import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { ContactStore, toVCard } from '../src/contacts';
import { buildThreads } from '../src/messages';
import { loadIdentity } from '../src/identity';
import { BridgeServer } from '../src/server';
import { Weather } from '../src/weather';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pb-'));
const person = (id, name, phones = [], emails = []) => ({ id, name, phones, emails });

test('suggests, merges, remembers and saves contacts', () => {
  const folder = tmp();
  const store = new ContactStore(folder);
  const contacts = [
    person('1', 'Asha', ['+91 98765 43210']),
    person('2', 'Asha R', ['098765 43210'], ['asha@example.com']),
    person('3', 'Ravi', ['11111']),
    person('4', 'Ravi', ['22222']),
  ];
  store.update({ permission: true, contacts });
  assert.deepStrictEqual(store.view().suggestions.map((s) => s.reason), ['Same phone number', 'Same name']);

  store.merge('1', '2');
  store.keepSeparate('3', '4');
  const view = new ContactStore(folder).view(); // reload from disk
  assert.strictEqual(view.suggestions.length, 0);
  assert.strictEqual(view.people.length, 3);
  assert.strictEqual(view.people[0].phones.length, 1);
  assert.match(fs.readFileSync(path.join(folder, 'contacts.vcf'), 'utf8'), /FN:Asha R\r\n/);

  store.update({ permission: false, contacts: [] });
  assert.strictEqual(store.people().length, 3);
  store.unmerge(['1', '2']);
  assert.strictEqual(store.view().people.length, 4);
  assert.strictEqual(store.view().suggestions.length, 0);
});

test('escapes vCard text', () => {
  const card = toVCard([person('1', 'A;B,\nEND:VCARD')]);
  assert.ok(card.includes(String.raw`FN:A\;B\,\nEND:VCARD` + '\r\n'));
});

test('threads messages by number and names them', () => {
  const m = (address: string, time: number) => ({ id: `${address}-${time}`, address, time, body: 'x', outgoing: false });
  const threads = buildThreads(
    [m('+919876543210', 1), m('09876543210', 3), m('VM-BANK', 2)],
    [person('1', 'Asha', ['98765 43210'])],
  );
  assert.deepStrictEqual(threads.map((t) => [t.name, t.messages.length, t.canReply]), [['Asha', 2, true], ['VM-BANK', 1, false]]);
});

test('commands are confirmed, failed or rejected on disconnect', async (t) => {
  const identity = await loadIdentity(tmp());
  const server = new BridgeServer(identity);
  const port = await server.listen(0);
  t.after(() => server.close());
  await assert.rejects(server.request({ type: 'x' }), /not connected/);

  const phone = new WebSocket(`wss://127.0.0.1:${port}`, {
    rejectUnauthorized: false, headers: { authorization: `Bearer ${identity.token}` },
  });
  await once(phone, 'open');
  phone.on('message', (raw) => {
    const { type, requestId } = JSON.parse(raw.toString());
    if (type === 'drop') return phone.close();
    phone.send(JSON.stringify({ type: 'result', requestId, ok: type === 'good', error: 'nope' }));
  });
  await server.request({ type: 'good' });
  await assert.rejects(server.request({ type: 'bad' }), /nope/);
  await assert.rejects(server.request({ type: 'drop' }), /disconnected/);
});

test('reads a forecast', async (t) => {
  const real = global.fetch;
  t.after(() => { global.fetch = real; });
  global.fetch = async (url) => Response.json(String(url).includes('geocoding')
    ? { results: [{ name: 'Pune', latitude: 1, longitude: 2 }] }
    : {
      current: { temperature_2m: 25, weather_code: 0 },
      daily: { time: ['2026-12-05'], weather_code: [1], temperature_2m_max: [30], temperature_2m_min: [18], precipitation_probability_max: [5] },
    });
  const weather = new Weather(path.join(tmp(), 'w.json'));
  await weather.setCity('pune');
  assert.deepStrictEqual((await weather.forecast()).days[0], { date: '2026-12-05', code: 1, max: 30, min: 18, rain: 5 });
});

test('keeps texts sent from the PC until the phone reports them', () => {
  const sent = [{ id: 'pc-1', address: '+91 98765 43210', body: 'hi', time: 1000, outgoing: true, status: 'ok' }];
  const alone = buildThreads([], [], sent);
  assert.strictEqual(alone[0].messages.length, 1);
  const phone = [{ id: '9', address: '09876543210', body: 'hi', time: 2000, outgoing: true, status: 'ok' }];
  const merged = buildThreads(phone, [], sent);
  assert.strictEqual(merged[0].messages.length, 1);
  assert.strictEqual(merged[0].messages[0].id, '9');
});
