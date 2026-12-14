// Mail providers. Anything not listed works as "other" (type the server names), and the address you type is
// checked against well-known names and the domain's mail records, so custom domains on Gmail, Outlook, Zoho
// and others are recognised too.
import dns from 'node:dns/promises';
import type { Provider, Servers } from '../types';

export const PRESETS: Record<Exclude<Provider, 'other'>, Servers> = {
  gmail: { imap: ['imap.gmail.com', 993], smtp: ['smtp.gmail.com', 465] },
  yahoo: { imap: ['imap.mail.yahoo.com', 993], smtp: ['smtp.mail.yahoo.com', 465] },
  microsoft: { imap: ['outlook.office365.com', 993], smtp: ['smtp.office365.com', 587] },
  icloud: { imap: ['imap.mail.me.com', 993], smtp: ['smtp.mail.me.com', 587] },
  fastmail: { imap: ['imap.fastmail.com', 993], smtp: ['smtp.fastmail.com', 465] },
  zoho: { imap: ['imap.zoho.com', 993], smtp: ['smtp.zoho.com', 465] },
  zohoin: { imap: ['imap.zoho.in', 993], smtp: ['smtp.zoho.in', 465] },
  aol: { imap: ['imap.aol.com', 993], smtp: ['smtp.aol.com', 465] },
  gmx: { imap: ['imap.gmx.com', 993], smtp: ['mail.gmx.com', 587] },
  yandex: { imap: ['imap.yandex.com', 993], smtp: ['smtp.yandex.com', 465] },
};
const CONSUMER_MICROSOFT = /@(outlook|hotmail|live|msn)\./i;

export type ServerForm = {
  provider: Provider | string;
  email: string;
  imapHost?: string;
  imapPort?: string | number;
  smtpHost?: string;
  smtpPort?: string | number;
};

export function serversFor({ provider, email, imapHost, imapPort, smtpHost, smtpPort }: ServerForm): Servers {
  if (provider === 'other') {
    if (!imapHost || !smtpHost) throw new Error('Enter the IMAP and SMTP server names.');
    return { imap: [imapHost, Number(imapPort) || 993], smtp: [smtpHost, Number(smtpPort) || 465] };
  }
  const preset = PRESETS[provider as keyof typeof PRESETS];
  if (!preset) throw new Error('Unknown provider.');
  if (provider === 'microsoft' && CONSUMER_MICROSOFT.test(email)) {
    return { ...preset, smtp: ['smtp-mail.outlook.com', 587] };
  }
  return preset;
}

const BY_DOMAIN: [RegExp, Provider][] = [
  [/^(gmail|googlemail)\.com$/, 'gmail'],
  [/^(yahoo|ymail|rocketmail)\./, 'yahoo'],
  [/^(outlook|hotmail|live|msn)\./, 'microsoft'],
  [/^(icloud\.com|me\.com|mac\.com)$/, 'icloud'],
  [/^(fastmail\.(com|fm)|messagingengine\.com)$/, 'fastmail'],
  [/^zoho\.in$/, 'zohoin'],
  [/^zoho(mail)?\./, 'zoho'],
  [/^aol\./, 'aol'],
  [/^(gmx\.|mail\.com$)/, 'gmx'],
  [/^yandex\./, 'yandex'],
];
const BY_MX: [RegExp, Provider][] = [
  [/(^|\.)(google|googlemail)\.com$/, 'gmail'],
  [/(^|\.)(outlook\.com|protection\.outlook\.com|hotmail\.com)$/, 'microsoft'],
  [/(^|\.)zoho\.in$/, 'zohoin'],
  [/(^|\.)zoho(mail)?\.(com|eu)$/, 'zoho'],
  [/(^|\.)(messagingengine\.com|fastmail\.com)$/, 'fastmail'],
  [/(^|\.)(yahoodns\.net|yahoo\.com)$/, 'yahoo'],
  [/(^|\.)(icloud\.com|apple\.com)$/, 'icloud'],
  [/(^|\.)(gmx\.net|gmx\.com|mail\.com)$/, 'gmx'],
  [/(^|\.)yandex\.(net|ru|com)$/, 'yandex'],
];

/** Best guess of the provider for an address; 'other' with suggested server names when unknown. */
export async function detectProvider(
  email: string,
  resolveMx: (domain: string) => Promise<{ exchange: string }[]> = (d) => dns.resolveMx(d),
): Promise<{ provider: Provider; imapHost?: string; smtpHost?: string }> {
  const domain = email.split('@')[1]?.trim().toLowerCase();
  if (!domain) return { provider: 'other' };
  for (const [re, p] of BY_DOMAIN) if (re.test(domain)) return { provider: p };
  try {
    const records = await resolveMx(domain);
    for (const { exchange } of records) {
      for (const [re, p] of BY_MX) if (re.test(exchange.toLowerCase())) return { provider: p };
    }
  } catch {
    /* no mail records or no network: fall through */
  }
  return { provider: 'other', imapHost: `imap.${domain}`, smtpHost: `smtp.${domain}` };
}

export const HELP_PAGES: Record<string, string> = {
  gmail: 'https://myaccount.google.com/apppasswords',
  yahoo: 'https://login.yahoo.com/account/security',
  microsoft: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
  icloud: 'https://account.apple.com/account/manage',
  fastmail: 'https://app.fastmail.com/settings/security/devicekeys',
  zoho: 'https://accounts.zoho.com/home#security/app_password',
  zohoin: 'https://accounts.zoho.in/home#security/app_password',
  aol: 'https://login.aol.com/account/security',
  gmx: 'https://www.gmx.com/',
  yandex: 'https://id.yandex.com/security/app-passwords',
};
