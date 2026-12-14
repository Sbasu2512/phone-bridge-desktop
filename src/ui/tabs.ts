// Shared helpers, then tab switching. Remote content is only ever set through textContent.
// The page element with this id, typed as the element it is. A missing element is a bug in the page, so it throws.
function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

// A named field of a form (form.name would clash with the form's own properties).
function field<T extends HTMLElement = HTMLInputElement>(form: HTMLFormElement, name: string): T {
  const node = form.elements.namedItem(name);
  if (!node) throw new Error(`Missing field ${name}`);
  return node as unknown as T;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

const errorText = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const initials = (name: string): string =>
  (name.match(/[\p{L}\p{N}]+/gu) ?? ['?']).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

// A round badge with initials, tinted by name so each person keeps their colour.
function avatar(name: string): HTMLSpanElement {
  const node = el('span', initials(name));
  node.className = 'avatar';
  node.setAttribute('aria-hidden', 'true');
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) % 360;
  node.style.setProperty('--hue', String(hash));
  return node;
}

let toastTimer: number | undefined;
function toast(text: string): void {
  const node = $('toast');
  node.textContent = text;
  node.hidden = !text;
  clearTimeout(toastTimer);
  if (text) toastTimer = window.setTimeout(() => { node.hidden = true; }, 4000);
}

let phoneLinked = false;

// Without a linked phone there is nobody's data to show, so those sections are switched off.
function setLinked(linked: boolean): void {
  phoneLinked = linked;
  for (const tab of document.querySelectorAll<HTMLButtonElement>('nav button[data-needs-phone]')) {
    tab.disabled = !linked;
    tab.title = linked ? '' : 'Link a phone first';
  }
  const current = document.querySelector<HTMLButtonElement>('nav button.active');
  if (!linked && current?.dataset.needsPhone !== undefined) showTab('phone');
}

function showTab(name: string): void {
  const target = document.querySelector<HTMLButtonElement>(`nav button[data-tab="${name}"]`);
  if (!phoneLinked && target?.dataset.needsPhone !== undefined) return;
  for (const other of document.querySelectorAll<HTMLButtonElement>('nav button')) {
    other.classList.toggle('active', other.dataset.tab === name);
  }
  for (const page of document.querySelectorAll<HTMLElement>('main')) page.hidden = page.id !== name;
}

for (const tab of document.querySelectorAll<HTMLButtonElement>('nav button')) tab.onclick = () => showTab(tab.dataset.tab ?? '');
