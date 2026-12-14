# shared/

Code used by both apps. **The mobile repository holds an identical copy** of this whole folder; the release
repository fails the build if the copies differ (`scripts/check-shared.sh` there).

| File | What it is |
| --- | --- |
| `config.ts` | **The one place to edit the server.** `API_BASE_URL` (empty for now), routes, timeouts, crypto settings. |
| `e2ee.ts` | End-to-end encryption: keys, 1:1 messages, group messages, request signing. No imports. |
| `transport.ts` | Talks to the chat server (HTTP + WebSocket), registers keys, pins contacts' keys, encrypts/decrypts. |
| `chat-core.ts` | Chats, groups, encrypted local history. Plugs the transport in. |
| `types.ts` | Types shared by both apps (chats, messages, transport contract). |

Each app has a tiny `crypto` file (`src/crypto.ts` desktop, `src/chat/crypto.ts` mobile) that imports the crypto
library and hands it to `e2ee.ts`. Swapping the library means changing only those two files.

## To connect a server
1. Put its address in `config.ts`: `API_BASE_URL: 'https://chat.example.com'`.
2. Copy `shared/` to the other app, commit in both repositories.
3. Build the server to the contract in `phone-bridge-server/docs/API-CONTRACT.md`.

With `API_BASE_URL` empty nothing goes onto the network; messages stay on the device as "waiting".

## Encryption choices
Library: **@noble/curves, @noble/ciphers, @noble/hashes** (pure JavaScript, no native code, independently audited, runs the
same in Electron and React Native/Hermes).

* Keys are generated on each device from the system random source, stored encrypted (history key in the OS keyring /
  Android Keystore). **No key or secret is in any repository.** Security rests on the keys, not on the code being
  secret, so the repositories can be public.
* 1:1: X25519 key agreement with a fresh ephemeral key and a rotating signed prekey, HKDF-SHA256, XChaCha20-Poly1305.
  The sender is authenticated by their device key. Messages are padded to hide length.
* Group: every member device shares a random sender key with the others (over the 1:1 channel). Each message uses
  the next key in a one-way HKDF chain and is Ed25519-signed, so members cannot forge each other.
* The server sees ciphertext, hashed phone numbers and public keys, never names, numbers in clear or message text.
* Contacts' keys are pinned on first contact. A new device of a known contact is held back until approved
  (`NEW_DEVICE_POLICY`).

## Known limits (be honest with users until these are done)
* 1:1 chats do not ratchet per message (no Double Ratchet): a stolen device key exposes what is still on the device
  and messages sealed to the current prekey. Prekeys rotate weekly. For real protection at scale, move to
  libsignal or MLS (OpenMLS) after a protocol review.
* Phone-number ownership is not verified (no SMS code yet), so a person can claim any number. Add verification on
  the server before launch. Hashed numbers can be brute-forced by the server (small number space); use private
  contact discovery later.
* No multi-device sync: messages go to every device of the recipient, but a message you send from one device is not
  copied to your other devices. No safety-number screen yet; approve new devices only through a channel you trust.
* Group membership changes need a new sender key (not built: groups cannot change members yet).
* Get an outside cryptographer to review before this carries real conversations.

## Lazy history, settings sync

- Chat history stays encrypted on disk and in memory until a chat is opened. Only record names are read at start-up
  (they carry the message time), the chat list opens just the newest message of each chat, and opening a chat
  decrypts the newest `visible + 10` messages; older ones open as you scroll (`load`, `release` in `chat-core.ts`).
  Messages still waiting to be delivered are always found through a small encrypted index.
- `settings-sync.ts` merges settings key by key (newest change wins). Secrets such as app passwords are never synced.
  Only the merge is built: nothing sends settings between devices yet.

## Account (account.ts)

Username sign-up, registering this device's signed key bundle, phone verification (reverse OTP: you send one SMS
from your phone) and the device list. Times are sent as ISO 8601 UTC strings. A phone signs
`pb/link/v1|userId|desktopKey|expires` to approve a desktop and `pb/revoke/v1|userId|deviceId|expires` to remove a
device; the server checks exactly those texts. Handing an approval from the phone to the desktop is not built yet.
