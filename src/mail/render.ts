// Turns an email into a document that is safe to show inside a sandboxed frame.
// Defence in depth: dangerous tags are removed here, the frame has no scripts and no same-origin access, and a
// content policy blocks every network request (so tracking pictures cannot load) unless the person allows pictures.
const REMOVE = /<\s*(script|iframe|object|embed|form|link|base|meta)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>|<\s*(script|iframe|object|embed|form|link|base|meta)\b[^>]*\/?>/gi;
const EVENT_HANDLERS = /\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
const JS_URLS = /(href|src|action)\s*=\s*(["']?)\s*javascript:[^"'>\s]*\2/gi;

export function cleanHtml(html: string): string {
  return html.replace(REMOVE, '').replace(EVENT_HANDLERS, '').replace(JS_URLS, '$1="#"');
}

export const asksForRemoteImages = (html: string): boolean =>
  /(<img\b[^>]*\ssrc\s*=\s*["']?\s*https?:|url\(\s*["']?https?:)/i.test(html);

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

// Dark mode: invert the whole mail, then invert pictures back so photos keep their colours.
const DARK = 'html{background:#fff;filter:invert(1) hue-rotate(180deg)}img,video,picture,svg{filter:invert(1) hue-rotate(180deg)}';

export function buildDocument({ html, text, dark, remoteImages }: { html: string | null; text: string; dark: boolean; remoteImages: boolean }): string {
  const img = remoteImages ? "data: cid: https: http:" : 'data: cid:';
  const body = html ? cleanHtml(html) : `<pre style="white-space:pre-wrap;font:inherit">${escapeHtml(text)}</pre>`;
  return `<!doctype html><html><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${img}; style-src 'unsafe-inline'; font-src data:">`
    + `<base target="_blank"><meta name="color-scheme" content="light">`
    + `<style>body{margin:16px;font:14px/1.5 system-ui,sans-serif;color:#222;background:#fff;overflow-wrap:anywhere}`
    + `img{max-width:100%;height:auto}table{max-width:100%}a{color:#1a56c4}${dark ? DARK : ''}</style>`
    + `</head><body>${body}</body></html>`;
}
