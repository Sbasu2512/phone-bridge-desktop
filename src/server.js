// Secure WebSocket server. No Electron imports, so it can be tested with plain Node.
const https = require('node:https');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { WebSocketServer, WebSocket } = require('ws');
const { mergeEvents } = require('./calendar');

function sameSecret(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

class BridgeServer extends EventEmitter {
  constructor({ key, cert, token }) {
    super();
    this.token = token; // replaced when the phone is unlinked
    this.phone = null;
    this.device = null;
    this.items = new Map();
    this.calendar = null;
    this.messages = null;
    this.calls = null;
    this.pending = new Map(); // requestId -> settle function
    this.https = https.createServer({ key, cert });
    this.wss = new WebSocketServer({
      server: this.https,
      maxPayload: 8 * 1024 * 1024,
      verifyClient: ({ req }) => sameSecret(req.headers.authorization || '', `Bearer ${this.token}`),
    });
    this.wss.on('connection', (socket) => this.accept(socket));
  }

  listen(port) {
    return new Promise((resolve, reject) => {
      this.https.once('error', reject);
      this.wss.once('error', () => {}); // ws re-emits the HTTPS server's errors
      this.https.listen(port, '0.0.0.0', () => resolve(this.https.address().port));
    });
  }

  accept(socket) {
    this.phone?.terminate(); // one phone at a time; the newest wins
    this.reset();
    this.phone = socket;
    socket.on('message', (raw) => {
      if (socket !== this.phone) return;
      try {
        this.handle(JSON.parse(raw.toString()));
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

  handle(msg) {
    if (msg.type === 'hello') {
      this.device = String(msg.device).slice(0, 80);
      this.emit('hello', this.device);
    }
    else if (msg.type === 'snapshot') this.items = new Map(msg.items.map((i) => [i.key, i]));
    else if (msg.type === 'posted') this.items.set(msg.item.key, msg.item);
    else if (msg.type === 'removed') this.items.delete(msg.key);
    else if (msg.type === 'calendar') return this.setCalendar(msg);
    else if (msg.type === 'contacts') return this.emit('contacts', msg);
    else if (msg.type === 'messages') return this.setMessages(msg);
    else if (msg.type === 'calls') return this.setCalls(msg);
    else if (msg.type === 'result') return this.pending.get(msg.requestId)?.(msg.ok ? null : String(msg.error));
    else return;
    this.changed();
  }

  setCalendar(msg) {
    this.calendar = msg && {
      permission: msg.permission === true,
      canWrite: msg.canWrite === true,
      calendars: msg.calendars ?? [],
      events: mergeEvents(msg.events ?? []),
    };
    this.emit('calendar', this.calendar);
  }

  setMessages(msg) {
    this.messages = msg && {
      permission: msg.permission === true,
      canSend: msg.canSend === true,
      sendProblem: typeof msg.sendProblem === 'string' ? msg.sendProblem : null,
      messages: msg.messages ?? [],
    };
    this.emit('messages', this.messages);
  }

  setCalls(msg) {
    this.calls = msg && {
      permission: msg.permission === true,
      calls: Array.isArray(msg.calls) ? msg.calls : [],
    };
    this.emit('calls', this.calls);
  }

  // Tells the phone to forget this PC, then disconnects it and rejects its old token.
  unlink(newToken) {
    this.send({ type: 'unlink' });
    this.token = newToken;
    const phone = this.phone;
    setTimeout(() => phone?.terminate(), 300); // lets the message leave first
  }

  reset() {
    for (const settle of this.pending.values()) settle('Phone disconnected. Check the phone before retrying.');
    this.setCalendar(null);
    this.setMessages(null);
    this.setCalls(null);
  }

  // A command that the phone must confirm.
  request(msg, timeoutMs = 30_000) {
    if (this.phone?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Phone is not connected.'));
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const settle = (error) => {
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

  state() {
    return {
      connected: this.phone !== null,
      device: this.device,
      items: [...this.items.values()].sort((a, b) => b.time - a.time),
    };
  }

  changed() {
    this.emit('state', this.state());
  }

  // The item leaves the list only when the phone confirms with "removed".
  send(msg) {
    if (this.phone?.readyState === WebSocket.OPEN) this.phone.send(JSON.stringify(msg));
  }

  dismiss(key) {
    this.send({ type: 'dismiss', key });
  }

  dismissAll() {
    this.send({ type: 'dismissAll' });
  }

  close() {
    this.phone?.terminate();
    this.wss.close();
    this.https.close();
  }
}

module.exports = { BridgeServer };
