// What the mail manager needs from a mail server. The real one speaks IMAP/SMTP (mailService.ts);
// tests use a small fake.
import type { MailBody, MailSummary, OutgoingMail } from '../types';

export type Flags = { seen: boolean; flagged: boolean };
export type NewMail = { uidValidity: number; messages: MailSummary[]; flags: Map<number, Flags> };

export interface RemoteMail {
  /** New messages after `sinceUid` (the newest ~200 when 0) and the current flags of everything from `flagsFrom` up. */
  fetchNew(sinceUid: number, flagsFrom: number): Promise<NewMail>;
  fetchBody(uid: number): Promise<MailBody>;
  setFlag(uid: number, flag: 'seen' | 'flagged', on: boolean): Promise<void>;
  remove(uid: number): Promise<void>;
  /** Server-side text search, for mail that is not in the local copy yet. */
  search(text: string): Promise<MailSummary[]>;
  send(mail: OutgoingMail): Promise<void>;
  /** Called when the server says new mail arrived (IMAP IDLE), so checking costs no polling. */
  onNewMail(callback: () => void): void;
  close(): Promise<void>;
}
