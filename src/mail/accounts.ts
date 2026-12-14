// Mail accounts on disk. Secrets are encrypted with the desktop keyring and never reach the window.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { KeyRing, MailAccount, MailSecret, Provider, Servers } from '../types';

export class AccountStore {
  private readonly file: string;
  private accounts: MailAccount[];

  constructor(dir: string, private readonly safeStorage: KeyRing) {
    this.file = path.join(dir, 'mail-accounts.json');
    try {
      this.accounts = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      this.accounts = [];
    }
  }

  private encrypt(secret: MailSecret): string {
    const weak = process.platform === 'linux' && this.safeStorage.getSelectedStorageBackend() === 'basic_text';
    if (weak || !this.safeStorage.isEncryptionAvailable()) {
      throw new Error('No system keyring available, so the password cannot be stored safely.');
    }
    return this.safeStorage.encryptString(JSON.stringify(secret)).toString('base64');
  }

  private write(): void {
    fs.writeFileSync(this.file, JSON.stringify(this.accounts), { mode: 0o600 });
  }

  list(): Pick<MailAccount, 'id' | 'email' | 'provider'>[] {
    return this.accounts.map(({ id, email, provider }) => ({ id, email, provider }));
  }

  get(id: string): Omit<MailAccount, 'secret'> & { secret: MailSecret } {
    const account = this.accounts.find((a) => a.id === id);
    if (!account) throw new Error('Account not found.');
    const secret = JSON.parse(this.safeStorage.decryptString(Buffer.from(account.secret, 'base64')));
    return { ...account, secret };
  }

  add({ email, provider, servers, clientId, secret }: { email: string; provider: Provider; servers: Servers; clientId?: string; secret: MailSecret }): string {
    const account: MailAccount = { id: crypto.randomUUID(), email, provider, servers, clientId, secret: this.encrypt(secret) };
    this.accounts.push(account);
    this.write();
    return account.id;
  }

  updateSecret(id: string, secret: MailSecret): void {
    const account = this.accounts.find((a) => a.id === id);
    if (!account) return;
    account.secret = this.encrypt(secret);
    this.write();
  }

  remove(id: string): void {
    this.accounts = this.accounts.filter((a) => a.id !== id);
    this.write();
  }
}
