// Desktop storage for the shared chat core: one encrypted file per record, key wrapped by the keyring.
import fs from 'node:fs/promises';
import path from 'node:path';
import nacl from 'tweetnacl';
import util from 'tweetnacl-util';
import { createChat } from '../shared/chat-core';
import type { IncomingFile, Transport } from '../shared/types';
import { makeTransport } from './crypto';
import type { KeyRing } from './types';

async function writeAtomic(file: string, data: string | Uint8Array) {
  await fs.writeFile(`${file}.tmp`, data, { mode: 0o600 });
  await fs.rename(`${file}.tmp`, file);
}

const missing =
  <T>(fallback: T) =>
  (err: NodeJS.ErrnoException): T => {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  };

export function openChat(dir: string, safeStorage: KeyRing, onChange: () => void, transport: Transport = makeTransport(), options: { onFile?: (file: IncomingFile) => Promise<void> } = {}) {
  const records = path.join(dir, 'chat');
  const keyFile = path.join(dir, 'chat.key');
  const fileFor = (name: string) => path.join(records, Buffer.from(name).toString('base64url'));

  const keyring = (): KeyRing => {
    const weak = process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text';
    if (weak || !safeStorage.isEncryptionAvailable()) {
      throw new Error('No system keyring available, so chat history cannot be protected.');
    }
    return safeStorage;
  };

  return createChat({
    nacl,
    util,
    transport,
    onChange,
    onFile: options.onFile,
    store: {
      get: (name) => fs.readFile(fileFor(name), 'utf8'),
      async set(name, value) {
        await fs.mkdir(records, { recursive: true });
        await writeAtomic(fileFor(name), value);
      },
      async keys() {
        const files = await fs.readdir(records).catch(missing<string[]>([]));
        return files.filter((f) => !f.endsWith('.tmp')).map((f) => Buffer.from(f, 'base64url').toString());
      },
    },
    secrets: {
      async get() {
        const wrapped = await fs.readFile(keyFile).catch(missing<Buffer | null>(null));
        return wrapped && keyring().decryptString(wrapped);
      },
      async set(value) {
        const wrapped = keyring().encryptString(value);
        await fs.mkdir(dir, { recursive: true });
        await writeAtomic(keyFile, wrapped);
      },
    },
  });
}
