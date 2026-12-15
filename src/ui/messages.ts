(() => {
  // One list for both kinds: SMS through the phone (green) and internet chats (blue).
  type Kind = 'sms' | 'internet';
  type Line = { id: string; body: string; time: number; outgoing: boolean; status?: string; transport: Kind };
  type Thread = {
    key: string; kind: Kind; name: string; canReply: boolean; messages: Line[];
    address?: string; id?: string; created?: number;
  };

  let sms: SmsData | null = null;
  let internet: ChatView = { chats: [], error: null, status: null };
  let current: string | null = null; // thread key, 'new-sms', 'new-chat' or 'new-group'
  let numbers = new Map<string, { name: string; phone: string }>(); // datalist label -> { name, phone }
  let sending = false;
  let statusHeld = false; // keeps a send result visible until the next action
  let picked: Member[] = []; // members of the group being created

  const threads = (): Thread[] =>
    [
      ...(sms?.threads ?? []).map((t): Thread => ({ ...t, kind: 'sms' })),
      ...internet.chats.map((c): Thread => ({
        key: `net:${c.id}`, id: c.id, kind: 'internet', canReply: true, created: c.created,
        name: c.type === 'group' ? `${c.name} (group)` : c.name,
        messages: c.messages.map((m): Line => ({ ...m, transport: 'internet' })),
      })),
    ].sort((a, b) => lastTime(b) - lastTime(a));

  const lastTime = (t: Thread): number => t.messages.at(-1)?.time ?? t.created ?? 0;
  const thread = () => threads().find((t) => t.key === current);
  const person = (typed: string): { name: string; phone: string } => numbers.get(typed) ?? { name: typed, phone: typed };
  // Internet chats use usernames (the name friends find you by on the chat server), not phone numbers.
  const chatPerson = (typed: string): Member => {
    const username = typed.trim().replace(/^@/, '').toLowerCase();
    return { name: username, username };
  };

  const STATUS: Record<string, string> = { failed: ' · Not sent', pending: ' · Sending', waiting: ' · Waiting for chat server' };

  function bubble(m: Line): HTMLDivElement {
    const node = el('div', m.body);
    node.className = `bubble ${m.outgoing ? `out ${m.transport}` : 'in'}`;
    const when = new Date(m.time).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
    node.append(el('small', `${when}${(m.status && STATUS[m.status]) || ''}`));
    return node;
  }

  function render(): void {
    const notes: string[] = [];
    if (!sms) notes.push('Connect your phone to see SMS.');
    else if (!sms.permission) notes.push('Allow Messages and Contacts access in the phone app.');
    else if (!sms.canSend) notes.push(sms.sendProblem ?? 'This phone cannot send SMS yet. Allow SMS in the phone app.');
    if (internet.error) notes.push(internet.error);
    if (!sending && !statusHeld) $('smsStatus').textContent = notes.join(' ');
    $('smsStatus').hidden = !$('smsStatus').textContent;
    $('threads').replaceChildren(...threads().map((t) => {
      const li = el('li');
      const body = el('div');
      body.append(
        el('strong', t.name),
        el('p', `${t.kind === 'sms' ? 'SMS' : 'Internet'} · ${t.messages.at(-1)?.body.slice(0, 50) ?? 'No messages yet'}`),
      );
      li.className = t.kind;
      li.append(avatar(t.name), body);
      li.tabIndex = 0;
      li.classList.toggle('open', t.key === current);
      li.onclick = () => open(t.key);
      li.onkeydown = (e) => { if (e.key === 'Enter') open(t.key); };
      return li;
    }));
    renderChat();
  }

  function renderChat(): void {
    const t = thread();
    const titles: Record<string, string> = { 'new-sms': 'New SMS', 'new-chat': 'New internet chat', 'new-group': 'New group' };
    const isNew = current !== null && current in titles;
    const isSms = current === 'new-sms' || t?.kind === 'sms';
    $('chatName').textContent = (current && titles[current]) ?? t?.name ?? 'Select a conversation';
    $('chatTo').hidden = !isNew;
    $('groupSetup').hidden = current !== 'new-group';
    $('groupMembers').textContent = picked.map((p) => p.name).join(', ');
    $('sendForm').hidden = current === 'new-group' || current === null;
    $('bubbles').replaceChildren(...(t?.messages ?? []).map(bubble));
    $('bubbles').scrollTop = $('bubbles').scrollHeight;
    $('callThread').hidden = !(t?.kind === 'sms' && t.canReply);
    $<HTMLInputElement>('smsText').placeholder = isSms ? 'Text message (SMS)' : 'Internet message';
    $('smsSend').textContent = isSms ? 'Send SMS' : 'Send';
    $('smsSend').className = isSms ? 'sms' : 'internet';
    $<HTMLButtonElement>('smsSend').disabled = sending || (isSms ? !sms?.canSend || (!isNew && !t?.canReply) : Boolean(internet.error));
  }

  function open(key: string | null): void {
    statusHeld = false;
    if (key !== current) $<HTMLInputElement>('smsText').value = ''; // a draft must not follow into another conversation
    if (current?.startsWith('net:') && current !== key) void window.chat.release(current.slice(4));
    current = key;
    // History stays encrypted until a chat is opened: open the newest messages now, older ones on request.
    if (key?.startsWith('net:')) void window.chat.load(key.slice(4), 30);
    if (key?.startsWith('new')) $<HTMLInputElement>('chatTo').value = '';
    picked = [];
    render();
  }

  async function attempt(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (err) {
      statusHeld = true;
      $('smsStatus').textContent = errorText(err);
    }
  }

  $('callThread').onclick = () => attempt(async () => {
    const t = thread();
    if (!t?.address) return;
    await window.calls.dial(t.address);
    toast(`Calling ${t.name} on your phone…`);
  });

  document.addEventListener('compose-sms', ({ detail }) => {
    showTab('messages');
    const existing = threads().find((t) => t.kind === 'sms' && t.address && phoneDigits(t.address) === phoneDigits(detail.phone));
    if (existing) return open(existing.key);
    open('new-sms');
    $<HTMLInputElement>('chatTo').value = `${detail.name} (${detail.phone})`;
    $('smsText').focus();
  });
  const phoneDigits = (n: string) => n.replace(/\D/g, '').slice(-10);

  $('newSms').onclick = () => open('new-sms');
  $('newChat').onclick = () => open('new-chat');
  $('newGroup').onclick = () => open('new-group');

  $('addMember').onclick = () => {
    const typed = $<HTMLInputElement>('chatTo').value.trim();
    if (typed) picked.push(chatPerson(typed));
    $<HTMLInputElement>('chatTo').value = '';
    renderChat();
  };

  $('createGroup').onclick = () => attempt(async () => {
    const id = await window.chat.createGroup($<HTMLInputElement>('groupName').value, picked);
    $<HTMLInputElement>('groupName').value = '';
    open(`net:${id}`);
  });

  $<HTMLFormElement>('sendForm').onsubmit = async (e) => {
    e.preventDefault();
    const body = $<HTMLInputElement>('smsText').value;
    const typed = $<HTMLInputElement>('chatTo').value.trim();
    const t = thread();
    sending = true;
    statusHeld = false;
    renderChat();
    await attempt(async () => {
      if (current === 'new-sms' || t?.kind === 'sms') {
        statusHeld = true;
        $('smsStatus').textContent = 'Sending…';
        await window.sms.send(t?.address ?? person(typed).phone, body);
        $('smsStatus').textContent = 'Sent by your phone.';
        const to = t?.key ?? threads().find((x) => x.kind === 'sms' && x.address && phoneDigits(x.address) === phoneDigits(person(typed).phone))?.key;
        if (to) current = to;
      } else {
        const id = t?.id ?? (await window.chat.createDirect(chatPerson(typed)));
        await window.chat.send(id, body);
        current = `net:${id}`;
      }
      $<HTMLInputElement>('smsText').value = '';
    });
    sending = false;
    // Redraw the conversation without overwriting the status line.
    render();
  };

  function suggestNumbers({ people }: ContactsData): void {
    numbers = new Map(people.flatMap((p) => p.phones.map((n): [string, { name: string; phone: string }] => [`${p.name} (${n})`, { name: p.name, phone: n }])));
    $('contactNumbers').replaceChildren(...[...numbers.keys()].map((label) => {
      const option = el('option');
      option.value = label;
      return option;
    }));
  }

  const setSms = (next: SmsData | null) => { sms = next; render(); };
  const STATE_TEXT: Record<ChatStatus['state'], string> = {
    unconfigured: 'internet chat (no chat server set yet; messages wait on this PC)',
    'needs-account': 'internet chat (create your account in the phone app)',
    offline: 'internet chat (reconnecting to the chat server)',
    online: 'internet chat (connected)',
  };
  function renderLink(): void {
    const s = internet.status;
    $('chatState').textContent = (s && STATE_TEXT[s.state]) ?? 'internet chat';
    $('chatLink').hidden = s?.state !== 'needs-account';
    const pending = s?.pending ?? [];
    $('newDevices').hidden = pending.length === 0;
    $('newDevices').replaceChildren(...pending.map((p) => {
      const li = el('li');
      const approve = el('button', 'Approve');
      approve.setAttribute('aria-label', 'Approve new device ' + p.deviceId.slice(0, 8));
      approve.onclick = () => window.chat.approve(p.username, p.deviceId);
      li.append(el('p', p.username + ' is using a new device (' + p.deviceId.slice(0, 8) + '). Approve only if they told you.'), approve);
      return li;
    }));
  }
  $('linkChat').onclick = async () => {
    const button = $<HTMLButtonElement>('linkChat');
    button.disabled = true;
    toast('Open the PhoneBridge app on your phone and approve this PC (Account tab).');
    try { toast(`Linked to @${await window.chat.link()}.`); } catch (err) { toast(errorText(err)); }
    button.disabled = false;
  };
  const setInternet = (next: ChatView) => { internet = next; renderLink(); render(); };
  window.sms.onChange(setSms);
  window.sms.get().then(setSms);
  window.chat.onChange(setInternet);
  window.chat.get().then(setInternet);
  window.contactsApi.onChange(suggestNumbers);
  window.contactsApi.get().then(suggestNumbers);
})();
