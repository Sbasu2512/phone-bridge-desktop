// Types for the window scripts. The page has no module system, so the shapes of the data that the
// main process sends are declared again here (they mirror src/*.ts). Types only: nothing exists at run time.

interface Pairing { host: string; port: number; qr: string }
interface LinkView { linked: boolean; connected: boolean; name: string; device: string }

interface NotificationItem { key: string; app: string; title: string; text: string; time: number; clearable?: boolean }
interface PhoneState { connected: boolean; device: string | null; items: NotificationItem[] }

interface CalendarInfo { id: string; name: string; account: string; color?: string; writable?: boolean }
interface CalendarEvent {
  id: string; title: string; begin: number; end: number; allDay: boolean; location?: string;
  calendarIds: string[]; kind?: 'task' | 'reminder'; done?: boolean;
}
interface CalendarData { permission: boolean; canWrite: boolean; calendars: CalendarInfo[]; events: CalendarEvent[] }
interface PlannerItem { kind: string; title: string; calendarId: string; begin: number; allDay: boolean }

type CallKind = 'incoming' | 'outgoing' | 'missed' | 'rejected' | 'blocked' | 'voicemail' | 'other';
interface CallRow {
  id: string; number: string; name: string; known: boolean; kind: CallKind; time: number; seconds: number; canCall: boolean;
}
interface CallsData { permission: boolean; calls: CallRow[] }

interface Person { id: string; ids: string[]; name: string; phones: string[]; emails: string[] }
interface Suggestion { reason: string; a: Person; b: Person }
interface ContactsData { permission?: boolean; folder: string; people: Person[]; suggestions: Suggestion[] }

type SmsStatus = 'failed' | 'pending' | 'ok' | string;
interface SmsMessage { id: string; address: string; body: string; time: number; outgoing: boolean; status?: SmsStatus; transport: 'sms' }
interface SmsThread { key: string; address: string; name: string; canReply: boolean; messages: SmsMessage[] }
interface SmsData { permission: boolean; canSend: boolean; sendProblem: string | null; threads: SmsThread[] }

interface Member { name: string; phone: string }
interface ChatMessage { id: string; chatId: string; body: string; time: number; outgoing: boolean; status: 'waiting' | 'sent' | 'received' }
interface ChatItem { id: string; type: 'direct' | 'group'; name: string; members: Member[]; created: number; messages: ChatMessage[]; total: number; hasMore: boolean }
interface ChatStatus {
  configured: boolean;
  state: 'unconfigured' | 'needs-profile' | 'offline' | 'online';
  phone: string | null; name: string | null;
  pending: { phoneId: string; deviceId: string }[];
}
interface ChatView { chats: ChatItem[]; error: string | null; status: ChatStatus | null }

interface Weather {
  city: string;
  now: { temp: number; code: number };
  days: { date: string; code: number; max: number; min: number; rain?: number }[];
}

interface MailAccount { id: string; email: string; provider: string; unread: number }
interface MailSummary {
  uid: number; from: string; fromAddress: string; to: string; subject: string; date: number;
  seen: boolean; flagged: boolean; hasAttachment: boolean;
}
interface MailList { messages: MailSummary[]; total: number; syncedAt: number; outbox: number }
interface MailMessage {
  uid: number; subject: string; from: string; replyTo: string; to: string; messageId: string | null; text: string;
  remoteImages: boolean; attachments: string[]; srcdoc: string;
}
interface MailOutgoing { to: string; subject: string; text: string; inReplyTo: string | null }
interface MailSettings {
  runInBackground: boolean; notifications: boolean; pollMinutes: number; darkEmails: 'auto' | 'on' | 'off';
  remoteImages: boolean; startAtLogin: boolean; density: 'comfortable' | 'compact';
}
type MailEvent =
  | { type: 'changed'; account: string }
  | { type: 'status'; account: string; state: 'idle' | 'syncing' | 'offline' | 'error'; message?: string }
  | { type: 'unread'; total: number }
  | { type: 'new'; account: string; messages: MailSummary[] };

type Listen<T> = (callback: (data: T) => void) => void;

interface Window {
  bridge: {
    getState(): Promise<PhoneState>;
    getPairing(): Promise<Pairing | null>;
    getCalendar(): Promise<CalendarData | null>;
    onState: Listen<PhoneState>;
    onCalendar: Listen<CalendarData | null>;
    dismiss(key: string): void;
    dismissAll(): void;
  };
  mail: {
    accounts(): Promise<MailAccount[]>;
    add(form: Record<string, FormDataEntryValue>): Promise<string>;
    remove(id: string): Promise<void>;
    detect(email: string): Promise<{ provider: string; imapHost?: string; smtpHost?: string }>;
    list(id: string, query: string, limit: number): Promise<MailList>;
    read(id: string, uid: number, dark: boolean, images: boolean): Promise<MailMessage>;
    render(id: string, uid: number, dark: boolean, images: boolean): Promise<MailMessage>;
    seen(id: string, uid: number, seen: boolean): Promise<void>;
    flag(id: string, uid: number, flagged: boolean): Promise<void>;
    delete(id: string, uid: number): Promise<void>;
    send(id: string, message: MailOutgoing): Promise<boolean>;
    sync(id: string): Promise<void>;
    searchServer(id: string, text: string): Promise<MailList>;
    settings(): Promise<MailSettings>;
    setSetting(name: keyof MailSettings, value: unknown): Promise<MailSettings>;
    help(provider: string): Promise<void>;
    onEvent: Listen<MailEvent>;
    onCompose: Listen<null>;
  };
  contactsApi: {
    get(): Promise<ContactsData>;
    onChange: Listen<ContactsData>;
    merge(a: string, b: string): Promise<void>;
    keepSeparate(a: string, b: string): Promise<void>;
    unmerge(ids: string[]): Promise<void>;
    openFolder(): Promise<string>;
  };
  sms: {
    get(): Promise<SmsData | null>;
    onChange: Listen<SmsData | null>;
    send(to: string, body: string): Promise<unknown>;
  };
  calls: {
    dial(number: string): Promise<unknown>;
    get(): Promise<CallsData | null>;
    onChange: Listen<CallsData | null>;
  };
  link: {
    get(): Promise<LinkView>;
    rename(name: string): Promise<void>;
    unlink(): Promise<void>;
    onChange: Listen<LinkView>;
  };
  planner: {
    add(item: PlannerItem): Promise<unknown>;
    done(eventId: string, done: boolean): Promise<unknown>;
    remove(eventId: string): Promise<unknown>;
  };
  weather: { get(): Promise<Weather | null>; setCity(city: string): Promise<Weather | null> };
  files: {
    send(): Promise<string | null>;
    openFolder(): Promise<string>;
    onReceived: Listen<{ name: string; size: number }>;
  };
  chat: {
    get(): Promise<ChatView>;
    onChange: Listen<ChatView>;
    createDirect(member: Member): Promise<string>;
    createGroup(name: string, members: Member[]): Promise<string>;
    send(id: string, text: string): Promise<void>;
    load(id: string, visible: number): Promise<void>;
    release(id: string): Promise<void>;
    status(): Promise<ChatStatus>;
    setProfile(phone: string, name: string): Promise<void>;
    approve(phoneId: string, deviceId: string): Promise<void>;
  };
}

interface DocumentEventMap {
  'compose-sms': CustomEvent<{ name: string; phone: string }>;
}
