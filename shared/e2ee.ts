// End-to-end encryption for chats. No imports: each app passes in the primitives (see createE2EE).
//
// Primitives (all from the audited, dependency-free @noble packages) and why:
//   X25519 key agreement, Ed25519 signatures, HKDF-SHA256 key derivation, XChaCha20-Poly1305 encryption.
//
// Direct (one-to-one) message to one device of the recipient:
//   key = HKDF( X25519(ephemeral, recipient prekey) || X25519(sender key, recipient key) )
//   - ephemeral + signed prekey: a stolen long-term key cannot open old messages once the prekey is rotated away
//   - sender key in the mix: only the real sender could have made it (authentic)
// Group message (sender keys): each member device makes a random chain key and shares it once with each other
//   member using the direct method. Every message then uses the next key in a one-way chain (HKDF) and is
//   signed with the sender's Ed25519 key, so members cannot forge each other.
//
// Not implemented yet (needs an audited library or a protocol review before real use at scale): per-message
// ratcheting for direct chats (Double Ratchet), post-compromise recovery, sealed sender, multi-device history sync.

import type { Config } from './config';

export type Bytes = Uint8Array;
type Cipher = { encrypt(plain: Bytes): Bytes; decrypt(cipher: Bytes): Bytes };

/** The crypto library, handed in by each app (see src/crypto.ts / src/chat/crypto.ts). */
export type Primitives = {
  x25519: { getPublicKey(secret: Bytes): Bytes; getSharedSecret(secret: Bytes, pub: Bytes): Bytes };
  ed25519: {
    getPublicKey(seed: Bytes): Bytes;
    sign(message: Bytes, seed: Bytes): Bytes;
    verify(signature: Bytes, message: Bytes, pub: Bytes): boolean;
  };
  // The hash is an opaque value that only the library itself understands, so it is not typed here.
  hkdf(hash: any, ikm: Bytes, salt: Bytes | undefined, info: Bytes, length: number): Bytes; // eslint-disable-line @typescript-eslint/no-explicit-any
  sha256: (message: Bytes) => Bytes;
  xchacha20poly1305(key: Bytes, nonce: Bytes, aad?: Bytes): Cipher;
  randomBytes(length: number): Bytes;
  util: { encodeBase64(b: Bytes): string; decodeBase64(s: string): Bytes };
  config: Config;
};

export type Prekey = { id: string; secret: string; pub: string; created: number };
export type Identity = { signSeed: string; signPub: string; boxSecret: string; boxPub: string; prekeys: Prekey[] };
/** The public, signed description of a device. */
export type Bundle = {
  phoneId: string;
  signPub: string;
  boxPub: string;
  prekey: { id: string; pub: string };
  sig: string;
};
/** A sender key: the chain only ever moves forward. */
export type SenderKey = { chain: string; index: number };
export type PeerKey = SenderKey & { skipped: Record<number, string> };
export type E2EE = ReturnType<typeof createE2EE>;

type DirectHeader = { v: 1; t: 'd'; from: Bundle; to: string; pk: string; e: string };
type GroupHeader = { v: 1; t: 'g'; g: string; s: string; i: number };

export function createE2EE({ x25519, ed25519, hkdf, sha256, xchacha20poly1305, randomBytes, util, config }: Primitives) {
  const C = config.CRYPTO;
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const b64 = util.encodeBase64;
  const unb64 = util.decodeBase64;
  const cat = (...parts: Bytes[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };
  const kdf = (ikm: Bytes, salt: Bytes, info: string) => hkdf(sha256, ikm, salt, enc.encode(info), 32);
  const eq = (a: Bytes, b: Bytes) => a.length === b.length && a.every((v, i) => v === b[i]);
  const DAY = 86400000;

  // The phone number is the public name of an account. Only a hash goes to the server.
  const last10 = (phone: string) => String(phone).replace(/\D/g, '').slice(-10);
  const phoneId = (phone: string) => b64(sha256(enc.encode(`pb/phone/v1:${last10(phone)}`)));

  // Messages are padded so their length does not leak, and carry their own length.
  function pad(bytes: Bytes): Bytes {
    if (bytes.length > C.MAX_MESSAGE_BYTES) throw new Error('Message is too large.');
    const size = Math.ceil((bytes.length + 2) / C.PAD_TO) * C.PAD_TO;
    const out = new Uint8Array(size);
    out[0] = bytes.length >> 8;
    out[1] = bytes.length & 255;
    out.set(bytes, 2);
    return out;
  }
  const unpad = (bytes: Bytes) => bytes.slice(2, 2 + ((bytes[0] << 8) | bytes[1]));

  const seal = (key: Bytes, aad: Bytes, plain: Bytes) => {
    const nonce = randomBytes(24);
    return { nonce, ct: xchacha20poly1305(key, nonce, aad).encrypt(pad(plain)) };
  };
  const open = (key: Bytes, aad: Bytes, nonce: Bytes, ct: Bytes) => unpad(xchacha20poly1305(key, nonce, aad).decrypt(ct));

  // ---- Device identity ----------------------------------------------------------------------
  // Secret material lives only in the encrypted vault of the device. This object is what is stored.
  function newPrekey(now: number): Prekey {
    const secret = randomBytes(32);
    return { id: b64(randomBytes(8)), secret: b64(secret), pub: b64(x25519.getPublicKey(secret)), created: now };
  }

  function createIdentity(now = Date.now()): Identity {
    const signSeed = randomBytes(32);
    const boxSecret = randomBytes(32);
    return {
      signSeed: b64(signSeed),
      signPub: b64(ed25519.getPublicKey(signSeed)),
      boxSecret: b64(boxSecret),
      boxPub: b64(x25519.getPublicKey(boxSecret)),
      prekeys: [newPrekey(now)],
    };
  }

  // Rotate the signed prekey on schedule and destroy old ones. Returns true if anything changed.
  function maintain(identity: Identity, now = Date.now()): boolean {
    let changed = false;
    if (now - identity.prekeys[0].created > C.PREKEY_ROTATE_DAYS * DAY) {
      identity.prekeys.unshift(newPrekey(now));
      changed = true;
    }
    const keep = identity.prekeys.filter((k, i) => i === 0 || now - k.created < C.PREKEY_KEEP_DAYS * DAY);
    if (keep.length !== identity.prekeys.length) {
      identity.prekeys = keep;
      changed = true;
    }
    return changed;
  }

  const bundleText = (b: Omit<Bundle, 'sig'>, phone: string) =>
    enc.encode(`pb/bundle/v1|${phone}|${b.signPub}|${b.boxPub}|${b.prekey.id}|${b.prekey.pub}`);

  // What other people (and the server) see about this device. Signed, so it cannot be altered in transit.
  function publicBundle(identity: Identity, phone: string): Bundle {
    const p = phoneId(phone);
    const unsigned: Omit<Bundle, 'sig'> = { phoneId: p, signPub: identity.signPub, boxPub: identity.boxPub, prekey: { id: identity.prekeys[0].id, pub: identity.prekeys[0].pub } };
    return { ...unsigned, sig: b64(ed25519.sign(bundleText(unsigned, p), unb64(identity.signSeed))) };
  }

  function verifyBundle(bundle: Bundle): boolean {
    try {
      return ed25519.verify(unb64(bundle.sig), bundleText(bundle, bundle.phoneId), unb64(bundle.signPub));
    } catch {
      return false;
    }
  }

  // Signs a plain text with the device's signing key (used for approvals and revocations the server checks).
  const signText = (identity: Identity, text: string) => b64(ed25519.sign(enc.encode(text), unb64(identity.signSeed)));

  const deviceId = (signPub: string) => signPub; // the signing public key is the device's name

  // ---- Direct messages ---------------------------------------------------------------------
  function sealDirect(identity: Identity, myBundle: Bundle, theirBundle: Bundle, plain: unknown): string {
    if (!verifyBundle(theirBundle)) throw new Error('Recipient key bundle is not valid.');
    const eph = randomBytes(32);
    const ephPub = x25519.getPublicKey(eph);
    const ikm = cat(
      x25519.getSharedSecret(eph, unb64(theirBundle.prekey.pub)),
      x25519.getSharedSecret(unb64(identity.boxSecret), unb64(theirBundle.boxPub)),
    );
    const header: DirectHeader = { v: 1, t: 'd', from: myBundle, to: theirBundle.signPub, pk: theirBundle.prekey.id, e: b64(ephPub) };
    const aad = enc.encode(JSON.stringify(header));
    const key = kdf(ikm, cat(ephPub, unb64(myBundle.boxPub), unb64(theirBundle.boxPub)), 'pb/direct/v1');
    const { nonce, ct } = seal(key, aad, enc.encode(JSON.stringify(plain)));
    return b64(enc.encode(JSON.stringify({ h: header, n: b64(nonce), c: b64(ct) })));
  }

  // Returns { plain, from } where from is the verified sender bundle. Throws if anything is wrong.
  function openDirect<T = any>(identity: Identity, envelope: string): { plain: T; from: Bundle } {
    const { h, n, c } = JSON.parse(dec.decode(unb64(envelope))) as { h: DirectHeader; n: string; c: string };
    if (h.v !== 1 || h.t !== 'd') throw new Error('Unknown message version.');
    if (h.to !== identity.signPub) throw new Error('Message is for another device.');
    if (!verifyBundle(h.from)) throw new Error('Sender key bundle is not valid.');
    const prekey = identity.prekeys.find((k) => k.id === h.pk);
    if (!prekey) throw new Error('Prekey no longer exists.');
    const ephPub = unb64(h.e);
    const ikm = cat(
      x25519.getSharedSecret(unb64(prekey.secret), ephPub),
      x25519.getSharedSecret(unb64(identity.boxSecret), unb64(h.from.boxPub)),
    );
    const key = kdf(ikm, cat(ephPub, unb64(h.from.boxPub), unb64(identity.boxPub)), 'pb/direct/v1');
    const plain = open(key, enc.encode(JSON.stringify(h)), unb64(n), unb64(c));
    return { plain: JSON.parse(dec.decode(plain)), from: h.from };
  }

  // ---- Group messages (sender keys) --------------------------------------------------------
  const newSenderKey = (): SenderKey => ({ chain: b64(randomBytes(32)), index: 0 });
  const step = (chain: Bytes) => ({
    messageKey: kdf(chain, new Uint8Array(0), 'pb/group/message/v1'),
    next: kdf(chain, new Uint8Array(0), 'pb/group/chain/v1'),
  });

  // state: { chain, index } of my own sender key for this group. Mutates it (the chain only moves forward).
  function sealGroup(identity: Identity, state: SenderKey, groupId: string, plain: unknown): string {
    const { messageKey, next } = step(unb64(state.chain));
    const header: GroupHeader = { v: 1, t: 'g', g: groupId, s: identity.signPub, i: state.index };
    const aad = enc.encode(JSON.stringify(header));
    const { nonce, ct } = seal(messageKey, aad, enc.encode(JSON.stringify(plain)));
    const sig = ed25519.sign(cat(aad, nonce, ct), unb64(identity.signSeed));
    state.chain = b64(next);
    state.index += 1;
    return b64(enc.encode(JSON.stringify({ h: header, n: b64(nonce), c: b64(ct), x: b64(sig) })));
  }

  // peer: { chain, index, skipped: { [index]: key } } for (group, sender). Mutates it. Returns the message.
  function openGroup<T = any>(peer: PeerKey, envelope: string, senderSignPub: string): T {
    const { h, n, c, x } = JSON.parse(dec.decode(unb64(envelope))) as { h: GroupHeader; n: string; c: string; x: string };
    if (h.v !== 1 || h.t !== 'g' || h.s !== senderSignPub) throw new Error('Group message does not match its sender.');
    const aad = enc.encode(JSON.stringify(h));
    if (!ed25519.verify(unb64(x), cat(aad, unb64(n), unb64(c)), unb64(senderSignPub))) throw new Error('Bad signature.');
    let messageKey: Bytes | undefined = peer.skipped[h.i] ? unb64(peer.skipped[h.i]) : undefined;
    if (messageKey) {
      delete peer.skipped[h.i];
    } else {
      if (h.i < peer.index) throw new Error('Old or repeated group message.');
      if (h.i - peer.index > C.MAX_SKIPPED_GROUP_KEYS) throw new Error('Too many missing group messages.');
      let chain = unb64(peer.chain);
      for (let i = peer.index; i <= h.i; i++) {
        const s = step(chain);
        if (i === h.i) messageKey = s.messageKey;
        else peer.skipped[i] = b64(s.messageKey);
        chain = s.next;
      }
      peer.chain = b64(chain);
      peer.index = h.i + 1;
      const old = Object.keys(peer.skipped).map(Number).sort((a, b) => a - b);
      while (old.length > C.MAX_SKIPPED_GROUP_KEYS) delete peer.skipped[old.shift() as number];
    }
    if (!messageKey) throw new Error('Missing message key.');
    return JSON.parse(dec.decode(open(messageKey, aad, unb64(n), unb64(c))));
  }

  // ---- Signing server requests (no passwords or tokens: the device key proves who is asking) ---
  const hex = (bytes: Bytes) => Array.from(bytes, (x: number) => x.toString(16).padStart(2, '0')).join('');
  const sha256Hex = (bytes: Bytes) => hex(sha256(bytes));

  // Headers for a signed HTTP request. The server accepts a request once, within 5 minutes of its own clock.
  // `path` has no query string. `body` is what is sent (empty for GET).
  function signHttp(identity: Identity, method: string, path: string, body: Bytes = new Uint8Array(0), now = Date.now(), nonce = randomId()) {
    const time = new Date(now).toISOString();
    const hash = sha256Hex(body);
    return {
      'X-PB-Device': identity.signPub,
      'X-PB-Time': time,
      'X-PB-Nonce': nonce,
      'X-PB-Content-Sha256': hash,
      'X-PB-Signature': signText(identity, `pb/http/v1|${method.toUpperCase()}|${path}|${time}|${nonce}|${hash}`),
    };
  }

  // The answer to the server's WebSocket challenge.
  const signChallenge = (identity: Identity, nonce: string) => signText(identity, `pb/ws/v1|${nonce}`);

  // ---- Files ------------------------------------------------------------------------------
  // A file is encrypted with its own random key. The key travels inside the (end-to-end encrypted) message,
  // so the server only ever holds ciphertext it cannot open.
  function sealBlob(plain: Bytes): { data: Bytes; key: string } {
    const key = randomBytes(32);
    const nonce = randomBytes(24);
    return { data: cat(nonce, xchacha20poly1305(key, nonce).encrypt(plain)), key: b64(key) };
  }
  function openBlob(data: Bytes, key: string): Bytes {
    if (data.length < 24 + 16) throw new Error('File is damaged.');
    return xchacha20poly1305(unb64(key), data.slice(0, 24)).decrypt(data.slice(24));
  }

  const randomId = () => Array.from(randomBytes(16), (x: number) => x.toString(16).padStart(2, '0')).join('');

  return {
    last10, phoneId, deviceId, createIdentity, maintain, publicBundle, verifyBundle, signText,
    b64decode: unb64, sealDirect, openDirect, newSenderKey, sealGroup, openGroup, signHttp, signChallenge, sha256Hex, sealBlob, openBlob, randomId, eq,
  };
}
