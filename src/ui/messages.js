(() => {
  // One list for both kinds: SMS through the phone (green) and internet chats (blue).
  let sms = null;
  let internet = { chats: [], error: null };
  let current = null; // thread key, 'new-sms', 'new-chat' or 'new-group'
  let numbers = new Map(); // datalist label -> { name, phone }
  let sending = false;
  let statusHeld = false; // keeps a send result visible until the next action
  let picked = []; // members of the group being created

  const threads = () =>
    [
      ...(sms?.threads ?? []).map((t) => ({ ...t, kind: 'sms' })),
      ...internet.chats.map((c) => ({
        key: `net:${c.id}`, id: c.id, kind: 'internet', canReply: true, created: c.created,
        name: c.type === 'group' ? `${c.name} (group)` : c.name,
        messages: c.messages.map((m) => ({ ...m, transport: 'internet' })),
      })),
    ].sort((a, b) => lastTime(b) - lastTime(a));

  const lastTime = (t) => t.messages.at(-1)?.time ?? t.created ?? 0;
  const thread = () => threads().find((t) => t.key === current);
  const person = (typed) => numbers.get(typed) ?? { name: typed, phone: typed };

  const STATUS = { failed: ' · Not sent', pending: ' · Sending', waiting: ' · Waiting for chat server' };

  function bubble(m) {
    const node = el('div', m.body);
    node.className = `bubble ${m.outgoing ? `out ${m.transport}` : 'in'}`;
    const when = new Date(m.time).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
    node.append(el('small', `${when}${STATUS[m.status] ?? ''}`));
    return node;
  }

  function render() {
    const notes = [];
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

  function renderChat() {
    const t = thread();
    const titles = { 'new-sms': 'New SMS', 'new-chat': 'New internet chat', 'new-group': 'New group' };
    const isNew = current in titles;
    const isSms = current === 'new-sms' || t?.kind === 'sms';
    $('chatName').textContent = titles[current] ?? t?.name ?? 'Select a conversation';
    $('chatTo').hidden = !isNew;
    $('groupSetup').hidden = current !== 'new-group';
    $('groupMembers').textContent = picked.map((p) => p.name).join(', ');
    $('sendForm').hidden = current === 'new-group' || current === null;
    $('bubbles').replaceChildren(...(t?.messages ?? []).map(bubble));
    $('bubbles').scrollTop = $('bubbles').scrollHeight;
    $('callThread').hidden = !(t?.kind === 'sms' && t.canReply);
    $('smsText').placeholder = isSms ? 'Text message (SMS)' : 'Internet message';
    $('smsSend').textContent = isSms ? 'Send SMS' : 'Send';
    $('smsSend').className = isSms ? 'sms' : 'internet';
    $('smsSend').disabled = sending || (isSms ? !sms?.canSend || (!isNew && !t?.canReply) : Boolean(internet.error));
  }

  function open(key) {
    statusHeld = false;
    if (key !== current) $('smsText').value = ''; // a draft must not follow into another conversation
    current = key;
    if (key?.startsWith('new')) $('chatTo').value = '';
    picked = [];
    render();
  }

  async function attempt(work) {
    try {
      await work();
    } catch (err) {
      statusHeld = true;
      $('smsStatus').textContent = errorText(err);
    }
  }

  $('callThread').onclick = () => attempt(async () => {
    await window.calls.dial(thread().address);
    toast(`Calling ${thread().name} on your phone…`);
  });

  document.addEventListener('compose-sms', ({ detail }) => {
    showTab('messages');
    const existing = threads().find((t) => t.kind === 'sms' && t.address && phoneDigits(t.address) === phoneDigits(detail.phone));
    if (existing) return open(existing.key);
    open('new-sms');
    $('chatTo').value = `${detail.name} (${detail.phone})`;
    $('smsText').focus();
  });
  const phoneDigits = (n) => n.replace(/\D/g, '').slice(-10);

  $('newSms').onclick = () => open('new-sms');
  $('newChat').onclick = () => open('new-chat');
  $('newGroup').onclick = () => open('new-group');

  $('addMember').onclick = () => {
    const typed = $('chatTo').value.trim();
    if (typed) picked.push(person(typed));
    $('chatTo').value = '';
    renderChat();
  };

  $('createGroup').onclick = () => attempt(async () => {
    const id = await window.chat.createGroup($('groupName').value, picked);
    $('groupName').value = '';
    open(`net:${id}`);
  });

  $('sendForm').onsubmit = async (e) => {
    e.preventDefault();
    const body = $('smsText').value;
    const typed = $('chatTo').value.trim();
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
        const id = t?.id ?? (await window.chat.createDirect(person(typed)));
        await window.chat.send(id, body);
        current = `net:${id}`;
      }
      $('smsText').value = '';
    });
    sending = false;
    // Redraw the conversation without overwriting the status line.
    render();
  };

  function suggestNumbers({ people }) {
    numbers = new Map(people.flatMap((p) => p.phones.map((n) => [`${p.name} (${n})`, { name: p.name, phone: n }])));
    $('contactNumbers').replaceChildren(...[...numbers.keys()].map((label) => {
      const option = el('option');
      option.value = label;
      return option;
    }));
  }

  const setSms = (next) => { sms = next; render(); };
  const setInternet = (next) => { internet = next; render(); };
  window.sms.onChange(setSms);
  window.sms.get().then(setSms);
  window.chat.onChange(setInternet);
  window.chat.get().then(setInternet);
  window.contactsApi.onChange(suggestNumbers);
  window.contactsApi.get().then(suggestNumbers);
})();
