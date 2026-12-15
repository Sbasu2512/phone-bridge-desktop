import test from 'node:test';
import assert from 'node:assert';
import { e2ee } from '../src/crypto';
import { config } from '../shared/config';
import { createTransport } from '../shared/transport';
import { createAccountClient } from '../shared/account';
import { ed25519 } from '@noble/curves/ed25519.js';
import { createChat } from '../shared/chat-core';
import nacl from 'tweetnacl';
import util from 'tweetnacl-util';

test('direct messages: only the recipient opens them, tampering and wrong device fail', () => {
  const a = e2ee.createIdentity(), b = e2ee.createIdentity(), c = e2ee.createIdentity();
  const ba = e2ee.publicBundle(a, '+91 98765 43210'), bb = e2ee.publicBundle(b, '91234 56780');
  const env = e2ee.sealDirect(a, ba, bb, { body: 'hello' });
  assert.ok(!Buffer.from(env, 'base64').toString().includes('hello'));
  const out = e2ee.openDirect(b, env);
  assert.deepStrictEqual(out.plain, { body: 'hello' });
  assert.strictEqual(out.from.signPub, a.signPub);
  assert.throws(() => e2ee.openDirect(c, env), /another device/);
  const bad = JSON.parse(Buffer.from(env, 'base64').toString()); bad.c = bad.c.slice(0, -4) + 'AAAA';
  assert.throws(() => e2ee.openDirect(b, Buffer.from(JSON.stringify(bad)).toString('base64')));
  assert.notStrictEqual(e2ee.sealDirect(a, ba, bb, { body: 'hello' }), env); // fresh keys every time
});

test('a forged bundle is rejected', () => {
  const a = e2ee.createIdentity(), b = e2ee.createIdentity();
  const bb = e2ee.publicBundle(b, '91234 56780');
  assert.throws(() => e2ee.sealDirect(a, e2ee.publicBundle(a, '98765 43210'), { ...bb, boxPub: a.boxPub }, {}), /not valid/);
});

test('old prekeys are rotated and then destroyed', () => {
  const id = e2ee.createIdentity(0);
  const day = 86400000;
  assert.strictEqual(e2ee.maintain(id, 8 * day), true);
  assert.strictEqual(id.prekeys.length, 2);
  e2ee.maintain(id, 30 * day);
  assert.strictEqual(id.prekeys.length, 1);
});

test('group messages: chain moves forward, out of order works, replays and forgeries fail', () => {
  const a = e2ee.createIdentity(), mallory = e2ee.createIdentity();
  const mine = e2ee.newSenderKey();
  const peer = { ...mine, skipped: {} };
  const e0 = e2ee.sealGroup(a, mine, 'g1', { n: 0 }), e1 = e2ee.sealGroup(a, mine, 'g1', { n: 1 }), e2 = e2ee.sealGroup(a, mine, 'g1', { n: 2 });
  assert.deepStrictEqual(e2ee.openGroup(peer, e2, a.signPub), { n: 2 });
  assert.deepStrictEqual(e2ee.openGroup(peer, e0, a.signPub), { n: 0 });
  assert.throws(() => e2ee.openGroup(peer, e0, a.signPub), /Old or repeated/);
  assert.deepStrictEqual(e2ee.openGroup(peer, e1, a.signPub), { n: 1 });
  const forged = e2ee.sealGroup(mallory, { ...mine }, 'g1', { n: 9 });
  assert.throws(() => e2ee.openGroup({ ...mine, skipped: {} }, forged, a.signPub));
});

test('the padded size hides the message length', () => {
  const a = e2ee.createIdentity(), b = e2ee.createIdentity();
  const ba = e2ee.publicBundle(a, '98765 43210'), bb = e2ee.publicBundle(b, '91234 56780');
  const size = (s) => Buffer.from(JSON.parse(Buffer.from(e2ee.sealDirect(a, ba, bb, { k: s }), 'base64').toString()).c, 'base64').length;
  assert.strictEqual(size('hi'), size('a longer message than that'));
});

// ---- end to end through an in-memory chat server (speaks the real protocol) ---------------------
function fakeServer() {
  type Dev = { userId: string; bundle: any; kind: string };
  const users = new Map<string, { id: string; username: string; devices: Dev[] }>(); // by username
  const queues = new Map<string, any[]>(); // device signPub -> envelopes
  const sockets = new Map<string, any>();
  const media = new Map<string, Uint8Array>();
  const cfg = { ...config, API_BASE_URL: 'https://chat.test', REQUEST_TIMEOUT_MS: 1000, SEND_TIMEOUT_MS: 1000 };
  let n = 0;
  const push = (to: string) => {
    const ws = sockets.get(to);
    if (ws) for (const m of queues.get(to) ?? []) ws.onmessage?.({ data: JSON.stringify({ t: 'message', eid: m.eid, id: m.id, from: m.from, createdAt: new Date().toISOString(), envelope: m.envelope, media: m.media }) });
  };
  const reply = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => (status < 400 ? { success: true, data } : { success: false, ...(data as object) }), arrayBuffer: async () => new Uint8Array() as unknown as ArrayBuffer });
  const fetch = async (url: string, init: any) => {
    const u = new URL(url);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    const parts = u.pathname.split('/').filter(Boolean);
    if (u.pathname === '/user' && init.method === 'POST') {
      const user = { id: `u-${users.size + 1}`, username: body.username, devices: [] as Dev[] };
      users.set(body.username, user);
      return reply({ id: user.id, username: user.username, displayName: body.displayName, registrationToken: 'tok', isVerified: false }, 201);
    }
    if (parts[0] === 'user' && parts[2] === 'devices' && init.method === 'POST') {
      const user = [...users.values()].find((x) => x.id === parts[1])!;
      user.devices.push({ userId: user.id, bundle: body.bundle, kind: body.kind });
      return reply({ id: `d-${++n}`, kind: body.kind, bundle: body.bundle }, 201);
    }
    if (parts[0] === 'user' && parts[1] === 'username' && parts[3] === 'devices') {
      assert.ok(!init.headers['X-PB-Signature'], 'public key lookups need no signature');
      const user = users.get(decodeURIComponent(parts[2]));
      if (!user) return reply({ code: 'USER_NOT_FOUND', error: 'no such user' }, 404);
      return reply(user.devices.map((d) => ({ bundle: d.bundle, deviceId: d.bundle.signPub, revokedAt: null })));
    }
    assert.ok(init.headers['X-PB-Signature'] && init.headers['X-PB-Nonce'] && init.headers['X-PB-Content-Sha256'], 'media requests are signed');
    if (u.pathname === '/v1/media' && init.method === 'POST') {
      const id = `m-${++n}`; media.set(id, init.body); return reply({ mediaId: id, size: init.body.length }, 201);
    }
    if (parts[0] === 'v1' && parts[1] === 'media' && init.method === 'GET') {
      const bytes = media.get(parts[2]);
      return bytes ? { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } : reply({ code: 'MEDIA_NOT_FOUND', error: 'gone' }, 404);
    }
    return reply({ code: 'X', error: 'unexpected ' + u.pathname }, 500);
  };
  class WS {
    readyState = 1;
    dev = '';
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    nonce = `nonce-${Math.random()}`;
    constructor() { setTimeout(() => this.onmessage?.({ data: JSON.stringify({ t: 'challenge', nonce: this.nonce }) }), 0); }
    send(text: string) {
      const m = JSON.parse(text);
      const say = (f: object) => setTimeout(() => this.onmessage?.({ data: JSON.stringify(f) }), 0);
      if (m.t === 'auth') {
        assert.ok(ed25519.verify(util.decodeBase64(m.sig), new TextEncoder().encode(`pb/ws/v1|${this.nonce}`), util.decodeBase64(m.deviceId)), 'sign-in signature checks out');
        sockets.set(m.deviceId, this); this.dev = m.deviceId; say({ t: 'ready', userId: 'x', queued: 0 }); setTimeout(() => push(m.deviceId), 1);
      }
      if (m.t === 'send') {
        const known = new Set([...users.values()].flatMap((u) => u.devices.map((d) => d.bundle.signPub)));
        const unknown = m.to.filter((t: any) => !known.has(t.deviceId));
        if (unknown.length) return say({ t: 'rejected', id: m.id, code: 'UNKNOWN_DEVICE', deviceIds: unknown.map((t: any) => t.deviceId) });
        for (const t of m.to) {
          const q = queues.get(t.deviceId) ?? []; q.push({ eid: `e-${++n}`, id: m.id, from: this.dev, envelope: t.envelope, media: m.media ?? [] }); queues.set(t.deviceId, q);
          push(t.deviceId);
        }
        say({ t: 'accepted', id: m.id });
      }
      if (m.t === 'ack') queues.set(this.dev, (queues.get(this.dev) ?? []).filter((x) => x.eid !== m.eid));
    }
    close() { sockets.delete(this.dev); }
  }
  return { cfg, fetch, WS, queues, users, media, sockets };
}

function app(server, label, options: { onFile?: (f: any) => Promise<void> } = {}) {
  const store = new Map();
  const secret = { v: null as string | null };
  const account = createAccountClient({ config: server.cfg, e2ee, fetch: server.fetch });
  const transport = createTransport({ config: server.cfg, e2ee, fetch: server.fetch, WebSocket: server.WS as never, account });
  const chat = createChat({
    nacl, util, transport, onChange: () => {}, onFile: options.onFile,
    store: { get: async (k) => store.get(k), set: async (k, v) => { store.set(k, v); }, keys: async () => [...store.keys()] },
    secrets: { get: async () => secret.v, set: async (v) => { secret.v = v; } },
  });
  return { chat, transport, account, store, label };
}
const settle = () => new Promise((r) => setTimeout(r, 60));
async function signUp(who, username: string, phone: string) {
  await who.chat.ready;
  await who.account.load(who.chat.vault);
  await who.account.signUp({ username, displayName: username[0].toUpperCase() + username.slice(1), phone });
  await who.account.registerPhone('phone');
  await settle();
}

test('end to end: 1:1 and group chat through the server, server sees only ciphertext', async (t) => {
  const server = fakeServer();
  const [alice, bob, carol] = [app(server, 'A'), app(server, 'B'), app(server, 'C')];
  t.after(() => [alice, bob, carol].forEach((x) => x.transport.stop()));
  await signUp(alice, 'alice', '+91 98765 43210');
  await signUp(bob, 'bob', '+91 91234 56780');
  await signUp(carol, 'carol', '+91 90000 11111');
  assert.strictEqual(alice.chat.status().state, 'online');

  const id = await alice.chat.createDirect({ name: 'Bob', username: 'Bob' }); // names are case-insensitive
  await alice.chat.send(id, 'hi bob, secret!');
  await settle();
  const bobChat = bob.chat.list().find((c) => c.type === 'direct');
  assert.strictEqual(bobChat.messages[0].body, 'hi bob, secret!');
  assert.strictEqual(bobChat.members[0].username, 'alice');
  assert.strictEqual(alice.chat.list()[0].messages[0].status, 'sent');
  assert.strictEqual([...server.queues.values()].flat().length, 0, 'delivered messages are deleted from the server');
  // replies go into the same chat on Alice's side
  await bob.chat.send(bobChat.id, 'hi alice');
  await settle();
  assert.strictEqual(alice.chat.list().length, 1);
  assert.strictEqual(alice.chat.list()[0].messages.at(-1).body, 'hi alice');

  const group = await alice.chat.createGroup('Trip', [{ name: 'Bob', username: 'bob' }, { name: 'Carol', username: 'carol' }]);
  await alice.chat.send(group, 'group plan');
  await alice.chat.send(group, 'second');
  await settle();
  for (const who of [bob, carol]) {
    const g = who.chat.list().find((c) => c.type === 'group');
    assert.deepStrictEqual(g.messages.map((m) => m.body), ['group plan', 'second']);
    assert.strictEqual(g.name, 'Trip');
    assert.ok(g.members.every((m) => m.username !== who.label.toLowerCase())); // not listed as their own member
  }
  const seen = JSON.stringify([...server.users.values()]);
  assert.ok(!/secret|group plan|98765|Trip/.test(seen), 'server sees no plaintext or phone numbers');
});

test('with the API url empty nothing touches the network and messages wait', async () => {
  const net = () => { throw new Error('network used'); };
  const cfg = { ...config, API_BASE_URL: '' };
  const account = createAccountClient({ config: cfg, e2ee, fetch: net });
  const transport = createTransport({ config: cfg, e2ee, fetch: net, WebSocket: net as never, account });
  const store = new Map(); let key: string | null = null;
  const chat = createChat({ nacl, util, transport, store: { get: async (k) => store.get(k), set: async (k, v) => { store.set(k, v); }, keys: async () => [...store.keys()] }, secrets: { get: async () => key, set: async (v) => { key = v; } } });
  await chat.ready;
  const id = await chat.createDirect({ name: 'X', username: 'xavier' });
  await chat.send(id, 'hello');
  assert.strictEqual(chat.list()[0].messages[0].status, 'waiting');
  assert.strictEqual(chat.status().state, 'unconfigured');
  // keys exist but are stored encrypted, never in clear
  assert.ok([...store.values()].every((v) => !v.includes('signSeed')));
  transport.stop();
});

test('before the account exists messages wait, and go out by themselves once it is set up', async (t) => {
  const server = fakeServer();
  const [alice, bob] = [app(server, 'A'), app(server, 'B')];
  t.after(() => [alice, bob].forEach((x) => x.transport.stop()));
  await signUp(bob, 'bob', '91234 56780');
  await alice.chat.ready;
  assert.strictEqual(alice.chat.status().state, 'needs-account');
  const id = await alice.chat.createDirect({ name: 'Bob', username: 'bob' });
  await alice.chat.send(id, 'early');
  assert.strictEqual(alice.chat.list()[0].messages[0].status, 'waiting');
  await alice.account.signUp({ username: 'alice', displayName: 'Alice', phone: '98765 43210' });
  await alice.account.registerPhone('phone');
  await settle();
  assert.strictEqual(alice.chat.list()[0].messages[0].status, 'sent');
  assert.strictEqual(bob.chat.list()[0].messages[0].body, 'early');
});

test('a new device of a known contact is held back until approved', async (t) => {
  const server = fakeServer();
  const [alice, bob] = [app(server, 'A'), app(server, 'B')];
  const live = [alice, bob];
  t.after(() => live.forEach((x) => x.transport.stop()));
  await signUp(alice, 'alice', '98765 43210');
  await signUp(bob, 'bob', '91234 56780');
  const id = await alice.chat.createDirect({ name: 'Bob', username: 'bob' });
  await alice.chat.send(id, 'one');
  // Bob links a second device (a desktop): same account, its own keys.
  const bob2 = app(server, 'B2');
  live.push(bob2);
  await bob2.chat.ready;
  await bob2.account.load(bob2.chat.vault);
  await bob2.account.registerDesktop('desktop', bob.account.approveDesktop(bob2.account.identity().signPub));
  await settle();
  await alice.chat.send(id, 'two');
  await settle();
  assert.strictEqual(bob2.chat.list().length, 0);
  assert.strictEqual(alice.chat.status().pending.length, 1);
  const { username, deviceId } = alice.chat.status().pending[0];
  assert.strictEqual(username, 'bob');
  await alice.chat.approve(username, deviceId);
  await alice.chat.send(id, 'three');
  await settle();
  assert.strictEqual(bob2.chat.list()[0].messages[0].body, 'three');
  assert.deepStrictEqual(bob.chat.list()[0].messages.map((m) => m.body), ['one', 'two', 'three']);
});

test('pictures and files travel encrypted and are downloaded before the acknowledgement', async (t) => {
  const server = fakeServer();
  const got: { name: string; bytes: Uint8Array; chatId: string }[] = [];
  const alice = app(server, 'A');
  const bob = app(server, 'B', { onFile: async (f) => { got.push({ name: f.attachment.name, bytes: f.bytes, chatId: f.chatId }); } });
  t.after(() => [alice, bob].forEach((x) => x.transport.stop()));
  await signUp(alice, 'alice', '98765 43210');
  await signUp(bob, 'bob', '91234 56780');
  const photo = new TextEncoder().encode('PRETEND-JPEG-BYTES-'.repeat(50));
  const attachment = await alice.chat.uploadFile({ name: 'beach.jpg', mime: 'image/jpeg', bytes: photo });
  assert.ok(![...server.media.values()].some((b) => Buffer.from(b).includes('PRETEND-JPEG')), 'the server holds only ciphertext');
  const id = await alice.chat.createDirect({ name: 'Bob', username: 'bob' });
  await alice.chat.send(id, 'look', [attachment]);
  await settle();
  assert.strictEqual(got.length, 1);
  assert.strictEqual(got[0].name, 'beach.jpg');
  assert.deepStrictEqual(Buffer.from(got[0].bytes), Buffer.from(photo));
  const incoming = bob.chat.list()[0].messages[0];
  assert.strictEqual(incoming.attachments?.[0].mediaId, attachment.mediaId);
  // a wrong key cannot open the file
  const stored = [...server.media.values()][0];
  assert.throws(() => e2ee.openBlob(stored, e2ee.sealBlob(new Uint8Array(1)).key));
});

test('chat history is opened lazily: newest first, older on request, unsent always', async () => {
  const records = new Map<string, string>();
  let secret: string | null = null;
  const store = { keys: async () => [...records.keys()], get: async (n: string) => records.get(n) ?? null, set: async (n: string, v: string) => { records.set(n, v); } };
  const secrets = { get: async () => secret, set: async (v: string) => { secret = v; } };
  const up = { start: async () => {}, send: async () => {}, status: () => ({ configured: true, state: 'online', username: null, name: null, pending: [] }), approve: async () => {}, stop: () => {} };
  const make = (transport: unknown) => createChat({ nacl, util, store, secrets, transport } as never);
  const a = make(up);
  await a.ready;
  const id = await a.createDirect({ name: 'Bo', username: 'bo_x' });
  for (let i = 0; i < 60; i++) await a.send(id, `m${i}`); // all delivered
  const offline = make(null);
  await offline.ready;
  await offline.send(id, 'unsent'); // stays waiting
  const b = make(null); // restart
  await b.ready;
  let chat = b.list()[0];
  assert.equal(chat.total, 61);
  assert.deepEqual(chat.messages.map((m) => m.body), ['unsent']); // only the newest (which is also the unsent one)
  await b.load(id, 5);
  chat = b.list()[0];
  assert.equal(chat.messages.length, 15); // 5 on screen + 10 above
  assert.equal(chat.hasMore, true);
  assert.equal(chat.messages.at(-1)?.body, 'unsent');
  b.release(id);
  assert.equal(b.list()[0].messages.length, 1);
});
