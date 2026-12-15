// Links this PC to the chat account of the paired phone.
// The PC sends its public signing key to the phone over the already-trusted phone link; the owner approves on the
// phone, which answers with a short-lived signed approval; the PC hands that to the chat server to register itself.
// No electron imports, so it can be tested with plain Node.
import type { EventEmitter } from 'node:events';
import type { AccountClient } from '../shared/account';
import type { LinkApproval } from '../shared/types';

export const LINK_WAIT_MS = 5 * 60_000;

type Phone = EventEmitter & { phone: unknown; send(msg: { type: string; [field: string]: unknown }): void };

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** What the phone sends is only used after these checks (the chat server checks the signature itself). */
export function readApproval(value: unknown): LinkApproval | null {
  const a = value as Partial<LinkApproval> | null;
  if (!a || !text(a.userId, 64) || !text(a.username, 40) || !text(a.phone, 40) || !text(a.expires, 40) || !text(a.sig, 128)) return null;
  return { userId: a.userId, username: a.username, phone: a.phone, expires: a.expires, sig: a.sig };
}

export async function linkChatAccount({ phone, account, deviceName, waitMs = LINK_WAIT_MS }: {
  phone: Phone; account: AccountClient; deviceName: string; waitMs?: number;
}): Promise<string> {
  const mine = account.state();
  if (mine.deviceRowId && mine.username) return mine.username; // already linked
  if (!phone.phone) throw new Error('Connect your phone first.');
  const approval = await new Promise<LinkApproval>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      phone.off('link-approval', onApproval);
      phone.off('link-denied', onDenied);
    };
    const onApproval = (raw: unknown) => {
      const parsed = readApproval(raw);
      done();
      if (parsed) resolve(parsed);
      else reject(new Error('The phone sent an approval that could not be read.'));
    };
    const onDenied = () => {
      done();
      reject(new Error('The phone declined to link this PC.'));
    };
    const timer = setTimeout(() => {
      done();
      reject(new Error('The phone did not answer. Open the PhoneBridge app, Account tab, and approve this PC.'));
    }, waitMs);
    phone.on('link-approval', onApproval);
    phone.on('link-denied', onDenied);
    phone.send({ type: 'link-request', signPub: account.identity().signPub, name: deviceName.slice(0, 60) });
  });
  await account.registerDesktop(deviceName.slice(0, 60), approval);
  return approval.username;
}
