import test from 'node:test';
import assert from 'node:assert';
import { e2ee } from '../src/crypto';
import { config } from '../shared/config';
import { createTransport } from '../shared/transport';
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

// ---- end to end through an in-memory chat server -------------------------------------------------
function fakeServer() {
  const devices = new Map(), queues = new Map(), sockets = new Map();
  const cfg = { ...config, API_BASE_URL: 'https://chat.test', REQUEST_TIMEOUT_MS: 1000 };
  const deliver = (to) => {
    const ws = sockets.get(to);
    if (ws) for (const m of queues.get(to) ?? []) ws.onmessage({ data: JSON.stringify({ type: 'msg', id: m.id, envelope: m.envelope }) });
  };
  let n = 0;
  const fetch = async (url, init) => {
    const u = new URL(url);
    assert.ok(init.headers['X-PB-Sig'], 'every request is signed');
    const body = init.body && JSON.parse(init.body);
    const json = (o) => ({ ok: true, status: 200, json: async () => o });
    if (init.method === 'PUT') { devices.set(decodeURIComponent(u.pathname.split('/')[3]), body); return json({}); }
    if (init.method === 'GET') {
      const id = decodeURIComponent(u.pathname.split('/')[3]);
      return json({ devices: [...devices.values()].filter((d) => d.phoneId === id).map((d) => d.bundle) });
    }
    if (init.method === 'POST') {
      const q = queues.get(body.to) ?? []; q.push({ id: String(++n), envelope: body.envelope }); queues.set(body.to, q);
      deliver(body.to); return json({});
    }
  };
  class WS {
    readyState: number;
    dev = '';
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    constructor() { this.readyState = 1; setTimeout(() => this.onopen?.(), 0); }
    send(text) {
      const m = JSON.parse(text);
      if (m.type === 'auth') { sockets.set(m.device, this); this.dev = m.device; this.onmessage?.({ data: '{"type":"ready"}' }); deliver(m.device); }
      if (m.type === 'ack') queues.set(this.dev, (queues.get(this.dev) ?? []).filter((x) => x.id !== m.id));
    }
    close() { sockets.delete(this.dev); }
  }
  return { cfg, fetch, WS, queues, devices };
}

function app(server, label) {
  const store = new Map();
  const secret = { v: null as string | null };
  const transport = createTransport({ config: server.cfg, e2ee, fetch: server.fetch, WebSocket: server.WS as never });
  const chat = createChat({
    nacl, util, transport, onChange: () => {},
    store: { get: async (k) => store.get(k), set: async (k, v) => { store.set(k, v); }, keys: async () => [...store.keys()] },
    secrets: { get: async () => secret.v, set: async (v) => { secret.v = v; } },
  });
  return { chat, transport, store, label };
}
const settle = () => new Promise((r) => setTimeout(r, 30));

test('end to end: 1:1 and group chat through the server, server sees only ciphertext', async (t) => {
  const server = fakeServer();
  const [alice, bob, carol] = [app(server, 'A'), app(server, 'B'), app(server, 'C')];
  t.after(() => [alice, bob, carol].forEach((x) => x.transport.stop()));
  await Promise.all([alice.chat.ready, bob.chat.ready, carol.chat.ready]);
  await alice.chat.setProfile({ phone: '+91 98765 43210', name: 'Alice' });
  await bob.chat.setProfile({ phone: '+91 91234 56780', name: 'Bob' });
  await carol.chat.setProfile({ phone: '+91 90000 11111', name: 'Carol' });

  const id = await alice.chat.createDirect({ name: 'Bob', phone: '91234 56780' });
  await alice.chat.send(id, 'hi bob, secret!');
  await settle();
  const bobChat = bob.chat.list().find((c) => c.type === 'direct');
  assert.strictEqual(bobChat.messages[0].body, 'hi bob, secret!');
  assert.strictEqual(bobChat.members[0].phone, '+91 98765 43210');
  assert.strictEqual(alice.chat.list()[0].messages[0].status, 'sent');
  // replies go into the same chat on Alice's side
  await bob.chat.send(bobChat.id, 'hi alice');
  await settle();
  assert.strictEqual(alice.chat.list().length, 1);
  assert.strictEqual(alice.chat.list()[0].messages.at(-1).body, 'hi alice');

  const group = await alice.chat.createGroup('Trip', [{ name: 'Bob', phone: '91234 56780' }, { name: 'Carol', phone: '90000 11111' }]);
  await alice.chat.send(group, 'group plan');
  await alice.chat.send(group, 'second');
  await settle();
  for (const who of [bob, carol]) {
    const g = who.chat.list().find((c) => c.type === 'group');
    assert.deepStrictEqual(g.messages.map((m) => m.body), ['group plan', 'second']);
    assert.strictEqual(g.name, 'Trip');
    assert.ok(g.members.every((m) => m.name !== who.label)); // not listed as their own member
  }
  const seen = JSON.stringify([...server.queues.values()]) + JSON.stringify([...server.devices.values()]);
  assert.ok(!/secret|group plan|Alice|Bob|98765/.test(seen), 'server sees no plaintext, names or numbers');
  alice.transport.stop(); bob.transport.stop(); carol.transport.stop();
});

test('with the API url empty nothing touches the network and messages wait', async () => {
  const net = () => { throw new Error('network used'); };
  const transport = createTransport({ config: { ...config, API_BASE_URL: '' }, e2ee, fetch: net, WebSocket: net as never });
  const store = new Map(); let key: string | null = null;
  const chat = createChat({ nacl, util, transport, store: { get: async (k) => store.get(k), set: async (k, v) => { store.set(k, v); }, keys: async () => [...store.keys()] }, secrets: { get: async () => key, set: async (v) => { key = v; } } });
  await chat.ready;
  const id = await chat.createDirect({ name: 'X', phone: '98765 43210' });
  await chat.send(id, 'hello');
  assert.strictEqual(chat.list()[0].messages[0].status, 'waiting');
  assert.strictEqual(chat.status().state, 'unconfigured');
  // keys exist but are stored encrypted, never in clear
  assert.ok([...store.values()].every((v) => !v.includes('signSeed')));
  transport.stop();
});

test('a new device of a known contact is held back until approved', async (t) => {
  const server = fakeServer();
  const [alice, bob] = [app(server, 'A'), app(server, 'B')];
  const live = [alice, bob];
  t.after(() => live.forEach((x) => x.transport.stop()));
  await Promise.all([alice.chat.ready, bob.chat.ready]);
  await alice.chat.setProfile({ phone: '98765 43210', name: 'Alice' });
  await bob.chat.setProfile({ phone: '91234 56780', name: 'Bob' });
  const id = await alice.chat.createDirect({ name: 'Bob', phone: '91234 56780' });
  await alice.chat.send(id, 'one');
  const bob2 = app(server, 'B2'); // a second Bob device appears
  live.push(bob2);
  await bob2.chat.ready;
  await bob2.chat.setProfile({ phone: '91234 56780', name: 'Bob' });
  await alice.chat.send(id, 'two');
  await settle();
  assert.strictEqual(bob2.chat.list().length, 0);
  assert.strictEqual(alice.chat.status().pending.length, 1);
  const { phoneId, deviceId } = alice.chat.status().pending[0];
  await alice.chat.approve(phoneId, deviceId);
  await alice.chat.send(id, 'three');
  await settle();
  assert.strictEqual(bob2.chat.list()[0].messages[0].body, 'three');
  [alice, bob, bob2].forEach((x) => x.transport.stop());
});

test('chat history is opened lazily: newest first, older on request, unsent always', async () => {
  const records = new Map<string, string>();
  let secret: string | null = null;
  const store = { keys: async () => [...records.keys()], get: async (n: string) => records.get(n) ?? null, set: async (n: string, v: string) => { records.set(n, v); } };
  const secrets = { get: async () => secret, set: async (v: string) => { secret = v; } };
  const up = { start: async () => {}, send: async () => {}, status: () => ({ configured: true, state: 'online', phone: null, name: null, pending: [] }), setProfile: async () => {}, approve: async () => {}, stop: () => {} };
  const make = (transport: unknown) => createChat({ nacl, util, store, secrets, transport } as never);
  const a = make(up);
  await a.ready;
  const id = await a.createDirect({ name: 'Bo', phone: '+919876543210' });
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
