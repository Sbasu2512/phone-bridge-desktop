import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseQuery, matches } from '../src/mail/search';
import { cleanHtml, buildDocument } from '../src/mail/render';
import { SecureFile } from '../src/mail/secureFile';
import { MailCache } from '../src/mail/cache';
import type { CacheData } from '../src/mail/cache';
import { MailManager } from '../src/mail/manager';
import type { RemoteMail, NewMail } from '../src/mail/remote';
import { detectProvider, serversFor } from '../src/mail/providers';
import { createSynced, mergeSynced, setValue } from '../shared/settings-sync';
import { DEFAULTS } from '../src/mail/settings';
import type { MailBody, MailEvent, MailSummary } from '../src/types';

const msg = (uid: number, over: Partial<MailSummary> = {}): MailSummary => ({
  uid, from: 'Anna', fromAddress: 'anna@example.com', to: 'me@example.com', subject: `Hello ${uid}`,
  date: Date.UTC(2026, 0, uid), seen: false, flagged: false, hasAttachment: false, ...over,
});
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pb-mail-'));
const key = new Uint8Array(32).fill(7);

test('search understands from:, is:, has:, dates and plain words', () => {
  const m = msg(5, { subject: 'Invoice March', hasAttachment: true, flagged: true });
  assert.ok(matches(m, parseQuery('from:anna invoice is:unread is:starred has:attachment')));
  assert.ok(!matches(m, parseQuery('is:read')));
  assert.ok(!matches(m, parseQuery('from:bob')));
  assert.ok(matches(m, parseQuery('after:2026-01-01 before:2026-02-01')));
  assert.ok(!matches(m, parseQuery('before:2026-01-02')));
  assert.ok(matches(m, parseQuery('subject:"invoice march"')));
});

test('html is cleaned, framed with a strict policy, and dark mode inverts', () => {
  const dirty = '<p onclick="x()">hi</p><script>alert(1)</script><a href="javascript:alert(1)">a</a><iframe src="x"></iframe>';
  const clean = cleanHtml(dirty);
  assert.ok(!/script|onclick|javascript:|iframe/i.test(clean));
  const doc = buildDocument({ html: dirty, text: '', dark: false, remoteImages: false });
  assert.match(doc, /default-src 'none'/);
  assert.ok(!/https:/.test(doc.match(/img-src[^;]*/)?.[0] ?? ''));
  assert.ok(buildDocument({ html: null, text: '<b>x</b>', dark: false, remoteImages: true }).includes('&lt;b&gt;'));
  assert.match(buildDocument({ html: '<p>x</p>', text: '', dark: true, remoteImages: false }), /invert\(1\)/);
  assert.match(buildDocument({ html: '<p>x</p>', text: '', dark: false, remoteImages: true }), /img-src data: cid: https:/);
});

test('the secure file is encrypted on disk and reads back', () => {
  const file = path.join(tmp(), 'c.bin');
  const f = new SecureFile<{ secret: string }>(file, key);
  f.write({ secret: 'correct horse' });
  f.flush();
  assert.ok(!fs.readFileSync(file, 'utf8').includes('correct'));
  assert.deepEqual(new SecureFile<{ secret: string }>(file, key).read(), { secret: 'correct horse' });
  assert.equal(new SecureFile(file, new Uint8Array(32)).read(), null); // wrong key
});

test('settings merge key by key, newest wins, unknown keys ignored', () => {
  const a = setValue(createSynced(DEFAULTS), 'pollMinutes', 10, 100);
  const b = setValue(createSynced(DEFAULTS), 'darkEmails', 'on', 200);
  const merged = mergeSynced(a, { ...b, values: { ...b.values, bogus: 1 } as never });
  assert.equal(merged.values.pollMinutes, 10);
  assert.equal(merged.values.darkEmails, 'on');
  assert.ok(!('bogus' in merged.values));
  assert.equal(mergeSynced(merged, a).values.darkEmails, 'on');
});

test('providers: presets, consumer outlook smtp, domain and MX detection', async () => {
  assert.deepEqual(serversFor({ provider: 'icloud', email: 'a@icloud.com' }).imap, ['imap.mail.me.com', 993]);
  assert.equal(serversFor({ provider: 'microsoft', email: 'a@outlook.com' }).smtp[0], 'smtp-mail.outlook.com');
  assert.throws(() => serversFor({ provider: 'other', email: 'a@b.c' }));
  const none = async () => { throw new Error('no network'); };
  assert.equal((await detectProvider('a@gmail.com', none)).provider, 'gmail');
  assert.equal((await detectProvider('a@zoho.in', none)).provider, 'zohoin');
  assert.equal((await detectProvider('a@corp.com', async () => [{ exchange: 'aspmx.l.google.com' }])).provider, 'gmail');
  assert.equal((await detectProvider('a@corp.com', async () => [{ exchange: 'mx.zoho.in' }])).provider, 'zohoin');
  const other = await detectProvider('a@corp.example', none);
  assert.deepEqual(other, { provider: 'other', imapHost: 'imap.corp.example', smtpHost: 'smtp.corp.example' });
});

// ---- Manager with a fake server -----------------------------------------------------------------
class Fake implements RemoteMail {
  online = true;
  uidValidity = 1;
  messages: MailSummary[] = [];
  sent: unknown[] = [];
  ops: string[] = [];
  private cb: () => void = () => {};
  private check() { if (!this.online) throw Object.assign(new Error('down'), { code: 'ENOTFOUND' }); }
  async fetchNew(since: number, flagsFrom: number): Promise<NewMail> {
    this.check();
    const messages = this.messages.filter((m) => m.uid > since).map((m) => ({ ...m }));
    const flags = new Map(this.messages.filter((m) => m.uid >= flagsFrom).map((m) => [m.uid, { seen: m.seen, flagged: m.flagged }]));
    return { uidValidity: this.uidValidity, messages, flags };
  }
  async fetchBody(uid: number): Promise<MailBody> {
    this.check();
    const m = this.messages.find((x) => x.uid === uid)!;
    return { uid, subject: m.subject, from: m.from, replyTo: m.fromAddress, to: m.to, messageId: `<${uid}@x>`, text: 'body text', html: null, remoteImages: false, attachments: [] };
  }
  async setFlag(uid: number, flag: 'seen' | 'flagged', on: boolean) { this.check(); this.ops.push(`${flag}:${uid}:${on}`); const m = this.messages.find((x) => x.uid === uid); if (m) m[flag === 'seen' ? 'seen' : 'flagged'] = on; }
  async remove(uid: number) { this.check(); this.ops.push(`rm:${uid}`); this.messages = this.messages.filter((m) => m.uid !== uid); }
  async search() { this.check(); return []; }
  async send(mail: unknown) { this.check(); this.sent.push(mail); }
  onNewMail(cb: () => void) { this.cb = cb; }
  async close() {}
  ping() { this.cb(); }
}

function setup() {
  const dir = tmp();
  const remote = new Fake();
  const events: MailEvent[] = [];
  const open = () => new MailCache(new SecureFile<CacheData>(path.join(dir, 'a.bin'), key));
  const manager = new MailManager({
    accounts: () => [{ id: 'a', email: 'me@example.com' }],
    makeRemote: () => remote,
    openCache: open,
    removeCache: () => {},
    settings: () => ({ ...DEFAULTS, pollMinutes: 60 }),
    emit: (e) => events.push(e),
  });
  return { dir, remote, events, manager, open };
}

test('manager: first sync is silent, later unread mail raises a "new" event and unread count', async () => {
  const { remote, events, manager } = setup();
  remote.messages = [msg(1), msg(2)];
  await manager.sync('a');
  assert.equal(manager.list('a').total, 2);
  assert.equal(manager.unreadTotal(), 2);
  assert.ok(!events.some((e) => e.type === 'new'));
  remote.messages.push(msg(3));
  await manager.sync('a');
  const fresh = events.find((e) => e.type === 'new');
  assert.ok(fresh && fresh.type === 'new' && fresh.messages[0].uid === 3);
  assert.equal(manager.unreadTotal(), 3);
  assert.equal(manager.list('a', 'is:unread hello 3').total, 1);
});

test('manager: works offline — reads cache, queues changes and mail, replays when back online', async () => {
  const { remote, manager, dir, open } = setup();
  remote.messages = [msg(1), msg(2)];
  await manager.sync('a');
  await manager.read('a', 1, false); // body cached
  remote.online = false;
  const view = await manager.read('a', 1, true);
  assert.match(view.srcdoc, /body text/);
  manager.setSeen('a', 2, true);
  manager.setFlagged('a', 2, true);
  manager.remove('a', 1);
  assert.equal(manager.list('a').total, 1);
  assert.equal(await manager.send('a', { to: 'x@y.z', subject: 's', text: 't' }), true);
  assert.equal(manager.list('a').outbox, 1);
  await manager.sync('a'); // still offline: nothing lost
  assert.equal(manager.list('a').outbox, 1);
  // survives a restart (new cache reading the encrypted file)
  manager.stop();
  const again = open();
  assert.equal(again.data.outbox.length, 1);
  assert.ok(again.data.pending.length >= 3);
  remote.online = true;
  await manager.sync('a');
  assert.equal(remote.sent.length, 1);
  assert.equal(manager.list('a').outbox, 0);
  assert.ok(remote.ops.includes('seen:2:true') && remote.ops.includes('flagged:2:true') && remote.ops.includes('rm:1'));
  assert.ok(fs.existsSync(path.join(dir, 'a.bin')));
});

test('manager: server renumbering (uidValidity) starts the local copy over', async () => {
  const { remote, manager } = setup();
  remote.messages = [msg(1), msg(2)];
  await manager.sync('a');
  remote.uidValidity = 2;
  remote.messages = [msg(1, { subject: 'fresh' })];
  await manager.sync('a');
  assert.deepEqual(manager.list('a').messages.map((m) => m.subject), ['fresh']);
});

test('manager: a message deleted elsewhere disappears locally', async () => {
  const { remote, manager } = setup();
  remote.messages = [msg(1), msg(2), msg(3)];
  await manager.sync('a');
  remote.messages = remote.messages.filter((m) => m.uid !== 2);
  await manager.sync('a');
  assert.deepEqual(manager.list('a').messages.map((m) => m.uid), [3, 1]);
});
