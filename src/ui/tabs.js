// Shared helpers, then tab switching. Remote content is only ever set through textContent.
const $ = (id) => document.getElementById(id);

function el(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

const errorText = (err) => err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const initials = (name) =>
  (name.match(/[\p{L}\p{N}]+/gu) ?? ['?']).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

// A round badge with initials, tinted by name so each person keeps their colour.
function avatar(name) {
  const node = el('span', initials(name));
  node.className = 'avatar';
  node.setAttribute('aria-hidden', 'true');
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) % 360;
  node.style.setProperty('--hue', hash);
  return node;
}

let toastTimer;
function toast(text) {
  const node = $('toast');
  node.textContent = text;
  node.hidden = !text;
  clearTimeout(toastTimer);
  if (text) toastTimer = setTimeout(() => { node.hidden = true; }, 4000);
}

let phoneLinked = false;

// Without a linked phone there is nobody's data to show, so those sections are switched off.
function setLinked(linked) {
  phoneLinked = linked;
  for (const tab of document.querySelectorAll('nav button[data-needs-phone]')) {
    tab.disabled = !linked;
    tab.title = linked ? '' : 'Link a phone first';
  }
  const current = document.querySelector('nav button.active');
  if (!linked && current?.dataset.needsPhone !== undefined) showTab('phone');
}

function showTab(name) {
  const target = document.querySelector(`nav button[data-tab="${name}"]`);
  if (!phoneLinked && target?.dataset.needsPhone !== undefined) return;
  for (const other of document.querySelectorAll('nav button')) {
    other.classList.toggle('active', other.dataset.tab === name);
  }
  for (const page of document.querySelectorAll('main')) page.hidden = page.id !== name;
}

for (const tab of document.querySelectorAll('nav button')) tab.onclick = () => showTab(tab.dataset.tab);
