// A JSON file that is encrypted on disk. The key is random and kept by the system keyring, so the mail that is
// cached for offline use is unreadable to anything that only copies the files.
import fs from 'node:fs';
import path from 'node:path';
import nacl from 'tweetnacl';
import util from 'tweetnacl-util';
import type { KeyRing } from '../types';

export function loadCacheKey(dir: string, keyRing: KeyRing): Uint8Array {
  const file = path.join(dir, 'mail-cache.key');
  const weak = process.platform === 'linux' && keyRing.getSelectedStorageBackend() === 'basic_text';
  if (weak || !keyRing.isEncryptionAvailable()) throw new Error('No system keyring available, so mail cannot be stored safely.');
  try {
    return util.decodeBase64(keyRing.decryptString(Buffer.from(fs.readFileSync(file, 'utf8'), 'base64')));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    const key = nacl.randomBytes(32);
    fs.writeFileSync(file, keyRing.encryptString(util.encodeBase64(key)).toString('base64'), { mode: 0o600 });
    return key;
  }
}

export class SecureFile<T> {
  private timer: NodeJS.Timeout | null = null;
  private latest: T | null = null;

  constructor(private readonly file: string, private readonly key: Uint8Array) {}

  read(): T | null {
    try {
      const [n, c] = fs.readFileSync(this.file, 'utf8').split('.');
      const plain = nacl.secretbox.open(util.decodeBase64(c), util.decodeBase64(n), this.key);
      return plain ? (JSON.parse(util.encodeUTF8(plain)) as T) : null;
    } catch {
      return null; // missing or damaged: the cache is rebuilt from the server
    }
  }

  /** Saves soon (several changes in a row become one write). */
  write(data: T): void {
    this.latest = data;
    this.timer ??= setTimeout(() => this.flush(), 400);
    this.timer.unref?.();
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.latest === null) return;
    const nonce = nacl.randomBytes(24);
    const box = nacl.secretbox(util.decodeUTF8(JSON.stringify(this.latest)), nonce, this.key);
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${util.encodeBase64(nonce)}.${util.encodeBase64(box)}`, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.latest = null;
  }

  remove(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.latest = null;
    fs.rmSync(this.file, { force: true });
  }
}
