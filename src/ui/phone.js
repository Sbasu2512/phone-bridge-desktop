// The Phone page: scan the QR code, name the phone, unlink it. Also keeps the sidebar status and locks.
let confirmingUnlink;

async function showPairing() {
  const pairing = await window.bridge.getPairing();
  $('qr').hidden = !pairing;
  $('hint').textContent = pairing
    ? `This PC is ${pairing.host}:${pairing.port} on your network.`
    : 'No network found. Connect this PC to Wi-Fi.';
  if (pairing) $('qr').src = pairing.qr;
}

function renderLink(link) {
  setLinked(link.linked);
  const label = link.name || link.device || 'phone';
  $('connection').classList.toggle('on', link.connected);
  $('status').textContent = !link.linked ? 'No phone linked' : link.connected ? `Connected: ${label}` : `${label} · offline`;
  $('pairing').hidden = link.linked;
  $('linked').hidden = !link.linked;
  $('phoneSub').textContent = link.linked
    ? 'This phone is linked. Everything in the other sections comes from it.'
    : 'Link your phone to see its notifications, messages, calls, contacts and calendar here.';
  if (!link.linked) showPairing();
  else {
    $('phoneName').textContent = label;
    $('phoneModel').textContent = link.device && link.device !== label ? `Phone reports: ${link.device}` : '';
    $('phoneState').textContent = link.connected ? 'Online' : 'Offline';
    $('phoneState').className = `chip ${link.connected ? 'sms' : 'idle'}`;
    if (document.activeElement !== $('nameForm').name) $('nameForm').name.value = label;
  }
  confirmingUnlink = false;
  $('unlink').textContent = 'Unlink';
}

$('nameForm').onsubmit = async (event) => {
  event.preventDefault();
  try {
    await window.link.rename($('nameForm').name.value);
    $('phoneNote').textContent = 'Saved.';
  } catch (err) {
    $('phoneNote').textContent = errorText(err);
  }
};

$('unlink').onclick = async () => {
  if (!confirmingUnlink) {
    confirmingUnlink = true;
    $('unlink').textContent = 'Click again to unlink';
    return;
  }
  try {
    await window.link.unlink();
    $('phoneNote').textContent = '';
    toast('Phone unlinked.');
  } catch (err) {
    $('phoneNote').textContent = errorText(err);
  }
};

window.link.onChange(renderLink);
window.link.get().then(renderLink);
// The QR code changes when the token is replaced, so ask again after a state change while unlinked.
window.bridge.onState(() => { if (!$('pairing').hidden) showPairing(); });
