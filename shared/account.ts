// The user's account on the chat server: username, the phone's key bundle, phone verification,
// and the list of devices (phone + linked desktops). Used by both apps.
// Only type imports: each app passes in fetch and the e2ee module.
//
// Times go to the server as ISO 8601 UTC strings (what the server accepts) and come back the same way.

import type { Config } from './config';
import type { E2EE, Identity } from './e2ee';
import type { FetchLike } from './transport';
import type { AccountDevice, LinkApproval, VerificationChallenge, Vault } from './types';

export class AccountError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type AccountState = {
  identity: Identity;
  phone: string | null;
  userId: string | null;
  username: string | null;
  displayName: string | null;
  /** One-time secret from sign-up, used by the first phone to register its keys. Removed once used. */
  registrationToken: string | null;
  /** The server's id of this device, once registered. */
  deviceRowId: string | null;
  kind: 'PHONE' | 'DESKTOP' | null;
  verified: boolean;
};

const KEY = 'account';

export function createAccountClient({ config, e2ee, fetch, now = Date.now }: { config: Config; e2ee: E2EE; fetch: FetchLike; now?: () => number }) {
  const R = config.ACCOUNT_ROUTES;
  let vault!: Vault;
  let state!: AccountState;
  let loaded: Promise<AccountState> | null = null;
  const listeners = new Set<() => void>();

  const save = async () => {
    await vault.set(KEY, state);
    listeners.forEach((listener) => listener());
  };
  const fill = (path: string, values: Record<string, string>) =>
    path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(values[name] ?? ''));

  async function call(route: { method: string; path: string }, values: Record<string, string> = {}, body?: unknown) {
    if (!config.API_BASE_URL) throw new AccountError('NOT_CONFIGURED', 'The chat server address is not set yet.');
    const controller = typeof AbortController === 'undefined' ? null : new AbortController();
    const timer = controller ? setTimeout(() => controller.abort(), config.REQUEST_TIMEOUT_MS) : null;
    try {
      const res = await fetch(config.API_BASE_URL + fill(route.path, values), {
        method: route.method,
        headers: body === undefined ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller?.signal,
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json || json.success === false) {
        // The server's own message is shown when it sent one (validation errors come as a list).
        const text = Array.isArray(json?.message) ? json.message.join(' ') : (json?.error ?? json?.message ?? `The server answered ${res.status}.`);
        throw new AccountError(json?.code ?? `HTTP_${res.status}`, String(text));
      }
      return json.data;
    } catch (error) {
      if (error instanceof AccountError) throw error;
      throw new AccountError('NETWORK', 'Could not reach the chat server.');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const need = <K extends keyof AccountState>(key: K): NonNullable<AccountState[K]> => {
    const value = state[key];
    if (value === null || value === undefined) throw new AccountError('NOT_READY', `Missing ${String(key)}. Finish the earlier setup step first.`);
    return value as NonNullable<AccountState[K]>;
  };
  const approvalExpiry = () => new Date(now() + config.APPROVAL_VALID_MS).toISOString();

  return {
    /** Loads (or creates) the device identity. Call once at start-up. */
    load(v: Vault): Promise<AccountState> {
      vault = v;
      // Both the chat engine and the account screen ask for this; the second asker gets the first answer.
      return (loaded ??= (async () => {
        state = ((await vault.get(KEY)) as AccountState | undefined) ?? {
          identity: e2ee.createIdentity(), phone: null, userId: null, username: null, displayName: null,
          registrationToken: null, deviceRowId: null, kind: null, verified: false,
        };
        await save();
        return state;
      })());
    },

    /** Called after every saved change of the account (sign-up, device registered, ...). Returns a way to stop listening. */
    onChange(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    state: (): AccountState => state,
    identity: (): Identity => state.identity,

    async checkUsername(username: string): Promise<{ available: boolean; suggestions: string[] }> {
      const data = await call(R.usernameAvailable, { username: username.trim() });
      return { available: !!data.available, suggestions: data.suggestions ?? [] };
    },

    /** Step 1: create the account. The phone number never leaves the device except as a hash inside the key bundle. */
    async signUp({ username, displayName, phone }: { username: string; displayName: string; phone: string }): Promise<void> {
      if (e2ee.last10(phone).length < 10) throw new AccountError('INVALID_PHONE', 'Enter your full phone number.');
      const data = await call(R.createUser, {}, { username: username.trim(), displayName: displayName.trim() });
      state = { ...state, phone, userId: data.id, username: data.username, displayName: data.displayName, registrationToken: data.registrationToken, verified: !!data.isVerified };
      await save();
    },

    /** Step 2: register this phone's signed key bundle, using the one-time sign-up secret. */
    async registerPhone(deviceName: string): Promise<void> {
      const device = await call(
        R.registerAccountDevice,
        { userId: need('userId') },
        { kind: 'PHONE', name: deviceName, bundle: e2ee.publicBundle(state.identity, need('phone')), registrationToken: need('registrationToken') },
      );
      state = { ...state, deviceRowId: device.id, kind: 'PHONE', registrationToken: null };
      await save();
    },

    /** Step 3: ask for the code to SMS from this phone. */
    async startVerification(): Promise<VerificationChallenge> {
      return call(R.startVerification, { userId: need('userId') }, {});
    },

    /** Re-reads the account, so the app can tell when the SMS has been accepted. */
    async refresh(): Promise<{ verified: boolean }> {
      const user = await call(R.getUser, { userId: need('userId') });
      state = { ...state, verified: !!user.isVerified };
      await save();
      return { verified: state.verified };
    },

    async devices(): Promise<AccountDevice[]> {
      return call(R.listAccountDevices, { userId: need('userId') });
    },

    /** Revokes one of this account's devices. Signed by this device (the phone can revoke any, a desktop only itself). */
    async revoke(deviceRowId: string): Promise<number> {
      const userId = need('userId');
      const expires = approvalExpiry();
      const sig = e2ee.signText(state.identity, `pb/revoke/v1|${userId}|${deviceRowId}|${expires}`);
      const data = await call(R.revokeAccountDevice, { userId, deviceId: deviceRowId }, { expires, sig });
      if (deviceRowId === state.deviceRowId) state = { ...state, deviceRowId: null, kind: null };
      await save();
      return data.revoked;
    },

    // ---- Linking a desktop ---------------------------------------------------------------------
    /** On the PHONE: approve a desktop's signing key. The result goes to that desktop, which registers itself with it. */
    approveDesktop(desktopSignPub: string): LinkApproval {
      const userId = need('userId');
      const expires = approvalExpiry();
      return {
        userId, username: need('username'), phone: need('phone'), expires,
        sig: e2ee.signText(state.identity, `pb/link/v1|${userId}|${desktopSignPub}|${expires}`),
      };
    },

    /** On the DESKTOP: register this desktop's key bundle with the phone's approval. */
    async registerDesktop(deviceName: string, approval: LinkApproval): Promise<void> {
      const device = await call(
        R.registerAccountDevice,
        { userId: approval.userId },
        { kind: 'DESKTOP', name: deviceName, bundle: e2ee.publicBundle(state.identity, approval.phone), linkProof: { expires: approval.expires, sig: approval.sig } },
      );
      state = { ...state, userId: approval.userId, username: approval.username, phone: approval.phone, deviceRowId: device.id, kind: 'DESKTOP', verified: state.verified };
      await save();
    },
  };
}

export type AccountClient = ReturnType<typeof createAccountClient>;
