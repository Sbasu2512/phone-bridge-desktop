// Window requests for calendar planner, contacts, messages and weather.
const fs = require('node:fs');
const path = require('node:path');
const { app, ipcMain, shell } = require('electron');
const { ContactStore } = require('./contacts');
const { buildThreads, isNumber } = require('./messages');
const { buildCalls } = require('./calls');
const { Weather } = require('./weather');

function registerPhoneIpc(server, toWindow) {
  const contacts = new ContactStore(path.join(app.getPath('documents'), 'PhoneBridge'));
  const weather = new Weather(path.join(app.getPath('userData'), 'weather.json'));

  const sentFile = path.join(app.getPath('userData'), 'sent-sms.json');
  let sent = [];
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
      console.error('Could not save contacts:', err.message);
    }
  });

  ipcMain.handle('contacts:get', () => contacts.view());
  const decide = (channel, action) =>
    ipcMain.handle(channel, (_e, ...args) => {
      action(...args);
      publishContacts();
    });
  decide('contacts:merge', (a, b) => contacts.merge(String(a), String(b)));
  decide('contacts:separate', (a, b) => contacts.keepSeparate(String(a), String(b)));
  decide('contacts:unmerge', (ids) => contacts.unmerge(ids.map(String)));
  ipcMain.handle('contacts:folder', () => shell.openPath(contacts.folder));

  ipcMain.handle('messages:get', threads);
  ipcMain.handle('messages:send', (_e, to, body) => {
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

  ipcMain.handle('calls:dial', (_e, to) => {
    const number = String(to).trim();
    if (!isNumber(number)) throw new Error('Enter a phone number.');
    return server.request({ type: 'call.dial', number });
  });

  ipcMain.handle('planner:add', (_e, item) =>
    server.request({
      type: 'planner.add',
      calendarId: String(item.calendarId),
      kind: item.kind === 'reminder' ? 'reminder' : 'task',
      title: String(item.title).trim(),
      begin: Number(item.begin),
      allDay: item.allDay === true,
    }));
  ipcMain.handle('planner:done', (_e, eventId, done) =>
    server.request({ type: 'planner.done', eventId: String(eventId), done: done === true }));
  ipcMain.handle('planner:delete', (_e, eventId) =>
    server.request({ type: 'planner.delete', eventId: String(eventId) }));

  ipcMain.handle('weather:get', () => weather.forecast());
  ipcMain.handle('weather:setCity', async (_e, city) => {
    await weather.setCity(String(city).trim());
    return weather.forecast();
  });
}

module.exports = { registerPhoneIpc };
