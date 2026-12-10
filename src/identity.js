// Creates the TLS certificate and pairing token once, then reuses them.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const selfsigned = require('selfsigned');

async function loadIdentity(dir) {
  const file = path.join(dir, 'identity.json');
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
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
function rotateToken(dir) {
  const file = path.join(dir, 'identity.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  return data.token;
}

module.exports = { loadIdentity, rotateToken };
