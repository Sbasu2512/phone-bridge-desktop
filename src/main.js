const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const QRCode = require('qrcode');
const { loadIdentity, rotateToken } = require('./identity');
const { LinkStore } = require('./link');
const { BridgeServer } = require('./server');
const { registerMailIpc } = require('./mail/ipc');
const { registerPhoneIpc } = require('./ipc');
const { attachFiles } = require('./files');
const { openChat } = require('./chat');

const PORT = 8765;
const VIRTUAL = /^(lo|virbr|docker|podman|veth|br-|tun|tap|wg|tailscale)/;
let win;
let server;
let identity;

function lanAddress() {
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    if (VIRTUAL.test(name)) continue;
    const found = addresses.find((a) => a.family === 'IPv4' && !a.internal);
    if (found) return found.address;
  }
  return null;
}

async function pairing() {
  const host = lanAddress();
  if (!host) return null;
  const query = new URLSearchParams({ host, port: PORT, token: server.token, fp: identity.fingerprint });
  const uri = `phonebridge://pair?${query}`;
  return { host, port: PORT, qr: await QRCode.toDataURL(uri, { width: 260, margin: 2 }) };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    minWidth: 820,
    minHeight: 560,
    height: 720,
    title: 'PhoneBridge',
    icon: path.join(__dirname, '..', 'build', 'icons', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(async () => {
  if (!app.requestSingleInstanceLock()) return app.quit();
  try {
    identity = await loadIdentity(app.getPath('userData'));
    server = new BridgeServer(identity);
    await server.listen(PORT);
  } catch (err) {
    dialog.showErrorBox('PhoneBridge could not start', err.message);
    return app.quit();
  }
  const toWindow = (channel) => (data) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, data);
  };
  const link = new LinkStore(app.getPath('userData'));
  const pushLink = () => toWindow('link')(link.view(server.phone !== null));
  server.on('hello', (device) => {
    link.markLinked(device);
    pushLink();
  });
  server.on('state', toWindow('state'));
  server.on('state', pushLink);
  ipcMain.handle('link:get', () => link.view(server.phone !== null));
  ipcMain.handle('link:rename', (_e, name) => {
    link.rename(name);
    pushLink();
  });
  ipcMain.handle('link:unlink', () => {
    server.unlink(rotateToken(app.getPath('userData')));
    link.clear();
    pushLink();
  });
  server.on('calendar', toWindow('calendar'));
  ipcMain.handle('getCalendar', () => server.calendar);
  registerMailIpc();
  registerPhoneIpc(server, toWindow);
  const files = attachFiles(server, identity.token, path.join(app.getPath('downloads'), 'PhoneBridge'));
  server.on('file', toWindow('file'));
  ipcMain.handle('files:send', async () => {
    const { filePaths } = await dialog.showOpenDialog(win, { properties: ['openFile'] });
    if (!filePaths.length) return null;
    await files.send(filePaths[0]);
    return path.basename(filePaths[0]);
  });
  ipcMain.handle('files:folder', async () => {
    await require('node:fs').promises.mkdir(files.folder, { recursive: true });
    return shell.openPath(files.folder);
  });
  let chatError = null;
  const chatView = () => ({ chats: chatError ? [] : chat.list(), error: chatError });
  const chat = openChat(app.getPath('userData'), safeStorage, () => toWindow('chat')(chatView()));
  chat.ready.catch((err) => {
    chatError = err.message;
    toWindow('chat')(chatView());
  });
  ipcMain.handle('chat:get', async () => {
    await chat.ready.catch(() => {});
    return chatView();
  });
  ipcMain.handle('chat:direct', (_e, member) => chat.createDirect(member));
  ipcMain.handle('chat:group', (_e, name, members) => chat.createGroup(name, members));
  ipcMain.handle('chat:send', (_e, id, text) => chat.send(String(id), text));
  ipcMain.handle('getState', () => server.state());
  ipcMain.handle('getPairing', pairing);
  ipcMain.on('dismiss', (_e, key) => server.dismiss(String(key)));
  ipcMain.on('dismissAll', () => server.dismissAll());
  createWindow();
});

app.on('second-instance', () => win?.focus());
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => server?.close());
