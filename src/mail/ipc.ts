// Everything the window may ask about mail.
import path from 'node:path';
import fs from 'node:fs';
import { ipcMain, shell, safeStorage, app } from 'electron';
import { AccountStore } from './accounts';
import { HELP_PAGES, detectProvider, serversFor } from './providers';
import type { ServerForm } from './providers';
import * as microsoft from './microsoftAuth';
import { ImapRemote, verify } from './mailService';
import { MailManager } from './manager';
import { MailCache } from './cache';
import { SecureFile, loadCacheKey } from './secureFile';
import type { CacheData } from './cache';
import { SettingsStore } from './settings';
import type { MailAuth, MailConfig, MailEvent, MailSecret, MailSettings, Provider } from '../types';

type AddForm = ServerForm & { password?: string; clientId?: string };
type SendForm = { to: unknown; subject: unknown; text: unknown; inReplyTo?: unknown };

export type MailControl = { manager: MailManager; settings: SettingsStore };

export function registerMailIpc(emit: (event: MailEvent) => void, onSettings: (s: MailSettings) => void): MailControl {
  const dir = app.getPath('userData');
  const store = new AccountStore(dir, safeStorage);
  const settings = new SettingsStore(dir);
  let key: Uint8Array | null = null;
  const cacheDir = path.join(dir, 'mail-cache');
  fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  const cacheFile = (id: string) => path.join(cacheDir, `${id}.bin`);

  async function config(id: string): Promise<MailConfig> {
    const account = store.get(id);
    const { email, servers, secret } = account;
    if (account.provider !== 'microsoft') return { email, servers, auth: { user: email, pass: secret.password } };
    if (!account.clientId) throw new Error('This Microsoft account has no app (client) ID saved.');
    const tokens = await microsoft.refresh(account.clientId, secret.refreshToken ?? '');
    store.updateSecret(id, { refreshToken: tokens.refreshToken });
    return { email, servers, auth: { user: email, accessToken: tokens.accessToken } };
  }

  const manager = new MailManager({
    accounts: () => store.list(),
    makeRemote: (id) => new ImapRemote(() => config(id)),
    openCache: (id) => {
      key ??= loadCacheKey(dir, safeStorage);
      return new MailCache(new SecureFile<CacheData>(cacheFile(id), key));
    },
    removeCache: (id) => fs.rmSync(cacheFile(id), { force: true }),
    settings: () => settings.get(),
    emit,
  });

  ipcMain.handle('mail:help', (_e, provider: string) => HELP_PAGES[provider] && shell.openExternal(HELP_PAGES[provider]));
  ipcMain.handle('mail:detect', (_e, email: string) => detectProvider(String(email)));
  ipcMain.handle('mail:accounts', () => store.list().map((a) => ({ ...a, unread: manager.list(a.id, 'is:unread', 1).total })));
  ipcMain.handle('mail:add', async (_e, form: AddForm) => {
    const email = String(form.email).trim();
    const provider = String(form.provider) as Provider;
    const servers = serversFor({ ...form, provider, email });
    let auth: MailAuth;
    let secret: MailSecret;
    let clientId: string | undefined;
    if (provider === 'microsoft') {
      clientId = String(form.clientId ?? '').trim();
      if (!clientId) throw new Error('Enter your Microsoft application (client) ID.');
      const tokens = await microsoft.signIn(clientId, email, (url) => shell.openExternal(url));
      secret = { refreshToken: tokens.refreshToken };
      auth = { user: email, accessToken: tokens.accessToken };
    } else {
      // App passwords are often shown in groups of four.
      const raw = String(form.password ?? '');
      const password = provider === 'other' ? raw : raw.replace(/\s/g, '');
      secret = { password };
      auth = { user: email, pass: password };
    }
    await verify({ servers, auth });
    const id = store.add({ email, provider, servers, clientId, secret });
    manager.watch(id);
    return id;
  });
  ipcMain.handle('mail:remove', async (_e, id: string) => {
    await manager.forget(id);
    store.remove(id);
    emit({ type: 'unread', total: manager.unreadTotal() });
  });

  ipcMain.handle('mail:list', (_e, id: string, query: unknown, limit: unknown) => manager.list(id, String(query ?? ''), Number(limit) || 100));
  ipcMain.handle('mail:read', (_e, id: string, uid: unknown, dark: unknown, images: unknown) => manager.read(id, Number(uid), !!dark, !!images));
  ipcMain.handle('mail:render', (_e, id: string, uid: unknown, dark: unknown, images: unknown) => manager.render(id, Number(uid), !!dark, !!images));
  ipcMain.handle('mail:seen', (_e, id: string, uid: unknown, seen: unknown) => manager.setSeen(id, Number(uid), !!seen));
  ipcMain.handle('mail:flag', (_e, id: string, uid: unknown, flagged: unknown) => manager.setFlagged(id, Number(uid), !!flagged));
  ipcMain.handle('mail:delete', (_e, id: string, uid: unknown) => manager.remove(id, Number(uid)));
  ipcMain.handle('mail:sync', (_e, id: string) => manager.sync(id));
  ipcMain.handle('mail:searchServer', (_e, id: string, text: unknown) => manager.searchServer(id, String(text)));
  ipcMain.handle('mail:send', (_e, id: string, m: SendForm) =>
    manager.send(id, {
      to: String(m.to),
      subject: String(m.subject),
      text: String(m.text),
      inReplyTo: m.inReplyTo ? String(m.inReplyTo) : undefined,
    }));

  ipcMain.handle('mail:settings', () => settings.get());
  ipcMain.handle('mail:setSetting', (_e, name: string, value: unknown) => {
    const next = settings.set(name as keyof MailSettings, value as never);
    onSettings(next);
    return next;
  });
  ipcMain.handle('mail:settingsExport', () => settings.export());
  ipcMain.handle('mail:settingsImport', (_e, remote: unknown) => {
    const next = settings.import(remote as never);
    onSettings(next);
    return next;
  });
  return { manager, settings };
}
