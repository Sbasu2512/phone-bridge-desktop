// Secure WebSocket server. No Electron imports, so it can be tested with plain Node.
import https from 'node:https';
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { EventEmitter } from 'node:events';
import { WebSocketServer, WebSocket } from 'ws';
import { mergeEvents } from './calendar';
import type {
  BridgeState, CalendarEvent, CalendarState, CallRecord, CallsState, ContactsMessage, Identity, MessagesState, NotificationItem,
  PhoneCalendar, SmsMessage,
} from './types';

/** Anything the phone sends: a type plus fields that are checked where they are used. */
type Inbound = { type: string; [field: string]: unknown };
/** Fields of the calendar / messages / calls payloads, all optional because they are untrusted. */
type CalendarPayload = { permission?: unknown; canWrite?: unknown; calendars?: PhoneCalendar[]; events?: CalendarEvent[] };
type MessagesPayload = { permission?: unknown; canSend?: unknown; sendProblem?: unknown; messages?: SmsMessage[] };
type CallsPayload = { permission?: unknown; calls?: unknown };

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export class BridgeServer extends EventEmitter {
  token: string; // replaced when the phone is unlinked
  phone: WebSocket | null = null;
  device: string | null = null;
  calendar: CalendarState | null = null;
  messages: MessagesState | null = null;
  calls: CallsState | null = null;
  readonly https: https.Server;
  private items = new Map<string, NotificationItem>();
  private pending = new Map<string, (error?: string | null) => void>(); // requestId -> settle function
  private wss: WebSocketServer;

  constructor({ key, cert, token }: Identity) {
    super();
    this.token = token;
    this.https = https.createServer({ key, cert });
    this.wss = new WebSocketServer({
      server: this.https,
      maxPayload: 8 * 1024 * 1024,
      verifyClient: ({ req }: { req: IncomingMessage }) => sameSecret(req.headers.authorization || '', `Bearer ${this.token}`),
    });
    this.wss.on('connection', (socket) => this.accept(socket));
  }

  listen(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      this.https.once('error', reject);
      this.wss.once('error', () => {}); // ws re-emits the HTTPS server's errors
      this.https.listen(port, '0.0.0.0', () => resolve((this.https.address() as AddressInfo).port));
    });
  }

  private accept(socket: WebSocket): void {
    this.phone?.terminate(); // one phone at a time; the newest wins
    this.reset();
    this.phone = socket;
    socket.on('message', (raw) => {
      if (socket !== this.phone) return;
      try {
        this.handle(JSON.parse(raw.toString()) as Inbound);
      } catch {
        // ignore malformed messages
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      if (socket !== this.phone) return;
      this.phone = null;
      this.device = null;
      this.items.clear();
      this.reset();
      this.changed();
    });
    this.changed();
  }

  private handle(msg: Inbound): void {
    if (msg.type === 'hello') {
      this.device = String(msg.device).slice(0, 80);
      this.emit('hello', this.device);
    }
    else if (msg.type === 'snapshot') this.items = new Map((msg.items as NotificationItem[]).map((i): [string, NotificationItem] => [i.key, i]));
    else if (msg.type === 'posted') this.items.set((msg.item as NotificationItem).key, msg.item as NotificationItem);
    else if (msg.type === 'removed') this.items.delete(msg.key as string);
    else if (msg.type === 'calendar') return this.setCalendar(msg as CalendarPayload);
    else if (msg.type === 'contacts') return void this.emit('contacts', msg as unknown as ContactsMessage);
    else if (msg.type === 'messages') return this.setMessages(msg as MessagesPayload);
    else if (msg.type === 'calls') return this.setCalls(msg as CallsPayload);
    else if (msg.type === 'link-approval') return void this.emit('link-approval', msg.approval);
    else if (msg.type === 'link-denied') return void this.emit('link-denied')
    else if (msg.type === 'result') return this.pending.get(msg.requestId as string)?.(msg.ok ? null : String(msg.error));
    else return;
    this.changed();
  }

  private setCalendar(msg: CalendarPayload | null): void {
    this.calendar = msg && {
      permission: msg.permission === true,
      canWrite: msg.canWrite === true,
      calendars: msg.calendars ?? [],
      events: mergeEvents(msg.events ?? []),
    };
    this.emit('calendar', this.calendar);
  }

  private setMessages(msg: MessagesPayload | null): void {
    this.messages = msg && {
      permission: msg.permission === true,
      canSend: msg.canSend === true,
      sendProblem: typeof msg.sendProblem === 'string' ? msg.sendProblem : null,
      messages: msg.messages ?? [],
    };
    this.emit('messages', this.messages);
  }

  private setCalls(msg: CallsPayload | null): void {
    this.calls = msg && {
      permission: msg.permission === true,
      calls: Array.isArray(msg.calls) ? (msg.calls as CallRecord[]) : [],
    };
    this.emit('calls', this.calls);
  }

  // Tells the phone to forget this PC, then disconnects it and rejects its old token.
  unlink(newToken: string): void {
    this.send({ type: 'unlink' });
    this.token = newToken;
    const phone = this.phone;
    setTimeout(() => phone?.terminate(), 300); // lets the message leave first
  }

  private reset(): void {
    for (const settle of this.pending.values()) settle('Phone disconnected. Check the phone before retrying.');
    this.setCalendar(null);
    this.setMessages(null);
    this.setCalls(null);
  }

  // A command that the phone must confirm.
  request(msg: { type: string; [field: string]: unknown }, timeoutMs = 30_000): Promise<void> {
    if (this.phone?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Phone is not connected.'));
    const requestId = crypto.randomUUID();
    return new Promise<void>((resolve, reject) => {
      const settle = (error?: string | null) => {
        clearTimeout(timer);
        this.pending.delete(requestId);
        if (error) reject(new Error(error));
        else resolve();
      };
      const timer = setTimeout(() => settle('No confirmation from the phone. Check it before retrying.'), timeoutMs);
      this.pending.set(requestId, settle);
      this.send({ ...msg, requestId });
    });
  }

  state(): BridgeState {
    return {
      connected: this.phone !== null,
      device: this.device,
      items: [...this.items.values()].sort((a, b) => b.time - a.time),
    };
  }

  private changed(): void {
    this.emit('state', this.state());
  }

  // The item leaves the list only when the phone confirms with "removed".
  send(msg: { type: string; [field: string]: unknown }): void {
    if (this.phone?.readyState === WebSocket.OPEN) this.phone.send(JSON.stringify(msg));
  }

  dismiss(key: string): void {
    this.send({ type: 'dismiss', key });
  }

  dismissAll(): void {
    this.send({ type: 'dismissAll' });
  }

  close(): void {
    this.phone?.terminate();
    this.wss.close();
    this.https.close();
  }
}
