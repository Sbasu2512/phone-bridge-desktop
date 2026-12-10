// Desktop storage for the shared chat core: one encrypted file per record, key wrapped by the keyring.
const fs = require('node:fs/promises');
const path = require('node:path');
const nacl = require('tweetnacl');
const util = require('tweetnacl-util');
const { createChat } = require('./chat-core');

async function writeAtomic(file, text) {
  await fs.writeFile(`${file}.tmp`, text, { mode: 0o600 });
  await fs.rename(`${file}.tmp`, file);
}

const missing = (fallback) => (err) => {
  if (err.code === 'ENOENT') return fallback;
  throw err;
};

function openChat(dir, safeStorage, onChange) {
  const records = path.join(dir, 'chat');
  const keyFile = path.join(dir, 'chat.key');
  const fileFor = (name) => path.join(records, Buffer.from(name).toString('base64url'));

  const keyring = () => {
    const weak = process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text';
    if (weak || !safeStorage.isEncryptionAvailable()) {
      throw new Error('No system keyring available, so chat history cannot be protected.');
    }
    return safeStorage;
  };

  return createChat({
    nacl,
    util,
    onChange,
    store: {
      get: (name) => fs.readFile(fileFor(name), 'utf8'),
      async set(name, value) {
        await fs.mkdir(records, { recursive: true });
        await writeAtomic(fileFor(name), value);
      },
      async keys() {
        const files = await fs.readdir(records).catch(missing([]));
        return files.filter((f) => !f.endsWith('.tmp')).map((f) => Buffer.from(f, 'base64url').toString());
      },
    },
    secrets: {
      async get() {
        const wrapped = await fs.readFile(keyFile).catch(missing(null));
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

module.exports = { openChat };
