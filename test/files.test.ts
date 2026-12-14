import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { loadIdentity } from '../src/identity';
import { BridgeServer } from '../src/server';
import { attachFiles, safeName } from '../src/files';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pb-'));

test('cleans untrusted file names', () => {
  assert.strictEqual(safeName('../../.bashrc'), 'bashrc');
  assert.strictEqual(safeName('a\\b\u0000.txt'), 'b.txt');
  assert.strictEqual(safeName('..'), 'file');
});

test('transfers files both ways, only with the token', async (t) => {
  const identity = await loadIdentity(tmp());
  const server = new BridgeServer(identity);
  const folder = tmp();
  const files = attachFiles(server, identity.token, folder);
  const port = await server.listen(0);
  t.after(() => server.close());

  const call = (method, url, { token = identity.token, body, name }: { token?: string; body?: string; name?: string } = {}) =>
    new Promise<{ status?: number; body: string }>((resolve, reject) => {
      const headers = { authorization: `Bearer ${token}` };
      if (name) headers['x-file-name'] = encodeURIComponent(name);
      const req = https.request(
        { host: '127.0.0.1', port, path: url, method, headers, rejectUnauthorized: false, agent: false },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
        },
      );
      req.on('error', reject);
      req.end(body);
    });

  assert.strictEqual((await call('POST', '/files', { token: 'wrong', body: 'x' })).status, 401);
  for (const body of ['one', 'two']) {
    assert.strictEqual((await call('POST', '/files', { body, name: '../note.txt' })).status, 204);
  }
  assert.strictEqual(fs.readFileSync(path.join(folder, 'note.txt'), 'utf8'), 'one');
  assert.strictEqual(fs.readFileSync(path.join(folder, 'note (1).txt'), 'utf8'), 'two');

  const phone = new WebSocket(`wss://127.0.0.1:${port}`, {
    rejectUnauthorized: false, headers: { authorization: `Bearer ${identity.token}` },
  });
  await once(phone, 'open');
  let offer;
  phone.on('message', async (raw) => {
    offer = JSON.parse(raw.toString());
    const got = await call('GET', `/files/${offer.id}`);
    phone.send(JSON.stringify({ type: 'result', requestId: offer.requestId, ok: got.body === 'one' }));
  });
  await files.send(path.join(folder, 'note.txt'));
  assert.strictEqual(offer.size, 3);
  assert.strictEqual((await call('GET', `/files/${offer.id}`)).status, 404); // offer has expired
});
