// Duplicate detection and user-approved merging. The phone's contacts are never modified.
const fs = require('node:fs');
const path = require('node:path');

// Last 10 digits, so +91 98765 43210 and 098765 43210 match.
function phoneKey(number) {
  const digits = String(number).replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

const nameKey = (name) => String(name).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const pairKey = (a, b) => [a, b].sort().join('\n');

const unique = (values, keyOf) => [...new Map(values.map((v) => [keyOf(v), v])).values()];

// Applies earlier "merge" answers.
function combine(contacts, merged) {
  const parent = new Map(contacts.map((c) => [c.id, c.id]));
  const root = (id) => (parent.get(id) === id ? id : root(parent.get(id)));
  for (const [a, b] of merged) {
    if (parent.has(a) && parent.has(b)) parent.set(root(a), root(b));
  }
  const groups = new Map();
  for (const c of contacts) {
    const key = root(c.id);
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups.values()]
    .map((members) => ({
      id: members[0].id,
      ids: members.map((m) => m.id),
      name: members.map((m) => m.name).sort((a, b) => b.length - a.length)[0],
      phones: unique(members.flatMap((m) => m.phones), phoneKey),
      emails: unique(members.flatMap((m) => m.emails), (e) => e.toLowerCase()),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function suggest(people, separate) {
  const apart = new Set(separate.map(([a, b]) => pairKey(a, b)));
  const seen = new Map(); // matching key -> people that have it
  const found = new Map();
  for (const person of people) {
    const keys = [
      ...person.phones.map((p) => [`p:${phoneKey(p)}`, 'Same phone number']),
      ...person.emails.map((e) => [`e:${e.toLowerCase()}`, 'Same email']),
      [`n:${nameKey(person.name)}`, 'Same name'],
    ];
    for (const [key, reason] of keys) {
      if (key.length === 2) continue;
      for (const other of seen.get(key) ?? []) {
        const id = pairKey(person.id, other.id);
        const rejected = other.ids.some((a) => person.ids.some((b) => apart.has(pairKey(a, b))));
        if (other !== person && !rejected && !found.has(id)) found.set(id, { reason, a: other, b: person });
      }
      seen.set(key, [...(seen.get(key) ?? []), person]);
    }
  }
  return [...found.values()];
}

const escape = (s) => String(s).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, '\\$&');

function toVCard(people) {
  return people
    .map((p) => [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `FN:${escape(p.name)}`,
      `N:${escape(p.name)};;;;`,
      ...p.phones.map((n) => `TEL:${escape(n)}`),
      ...p.emails.map((e) => `EMAIL:${escape(e)}`),
      'END:VCARD',
    ].join('\r\n'))
    .join('\r\n');
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return fallback;
  }
}

// Written to a temporary file first, so a crash cannot leave half a file.
function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

class ContactStore {
  constructor(folder) {
    this.folder = folder;
    this.permission = null;
    this.contacts = readJson(path.join(folder, 'contacts.json'), []);
    this.decisions = readJson(path.join(folder, 'merge-decisions.json'), { merged: [], separate: [] });
  }

  // Called with each sync. A missing permission never wipes the saved copy.
  update(msg) {
    this.permission = msg.permission === true;
    if (!this.permission) return;
    this.contacts = msg.contacts;
    this.save();
  }

  merge(a, b) {
    this.decisions.merged.push([a, b]);
    this.save();
  }

  keepSeparate(a, b) {
    this.decisions.separate.push([a, b]);
    this.save();
  }

  unmerge(ids) {
    const set = new Set(ids);
    this.decisions.merged = this.decisions.merged.filter(([a, b]) => !set.has(a) && !set.has(b));
    // Remember the answer so the same pairs are not suggested again at once.
    for (const [i, a] of ids.entries()) for (const b of ids.slice(i + 1)) this.decisions.separate.push([a, b]);
    this.save();
  }

  people() {
    return combine(this.contacts, this.decisions.merged);
  }

  view() {
    const people = this.people();
    return {
      permission: this.permission,
      folder: this.folder,
      people,
      suggestions: suggest(people, this.decisions.separate),
    };
  }

  save() {
    writeFile(path.join(this.folder, 'contacts.json'), JSON.stringify(this.contacts));
    writeFile(path.join(this.folder, 'merge-decisions.json'), JSON.stringify(this.decisions));
    writeFile(path.join(this.folder, 'contacts.vcf'), toVCard(this.people()));
  }
}

module.exports = { ContactStore, combine, suggest, toVCard, phoneKey };
