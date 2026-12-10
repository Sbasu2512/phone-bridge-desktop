(() => {
  const accountForm = $('accountForm');
  const composeForm = $('composeForm');
  let open = null; // message being read
  let replyingTo = null;
  let request = 0; // lets a newer action discard an older, slower result

  const account = () => $('account').value;

  function view(name) {
    $('inbox').hidden = name !== 'inbox';
    $('reader').hidden = name !== 'reader';
    accountForm.hidden = name !== 'account';
    composeForm.hidden = name !== 'compose';
  }

  async function run(label, work) {
    $('mailStatus').textContent = label;
    try {
      await work();
      $('mailStatus').textContent = '';
    } catch (err) {
      $('mailStatus').textContent = err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    }
  }

  function loadInbox() {
    const mine = ++request;
    const id = account();
    view('inbox');
    $('inbox').replaceChildren();
    if (!id) return;
    run('Loading…', async () => {
      const messages = await window.mail.list(id);
      if (mine !== request) return;
      $('inbox').replaceChildren(...messages.map((m) => {
        const body = el('div');
        body.append(el('small', `${m.from} · ${new Date(m.date).toLocaleString()}`), el('br'), el('span', m.subject));
        const li = el('li');
        li.className = m.seen ? 'seen' : 'unseen';
        li.tabIndex = 0;
        li.append(avatar(m.from || '?'), body);
        li.onclick = () => { li.className = 'seen'; read(id, m.uid); };
        li.onkeydown = (e) => { if (e.key === 'Enter') li.onclick(); };
        return li;
      }));
    });
  }

  function read(id, uid) {
    const mine = ++request;
    run('Opening…', async () => {
      const message = await window.mail.read(id, uid);
      if (mine !== request) return;
      open = message;
      $('readSubject').textContent = message.subject;
      $('readFrom').textContent = message.from;
      $('readFiles').textContent = message.attachments.length ? `Attachments: ${message.attachments.join(', ')}` : '';
      $('readText').textContent = message.text;
      view('reader');
    });
  }

  async function loadAccounts(selectId) {
    const accounts = await window.mail.accounts();
    $('account').replaceChildren(...accounts.map((a) => {
      const option = el('option', a.email);
      option.value = a.id;
      return option;
    }));
    if (selectId) $('account').value = selectId;
    for (const id of ['refresh', 'compose', 'removeAccount']) $(id).disabled = !accounts.length;
    if (accounts.length) loadInbox();
    else view('account');
  }

  const HELP = {
    gmail: 'Gmail will not accept your normal password here, even when it is correct. Turn on 2-step verification, '
      + 'create an app password (16 letters, shown in groups of four), and paste that below.',
    yahoo: 'Yahoo needs an app password too: Account security > Generate app password. Paste it below.',
    microsoft: 'Register a free app in Microsoft Entra (public client, redirect http://localhost) and paste its '
      + 'Application (client) ID below. A browser window will ask you to sign in.',
    other: 'Enter your mail server details. If your provider uses 2-step verification, use an app password.',
  };

  function showFields() {
    const provider = accountForm.provider.value;
    $('accountHelp').textContent = HELP[provider];
    $('openHelp').hidden = provider === 'other';
    accountForm.password.hidden = provider === 'microsoft';
    accountForm.password.placeholder = provider === 'other' ? 'Password' : 'App password';
    accountForm.clientId.hidden = provider !== 'microsoft';
    for (const name of ['imapHost', 'imapPort', 'smtpHost', 'smtpPort']) {
      accountForm[name].hidden = provider !== 'other';
    }
  }

  function compose(to = '', subject = '', inReplyTo = null) {
    composeForm.reset();
    composeForm.to.value = to;
    composeForm.subject.value = subject;
    replyingTo = inReplyTo;
    view('compose');
  }

  accountForm.provider.onchange = showFields;
  $('openHelp').onclick = () => window.mail.help(accountForm.provider.value);
  accountForm.onsubmit = (e) => {
    e.preventDefault();
    const button = e.submitter;
    button.disabled = true;
    const form = Object.fromEntries(new FormData(accountForm));
    const label = form.provider === 'microsoft' ? 'Finish signing in in your browser…' : 'Signing in…';
    run(label, async () => {
      const id = await window.mail.add(form);
      accountForm.reset();
      showFields();
      await loadAccounts(id);
    }).finally(() => { button.disabled = false; });
  };

  composeForm.onsubmit = (e) => {
    e.preventDefault();
    const button = e.submitter;
    button.disabled = true;
    const message = { ...Object.fromEntries(new FormData(composeForm)), inReplyTo: replyingTo };
    run('Sending…', async () => {
      await window.mail.send(account(), message);
      view('inbox');
    }).finally(() => { button.disabled = false; });
  };

  for (const button of document.querySelectorAll('[data-close]')) button.onclick = () => view('inbox');
  $('account').onchange = loadInbox;
  $('refresh').onclick = loadInbox;
  $('back').onclick = () => view('inbox');
  $('compose').onclick = () => compose();
  $('reply').onclick = () =>
    compose(open.replyTo, /^re:/i.test(open.subject) ? open.subject : `Re: ${open.subject}`, open.messageId);
  $('addAccount').onclick = () => view('account');
  $('removeAccount').onclick = () => {
    if (confirm('Remove this account from PhoneBridge?')) {
      request++;
      run('Removing…', async () => {
        await window.mail.remove(account());
        await loadAccounts();
      });
    }
  };

  showFields();
  run('', () => loadAccounts());
})();
