// Duplicate detection and user-approved merging. The phone's contacts are never modified.
import fs from 'node:fs';
import path from 'node:path';
import type { Contact, ContactsMessage, ContactsView, MergeDecisions, Person, Suggestion } from './types';

type Pair = [string, string];

// Last 10 digits, so +91 98765 43210 and 098765 43210 match.
export function phoneKey(number: string): string {
  const digits = String(number).replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

const nameKey = (name: string) => String(name).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const pairKey = (a: string, b: string) => [a, b].sort().join('\n');

const unique = (values: string[], keyOf: (v: string) => string): string[] => [...new Map(values.map((v): [string, string] => [keyOf(v), v])).values()];

// Applies earlier "merge" answers.
export function combine(contacts: Contact[], merged: Pair[]): Person[] {
  const parent = new Map(contacts.map((c): [string, string] => [c.id, c.id]));
  const root = (id: string): string => (parent.get(id) === id ? id : root(parent.get(id) as string));
  for (const [a, b] of merged) {
    if (parent.has(a) && parent.has(b)) parent.set(root(a), root(b));
  }
  const groups = new Map<string, Contact[]>();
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

export function suggest(people: Person[], separate: Pair[]): Suggestion[] {
  const apart = new Set(separate.map(([a, b]) => pairKey(a, b)));
  const seen = new Map<string, Person[]>(); // matching key -> people that have it
  const found = new Map<string, Suggestion>();
  for (const person of people) {
    const keys: [string, string][] = [
      ...person.phones.map((p): [string, string] => [`p:${phoneKey(p)}`, 'Same phone number']),
      ...person.emails.map((e): [string, string] => [`e:${e.toLowerCase()}`, 'Same email']),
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

const escape = (s: string) => String(s).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, '\\$&');

export function toVCard(people: Pick<Person, 'name' | 'phones' | 'emails'>[]): string {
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

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    return fallback;
  }
}

// Written to a temporary file first, so a crash cannot leave half a file.
function writeFile(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

export class ContactStore {
  permission: boolean | null = null;
  private contacts: Contact[];
  private decisions: MergeDecisions;

  constructor(readonly folder: string) {
    this.contacts = readJson<Contact[]>(path.join(folder, 'contacts.json'), []);
    this.decisions = readJson<MergeDecisions>(path.join(folder, 'merge-decisions.json'), { merged: [], separate: [] });
  }

  // Called with each sync. A missing permission never wipes the saved copy.
  update(msg: ContactsMessage): void {
    this.permission = msg.permission === true;
    if (!this.permission) return;
    this.contacts = msg.contacts;
    this.save();
  }

  merge(a: string, b: string): void {
    this.decisions.merged.push([a, b]);
    this.save();
  }

  keepSeparate(a: string, b: string): void {
    this.decisions.separate.push([a, b]);
    this.save();
  }

  unmerge(ids: string[]): void {
    const set = new Set(ids);
    this.decisions.merged = this.decisions.merged.filter(([a, b]) => !set.has(a) && !set.has(b));
    // Remember the answer so the same pairs are not suggested again at once.
    for (const [i, a] of ids.entries()) for (const b of ids.slice(i + 1)) this.decisions.separate.push([a, b]);
    this.save();
  }

  people(): Person[] {
    return combine(this.contacts, this.decisions.merged);
  }

  view(): ContactsView {
    const people = this.people();
    return {
      permission: this.permission,
      folder: this.folder,
      people,
      suggestions: suggest(people, this.decisions.separate),
    };
  }

  private save(): void {
    writeFile(path.join(this.folder, 'contacts.json'), JSON.stringify(this.contacts));
    writeFile(path.join(this.folder, 'merge-decisions.json'), JSON.stringify(this.decisions));
    writeFile(path.join(this.folder, 'contacts.vcf'), toVCard(this.people()));
  }
}
