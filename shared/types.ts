// Types shared by both apps. Types only: nothing here exists at run time.

import type { Bundle } from './e2ee';

/** A person on the chat server. `username` is their public name there (lower case letters, digits, . and _). */
export type Member = { name: string; username: string };
export type ChatType = 'direct' | 'group';
export type MessageStatus = 'waiting' | 'sent' | 'received';

/** A picture, video or file that travels encrypted through the server. The key is inside the (already encrypted) message. */
export type Attachment = { mediaId: string; key: string; name: string; mime: string; size: number };

export type Message = {
  id: string;
  chatId: string;
  body: string;
  attachments?: Attachment[];
  time: number;
  outgoing: boolean;
  status: MessageStatus;
};

/** What the chat server and other devices need to know about a chat (no messages). */
export type ChatDetails = { id: string; type: ChatType; name: string; members: Member[]; created?: number };
export type StoredChat = ChatDetails & { created: number };
export type Chat = StoredChat & { messages: Message[]; total: number; hasMore: boolean };

export type ChatStatus = {
  configured: boolean;
  /** needs-account: sign up (and register this device) first. */
  state: 'unconfigured' | 'needs-account' | 'offline' | 'online';
  username: string | null;
  name: string | null;
  pending: { username: string; deviceId: string }[];
};

/** A message as it travels (the receiving side fills in chatId, outgoing and status). */
export type WireMessage = Pick<Message, 'id' | 'body' | 'time' | 'attachments'>;
export type Incoming = { chat: ChatDetails; message: WireMessage | null; from?: Member };

/** The server's answer to "start phone verification": send `message` by SMS from your own phone to `sendTo`. */
export type VerificationChallenge = { sendTo: string; message: string; expiresAt: string };
export type AccountDevice = { id: string; kind: 'PHONE' | 'DESKTOP'; name: string; deviceId: string; bundle: Bundle; createdAt: string; revokedAt: string | null };
/** A file that arrived with a message, already decrypted. The app decides where to keep it. */
export type IncomingFile = { chatId: string; messageId: string; attachment: Attachment; bytes: Uint8Array };
/** A phone's signed approval of a desktop (what the desktop hands to the server when it registers). */
export type LinkApproval = { userId: string; username: string; phone: string; expires: string; sig: string };

export type Vault = { get(name: string): Promise<unknown>; set(name: string, value: unknown): Promise<void> };

export type Transport = {
  start(options: {
    vault: Vault;
    onIncoming(i: Incoming): Promise<void>;
    onOnline(): void;
    onStatus(): void;
    /**
     * Where received files go. When given, files are downloaded before the message is acknowledged (the server deletes
     * them once every device has acknowledged). When missing, attachments are listed on the message but not downloaded.
     */
    onFile?(file: IncomingFile): Promise<void>;
  }): Promise<void>;
  send(chat: ChatDetails, message: Message): Promise<void>;
  status(): ChatStatus;
  approve(username: string, deviceId: string): Promise<void>;
  /** Encrypts a file and uploads it. The result goes into the message; the upload expires after an hour if unused. */
  uploadFile(file: { name: string; mime: string; bytes: Uint8Array }): Promise<Attachment>;
  /** Downloads and decrypts one of my own uploads or one that a waiting message points at. */
  downloadFile(attachment: Attachment): Promise<Uint8Array>;
  stop(): void;
};

export type Store = {
  get(name: string): Promise<string | null | undefined>;
  set(name: string, value: string): Promise<void>;
  keys(): Promise<string[]>;
};
export type Secrets = { get(): Promise<string | null | undefined>; set(value: string): Promise<void> };

// The small slice of tweetnacl / tweetnacl-util the engine uses (the apps pass the real libraries in).
export type Nacl = {
  randomBytes(n: number): Uint8Array;
  secretbox: {
    (message: Uint8Array, nonce: Uint8Array, key: Uint8Array): Uint8Array;
    open(box: Uint8Array, nonce: Uint8Array, key: Uint8Array): Uint8Array | null;
  };
};
export type Util = {
  decodeUTF8(s: string): Uint8Array;
  encodeUTF8(a: Uint8Array): string;
  encodeBase64(a: Uint8Array): string;
  decodeBase64(s: string): Uint8Array;
};
