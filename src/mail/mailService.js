// IMAP (read) and SMTP (send). One short-lived connection per action keeps this simple.
const { ImapFlow } = require('imapflow');
const nodemailer = require('nodemailer');
const { simpleParser } = require('mailparser');

const MAX_MESSAGE = 15 * 1024 * 1024;

function authHelp(err) {
  const reason = String(err.responseText || '').replace(/\s+/g, ' ').trim();
  return 'Sign-in rejected. Gmail, Yahoo and iCloud do not accept your normal account password here: '
    + 'create an app password (needs 2-step verification) and use that instead.'
    + (reason ? ` Server said: ${reason}` : '');
}

// auth is { user, pass } or { user, accessToken }
async function withInbox({ servers, auth, tls }, work) {
  const [host, port] = servers.imap;
  const client = new ImapFlow({ host, port, secure: true, auth, tls, logger: false });
  client.on('error', () => {}); // failures also reject the pending call
  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      return await work(client);
    } finally {
      lock.release();
    }
  } catch (err) {
    if (err.authenticationFailed) throw new Error(authHelp(err));
    throw err;
  } finally {
    await client.logout().catch(() => client.close());
  }
}

const verify = (config) => withInbox(config, async () => {});

function listInbox(config, limit = 50) {
  return withInbox(config, async (client) => {
    const total = client.mailbox.exists;
    if (!total) return [];
    const messages = [];
    const range = `${Math.max(1, total - limit + 1)}:*`;
    for await (const m of client.fetch(range, { uid: true, envelope: true, flags: true })) {
      const from = m.envelope.from?.[0];
      messages.push({
        uid: m.uid,
        from: from?.name || from?.address || '',
        subject: m.envelope.subject || '(no subject)',
        date: m.envelope.date?.getTime() || 0,
        seen: m.flags.has('\\Seen'),
      });
    }
    return messages.reverse();
  });
}

function readMessage(config, uid) {
  return withInbox(config, async (client) => {
    const info = await client.fetchOne(String(uid), { size: true }, { uid: true });
    if (!info) throw new Error('Message no longer exists.');
    if (info.size > MAX_MESSAGE) throw new Error('Message is too large to open here.');
    const { source } = await client.fetchOne(String(uid), { source: true }, { uid: true });
    const mail = await simpleParser(source);
    await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
    return {
      subject: mail.subject || '(no subject)',
      from: mail.from?.text || '',
      replyTo: mail.replyTo?.text || mail.from?.text || '',
      messageId: mail.messageId || null,
      text: mail.text || '(no readable text)', // HTML is never rendered
      attachments: mail.attachments.map((a) => a.filename || 'unnamed'),
    };
  });
}

async function send({ servers, auth, tls, email }, { to, subject, text, inReplyTo }) {
  const [host, port] = servers.smtp;
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port !== 465, // never send credentials in the clear
    tls,
    auth: auth.accessToken ? { type: 'OAuth2', user: auth.user, accessToken: auth.accessToken } : auth,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  try {
    await transport.sendMail({ from: email, to, subject, text, inReplyTo, references: inReplyTo });
  } finally {
    transport.close();
  }
}

module.exports = { verify, listInbox, readMessage, send };
