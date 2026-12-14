function row(item: NotificationItem): HTMLLIElement {
  const body = document.createElement('div');
  const time = new Date(item.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  body.append(el('small', `${item.app} · ${time}`), el('br'), el('strong', item.title), el('p', item.text));
  const li = document.createElement('li');
  li.append(avatar(item.app), body);
  if (item.clearable) {
    const button = el('button', 'Clear');
    button.onclick = () => window.bridge.dismiss(item.key);
    li.append(button);
  }
  return li;
}

function render(state: PhoneState): void {
  $('clearAll').hidden = !state.items.some((i) => i.clearable);
  $('list').replaceChildren(...state.items.map(row));
}

$('clearAll').onclick = () => window.bridge.dismissAll();
window.bridge.onState(render);
window.bridge.getState().then(render);
