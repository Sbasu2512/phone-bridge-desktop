// Desktop: the crypto primitives, handed to the shared e2ee code. (Mobile has its own copy of this file.)
import { ed25519, x25519 } from '@noble/curves/ed25519.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes } from '@noble/hashes/utils.js';
import util from 'tweetnacl-util';
import WebSocket from 'ws';
import { config } from '../shared/config';
import { createE2EE } from '../shared/e2ee';
import { createAccountClient } from '../shared/account';
import { createTransport } from '../shared/transport';
import type { FetchLike, SocketConstructor } from '../shared/transport';

export const e2ee = createE2EE({ x25519, ed25519, hkdf, sha256, xchacha20poly1305, randomBytes, util, config });
export { config };

// fetch and WebSocket can be replaced in tests.
export function makeAccount(overrides: { fetch?: FetchLike } = {}) {
  return createAccountClient({ config, e2ee, fetch: (overrides.fetch ?? fetch) as unknown as FetchLike });
}

export function makeTransport(overrides: { fetch?: FetchLike; WebSocket?: SocketConstructor; account?: ReturnType<typeof makeAccount> } = {}) {
  return createTransport({
    config,
    e2ee,
    fetch: fetch as unknown as FetchLike, // Node's fetch matches the small slice the transport uses
    WebSocket: WebSocket as unknown as SocketConstructor, // ws's class matches the slice the transport uses
    account: makeAccount(),
    ...overrides,
  });
}
