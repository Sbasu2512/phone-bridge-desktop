const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { WebSocket } = require('ws');
const { loadIdentity } = require('../src/identity');
const { BridgeServer } = require('../src/server');

test('pairs, mirrors and dismisses', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-'));
  const identity = await loadIdentity(dir);
  assert.strictEqual((await loadIdentity(dir)).fingerprint, identity.fingerprint);
  assert.match(identity.fingerprint, /^[0-9A-F]{64}$/);

  const server = new BridgeServer(identity);
  const url = `wss://127.0.0.1:${await server.listen(0)}`;
  t.after(() => server.close());
  const connect = (token) =>
    new WebSocket(url, { rejectUnauthorized: false, headers: { authorization: `Bearer ${token}` } });

  await once(connect('wrong'), 'error');

  const phone = connect(identity.token);
  await once(phone, 'open');
  const next = () => once(server, 'state');
  const item = { key: 'k1', app: 'Chat', title: 'Hi', text: 'there', time: 1, clearable: true };

  let update = next();
  phone.send(JSON.stringify({ type: 'snapshot', items: [item] }));
  assert.deepStrictEqual((await update)[0].items, [item]);

  const command = once(phone, 'message');
  server.dismiss('k1');
  assert.deepStrictEqual(JSON.parse((await command)[0]), { type: 'dismiss', key: 'k1' });

  update = next();
  phone.send(JSON.stringify({ type: 'removed', key: 'k1' }));
  assert.deepStrictEqual((await update)[0].items, []);
});

test('unlink tells the phone, then rejects the old token', async () => {
  const { WebSocket } = require('ws');
  const crypto = require('node:crypto');
  const selfsigned = require('selfsigned');
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'x' }], { keySize: 2048, algorithm: 'sha256' });
  const server = new BridgeServer({ key: pems.private, cert: pems.cert, token: 'old' });
  const port = await server.listen(0);
  const open = (token) => new Promise((resolve) => {
    const ws = new WebSocket(`wss://127.0.0.1:${port}`, { headers: { authorization: `Bearer ${token}` }, rejectUnauthorized: false });
    ws.on('open', () => resolve(ws));
    ws.on('error', () => resolve(null));
    ws.on('unexpected-response', () => resolve(null));
  });
  const phone = await open('old');
  assert.ok(phone);
  const got = new Promise((resolve) => phone.on('message', (m) => resolve(JSON.parse(m.toString()))));
  const hello = new Promise((resolve) => server.once('hello', resolve));
  phone.send(JSON.stringify({ type: 'hello', device: 'Pixel' }));
  assert.strictEqual(await hello, 'Pixel');
  server.unlink(crypto.randomBytes(8).toString('hex'));
  assert.deepStrictEqual(await got, { type: 'unlink' });
  assert.strictEqual(await open('old'), null);
  server.close();
});
