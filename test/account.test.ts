import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { e2ee, config } from '../src/crypto';
import { createAccountClient, AccountError } from '../shared/account';
import type { Vault } from '../shared/types';

const enc = new TextEncoder();
const vaultOf = (): Vault => {
  const m = new Map<string, unknown>();
  return { get: async (k) => structuredClone(m.get(k)), set: async (k, v) => void m.set(k, structuredClone(v)) };
};

type Seen = { method: string; path: string; body: any };
function fakeServer(replies: (req: Seen) => { status?: number; body: unknown }) {
  const seen: Seen[] = [];
  const fetch = async (url: string, init: { method?: string; body?: string }) => {
    const path = url.replace('https://chat.test', '');
    const req = { method: init.method ?? 'GET', path, body: init.body ? JSON.parse(init.body) : undefined };
    seen.push(req);
    const { status = 200, body } = replies(req);
    return { ok: status < 400, status, json: async () => body };
  };
  return { seen, fetch };
}
const ok = (data: unknown) => ({ body: { success: true, data } });
const client = (fetch: any, base = 'https://chat.test', now = () => Date.UTC(2026, 11, 14, 8, 0, 0)) =>
  createAccountClient({ config: { ...config, API_BASE_URL: base }, e2ee, fetch, now });

test('without a server address every call says so instead of failing oddly', async () => {
  const account = client(async () => { throw new Error('must not be called'); }, '');
  await account.load(vaultOf());
  await assert.rejects(account.checkUsername('anna'), (e: AccountError) => e.code === 'NOT_CONFIGURED');
});

test('sign-up, phone registration and verification talk to the server as the contract says', async () => {
  const { seen, fetch } = fakeServer((req) => {
    if (req.path.startsWith('/user/username/')) return ok({ available: true, suggestions: [] });
    if (req.method === 'POST' && req.path === '/user') return ok({ id: 'u-1', username: 'anna', displayName: 'Anna', isVerified: false, registrationToken: 'tok' });
    if (req.path === '/user/u-1/devices') return ok({ id: 'd-1' });
    if (req.path === '/user/u-1/verification') return ok({ sendTo: '+911111111111', message: 'PB-ABCDEFGH', expiresAt: '2026-12-14T08:10:00.000Z' });
    if (req.path === '/user/u-1') return ok({ isVerified: true });
    return { status: 404, body: { success: false, code: 'USER_NOT_FOUND', error: 'nope' } };
  });
  const vault = vaultOf();
  const account = client(fetch);
  await account.load(vault);

  assert.deepEqual(await account.checkUsername(' Anna '), { available: true, suggestions: [] });
  assert.equal(seen[0].path, '/user/username/Anna/availability');

  await assert.rejects(account.signUp({ username: 'anna', displayName: 'Anna', phone: '123' }), (e: AccountError) => e.code === 'INVALID_PHONE');
  await account.signUp({ username: 'anna', displayName: 'Anna', phone: '+91 98765 43210' });

  await account.registerPhone('Pixel');
  const register = seen.find((s) => s.path === '/user/u-1/devices')!;
  assert.equal(register.body.kind, 'PHONE');
  assert.equal(register.body.registrationToken, 'tok');
  const b = register.body.bundle;
  assert.equal(b.phoneId, e2ee.phoneId('+91 98765 43210'));
  assert.ok(e2ee.verifyBundle(b)); // the server will check exactly this
  assert.equal(account.state().registrationToken, null); // used up

  assert.equal((await account.startVerification()).message, 'PB-ABCDEFGH');
  assert.deepEqual(await account.refresh(), { verified: true });

  // state survives a restart
  const again = client(fetch);
  assert.equal((await again.load(vault)).username, 'anna');
  assert.equal(again.identity().signPub, account.identity().signPub);
});

test('server errors become AccountError with the server\'s code and message', async () => {
  const { fetch } = fakeServer(() => ({ status: 409, body: { success: false, code: 'USERNAME_TAKEN', error: 'The username is already taken.', data: ['anna_'] } }));
  const account = client(fetch);
  await account.load(vaultOf());
  await assert.rejects(account.signUp({ username: 'anna', displayName: 'A', phone: '9876543210' }), (e: AccountError) => e.code === 'USERNAME_TAKEN' && /taken/.test(e.message));
  const validation = fakeServer(() => ({ status: 400, body: { statusCode: 400, message: ['username too short', 'bad characters'] } }));
  const other = client(validation.fetch);
  await other.load(vaultOf());
  await assert.rejects(other.checkUsername('x'), (e: AccountError) => /too short bad characters/.test(e.message));
  const down = client(async () => { throw new Error('offline'); });
  await down.load(vaultOf());
  await assert.rejects(down.checkUsername('x'), (e: AccountError) => e.code === 'NETWORK');
});

test('desktop linking: the phone signs an ISO-UTC approval the server can verify, and the desktop registers with it', async () => {
  const phone = client(async () => { throw new Error('unused'); });
  await phone.load(vaultOf());
  // pretend sign-up and registration already happened on the phone
  const phoneVault = vaultOf();
  const { fetch: f1 } = fakeServer((req) => (req.method === 'POST' && req.path === '/user' ? ok({ id: 'u-1', username: 'anna', displayName: 'Anna', registrationToken: 'tok' }) : ok({ id: 'd-1' })));
  const p = client(f1);
  await p.load(phoneVault);
  await p.signUp({ username: 'anna', displayName: 'Anna', phone: '+919876543210' });
  await p.registerPhone('Pixel');

  const { seen, fetch: f2 } = fakeServer(() => ok({ id: 'd-2' }));
  const desktop = client(f2);
  await desktop.load(vaultOf());
  const approval = p.approveDesktop(desktop.identity().signPub);
  assert.equal(approval.expires, '2026-12-14T08:05:00.000Z');
  // exactly the text the server verifies
  const text = `pb/link/v1|u-1|${desktop.identity().signPub}|${approval.expires}`;
  assert.ok(ed25519.verify(e2ee.b64decode(approval.sig), enc.encode(text), e2ee.b64decode(p.identity().signPub)));

  await desktop.registerDesktop('Fedora PC', approval);
  const body = seen[0].body;
  assert.equal(seen[0].path, '/user/u-1/devices');
  assert.deepEqual(body.linkProof, { expires: approval.expires, sig: approval.sig });
  assert.equal(body.kind, 'DESKTOP');
  assert.equal(body.bundle.phoneId, e2ee.phoneId('+919876543210')); // same number as the phone, as the server requires
  assert.ok(e2ee.verifyBundle(body.bundle));
  assert.equal(desktop.state().kind, 'DESKTOP');
});

test('revoking signs the exact text the server checks, with an ISO-UTC expiry', async () => {
  const { seen, fetch } = fakeServer((req) => (req.method === 'DELETE' ? ok({ revoked: 1 }) : req.path === '/user' ? ok({ id: 'u-1', username: 'anna', displayName: 'A', registrationToken: 't' }) : ok({ id: 'd-1' })));
  const account = client(fetch);
  await account.load(vaultOf());
  await account.signUp({ username: 'anna', displayName: 'A', phone: '9876543210' });
  await account.registerPhone('Pixel');
  assert.equal(await account.revoke('d-9'), 1);
  const del = seen.at(-1)!;
  assert.equal(del.method, 'DELETE');
  assert.equal(del.path, '/user/u-1/devices/d-9');
  assert.match(del.body.expires, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const text = `pb/revoke/v1|u-1|d-9|${del.body.expires}`;
  assert.ok(ed25519.verify(e2ee.b64decode(del.body.sig), enc.encode(text), e2ee.b64decode(account.identity().signPub)));
  assert.equal(account.state().deviceRowId, 'd-1'); // revoking another device leaves this one registered
  await account.revoke('d-1');
  assert.equal(account.state().deviceRowId, null);
});
