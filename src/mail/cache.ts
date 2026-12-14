// The local copy of one mailbox: what makes opening instant and everything work offline.
import type { MailBody, MailSummary, OutgoingMail } from '../types';
import { matches, parseQuery } from './search';
import type { SecureFile } from './secureFile';

export type PendingOp = { uid: number; op: 'seen' | 'flag' | 'delete'; value: boolean };
export type CacheData = {
  v: 1;
  uidValidity: number;
  lastUid: number;
  messages: MailSummary[]; // newest first
  bodies: Record<number, MailBody>;
  bodyOrder: number[]; // oldest opened first, so the oldest copies are dropped first
  pending: PendingOp[]; // changes made offline, replayed when the server is reachable
  outbox: OutgoingMail[]; // messages waiting to be sent
  syncedAt: number;
};

const MAX_MESSAGES = 2000;
const MAX_BODIES = 150;
const empty = (): CacheData => ({ v: 1, uidValidity: 0, lastUid: 0, messages: [], bodies: {}, bodyOrder: [], pending: [], outbox: [], syncedAt: 0 });

export class MailCache {
  readonly data: CacheData;

  constructor(private readonly file: SecureFile<CacheData>) {
    const saved = file.read();
    this.data = saved?.v === 1 ? saved : empty();
  }

  private save(): void {
    this.file.write(this.data);
  }

  reset(uidValidity: number): void {
    Object.assign(this.data, empty(), { uidValidity, pending: this.data.pending, outbox: this.data.outbox });
    this.save();
  }

  /** Add or update messages from the server. Returns the ones that were not here before. */
  merge(incoming: MailSummary[]): MailSummary[] {
    const byUid = new Map(this.data.messages.map((m) => [m.uid, m]));
    const added: MailSummary[] = [];
    for (const m of incoming) {
      if (!byUid.has(m.uid)) added.push(m);
      byUid.set(m.uid, m);
      this.data.lastUid = Math.max(this.data.lastUid, m.uid);
    }
    this.data.messages = [...byUid.values()].sort((a, b) => b.uid - a.uid).slice(0, MAX_MESSAGES);
    this.data.syncedAt = Date.now();
    this.save();
    return added;
  }

  /** Apply flag state from the server and drop messages that no longer exist there (from `fromUid` upward). */
  reconcile(flags: Map<number, { seen: boolean; flagged: boolean }>, fromUid: number): void {
    const queued = new Set(this.data.pending.map((p) => p.uid));
    this.data.messages = this.data.messages.filter((m) => m.uid < fromUid || flags.has(m.uid) || queued.has(m.uid));
    for (const m of this.data.messages) {
      const f = flags.get(m.uid);
      if (f && !queued.has(m.uid)) Object.assign(m, f);
    }
    this.save();
  }

  get(uid: number): MailSummary | undefined {
    return this.data.messages.find((m) => m.uid === uid);
  }

  unread(): number {
    return this.data.messages.filter((m) => !m.seen).length;
  }

  list(query: string, limit: number): { messages: MailSummary[]; total: number } {
    const q = parseQuery(query);
    const all = query.trim() ? this.data.messages.filter((m) => matches(m, q, this.data.bodies[m.uid])) : this.data.messages;
    return { messages: all.slice(0, limit), total: all.length };
  }

  body(uid: number): MailBody | undefined {
    return this.data.bodies[uid];
  }

  putBody(body: MailBody): void {
    if (!this.data.bodies[body.uid]) this.data.bodyOrder.push(body.uid);
    this.data.bodies[body.uid] = body;
    while (this.data.bodyOrder.length > MAX_BODIES) delete this.data.bodies[this.data.bodyOrder.shift() as number];
    this.save();
  }

  /** Change a flag here at once and remember to tell the server. */
  change(uid: number, op: PendingOp['op'], value: boolean): void {
    const m = this.get(uid);
    if (op === 'delete') {
      this.data.messages = this.data.messages.filter((x) => x.uid !== uid);
      delete this.data.bodies[uid];
    } else if (m) {
      if (op === 'seen') m.seen = value;
      else m.flagged = value;
    }
    this.data.pending = this.data.pending.filter((p) => !(p.uid === uid && p.op === op));
    this.data.pending.push({ uid, op, value });
    this.save();
  }

  done(op: PendingOp): void {
    this.data.pending = this.data.pending.filter((p) => p !== op);
    this.save();
  }

  queue(mail: OutgoingMail): void {
    this.data.outbox.push(mail);
    this.save();
  }

  sent(mail: OutgoingMail): void {
    this.data.outbox = this.data.outbox.filter((m) => m !== mail);
    this.save();
  }

  flush(): void {
    this.file.flush();
  }
}
