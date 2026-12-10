// Turns the phone's call log into rows, using contact names where the phone has none.
const { phoneKey } = require('./contacts');
const { isNumber } = require('./messages');

function buildCalls(calls, people) {
  const names = new Map();
  for (const p of people) for (const n of p.phones) names.set(phoneKey(n), p.name);
  return [...calls]
    .sort((a, b) => b.time - a.time)
    .map((c) => ({
      id: String(c.id),
      number: c.number,
      name: (isNumber(c.number) && names.get(phoneKey(c.number))) || c.name || c.number || 'Unknown',
      known: Boolean((isNumber(c.number) && names.get(phoneKey(c.number))) || c.name),
      kind: c.kind,
      time: c.time,
      seconds: c.seconds,
      canCall: isNumber(c.number),
    }));
}

module.exports = { buildCalls };
