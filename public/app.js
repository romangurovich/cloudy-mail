// Cloudy Mail: a small single-user mail client on Cloudflare Workers.
// Plain DOM, no framework. Every piece of mail content is untrusted: text goes in via textContent,
// HTML only inside sandboxed iframes (no scripts) with a restrictive CSP.

const $ = (id) => document.getElementById(id);
const FOLDER_NAMES = { inbox: 'Inbox', starred: 'Starred', sent: 'Sent', drafts: 'Drafts', archive: 'Archive', trash: 'Trash', all: 'All mail' };
const PAGE = 50;

const state = {
  me: null,
  folder: 'inbox',
  q: '',
  messages: [],
  more: false,
  selected: new Set(),
  focusedId: null,
  openId: null,
  thread: null,
  composer: null,
  counts: {},
};

/* ---------------------------------------------------------------------------------------------- */
/* Helpers                                                                                          */

function el(tag, props = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'dataset') Object.assign(n.dataset, v);
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && typeof v !== 'string') n[k] = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) n.append(c);
  return n;
}

async function api(path, { method = 'GET', body, form } = {}) {
  const headers = { 'X-Requested-With': 'ops' };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(path, { method, headers, body: payload, credentials: 'same-origin' });
  if (res.redirected || res.status === 401) {
    toast('Your session expired. Reload to sign in again.', { label: 'Reload', fn: () => location.reload() });
    throw new Error('Signed out');
  }
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { data, status: res.status });
  return data;
}

let toastTimer;
function toast(text, action) {
  const t = $('toast');
  t.replaceChildren(el('span', { text }), ...(action ? [el('button', { text: action.label, onclick: () => { t.hidden = true; action.fn(); } })] : []));
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), action ? 7000 : 3500);
}

function fmtListDate(iso) {
  const d = new Date(iso);
  const n = new Date();
  if (d.toDateString() === n.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.getFullYear() === n.getFullYear()) return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return d.toLocaleDateString([], { year: '2-digit', month: 'numeric', day: 'numeric' });
}
const fmtFullDate = (iso) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
const debounce = (fn, ms) => {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.cancel = () => clearTimeout(t);
  return d;
};
const isTyping = (e) => Boolean(e.target.closest?.('input, textarea, select, [contenteditable]'));
const firstName = (m) => (m.from_name || m.from_addr || '').trim();

function linkify(text) {
  const out = [];
  const re = /\bhttps?:\/\/[^\s<>"')\]]+/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    out.push(text.slice(last, m.index));
    out.push(el('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer', text: m[0] }));
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

/* ---------------------------------------------------------------------------------------------- */
/* Routing:  #/<folder>  ·  #/<folder>/<id>  ·  #/<folder>/compose/<draftId>                        */
/* #/search/<q> takes the place of #/<folder> in any of these.                                      */

function parseHash() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  const searching = parts[0] === 'search';
  // A "/" in the search itself is encoded, so it's still part of parts[1].
  const q = searching ? parts[1] || '' : '';
  const folder = searching ? 'all' : FOLDER_NAMES[parts[0]] ? parts[0] : 'inbox';
  const [item, draftId] = parts.slice(searching ? 2 : 1);
  if (item === 'compose') return { folder, q, id: null, compose: Number(draftId) || null };
  return { folder, q, id: Number(item) || null, compose: null };
}

function base() {
  return state.q ? `#/search/${encodeURIComponent(state.q)}` : `#/${state.folder}`;
}
const go = (hash) => (location.hash === hash ? route() : (location.hash = hash));

async function route() {
  const r = parseHash();
  const listChanged = r.folder !== state.folder || r.q !== state.q || !state.loaded;
  state.folder = r.folder;
  state.q = r.q;
  $('search').value = r.q;
  document.querySelectorAll('.folders a').forEach((a) => a.classList.toggle('active', !r.q && a.dataset.folder === r.folder));
  if (listChanged) await loadList();

  if (r.compose) {
    if (state.composer?.id !== r.compose) await openComposer({ draftId: r.compose });
  } else if (r.id) {
    await closeComposer({ navigate: false });
    const m = state.messages.find((x) => x.id === r.id);
    if (m && m.folder === 'drafts') return go(`${base()}/compose/${r.id}`);
    if (state.openId !== r.id) await openThread(r.id);
  } else {
    await closeComposer({ navigate: false });
    showEmpty();
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* List                                                                                             */

async function loadList({ append = false, quiet = false } = {}) {
  state.loaded = true;
  const params = new URLSearchParams({ folder: state.folder, limit: PAGE });
  if (state.q) params.set('q', state.q);
  if (append && state.messages.length) params.set('before', state.messages[state.messages.length - 1].id);
  if (!quiet && !append) $('msgList').replaceChildren(el('li', { class: 'list-empty', text: 'Loading…' }));
  try {
    const { messages, more } = await api(`/api/messages?${params}`);
    state.messages = append ? [...state.messages, ...messages] : messages;
    state.more = more;
    if (!append && !quiet) state.selected.clear();
    for (const id of state.selected) if (!state.messages.some((m) => m.id === id)) state.selected.delete(id);
    renderList();
  } catch (err) {
    $('msgList').replaceChildren(el('li', { class: 'list-empty', text: `Couldn't load mail: ${err.message}` }));
  }
}

function renderList() {
  $('listTitle').textContent = state.q ? `Results for “${state.q}”` : '';
  const items = state.messages.map((m) => {
    const outgoing = m.direction === 'out';
    const who = (outgoing ? `To: ${m.to_addrs || '(no recipients)'}` : firstName(m) || '(unknown sender)') + (m.thread_count > 1 ? ` (${m.thread_count})` : '');
    const li = el(
      'li',
      {
        class: `msg${m.thread_read ? '' : ' unread'}${state.selected.has(m.id) ? ' selected' : ''}${state.focusedId === m.id ? ' focused' : ''}`,
        dataset: { id: m.id },
        onclick: () => openFromList(m),
      },
      el('input', {
        type: 'checkbox',
        checked: state.selected.has(m.id),
        'aria-label': 'Select',
        onclick: (e) => {
          e.stopPropagation();
          e.target.checked ? state.selected.add(m.id) : state.selected.delete(m.id);
          renderList();
        },
      }),
      el('button', {
        class: `star${m.is_starred ? ' on' : ''}`,
        text: m.is_starred ? '★' : '☆',
        title: m.is_starred ? 'Unstar' : 'Star',
        onclick: (e) => {
          e.stopPropagation();
          setFlags([m.id], m.is_starred ? 'unstar' : 'star');
        },
      }),
      el(
        'div',
        { class: 'who-line' },
        who,
        m.folder === 'drafts' && m.status === 'failed' ? el('span', { class: 'badge failed', text: 'Failed' }) : null,
        m.dmarc === 'fail' ? el('span', { class: 'badge failed', text: 'Unverified', title: 'The sender\'s address could be forged' }) : null,
        m.folder === 'drafts' && m.status !== 'failed' ? el('span', { class: 'badge draft', text: 'Draft' }) : null,
        state.folder === 'all' || state.folder === 'starred' ? el('span', { class: 'clip', text: `· ${FOLDER_NAMES[m.folder]}` }) : null,
      ),
      el('div', { class: 'date', text: fmtListDate(m.created_at) }),
      el('div', { class: 'subj' }, m.subject || '(no subject)', m.has_attachments ? el('span', { class: 'clip', text: '📎' }) : null),
      el('div', { class: 'snip', text: m.snippet || '' }),
    );
    return li;
  });
  $('msgList').replaceChildren(
    ...(items.length ? items : [el('li', { class: 'list-empty', text: state.q ? 'No messages match.' : `${FOLDER_NAMES[state.folder]} is empty.` })]),
  );
  $('loadMore').hidden = !state.more;
  $('selectAll').checked = state.messages.length > 0 && state.selected.size === state.messages.length;
  $('selectAll').indeterminate = state.selected.size > 0 && state.selected.size < state.messages.length;
  renderBulk();
}

function openFromList(m) {
  state.focusedId = m.id;
  if (m.folder === 'drafts') go(`${base()}/compose/${m.id}`);
  else go(`${base()}/${m.id}`);
}

function renderBulk() {
  const sel = [...state.selected];
  const f = state.folder;
  // Folder lists show a conversation per row. Search, Drafts and Starred show single messages.
  const grouped = !state.q && f !== 'drafts' && f !== 'starred';
  const scope = grouped ? 'conversation' : 'message';
  const opts = { scope, what: sel.length > 1 ? `${sel.length} ${grouped ? 'conversations' : 'messages'}` : '' };
  const b = (text, fn, cls = 'btn') => el('button', { class: cls, text, onclick: fn });
  const buttons = [];
  if (sel.length) {
    if (!['archive', 'trash', 'drafts'].includes(f)) buttons.push(b('Archive', () => move(sel, 'archive', opts)));
    if (f === 'archive' || f === 'trash') buttons.push(b('Move back', () => move(sel, 'restore', opts)));
    if (f !== 'trash' && f !== 'drafts') buttons.push(b('Trash', () => move(sel, 'trash', opts)));
    if (f === 'trash' || f === 'drafts') buttons.push(confirmButton(f === 'drafts' ? 'Discard' : 'Delete forever', () => move(sel, 'delete', opts)));
    if (f !== 'drafts') {
      buttons.push(b('Read', () => setFlags(sel, 'read', scope)), b('Unread', () => setFlags(sel, 'unread', scope)));
    }
  } else if (f === 'trash' && state.messages.length) {
    buttons.push(confirmButton('Empty trash', emptyTrash));
  }
  $('bulk').replaceChildren(...buttons);
}

/** A button that needs a second click, instead of a blocking confirm() dialog. */
function confirmButton(label, fn, cls = 'btn danger') {
  let armed = false;
  let timer;
  const btn = el('button', {
    class: cls,
    text: label,
    onclick: (e) => {
      e.stopPropagation();
      if (!armed) {
        armed = true;
        btn.textContent = 'Click again to confirm';
        timer = setTimeout(() => { armed = false; btn.textContent = label; }, 3000);
        return;
      }
      clearTimeout(timer);
      fn();
    },
  });
  return btn;
}

/** Returns the messages that changed, each with the folder it was in. The `conversation` scope can change more than `ids`. */
async function bulk(ids, action, { scope, folder } = {}) {
  const changed = [];
  // The API takes up to 500 at a time.
  for (let i = 0; i < ids.length; i += 500) {
    const r = await api('/api/messages/bulk', { method: 'POST', body: { ids: ids.slice(i, i + 500), action, scope, folder } });
    changed.push(...r.changed);
  }
  return changed;
}

async function setFlags(rowIds, action, scope) {
  const ids = (await bulk(rowIds, action, { scope })).map((m) => m.id);
  const patch = { read: { is_read: 1, thread_read: 1 }, unread: { is_read: 0, thread_read: 0 }, star: { is_starred: 1 }, unstar: { is_starred: 0 } }[action];
  for (const m of state.messages) if (ids.includes(m.id)) Object.assign(m, patch);
  if (state.thread) for (const m of state.thread) if (ids.includes(m.id)) Object.assign(m, patch);
  renderList();
  if (state.thread && ids.includes(state.openId) && (action === 'star' || action === 'unstar')) renderThread();
  refreshCounts();
}

/** `what` says what was moved, when it's more than one thing. */
async function move(ids, action, { scope, what = '' } = {}) {
  const moved = await bulk(ids, action, { scope });
  const labels = { archive: 'Archived', trash: 'Moved to Trash', restore: 'Moved back', delete: 'Deleted' };
  const undo = moved.length && (action === 'archive' || action === 'trash') ? { label: 'Undo', fn: () => undoMove(moved, what) } : null;
  toast(`${labels[action]} ${what}`.trim(), undo);
  await afterMove([...ids, ...moved.map((m) => m.id)]);
}

/** Puts each message back in the folder it was in. */
async function undoMove(moved, what) {
  for (const folder of new Set(moved.map((m) => m.folder))) {
    await bulk(moved.filter((m) => m.folder === folder).map((m) => m.id), 'restore', { folder });
  }
  toast(`Moved back ${what}`.trim());
  await afterMove(moved.map((m) => m.id));
}

async function afterMove(ids) {
  for (const id of ids) state.selected.delete(id);
  const closing = ids.includes(state.openId);
  await loadList({ quiet: true });
  refreshCounts();
  if (closing) go(base());
}

async function emptyTrash() {
  const r = await api('/api/trash/empty', { method: 'POST', body: {} });
  toast(`Deleted ${r.deleted} message${r.deleted === 1 ? '' : 's'} forever`);
  await loadList();
}

async function refreshCounts() {
  try {
    const c = await api('/api/counts');
    state.counts = c;
    $('count-inbox').textContent = c.inbox_unread || '';
    $('count-drafts').textContent = c.drafts || '';
    $('count-starred').textContent = c.starred || '';
    const app = state.me?.appName || 'Cloudy Mail';
    document.title = c.inbox_unread ? `(${c.inbox_unread}) ${app}` : app;
  } catch {}
}

/* ---------------------------------------------------------------------------------------------- */
/* Thread view                                                                                      */

function showEmpty() {
  state.openId = null;
  state.thread = null;
  $('view').replaceChildren();
  $('emptyState').hidden = false;
  $('app').classList.remove('viewing');
  renderList();
}

async function openThread(id) {
  state.openId = id;
  state.focusedId = id;
  $('emptyState').hidden = true;
  $('app').classList.add('viewing');
  $('view').replaceChildren(el('div', { class: 'thread', text: 'Loading…' }));
  try {
    const { message, thread, older } = await api(`/api/messages/${id}`);
    if (state.openId !== id) return;
    state.thread = thread;
    state.threadMsg = message;
    state.threadOlder = older;
    // Those still to be loaded are marked as read when they're opened.
    const unread = thread.filter((m) => !m.is_read && !m.partial).map((m) => m.id);
    if (unread.length) api('/api/messages/bulk', { method: 'POST', body: { ids: unread, action: 'read' } }).then(refreshCounts, () => {});
    else refreshCounts();
    for (const li of state.messages) if (li.id === id || li.thread_id === message.thread_id) Object.assign(li, { is_read: 1, thread_read: 1 });
    renderList();
    renderThread();
  } catch (err) {
    $('view').replaceChildren(el('div', { class: 'thread' }, el('div', { class: 'notice err', text: err.message })));
  }
}

function lastReplyable() {
  const t = state.thread.filter((m) => m.folder !== 'drafts');
  return t[t.length - 1] || state.threadMsg;
}

function renderThread() {
  const msg = state.threadMsg;
  const thread = state.thread;
  const target = lastReplyable();
  const inFolder = thread.filter((m) => m.folder === msg.folder).map((m) => m.id);
  const head = el(
    'div',
    { class: 'thread-head' },
    el('div', {}, el('button', { class: 'btn mobile-only', text: '← Back', onclick: () => go(base()) }), el('h1', { text: msg.subject || '(no subject)' })),
    el(
      'div',
      { class: 'actions' },
      el('button', { class: 'btn', text: 'Reply', title: 'r', onclick: () => compose('reply', target.id) }),
      el('button', { class: 'btn', text: 'Reply all', title: 'a', onclick: () => compose('reply_all', target.id) }),
      el('button', { class: 'btn', text: 'Forward', title: 'f', onclick: () => compose('forward', target.id) }),
      msg.folder !== 'archive' && msg.folder !== 'trash' ? el('button', { class: 'btn', text: 'Archive', title: 'e', onclick: () => move(inFolder, 'archive') }) : null,
      msg.folder === 'archive' || msg.folder === 'trash' ? el('button', { class: 'btn', text: 'Move back', onclick: () => move(inFolder, 'restore') }) : null,
      msg.folder !== 'trash'
        ? el('button', { class: 'btn', text: 'Trash', title: '#', onclick: () => move(inFolder, 'trash') })
        : confirmButton('Delete forever', () => move(inFolder, 'delete')),
      el('button', { class: 'btn', text: 'Mark unread', onclick: () => setFlags([msg.id], 'unread').then(() => go(base())) }),
      el('button', { class: `btn star${msg.is_starred ? ' on' : ''}`, text: msg.is_starred ? '★' : '☆', title: 's', onclick: () => setFlags([msg.id], msg.is_starred ? 'unstar' : 'star').then(() => { msg.is_starred = msg.is_starred ? 0 : 1; renderThread(); }) }),
    ),
  );
  const cards = thread.map((m, i) => messageCard(m, { collapsed: m.partial || (thread.length > 1 && i < thread.length - 1 && m.is_read && m.id !== msg.id) }));
  if (state.threadOlder) cards.unshift(el('div', { class: 'notice', text: `This conversation is very long. Older messages (${state.threadOlder}) aren't shown here; search to find them.` }));
  const quick = el(
    'div',
    { class: 'quick-reply' },
    el('button', { class: 'btn', text: '↩ Reply', onclick: () => compose('reply', target.id) }),
    el('button', { class: 'btn', text: '↩ Reply all', onclick: () => compose('reply_all', target.id) }),
    el('button', { class: 'btn', text: '→ Forward', onclick: () => compose('forward', target.id) }),
  );
  $('view').replaceChildren(el('div', { class: 'thread' }, head, ...cards, quick));
}

/** Opens a message that was too much to send along with its conversation. */
async function loadMessage(m, card) {
  if (card.dataset.loading) return;
  card.dataset.loading = '1';
  try {
    const { message } = await api(`/api/messages/${m.id}?only=1`);
    const i = state.thread ? state.thread.indexOf(m) : -1;
    if (i >= 0) state.thread[i] = message;
    card.replaceWith(messageCard(message, { collapsed: false }));
    if (!message.is_read) setFlags([m.id], 'read');
  } catch (err) {
    delete card.dataset.loading;
    toast(`Couldn't open that message: ${err.message}`);
  }
}

const senderDomain = (m) => (m.from_addr || '').split('@').pop() || 'its sender';

function messageCard(m, { collapsed }) {
  const outgoing = m.direction === 'out';
  const from = outgoing ? state.me?.from?.name || m.from_addr : m.from_name || m.from_addr;
  const card = el('div', { class: `card${collapsed ? ' card-collapsed' : ''}` });
  const headEl = el(
    'div',
    { class: 'card-head', onclick: () => (m.partial ? loadMessage(m, card) : card.classList.toggle('card-collapsed')) },
    el('span', { class: 'from', text: from || '(unknown)' }),
    el('span', { class: 'addr', text: outgoing ? '' : `<${m.from_addr}>` }),
    el('span', { class: 'snip', text: m.snippet }),
    el('span', { class: 'when', text: fmtFullDate(m.created_at) }),
  );
  const meta = el(
    'div',
    { class: 'meta' },
    m.to_addrs ? el('div', { text: `To: ${m.to_addrs}` }) : null,
    m.cc_addrs ? el('div', { text: `Cc: ${m.cc_addrs}` }) : null,
    m.bcc_addrs ? el('div', { text: `Bcc: ${m.bcc_addrs}` }) : null,
    m.reply_to ? el('div', { text: `Reply-To: ${m.reply_to}` }) : null,
    m.folder === 'trash' ? el('div', { text: 'In Trash' }) : null,
    m.dmarc === 'none' ? el('div', { text: `Sender not verified: ${senderDomain(m)} has no DMARC policy to check the address against.` }) : null,
  );
  const body = el('div', { class: 'card-body' });
  if (m.dmarc === 'fail') body.append(el('div', { class: 'notice err', text: `This may not be from ${senderDomain(m)}. It failed that domain's check (DMARC), so the sender's address could be forged.` }));
  if (m.status === 'failed') body.append(el('div', { class: 'notice err', text: `Not sent: ${m.error_code ? m.error_code + ' — ' : ''}${m.error_message || 'unknown error'}` }));

  const inline = m.attachments.filter((a) => a.content_id);
  const cidMap = new Map(inline.map((a) => [a.content_id.toLowerCase(), `/api/attachments/${a.id}`]));
  if (m.html_body) body.append(mailFrame(m.html_body, cidMap));
  else body.append(el('pre', { class: 'plain' }, linkify(m.text_body || (m.markdown ?? '') || '(empty message)')));

  const files = m.attachments.filter((a) => a.disposition !== 'inline' || !m.html_body);
  if (files.length) body.append(el('div', { class: 'atts' }, files.map((a) => attachmentChip(a))));
  card.append(headEl, el('div', { class: 'card-body-wrap' }, meta), body);
  if (collapsed) meta.hidden = true;
  if (!m.partial) headEl.addEventListener('click', () => (meta.hidden = card.classList.contains('card-collapsed')));
  return card;
}

function attachmentChip(a, { onRemove } = {}) {
  const isImg = /^image\/(png|jpeg|gif|webp)$/.test(a.content_type);
  const chip = el(
    onRemove ? 'div' : 'a',
    onRemove ? { class: 'att' } : { class: 'att', href: `/api/attachments/${a.id}?download=1`, download: a.filename, title: `Download ${a.filename}` },
    isImg ? el('img', { src: `/api/attachments/${a.id}`, alt: '', loading: 'lazy' }) : el('span', { text: '📄' }),
    el('div', { style: 'min-width:0' }, el('div', { class: 'name', text: a.filename }), el('div', { class: 'size', text: `${fmtSize(a.size)}${a.content_id && onRemove ? ' · inline' : ''}` })),
    onRemove ? el('button', { class: 'x', text: '×', title: 'Remove', onclick: onRemove }) : null,
  );
  return chip;
}

// Mail may load stored attachments and nothing else from this origin: any other path is the API, or
// Cloudflare's own (signing out, for one).
const ATTACHMENTS = `${location.origin}/api/attachments/`;

const REMOTE_URL = /(?:^|[\s,])(?:https?:)?\/\//i;
const remoteCss = (css) => css.includes('//') && /url\(|image-set\(|@import/i.test(css);

/**
 * Parses a message's HTML, which loads nothing and runs nothing, and removes what the frame's sandbox and
 * CSP don't cover: <link rel=preconnect> reaches the sender's server whatever the CSP says, and a link
 * can pick its own target. Returns the document and whether it has remote content to show.
 */
function parseMail(html, cidMap, allowRemote) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let hasRemote = false;
  const cidCss = (css) => css.replace(/(["'(])\s*cid:([^"')\s>]+)/gi, (m, q, cid) => (cidMap.has(cid.toLowerCase()) ? q + cidMap.get(cid.toLowerCase()) : m));

  for (const n of doc.querySelectorAll('*')) {
    const tag = n.localName;
    if (tag === 'link' && /\bstylesheet\b/i.test(n.getAttribute('rel'))) {
      hasRemote = true;
      if (allowRemote) n.setAttribute('rel', 'stylesheet'); // and not also preconnect
      else n.remove();
      continue;
    }
    // <animate> and <set> could change a link back after it's been fixed here.
    if (['link', 'meta', 'base', 'script', 'iframe', 'frame', 'object', 'embed', 'animate', 'set'].includes(tag)) {
      n.remove();
      continue;
    }
    for (const name of ['src', 'srcset', 'background', 'poster', ...(tag === 'image' ? ['href', 'xlink:href'] : [])]) {
      const value = n.getAttribute(name)?.trim();
      if (!value) continue;
      if (/^cid:/i.test(value)) n.setAttribute(name, cidMap.get(value.slice(4).toLowerCase()) || value);
      else if (REMOTE_URL.test(value)) hasRemote = true;
    }
    if (tag === 'a' || tag === 'area') {
      n.setAttribute('target', '_blank');
      n.setAttribute('rel', 'noopener noreferrer');
      n.removeAttribute('ping');
    }
    n.removeAttribute('referrerpolicy');
    if (n.namespaceURI.endsWith('MathML')) n.removeAttribute('href'); // a link too, in Firefox
    const style = n.getAttribute('style');
    if (style) {
      hasRemote ||= remoteCss(style);
      if (/cid:/i.test(style)) n.setAttribute('style', cidCss(style));
    }
    if (tag === 'style') {
      hasRemote ||= remoteCss(n.textContent);
      if (/cid:/i.test(n.textContent)) n.textContent = cidCss(n.textContent);
    }
  }
  return { doc, hasRemote };
}

/* --- mail in dark mode ---------------------------------------------------------------------------- */

const systemDark = matchMedia('(prefers-color-scheme: dark)');
const isDark = () => (document.documentElement.dataset.theme ? document.documentElement.dataset.theme === 'dark' : systemDark.matches);

/** The same hue with its lightness flipped: white paper becomes --panel, and black text white. */
const flipped = (color) => `oklch(from ${color} calc(1 - .782 * l) c h / alpha)`;

function resetColors(frame) {
  for (const [n, style] of frame.recolored || []) {
    if (style === null) n.removeAttribute('style');
    else n.setAttribute('style', style);
  }
  frame.recolored = new Map();
}

/**
 * Draws a message's frame for the current theme. Mail is written for white paper, so in dark mode the
 * colors its elements ended up with are flipped. Pictures and emoji stay as they are.
 */
function paintFrame(frame) {
  resetColors(frame);
  const dark = isDark() && !frame.isDarkMail;
  const recolor = dark && !frame.showOriginal;
  frame.classList.toggle('darkened', recolor);
  if (frame.colorsButton) {
    frame.colorsButton.hidden = !dark;
    frame.colorsButton.textContent = recolor ? 'Show original colors' : 'Show dark colors';
  }
  const d = frame.contentDocument;
  if (!recolor || !d?.body) return;

  // All colors are read before any is changed, because elements inherit them from each other.
  const changes = [];
  const kept = new Set();
  for (const n of d.querySelectorAll('html, body, body *')) {
    // Parts of an SVG are a picture. A form's fields can stand in for its properties (name="style").
    if (!(n instanceof d.defaultView.HTMLElement) || n instanceof d.defaultView.HTMLFormElement) continue;
    const css = d.defaultView.getComputedStyle(n);
    // Text on a picture or gradient was chosen to be readable there, so everything on it keeps its colors.
    const onKept = kept.has(n.parentElement);
    if (onKept || (css.backgroundImage !== 'none' && n !== d.body && n !== d.documentElement)) {
      kept.add(n);
      if (!onKept) changes.push([n, 'color', css.color]); // or it would inherit a flipped one
      continue;
    }
    changes.push([n, 'color', flipped(css.color)]);
    if (css.backgroundColor !== 'rgba(0, 0, 0, 0)') changes.push([n, 'background-color', flipped(css.backgroundColor)]);
    for (const side of ['top', 'right', 'bottom', 'left']) {
      if (css.getPropertyValue(`border-${side}-style`) !== 'none') changes.push([n, `border-${side}-color`, flipped(css.getPropertyValue(`border-${side}-color`))]);
    }
  }
  for (const [n, property, value] of changes) {
    if (!frame.recolored.has(n)) frame.recolored.set(n, n.getAttribute('style'));
    n.style.setProperty(property, value, 'important');
  }
}
const paintFrames = () => document.querySelectorAll('iframe').forEach(paintFrame);

/** Switches off a message's own dark styles. They follow the system and not the theme, and flipping them would make them light. */
function useLightStyles(rules) {
  for (const rule of rules) {
    if (rule.media && /prefers-color-scheme/i.test(rule.media.mediaText)) {
      rule.media.mediaText = rule.media.mediaText.replace(/\(\s*prefers-color-scheme\s*:\s*(\w+)\s*\)/gi, (m, scheme) => (/dark/i.test(scheme) ? '(max-width: 0px)' : '(min-width: 0px)'));
    }
    if (rule.cssRules) useLightStyles(rule.cssRules);
  }
}

/** Whether a message has a dark background of its own, going by what's drawn at a few places down the middle. */
function looksDark(d) {
  const { clientWidth: w, clientHeight: h } = d.documentElement;
  const spots = [0.1, 0.3, 0.5, 0.7, 0.9].map((y) => {
    for (let n = d.elementFromPoint(w / 2, h * y); n; n = n.parentElement) {
      const [r, g, b, alpha = 1] = d.defaultView.getComputedStyle(n).backgroundColor.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0];
      if (alpha > 0.5) return 0.299 * r + 0.587 * g + 0.114 * b < 100;
    }
    return false;
  });
  return spots.filter(Boolean).length > spots.length / 2;
}

function mailFrame(html, cidMap, allowRemote = false) {
  const wrap = el('div');
  const { doc, hasRemote } = parseMail(html, cidMap, allowRemote);
  if (hasRemote && !allowRemote) {
    wrap.append(
      el('div', { class: 'notice' }, 'Remote images are hidden to protect your privacy.', el('button', { class: 'link-btn', text: 'Show images', onclick: () => wrap.replaceWith(mailFrame(html, cidMap, true)) })),
    );
  }
  const remote = allowRemote ? ' https: http:' : '';
  const csp = `default-src 'none'; img-src ${ATTACHMENTS} data:${remote}; style-src 'unsafe-inline'${remote}; font-src data:${remote}`;
  const base = doc.createElement('style');
  base.textContent = `:root{color-scheme:only light}html,body{margin:0;padding:4px 2px;background:#fff;color:#1b1b1b;font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;word-wrap:break-word}img{max-width:100%;height:auto}`;
  doc.head.prepend(base);
  const frame = el('iframe', { class: 'mail-frame', title: 'Message', sandbox: 'allow-same-origin allow-popups allow-popups-to-escape-sandbox' });
  // The frame starts out with only its CSP, which lasts as long as the document. The message goes in as
  // nodes rather than text: parsing it a second time could bring back something that was removed.
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer">`;
  frame.colorsButton = el('button', { class: 'link-btn original-colors', onclick: () => { frame.showOriginal = !frame.showOriginal; paintFrame(frame); } });
  paintFrame(frame); // already, so that it isn't white while it loads
  const fit = () => {
    try {
      const d = frame.contentDocument;
      if (d?.documentElement) frame.style.height = `${Math.min(d.documentElement.scrollHeight + 4, 20000)}px`;
    } catch {}
  };
  frame.addEventListener('load', () => {
    const d = frame.contentDocument;
    if (!d) return;
    d.replaceChild(d.importNode(doc.documentElement, true), d.documentElement);
    for (const sheet of d.styleSheets) {
      try {
        useLightStyles([sheet]);
      } catch {} // a remote stylesheet's rules can't be read
    }
    fit();
    const paint = () => {
      resetColors(frame);
      frame.isDarkMail = looksDark(d);
      paintFrame(frame);
    };
    paint();
    // A remote stylesheet arrives later and can change any of the colors.
    d.querySelectorAll('link').forEach((l) => l.addEventListener('load', paint));
    try {
      new ResizeObserver(fit).observe(frame.contentDocument.body);
      frame.contentDocument.querySelectorAll('img').forEach((i) => i.addEventListener('load', fit));
    } catch {}
  });
  wrap.append(frame.colorsButton, frame);
  return wrap;
}

/* ---------------------------------------------------------------------------------------------- */
/* Composer                                                                                         */

async function compose(mode, sourceId) {
  try {
    const { draft } = await api('/api/drafts', { method: 'POST', body: { mode, source_id: sourceId } });
    state.newDraftId = mode === 'new' ? draft.id : null;
    state.pendingDraft = draft;
    go(`${base()}/compose/${draft.id}`);
    refreshCounts();
  } catch (err) {
    toast(`Couldn't start a draft: ${err.message}`);
  }
}

async function openComposer({ draftId }) {
  await closeComposer({ navigate: false });
  let draft = state.pendingDraft?.id === draftId ? state.pendingDraft : null;
  state.pendingDraft = null;
  if (!draft) {
    try {
      ({ draft } = await api(`/api/drafts/${draftId}`));
    } catch (err) {
      toast(err.message);
      return go(base());
    }
    if (draft.folder !== 'drafts') return go(`#/${draft.folder}/${draft.id}`);
  }
  state.openId = null;
  state.thread = null;
  $('emptyState').hidden = true;
  $('app').classList.add('viewing');
  state.composer = new Composer(draft, { isNew: state.newDraftId === draft.id });
  $('view').replaceChildren(state.composer.root);
  state.composer.focus();
}

async function closeComposer({ navigate = true } = {}) {
  const c = state.composer;
  if (!c) return;
  state.composer = null;
  await c.close();
  if (navigate) go(base());
  if (state.folder === 'drafts') loadList({ quiet: true });
  refreshCounts();
}

class Composer {
  constructor(draft, { isNew }) {
    this.id = draft.id;
    this.draft = draft;
    this.isNew = isNew;
    this.touched = false;
    this.attachments = draft.attachments || [];
    this.mode = localStorage.getItem('composerMode') || 'split';
    this.save = debounce(() => this.flush(), 800);
    this.preview = debounce(() => this.renderPreview(), 250);
    this.build();
    this.renderPreview();
  }

  build() {
    const d = this.draft;
    const field = (label, name, value, attrs = {}) => {
      const input = el('input', { name, value: value || '', autocomplete: 'off', oninput: () => this.changed(), ...attrs });
      this[name] = input;
      return el('div', { class: 'field', dataset: { field: name } }, el('label', { text: label, for: `f-${name}` }), Object.assign(input, { id: `f-${name}` }));
    };
    const showExtra = Boolean(d.cc_addrs || d.bcc_addrs || d.reply_to);
    const fromLabel = state.me?.from?.name ? `${state.me.from.name} <${state.me.from.email}>` : state.me?.from?.email || '';
    const ccRow = field('Cc', 'cc', d.cc_addrs, { type: 'email', multiple: true, list: 'contacts' });
    const bccRow = field('Bcc', 'bcc', d.bcc_addrs, { type: 'email', multiple: true, list: 'contacts' });
    const rtRow = field('Reply-To', 'replyTo', d.reply_to, { type: 'email', placeholder: state.me?.from?.email });
    for (const r of [ccRow, bccRow, rtRow]) r.hidden = !showExtra;
    const toRow = field('To', 'to', d.to_addrs, { type: 'email', multiple: true, list: 'contacts' });
    toRow.append(
      el('div', { class: 'toggles' }, el('button', { class: 'link-btn', type: 'button', text: 'Cc/Bcc', onclick: () => { for (const r of [ccRow, bccRow, rtRow]) r.hidden = !r.hidden; this.cc.focus(); } })),
    );

    this.textarea = el('textarea', {
      spellcheck: true,
      placeholder: 'Write in Markdown — **bold**, _italic_, [links](https://…), lists, > quotes, `code`, tables. Paste or drop images and files.',
      oninput: () => this.changed(),
      onkeydown: (e) => this.keys(e),
      onpaste: (e) => this.paste(e),
    });
    this.textarea.value = d.markdown ?? d.text_body ?? '';
    this.frame = el('iframe', { title: 'Preview', sandbox: 'allow-same-origin allow-popups allow-popups-to-escape-sandbox', onload: () => paintFrame(this.frame) });
    this.editor = el('div', { class: `editor-wrap ${this.modeClass()}` }, this.textarea, el('div', { class: 'preview' }, this.frame));

    const tb = (label, title, fn) => el('button', { type: 'button', text: label, title, onclick: () => { fn(); this.textarea.focus(); } });
    this.modeButtons = ['write', 'split', 'preview'].map((m) =>
      el('button', { type: 'button', text: m[0].toUpperCase() + m.slice(1), class: this.mode === m ? 'on' : '', onclick: () => this.setMode(m) }),
    );
    const toolbar = el(
      'div',
      { class: 'toolbar' },
      tb('B', 'Bold (⌘B)', () => this.wrap('**')),
      tb('I', 'Italic (⌘I)', () => this.wrap('_')),
      tb('S', 'Strikethrough', () => this.wrap('~~')),
      tb('</>', 'Inline code', () => this.wrap('`')),
      el('span', { class: 'sep' }),
      tb('H', 'Heading', () => this.prefixLines('## ')),
      tb('❝', 'Quote', () => this.prefixLines('> ')),
      tb('•', 'Bulleted list', () => this.prefixLines('- ')),
      tb('1.', 'Numbered list', () => this.prefixLines((i) => `${i + 1}. `)),
      tb('{ }', 'Code block', () => this.wrap('\n```\n', '\n```\n', 'code')),
      tb('―', 'Divider', () => this.insert('\n\n---\n\n')),
      el('span', { class: 'sep' }),
      tb('🔗', 'Link (⌘K)', () => this.link()),
      tb('🖼', 'Insert image', () => this.pick($('imagePicker'), true)),
      tb('📎', 'Attach files', () => this.pick($('filePicker'), false)),
      el('div', { class: 'mode' }, this.modeButtons),
    );

    this.attEl = el('div', { class: 'atts' });
    this.errorEl = el('div', { class: 'composer-error' });
    this.statusEl = el('div', { class: 'status' });
    this.sendBtn = el('button', { class: 'btn primary', text: 'Send', title: '⌘↵', onclick: () => this.send() });
    this.discardBtn = confirmButton('Discard', () => this.discard());

    const head = el(
      'div',
      { class: 'composer-head' },
      el('h2', { text: d.in_reply_to ? 'Reply' : /^fwd:/i.test(d.subject || '') ? 'Forward' : 'New message' }),
      el('button', { class: 'icon-btn', text: '✕', title: 'Close (saves draft)', onclick: () => closeComposer() }),
    );
    this.overlay = el('div', { class: 'drop-overlay', text: 'Drop files to attach', hidden: true });
    this.root = el(
      'div',
      {
        class: 'composer',
        ondragover: (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); this.overlay.hidden = false; } },
        ondragleave: (e) => { if (!this.root.contains(e.relatedTarget)) this.overlay.hidden = true; },
        ondrop: (e) => this.drop(e),
      },
      head,
      el(
        'div',
        { class: 'fields' },
        el('div', { class: 'field' }, el('label', { text: 'From' }), el('div', { class: 'from-val', text: fromLabel })),
        toRow, ccRow, bccRow, rtRow,
        field('Subject', 'subject', d.subject, { maxlength: 998 }),
      ),
      toolbar,
      this.editor,
      this.attEl,
      this.errorEl,
      el('div', { class: 'composer-foot' }, this.sendBtn, this.discardBtn, this.statusEl),
      this.overlay,
    );
    if (d.status === 'failed') this.showError(`Last attempt failed: ${d.error_code ? d.error_code + ' — ' : ''}${d.error_message}`);
    this.renderAttachments();
    this.setStatus(d.updated_at ? `Draft saved ${fmtListDate(d.updated_at)}` : '');
  }

  focus() {
    if (!this.to.value) this.to.focus();
    else if (!this.subject.value) this.subject.focus();
    else {
      this.textarea.focus();
      this.textarea.setSelectionRange(0, 0);
    }
  }

  modeClass() {
    return { write: 'write', split: '', preview: 'preview-only' }[this.mode];
  }

  setMode(m) {
    this.mode = m;
    localStorage.setItem('composerMode', m);
    this.editor.className = `editor-wrap ${this.modeClass()}`;
    this.modeButtons.forEach((b) => b.classList.toggle('on', b.textContent.toLowerCase() === m));
    this.renderPreview();
  }

  changed() {
    this.touched = true;
    this.dirty = true;
    this.setStatus('Editing…');
    this.save();
    this.preview();
  }

  values() {
    return {
      to: this.to.value,
      cc: this.cc.value,
      bcc: this.bcc.value,
      replyTo: this.replyTo.value,
      subject: this.subject.value,
      markdown: this.textarea.value,
    };
  }

  async flush() {
    this.save.cancel();
    if (!this.dirty) return;
    this.dirty = false;
    this.setStatus('Saving…');
    try {
      await api(`/api/drafts/${this.id}`, { method: 'PUT', body: this.values() });
      this.setStatus(`Draft saved ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
    } catch (err) {
      this.dirty = true;
      this.setStatus(`Not saved: ${err.message}`);
      throw err;
    }
  }

  async renderPreview() {
    if (this.mode === 'write' && window.innerWidth > 900) return;
    try {
      const { html } = await api('/api/render', { method: 'POST', body: { markdown: this.textarea.value, draft_id: this.id } });
      const csp = `default-src 'none'; img-src ${ATTACHMENTS} data: https:; style-src 'unsafe-inline'`;
      this.frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank">${html}`;
    } catch {}
  }

  setStatus(text) {
    const total = this.attachments.reduce((s, a) => s + a.size, 0);
    this.statusEl.textContent = [text, total ? `${fmtSize(total)} attached` : ''].filter(Boolean).join(' · ');
  }

  showError(text) {
    this.errorEl.replaceChildren(text ? el('div', { class: 'notice err', text }) : '');
  }

  /* --- markdown editing helpers ----------------------------------------------------------------- */

  replaceSelection(text, selectFrom, selectTo) {
    const ta = this.textarea;
    const s = ta.selectionStart;
    ta.focus();
    // execCommand keeps the native undo stack; fall back if it's unavailable.
    if (!document.execCommand('insertText', false, text)) ta.setRangeText(text, s, ta.selectionEnd, 'end');
    if (selectFrom != null) ta.setSelectionRange(s + selectFrom, s + selectTo);
    this.changed();
  }

  wrap(before, after = before, placeholder = 'text') {
    const ta = this.textarea;
    const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    if (sel.startsWith(before) && sel.endsWith(after) && sel.length >= before.length + after.length) {
      return this.replaceSelection(sel.slice(before.length, sel.length - after.length));
    }
    const inner = sel || placeholder;
    this.replaceSelection(before + inner + after, before.length, before.length + inner.length);
  }

  prefixLines(prefix) {
    const ta = this.textarea;
    const v = ta.value;
    const start = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
    let end = v.indexOf('\n', ta.selectionEnd);
    if (end === -1) end = v.length;
    ta.setSelectionRange(start, end);
    const lines = v.slice(start, end).split('\n');
    const p = (i) => (typeof prefix === 'function' ? prefix(i) : prefix);
    const all = lines.every((l, i) => l.startsWith(p(i)));
    const out = lines.map((l, i) => (all ? l.slice(p(i).length) : p(i) + l)).join('\n');
    this.replaceSelection(out, 0, out.length);
  }

  insert(text) {
    this.replaceSelection(text);
  }

  link() {
    const ta = this.textarea;
    const sel = ta.value.slice(ta.selectionStart, ta.selectionEnd);
    if (/^https?:\/\/\S+$/.test(sel)) return this.replaceSelection(`[link](${sel})`, 1, 5);
    const text = sel || 'link text';
    const s = `[${text}](https://)`;
    this.replaceSelection(s, text.length + 3, s.length - 1);
  }

  keys(e) {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key === 'Enter') { e.preventDefault(); this.send(); }
    else if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); this.wrap('**'); }
    else if (mod && e.key.toLowerCase() === 'i') { e.preventDefault(); this.wrap('_'); }
    else if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); this.link(); }
    else if (e.key === 'Enter' && !e.shiftKey && !mod) this.continueList(e);
  }

  /** Pressing Enter inside a list or quote continues it; on an empty item it ends the list. */
  continueList(e) {
    const ta = this.textarea;
    if (ta.selectionStart !== ta.selectionEnd) return;
    const v = ta.value;
    const lineStart = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
    const line = v.slice(lineStart, ta.selectionStart);
    const m = line.match(/^(\s*)([-*+]|\d+\.|>)(\s+)(\[[ x]\]\s+)?/);
    if (!m) return;
    e.preventDefault();
    if (line.trim() === m[0].trim()) {
      ta.setSelectionRange(lineStart, ta.selectionStart);
      return this.replaceSelection('');
    }
    let marker = m[2];
    if (/^\d+\.$/.test(marker)) marker = `${parseInt(marker, 10) + 1}.`;
    this.replaceSelection(`\n${m[1]}${marker}${m[3]}${m[4] ? '[ ] ' : ''}`);
  }

  /* --- attachments -------------------------------------------------------------------------------- */

  pick(input, inline) {
    input.value = '';
    input.onchange = () => this.upload([...input.files], { inline });
    input.click();
  }

  paste(e) {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) return;
    e.preventDefault();
    const images = files.filter((f) => f.type.startsWith('image/'));
    const others = files.filter((f) => !f.type.startsWith('image/'));
    if (images.length) this.upload(images, { inline: true });
    if (others.length) this.upload(others, { inline: false });
  }

  drop(e) {
    e.preventDefault();
    this.overlay.hidden = true;
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) this.upload(files, { inline: false });
  }

  async upload(files, { inline }) {
    if (!files.length) return;
    const form = new FormData();
    for (const f of files) form.append('file', f, f.name || (f.type.startsWith('image/') ? `pasted-image.${f.type.split('/')[1]}` : 'file'));
    if (inline) form.append('inline', '1');
    this.attEl.classList.add('uploading');
    this.setStatus(`Uploading ${files.length} file${files.length > 1 ? 's' : ''}…`);
    try {
      const { attachments } = await api(`/api/drafts/${this.id}/attachments`, { method: 'POST', form });
      this.touched = true;
      this.attachments.push(...attachments);
      this.renderAttachments();
      if (inline) {
        const md = attachments.filter((a) => a.content_id).map((a) => `![${a.filename.replace(/[[\]]/g, '')}](cid:${a.content_id})`).join('\n');
        if (md) {
          // Images are block content: give them their own paragraph.
          const ta = this.textarea;
          const before = ta.value.slice(0, ta.selectionStart);
          const after = ta.value.slice(ta.selectionEnd);
          const lead = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
          const trail = after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
          this.replaceSelection(lead + md + trail);
        }
      }
      this.preview();
      this.setStatus('Uploaded');
    } catch (err) {
      this.showError(err.message);
      this.setStatus('');
    } finally {
      this.attEl.classList.remove('uploading');
    }
  }

  renderAttachments() {
    this.attEl.replaceChildren(
      ...this.attachments.map((a) =>
        attachmentChip(a, {
          onRemove: async () => {
            await api(`/api/attachments/${a.id}`, { method: 'DELETE' });
            this.attachments = this.attachments.filter((x) => x.id !== a.id);
            if (a.content_id) {
              const v = this.textarea.value;
              const re = new RegExp(`!\\[[^\\]]*\\]\\(cid:${a.content_id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)\\n?`, 'g');
              if (re.test(v)) { this.textarea.value = v.replace(re, ''); this.changed(); }
            }
            this.renderAttachments();
            this.preview();
            this.setStatus('');
          },
        }),
      ),
    );
  }

  /* --- lifecycle ---------------------------------------------------------------------------------- */

  async send() {
    if (this.sending) return;
    this.sending = true;
    this.sendBtn.disabled = true;
    this.sendBtn.textContent = 'Sending…';
    this.showError('');
    try {
      this.dirty = true;
      await this.flush();
      const r = await api(`/api/drafts/${this.id}/send`, { method: 'POST', body: {} });
      this.sent = true;
      state.composer = null;
      toast('Message sent', { label: 'View', fn: () => go(`#/sent/${r.id}`) });
      go(base());
      loadList({ quiet: true });
      refreshCounts();
    } catch (err) {
      this.showError(`${err.data?.code ? err.data.code + ': ' : ''}${err.message}`);
      this.sendBtn.disabled = false;
      this.sendBtn.textContent = 'Send';
    } finally {
      this.sending = false;
    }
  }

  async discard() {
    this.discarded = true;
    state.composer = null;
    await api('/api/messages/bulk', { method: 'POST', body: { ids: [this.id], action: 'delete' } }).catch(() => {});
    toast('Draft discarded');
    go(base());
    if (state.folder === 'drafts') loadList({ quiet: true });
    refreshCounts();
  }

  async close() {
    if (this.sent || this.discarded) return;
    const v = this.values();
    const empty = !v.to && !v.cc && !v.bcc && !v.subject && !v.markdown.trim() && !this.attachments.length;
    if (this.isNew && empty) {
      // An untouched new draft isn't worth keeping.
      await api('/api/messages/bulk', { method: 'POST', body: { ids: [this.id], action: 'delete' } }).catch(() => {});
      return;
    }
    await this.flush().catch(() => {});
    if (this.touched) toast('Draft saved');
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* Keyboard shortcuts, polling, boot                                                                */

function moveFocus(delta) {
  if (!state.messages.length) return;
  const i = state.messages.findIndex((m) => m.id === (state.openId || state.focusedId));
  const next = state.messages[Math.max(0, Math.min(state.messages.length - 1, i + delta))] || state.messages[0];
  openFromList(next);
  document.querySelector(`.msg[data-id="${next.id}"]`)?.scrollIntoView({ block: 'nearest' });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.composer && state.composer.root.contains(e.target)) {
    e.preventDefault();
    return closeComposer();
  }
  if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e)) return;
  const t = state.thread && lastReplyable();
  const map = {
    c: () => compose('new'),
    '/': () => $('search').focus(),
    j: () => moveFocus(1),
    k: () => moveFocus(-1),
    r: () => t && compose('reply', t.id),
    a: () => t && compose('reply_all', t.id),
    f: () => t && compose('forward', t.id),
    e: () => state.thread && state.threadMsg.folder !== 'archive' && move(state.thread.filter((m) => m.folder === state.threadMsg.folder).map((m) => m.id), 'archive'),
    '#': () => state.thread && move(state.thread.filter((m) => m.folder === state.threadMsg.folder).map((m) => m.id), 'trash'),
    s: () => state.threadMsg && setFlags([state.threadMsg.id], state.threadMsg.is_starred ? 'unstar' : 'star').then(() => { state.threadMsg.is_starred ^= 1; renderThread(); }),
    Escape: () => (state.composer ? closeComposer() : go(base())),
  };
  const fn = map[e.key];
  if (fn) {
    e.preventDefault();
    fn();
  }
});

$('composeBtn').onclick = () => compose('new');
$('refreshBtn').onclick = () => { loadList(); refreshCounts(); };
$('loadMore').onclick = () => loadList({ append: true });
$('selectAll').onchange = (e) => {
  state.selected = e.target.checked ? new Set(state.messages.map((m) => m.id)) : new Set();
  renderList();
};
$('searchForm').onsubmit = (e) => {
  e.preventDefault();
  const q = $('search').value.trim();
  $('search').blur();
  go(q ? `#/search/${encodeURIComponent(q)}` : '#/inbox');
};
$('search').addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('search').value = ''; $('search').blur(); if (state.q) go('#/inbox'); } });
$('theme').value = document.documentElement.dataset.theme || '';
$('theme').onchange = () => {
  const theme = $('theme').value;
  if (theme) {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  } else {
    delete document.documentElement.dataset.theme;
    localStorage.removeItem('theme');
  }
  paintFrames();
  $('theme').blur(); // or the next shortcut key would go to the menu
};
systemDark.addEventListener('change', paintFrames);
$('menuBtn').onclick = () => $('sidebar').classList.toggle('open');
$('folders').addEventListener('click', () => $('sidebar').classList.remove('open'));
window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', () => { state.composer?.flush(); });

async function poll() {
  const before = state.counts.latest_id;
  await refreshCounts();
  // Something new arrived or was sent: refresh the list unless the user is scrolled down in it.
  const scrolledTop = $('msgList').scrollTop < 20;
  if (before !== undefined && state.counts.latest_id !== before && scrolledTop && !state.selected.size) loadList({ quiet: true });
}

async function loadContacts() {
  try {
    const { contacts } = await api('/api/contacts');
    $('contacts').replaceChildren(...contacts.map((c) => el('option', { value: c.address, label: c.name ? `${c.name} <${c.address}>` : c.address })));
  } catch {}
}

(async function boot() {
  try {
    state.me = await api('/api/me');
    $('who').textContent = state.me.email;
    $('brand').textContent = state.me.appName;
    document.title = state.me.appName;
    $('sidebarFoot').textContent = state.me.forwardTo ? `Sending as ${state.me.from.email}. Incoming mail is also forwarded to ${state.me.forwardTo}.` : `Sending as ${state.me.from.email}.`;
  } catch {}
  if (!location.hash) history.replaceState(null, '', '#/inbox');
  await route();
  refreshCounts();
  loadContacts();
  setInterval(poll, 30000);
})();
