// Everything the window may ask about mail.
const { ipcMain, shell, safeStorage, app } = require('electron');
const { AccountStore } = require('./accounts');
const { serversFor } = require('./providers');
const microsoft = require('./microsoftAuth');
const mail = require('./mailService');

function registerMailIpc() {
  const store = new AccountStore(app.getPath('userData'), safeStorage);

  async function config(id) {
    const account = store.get(id);
    const { email, servers, secret } = account;
    if (account.provider !== 'microsoft') return { email, servers, auth: { user: email, pass: secret.password } };
    const tokens = await microsoft.refresh(account.clientId, secret.refreshToken);
    store.updateSecret(id, { refreshToken: tokens.refreshToken });
    return { email, servers, auth: { user: email, accessToken: tokens.accessToken } };
  }

  const HELP = {
    gmail: 'https://myaccount.google.com/apppasswords',
    yahoo: 'https://login.yahoo.com/account/security',
    microsoft: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
  };
  ipcMain.handle('mail:help', (_e, provider) => HELP[provider] && shell.openExternal(HELP[provider]));
  ipcMain.handle('mail:accounts', () => store.list());
  ipcMain.handle('mail:add', async (_e, form) => {
    const email = String(form.email).trim();
    const provider = String(form.provider);
    const servers = serversFor({ ...form, provider, email });
    let auth;
    let secret;
    let clientId;
    if (provider === 'microsoft') {
      clientId = String(form.clientId).trim();
      if (!clientId) throw new Error('Enter your Microsoft application (client) ID.');
      const tokens = await microsoft.signIn(clientId, email, (url) => shell.openExternal(url));
      secret = { refreshToken: tokens.refreshToken };
      auth = { user: email, accessToken: tokens.accessToken };
    } else {
      // App passwords are often shown in groups of four.
      const password = provider === 'other' ? String(form.password) : String(form.password).replace(/\s/g, '');
      secret = { password };
      auth = { user: email, pass: password };
    }
    await mail.verify({ servers, auth });
    return store.add({ email, provider, servers, clientId, secret });
  });
  ipcMain.handle('mail:remove', (_e, id) => store.remove(id));
  ipcMain.handle('mail:list', async (_e, id) => mail.listInbox(await config(id)));
  ipcMain.handle('mail:read', async (_e, id, uid) => mail.readMessage(await config(id), Number(uid)));
  ipcMain.handle('mail:send', async (_e, id, m) =>
    mail.send(await config(id), {
      to: String(m.to),
      subject: String(m.subject),
      text: String(m.text),
      inReplyTo: m.inReplyTo ? String(m.inReplyTo) : undefined,
    }));
}

module.exports = { registerMailIpc };
