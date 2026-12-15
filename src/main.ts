import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Notification } from 'electron';
import QRCode from 'qrcode';
import { loadIdentity, rotateToken } from './identity';
import { LinkStore } from './link';
import { BridgeServer } from './server';
import { registerMailIpc } from './mail/ipc';
import { createTray } from './tray';
import { setAutostart } from './autostart';
import type { MailEvent, MailSettings } from './types';
import { registerPhoneIpc } from './ipc';
import { attachFiles } from './files';
import { openChat } from './chat';
import { makeAccount, makeTransport } from './crypto';
import { linkChatAccount } from './linking';
import type { FullIdentity } from './types';

const PORT = 8765;
const VIRTUAL = /^(lo|virbr|docker|podman|veth|br-|tun|tap|wg|tailscale)/;
let win: BrowserWindow | undefined;
let server: BridgeServer;
let identity: FullIdentity;
let quitting = false;
let tray: ReturnType<typeof createTray> = null;
let mailControl: ReturnType<typeof registerMailIpc> | null = null;
let keepRunning = true; // the mail setting "keep running in the tray"
const ICON = path.join(__dirname, '..', '..', 'build', 'icons', 'icon.png');

function lanAddress(): string | null {
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    if (VIRTUAL.test(name)) continue;
    const found = (addresses ?? []).find((a) => a.family === 'IPv4' && !a.internal);
    if (found) return found.address;
  }
  return null;
}

async function pairing(): Promise<{ host: string; port: number; qr: string } | null> {
  const host = lanAddress();
  if (!host) return null;
  const query = new URLSearchParams({ host, port: String(PORT), token: server.token, fp: identity.fingerprint });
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
    icon: ICON,
    show: !process.argv.includes('--hidden'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'index.html'));
  // Links in emails open in the normal browser, and only web and mail links.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('close', (event) => {
    if (!quitting && keepRunning && tray) {
      event.preventDefault();
      win?.hide();
    }
  });
}

function showWindow(): void {
  if (!win || win.isDestroyed()) createWindow();
  win?.show();
  win?.focus();
}

app.whenReady().then(async () => {
  if (!app.requestSingleInstanceLock()) return app.quit();
  try {
    identity = await loadIdentity(app.getPath('userData'));
    server = new BridgeServer(identity);
    await server.listen(PORT);
  } catch (err) {
    dialog.showErrorBox('PhoneBridge could not start', (err as Error).message);
    return app.quit();
  }
  const toWindow = (channel: string) => (data: unknown) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, data);
  };
  const link = new LinkStore(app.getPath('userData'));
  const pushLink = () => toWindow('link')(link.view(server.phone !== null));
  server.on('hello', (device: string) => {
    link.markLinked(device);
    pushLink();
  });
  server.on('state', toWindow('state'));
  server.on('state', pushLink);
  ipcMain.handle('link:get', () => link.view(server.phone !== null));
  ipcMain.handle('link:rename', (_e, name: string) => {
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
  const applySettings = (s: MailSettings): void => {
    keepRunning = s.runInBackground;
    setAutostart(s.startAtLogin);
  };
  const mail = registerMailIpc((event: MailEvent) => {
    toWindow('mail:event')(event);
    if (event.type === 'unread') tray?.setUnread(event.total);
    if (event.type === 'new' && mail.settings.get().notifications && Notification.isSupported()) {
      const [first] = event.messages;
      const n = new Notification({
        title: event.messages.length > 1 ? `${event.messages.length} new emails` : first.from || 'New email',
        body: event.messages.length > 1 ? event.messages.map((m) => m.subject).slice(0, 3).join('\n') : first.subject,
        silent: false,
      });
      n.on('click', showWindow);
      n.show();
    }
  }, applySettings);
  mailControl = mail;
  applySettings(mail.settings.get());
  tray = createTray(ICON, {
    open: showWindow,
    compose: () => { showWindow(); toWindow('mail:compose')(null); },
    check: () => void mail.manager.checkAll(),
    quit: () => app.quit(),
  });
  mail.manager.start();
  registerPhoneIpc(server, toWindow);
  const files = attachFiles(server, identity.token, path.join(app.getPath('downloads'), 'PhoneBridge'));
  server.on('file', toWindow('file'));
  ipcMain.handle('files:send', async () => {
    const options: Electron.OpenDialogOptions = { properties: ['openFile'] };
    const { filePaths } = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (!filePaths.length) return null;
    await files.send(filePaths[0]);
    return path.basename(filePaths[0]);
  });
  ipcMain.handle('files:folder', async () => {
    await fs.promises.mkdir(files.folder, { recursive: true });
    return shell.openPath(files.folder);
  });
  let chatError: string | null = null;
  const chatView = () => ({ chats: chatError ? [] : chat.list(), error: chatError, status: chatError ? null : chat.status() });
  const account = makeAccount();
  const chat = openChat(app.getPath('userData'), safeStorage, () => toWindow('chat')(chatView()), makeTransport({ account }));
  chat.ready.catch((err: unknown) => {
    chatError = (err as Error).message;
    toWindow('chat')(chatView());
  });
  ipcMain.handle('chat:get', async () => {
    await chat.ready.catch(() => {});
    return chatView();
  });
  ipcMain.handle('chat:direct', (_e, member: { name: string; username: string }) => chat.createDirect(member));
  ipcMain.handle('chat:group', (_e, name: string, members: { name: string; username: string }[]) => chat.createGroup(name, members));
  ipcMain.handle('chat:send', (_e, id: unknown, text: string) => chat.send(String(id), text));
  ipcMain.handle('chat:load', (_e, id: unknown, visible: unknown) => chat.load(String(id), Math.min(500, Number(visible) || 30)));
  ipcMain.handle('chat:release', (_e, id: unknown) => chat.release(String(id)));
  ipcMain.handle('chat:status', () => chat.status());
  ipcMain.handle('chat:link', async () => {
    await chat.ready;
    await account.load(chat.vault);
    return linkChatAccount({ phone: server, account, deviceName: os.hostname() || 'This PC' });
  });
  ipcMain.handle('chat:approve', (_e, username: unknown, deviceId: unknown) => chat.approve(String(username), String(deviceId)));
  ipcMain.handle('getState', () => server.state());
  ipcMain.handle('getPairing', pairing);
  ipcMain.on('dismiss', (_e, key: unknown) => server.dismiss(String(key)));
  ipcMain.on('dismissAll', () => server.dismissAll());
  createWindow();
});

app.on('second-instance', showWindow);
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if (quitting || !keepRunning || !tray) app.quit(); });
app.on('will-quit', () => { server?.close(); void mailControl?.manager.stop(); });
