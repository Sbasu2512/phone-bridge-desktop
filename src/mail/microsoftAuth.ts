// Microsoft sign-in: OAuth 2.0 authorization code with PKCE, redirected to a temporary localhost port.
import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';

const AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const SCOPE = [
  'offline_access',
  'https://outlook.office.com/IMAP.AccessAsUser.All',
  'https://outlook.office.com/SMTP.Send',
].join(' ');

type TokenReply = { access_token: string; refresh_token?: string; error?: string; error_description?: string };
export type Tokens = { accessToken: string; refreshToken: string };

async function tokenRequest(params: Record<string, string>): Promise<TokenReply> {
  const response = await fetch(`${AUTHORITY}/token`, {
    method: 'POST',
    body: new URLSearchParams({ scope: SCOPE, ...params }),
  });
  const body = (await response.json()) as TokenReply;
  if (!response.ok) throw new Error(body.error_description || body.error || 'Microsoft sign-in failed.');
  return body;
}

export async function signIn(clientId: string, email: string, openBrowser: (url: string) => unknown): Promise<Tokens> {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const state = crypto.randomBytes(16).toString('hex');
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  const redirect = `http://localhost:${(server.address() as AddressInfo).port}`;
  let timer: NodeJS.Timeout | undefined;
  try {
    const code = new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Sign-in timed out.')), 5 * 60_000);
      server.on('request', (req, res) => {
        const query = new URL(req.url ?? '/', redirect).searchParams;
        if (query.get('state') !== state) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'text/plain', connection: 'close' });
        res.end('You can close this tab and return to PhoneBridge.');
        const granted = query.get('code');
        if (granted) resolve(granted);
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
    return { refreshToken: tokens.refresh_token ?? '', accessToken: tokens.access_token };
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

export async function refresh(clientId: string, refreshToken: string): Promise<Tokens> {
  const tokens = await tokenRequest({ client_id: clientId, grant_type: 'refresh_token', refresh_token: refreshToken });
  return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token || refreshToken };
}
