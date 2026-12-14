// Types shared by both apps. Types only: nothing here exists at run time.

export type Member = { name: string; phone: string };
export type ChatType = 'direct' | 'group';
export type MessageStatus = 'waiting' | 'sent' | 'received';

export type Message = {
  id: string;
  chatId: string;
  body: string;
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
  state: 'unconfigured' | 'needs-profile' | 'offline' | 'online';
  phone: string | null;
  name: string | null;
  pending: { phoneId: string; deviceId: string }[];
};

/** A message as it travels (the receiving side fills in chatId, outgoing and status). */
export type WireMessage = Pick<Message, 'id' | 'body' | 'time'>;
export type Incoming = { chat: ChatDetails; message: WireMessage | null; from?: Member };

/** The server's answer to "start phone verification": send `message` by SMS from your own phone to `sendTo`. */
export type VerificationChallenge = { sendTo: string; message: string; expiresAt: string };
export type AccountDevice = { id: string; kind: 'PHONE' | 'DESKTOP'; name: string; deviceId: string; createdAt: string; revokedAt: string | null };
/** A phone's signed approval of a desktop (what the desktop hands to the server when it registers). */
export type LinkApproval = { userId: string; username: string; phone: string; expires: string; sig: string };

export type Vault = { get(name: string): Promise<unknown>; set(name: string, value: unknown): Promise<void> };

export type Transport = {
  start(options: { vault: Vault; onIncoming(i: Incoming): Promise<void>; onOnline(): void; onStatus(): void }): Promise<void>;
  send(chat: ChatDetails, message: Message): Promise<void>;
  status(): ChatStatus;
  setProfile(profile: { phone: string; name?: string }): Promise<void>;
  approve(phoneId: string, deviceId: string): Promise<void>;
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
