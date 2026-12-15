// Chats, groups and encrypted history, shared by the desktop and mobile apps.
// No imports: each app passes in its crypto library and storage.
//
// transport (see transport.ts; null = no server, messages stay "waiting"):
//   start({ vault, onIncoming({ chat, message }), onOnline, onStatus })   vault = encrypted get/set for its keys
//   send(chat, message) -> Promise      end-to-end encrypts before anything leaves the device
//   status(), approve(username, deviceId), uploadFile(file), downloadFile(attachment)

import type { Attachment, Chat, ChatDetails, ChatStatus, Incoming, IncomingFile, Member, Message, Nacl, Secrets, Store, StoredChat, Transport, Util } from './types';

export type { Chat, ChatDetails, ChatStatus, Member, Message } from './types';
export type ChatClient = ReturnType<typeof createChat>;

type Options = {
  nacl: Nacl;
  util: Util;
  store: Store;
  secrets: Secrets;
  transport?: Transport | null;
  /** Where files that arrive with messages are kept (see Transport.start). Without it they are not downloaded. */
  onFile?: (file: IncomingFile) => Promise<void>;
  onChange?: () => void;
};
// Messages are opened (decrypted) only when a chat is shown: `messages` holds the ones opened so far and
// `index` knows every stored message of the chat (id -> record name, time) without opening any of them.
type Entry = { name: string; time: number };
type Live = StoredChat & { messages: Map<string, Message>; index: Map<string, Entry> };
const PAD = 13;
const WINDOW = 10; // how many older messages are opened beyond the ones on screen
const PREVIEW = 1; // the chat list only needs the newest message

export function createChat({ nacl, util, store, secrets, transport = null, onFile, onChange = () => {} }: Options) {
  let key: Uint8Array;
  const chats = new Map<string, Live>();
  let queue: Promise<unknown> = Promise.resolve();
  let transportReady = Promise.resolve();

  const newId = () => Array.from(nacl.randomBytes(16), (b: number) => b.toString(16).padStart(2, '0')).join('');

  // The record name is sealed with the value, so records cannot be swapped around.
  async function save(name: string, value: unknown) {
    const nonce = nacl.randomBytes(24);
    const box = nacl.secretbox(util.decodeUTF8(JSON.stringify({ name, value })), nonce, key);
    await store.set(name, `${util.encodeBase64(nonce)}.${util.encodeBase64(box)}`);
  }

  async function load<T = any>(name: string): Promise<T | null> {
    try {
      const [nonce, box] = (await store.get(name))!.split('.').map((part) => util.decodeBase64(part));
      const plain = nacl.secretbox.open(box, nonce, key);
      const record = plain && JSON.parse(util.encodeUTF8(plain));
      return record?.name === name ? record.value : null;
    } catch {
      return null; // damaged record: skip it, keep the rest
    }
  }

  // The time is part of the record name so history can be ordered, and opened newest first, without decrypting.
  const recordName = (m: Message) => `msg:${m.chatId}:${String(m.time).padStart(PAD, '0')}:${m.id}`;
  async function saveMessage(m: Message) {
    const name = recordName(m);
    await save(name, m);
    chats.get(m.chatId)?.index.set(m.id, { name, time: m.time });
    waiting[m.status === 'waiting' && m.outgoing ? 'add' : 'delete'](`${m.chatId}:${m.id}`);
    await save('meta:waiting', [...waiting]);
  }
  const waiting = new Set<string>(); // ids of messages still to be delivered, so they are found without opening history

  // Old records were named msg:<chat>:<id>; they count as the oldest messages.
  function parse(name: string): { chatId: string; id: string; time: number } | null {
    const [, chatId, a, b] = name.split(':');
    if (!chatId || !a) return null;
    return b !== undefined && /^\d{13}$/.test(a) ? { chatId, id: b, time: Number(a) } : { chatId, id: a, time: 0 };
  }

  /** Opens the newest `count` messages of a chat (those not open yet). Returns whether older ones remain. */
  async function openNewest(chat: Live, count: number): Promise<boolean> {
    const newest = [...chat.index.entries()].sort((a, b) => b[1].time - a[1].time).slice(0, count);
    for (const [id, entry] of newest) {
      if (chat.messages.has(id)) continue;
      const m = await load<Message>(entry.name);
      if (m) chat.messages.set(m.id, m);
    }
    return chat.index.size > Math.max(count, 0);
  }
  const details = (c: Live): StoredChat => ({ id: c.id, type: c.type, name: c.name, members: c.members, created: c.created });
  const saveChat = (chat: Live) => save(`chat:${chat.id}`, details(chat));

  async function open() {
    const names = await store.keys();
    const saved = await secrets.get();
    // Never replace a lost key silently: that would orphan the existing history.
    if (!saved && names.length) throw new Error('Chat history exists but its key is missing.');
    if (saved) {
      key = util.decodeBase64(saved);
    } else {
      key = nacl.randomBytes(32);
      await secrets.set(util.encodeBase64(key));
    }
    for (const name of names.filter((n) => n.startsWith('chat:'))) {
      const chat = await load<StoredChat>(name);
      if (chat) chats.set(chat.id, { ...chat, messages: new Map(), index: new Map() });
    }
    // Only the record names are read here; nothing is decrypted until the chat is shown.
    for (const name of names.filter((n) => n.startsWith('msg:'))) {
      const parsed = parse(name);
      if (parsed) chats.get(parsed.chatId)?.index.set(parsed.id, { name, time: parsed.time });
    }
    for (const entry of (await load<string[]>('meta:waiting')) ?? []) waiting.add(entry);
    for (const chat of chats.values()) {
      await openNewest(chat, PREVIEW);
      for (const [id, entry] of chat.index) {
        if (waiting.has(`${chat.id}:${id}`) && !chat.messages.has(id)) {
          const m = await load<Message>(entry.name);
          if (m) chat.messages.set(m.id, m);
        }
      }
    }
    if (transport) {
      transportReady = transport
        .start({
          vault: { get: (name: string) => load(`vault:${name}`), set: (name: string, value: unknown) => save(`vault:${name}`, value) },
          onIncoming: (incoming: Incoming) => run(() => receive(incoming)),
          onOnline: () => flush(),
          onFile,
          onStatus: () => onChange(),
        })
        .catch(() => {}); // a broken server connection must never stop local chats
    }
  }

  // One change at a time, and only after history is open.
  function run<T>(work: () => Promise<T> | T): Promise<T> {
    const result = queue.then(async () => {
      await ready;
      return work();
    });
    queue = result.catch(() => {});
    return result;
  }

  async function addChat(chat: ChatDetails): Promise<Live> {
    const full: Live = { created: Date.now(), ...chat, messages: new Map(), index: new Map() };
    await saveChat(full);
    chats.set(full.id, full);
    return full;
  }

  // members: [{ name, username }]
  const USERNAME = /^[a-z0-9._]{3,30}$/;
  function clean(members: Member[]): Member[] {
    const byName = new Map<string, Member>();
    for (const m of members) {
      const username = String(m.username).trim().toLowerCase();
      if (!USERNAME.test(username)) throw new Error(`Not a username: ${m.username}`);
      byName.set(username, { name: String(m.name || username).trim(), username });
    }
    return [...byName.values()];
  }

  async function deliver(chat: Live, message: Message): Promise<Message> {
    if (!transport) return message;
    try {
      await transportReady;
      await transport.send(details(chat), message);
    } catch {
      return message; // stays "waiting"
    }
    const sent: Message = { ...message, status: 'sent' };
    await saveMessage(sent);
    chat.messages.set(sent.id, sent);
    onChange();
    return sent;
  }

  // One chat per person: a direct message from someone we already talk to goes into the existing chat.
  const findChat = (details: ChatDetails) =>
    details.type === 'direct'
      ? [...chats.values()].find((c) => c.type === 'direct' && c.members[0].username === details.members[0].username)
      : chats.get(details.id);

  async function receive({ chat: details, message }: Incoming): Promise<void> {
    const chat = findChat(details) ?? (await addChat(details));
    if (!message) return onChange(); // group invitation: the chat now exists
    if (chat.index.has(message.id)) return;
    const stored: Message = { ...message, chatId: chat.id, outgoing: false, status: 'received' };
    await saveMessage(stored);
    chat.messages.set(stored.id, stored);
    onChange();
  }

  const flush = () =>
    run(async () => {
      for (const chat of chats.values()) {
        for (const m of [...chat.messages.values()]) if (m.status === 'waiting' && m.outgoing) await deliver(chat, m);
      }
    });

  const ready: Promise<void> = open();

  return {
    ready,
    /** The same encrypted records the transport uses, for other parts of the app (the account) that keep secrets. */
    vault: {
      get: (name: string) => ready.then(() => load(`vault:${name}`)),
      set: (name: string, value: unknown) => ready.then(() => save(`vault:${name}`, value)),
    },
    status: (): ChatStatus => transport?.status() ?? { configured: false, state: 'unconfigured', username: null, name: null, pending: [] },
    approve: (username: string, deviceId: string) => transport?.approve(username, deviceId),
    /** Encrypts and uploads a file; put the result in `send(..., [attachment])`. */
    uploadFile: (file: { name: string; mime: string; bytes: Uint8Array }) => transportReady.then(() => transport!.uploadFile(file)),
    downloadFile: (attachment: Attachment) => transportReady.then(() => transport!.downloadFile(attachment)),

    createDirect: (member: Member) =>
      run(async (): Promise<string> => {
        const [other] = clean([member]);
        const same = [...chats.values()].find((c) => c.type === 'direct' && c.members[0].username === other.username);
        if (same) return same.id;
        const chat = await addChat({ id: newId(), type: 'direct', name: other.name, members: [other] });
        onChange();
        return chat.id;
      }),

    createGroup: (name: string, members: Member[]) =>
      run(async (): Promise<string> => {
        const people = clean(members);
        if (!String(name).trim()) throw new Error('Give the group a name.');
        if (people.length < 2) throw new Error('A group needs at least two other people.');
        const chat = await addChat({ id: newId(), type: 'group', name: String(name).trim(), members: people });
        onChange();
        return chat.id;
      }),

    send: (chatId: string, text: string, attachments: Attachment[] = []) =>
      run(async () => {
        const chat = chats.get(chatId);
        if (!chat) throw new Error('Chat not found.');
        const body = String(text).trim();
        if ((!body && !attachments.length) || body.length > 4000) throw new Error('Message must be 1 to 4000 characters.');
        if (attachments.length > 10) throw new Error('At most 10 files per message.');
        const message: Message = { id: newId(), chatId, body, ...(attachments.length ? { attachments } : {}), time: Date.now(), outgoing: true, status: 'waiting' };
        await saveMessage(message);
        chat.messages.set(message.id, message);
        onChange();
        await deliver(chat, message);
      }),

    // Retries everything still waiting; also runs by itself when the server connection returns.
    flush,

    /** Opens the newest `visible` + 10 messages of a chat (on screen plus a little above for smooth scrolling). */
    load: (chatId: string, visible = 30) =>
      run(async () => {
        const chat = chats.get(chatId);
        if (!chat) throw new Error('Chat not found.');
        await openNewest(chat, visible + WINDOW);
        onChange();
      }),

    /** Closes the history of a chat that is no longer shown: only the newest message and unsent ones stay open. */
    release: (chatId: string) => {
      const chat = chats.get(chatId);
      if (!chat) return;
      const keep = new Set([...chat.index.entries()].sort((a, b) => b[1].time - a[1].time).slice(0, PREVIEW).map(([id]) => id));
      for (const id of [...chat.messages.keys()]) if (!keep.has(id) && !waiting.has(`${chatId}:${id}`)) chat.messages.delete(id);
    },

    list: (): Chat[] =>
      [...chats.values()]
        .map(({ index, ...c }) => ({ ...c, total: index.size, hasMore: index.size > c.messages.size, messages: [...c.messages.values()].sort((a, b) => a.time - b.time) }))
        .sort((a, b) => (b.messages.at(-1)?.time ?? b.created) - (a.messages.at(-1)?.time ?? a.created)),
  };
}
