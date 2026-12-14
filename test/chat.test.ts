import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import nacl from 'tweetnacl';
import util from 'tweetnacl-util';
import { createChat } from '../shared/chat-core';
import { openChat } from '../src/chat';
import type { Transport } from '../shared/types';

// Stand-in for the desktop keyring.
const keyring = {
  getSelectedStorageBackend: () => 'gnome_libsecret',
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s).reverse(),
  decryptString: (b) => Buffer.from(b).reverse().toString(),
};
const asha = { name: 'Asha', phone: '+91 98765 43210' };
const ravi = { name: 'Ravi', phone: '91234 56780' };

test('saves chats and groups encrypted and reloads them', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-'));
  const chat = openChat(dir, keyring, () => {});
  const direct = await chat.createDirect(asha);
  assert.strictEqual(await chat.createDirect({ name: 'x', phone: '09876543210' }), direct);
  await assert.rejects(chat.createGroup('Trip', [asha]), /two other people/);
  const group = await chat.createGroup('Trip', [asha, ravi]);
  await chat.send(group, 'secret plan');

  const files = fs.readdirSync(path.join(dir, 'chat'));
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(dir, 'chat', f), 'utf8'), /secret|Asha|Trip/);

  const again = openChat(dir, keyring, () => {});
  await again.ready;
  assert.strictEqual(again.list().length, 2);
  assert.deepStrictEqual(again.list()[0].messages.map((m) => [m.body, m.status]), [['secret plan', 'waiting']]);

  fs.rmSync(path.join(dir, 'chat.key'));
  await assert.rejects(openChat(dir, keyring, () => {}).ready, /key is missing/);
});

test('a transport added later sends what was waiting and receives once', async () => {
  const records = new Map();
  let secret = null;
  const parts = {
    nacl,
    util,
    store: { get: async (k) => records.get(k), set: async (k, v) => void records.set(k, v), keys: async () => [...records.keys()] },
    secrets: { get: async () => secret, set: async (v) => { secret = v; } },
  };
  const offline = createChat(parts);
  await offline.send(await offline.createDirect(asha), 'hello');

  const sent = [];
  let deliver;
  const online = createChat({
    ...parts,
    transport: { send: async (_chat, m) => sent.push(m.body), start: async (o) => { deliver = o.onIncoming; } } as unknown as Transport,
  });
  await online.flush();
  assert.deepStrictEqual(sent, ['hello']);
  assert.strictEqual(online.list()[0].messages[0].status, 'sent');

  const { messages, ...details } = online.list()[0];
  const reply = { chat: details, message: { id: 'r1', body: 'hi', time: Date.now() } };
  deliver(reply);
  await deliver(reply);
  await online.flush();
  assert.strictEqual(online.list()[0].messages.length, 2);
});
