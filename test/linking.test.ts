import test from 'node:test';
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import { linkChatAccount, readApproval } from '../src/linking';

const approval = { userId: 'u1', username: 'bob', phone: '+91 91234 56780', expires: '2026-12-15T12:00:00.000Z', sig: 'c2ln' };
const fakeAccount = (state: { deviceRowId: string | null; username: string | null } = { deviceRowId: null, username: null }) => {
  const calls: unknown[] = [];
  return {
    calls,
    state: () => state,
    identity: () => ({ signPub: 'DESKTOP-KEY' }),
    registerDesktop: async (name: string, a: unknown) => void calls.push([name, a]),
  } as never;
};
const fakePhone = (connected = true) => {
  const phone = Object.assign(new EventEmitter(), { phone: connected ? {} : null, sent: [] as unknown[], send(m: unknown) { this.sent.push(m); } });
  return phone;
};

test('sends the PC key to the phone and registers with the approval it returns', async () => {
  const phone = fakePhone();
  const account = fakeAccount();
  const done = linkChatAccount({ phone: phone as never, account, deviceName: 'my-pc', waitMs: 1000 });
  assert.deepStrictEqual(phone.sent, [{ type: 'link-request', signPub: 'DESKTOP-KEY', name: 'my-pc' }]);
  phone.emit('link-approval', approval);
  assert.strictEqual(await done, 'bob');
  assert.deepStrictEqual((account as unknown as { calls: unknown[] }).calls, [['my-pc', approval]]);
});

test('a refusal, a silent phone, a missing phone and garbage are all reported', async () => {
  const denied = fakePhone();
  const p1 = linkChatAccount({ phone: denied as never, account: fakeAccount(), deviceName: 'pc', waitMs: 1000 });
  denied.emit('link-denied');
  await assert.rejects(p1, /declined/);

  await assert.rejects(linkChatAccount({ phone: fakePhone() as never, account: fakeAccount(), deviceName: 'pc', waitMs: 20 }), /did not answer/);
  await assert.rejects(linkChatAccount({ phone: fakePhone(false) as never, account: fakeAccount(), deviceName: 'pc' }), /Connect your phone/);

  const junk = fakePhone();
  const p2 = linkChatAccount({ phone: junk as never, account: fakeAccount(), deviceName: 'pc', waitMs: 1000 });
  junk.emit('link-approval', { userId: 1 });
  await assert.rejects(p2, /could not be read/);
  assert.strictEqual(readApproval({ ...approval, sig: '' }), null);
});

test('an already linked PC does not ask the phone again', async () => {
  const phone = fakePhone();
  const name = await linkChatAccount({ phone: phone as never, account: fakeAccount({ deviceRowId: 'd1', username: 'bob' }), deviceName: 'pc' });
  assert.strictEqual(name, 'bob');
  assert.strictEqual(phone.sent.length, 0);
});
