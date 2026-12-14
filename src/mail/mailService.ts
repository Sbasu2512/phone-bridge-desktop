// IMAP (read) and SMTP (send). One connection per account is kept open and reused, so actions do not pay for a
// new login each time, and the server can tell us about new mail instantly (IMAP IDLE).
import { ImapFlow } from 'imapflow';
import type { FetchMessageObject, MessageStructureObject } from 'imapflow';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';
import type { MailBody, MailConfig, MailSummary, OutgoingMail } from '../types';
import { asksForRemoteImages, cleanHtml } from './render';
import type { Flags, NewMail, RemoteMail } from './remote';

const MAX_MESSAGE = 15 * 1024 * 1024;
const FIRST_SYNC = 200;
const MAX_INLINE_IMAGE = 2 * 1024 * 1024;

type ServerError = Error & { responseText?: string; authenticationFailed?: boolean };

export function authHelp(err: ServerError): string {
  const reason = String(err.responseText || '').replace(/\s+/g, ' ').trim();
  return 'Sign-in rejected. Gmail, Yahoo and iCloud do not accept your normal account password here: '
    + 'create an app password (needs 2-step verification) and use that instead.'
    + (reason ? ` Server said: ${reason}` : '');
}

function hasAttachment(node: MessageStructureObject | undefined): boolean {
  if (!node) return false;
  if (node.disposition === 'attachment') return true;
  return (node.childNodes ?? []).some(hasAttachment);
}

const names = (list: { name?: string; address?: string }[] | undefined): string =>
  (list ?? []).map((a) => a.name || a.address || '').filter(Boolean).join(', ');

function summary(m: FetchMessageObject): MailSummary | null {
  const e = m.envelope;
  if (!e) return null;
  const from = e.from?.[0];
  return {
    uid: m.uid,
    from: from?.name || from?.address || '',
    fromAddress: from?.address || '',
    to: names(e.to),
    subject: e.subject || '(no subject)',
    date: e.date ? new Date(e.date).getTime() : 0,
    seen: m.flags?.has('\\Seen') ?? false,
    flagged: m.flags?.has('\\Flagged') ?? false,
    hasAttachment: hasAttachment(m.bodyStructure),
  };
}

export class ImapRemote implements RemoteMail {
  private client: ImapFlow | null = null;
  private connecting: Promise<ImapFlow> | null = null;
  private newMail: () => void = () => {};
  private trash: string | null | undefined;

  /** getConfig is called at every (re)connect so expired sign-in tokens are renewed. */
  constructor(private readonly getConfig: () => Promise<MailConfig>) {}

  onNewMail(callback: () => void): void {
    this.newMail = callback;
  }

  private async connect(): Promise<ImapFlow> {
    if (this.client?.usable) return this.client;
    this.connecting ??= (async () => {
      const { servers, auth, tls } = await this.getConfig();
      const [host, port] = servers.imap;
      const client = new ImapFlow({ host, port, secure: port === 993, auth, tls, logger: false } as ConstructorParameters<typeof ImapFlow>[0]);
      client.on('error', () => {}); // failures also reject the pending call
      client.on('exists', () => this.newMail());
      client.on('close', () => { if (this.client === client) this.client = null; });
      try {
        await client.connect();
      } catch (err) {
        if ((err as ServerError).authenticationFailed) throw new Error(authHelp(err as ServerError));
        throw err;
      }
      this.client = client;
      return client;
    })().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  private async withInbox<T>(work: (client: ImapFlow) => Promise<T>): Promise<T> {
    const client = await this.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      return await work(client);
    } finally {
      lock.release();
    }
  }

  async fetchNew(sinceUid: number, flagsFrom: number): Promise<NewMail> {
    return this.withInbox(async (client) => {
      const mailbox = client.mailbox;
      if (!mailbox) throw new Error('Mailbox is not open.');
      const uidValidity = Number(mailbox.uidValidity);
      const messages: MailSummary[] = [];
      const first = sinceUid === 0;
      const range = first ? `${Math.max(1, mailbox.exists - FIRST_SYNC + 1)}:*` : `${sinceUid + 1}:*`;
      if (mailbox.exists > 0) {
        for await (const m of client.fetch(range, { uid: true, envelope: true, flags: true, bodyStructure: true }, { uid: !first })) {
          const s = summary(m);
          if (s && s.uid > sinceUid) messages.push(s);
        }
      }
      const flags = new Map<number, Flags>();
      const from = first ? Math.min(...messages.map((m) => m.uid), Number.MAX_SAFE_INTEGER) : flagsFrom;
      if (mailbox.exists > 0 && from < Number.MAX_SAFE_INTEGER) {
        for await (const m of client.fetch(`${from}:*`, { uid: true, flags: true }, { uid: true })) {
          flags.set(m.uid, { seen: m.flags?.has('\\Seen') ?? false, flagged: m.flags?.has('\\Flagged') ?? false });
        }
      }
      return { uidValidity, messages, flags };
    });
  }

  async fetchBody(uid: number): Promise<MailBody> {
    return this.withInbox(async (client) => {
      const info = await client.fetchOne(String(uid), { size: true }, { uid: true });
      if (!info) throw new Error('Message no longer exists.');
      if ((info.size ?? 0) > MAX_MESSAGE) throw new Error('Message is too large to open here.');
      const full = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (!full || !full.source) throw new Error('Message no longer exists.');
      const mail = await simpleParser(full.source);
      let html = typeof mail.html === 'string' ? mail.html : null;
      if (html) {
        for (const a of mail.attachments) {
          if (a.cid && a.contentType.startsWith('image/') && a.size <= MAX_INLINE_IMAGE) {
            const cid = a.cid.replace(/^<|>$/g, '');
            html = html.split(`cid:${cid}`).join(`data:${a.contentType};base64,${a.content.toString('base64')}`);
          }
        }
        html = cleanHtml(html);
      }
      return {
        uid,
        subject: mail.subject || '(no subject)',
        from: mail.from?.text || '',
        replyTo: mail.replyTo?.text || mail.from?.text || '',
        to: mail.to ? (Array.isArray(mail.to) ? mail.to.map((t) => t.text).join(', ') : mail.to.text) : '',
        messageId: mail.messageId || null,
        text: mail.text || '(no readable text)',
        html,
        remoteImages: html ? asksForRemoteImages(html) : false,
        attachments: mail.attachments.filter((a) => !a.cid || a.contentDisposition === 'attachment').map((a) => a.filename || 'unnamed'),
      };
    });
  }

  async setFlag(uid: number, flag: 'seen' | 'flagged', on: boolean): Promise<void> {
    const name = flag === 'seen' ? '\\Seen' : '\\Flagged';
    await this.withInbox(async (client) => {
      if (on) await client.messageFlagsAdd(String(uid), [name], { uid: true });
      else await client.messageFlagsRemove(String(uid), [name], { uid: true });
    });
  }

  async remove(uid: number): Promise<void> {
    await this.withInbox(async (client) => {
      if (this.trash === undefined) {
        this.trash = (await client.list()).find((box) => box.specialUse === '\\Trash')?.path ?? null;
      }
      if (this.trash) await client.messageMove(String(uid), this.trash, { uid: true });
      else await client.messageDelete(String(uid), { uid: true });
    });
  }

  async search(text: string): Promise<MailSummary[]> {
    return this.withInbox(async (client) => {
      const uids = (await client.search({ text }, { uid: true })) || [];
      const out: MailSummary[] = [];
      if (!uids.length) return out;
      for await (const m of client.fetch(uids.slice(-100), { uid: true, envelope: true, flags: true, bodyStructure: true }, { uid: true })) {
        const s = summary(m);
        if (s) out.push(s);
      }
      return out.sort((a, b) => b.uid - a.uid);
    });
  }

  async send({ to, subject, text, inReplyTo }: OutgoingMail): Promise<void> {
    const { servers, auth, tls, email } = await this.getConfig();
    const [host, port] = servers.smtp;
    const transport = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      requireTLS: port !== 465, // never send credentials in the clear
      tls,
      auth: auth.accessToken ? { type: 'OAuth2', user: auth.user, accessToken: auth.accessToken } : { user: auth.user, pass: auth.pass },
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    try {
      await transport.sendMail({ from: email, to, subject, text, inReplyTo, references: inReplyTo });
    } finally {
      transport.close();
    }
  }

  /** Signs in and opens the inbox: proves the account details are right. */
  async ping(): Promise<void> {
    await this.withInbox(async () => {});
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = null;
    await client?.logout().catch(() => client.close());
  }
}

/** Used when adding an account: signs in once and says whether it worked. */
export async function verify(config: MailConfig): Promise<void> {
  const remote = new ImapRemote(async () => config);
  try {
    await remote.ping();
  } finally {
    await remote.close();
  }
}
