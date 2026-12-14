// Runs the mailboxes: shows the local copy at once, syncs in the background, queues changes and outgoing mail
// while offline, and tells the rest of the app (window, tray, notifications) what changed.
import type { MailEvent, MailSettings, MailSummary, MailView, OutgoingMail } from '../types';
import type { MailCache, PendingOp } from './cache';
import { buildDocument } from './render';
import type { RemoteMail } from './remote';

export type Deps = {
  accounts: () => { id: string; email: string }[];
  makeRemote: (id: string) => RemoteMail;
  openCache: (id: string) => MailCache;
  removeCache: (id: string) => void;
  settings: () => MailSettings;
  emit: (event: MailEvent) => void;
};

const NETWORK = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE', 'NoConnection']);
export const isOffline = (err: unknown): boolean => {
  const e = err as { code?: string; message?: string };
  return NETWORK.has(String(e?.code)) || /getaddrinfo|network|socket hang up|connection closed|timed? ?out/i.test(String(e?.message));
};

export type MailList = { messages: MailSummary[]; total: number; syncedAt: number; outbox: number };

export class MailManager {
  private readonly remotes = new Map<string, RemoteMail>();
  private readonly caches = new Map<string, MailCache>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private stopped = false;

  constructor(private readonly deps: Deps) {}

  private cache(id: string): MailCache {
    let c = this.caches.get(id);
    if (!c) this.caches.set(id, (c = this.deps.openCache(id)));
    return c;
  }

  private remote(id: string): RemoteMail {
    let r = this.remotes.get(id);
    if (!r) {
      r = this.deps.makeRemote(id);
      r.onNewMail(() => void this.sync(id));
      this.remotes.set(id, r);
    }
    return r;
  }

  unreadTotal(): number {
    return this.deps.accounts().reduce((n, a) => n + this.cache(a.id).unread(), 0);
  }

  // ---- Reading (always from the local copy, so it is instant and works offline) -------------
  list(id: string, query = '', limit = 100): MailList {
    const c = this.cache(id);
    return { ...c.list(query, limit), syncedAt: c.data.syncedAt, outbox: c.data.outbox.length };
  }

  async read(id: string, uid: number, prefersDark: boolean, allowImages = false): Promise<MailView> {
    const c = this.cache(id);
    let body = c.body(uid);
    if (!body) {
      body = await this.remote(id).fetchBody(uid);
      c.putBody(body);
    }
    if (c.get(uid) && !c.get(uid)?.seen) this.setSeen(id, uid, true);
    return this.view(body, prefersDark, allowImages);
  }

  /** Same message again with different display choices (dark or original colours, pictures on). */
  render(id: string, uid: number, prefersDark: boolean, allowImages: boolean): MailView {
    const body = this.cache(id).body(uid);
    if (!body) throw new Error('Open the message first.');
    return this.view(body, prefersDark, allowImages);
  }

  private view(body: NonNullable<ReturnType<MailCache['body']>>, prefersDark: boolean, allowImages: boolean): MailView {
    const s = this.deps.settings();
    const dark = s.darkEmails === 'on' || (s.darkEmails === 'auto' && prefersDark);
    const { html, ...rest } = body;
    return { ...rest, srcdoc: buildDocument({ html, text: body.text, dark, remoteImages: s.remoteImages || allowImages }) };
  }

  // ---- Changing things: done here first, sent to the server when possible ---------------------
  setSeen(id: string, uid: number, seen: boolean): void {
    this.cache(id).change(uid, 'seen', seen);
    this.deps.emit({ type: 'unread', total: this.unreadTotal() });
    void this.applyPending(id);
  }

  setFlagged(id: string, uid: number, flagged: boolean): void {
    this.cache(id).change(uid, 'flag', flagged);
    void this.applyPending(id);
  }

  remove(id: string, uid: number): void {
    this.cache(id).change(uid, 'delete', true);
    this.deps.emit({ type: 'unread', total: this.unreadTotal() });
    void this.applyPending(id);
  }

  private async applyOne(id: string, op: PendingOp): Promise<void> {
    const r = this.remote(id);
    if (op.op === 'seen') await r.setFlag(op.uid, 'seen', op.value);
    else if (op.op === 'flag') await r.setFlag(op.uid, 'flagged', op.value);
    else await r.remove(op.uid);
  }

  private async applyPending(id: string): Promise<void> {
    const c = this.cache(id);
    for (const op of [...c.data.pending]) {
      try {
        await this.applyOne(id, op);
        c.done(op);
      } catch (err) {
        if (isOffline(err)) return; // try again at the next sync
        c.done(op); // the message is gone or the server refuses: do not retry forever
      }
    }
  }

  // ---- Sending ----------------------------------------------------------------------------------
  /** Sends now, or keeps the message in the outbox when there is no connection. Returns true if it was queued. */
  async send(id: string, mail: OutgoingMail): Promise<boolean> {
    try {
      await this.remote(id).send(mail);
      return false;
    } catch (err) {
      if (!isOffline(err)) throw err;
      this.cache(id).queue(mail);
      this.deps.emit({ type: 'changed', account: id });
      return true;
    }
  }

  private async flushOutbox(id: string): Promise<void> {
    const c = this.cache(id);
    for (const mail of [...c.data.outbox]) {
      try {
        await this.remote(id).send(mail);
        c.sent(mail);
      } catch (err) {
        if (isOffline(err)) return;
        throw err;
      }
    }
  }

  // ---- Syncing ------------------------------------------------------------------------------------
  /** One sync at a time per account; asking again while one runs shares that run. */
  sync(id: string): Promise<void> {
    const existing = this.running.get(id);
    if (existing) return existing;
    const run = this.doSync(id).finally(() => this.running.delete(id));
    this.running.set(id, run);
    return run;
  }

  private async doSync(id: string): Promise<void> {
    const c = this.cache(id);
    this.deps.emit({ type: 'status', account: id, state: 'syncing' });
    try {
      await this.applyPending(id);
      await this.flushOutbox(id);
      const first = c.data.syncedAt === 0;
      const flagsFrom = c.data.messages[Math.min(199, c.data.messages.length - 1)]?.uid ?? 0;
      let result = await this.remote(id).fetchNew(c.data.lastUid, flagsFrom);
      if (c.data.uidValidity && result.uidValidity !== c.data.uidValidity) {
        c.reset(result.uidValidity); // the server renumbered the mailbox: start over
        result = await this.remote(id).fetchNew(0, 0);
      }
      c.data.uidValidity = result.uidValidity;
      const added = c.merge(result.messages);
      const from = flagsFrom || Math.min(...result.messages.map((m) => m.uid), Number.MAX_SAFE_INTEGER);
      if (from < Number.MAX_SAFE_INTEGER) c.reconcile(result.flags, from);
      this.deps.emit({ type: 'changed', account: id });
      this.deps.emit({ type: 'unread', total: this.unreadTotal() });
      const fresh = added.filter((m) => !m.seen);
      if (!first && fresh.length) this.deps.emit({ type: 'new', account: id, messages: fresh });
      this.deps.emit({ type: 'status', account: id, state: 'idle' });
    } catch (err) {
      this.deps.emit({ type: 'status', account: id, state: isOffline(err) ? 'offline' : 'error', message: isOffline(err) ? undefined : (err as Error).message });
      this.remotes.get(id)?.close().catch(() => {});
      this.remotes.delete(id); // reconnect fresh next time
    }
  }

  /** Server-side search for older mail that is not in the local copy; results are added to it. */
  async searchServer(id: string, text: string): Promise<MailList> {
    const found = await this.remote(id).search(text);
    const c = this.cache(id);
    const seen = new Set(c.data.messages.map((m) => m.uid));
    const extra = found.filter((m) => !seen.has(m.uid));
    if (extra.length) c.merge(extra);
    return { ...c.list(text, 100), syncedAt: c.data.syncedAt, outbox: c.data.outbox.length };
  }

  // ---- Background checking ---------------------------------------------------------------------
  start(): void {
    this.stopped = false;
    for (const a of this.deps.accounts()) this.watch(a.id);
  }

  /** Check now, then again every few minutes (new mail also arrives instantly through IDLE). */
  watch(id: string): void {
    if (this.timers.has(id)) return;
    this.remote(id);
    const tick = (): void => {
      if (this.stopped) return;
      void this.sync(id).finally(() => {
        const t = setTimeout(tick, this.deps.settings().pollMinutes * 60_000);
        t.unref?.();
        this.timers.set(id, t);
      });
    };
    this.timers.set(id, setTimeout(() => {}, 0));
    tick();
  }

  checkAll(): Promise<void[]> {
    return Promise.all(this.deps.accounts().map((a) => this.sync(a.id)));
  }

  async forget(id: string): Promise<void> {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    await this.remotes.get(id)?.close().catch(() => {});
    this.remotes.delete(id);
    this.caches.delete(id);
    this.deps.removeCache(id);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const c of this.caches.values()) c.flush();
    await Promise.all([...this.remotes.values()].map((r) => r.close().catch(() => {})));
  }
}
