export const MAX_RECIPIENTS = 50;
export const MAX_SUBJECT = 998;
export const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;
export const MAX_ATTACHMENTS = 32;
// D1 refuses rows over 2,000,000 bytes. The gap leaves room for the small columns and SQLite's own overhead.
export const MAX_ROW_BYTES = 1_900_000;

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });

export const fail = (status, error, extra = {}) => json({ error, ...extra }, status);

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const encoder = new TextEncoder();

/**
 * How many bytes the strings in a row take up in D1, to compare with MAX_ROW_BYTES. Exact up to that
 * limit; a longer string is over it however it encodes, so it isn't copied just to be measured.
 */
export function rowBytes(row) {
  let bytes = 0;
  for (const v of Object.values(row)) {
    if (typeof v === 'string') bytes += v.length > MAX_ROW_BYTES ? v.length : encoder.encode(v).length;
  }
  return bytes;
}

/** The start of a string that fits in `max` bytes of UTF-8, never ending halfway through a character. */
export function clipBytes(s, max) {
  if (s.length * 3 <= max) return s;
  return s.slice(0, encoder.encodeInto(s, new Uint8Array(max)).read);
}

export const isEmail = (s) => EMAIL_RE.test(s);

/**
 * Accepts "a@x.com, Name <b@y.com>" or an array; returns de-duplicated bare addresses (lower-cased domain kept as typed).
 */
export function parseAddressList(value) {
  if (value == null || value === '') return [];
  const items = Array.isArray(value) ? value : String(value).split(/[,;\n]/);
  const out = [];
  for (const raw of items) {
    const s = String(raw).trim();
    if (!s) continue;
    const m = s.match(/<([^>]+)>\s*$/);
    out.push((m ? m[1] : s).trim());
  }
  return [...new Set(out)];
}

export const joinAddrs = (list) => (list && list.length ? list.join(', ') : null);

/** Strips angle brackets and whitespace from a Message-ID. */
export const bareId = (id) => (id ? String(id).trim().replace(/^<|>$/g, '') : null);
export const angle = (id) => (id ? `<${bareId(id)}>` : null);

export function parseRefs(value) {
  if (!value) return [];
  return String(value)
    .split(/[\s,]+/)
    .map(bareId)
    .filter(Boolean);
}

/** List preview of a plain-text body: its own words, without the mail it quotes. */
export function snippetOf(text) {
  return String(text || '')
    .replace(/^>.*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/** The same for mail written in the composer, without the markdown syntax. */
export function markdownSnippet(markdown) {
  return snippetOf(
    String(markdown || '')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/\\([!-/:-@[-`{-~])|!\[[^\]]*\]\([^)]*\)|\[([^\]]+)\]\([^)]+\)|\*\*|__|~~|`/g, (m, escaped, label) => escaped || label || '')
      .replace(/&lt;/g, '<'),
  );
}

export function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Domain used for locally generated Message-IDs and Content-IDs: the sender's own domain. */
export const idDomain = (env) => String(env.FROM_EMAIL || 'localhost').split('@').pop();

export const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

export function withPrefix(prefix, subject) {
  const s = String(subject || '').trim();
  const re = new RegExp(`^${prefix}:\\s`, 'i');
  return re.test(s) ? s : `${prefix}: ${s}`;
}

/** File names are user/sender controlled; keep them printable and short. */
export function safeFilename(name) {
  const cleaned = String(name || 'attachment')
    .replace(/[\u0000-\u001f\u007f"\\/]/g, '_')
    .trim()
    .slice(0, 200);
  return cleaned || 'attachment';
}
