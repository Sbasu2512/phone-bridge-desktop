// Connects the chat engine to the chat server and end-to-end encrypts everything on the way.
// The server only ever sees ciphertext, usernames and public keys.
// Only type imports: each app passes in fetch, WebSocket and the e2ee module (see createTransport).
//
// The protocol is written down in src/chat/PROTOCOL.md of the server repository (platform-message).
//
// Who am I: the device identity and username come from the account (account.ts), so the key the server knows
// is the key used here. Messages are sealed once per recipient DEVICE and sent over the WebSocket; the server
// keeps them until that device acknowledges, then deletes them.

import type { AccountClient } from './account';
import type { Config } from './config';
import type { Bundle, E2EE, Identity, PeerKey, SenderKey } from './e2ee';
import type { Attachment, ChatDetails, ChatStatus, Incoming, IncomingFile, Member, Message, Transport, Vault } from './types';

// The small slice of fetch and WebSocket used here (the apps pass in the real ones).
export type FetchLike = (
  url: string,
  init: { method?: string; headers: Record<string, string>; body?: string | Uint8Array; signal?: any }, // eslint-disable-line @typescript-eslint/no-explicit-any
) => Promise<{ ok: boolean; status: number; json(): Promise<any>; arrayBuffer(): Promise<ArrayBuffer> }>; // eslint-disable-line @typescript-eslint/no-explicit-any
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

type Pins = { phoneId: string; devices: string[]; pending: string[] };
type GroupPeer = PeerKey & { username: string; from: Member };
// Saved (encrypted) in the vault. The device's own keys are in the account.
type State = {
  peers: Record<string, Pins>;
  senderKeys: Record<string, { key: SenderKey; sentTo: string[] }>;
  groupPeers: Record<string, GroupPeer>;
  groups: Record<string, ChatDetails>;
};
type Payload =
  | { k: 'msg'; chat: { id: string; type: ChatDetails['type'] }; from: Member; message: { id: string; body: string; time: number; attachments?: Attachment[] } }
  | { k: 'skd'; chat: ChatDetails; from: Member; senderKey: SenderKey };

/** A problem that goes away by itself (no network, server busy): the message is kept and tried again. */
class Retry extends Error {}

const STATE_KEY = 'chatkeys';
const BUNDLE_CACHE_MS = 60_000;
const MAX_TARGETS = 50; // the server's limit of recipient devices in one frame

export function createTransport({
  config, e2ee, fetch, WebSocket, account, onStatus = () => {},
}: {
  config: Config;
  e2ee: E2EE;
  fetch: FetchLike;
  WebSocket: SocketConstructor;
  account: AccountClient;
  onStatus?: (status: ChatStatus) => void;
}): Transport {
  const C = config.CRYPTO;
  const R = config.ROUTES;
  let vault!: Vault;
  let onIncoming!: (i: Incoming) => Promise<void>;
  let onOnline: (() => void) | undefined;
  let onFile: ((file: IncomingFile) => Promise<void>) | undefined;
  let notify = onStatus;
  let state!: State;
  let socket: SocketLike | null = null;
  let link: 'offline' | 'online' = 'offline';
  let retry = 0;
  let timers: ReturnType<typeof setTimeout>[] = [];
  let stopped = false;
  let started = false;
  const keep = (timer: ReturnType<typeof setTimeout>) => {
    (timer as { unref?: () => void }).unref?.();
    timers.push(timer);
  }; // never keep a process alive just for a timer

  const base = () => String(config.API_BASE_URL || '').replace(/\/+$/, '');
  const configured = () => base().length > 0;
  const acct = () => account.state();
  /** Signed up and this device is registered: only then is there something to connect with. */
  const registered = () => !!(started && acct()?.userId && acct()?.username && acct()?.deviceRowId);

  const save = () => vault.set(STATE_KEY, state);
  const status = (): ChatStatus => ({
    configured: configured(),
    state: !configured() ? 'unconfigured' : !registered() ? 'needs-account' : link,
    username: acct()?.username ?? null,
    name: acct()?.displayName ?? null,
    pending: Object.entries(state?.peers ?? {}).flatMap(([username, p]) => p.pending.map((deviceId) => ({ username, deviceId }))),
  });
  const emit = () => notify(status());

  const identity = (): Identity => account.identity();
  const me = (): Member => ({ username: acct().username!, name: acct().displayName || acct().username! });
  // The key bundle needs the phone number's hash; the account has the number.
  const myBundle = (): Bundle => e2ee.publicBundle(identity(), acct().phone!);

  // ---- HTTP (device-signed) ---------------------------------------------------------------------
  const fill = (path: string, vars: Record<string, string>) => path.replace(/\{(\w+)\}/g, (_: string, k: string) => encodeURIComponent(vars[k] ?? ''));

  async function http(route: { method: string; path: string }, vars: Record<string, string> = {}, body?: Uint8Array, signed = true) {
    const path = fill(route.path, vars);
    const ctl = typeof AbortController === 'undefined' ? null : new AbortController();
    const timer = ctl ? setTimeout(() => ctl.abort(), config.REQUEST_TIMEOUT_MS * (body ? 8 : 1)) : null;
    try {
      const headers: Record<string, string> = { accept: 'application/json', ...(body ? { 'content-type': 'application/octet-stream' } : {}) };
      if (signed) Object.assign(headers, e2ee.signHttp(identity(), route.method, path, body));
      const res = await fetch(base() + path, { method: route.method, headers, body, signal: ctl?.signal });
      return res;
    } catch {
      throw new Retry('Could not reach the chat server.');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function jsonOf(res: Awaited<ReturnType<typeof http>>) {
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || json.success === false) {
      const error = new Error(json?.error ?? `The chat server answered ${res.status}.`);
      if (res.status >= 500 || res.status === 429) throw new Retry(error.message);
      throw error;
    }
    return json.data;
  }

  // ---- Trust --------------------------------------------------------------------------------------
  // First contact pins the keys of a username. Additional devices need approval (or policy 'trust').
  function trusted(username: string, bundle: Bundle): boolean {
    if (!e2ee.verifyBundle(bundle)) return false;
    const peer = state.peers[username];
    if (!peer) {
      state.peers[username] = { phoneId: bundle.phoneId, devices: [bundle.signPub], pending: [] };
      return true;
    }
    if (peer.phoneId !== bundle.phoneId) return false; // all devices of one person share one phone number
    if (peer.devices.includes(bundle.signPub)) return true;
    if (C.NEW_DEVICE_POLICY === 'trust') {
      peer.devices.push(bundle.signPub);
      return true;
    }
    if (!peer.pending.includes(bundle.signPub)) {
      peer.pending.push(bundle.signPub);
      emit();
    }
    return false;
  }

  // What the server says a person's devices are (their registered, not removed ones), checked and shortly remembered.
  const bundleCache = new Map<string, { at: number; bundles: Bundle[] }>();
  async function registeredDevices(username: string, fresh = false): Promise<Bundle[]> {
    const hit = bundleCache.get(username);
    if (!fresh && hit && Date.now() - hit.at < BUNDLE_CACHE_MS) return hit.bundles;
    const data = (await jsonOf(await http(R.deviceBundles, { username }, undefined, false))) as { bundle: Bundle; revokedAt?: string | null }[];
    const bundles = data.filter((d) => !d.revokedAt).map((d) => d.bundle).filter((b) => e2ee.verifyBundle(b));
    bundleCache.set(username, { at: Date.now(), bundles });
    return bundles;
  }

  async function devicesOf(username: string): Promise<Bundle[]> {
    const own = identity().signPub;
    const ok = (await registeredDevices(username, true)).filter((b) => b.signPub !== own && trusted(username, b));
    await save();
    return ok;
  }

  // ---- Sending ------------------------------------------------------------------------------------
  const waitingForServer = new Map<string, { resolve(): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const SERVER_PROBLEMS = new Set(['QUEUE_FULL', 'RATE_LIMITED', 'INTERNAL_SERVER_ERROR']);

  function frame(id: string, to: { deviceId: string; envelope: string }[], media?: string[]): Promise<void> {
    const ws = socket;
    if (!ws || ws.readyState !== 1 || link !== 'online') return Promise.reject(new Retry('Not connected to the chat server.'));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        waitingForServer.delete(id);
        reject(new Retry('The chat server did not answer.'));
      }, config.SEND_TIMEOUT_MS);
      (timer as { unref?: () => void }).unref?.();
      waitingForServer.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ t: 'send', id, to, ...(media?.length ? { media } : {}) }));
    });
  }

  // Up to 50 devices per frame; every frame is a separate, repeat-safe message id.
  async function post(id: string, to: { deviceId: string; envelope: string }[], media?: string[]) {
    for (let i = 0; i * MAX_TARGETS < to.length; i++) {
      await frame(i === 0 ? id : `${id}#${i + 1}`, to.slice(i * MAX_TARGETS, (i + 1) * MAX_TARGETS), media);
    }
  }

  async function send(chat: ChatDetails, message: Message): Promise<void> {
    if (!configured()) throw new Error('No chat server is set.');
    if (!registered()) throw new Error('Finish setting up your account first.');
    const self = me();
    const bundle = myBundle();
    const group = chat.type === 'group';
    const details = { id: chat.id, type: chat.type, name: chat.name, members: [...chat.members, self] };
    const content: Payload = {
      k: 'msg',
      chat: { id: chat.id, type: chat.type },
      from: self,
      message: { id: message.id, body: message.body, time: message.time, ...(message.attachments?.length ? { attachments: message.attachments } : {}) },
    };
    const media = message.attachments?.map((a) => a.mediaId);
    const id = identity();
    const mine = group ? (state.senderKeys[chat.id] ??= { key: e2ee.newSenderKey(), sentTo: [] }) : null;
    const startKey = mine ? { ...mine.key } : null; // new members start from here, so they can read this message too

    const targets: Bundle[] = [];
    const failures: unknown[] = [];
    for (const member of chat.members) {
      try {
        targets.push(...(await devicesOf(member.username)));
      } catch (err) {
        failures.push(err);
      }
    }
    if (!targets.length) throw failures[0] ?? new Error('None of these people have a device to deliver to yet.');

    try {
      if (!group) {
        await post(message.id, targets.map((d) => ({ deviceId: d.signPub, envelope: e2ee.sealDirect(id, bundle, d, content) })), media);
      } else {
        const fresh = targets.filter((d) => !mine!.sentTo.includes(d.signPub));
        if (fresh.length) {
          const skd: Payload = { k: 'skd', chat: details, from: self, senderKey: startKey! };
          await post(`skd:${message.id}`, fresh.map((d) => ({ deviceId: d.signPub, envelope: e2ee.sealDirect(id, bundle, d, skd) })));
          mine!.sentTo.push(...fresh.map((d) => d.signPub));
          await save();
        }
        const envelope = e2ee.sealGroup(id, mine!.key, chat.id, content);
        await save();
        await post(message.id, targets.map((d) => ({ deviceId: d.signPub, envelope })), media);
      }
    } catch (err) {
      if ((err as { code?: string }).code === 'UNKNOWN_DEVICE') bundleCache.clear(); // someone's device list changed: look again next time
      throw err;
    }
    if (failures.length) throw failures[0]; // some people could not be looked up: the engine retries, receivers drop duplicates by id
  }

  // ---- Files --------------------------------------------------------------------------------------
  async function uploadFile(file: { name: string; mime: string; bytes: Uint8Array }): Promise<Attachment> {
    if (!configured() || !registered()) throw new Error('Finish setting up your account first.');
    if (file.bytes.length > config.MAX_FILE_BYTES) throw new Error('This file is too large to send.');
    const { data, key } = e2ee.sealBlob(file.bytes);
    const result = await jsonOf(await http(R.uploadMedia, {}, data));
    return { mediaId: result.mediaId, key, name: file.name, mime: file.mime, size: file.bytes.length };
  }

  async function downloadFile(attachment: Attachment): Promise<Uint8Array> {
    const res = await http(R.downloadMedia, { mediaId: attachment.mediaId });
    if (!res.ok) {
      if (res.status === 404) throw new Error('This file is no longer on the server.');
      throw new Retry(`The chat server answered ${res.status}.`);
    }
    return e2ee.openBlob(new Uint8Array(await res.arrayBuffer()), attachment.key);
  }

  // ---- Receiving ----------------------------------------------------------------------------------
  const decode = (envelope: string) => JSON.parse(new TextDecoder().decode(e2ee.b64decode(envelope)));

  // A sender is who the server says registered that key, and it must be a device I trust.
  async function knownSender(username: string, bundle: Bundle): Promise<void> {
    if (!state.peers[username]?.devices.includes(bundle.signPub)) {
      const listed = await registeredDevices(username); // a network problem throws Retry: the message waits on the server
      if (!listed.some((b) => b.signPub === bundle.signPub)) throw new Error('Sender is not a registered device of that user.');
    }
    if (!trusted(username, bundle)) throw new Error('Message from a device that is not approved.');
  }

  async function files(chatId: string, message: { id: string; attachments?: Attachment[] }) {
    if (!onFile || !message.attachments?.length) return;
    for (const attachment of message.attachments.slice(0, 10)) {
      const bytes = await downloadFile(attachment); // before the acknowledgement: the server deletes the file after it
      await onFile({ chatId, messageId: message.id, attachment, bytes });
    }
  }

  async function handle(from: string, envelope: string): Promise<void> {
    const header = decode(envelope).h;
    if (header.t === 'd') {
      const { plain, from: bundle } = e2ee.openDirect<Payload>(identity(), envelope);
      if (bundle.signPub !== from) throw new Error('Sender key does not match the server.');
      await knownSender(plain.from.username, bundle);
      if (plain.k === 'skd') {
        state.groupPeers[`${plain.chat.id}|${bundle.signPub}`] = { ...plain.senderKey, skipped: {}, username: plain.from.username, from: plain.from };
        state.groups[plain.chat.id] = plain.chat;
        await save();
        await onIncoming({ chat: forMe(plain.chat), message: null });
      } else if (plain.k === 'msg' && plain.chat.type === 'direct') {
        await save();
        const chat = { id: plain.chat.id, type: 'direct' as const, name: plain.from.name || plain.from.username, members: [{ name: plain.from.name || plain.from.username, username: plain.from.username }] };
        await files(chat.id, plain.message);
        await onIncoming({ chat, message: plain.message });
      }
    } else if (header.t === 'g') {
      const peer = state.groupPeers[`${header.g}|${header.s}`];
      if (!peer) throw new Error('Group message from an unknown sender.');
      if (header.s !== from) throw new Error('Sender key does not match the server.');
      const plain = e2ee.openGroup<Payload & { k: 'msg' }>(peer, envelope, header.s);
      if (plain.from.username !== peer.username) throw new Error('Sender name does not match its keys.');
      await save(); // the chain moved forward: keep it before acknowledging
      await files(header.g, plain.message);
      await onIncoming({ chat: forMe(state.groups[header.g]), message: plain.message, from: plain.from });
    }
  }
  // The sender's view lists everyone; drop myself from the member list.
  const forMe = (chat: ChatDetails): ChatDetails => ({ ...chat, members: chat.members.filter((m) => m.username !== acct().username) });

  // ---- Connection ---------------------------------------------------------------------------------
  const wsUrl = () => base().replace(/^http/, 'ws') + R.stream.path;

  function connect() {
    if (stopped || !configured() || !registered() || socket) return;
    let ws: SocketLike;
    try {
      ws = new WebSocket(wsUrl());
    } catch {
      return later();
    }
    socket = ws;
    let pinger: ReturnType<typeof setInterval> | undefined;
    ws.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch {
        return;
      }
      switch (msg.t) {
        case 'challenge':
          return ws.send(JSON.stringify({ t: 'auth', deviceId: identity().signPub, sig: e2ee.signChallenge(identity(), msg.nonce) }));
        case 'ready':
          retry = 0;
          link = 'online';
          pinger = setInterval(() => ws.readyState === 1 && ws.send('{"t":"ping"}'), config.PING_MS);
          (pinger as { unref?: () => void }).unref?.();
          emit();
          return onOnline?.();
        case 'message': {
          try {
            await handle(msg.from, msg.envelope);
          } catch (err) {
            // A network problem: leave it on the server, it comes again. Anything else cannot be opened
            // (bad, old or from an unapproved device): acknowledge so the server stops keeping it.
            if (err instanceof Retry) return;
          }
          return ws.send(JSON.stringify({ t: 'ack', eid: msg.eid }));
        }
        case 'accepted':
        case 'rejected': {
          const waiter = waitingForServer.get(msg.id);
          if (!waiter) return;
          waitingForServer.delete(msg.id);
          clearTimeout(waiter.timer);
          if (msg.t === 'accepted') return waiter.resolve();
          const error = Object.assign(SERVER_PROBLEMS.has(msg.code) ? new Retry(`Rejected: ${msg.code}`) : new Error(`Rejected: ${msg.code}`), { code: msg.code as string });
          return waiter.reject(error);
        }
        case 'error':
          return; // the server closes the connection itself when sign-in fails; otherwise a frame was refused
      }
    };
    ws.onclose = ws.onerror = () => {
      if (socket !== ws) return;
      socket = null;
      link = 'offline';
      if (pinger) clearInterval(pinger);
      for (const [id, waiter] of waitingForServer) {
        clearTimeout(waiter.timer);
        waiter.reject(new Retry('Connection lost.'));
        waitingForServer.delete(id);
      }
      emit();
      later();
    };
  }

  function later() {
    if (stopped) return;
    const wait = Math.min(config.RECONNECT_MAX_MS, config.RECONNECT_MIN_MS * 2 ** retry++);
    keep(setTimeout(connect, wait * (0.5 + Math.random() / 2)));
  }

  function goOnline() {
    if (configured() && registered()) connect();
    emit();
  }

  // ---- Public -------------------------------------------------------------------------------------
  return {
    status,

    // Called by the chat engine once its encrypted history is open. vault: { get(name), set(name, value) }.
    async start(options): Promise<void> {
      ({ vault, onIncoming, onOnline, onFile } = options);
      if (options.onStatus) notify = options.onStatus;
      await account.load(vault);
      const old = ((await vault.get(STATE_KEY)) as State | undefined) ?? { peers: {}, senderKeys: {}, groupPeers: {}, groups: {} };
      state = { ...{ peers: {}, senderKeys: {}, groupPeers: {}, groups: {} }, ...old };
      await save();
      started = true;
      account.onChange(() => {
        if (registered() && !socket) retry = 0;
        goOnline();
      });
      goOnline();
    },

    async approve(username, deviceId): Promise<void> {
      const peer = state.peers[username];
      if (!peer?.pending.includes(deviceId)) return;
      peer.pending = peer.pending.filter((d) => d !== deviceId);
      peer.devices.push(deviceId);
      await save();
      emit();
    },

    send,
    uploadFile,
    downloadFile,

    stop() {
      stopped = true;
      timers.forEach((t) => {
        clearTimeout(t);
        clearInterval(t);
      });
      timers = [];
      for (const waiter of waitingForServer.values()) clearTimeout(waiter.timer);
      waitingForServer.clear();
      socket?.close();
      socket = null;
    },
  };
}
