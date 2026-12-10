// Mail accounts on disk. Secrets are encrypted with the desktop keyring and never reach the window.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class AccountStore {
  constructor(dir, safeStorage) {
    this.file = path.join(dir, 'mail-accounts.json');
    this.safeStorage = safeStorage;
    try {
      this.accounts = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      this.accounts = [];
    }
  }

  encrypt(secret) {
    const weak = process.platform === 'linux' && this.safeStorage.getSelectedStorageBackend() === 'basic_text';
    if (weak || !this.safeStorage.isEncryptionAvailable()) {
      throw new Error('No system keyring available, so the password cannot be stored safely.');
    }
    return this.safeStorage.encryptString(JSON.stringify(secret)).toString('base64');
  }

  write() {
    fs.writeFileSync(this.file, JSON.stringify(this.accounts), { mode: 0o600 });
  }

  list() {
    return this.accounts.map(({ id, email, provider }) => ({ id, email, provider }));
  }

  get(id) {
    const account = this.accounts.find((a) => a.id === id);
    if (!account) throw new Error('Account not found.');
    const secret = JSON.parse(this.safeStorage.decryptString(Buffer.from(account.secret, 'base64')));
    return { ...account, secret };
  }

  add({ email, provider, servers, clientId, secret }) {
    const account = { id: crypto.randomUUID(), email, provider, servers, clientId, secret: this.encrypt(secret) };
    this.accounts.push(account);
    this.write();
    return account.id;
  }

  updateSecret(id, secret) {
    const account = this.accounts.find((a) => a.id === id);
    if (!account) return;
    account.secret = this.encrypt(secret);
    this.write();
  }

  remove(id) {
    this.accounts = this.accounts.filter((a) => a.id !== id);
    this.write();
  }
}

module.exports = { AccountStore };
