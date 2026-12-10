// Chats, groups and encrypted history, shared by the desktop and mobile apps.
// No imports: each app passes in its crypto library and storage.
//
// transport (added with the server later):
//   send(chat, message) -> Promise      must end-to-end encrypt before anything leaves the device
//   subscribe(onIncoming({ chat, message }))

function createChat({ nacl, util, store, secrets, transport = null, onChange = () => {} }) {
  let key;
  const chats = new Map(); // id -> { id, type, name, members, created, messages: Map }
  let queue = Promise.resolve();

  const newId = () => Array.from(nacl.randomBytes(16), (b) => b.toString(16).padStart(2, '0')).join('');

  // The record name is sealed with the value, so records cannot be swapped around.
  async function save(name, value) {
    const nonce = nacl.randomBytes(24);
    const box = nacl.secretbox(util.decodeUTF8(JSON.stringify({ name, value })), nonce, key);
    await store.set(name, `${util.encodeBase64(nonce)}.${util.encodeBase64(box)}`);
  }

  async function load(name) {
    try {
      const [nonce, box] = (await store.get(name)).split('.').map(util.decodeBase64);
      const plain = nacl.secretbox.open(box, nonce, key);
      const record = plain && JSON.parse(util.encodeUTF8(plain));
      return record?.name === name ? record.value : null;
    } catch {
      return null; // damaged record: skip it, keep the rest
    }
  }

  const saveMessage = (m) => save(`msg:${m.chatId}:${m.id}`, m);
  const saveChat = ({ messages, ...chat }) => save(`chat:${chat.id}`, chat);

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
      const chat = await load(name);
      if (chat) chats.set(chat.id, { ...chat, messages: new Map() });
    }
    for (const name of names.filter((n) => n.startsWith('msg:'))) {
      const m = await load(name);
      if (m) chats.get(m.chatId)?.messages.set(m.id, m);
    }
    transport?.subscribe((incoming) => run(() => receive(incoming)));
  }

  // One change at a time, and only after history is open.
  function run(work) {
    const result = queue.then(async () => {
      await ready;
      return work();
    });
    queue = result.catch(() => {});
    return result;
  }

  async function addChat(chat) {
    const full = { created: Date.now(), ...chat, messages: new Map() };
    await saveChat(full);
    chats.set(full.id, full);
    return full;
  }

  // members: [{ name, phone }]
  function clean(members) {
    const byPhone = new Map();
    for (const m of members) {
      const phone = String(m.phone).replace(/[^\d+]/g, '');
      if (phone.replace(/\D/g, '').length < 7) throw new Error(`Not a phone number: ${m.phone}`);
      byPhone.set(phone.slice(-10), { name: String(m.name || phone).trim(), phone });
    }
    return [...byPhone.values()];
  }

  async function deliver(chat, message) {
    if (!transport) return message;
    try {
      const { messages, ...details } = chat;
      await transport.send(details, message);
    } catch {
      return message; // stays "waiting"
    }
    const sent = { ...message, status: 'sent' };
    await saveMessage(sent);
    chat.messages.set(sent.id, sent);
    onChange();
    return sent;
  }

  async function receive({ chat: details, message }) {
    const chat = chats.get(details.id) ?? (await addChat(details));
    if (chat.messages.has(message.id)) return;
    const stored = { ...message, chatId: chat.id, outgoing: false, status: 'received' };
    await saveMessage(stored);
    chat.messages.set(stored.id, stored);
    onChange();
  }

  const ready = open();

  return {
    ready,

    createDirect: (member) =>
      run(async () => {
        const [other] = clean([member]);
        const same = [...chats.values()].find(
          (c) => c.type === 'direct' && c.members[0].phone.slice(-10) === other.phone.slice(-10),
        );
        if (same) return same.id;
        const chat = await addChat({ id: newId(), type: 'direct', name: other.name, members: [other] });
        onChange();
        return chat.id;
      }),

    createGroup: (name, members) =>
      run(async () => {
        const people = clean(members);
        if (!String(name).trim()) throw new Error('Give the group a name.');
        if (people.length < 2) throw new Error('A group needs at least two other people.');
        const chat = await addChat({ id: newId(), type: 'group', name: String(name).trim(), members: people });
        onChange();
        return chat.id;
      }),

    send: (chatId, text) =>
      run(async () => {
        const chat = chats.get(chatId);
        if (!chat) throw new Error('Chat not found.');
        const body = String(text).trim();
        if (!body || body.length > 4000) throw new Error('Message must be 1 to 4000 characters.');
        const message = { id: newId(), chatId, body, time: Date.now(), outgoing: true, status: 'waiting' };
        await saveMessage(message);
        chat.messages.set(message.id, message);
        onChange();
        await deliver(chat, message);
      }),

    // Retries everything still waiting; call when the server connection returns.
    flush: () =>
      run(async () => {
        for (const chat of chats.values()) {
          for (const m of [...chat.messages.values()]) if (m.status === 'waiting') await deliver(chat, m);
        }
      }),

    list: () =>
      [...chats.values()]
        .map((c) => ({ ...c, messages: [...c.messages.values()].sort((a, b) => a.time - b.time) }))
        .sort((a, b) => (b.messages.at(-1)?.time ?? b.created) - (a.messages.at(-1)?.time ?? a.created)),
  };
}

module.exports = { createChat };
