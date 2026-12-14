// File transfer over the same HTTPS server and token as the live connection.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { BridgeServer } from './server';
import type { StoredFile } from './types';

const MAX_SIZE = 4 * 1024 ** 3;

// The phone's file name is untrusted: no folders, control characters or hidden files.
export function safeName(raw: string): string {
  const base = (String(raw).split(/[/\\]/).pop() ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '');
  const ext = path.extname(base).slice(0, 16);
  const stem = [...base.slice(0, base.length - path.extname(base).length)].slice(0, 60).join('');
  return `${stem || 'file'}${ext}`;
}

// 'wx' never overwrites: an existing name gets a number instead.
async function createUnique(folder: string, name: string) {
  const { name: stem, ext } = path.parse(name);
  for (let i = 0; ; i++) {
    const file = path.join(folder, i ? `${stem} (${i})${ext}` : name);
    try {
      return { file, handle: await fs.promises.open(file, 'wx', 0o600) };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

async function receive(req: IncomingMessage, folder: string): Promise<StoredFile> {
  const header = req.headers['x-file-name'];
  const name = safeName(decodeURIComponent((Array.isArray(header) ? header[0] : header) || 'file'));
  await fs.promises.mkdir(folder, { recursive: true });
  const { file, handle } = await createUnique(folder, name);
  let size = 0;
  const limit = new Transform({
    transform(chunk, _encoding, done) {
      size += chunk.length;
      done(size > MAX_SIZE ? new Error('File is too large.') : null, chunk);
    },
  });
  try {
    await pipeline(req, limit, handle.createWriteStream());
  } catch (err) {
    await fs.promises.rm(file, { force: true });
    throw err;
  }
  return { name: path.basename(file), size };
}

// `server` is a BridgeServer. Emits "file" on it for each file received from the phone.
export function attachFiles(server: BridgeServer, token: string, folder: string) {
  const offered = new Map<string, string>(); // id -> path, only while a transfer is running
  const expected = Buffer.from(`Bearer ${token}`);
  const authorised = (req: IncomingMessage) => {
    const given = Buffer.from(req.headers.authorization || '');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  };

  server.https.requestTimeout = 2 * 60 * 60_000; // large uploads take longer than the default
  server.https.on('request', async (req, res) => {
    const reply = (status: number) => void res.writeHead(status).end();
    try {
      if (!authorised(req)) return reply(401);
      if (req.method === 'POST' && req.url === '/files') {
        server.emit('file', await receive(req, folder));
        return reply(204);
      }
      const file = req.method === 'GET' ? offered.get((req.url ?? '').replace(/^\/files\//, '')) : undefined;
      if (!file) return reply(404);
      const { size } = await fs.promises.stat(file);
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': size });
      await pipeline(fs.createReadStream(file), res);
    } catch (err) {
      console.error('File transfer failed:', (err as Error).message);
      if (res.headersSent) res.destroy();
      else reply(500);
    }
  });

  return {
    folder,
    // Resolves once the phone confirms it has saved the file.
    async send(file: string): Promise<void> {
      const stat = await fs.promises.stat(file);
      if (!stat.isFile() || stat.size > MAX_SIZE) throw new Error('Choose a file of up to 4 GB.');
      const id = crypto.randomUUID();
      offered.set(id, file);
      try {
        await server.request({ type: 'file.offer', id, name: path.basename(file), size: stat.size }, 30 * 60_000);
      } finally {
        offered.delete(id);
      }
    },
  };
}
