import PostalMime from 'postal-mime';
import {
  MAX_ROW_BYTES,
  bareId,
  clipBytes,
  htmlToText,
  idDomain,
  now,
  parseRefs,
  rowBytes,
  safeFilename,
  snippetOf,
} from './util.js';

// Far beyond real mail. Together they keep the headers to about half a row, whatever a sender puts in them.
const MAX_ADDRS_BYTES = 300_000; // To and Cc, each
const MAX_HEADER_BYTES = 50_000; // everything else, each

// type/subtype as RFC 6838 allows it. R2 could refuse anything stranger, and with it the whole message.
const MIME_TYPE = /^[a-z0-9][\w!#$&^.+-]{0,126}\/[a-z0-9][\w!#$&^.+-]{0,126}$/i;

const ORIGINAL_NAME = 'full-message.eml';
const TOO_LARGE_NOTICE = `\n\n[This message is too large to show in full. The complete original is attached as ${ORIGINAL_NAME}.]`;

const fmtAddr = (a) => (a?.address ? a.address : null);
const addrList = (list) =>
  (list || [])
    .flatMap((a) => (a.group ? a.group : [a]))
    .map(fmtAddr)
    .filter(Boolean)
    .join(', ') || null;

/** Clips a separated list after a whole item: half an address could be someone else's. */
function clipList(s, separator, max) {
  const clipped = clipBytes(s, max);
  return clipped === s ? s : clipped.slice(0, Math.max(clipped.lastIndexOf(separator), 0));
}

/**
 * Cuts a message down to what one D1 row can hold: oversized headers are clipped, then the HTML body is
 * dropped, then the text is clipped. Returns the row and whether anything had to go.
 */
function fitRow(full) {
  const row = { ...full };
  for (const k of Object.keys(row)) {
    if (k === 'text_body' || k === 'html_body' || !row[k]) continue;
    if (k === 'to_addrs' || k === 'cc_addrs') row[k] = clipList(row[k], ', ', MAX_ADDRS_BYTES) || null;
    else if (k === 'reply_to') row[k] = clipList(row[k], ', ', MAX_HEADER_BYTES) || null;
    else if (k === 'refs') row[k] = clipList(row[k], ' ', MAX_HEADER_BYTES) || null;
    else row[k] = clipBytes(row[k], MAX_HEADER_BYTES);
  }
  if (rowBytes(row) > MAX_ROW_BYTES) {
    row.html_body = null;
    const room = MAX_ROW_BYTES - rowBytes({ ...row, text_body: TOO_LARGE_NOTICE });
    row.text_body = clipBytes(full.text_body || '', room) + TOO_LARGE_NOTICE;
  }
  return { row, cut: Object.keys(row).some((k) => row[k] !== full[k]) };
}

/**
 * Whether the From address is genuine, by the DMARC check Email Routing made: 'pass', 'fail', 'none' (the
 * domain has no DMARC policy to check) or null if it isn't known. Email Routing puts its own
 * Authentication-Results header above any that came with the message, and only that one counts.
 * https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#authentication-results
 */
export function dmarcResult(header) {
  // Quoted strings and comments can repeat the sender's own text, so they're dropped first.
  let plain = '';
  let quoted = false;
  let depth = 0;
  const text = String(header || '').slice(0, 4000);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') i++;
    else if (ch === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (!depth) plain += ch;
  }
  // Several headers arrive as one, joined by commas. Each starts with the name of the server that wrote it.
  const [first] = plain.split(/,(?=\s*[\w.-]+(?:\s+\d+)?\s*;)/);
  const [server, ...results] = first.split(';').map((s) => s.trim().toLowerCase());
  if (server.split(/\s/)[0] !== 'mx.cloudflare.net') return null;
  const verdicts = results.map((r) => r.match(/^dmarc\s*=\s*([a-z]+)/)?.[1]).filter(Boolean);
  return ['fail', 'none', 'pass'].find((v) => verdicts.includes(v)) ?? null;
}

/** Finds the thread an inbound message belongs to via In-Reply-To / References. */
export async function resolveThread(env, inReplyTo, refs) {
  const candidates = [...new Set([inReplyTo, ...refs.slice().reverse()].filter(Boolean))].slice(0, 50);
  if (!candidates.length) return null;
  const placeholders = candidates.map(() => '?').join(',');
  const row = await env.DB.prepare(
    `SELECT thread_id FROM messages WHERE message_id IN (${placeholders}) ORDER BY id DESC LIMIT 1`,
  )
    .bind(...candidates)
    .first();
  return row?.thread_id ?? null;
}

const IDENTITY_HEADERS = new Set([
  'from', 'sender', 'reply-to', 'to', 'cc', 'subject', 'date', 'in-reply-to', 'references',
  'content-type', 'content-transfer-encoding', 'content-disposition',
]);
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Identifies a message by what it says. A Message-ID alone isn't enough: anyone who has seen one can send
 * other mail under it, and the real message would then be skipped as a redelivery. Headers that servers
 * add on the way, such as Received, differ between deliveries and are left out.
 */
async function fingerprintOf(raw, headers) {
  const bytes = new Uint8Array(raw);
  let body = bytes.length;
  for (let i = bytes.indexOf(10); i >= 0; i = bytes.indexOf(10, i + 1)) {
    const next = bytes[i + 1] === 13 ? i + 2 : i + 1;
    if (bytes[next] === 10) {
      body = next + 1;
      break;
    }
  }
  const identity = JSON.stringify([
    hex(await crypto.subtle.digest('SHA-256', bytes.subarray(body))),
    ...headers.filter((h) => IDENTITY_HEADERS.has(h.key)).map((h) => [h.key, h.value]),
  ]);
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity)));
}

/**
 * Parses and stores one inbound message with its attachments, all or nothing: redeliveries are skipped
 * once the row exists, so it must never exist without the rest. Returns the new row id, or the existing
 * one on redelivery.
 */
export async function storeInbound(env, raw, envelope = {}) {
  const parsed = await PostalMime.parse(raw);
  // Clipped here as well as in fitRow, so a redelivery is still recognised.
  const messageId = clipBytes(bareId(parsed.messageId) || `local-${crypto.randomUUID()}@${idDomain(env)}`, MAX_HEADER_BYTES);

  const fingerprint = await fingerprintOf(raw, parsed.headers || []);

  const existing = await env.DB.prepare(`SELECT id FROM messages WHERE direction = 'in' AND message_id = ? AND fingerprint = ?`)
    .bind(messageId, fingerprint)
    .first();
  if (existing) return existing.id;

  const inReplyTo = bareId(parsed.inReplyTo);
  const refs = parseRefs(parsed.references);
  const threadId = (await resolveThread(env, inReplyTo, refs)) || messageId;

  const day = now().slice(0, 10);
  const rawKey = `raw/${day}/${crypto.randomUUID()}.eml`;

  const text = parsed.text || htmlToText(parsed.html);
  const { row, cut } = fitRow({
    thread_id: threadId,
    message_id: messageId,
    in_reply_to: inReplyTo,
    refs: refs.join(' ') || null,
    from_addr: parsed.from?.address || envelope.from || null,
    from_name: parsed.from?.name || null,
    to_addrs: addrList(parsed.to) || envelope.to || null,
    cc_addrs: addrList(parsed.cc),
    reply_to: addrList(parsed.replyTo),
    subject: parsed.subject || '',
    snippet: snippetOf(text),
    text_body: text || null,
    html_body: parsed.html || null,
  });
  const attachments = parsed.attachments || [];
  // A copy of its own, separate from raw_key, so it's deleted and forwarded like any other attachment.
  if (cut) attachments.unshift({ filename: ORIGINAL_NAME, mimeType: 'message/rfc822', disposition: 'attachment', content: raw });

  const files = attachments.map((a) => ({
    r2_key: `att/${crypto.randomUUID()}`,
    // safeFilename can cut an emoji in half, which isn't valid text to store.
    filename: safeFilename(a.filename || (a.contentId ? 'inline' : 'attachment')).toWellFormed(),
    content_type: MIME_TYPE.test(a.mimeType) ? a.mimeType : 'application/octet-stream',
    size: a.content?.byteLength ?? 0,
    disposition: a.disposition === 'inline' && a.contentId ? 'inline' : 'attachment',
    content_id: a.contentId ? clipBytes(bareId(a.contentId), 1000) : null,
  }));

  const insertMessage = env.DB.prepare(
    `INSERT INTO messages (folder, direction, status, thread_id, message_id, fingerprint, dmarc, in_reply_to, refs,
                           from_addr, from_name, to_addrs, cc_addrs, reply_to, subject, snippet,
                           text_body, html_body, raw_key, has_attachments, is_read, created_at, updated_at)
     VALUES ('inbox', 'in', 'ok', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  )
    .bind(
      row.thread_id,
      row.message_id,
      fingerprint,
      dmarcResult(envelope.authResults),
      row.in_reply_to,
      row.refs,
      row.from_addr,
      row.from_name,
      row.to_addrs,
      row.cc_addrs,
      row.reply_to,
      row.subject,
      row.snippet,
      row.text_body,
      row.html_body,
      rawKey,
      attachments.some((a) => a.disposition !== 'inline' || !a.contentId) ? 1 : 0,
      now(),
      now(),
    );
  // One statement however many files there are: D1 limits the queries per delivery.
  const insertFiles = env.DB.prepare(
    `INSERT INTO attachments (message_id, r2_key, filename, content_type, size, disposition, content_id)
     SELECT (SELECT id FROM messages WHERE direction = 'in' AND message_id = ? AND fingerprint = ?),
            value ->> 'r2_key', value ->> 'filename', value ->> 'content_type', value ->> 'size',
            value ->> 'disposition', value ->> 'content_id'
       FROM json_each(?) ORDER BY key`,
  ).bind(messageId, fingerprint, JSON.stringify(files));

  const keys = [];
  const put = (key, content, contentType) => {
    keys.push(key); // first, in case the object is stored but the reply is lost
    return env.MAIL.put(key, content, { httpMetadata: { contentType } });
  };
  try {
    await put(rawKey, raw, 'message/rfc822');
    for (const [i, f] of files.entries()) await put(f.r2_key, attachments[i].content, f.content_type);
    const [{ meta }] = await env.DB.batch([insertMessage, insertFiles]); // one transaction
    return meta.last_row_id;
  } catch (err) {
    // Look before deleting: the rows may have been written with only the reply lost, or the same message
    // may have been delivered twice at once. If the lookup fails too, the objects are kept.
    const saved = await env.DB.prepare(
      `SELECT id, raw_key FROM messages WHERE direction = 'in' AND message_id = ? AND fingerprint = ?`,
    )
      .bind(messageId, fingerprint)
      .first();
    if (saved?.raw_key !== rawKey) {
      await env.MAIL.delete(keys).catch((e) => console.error('Failed to clean up after an unstored message:', e));
    }
    if (!saved) throw err;
    return saved.id;
  }
}

/** Workers `email` handler: store a copy, then keep delivering to the existing inbox. */
export async function handleEmail(message, env) {
  const raw = await new Response(message.raw).arrayBuffer();
  let stored = false;
  try {
    await storeInbound(env, raw, {
      from: message.from,
      to: message.to,
      authResults: message.headers.get('authentication-results'),
    });
    stored = true;
  } catch (err) {
    console.error('Failed to store inbound message:', err);
  }
  if (env.FORWARD_TO) {
    try {
      await message.forward(env.FORWARD_TO);
    } catch (err) {
      // e.g. FORWARD_TO isn't a verified destination yet. The message is safe in the mailbox.
      // The address is a secret, so it stays out of the logs, including one quoted in the error.
      const reason = String(err?.message || err).replaceAll(env.FORWARD_TO, '(FORWARD_TO)');
      console.error('Failed to forward:', reason);
      if (!stored) throw new Error(`Could not store or forward message: ${reason}`);
    }
  }
  // Nothing kept it: fail the delivery so the sending server retries later.
  if (!stored && !env.FORWARD_TO) throw new Error('Could not store message');
}
