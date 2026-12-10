(() => {
  let data = null;

  const details = (p) => [...p.phones, ...p.emails].join(' · ');

  function card(person) {
    const body = el('div');
    body.append(el('strong', person.name), el('p', details(person)));
    const wrap = el('div');
    wrap.className = 'who';
    wrap.append(avatar(person.name), body);
    return wrap;
  }

  function button(label, action) {
    const node = el('button', label);
    node.onclick = async () => {
      node.disabled = true;
      try {
        await action();
      } catch (err) {
        toast(errorText(err));
      }
      node.disabled = false;
    };
    return node;
  }

  function duplicate({ reason, a, b }) {
    const li = el('li');
    li.append(
      el('small', `Possible duplicate · ${reason}`), card(a), card(b),
      button('Merge', () => window.contactsApi.merge(a.id, b.id)),
      button('Keep both', () => window.contactsApi.keepSeparate(a.id, b.id)),
    );
    li.className = 'duplicate';
    return li;
  }

  function render() {
    const query = $('contactSearch').value.toLowerCase();
    const people = data.people.filter((p) => `${p.name} ${details(p)}`.toLowerCase().includes(query));
    $('contactStatus').textContent = data.permission === false
      ? 'Allow contacts access in the phone app. Showing the last saved copy.'
      : `${data.people.length} contacts · saved in ${data.folder}`;
    // One question at a time per screenful keeps long lists usable.
    $('duplicates').replaceChildren(...data.suggestions.slice(0, 5).map(duplicate));
    $('people').replaceChildren(...people.slice(0, 500).map((p) => {
      const li = el('li');
      li.append(card(p));
      const actions = el('div');
      actions.className = 'actions';
      for (const phone of p.phones.slice(0, 2)) {
        const tag = p.phones.length > 1 ? ` …${phone.replace(/\D/g, '').slice(-4)}` : '';
        actions.append(
          button(`Message${tag}`, async () => {
            document.dispatchEvent(new CustomEvent('compose-sms', { detail: { name: p.name, phone } }));
          }),
          button(`Call${tag}`, async () => {
            await window.calls.dial(phone);
            toast(`Calling ${p.name} on your phone…`);
          }),
        );
      }
      li.append(actions);
      if (p.ids.length > 1) li.append(button('Unmerge', () => window.contactsApi.unmerge(p.ids)));
      return li;
    }));
  }

  const update = (next) => { data = next; render(); };
  $('contactSearch').oninput = render;
  $('contactFolder').onclick = () => window.contactsApi.openFolder();
  window.contactsApi.onChange(update);
  window.contactsApi.get().then(update);
})();
