// Groups messages into one thread per number. `transport` lets internet chat share these threads later.
import { phoneKey } from './contacts';
import type { Person, SmsMessage, SmsThread } from './types';

// Sender IDs such as "VM-HDFCBK" cannot be replied to.
export const isNumber = (address: string) => /^\+?[\d ()-]{3,20}$/.test(address);

// Android does not store texts that a non-default SMS app sends, so the PC keeps its own copy
// of what it sent, and drops it once the phone reports the same text.
export function withSent(messages: SmsMessage[], sent: SmsMessage[]): SmsMessage[] {
  const seen = (s: SmsMessage) =>
    messages.some(
      (m) => m.outgoing && phoneKey(m.address) === phoneKey(s.address) && m.body === s.body && Math.abs(m.time - s.time) < 5 * 60_000,
    );
  return [...messages, ...sent.filter((s) => !seen(s))];
}

export function buildThreads(
  messages: SmsMessage[],
  people: Pick<Person, 'name' | 'phones'>[],
  sent: SmsMessage[] = [],
): SmsThread[] {
  const all = withSent(messages, sent);
  const names = new Map<string, string>();
  for (const p of people) for (const n of p.phones) names.set(phoneKey(n), p.name);
  const threads = new Map<string, SmsThread>();
  for (const m of [...all].sort((a, b) => a.time - b.time)) {
    const key = isNumber(m.address) ? phoneKey(m.address) : m.address;
    const thread = threads.get(key) ?? { key, address: m.address, name: m.address, canReply: false, messages: [] };
    thread.address = m.address;
    thread.name = (isNumber(m.address) && names.get(key)) || m.address;
    thread.canReply = isNumber(m.address);
    thread.messages.push({ transport: 'sms', ...m });
    threads.set(key, thread);
  }
  return [...threads.values()].sort((a, b) => b.messages[b.messages.length - 1].time - a.messages[a.messages.length - 1].time);
}
