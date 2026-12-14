// Window requests for calendar planner, contacts, messages and weather.
import fs from 'node:fs';
import path from 'node:path';
import { app, ipcMain, shell } from 'electron';
import { ContactStore } from './contacts';
import { buildThreads, isNumber } from './messages';
import { buildCalls } from './calls';
import { Weather } from './weather';
import type { BridgeServer } from './server';
import type { SmsMessage } from './types';

type PlannerItem = { calendarId: unknown; kind: unknown; title: unknown; begin: unknown; allDay: unknown };

export function registerPhoneIpc(server: BridgeServer, toWindow: (channel: string) => (data: unknown) => void): void {
  const contacts = new ContactStore(path.join(app.getPath('documents'), 'PhoneBridge'));
  const weather = new Weather(path.join(app.getPath('userData'), 'weather.json'));

  const sentFile = path.join(app.getPath('userData'), 'sent-sms.json');
  let sent: SmsMessage[] = [];
  try {
    sent = JSON.parse(fs.readFileSync(sentFile, 'utf8'));
  } catch {
    // none yet
  }

  const threads = () =>
    server.messages && {
      permission: server.messages.permission,
      canSend: server.messages.canSend,
      sendProblem: server.messages.sendProblem,
      threads: buildThreads(server.messages.messages, contacts.people(), sent),
    };
  const publishContacts = () => {
    toWindow('contacts')(contacts.view());
    toWindow('messages')(threads()); // names may have changed
    toWindow('calls')(callLog());
  };
  const callLog = () =>
    server.calls && { permission: server.calls.permission, calls: buildCalls(server.calls.calls, contacts.people()) };
  server.on('calls', () => toWindow('calls')(callLog()));
  ipcMain.handle('calls:get', callLog);
  server.on('messages', () => toWindow('messages')(threads()));
  server.on('contacts', (msg) => {
    try {
      contacts.update(msg);
      publishContacts();
    } catch (err) {
      console.error('Could not save contacts:', (err as Error).message);
    }
  });

  ipcMain.handle('contacts:get', () => contacts.view());
  const decide = <A extends unknown[]>(channel: string, action: (...args: A) => void) =>
    ipcMain.handle(channel, (_e, ...args: A) => {
      action(...args);
      publishContacts();
    });
  decide('contacts:merge', (a: unknown, b: unknown) => contacts.merge(String(a), String(b)));
  decide('contacts:separate', (a: unknown, b: unknown) => contacts.keepSeparate(String(a), String(b)));
  decide('contacts:unmerge', (ids: unknown[]) => contacts.unmerge(ids.map(String)));
  ipcMain.handle('contacts:folder', () => shell.openPath(contacts.folder));

  ipcMain.handle('messages:get', threads);
  ipcMain.handle('messages:send', (_e, to: unknown, body: unknown) => {
    const address = String(to).trim();
    const text = String(body);
    if (!isNumber(address)) throw new Error('Enter a phone number.');
    if (!text.trim() || text.length > 1600) throw new Error('Message must be 1 to 1600 characters.');
    return server.request({ type: 'sms.send', to: address, body: text }).then((result) => {
      sent = [...sent, { id: `pc-${Date.now()}`, address, body: text, time: Date.now(), outgoing: true, status: 'ok' }].slice(-500);
      fs.writeFile(sentFile, JSON.stringify(sent), { mode: 0o600 }, () => {});
      toWindow('messages')(threads());
      return result;
    });
  });

  ipcMain.handle('calls:dial', (_e, to: unknown) => {
    const number = String(to).trim();
    if (!isNumber(number)) throw new Error('Enter a phone number.');
    return server.request({ type: 'call.dial', number });
  });

  ipcMain.handle('planner:add', (_e, item: PlannerItem) =>
    server.request({
      type: 'planner.add',
      calendarId: String(item.calendarId),
      kind: item.kind === 'reminder' ? 'reminder' : 'task',
      title: String(item.title).trim(),
      begin: Number(item.begin),
      allDay: item.allDay === true,
    }));
  ipcMain.handle('planner:done', (_e, eventId: unknown, done: unknown) =>
    server.request({ type: 'planner.done', eventId: String(eventId), done: done === true }));
  ipcMain.handle('planner:delete', (_e, eventId: unknown) =>
    server.request({ type: 'planner.delete', eventId: String(eventId) }));

  ipcMain.handle('weather:get', () => weather.forecast());
  ipcMain.handle('weather:setCity', async (_e, city: unknown) => {
    await weather.setCity(String(city).trim());
    return weather.forecast();
  });
}
