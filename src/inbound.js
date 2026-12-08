import PostalMime from 'postal-mime';
import { bareId, htmlToText, idDomain, now, parseRefs, safeFilename, snippetOf } from './util.js';

const fmtAddr = (a) => (a?.address ? a.address : null);
const addrList = (list) =>
  (list || [])
    .flatMap((a) => (a.group ? a.group : [a]))
    .map(fmtAddr)
    .filter(Boolean)
    .join(', ') || null;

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

/** Parses and stores one inbound message. Returns the new row id, or the existing one on redelivery. */
export async function storeInbound(env, raw, envelope = {}) {
  const parsed = await PostalMime.parse(raw);
  const messageId = bareId(parsed.messageId) || `local-${crypto.randomUUID()}@${idDomain(env)}`;

  const existing = await env.DB.prepare(`SELECT id FROM messages WHERE direction = 'in' AND message_id = ?`)
    .bind(messageId)
    .first();
  if (existing) return existing.id;

  const inReplyTo = bareId(parsed.inReplyTo);
  const refs = parseRefs(parsed.references);
  const threadId = (await resolveThread(env, inReplyTo, refs)) || messageId;

  const day = now().slice(0, 10);
  const rawKey = `raw/${day}/${crypto.randomUUID()}.eml`;
  await env.MAIL.put(rawKey, raw, { httpMetadata: { contentType: 'message/rfc822' } });

  const text = parsed.text || htmlToText(parsed.html);
  const attachments = parsed.attachments || [];

  const { meta } = await env.DB.prepare(
    `INSERT INTO messages (folder, direction, status, thread_id, message_id, in_reply_to, refs,
                           from_addr, from_name, to_addrs, cc_addrs, reply_to, subject, snippet,
                           text_body, html_body, raw_key, has_attachments, is_read, created_at, updated_at)
     VALUES ('inbox', 'in', 'ok', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  )
    .bind(
      threadId,
      messageId,
      inReplyTo,
      refs.join(' ') || null,
      parsed.from?.address || envelope.from || null,
      parsed.from?.name || null,
      addrList(parsed.to) || envelope.to || null,
      addrList(parsed.cc),
      addrList(parsed.replyTo),
      parsed.subject || '',
      snippetOf(text),
      text || null,
      parsed.html || null,
      rawKey,
      attachments.some((a) => a.disposition !== 'inline' || !a.contentId) ? 1 : 0,
      now(),
      now(),
    )
    .run();
  const id = meta.last_row_id;

  for (const a of attachments) {
    const key = `att/${crypto.randomUUID()}`;
    const contentType = a.mimeType || 'application/octet-stream';
    await env.MAIL.put(key, a.content, { httpMetadata: { contentType } });
    await env.DB.prepare(
      `INSERT INTO attachments (message_id, r2_key, filename, content_type, size, disposition, content_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        key,
        safeFilename(a.filename || (a.contentId ? 'inline' : 'attachment')),
        contentType,
        a.content?.byteLength ?? 0,
        a.disposition === 'inline' && a.contentId ? 'inline' : 'attachment',
        a.contentId ? bareId(a.contentId) : null,
      )
      .run();
  }
  return id;
}

/** Workers `email` handler: store a copy, then keep delivering to the existing inbox. */
export async function handleEmail(message, env) {
  const raw = await new Response(message.raw).arrayBuffer();
  let stored = false;
  try {
    await storeInbound(env, raw, { from: message.from, to: message.to });
    stored = true;
  } catch (err) {
    console.error('Failed to store inbound message:', err);
  }
  if (env.FORWARD_TO) {
    try {
      await message.forward(env.FORWARD_TO);
    } catch (err) {
      // e.g. FORWARD_TO isn't a verified destination yet. The message is safe in the mailbox.
      console.error(`Failed to forward to ${env.FORWARD_TO}:`, err);
      if (!stored) throw err;
    }
  }
  // Nothing kept it: fail the delivery so the sending server retries later.
  if (!stored && !env.FORWARD_TO) throw new Error('Could not store message');
}
