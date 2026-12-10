const PRESETS = {
  gmail: { imap: ['imap.gmail.com', 993], smtp: ['smtp.gmail.com', 465] },
  yahoo: { imap: ['imap.mail.yahoo.com', 993], smtp: ['smtp.mail.yahoo.com', 465] },
  microsoft: { imap: ['outlook.office365.com', 993], smtp: ['smtp.office365.com', 587] },
};
const CONSUMER_MICROSOFT = /@(outlook|hotmail|live|msn)\./i;

function serversFor({ provider, email, imapHost, imapPort, smtpHost, smtpPort }) {
  if (provider === 'other') {
    if (!imapHost || !smtpHost) throw new Error('Enter the IMAP and SMTP server names.');
    return { imap: [imapHost, Number(imapPort) || 993], smtp: [smtpHost, Number(smtpPort) || 465] };
  }
  const preset = PRESETS[provider];
  if (!preset) throw new Error('Unknown provider.');
  if (provider === 'microsoft' && CONSUMER_MICROSOFT.test(email)) {
    return { ...preset, smtp: ['smtp-mail.outlook.com', 587] };
  }
  return preset;
}

module.exports = { serversFor };
