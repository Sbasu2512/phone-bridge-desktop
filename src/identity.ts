// Creates the TLS certificate and pairing token once, then reuses them.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import selfsigned from 'selfsigned';
import type { FullIdentity, Identity } from './types';

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';

export async function loadIdentity(dir: string): Promise<FullIdentity> {
  const file = path.join(dir, 'identity.json');
  let data: Identity;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (!isMissing(err)) throw err;
    const notAfterDate = new Date();
    notAfterDate.setFullYear(notAfterDate.getFullYear() + 5);
    const pems = await selfsigned.generate([{ name: 'commonName', value: 'phonebridge' }], {
      keySize: 2048,
      algorithm: 'sha256',
      notAfterDate,
    });
    data = { key: pems.private, cert: pems.cert, token: crypto.randomBytes(32).toString('hex') };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  }
  const fingerprint = new crypto.X509Certificate(data.cert).fingerprint256.replaceAll(':', '');
  return { ...data, fingerprint };
}

// A new token locks out whichever phone held the old one (used when unlinking).
export function rotateToken(dir: string): string {
  const file = path.join(dir, 'identity.json');
  const data: Identity = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  return data.token;
}
