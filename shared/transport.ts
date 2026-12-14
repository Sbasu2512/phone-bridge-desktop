// Connects the chat engine to the chat server and end-to-end encrypts everything on the way.
// The server only ever sees ciphertext, hashed phone numbers and public keys.
// Only type imports: each app passes in fetch, WebSocket and the e2ee module (see createTransport).
//
// The server contract this code expects is written down in docs/API-CONTRACT.md of the server repository.

import type { Config } from './config';
import type { Bundle, E2EE, Identity, PeerKey, SenderKey } from './e2ee';
import type { ChatDetails, ChatStatus, Incoming, Member, Message, Transport, Vault } from './types';

// The small slice of fetch and WebSocket used here (the apps pass in the real ones).
export type FetchLike = (
  url: string,
  init: { method?: string; headers: Record<string, string>; body?: string; signal?: any }, // eslint-disable-line @typescript-eslint/no-explicit-any
) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type SocketLike = {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((event: any) => void) | null; // eslint-disable-line @typescript-eslint/no-explicit-any
  onmessage: ((event: { data: any }) => void | Promise<void>) | null; // eslint-disable-line @typescript-eslint/no-explicit-any
  onclose: ((event: any) => void) | null; // eslint-disable-line @typescript-eslint/no-explicit-any
  onerror: ((event: any) => void) | null; // eslint-disable-line @typescript-eslint/no-explicit-any
};
export type SocketConstructor = new (url: string) => SocketLike;

type Route = { method: string; path: string };
type Pins = { devices: string[]; pending: string[] };
type GroupPeer = PeerKey & { phoneId: string; from: Member };
type State = {
  identity: Identity;
  profile: { phone: string; name: string } | null;
  peers: Record<string, Pins>;
  senderKeys: Record<string, { key: SenderKey; sentTo: string[] }>;
  groupPeers: Record<string, GroupPeer>;
  groups: Record<string, ChatDetails>;
};
type Payload =
  | { k: 'msg'; chat: { id: string; type: ChatDetails['type'] }; from: Member; message: { id: string; body: string; time: number } }
  | { k: 'skd'; chat: ChatDetails; from: Member; senderKey: SenderKey };

export function createTransport({
  config, e2ee, fetch, WebSocket, onStatus = () => {},
}: {
  config: Config;
  e2ee: E2EE;
  fetch: FetchLike;
  WebSocket: SocketConstructor;
  onStatus?: (status: ChatStatus) => void;
}): Transport {
  const C = config.CRYPTO;
  const R = config.ROUTES;
  let vault!: Vault;
  let onIncoming!: (i: Incoming) => Promise<void>;
  let onOnline: (() => void) | undefined;
  let notify = onStatus;
  let state!: State; // everything below is saved (encrypted) in the vault
  let socket: SocketLike | null = null;
  let state_: 'offline' | 'online' = 'offline';
  let retry = 0;
  let timers: ReturnType<typeof setTimeout>[] = [];
  let stopped = false;
  const keep = (timer: ReturnType<typeof setTimeout>) => {
    (timer as { unref?: () => void }).unref?.();
    timers.push(timer);
  }; // never keep a process alive just for a timer

  const base = () => String(config.API_BASE_URL || '').replace(/\/+$/, '');
  const configured = () => base().length > 0;

  const save = () => vault.set('e2ee', state);
  const status = (): ChatStatus => ({
    configured: configured(),
    state: !configured() ? 'unconfigured' : !state?.profile ? 'needs-profile' : state_,
    phone: state?.profile?.phone ?? null,
    name: state?.profile?.name ?? null,
    pending: Object.entries(state?.peers ?? {}).flatMap(([phoneId, p]) => p.pending.map((deviceId) => ({ phoneId, deviceId }))),
  });
  const emit = () => notify(status());

  // ---- HTTP ---------------------------------------------------------------------------------
  async function call(route: Route, vars?: Record<string, string>, body?: unknown): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const path = route.path.replace(/\{(\w+)\}/g, (_: string, k: string) => encodeURIComponent(vars?.[k] ?? ''));
    const text = body === undefined ? '' : JSON.stringify(body);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), config.REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(base() + path, {
        method: route.method,
        headers: { 'Content-Type': 'application/json', ...e2ee.signRequest(state.identity, route.method, path, text) },
        body: body === undefined ? undefined : text,
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error(`Chat server answered ${res.status}`);
      return res.status === 204 ? null : await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  // ---- Keys and trust -------------------------------------------------------------------------
  async function register() {
    if (!configured() || !state.profile) return;
    if (e2ee.maintain(state.identity)) await save();
    const bundle = e2ee.publicBundle(state.identity, state.profile.phone);
    await call(R.registerDevice, { deviceId: e2ee.deviceId(state.identity.signPub) }, { phoneId: bundle.phoneId, bundle });
  }

  // First contact pins the keys of a phone number. Additional devices need approval (or policy 'trust').
  function trusted(bundle: Bundle): boolean {
    if (!e2ee.verifyBundle(bundle)) return false;
    const peer = (state.peers[bundle.phoneId] ??= { devices: [], pending: [] });
    if (peer.devices.includes(bundle.signPub)) return true;
    if (peer.devices.length === 0 || C.NEW_DEVICE_POLICY === 'trust') {
      peer.devices.push(bundle.signPub);
      return true;
    }
    if (!peer.pending.includes(bundle.signPub)) {
      peer.pending.push(bundle.signPub);
      emit();
    }
    return false;
  }

  async function devicesOf(phone: string): Promise<Bundle[]> {
    const id = e2ee.phoneId(phone);
    const { devices = [] } = await call(R.lookupPhone, { phoneId: id });
    const ok = (devices as Bundle[]).filter((b) => b.phoneId === id && trusted(b));
    await save();
    return ok;
  }

  async function post(deviceId: string, envelope: string) {
    await call(R.sendMessage, {}, { to: deviceId, envelope });
  }

  const profile = () => {
    if (!state?.profile) throw new Error('Set your phone number first.');
    return state.profile;
  };
  const me = (): Member => ({ phone: profile().phone, name: profile().name || '' });
  const myBundle = () => e2ee.publicBundle(state.identity, profile().phone);

  // ---- Sending ----------------------------------------------------------------------------------
  // chat: { id, type, name, members } (members are the other people). Throws if nobody could be reached.
  async function send(chat: ChatDetails, message: Message): Promise<void> {
    if (!configured()) throw new Error('No chat server is set.');
    if (!state?.profile) throw new Error('Set your phone number first.');
    const self = me();
    const bundle = myBundle();
    const group = chat.type === 'group';
    const details = { id: chat.id, type: chat.type, name: chat.name, members: [...chat.members, { name: self.name || self.phone, phone: self.phone }] };
    const content: Payload = { k: 'msg', chat: { id: chat.id, type: chat.type }, from: self, message: { id: message.id, body: message.body, time: message.time } };
    const failures: unknown[] = [];
    let delivered = 0;
    let groupEnvelope: string | null = null;
    const mine = group ? (state.senderKeys[chat.id] ??= { key: e2ee.newSenderKey(), sentTo: [] }) : null;
    const startKey = mine ? { ...mine.key } : null; // new members start from here, so they can read this message too

    for (const member of chat.members) {
      let devices: Bundle[];
      try {
        devices = await devicesOf(member.phone);
      } catch (err) {
        failures.push(err);
        continue;
      }
      for (const device of devices) {
        try {
          if (!group) {
            await post(device.signPub, e2ee.sealDirect(state.identity, bundle, device, content));
          } else {
            if (mine && startKey && !mine.sentTo.includes(device.signPub)) {
              const skd: Payload = { k: 'skd', chat: details, from: self, senderKey: startKey };
              await post(device.signPub, e2ee.sealDirect(state.identity, bundle, device, skd));
              mine.sentTo.push(device.signPub);
              await save();
            }
            groupEnvelope ??= e2ee.sealGroup(state.identity, mine!.key, chat.id, content);
            await post(device.signPub, groupEnvelope);
            await save();
          }
          delivered++;
        } catch (err) {
          failures.push(err);
        }
      }
    }
    if (!delivered) throw failures[0] ?? new Error('Nobody to deliver to.');
    if (failures.length) throw failures[0]; // some failed: the engine retries, receivers drop duplicates by id
  }

  // ---- Receiving --------------------------------------------------------------------------------
  const decode = (envelope: string) => JSON.parse(new TextDecoder().decode(e2ee.b64decode(envelope)));

  async function handle(envelope: string): Promise<void> {
    const header = decode(envelope).h;
    if (header.t === 'd') {
      const { plain, from } = e2ee.openDirect<Payload>(state.identity, envelope);
      if (!trusted(from)) throw new Error('Message from a device that is not approved.');
      if (e2ee.phoneId(plain.from.phone) !== from.phoneId) throw new Error('Sender number does not match its keys.');
      if (plain.k === 'skd') {
        state.groupPeers[`${plain.chat.id}|${from.signPub}`] = { ...plain.senderKey, skipped: {}, phoneId: from.phoneId, from: plain.from };
        state.groups[plain.chat.id] = plain.chat;
        await save();
        await onIncoming({ chat: forMe(plain.chat), message: null });
      } else if (plain.k === 'msg' && plain.chat.type === 'direct') {
        await save();
        await onIncoming({ chat: { id: plain.chat.id, type: 'direct', name: plain.from.name || plain.from.phone, members: [{ name: plain.from.name || plain.from.phone, phone: plain.from.phone }] }, message: plain.message });
      }
    } else if (header.t === 'g') {
      const peer = state.groupPeers[`${header.g}|${header.s}`];
      if (!peer) throw new Error('Group message from an unknown sender.');
      const plain = e2ee.openGroup<Payload & { k: 'msg' }>(peer, envelope, header.s);
      if (e2ee.phoneId(plain.from.phone) !== peer.phoneId) throw new Error('Sender number does not match its keys.');
      await save(); // the chain moved forward: keep it before acknowledging
      await onIncoming({ chat: forMe(state.groups[header.g]), message: plain.message, from: plain.from });
    }
  }
  // The sender's view lists everyone but the sender-as-seen-by-them; drop myself from the member list.
  const forMe = (chat: ChatDetails): ChatDetails => ({
    ...chat,
    members: chat.members.filter((m) => e2ee.phoneId(m.phone) !== e2ee.phoneId(profile().phone)),
  });

  // ---- Connection ------------------------------------------------------------------------------
  function wsUrl() {
    return base().replace(/^http/, 'ws') + R.stream.path;
  }

  function connect() {
    if (stopped || !configured() || !state?.profile || socket) return;
    let ws;
    try {
      ws = new WebSocket(wsUrl());
    } catch {
      return later();
    }
    socket = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', ...e2ee.signToken(state.identity, 'stream') }));
    ws.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch {
        return;
      }
      if (msg.type === 'ready') {
        retry = 0;
        state_ = 'online';
        emit();
        onOnline?.();
      } else if (msg.type === 'msg') {
        try {
          await handle(msg.envelope);
        } catch {
          // Cannot be opened (bad, old or from an unapproved device). Acknowledge so the server stops resending it.
        }
        ws.send(JSON.stringify({ type: 'ack', id: msg.id }));
      }
    };
    ws.onclose = ws.onerror = () => {
      if (socket !== ws) return;
      socket = null;
      state_ = 'offline';
      emit();
      later();
    };
    keep(setInterval(() => ws.readyState === 1 && ws.send('{"type":"ping"}'), config.PING_MS));
  }

  function later() {
    if (stopped) return;
    const wait = Math.min(config.RECONNECT_MAX_MS, config.RECONNECT_MIN_MS * 2 ** retry++);
    keep(setTimeout(connect, wait * (0.5 + Math.random() / 2)));
  }

  async function goOnline() {
    if (!configured() || !state.profile) return emit();
    try {
      await register();
    } catch {
      /* server not reachable yet: connect() will keep retrying and registration is repeated below */
    }
    connect();
    emit();
  }

  // ---- Public ------------------------------------------------------------------------------------
  return {
    status,

    // Called by the chat engine once its encrypted history is open. vault: { get(name), set(name, value) }.
    async start(options): Promise<void> {
      ({ vault, onIncoming, onOnline } = options);
      if (options.onStatus) notify = options.onStatus;
      state = ((await vault.get('e2ee')) as State | undefined) ?? { identity: e2ee.createIdentity(), profile: null, peers: {}, senderKeys: {}, groupPeers: {}, groups: {} };
      await save(); // first run: the new keys are saved before anything else uses them
      keep(setInterval(() => goOnline().catch(() => {}), 6 * 3600 * 1000));
      await goOnline();
    },

    async setProfile({ phone, name }): Promise<void> {
      if (e2ee.last10(phone).length < 10) throw new Error('Enter your full phone number.');
      state.profile = { phone: String(phone).trim(), name: String(name || '').trim() };
      await save();
      await goOnline();
    },

    async approve(phoneId, deviceId): Promise<void> {
      const peer = state.peers[phoneId];
      if (!peer?.pending.includes(deviceId)) return;
      peer.pending = peer.pending.filter((d) => d !== deviceId);
      peer.devices.push(deviceId);
      await save();
      emit();
    },

    send,

    stop() {
      stopped = true;
      timers.forEach((t) => {
        clearTimeout(t);
        clearInterval(t);
      });
      timers = [];
      socket?.close();
      socket = null;
    },
  };
}
