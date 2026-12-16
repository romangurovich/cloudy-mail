import { renderEmailHtml, markdownToText, plainToMarkdown } from './markdown.js';
import {
  HttpError,
  MAX_ATTACHMENTS,
  MAX_RECIPIENTS,
  MAX_ROW_BYTES,
  MAX_SUBJECT,
  angle,
  bareId,
  idDomain,
  fail,
  isEmail,
  joinAddrs,
  json,
  markdownSnippet,
  now,
  parseAddressList,
  parseRefs,
  rowBytes,
  safeFilename,
  withPrefix,
} from './util.js';

// Attachments are base64-encoded on the wire (+33%); keep the raw total safely under the 25 MiB message cap.
const MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024;
const FOLDERS = ['inbox', 'sent', 'drafts', 'archive', 'trash'];
// Senders decide how long these are, and a list has many rows, so it gets only as much as it can show.
const SUMMARY_COLUMNS = `id, folder, direction, status, substr(from_addr, 1, 320) AS from_addr,
                      substr(from_name, 1, 200) AS from_name, substr(to_addrs, 1, 500) AS to_addrs,
                      substr(subject, 1, ${MAX_SUBJECT}) AS subject, snippet, dmarc,
                      has_attachments, is_read, is_starred, error_code, created_at`;
const LIST_COLUMNS = `thread_id, ${SUMMARY_COLUMNS}`;
// A conversation is sent whole up to this many characters, and the rest of it a message at a time. A
// Worker has 128 MB, and anyone who has been sent one message can add as many as they like.
const MAX_THREAD_CHARS = 8_000_000;
const MAX_THREAD_MESSAGES = 500;
const ROW_CHARS = [
  'text_body', 'html_body', 'markdown', 'to_addrs', 'cc_addrs', 'bcc_addrs', 'reply_to', 'refs',
  'thread_id', 'message_id', 'in_reply_to', 'from_addr', 'from_name', 'subject',
].map((c) => `COALESCE(length(${c}), 0)`).join(' + ');
const SAFE_INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);
// `id ${IN_IDS}` with JSON.stringify(ids) bound to it. D1 allows only 100 bound parameters per query,
// so a list of ids goes in as one JSON array.
const IN_IDS = 'IN (SELECT value FROM json_each(?))';

/* ----------------------------------------------------------------------------------------------- */

async function getMessage(env, id) {
  const msg = await env.DB.prepare('SELECT * FROM messages WHERE id = ?').bind(id).first();
  if (!msg) throw new HttpError(404, 'Message not found.');
  return msg;
}

async function getDraft(env, id) {
  const msg = await getMessage(env, id);
  if (msg.folder !== 'drafts') throw new HttpError(409, 'That message is not a draft.');
  return msg;
}

async function attachmentsFor(env, ids) {
  if (!ids.length) return {};
  const { results } = await env.DB.prepare(
    `SELECT id, message_id, filename, content_type, size, disposition, content_id
       FROM attachments WHERE message_id ${IN_IDS} ORDER BY id`,
  )
    .bind(JSON.stringify(ids))
    .all();
  const byMsg = {};
  for (const a of results) (byMsg[a.message_id] ||= []).push(a);
  return byMsg;
}

async function deleteMessages(env, rows) {
  if (!rows.length) return;
  const ids = JSON.stringify(rows.map((r) => r.id));
  const { results: atts } = await env.DB.prepare(`SELECT r2_key FROM attachments WHERE message_id ${IN_IDS}`).bind(ids).all();
  const keys = [...atts.map((a) => a.r2_key), ...rows.map((r) => r.raw_key).filter(Boolean)];
  for (let i = 0; i < keys.length; i += 1000) await env.MAIL.delete(keys.slice(i, i + 1000));
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM attachments WHERE message_id ${IN_IDS}`).bind(ids),
    env.DB.prepare(`DELETE FROM messages WHERE id ${IN_IDS}`).bind(ids),
  ]);
}

/**
 * A message's body as markdown, for quoting. Mail written here already is markdown; received mail is
 * plain text, escaped so it can't pick up formatting or inject markup into the reply.
 */
function bodyAsMarkdown(msg) {
  if (msg.markdown) return msg.markdown.replace(/!\[([^\]]*)\]\([^)]*\)/g, '\\[image: $1]').trim();
  return plainToMarkdown(msg.text_body);
}

const quote = (markdown) =>
  markdown
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');

function fmtDate(iso) {
  return new Date(iso).toUTCString().replace(' GMT', ' UTC');
}

/* ----------------------------------------------------------------------------------------------- */
/* Lists, threads, flags                                                                           */

async function listMessages(env, url) {
  const folder = url.searchParams.get('folder') || 'inbox';
  const q = (url.searchParams.get('q') || '').trim();
  const before = parseInt(url.searchParams.get('before') || '0', 10) || 0;
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 1), 200);

  const where = [];
  const args = [];
  if (folder === 'starred') where.push(`is_starred = 1 AND folder != 'trash'`);
  else if (folder === 'all') where.push(`folder != 'trash'`);
  else if (FOLDERS.includes(folder)) {
    where.push('folder = ?');
    args.push(folder);
  } else throw new HttpError(400, 'Unknown folder.');

  if (q) {
    // Not LIKE: D1 caps its patterns at 50 bytes. SQLite's lower() only folds ASCII, so it has to fold
    // both sides; lower-casing q in JS would stop "É" from matching itself.
    const cols = ['subject', 'from_addr', 'from_name', 'to_addrs', 'cc_addrs', 'text_body', 'markdown'];
    where.push(`(${cols.map((c) => `instr(lower(${c}), lower(?))`).join(' OR ')})`);
    args.push(...cols.map(() => q));
  }
  if (before) {
    where.push('id < ?');
    args.push(before);
  }

  // Folder views show one row per conversation (its newest message in that folder).
  // Search, Drafts and Starred list individual messages.
  const grouped = !q && !['drafts', 'starred'].includes(folder);
  const extra = grouped
    ? `, (SELECT COUNT(*) FROM messages t WHERE t.thread_id = m.thread_id AND t.folder != 'drafts') AS thread_count,
         (SELECT MIN(t.is_read) FROM messages t WHERE t.thread_id = m.thread_id AND t.folder = m.folder) AS thread_read`
    : ', 1 AS thread_count, is_read AS thread_read';
  if (grouped) {
    where.push(`m.id = (SELECT MAX(t.id) FROM messages t WHERE t.thread_id = m.thread_id AND t.folder = m.folder)`);
  }
  const { results } = await env.DB.prepare(
    `SELECT ${LIST_COLUMNS}${extra} FROM messages m WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`,
  )
    .bind(...args, limit + 1)
    .all();
  const more = results.length > limit;
  return json({ messages: results.slice(0, limit), more });
}

async function counts(env) {
  const row = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM messages WHERE folder = 'inbox' AND is_read = 0) AS inbox_unread,
       (SELECT COUNT(*) FROM messages WHERE folder = 'drafts') AS drafts,
       (SELECT COUNT(*) FROM messages WHERE is_starred = 1 AND folder != 'trash') AS starred,
       (SELECT COALESCE(MAX(id), 0) FROM messages) AS latest_id`,
  ).first();
  return json(row);
}

async function contacts(env) {
  const { results } = await env.DB.prepare(
    `SELECT substr(from_addr, 1, 320) AS from_addr, substr(from_name, 1, 200) AS from_name, direction,
            CASE WHEN length(to_addrs) <= 5000 THEN to_addrs END AS to_addrs,
            CASE WHEN length(cc_addrs) <= 5000 THEN cc_addrs END AS cc_addrs
       FROM messages
      WHERE folder != 'drafts' ORDER BY id DESC LIMIT 1000`,
  ).all();
  const me = env.FROM_EMAIL.toLowerCase();
  const seen = new Map();
  const add = (addr, name) => {
    const a = String(addr || '').trim();
    const k = a.toLowerCase();
    if (!a || k === me || !isEmail(a)) return;
    const prev = seen.get(k) || { address: a, name: null, n: 0 };
    prev.n += 1;
    if (name && !prev.name) prev.name = name;
    seen.set(k, prev);
  };
  for (const r of results) {
    if (r.direction === 'in') add(r.from_addr, r.from_name);
    for (const a of parseAddressList([r.to_addrs, r.cc_addrs].filter(Boolean).join(','))) add(a);
  }
  return json({ contacts: [...seen.values()].sort((x, y) => y.n - x.n).slice(0, 300) });
}

/**
 * A message and its conversation, oldest first. Messages beyond the size limit come without their bodies
 * and marked `partial`; `?only=1` gets one of those in full. `older` counts any that are left out.
 */
async function getThread(env, id, url) {
  const msg = await getMessage(env, id);
  let rest = [];
  let older = 0;
  if (url.searchParams.get('only') !== '1') {
    const { results } = await env.DB.prepare(
      `SELECT ${SUMMARY_COLUMNS}, COUNT(*) OVER () AS total, ${ROW_CHARS} AS chars
         FROM messages WHERE thread_id = ? AND folder != 'drafts' AND id != ? ORDER BY id DESC LIMIT ?`,
    )
      .bind(msg.thread_id, id, MAX_THREAD_MESSAGES)
      .all();
    rest = results;
    older = results.length ? results[0].total - results.length : 0;
  }

  // Newest first, since those are the ones that get read.
  let room = MAX_THREAD_CHARS;
  const whole = [];
  for (const m of rest) {
    room -= m.chars;
    if (room < 0) break;
    whole.push(m.id);
  }
  const { results: full } = await env.DB.prepare(`SELECT * FROM messages WHERE id ${IN_IDS}`).bind(JSON.stringify(whole)).all();
  const byId = new Map([msg, ...full].map((m) => [m.id, m]));
  const thread = [msg, ...rest.map(({ total, chars, ...m }) => byId.get(m.id) || { ...m, partial: true })].sort((a, b) => a.id - b.id);

  const atts = await attachmentsFor(env, [...byId.keys()]);
  for (const m of thread) {
    m.attachments = atts[m.id] || [];
    delete m.raw_key;
    delete m.fingerprint;
  }
  return json({ message: msg, thread, older });
}

// Which messages may be put back in each folder.
const RESTORABLE = {
  inbox: (r) => r.direction === 'in',
  sent: (r) => r.direction === 'out' && r.status === 'ok',
  archive: () => true,
  trash: () => true,
};

/**
 * Applies an action to messages. With `scope: 'conversation'` each id stands for its row in a folder list:
 * that message and the older ones of its conversation in the same folder. Anything newer arrived after the
 * list was loaded, so it's left alone, and so are other drafts, since discarding one can't be undone.
 * Returns the messages it changed and the folder each was in, which is what Undo has to put back. Undo is
 * `restore` with that `folder`; without one, mail goes back to Inbox or Sent.
 */
async function bulk(env, body) {
  const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter(Number.isInteger).slice(0, 500);
  if (!ids.length) throw new HttpError(400, 'No messages selected.');
  const { results: rows } = await env.DB.prepare(
    body.scope === 'conversation'
      ? `SELECT DISTINCT t.id, t.folder, t.direction, t.status, t.raw_key
           FROM messages m JOIN messages t ON t.thread_id = m.thread_id AND t.folder = m.folder AND t.id <= m.id
          WHERE m.id ${IN_IDS} AND (t.id = m.id OR t.folder != 'drafts')`
      : `SELECT id, folder, direction, status, raw_key FROM messages WHERE id ${IN_IDS}`,
  )
    .bind(JSON.stringify(ids))
    .all();
  const changed = [];
  const set = async (sql, list = rows) => {
    if (!list.length) return;
    await env.DB.prepare(`UPDATE messages SET ${sql}, updated_at = ? WHERE id ${IN_IDS}`)
      .bind(now(), JSON.stringify(list.map((r) => r.id)))
      .run();
    changed.push(...list.map(({ id, folder }) => ({ id, folder })));
  };

  switch (body.action) {
    case 'read':
      await set('is_read = 1');
      break;
    case 'unread':
      await set('is_read = 0');
      break;
    case 'star':
      await set('is_starred = 1');
      break;
    case 'unstar':
      await set('is_starred = 0');
      break;
    case 'archive':
      await set(`folder = 'archive'`, rows.filter((r) => r.folder !== 'drafts' && r.folder !== 'archive'));
      break;
    case 'trash':
      // Drafts are discarded outright; everything else goes to Trash.
      await deleteMessages(env, rows.filter((r) => r.folder === 'drafts'));
      await set(`folder = 'trash'`, rows.filter((r) => r.folder !== 'drafts' && r.folder !== 'trash'));
      break;
    case 'restore': {
      const folders = body.folder == null ? ['inbox', 'sent'] : [body.folder];
      for (const f of folders) {
        if (typeof f !== 'string' || !Object.hasOwn(RESTORABLE, f)) throw new HttpError(400, "Messages can't be restored to that folder.");
        await set(`folder = '${f}'`, rows.filter((r) => r.folder !== 'drafts' && RESTORABLE[f](r)));
      }
      break;
    }
    case 'delete': // permanent; only from Trash or Drafts
      await deleteMessages(env, rows.filter((r) => r.folder === 'trash' || r.folder === 'drafts'));
      break;
    default:
      throw new HttpError(400, 'Unknown action.');
  }
  return json({ ok: true, changed });
}

async function emptyTrash(env) {
  const { results } = await env.DB.prepare(`SELECT id, raw_key FROM messages WHERE folder = 'trash'`).all();
  for (let i = 0; i < results.length; i += 200) await deleteMessages(env, results.slice(i, i + 200));
  return json({ ok: true, deleted: results.length });
}

/* ----------------------------------------------------------------------------------------------- */
/* Drafts                                                                                          */

async function copyAttachments(env, fromMessageId, toMessageId) {
  const { results } = await env.DB.prepare('SELECT * FROM attachments WHERE message_id = ?').bind(fromMessageId).all();
  for (const a of results) {
    const obj = await env.MAIL.get(a.r2_key);
    if (!obj) continue;
    const key = `att/${crypto.randomUUID()}`;
    await env.MAIL.put(key, obj.body, { httpMetadata: { contentType: a.content_type } });
    await env.DB.prepare(
      `INSERT INTO attachments (message_id, r2_key, filename, content_type, size, disposition, content_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(toMessageId, key, a.filename, a.content_type, a.size, a.disposition, a.content_id)
      .run();
  }
}

async function createDraft(env, body) {
  const me = env.FROM_EMAIL.toLowerCase();
  const mode = body.mode || 'new';
  const d = {
    thread_id: `draft-${crypto.randomUUID()}`,
    in_reply_to: null,
    refs: null,
    to: joinAddrs(parseAddressList(body.to)),
    cc: null,
    subject: '',
    markdown: '',
  };

  let src = null;
  if (mode !== 'new') {
    src = await getMessage(env, Number(body.source_id));
    const srcBody = bodyAsMarkdown(src);
    const who = src.from_name ? `${src.from_name} <${src.from_addr}>` : src.from_addr;

    if (mode === 'reply' || mode === 'reply_all') {
      d.thread_id = src.thread_id;
      d.in_reply_to = src.message_id;
      d.refs = [...parseRefs(src.refs), src.message_id].filter(Boolean).slice(-50).join(' ') || null;
      d.subject = withPrefix('Re', src.subject);
      const replyTarget = src.direction === 'out' ? parseAddressList(src.to_addrs) : parseAddressList(src.reply_to || src.from_addr);
      d.to = joinAddrs(replyTarget);
      if (mode === 'reply_all') {
        const others = parseAddressList([src.to_addrs, src.cc_addrs].filter(Boolean).join(','))
          .filter((a) => a.toLowerCase() !== me && !replyTarget.map((x) => x.toLowerCase()).includes(a.toLowerCase()));
        d.cc = joinAddrs(others);
      }
      d.markdown = `\n\n${plainToMarkdown(`On ${fmtDate(src.created_at)}, ${who} wrote:`)}\n\n${quote(srcBody)}\n`;
    } else if (mode === 'forward') {
      d.subject = withPrefix('Fwd', src.subject);
      const header = [
        '---------- Forwarded message ----------',
        `From: ${who}`,
        `Date: ${fmtDate(src.created_at)}`,
        `Subject: ${src.subject}`,
        `To: ${src.to_addrs || ''}`,
      ];
      d.markdown = `\n\n${plainToMarkdown(header.join('\n'))}\n\n${srcBody}\n`;
    } else {
      throw new HttpError(400, 'Unknown draft mode.');
    }
  }

  if (rowBytes(d) > MAX_ROW_BYTES) {
    throw new HttpError(
      413,
      src
        ? 'The original is too long to quote. Write a new message instead, and attach the original if you need it.'
        : 'This draft is too long to save.',
    );
  }

  const { meta } = await env.DB.prepare(
    `INSERT INTO messages (folder, direction, status, thread_id, in_reply_to, refs, from_addr, from_name,
                           to_addrs, cc_addrs, subject, markdown, snippet, created_at, updated_at)
     VALUES ('drafts', 'out', 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
  )
    .bind(
      d.thread_id,
      d.in_reply_to,
      d.refs,
      env.FROM_EMAIL,
      env.FROM_NAME || null,
      d.to,
      d.cc,
      d.subject,
      d.markdown,
      now(),
      now(),
    )
    .run();
  const id = meta.last_row_id;
  // Forwards carry the original's attachments; replies don't.
  if (src && mode === 'forward') await copyAttachments(env, src.id, id);
  return getThreadDraft(env, id);
}

async function getThreadDraft(env, id) {
  const msg = await getMessage(env, id);
  msg.attachments = (await attachmentsFor(env, [id]))[id] || [];
  delete msg.raw_key;
  return json({ draft: msg });
}

async function saveDraft(env, id, body) {
  const d = await getDraft(env, id);
  const str = (v) => (v == null ? null : String(v));
  const fields = {
    to_addrs: str(body.to),
    cc_addrs: str(body.cc),
    bcc_addrs: str(body.bcc),
    reply_to: str(body.replyTo),
    subject: String(body.subject || '').slice(0, MAX_SUBJECT),
    markdown: String(body.markdown || ''),
  };
  if (rowBytes({ ...d, ...fields }) > MAX_ROW_BYTES) {
    throw new HttpError(413, 'This draft is too long to save. Shorten it, or attach the text as a file.');
  }
  await env.DB.prepare(
    `UPDATE messages SET to_addrs = ?, cc_addrs = ?, bcc_addrs = ?, reply_to = ?, subject = ?, markdown = ?,
                         snippet = ?, updated_at = ?, status = 'draft', error_code = NULL, error_message = NULL
      WHERE id = ?`,
  )
    .bind(
      fields.to_addrs,
      fields.cc_addrs,
      fields.bcc_addrs,
      fields.reply_to,
      fields.subject,
      fields.markdown,
      markdownSnippet(body.markdown),
      now(),
      id,
    )
    .run();
  return json({ ok: true, updated_at: now() });
}

async function uploadAttachments(env, id, request) {
  await getDraft(env, id);
  const form = await request.formData();
  const files = form.getAll('file').filter((f) => typeof f === 'object' && f && 'arrayBuffer' in f);
  if (!files.length) throw new HttpError(400, 'No file uploaded.');
  const inline = form.get('inline') === '1';

  const existing = await env.DB.prepare(
    'SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM attachments WHERE message_id = ?',
  )
    .bind(id)
    .first();
  const incoming = files.reduce((s, f) => s + f.size, 0);
  if (existing.n + files.length > MAX_ATTACHMENTS) throw new HttpError(413, `At most ${MAX_ATTACHMENTS} attachments per message.`);
  if (existing.bytes + incoming > MAX_ATTACHMENT_BYTES) {
    throw new HttpError(413, `Attachments are limited to ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB per message.`);
  }

  const out = [];
  for (const f of files) {
    const key = `att/${crypto.randomUUID()}`;
    const type = f.type || 'application/octet-stream';
    const isInline = inline && type.startsWith('image/');
    await env.MAIL.put(key, f.stream(), { httpMetadata: { contentType: type } });
    const cid = isInline ? `${crypto.randomUUID()}@${idDomain(env)}` : null;
    const { meta } = await env.DB.prepare(
      `INSERT INTO attachments (message_id, r2_key, filename, content_type, size, disposition, content_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(id, key, safeFilename(f.name), type, f.size, isInline ? 'inline' : 'attachment', cid)
      .run();
    out.push({
      id: meta.last_row_id,
      message_id: id,
      filename: safeFilename(f.name),
      content_type: type,
      size: f.size,
      disposition: isInline ? 'inline' : 'attachment',
      content_id: cid,
    });
  }
  return json({ attachments: out });
}

async function deleteAttachment(env, attId) {
  const a = await env.DB.prepare(
    `SELECT a.id, a.r2_key FROM attachments a JOIN messages m ON m.id = a.message_id
      WHERE a.id = ? AND m.folder = 'drafts'`,
  )
    .bind(attId)
    .first();
  if (!a) throw new HttpError(404, 'Attachment not found on a draft.');
  await env.MAIL.delete(a.r2_key);
  await env.DB.prepare('DELETE FROM attachments WHERE id = ?').bind(attId).run();
  return json({ ok: true });
}

async function serveAttachment(env, attId, url) {
  const a = await env.DB.prepare('SELECT * FROM attachments WHERE id = ?').bind(attId).first();
  if (!a) return fail(404, 'Attachment not found.');
  const obj = await env.MAIL.get(a.r2_key);
  if (!obj) return fail(404, 'Attachment content is missing.');
  const inline = url.searchParams.get('download') !== '1' && SAFE_INLINE_TYPES.has(a.content_type);
  const name = encodeURIComponent(a.filename);
  return new Response(obj.body, {
    headers: {
      'content-type': inline ? a.content_type : 'application/octet-stream',
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${name}`,
      'content-length': String(obj.size),
      'x-content-type-options': 'nosniff',
      // Mail content is untrusted: never let it run as part of this origin.
      'content-security-policy': 'sandbox',
      'cache-control': 'private, max-age=3600',
    },
  });
}

async function cidMapFor(env, id) {
  const { results } = await env.DB.prepare(
    `SELECT id, content_id FROM attachments WHERE message_id = ? AND content_id IS NOT NULL`,
  )
    .bind(id)
    .all();
  return Object.fromEntries(results.map((a) => [a.content_id, `/api/attachments/${a.id}`]));
}

async function renderPreview(env, body) {
  const cidMap = body.draft_id ? await cidMapFor(env, Number(body.draft_id)) : {};
  return json({ html: renderEmailHtml(body.markdown || '', { cidMap }) });
}

/* ----------------------------------------------------------------------------------------------- */
/* Sending                                                                                         */

function validateDraft(d) {
  const to = parseAddressList(d.to_addrs);
  const cc = parseAddressList(d.cc_addrs);
  const bcc = parseAddressList(d.bcc_addrs);
  const replyTo = parseAddressList(d.reply_to)[0] || '';
  const errors = [];
  if (!to.length) errors.push('Add at least one recipient in To.');
  const all = [...to, ...cc, ...bcc];
  const bad = all.filter((a) => !isEmail(a));
  if (bad.length) errors.push(`Invalid address(es): ${bad.join(', ')}`);
  if (all.length > MAX_RECIPIENTS) errors.push(`Too many recipients (${all.length}); the limit is ${MAX_RECIPIENTS}.`);
  if (replyTo && !isEmail(replyTo)) errors.push(`Invalid Reply-To address: ${replyTo}`);
  if (!String(d.subject || '').trim()) errors.push('Add a subject.');
  if (!String(d.markdown || '').trim()) errors.push('The message is empty.');
  return { errors, to, cc, bcc, replyTo };
}

async function sendDraft(env, id, user) {
  const d = await getDraft(env, id);
  const { errors, to, cc, bcc, replyTo } = validateDraft(d);
  if (errors.length) throw new HttpError(400, errors.join(' '), { errors });

  const { results: atts } = await env.DB.prepare('SELECT * FROM attachments WHERE message_id = ? ORDER BY id').bind(id).all();
  const markdown = d.markdown;
  const html = renderEmailHtml(markdown);
  const text = markdownToText(markdown);
  // Sent mail keeps all three versions of the body in one row. Find out now, not after it has gone out.
  if (rowBytes({ ...d, html_body: html, text_body: text }) > MAX_ROW_BYTES) {
    throw new HttpError(413, 'This message is too long to send. Shorten it, or attach the text as a file.');
  }

  const attachments = [];
  for (const a of atts) {
    const obj = await env.MAIL.get(a.r2_key);
    if (!obj) throw new HttpError(500, `Attachment ${a.filename} is missing from storage.`);
    const referenced = a.content_id && markdown.includes(`cid:${a.content_id}`);
    attachments.push({
      content: await obj.arrayBuffer(),
      filename: a.filename,
      type: a.content_type,
      disposition: referenced ? 'inline' : 'attachment',
      ...(referenced ? { contentId: a.content_id } : {}),
    });
  }

  const payload = {
    from: env.FROM_NAME ? { email: env.FROM_EMAIL, name: env.FROM_NAME } : env.FROM_EMAIL,
    to,
    subject: d.subject.trim(),
    html,
    text,
  };
  if (cc.length) payload.cc = cc;
  if (bcc.length) payload.bcc = bcc;
  if (replyTo) payload.replyTo = replyTo;
  if (attachments.length) payload.attachments = attachments;
  if (d.in_reply_to) {
    payload.headers = {
      'In-Reply-To': angle(d.in_reply_to),
      References: [...parseRefs(d.refs)].map(angle).join(' ') || angle(d.in_reply_to),
    };
  }

  let result;
  try {
    result = await env.EMAIL.send(payload);
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : err?.name || 'ERROR';
    const message = err?.message || String(err);
    console.error('Send failed:', code, message);
    await env.DB.prepare(`UPDATE messages SET status = 'failed', error_code = ?, error_message = ?, updated_at = ? WHERE id = ?`)
      .bind(code, message, now(), id)
      .run();
    return fail(502, message, { code, id });
  }

  // It's out. Nothing that goes wrong from here on may look like a failed send, or it would be sent twice.
  const mid = bareId(result?.messageId) || `sent-${crypto.randomUUID()}@${idDomain(env)}`;
  const sentAt = now();
  const record = (htmlBody, textBody) =>
    env.DB.prepare(
      `UPDATE messages SET folder = 'sent', status = 'ok', message_id = ?, thread_id = ?, to_addrs = ?, cc_addrs = ?,
              bcc_addrs = ?, reply_to = ?, html_body = COALESCE(?, html_body), text_body = COALESCE(?, text_body),
              snippet = ?, has_attachments = ?, sent_by = ?, error_code = NULL, error_message = NULL,
              created_at = ?, updated_at = ?
        WHERE id = ?`,
    )
      .bind(
        mid,
        d.thread_id.startsWith('draft-') ? mid : d.thread_id,
        joinAddrs(to),
        joinAddrs(cc),
        joinAddrs(bcc),
        replyTo || null,
        htmlBody,
        textBody,
        markdownSnippet(markdown),
        attachments.some((a) => a.disposition === 'attachment') ? 1 : 0,
        user.email,
        sentAt,
        sentAt,
        id,
      )
      .run();
  try {
    await record(html, text);
  } catch (err) {
    console.error('Sent, but failed to record it; retrying without the rendered bodies:', err);
    try {
      // The markdown is already in the row, and the app shows that when there's no HTML.
      await record(null, null);
    } catch (err2) {
      console.error(`Sent, but draft ${id} could not be moved to Sent:`, err2);
      return json({ ok: true, id, messageId: mid, recorded: false });
    }
  }
  return json({ ok: true, id, messageId: mid });
}

/* ----------------------------------------------------------------------------------------------- */

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, 'Body is not valid JSON.');
  }
}

function assertSameOrigin(request) {
  // Cross-site requests can't add this header without a CORS preflight, which is never approved.
  if (request.headers.get('X-Requested-With') !== 'ops') throw new HttpError(403, 'Missing X-Requested-With header.');
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'Cross-origin request rejected.');
}

export async function handleApi(request, env, user) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;
  const seg = path.split('/').slice(2); // after /api
  const id = seg[1] && /^\d+$/.test(seg[1]) ? Number(seg[1]) : null;

  try {
    if (method !== 'GET' && method !== 'HEAD') assertSameOrigin(request);

    if (path === '/api/me' && method === 'GET') {
      return json({
        email: user.email,
        appName: env.APP_NAME || 'Cloudy Mail',
        from: { email: env.FROM_EMAIL, name: env.FROM_NAME || null },
        forwardTo: env.FORWARD_TO || null,
      });
    }
    if (path === '/api/counts' && method === 'GET') return await counts(env);
    if (path === '/api/contacts' && method === 'GET') return await contacts(env);
    if (path === '/api/messages' && method === 'GET') return await listMessages(env, url);
    if (path === '/api/messages/bulk' && method === 'POST') return await bulk(env, await readJson(request));
    if (path === '/api/trash/empty' && method === 'POST') return await emptyTrash(env);
    if (seg[0] === 'messages' && id && seg.length === 2 && method === 'GET') return await getThread(env, id, url);

    if (path === '/api/drafts' && method === 'POST') return await createDraft(env, await readJson(request));
    if (seg[0] === 'drafts' && id) {
      if (seg.length === 2 && method === 'GET') return await getThreadDraft(env, id);
      if (seg.length === 2 && method === 'PUT') return await saveDraft(env, id, await readJson(request));
      if (seg[2] === 'attachments' && method === 'POST') return await uploadAttachments(env, id, request);
      if (seg[2] === 'send' && method === 'POST') return await sendDraft(env, id, user);
    }
    if (seg[0] === 'attachments' && id) {
      if (method === 'GET') return await serveAttachment(env, id, url);
      if (method === 'DELETE') return await deleteAttachment(env, id);
    }
    if (path === '/api/render' && method === 'POST') return await renderPreview(env, await readJson(request));

    return fail(404, 'Not found.');
  } catch (err) {
    if (err instanceof HttpError) return fail(err.status, err.message, err.extra);
    console.error(err);
    return fail(500, 'Internal error.');
  }
}
