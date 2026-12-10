// File transfer over the same HTTPS server and token as the live connection.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const MAX_SIZE = 4 * 1024 ** 3;

// The phone's file name is untrusted: no folders, control characters or hidden files.
function safeName(raw) {
  const base = String(raw).split(/[/\\]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '');
  const ext = path.extname(base).slice(0, 16);
  const stem = [...base.slice(0, base.length - path.extname(base).length)].slice(0, 60).join('');
  return `${stem || 'file'}${ext}`;
}

// 'wx' never overwrites: an existing name gets a number instead.
async function createUnique(folder, name) {
  const { name: stem, ext } = path.parse(name);
  for (let i = 0; ; i++) {
    const file = path.join(folder, i ? `${stem} (${i})${ext}` : name);
    try {
      return { file, handle: await fs.promises.open(file, 'wx', 0o600) };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
}

async function receive(req, folder) {
  const name = safeName(decodeURIComponent(req.headers['x-file-name'] || 'file'));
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
function attachFiles(server, token, folder) {
  const offered = new Map(); // id -> path, only while a transfer is running
  const expected = Buffer.from(`Bearer ${token}`);
  const authorised = (req) => {
    const given = Buffer.from(req.headers.authorization || '');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  };

  server.https.requestTimeout = 2 * 60 * 60_000; // large uploads take longer than the default
  server.https.on('request', async (req, res) => {
    const reply = (status) => res.writeHead(status).end();
    try {
      if (!authorised(req)) return reply(401);
      if (req.method === 'POST' && req.url === '/files') {
        server.emit('file', await receive(req, folder));
        return reply(204);
      }
      const file = req.method === 'GET' && offered.get(req.url.replace(/^\/files\//, ''));
      if (!file) return reply(404);
      const { size } = await fs.promises.stat(file);
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': size });
      await pipeline(fs.createReadStream(file), res);
    } catch (err) {
      console.error('File transfer failed:', err.message);
      if (res.headersSent) res.destroy();
      else reply(500);
    }
  });

  return {
    folder,
    // Resolves once the phone confirms it has saved the file.
    async send(file) {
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

module.exports = { attachFiles, safeName };
