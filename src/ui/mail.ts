(() => {
  const accountForm = $<HTMLFormElement>('accountForm');
  const composeForm = $<HTMLFormElement>('composeForm');
  const settingsForm = $<HTMLFormElement>('mailSettings');
  const providerField = field<HTMLSelectElement>(accountForm, 'provider');
  const list = $<HTMLUListElement>('inbox');
  const frame = $<HTMLIFrameElement>('readFrame');
  const search = $<HTMLInputElement>('mailSearch');
  const PAGE = 100;

  let accounts: MailAccount[] = [];
  let messages: MailSummary[] = [];
  let total = 0;
  let limit = PAGE;
  let current: { uid: number; message: MailMessage } | null = null;
  let settings: MailSettings | null = null;
  let flipDark = false; // the "original colours" toggle for the open message
  let allowImages = false;
  let replyingTo: string | null = null;
  let request = 0; // a newer action discards an older, slower result
  let listRequest = 0;
  let activeUid: number | null = null; // the row with keyboard focus (roving tabindex)

  const account = () => $<HTMLSelectElement>('account').value;
  const systemDark = () => matchMedia('(prefers-color-scheme: dark)').matches;
  const wantDark = () => systemDark() !== flipDark;
  const panels = ['accountForm', 'composeForm', 'mailSettings', 'shortcuts'] as const;

  function show(name: (typeof panels)[number] | 'main'): void {
    for (const id of panels) $(id).hidden = id !== name;
    $('mailMain').hidden = name !== 'main';
    if (name === 'accountForm') field(accountForm, 'email').focus();
    if (name === 'composeForm') field(composeForm, field(composeForm, 'to').value ? 'text' : 'to').focus();
  }
  const closePanel = () => { show('main'); focusList(); };

  function status(text: string): void { $('mailStatus').textContent = text; }
  async function run(label: string, work: () => Promise<unknown>): Promise<void> {
    if (label) status(label);
    try {
      await work();
      if (label) status('');
    } catch (err) {
      status(errorText(err));
    }
  }

  // ---- The list -------------------------------------------------------------------------------
  function when(ms: number): string {
    const d = new Date(ms);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return d.toLocaleDateString([], d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function row(m: MailSummary): HTMLLIElement {
    const li = el('li');
    li.setAttribute('role', 'option');
    li.dataset.uid = String(m.uid);
    li.className = m.seen ? 'seen' : 'unseen';
    li.tabIndex = m.uid === activeUid ? 0 : -1;
    li.setAttribute('aria-selected', String(m.uid === current?.uid));
    const body = el('div');
    body.className = 'mail-row';
    const top = el('div');
    top.className = 'mail-top';
    top.append(el('strong', m.from || m.fromAddress), el('small', when(m.date)));
    const subject = el('span', m.subject || '(no subject)');
    subject.className = 'mail-subject';
    body.append(top, subject);
    li.append(avatar(m.from || '?'), body);
    if (m.flagged) { const s = el('span', '★'); s.className = 'mail-flag'; s.setAttribute('role', 'img'); s.setAttribute('aria-label', 'Starred'); li.append(s); }
    if (m.hasAttachment) { const a = el('span', '📎'); a.setAttribute('role', 'img'); a.setAttribute('aria-label', 'Has attachment'); li.append(a); }
    // Screen readers hear one sentence per message.
    li.setAttribute('aria-label', `${m.seen ? '' : 'Unread. '}${m.from || m.fromAddress}. ${m.subject || 'No subject'}. ${when(m.date)}${m.flagged ? '. Starred' : ''}${m.hasAttachment ? '. Has attachment' : ''}`);
    li.onclick = () => open(m.uid);
    return li;
  }

  function paint(): void {
    if (activeUid === null || !messages.some((m) => m.uid === activeUid)) activeUid = messages[0]?.uid ?? null;
    list.replaceChildren(...messages.map(row));
    if (!messages.length) {
      const empty = el('li', search.value ? 'No messages match.' : 'No messages yet.');
      empty.className = 'sub';
      list.append(empty);
    }
    $('more').hidden = messages.length >= total;
    $('searchServer').hidden = !search.value.trim();
    list.dataset.density = settings?.density ?? 'comfortable';
  }

  /** Shows what is stored on this computer straight away; the server is only asked in the background. */
  async function refreshList(): Promise<void> {
    const id = account();
    if (!id) { messages = []; total = 0; paint(); return; }
    const mine = ++listRequest;
    const result = await window.mail.list(id, search.value, limit);
    if (mine !== listRequest) return;
    messages = result.messages;
    total = result.total;
    paint();
    const parts = [];
    if (result.outbox) parts.push(`${result.outbox} waiting to send`);
    if (state === 'offline') parts.push('Offline — showing saved mail');
    else if (state === 'syncing') parts.push('Checking…');
    status(parts.join(' · '));
  }

  let state: 'idle' | 'syncing' | 'offline' | 'error' = 'idle';

  function rowFor(uid: number | null): HTMLLIElement | null {
    return uid === null ? null : list.querySelector<HTMLLIElement>(`li[data-uid="${uid}"]`);
  }
  function setActive(uid: number | null, focus = true): void {
    rowFor(activeUid)?.setAttribute('tabindex', '-1');
    activeUid = uid;
    const r = rowFor(uid);
    if (r) { r.tabIndex = 0; if (focus) r.focus(); r.scrollIntoView({ block: 'nearest' }); }
  }
  function focusList(): void { (rowFor(activeUid) ?? list.querySelector<HTMLElement>('li[tabindex]'))?.focus(); }
  function move(step: number): void {
    const i = messages.findIndex((m) => m.uid === activeUid);
    const next = messages[Math.min(messages.length - 1, Math.max(0, i + step))];
    if (next) setActive(next.uid);
  }

  // ---- Reading --------------------------------------------------------------------------------
  function paintMessage(message: MailMessage): void {
    $('readSubject').textContent = message.subject || '(no subject)';
    $('readFrom').textContent = `${message.from} — to ${message.to}`;
    $('readFiles').textContent = message.attachments.length ? `Attachments: ${message.attachments.join(', ')}` : '';
    $('imageBanner').hidden = !message.remoteImages || allowImages || !!settings?.remoteImages;
    frame.srcdoc = message.srcdoc;
    const summary = messages.find((m) => m.uid === message.uid);
    $('star').setAttribute('aria-pressed', String(!!summary?.flagged));
    $('star').textContent = summary?.flagged ? 'Unstar' : 'Star';
    $('toggleRead').textContent = summary?.seen === false ? 'Mark read' : 'Mark unread';
  }

  function open(uid: number): void {
    const id = account();
    const mine = ++request;
    flipDark = false;
    allowImages = false;
    setActive(uid, false);
    $('darkToggle').toggleAttribute('disabled', settings?.darkEmails !== 'auto');
    $('darkToggle').setAttribute('aria-pressed', 'false');
    run('Opening…', async () => {
      const message = await window.mail.read(id, uid, wantDark(), false);
      if (mine !== request) return;
      current = { uid, message };
      $('reader').hidden = false;
      $('mailMain').classList.add('reading');
      paintMessage(message);
      $('reader').focus();
      void refreshList();
    });
  }

  function close(): void {
    request++;
    current = null;
    $('reader').hidden = true;
    $('mailMain').classList.remove('reading');
    frame.srcdoc = '';
    void refreshList().then(focusList);
    focusList();
  }

  async function rerender(): Promise<void> {
    if (!current) return;
    const message = await window.mail.render(account(), current.uid, wantDark(), allowImages);
    current.message = message;
    paintMessage(message);
  }

  const target = () => current?.uid ?? activeUid;
  const summaryOf = (uid: number | null) => messages.find((m) => m.uid === uid);

  async function toggleStar(): Promise<void> {
    const uid = target(); const m = summaryOf(uid);
    if (uid === null || !m) return;
    await window.mail.flag(account(), uid, !m.flagged);
    await refreshList();
    if (current) paintMessage(current.message);
  }
  async function toggleSeen(): Promise<void> {
    const uid = target(); const m = summaryOf(uid);
    if (uid === null || !m) return;
    await window.mail.seen(account(), uid, !m.seen);
    await refreshList();
    if (current) paintMessage(current.message);
  }
  async function remove(): Promise<void> {
    const uid = target();
    if (uid === null) return;
    const i = messages.findIndex((m) => m.uid === uid);
    await window.mail.delete(account(), uid);
    activeUid = (messages[i + 1] ?? messages[i - 1])?.uid ?? null;
    toast('Deleted');
    if (current) close(); else { await refreshList(); focusList(); }
  }
  function reply(): void {
    const m = current?.message;
    if (m) compose(m.replyTo, /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`, m.messageId);
  }

  // ---- Accounts, settings, compose ------------------------------------------------------------
  async function loadAccounts(selectId?: string): Promise<void> {
    accounts = await window.mail.accounts();
    $('account').replaceChildren(...accounts.map((a) => {
      const option = el('option', a.unread ? `${a.email} (${a.unread})` : a.email);
      option.value = a.id;
      return option;
    }));
    if (selectId) $<HTMLSelectElement>('account').value = selectId;
    for (const id of ['refresh', 'compose', 'mailSettingsBtn']) $<HTMLButtonElement>(id).disabled = !accounts.length;
    if (accounts.length) { show('main'); await refreshList(); void window.mail.sync(account()); }
    else show('accountForm');
  }

  const HELP: Record<string, string> = {
    gmail: 'Gmail will not accept your normal password here. Turn on 2-step verification, create an app password (16 letters, shown in groups of four) and paste it below.',
    yahoo: 'Yahoo needs an app password: Account security > Generate app password.',
    microsoft: 'Register a free app in Microsoft Entra (public client, redirect http://localhost) and paste its Application (client) ID below. A browser window will ask you to sign in.',
    icloud: 'iCloud needs an app-specific password: Apple Account > Sign-In and Security > App-Specific Passwords.',
    fastmail: 'Create an app password in Fastmail: Settings > Privacy & Security > Integrations (choose Mail).',
    zoho: 'Create an app password in Zoho: Accounts > Security > App Passwords. IMAP must be enabled in Zoho Mail settings.',
    zohoin: 'Create an app password in Zoho (India): Accounts > Security > App Passwords. IMAP must be enabled.',
    aol: 'AOL needs an app password: Account security > Generate app password.',
    gmx: 'Turn on "POP3 and IMAP access" in GMX settings, then use your password (or an app password).',
    yandex: 'Turn on IMAP in Yandex Mail settings and create an app password in Yandex ID.',
    other: 'Enter your mail server details. If your provider uses 2-step verification, use an app password.',
  };

  function showFields(): void {
    const provider = providerField.value;
    $('accountHelp').textContent = HELP[provider] ?? HELP.other;
    $('openHelp').hidden = provider === 'other' || provider === 'gmx';
    field(accountForm, 'password').hidden = provider === 'microsoft';
    field(accountForm, 'password').placeholder = provider === 'other' ? 'Password' : 'App password';
    field(accountForm, 'clientId').hidden = provider !== 'microsoft';
    for (const name of ['imapHost', 'imapPort', 'smtpHost', 'smtpPort']) field(accountForm, name).hidden = provider !== 'other';
  }

  // Typing the address picks the provider (also for your own domain on Gmail, Microsoft, Zoho…).
  let detecting = 0;
  field(accountForm, 'email').onchange = async () => {
    const mine = ++detecting;
    const found = await window.mail.detect(field(accountForm, 'email').value);
    if (mine !== detecting) return;
    providerField.value = found.provider;
    if (found.imapHost) field(accountForm, 'imapHost').value = found.imapHost;
    if (found.smtpHost) field(accountForm, 'smtpHost').value = found.smtpHost;
    showFields();
  };

  function compose(to = '', subject = '', inReplyTo: string | null = null): void {
    composeForm.reset();
    field(composeForm, 'to').value = to;
    field(composeForm, 'subject').value = subject;
    replyingTo = inReplyTo;
    show('composeForm');
  }

  function loadSettingsForm(s: MailSettings): void {
    for (const [name, value] of Object.entries(s)) {
      const input = settingsForm.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | null;
      if (!input) continue;
      if (input instanceof HTMLInputElement && input.type === 'checkbox') input.checked = Boolean(value);
      else input.value = String(value);
    }
  }
  settingsForm.onchange = async (e) => {
    const input = e.target as HTMLInputElement | HTMLSelectElement;
    const value = input instanceof HTMLInputElement && input.type === 'checkbox' ? input.checked : input.type === 'number' ? Number(input.value) : input.value;
    settings = await window.mail.setSetting(input.name as keyof MailSettings, value);
    loadSettingsForm(settings);
    paint();
  };

  providerField.onchange = showFields;
  $('openHelp').onclick = () => window.mail.help(providerField.value);
  accountForm.onsubmit = (e) => {
    e.preventDefault();
    const button = e.submitter as HTMLButtonElement;
    button.disabled = true;
    const form = Object.fromEntries(new FormData(accountForm)) as Record<string, FormDataEntryValue>;
    run(form.provider === 'microsoft' ? 'Finish signing in in your browser…' : 'Signing in…', async () => {
      const id = await window.mail.add(form);
      accountForm.reset();
      showFields();
      await loadAccounts(id);
    }).finally(() => { button.disabled = false; });
  };
  composeForm.onsubmit = (e) => {
    e.preventDefault();
    const button = e.submitter as HTMLButtonElement;
    button.disabled = true;
    const message = { ...(Object.fromEntries(new FormData(composeForm)) as { to: string; subject: string; text: string }), inReplyTo: replyingTo };
    run('Sending…', async () => {
      const queued = await window.mail.send(account(), message);
      closePanel();
      toast(queued ? 'No connection — it is in the outbox and will go out when you are online' : 'Sent');
      await refreshList();
    }).finally(() => { button.disabled = false; });
  };
  composeForm.onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); composeForm.requestSubmit(); } };
  for (const button of document.querySelectorAll<HTMLElement>('#email [data-close]')) button.onclick = closePanel;
  $<HTMLSelectElement>('account').onchange = () => { close(); void refreshList(); void window.mail.sync(account()); };
  $('refresh').onclick = () => run('Checking…', async () => { await window.mail.sync(account()); await refreshList(); });
  $('back').onclick = close;
  $('compose').onclick = () => compose();
  $('reply').onclick = reply;
  $('star').onclick = () => void toggleStar();
  $('toggleRead').onclick = () => void toggleSeen();
  $('delete').onclick = () => void remove();
  $('darkToggle').onclick = () => {
    flipDark = !flipDark;
    $('darkToggle').setAttribute('aria-pressed', String(flipDark));
    void rerender();
  };
  $('loadImages').onclick = () => { allowImages = true; void rerender(); };
  $('addAccount').onclick = () => show('accountForm');
  $('mailSettingsBtn').onclick = () => { if (settings) loadSettingsForm(settings); show('mailSettings'); };
  $('mailHelpBtn').onclick = () => show('shortcuts');
  $('more').onclick = () => { limit += PAGE; void refreshList(); };
  $('removeAccount').onclick = () => {
    if (confirm('Remove this account and its saved mail from this computer?')) {
      request++;
      run('Removing…', async () => {
        await window.mail.remove(account());
        closePanel();
        await loadAccounts();
      });
    }
  };

  // ---- Search ---------------------------------------------------------------------------------
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  search.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { limit = PAGE; void refreshList(); syncChips(); }, 120);
  };
  search.onkeydown = (e) => {
    if (e.key === 'Escape') { search.value = ''; limit = PAGE; void refreshList(); syncChips(); focusList(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); focusList(); }
  };
  function syncChips(): void {
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-q]')) {
      b.setAttribute('aria-pressed', String(search.value.split(/\s+/).includes(b.dataset.q ?? '')));
    }
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-q]')) {
    b.onclick = () => {
      const q = b.dataset.q ?? '';
      const words = search.value.split(/\s+/).filter(Boolean);
      search.value = (words.includes(q) ? words.filter((w) => w !== q) : [...words, q]).join(' ');
      limit = PAGE;
      syncChips();
      void refreshList();
    };
  }
  $('searchServer').onclick = () => run('Searching the server…', async () => {
    const found = await window.mail.searchServer(account(), search.value);
    messages = found.messages;
    total = found.total;
    paint();
    status(found.total ? `${found.total} found` : 'Nothing found on the server');
  });

  // ---- Keyboard -------------------------------------------------------------------------------
  list.onkeydown = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(messages[0]?.uid ?? null); }
    else if (e.key === 'End') { e.preventDefault(); setActive(messages.at(-1)?.uid ?? null); }
  };

  document.addEventListener('keydown', (e) => {
    if ($('email').hidden || e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target as HTMLElement;
    const typing = t.matches('input, textarea, select') || t.isContentEditable;
    if (e.key === 'Escape') {
      if (!$('mailMain').hidden && !current) return;
      if ($('mailMain').hidden) { if (accounts.length) closePanel(); }
      else close();
      e.preventDefault();
      return;
    }
    if (typing || $('mailMain').hidden) return;
    const k = e.key;
    if (k === 'j') move(1);
    else if (k === 'k') move(-1);
    else if (k === 'Enter' || k === 'o') { if (activeUid !== null && t.matches('li, #reader, body')) open(activeUid); else return; }
    else if (k === 'u') close();
    else if (k === 'r') reply();
    else if (k === 'c') compose();
    else if (k === '/') search.focus();
    else if (k === 's') void toggleStar();
    else if (k === 'm') void toggleSeen();
    else if (k === '#' || k === 'Delete') void remove();
    else if (k === 'g') $('refresh').click();
    else if (k === '?') show('shortcuts');
    else return;
    e.preventDefault();
  });

  // ---- Live updates from the background checker -----------------------------------------------
  window.mail.onEvent((event) => {
    if (event.type === 'status' && event.account === account()) {
      state = event.state;
      if (event.state === 'error') status(event.message ?? 'Could not check mail');
      else void refreshList();
    } else if (event.type === 'changed' && event.account === account()) void refreshList();
    else if (event.type === 'unread') void window.mail.accounts().then((a) => { accounts = a; });
  });
  window.mail.onCompose(() => { if (accounts.length) compose(); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => void rerender());

  showFields();
  run('', async () => {
    settings = await window.mail.settings();
    await loadAccounts();
  });
})();
