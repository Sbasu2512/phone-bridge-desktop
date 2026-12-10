// Microsoft sign-in: OAuth 2.0 authorization code with PKCE, redirected to a temporary localhost port.
const http = require('node:http');
const crypto = require('node:crypto');

const AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const SCOPE = [
  'offline_access',
  'https://outlook.office.com/IMAP.AccessAsUser.All',
  'https://outlook.office.com/SMTP.Send',
].join(' ');

async function tokenRequest(params) {
  const response = await fetch(`${AUTHORITY}/token`, {
    method: 'POST',
    body: new URLSearchParams({ scope: SCOPE, ...params }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error_description || body.error || 'Microsoft sign-in failed.');
  return body;
}

async function signIn(clientId, email, openBrowser) {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const state = crypto.randomBytes(16).toString('hex');
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, 'localhost', resolve));
  const redirect = `http://localhost:${server.address().port}`;
  let timer;
  try {
    const code = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Sign-in timed out.')), 5 * 60_000);
      server.on('request', (req, res) => {
        const query = new URL(req.url, redirect).searchParams;
        if (query.get('state') !== state) return res.writeHead(404).end();
        res.writeHead(200, { 'content-type': 'text/plain', connection: 'close' });
        res.end('You can close this tab and return to PhoneBridge.');
        if (query.get('code')) resolve(query.get('code'));
        else reject(new Error(query.get('error_description') || 'Sign-in was cancelled.'));
      });
    });
    const query = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirect,
      scope: SCOPE,
      state,
      login_hint: email,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    await openBrowser(`${AUTHORITY}/authorize?${query}`);
    const tokens = await tokenRequest({
      client_id: clientId,
      grant_type: 'authorization_code',
      code: await code,
      redirect_uri: redirect,
      code_verifier: verifier,
    });
    return { refreshToken: tokens.refresh_token, accessToken: tokens.access_token };
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

async function refresh(clientId, refreshToken) {
  const tokens = await tokenRequest({ client_id: clientId, grant_type: 'refresh_token', refresh_token: refreshToken });
  return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token || refreshToken };
}

module.exports = { signIn, refresh };
