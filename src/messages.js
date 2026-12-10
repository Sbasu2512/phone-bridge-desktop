// Groups messages into one thread per number. `transport` lets internet chat share these threads later.
const { phoneKey } = require('./contacts');

// Sender IDs such as "VM-HDFCBK" cannot be replied to.
const isNumber = (address) => /^\+?[\d ()-]{3,20}$/.test(address);

// Android does not store texts that a non-default SMS app sends, so the PC keeps its own copy
// of what it sent, and drops it once the phone reports the same text.
function withSent(messages, sent) {
  const seen = (s) => messages.some((m) => m.outgoing && phoneKey(m.address) === phoneKey(s.address)
    && m.body === s.body && Math.abs(m.time - s.time) < 5 * 60_000);
  return [...messages, ...sent.filter((s) => !seen(s))];
}

function buildThreads(messages, people, sent = []) {
  messages = withSent(messages, sent);
  const names = new Map();
  for (const p of people) for (const n of p.phones) names.set(phoneKey(n), p.name);
  const threads = new Map();
  for (const m of [...messages].sort((a, b) => a.time - b.time)) {
    const key = isNumber(m.address) ? phoneKey(m.address) : m.address;
    const thread = threads.get(key) ?? { key, messages: [] };
    thread.address = m.address;
    thread.name = (isNumber(m.address) && names.get(key)) || m.address;
    thread.canReply = isNumber(m.address);
    thread.messages.push({ transport: 'sms', ...m });
    threads.set(key, thread);
  }
  return [...threads.values()].sort((a, b) => b.messages.at(-1).time - a.messages.at(-1).time);
}

module.exports = { buildThreads, isNumber, withSent };
