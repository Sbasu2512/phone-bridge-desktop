// Shapes of the data that crosses the phone link and the window's IPC. Types only.

export type Contact = { id: string; name: string; phones: string[]; emails: string[] };
/** One person after duplicates the user approved have been merged. */
export type Person = Contact & { ids: string[] };
export type MergeDecisions = { merged: [string, string][]; separate: [string, string][] };
export type Suggestion = { reason: string; a: Person; b: Person };
export type ContactsMessage = { permission?: boolean; contacts: Contact[] };
export type ContactsView = { permission: boolean | null; folder: string; people: Person[]; suggestions: Suggestion[] };

export type CalendarEvent = {
  calendarId: string;
  uid: string | null;
  title: string;
  begin: number;
  end: number;
  allDay: boolean;
  location: string;
  kind?: 'task' | 'reminder' | null;
  [extra: string]: unknown; // the phone may add more fields; they are passed on untouched
};
export type MergedEvent = Omit<CalendarEvent, 'calendarId' | 'uid'> & { calendarIds: string[] };
export type PhoneCalendar = { id: string; [extra: string]: unknown };
export type CalendarState = { permission: boolean; canWrite: boolean; calendars: PhoneCalendar[]; events: MergedEvent[] };

export type SmsMessage = {
  id: string;
  address: string;
  body: string;
  time: number;
  outgoing: boolean;
  status?: string;
  [extra: string]: unknown;
};
export type SmsThread = {
  key: string;
  address: string;
  name: string;
  canReply: boolean;
  messages: (SmsMessage & { transport: 'sms' })[];
};
export type MessagesState = { permission: boolean; canSend: boolean; sendProblem: string | null; messages: SmsMessage[] };

export type CallRecord = { id: string | number; number: string; name: string; kind: string; time: number; seconds: number };
export type CallRow = {
  id: string;
  number: string;
  name: string;
  known: boolean;
  kind: string;
  time: number;
  seconds: number;
  canCall: boolean;
};
export type CallsState = { permission: boolean; calls: CallRecord[] };

/** A phone notification. */
export type NotificationItem = { key: string; time: number; [extra: string]: unknown };
export type BridgeState = { connected: boolean; device: string | null; items: NotificationItem[] };

export type LinkData = { linked: boolean; name: string; device: string };
export type LinkView = LinkData & { connected: boolean };

export type StoredFile = { name: string; size: number };
export type Identity = { key: string; cert: string; token: string };
export type FullIdentity = Identity & { fingerprint: string };

export type Place = { name: string; latitude: number; longitude: number };
export type Forecast = {
  city: string;
  now: { temp: number; code: number };
  days: { date: string; code: number; max: number; min: number; rain: number }[];
};

// ---- Mail ----
export type Provider =
  | 'gmail' | 'yahoo' | 'microsoft' | 'icloud' | 'fastmail' | 'zoho' | 'zohoin' | 'aol' | 'gmx' | 'yandex' | 'other';
export type Servers = { imap: [string, number]; smtp: [string, number] };
export type MailAuth = { user: string; pass?: string; accessToken?: string };
export type MailConfig = { servers: Servers; auth: MailAuth; tls?: Record<string, unknown>; email?: string };
export type MailSecret = { password?: string; refreshToken?: string };
export type MailAccount = {
  id: string;
  email: string;
  provider: Provider;
  servers: Servers;
  clientId?: string;
  secret: string; // encrypted with the desktop keyring
};
export type MailSummary = {
  uid: number;
  from: string;
  fromAddress: string;
  to: string;
  subject: string;
  date: number;
  seen: boolean;
  flagged: boolean;
  hasAttachment: boolean;
};
export type MailBody = {
  uid: number;
  subject: string;
  from: string;
  replyTo: string;
  to: string;
  messageId: string | null;
  text: string;
  /** Sanitised, ready-to-show document for a sandboxed frame; null for plain-text mail. */
  html: string | null;
  /** True when the mail asks for pictures from the internet (blocked unless allowed). */
  remoteImages: boolean;
  attachments: string[];
};
/** A message ready to show: the body plus a sandboxed document for it. */
export type MailView = Omit<MailBody, 'html'> & { srcdoc: string };
export type OutgoingMail = { to: string; subject: string; text: string; inReplyTo?: string };

export type MailState = 'idle' | 'syncing' | 'offline' | 'error';
export type MailEvent =
  | { type: 'changed'; account: string }
  | { type: 'status'; account: string; state: MailState; message?: string }
  | { type: 'unread'; total: number }
  | { type: 'new'; account: string; messages: MailSummary[] };

export type MailSettings = {
  runInBackground: boolean;
  notifications: boolean;
  pollMinutes: number;
  darkEmails: 'auto' | 'on' | 'off';
  remoteImages: boolean;
  startAtLogin: boolean;
  density: 'comfortable' | 'compact';
};

/** The parts of Electron's safeStorage the app uses (lets tests pass a stand-in). */
export type KeyRing = {
  getSelectedStorageBackend(): string;
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
};
