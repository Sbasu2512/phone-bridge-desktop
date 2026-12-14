// Search words people already know from Gmail: from:ana subject:invoice is:unread is:starred has:attachment
// before:2026-01-31 after:2026-01-01, plus plain words. Runs on the local copy, so it is instant and works offline.
import type { MailBody, MailSummary } from '../types';

export type ParsedQuery = {
  words: string[];
  from: string[];
  to: string[];
  subject: string[];
  unread?: boolean;
  starred?: boolean;
  attachment?: boolean;
  before?: number;
  after?: number;
};

export function parseQuery(query: string): ParsedQuery {
  const parsed: ParsedQuery = { words: [], from: [], to: [], subject: [] };
  const tokens = query.match(/(?:[^\s"]+:)?"[^"]*"|\S+/g) ?? [];
  for (const raw of tokens) {
    const token = raw.replace(/"/g, '');
    const colon = token.indexOf(':');
    const key = colon > 0 ? token.slice(0, colon).toLowerCase() : '';
    const value = colon > 0 ? token.slice(colon + 1).toLowerCase() : token.toLowerCase();
    if (key === 'from' && value) parsed.from.push(value);
    else if (key === 'to' && value) parsed.to.push(value);
    else if (key === 'subject' && value) parsed.subject.push(value);
    else if (key === 'is' && value === 'unread') parsed.unread = true;
    else if (key === 'is' && value === 'read') parsed.unread = false;
    else if (key === 'is' && value === 'starred') parsed.starred = true;
    else if (key === 'has' && value === 'attachment') parsed.attachment = true;
    else if ((key === 'before' || key === 'after') && !Number.isNaN(Date.parse(value))) {
      parsed[key] = Date.parse(value);
    } else if (value) parsed.words.push(value);
  }
  return parsed;
}

export function matches(message: MailSummary, q: ParsedQuery, body?: MailBody): boolean {
  if (q.unread !== undefined && message.seen === q.unread) return false;
  if (q.starred && !message.flagged) return false;
  if (q.attachment && !message.hasAttachment) return false;
  if (q.before !== undefined && message.date >= q.before) return false;
  if (q.after !== undefined && message.date < q.after) return false;
  const from = `${message.from} ${message.fromAddress}`.toLowerCase();
  if (!q.from.every((w) => from.includes(w))) return false;
  if (!q.to.every((w) => message.to.toLowerCase().includes(w))) return false;
  const subject = message.subject.toLowerCase();
  if (!q.subject.every((w) => subject.includes(w))) return false;
  const haystack = `${subject} ${from} ${message.to.toLowerCase()} ${body?.text.toLowerCase() ?? ''}`;
  return q.words.every((w) => haystack.includes(w));
}
