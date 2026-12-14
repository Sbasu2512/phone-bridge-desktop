const KINDS: Record<CallKind, [string, string]> = {
  incoming: ['Incoming', ''], outgoing: ['Outgoing', ''], missed: ['Missed', 'missed'],
  rejected: ['Declined', 'missed'], blocked: ['Blocked', 'missed'], voicemail: ['Voicemail', ''], other: ['Call', ''],
};
let allCalls: CallRow[] = [];
let onlyMissed = false;

const duration = (s: number): string =>
  (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`);

function when(time: number): string {
  const d = new Date(time);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / 86_400_000);
  const clock = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (days === 0) return `Today, ${clock}`;
  if (days === 1) return `Yesterday, ${clock}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${clock}`;
}

function callRow(c: CallRow): HTMLLIElement {
  const [label, tone] = KINDS[c.kind] ?? KINDS.other;
  const body = el('div');
  const detail = [label, c.seconds ? duration(c.seconds) : null, when(c.time)].filter(Boolean).join(' · ');
  const line = el('p', detail);
  if (tone) line.className = tone;
  body.append(el('strong', c.name), line);
  if (c.known && c.number) body.append(el('small', c.number));
  const li = el('li');
  const who = el('div');
  who.className = 'who';
  who.append(avatar(c.name), body);
  li.append(who);
  if (c.canCall) {
    const actions = el('div');
    actions.className = 'actions';
    const call = el('button', 'Call');
    call.onclick = async () => {
      try {
        await window.calls.dial(c.number);
        toast(`Calling ${c.name} on your phone…`);
      } catch (err) {
        toast(errorText(err));
      }
    };
    const message = el('button', 'Message');
    message.onclick = () => document.dispatchEvent(new CustomEvent('compose-sms', { detail: { name: c.name, phone: c.number } }));
    actions.append(call, message);
    li.append(actions);
  }
  return li;
}

function renderCalls(data: CallsData | null): void {
  if (!data) {
    $('callsNote').textContent = 'Waiting for the phone…';
    return $('callList').replaceChildren();
  }
  if (!data.permission) {
    $('callsNote').textContent = 'Allow "Call history" in the PhoneBridge app on your phone.';
    return $('callList').replaceChildren();
  }
  allCalls = data.calls;
  const shown = onlyMissed ? allCalls.filter((c) => c.kind === 'missed') : allCalls;
  $('callsNote').textContent = shown.length ? `${shown.length} recent calls from your phone.` : 'No calls to show.';
  $('callList').replaceChildren(...shown.map(callRow));
}

function setFilter(missed: boolean): void {
  onlyMissed = missed;
  $('allCalls').classList.toggle('active-filter', !missed);
  $('missedCalls').classList.toggle('active-filter', missed);
  renderCalls({ permission: true, calls: allCalls });
}
$('allCalls').onclick = () => setFilter(false);
$('missedCalls').onclick = () => setFilter(true);

window.calls.onChange(renderCalls);
window.calls.get().then(renderCalls);
