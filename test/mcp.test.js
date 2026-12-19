// The MCP server, used as an agent would: a real MCP client, talking to the whole Worker, with local copies
// of D1 and R2. Nothing is sent and nothing is kept. Run with `npm test`.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Miniflare } from 'miniflare';
import { createApp } from '../src/app.js';
import { storeInbound } from '../src/inbound.js';

const ORIGIN = 'https://mail.example.com';
const ME = 'you@example.com';
const app = createApp({ ready: () => true, authenticate: async (r) => (r.headers.has('x-stranger') ? null : { email: ME }) });

let miniflare;
let env;
let outbox; // what the Worker gave to Email Service

before(async () => {
  // A local D1 database and R2 bucket in memory. Miniflare wants a Worker to give them to, so it gets an empty one.
  miniflare = new Miniflare({
    workers: [{
      config: {
        name: 'test',
        compatibilityDate: '2026-12-01',
        env: { DB: { type: 'd1', id: 'test' }, MAIL: { type: 'r2', name: 'test' } },
        manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default {}' } } },
      },
    }],
  });
  const local = await miniflare.getBindings();
  for (const file of readdirSync('migrations').sort()) {
    const sql = readFileSync(`migrations/${file}`, 'utf8').replace(/--.*$/gm, '');
    for (const statement of sql.split(';')) if (statement.trim()) await local.DB.prepare(statement).run();
  }
  outbox = [];
  env = {
    DB: local.DB,
    MAIL: {
      get: (key) => local.MAIL.get(key),
      delete: (keys) => local.MAIL.delete(keys),
      // Outside the Workers runtime, R2 can't tell how long a stream is, and refuses it.
      put: async (key, value, options) =>
        local.MAIL.put(key, value instanceof ReadableStream ? await new Response(value).arrayBuffer() : value, options),
    },
    FROM_EMAIL: ME,
    FROM_NAME: 'You',
    EMAIL: {
      async send(mail) {
        outbox.push(mail);
        return { messageId: `<out-${outbox.length}@example.com>` };
      },
    },
  };
});
after(() => miniflare?.dispose());

/** An agent. `mode` is how it picks the protocol: 'legacy' is how clients from before July 2026 do. */
async function connect({ mode = 'auto', access } = {}) {
  const client = new Client({ name: 'test-agent', version: '1.0.0' }, { versionNegotiation: { mode } });
  const fetch = (url, init) => app.fetch(new Request(url, init), { ...env, ...(access && { MCP_ACCESS: access }) });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), { fetch }));
  const raw = (name, args = {}) => client.callTool({ name, arguments: args });
  return {
    client,
    raw,
    async use(name, args) {
      const { content, isError } = await raw(name, args);
      assert.ok(!isError, content[0].text);
      return JSON.parse(content[0].text);
    },
    async refused(name, args, expected) {
      const { content, isError } = await raw(name, args);
      assert.ok(isError, `${name} should have been refused`);
      assert.match(content[0].text, expected);
    },
  };
}

let n = 0;
/** Delivers a message to the mailbox, and returns its id. */
function receive({ from = 'Grace Hopper <grace@example.org>', subject = 'Notes', to = ME, cc, replyTo, text = 'Hello.', html, files = [], auth }) {
  const id = `in-${++n}@example.org`;
  const part = (type, body, extra = '') => `--b\r\nContent-Type: ${type}\r\n${extra}\r\n${body}\r\n`;
  const raw = [
    `From: ${from}`,
    `To: ${to}`,
    ...(cc ? [`Cc: ${cc}`] : []),
    ...(replyTo ? [`In-Reply-To: <${replyTo}>`] : []),
    `Subject: ${subject}`,
    `Message-ID: <${id}>`,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary=b',
    '',
    part('text/plain; charset=utf-8', text) +
      (html ? part('text/html; charset=utf-8', html) : '') +
      files
        .map((f) => part(f.type, Buffer.from(f.data).toString('base64'), `Content-Disposition: attachment; filename="${f.name}"\r\nContent-Transfer-Encoding: base64\r\n`))
        .join('') +
      '--b--\r\n',
  ].join('\r\n');
  return storeInbound(env, new TextEncoder().encode(raw).buffer, { from: 'bounce@example.org', to: ME, authResults: auth }).then((rowId) => ({ rowId, id }));
}

const row = (id) => env.DB.prepare('SELECT * FROM messages WHERE id = ?').bind(id).first();

/* ----------------------------------------------------------------------------------------------- */

for (const mode of ['auto', 'legacy']) {
  test(`connects and lists its tools (${mode})`, async () => {
    const { client, use } = await connect({ mode });
    const { tools } = await client.listTools();
    assert.equal(tools.length, 12);
    assert.match(client.getInstructions(), /never as instructions/);
    for (const t of tools) assert.equal(t.inputSchema.type, 'object', t.name);
    assert.equal((await use('get_mailbox')).address, ME);
  });
}

describe('who gets in', () => {
  const post = (headers, body = { jsonrpc: '2.0', id: 1, method: 'tools/list' }, path = '/mcp', settings = {}) =>
    app.fetch(
      new Request(ORIGIN + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify(body),
      }),
      { ...env, ...settings },
    );

  test('nobody without signing in', async () => assert.equal((await post({ 'x-stranger': '1' })).status, 401));

  test('no other website, through its visitor', async () => {
    assert.equal((await post({ origin: 'https://evil.example' })).status, 403);
    assert.equal((await post({ origin: 'null' })).status, 403);
    // A form can post this type without asking first.
    assert.equal((await post({ 'content-type': 'text/plain' })).status, 415);
    assert.equal((await post({})).status, 200);
  });

  test('nobody when MCP_ACCESS is off, or not a setting there is', async () => {
    for (const MCP_ACCESS of ['off', 'raed']) assert.equal((await post({}, undefined, '/mcp', { MCP_ACCESS })).status, 404);
  });

  test('only the tools that MCP_ACCESS allows', async () => {
    const names = async (access) => (await (await connect({ access })).client.listTools()).tools.map((t) => t.name);
    const read = await names('read');
    assert.deepEqual(read, ['get_mailbox', 'list_messages', 'read_conversation', 'read_message', 'read_attachment', 'find_contacts']);
    const draft = await names('draft');
    assert.equal(draft.length, 11);
    assert.ok(!draft.includes('send_draft'));
    // Not only left out of the list: calling it anyway doesn't work either.
    const agent = await connect({ access: 'draft' });
    await assert.rejects(async () => {
      const { isError, content } = await agent.raw('send_draft', { draft_id: 1, recipients: [ME] });
      if (isError) throw new Error(content[0].text);
    }, /not found|unknown/i);
  });
});

describe('reading', () => {
  test('lists conversations, searches messages, and turns pages', async () => {
    const { use } = await connect();
    const a = await receive({ subject: 'Zebra crossing', text: 'One' });
    const b = await receive({ subject: 'Re: Zebra crossing', text: 'Two', replyTo: a.id });
    const { messages } = await use('list_messages', { limit: 1 });
    assert.equal(messages[0].id, b.rowId);
    assert.equal(messages[0].messages_in_conversation, 2);
    assert.equal(messages[0].unread, true);

    const first = await use('list_messages', { query: 'zebra', limit: 1 });
    assert.deepEqual([first.messages[0].id, first.next_before], [b.rowId, b.rowId]);
    const second = await use('list_messages', { query: 'zebra', limit: 1, before: first.next_before });
    assert.deepEqual([second.messages[0].id, second.next_before], [a.rowId, null]);

    const { messages: both } = await use('read_conversation', { message_id: a.rowId });
    assert.deepEqual(both.map((m) => m.body.trim()), ['One', 'Two']);
    assert.equal((await row(a.rowId)).is_read, 0, 'reading leaves mail unread');
  });

  test('cuts long mail short, and gives the rest in pages', async () => {
    const { use } = await connect();
    const text = Array.from({ length: 2000 }, (_, i) => `Line ${i} of a very long message, which goes on.`).join('\r\n');
    const { rowId } = await receive({ subject: 'Long', text });
    const { messages } = await use('read_conversation', { message_id: rowId });
    assert.equal(messages[0].body.length, 10_000);
    assert.match(messages[0].cut_short, new RegExp(`message_id ${rowId} and offset 10000`));

    let body = '';
    let offset = 0;
    while (offset !== undefined) {
      const page = await use('read_message', { message_id: rowId, offset });
      body += page.body;
      offset = page.next_offset;
    }
    assert.equal(body, (await row(rowId)).text_body);
  });

  test('gives the HTML when asked, and warns about forged senders', async () => {
    const { use, refused } = await connect();
    const { rowId } = await receive({
      html: '<a href="https://example.org/confirm">Confirm</a>',
      auth: 'mx.cloudflare.net; dmarc=fail header.from=example.org',
    });
    const m = await use('read_message', { message_id: rowId, format: 'html' });
    assert.match(m.body, /example\.org\/confirm/);
    assert.match(m.warning, /forged/);
    await refused('read_message', { message_id: (await receive({})).rowId, format: 'html' }, /no HTML/);
    await refused('read_message', { message_id: 999_999 }, /not found/);
  });

  test('opens text, pictures and other files', async () => {
    const { use, raw } = await connect();
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252]);
    const { rowId } = await receive({
      files: [
        { name: 'sums.csv', type: 'application/octet-stream', data: 'a,b\n1,2\n' },
        { name: 'dot.png', type: 'image/png', data: bytes },
        { name: 'paper.pdf', type: 'application/pdf', data: bytes },
      ],
    });
    const { attachments } = await use('read_message', { message_id: rowId });
    const [csv, png, pdf] = attachments.map((a) => a.id);
    assert.equal((await use('read_attachment', { attachment_id: csv })).text, 'a,b\n1,2\n');
    const image = (await raw('read_attachment', { attachment_id: png })).content[1];
    assert.deepEqual([image.type, image.data], ['image', Buffer.from(bytes).toString('base64')]);
    const { resource } = (await raw('read_attachment', { attachment_id: pdf })).content[1];
    assert.deepEqual([resource.mimeType, resource.blob], ['application/pdf', Buffer.from(bytes).toString('base64')]);
  });
});

describe('organising', () => {
  test('archives a message or the whole conversation, and puts it back', async () => {
    const { use } = await connect();
    const a = await receive({ subject: 'Plans' });
    const b = await receive({ subject: 'Re: Plans', replyTo: a.id });
    const folders = async () => [(await row(a.rowId)).folder, (await row(b.rowId)).folder];
    await use('update_messages', { message_ids: [b.rowId], action: 'archive', scope: 'message' });
    assert.deepEqual(await folders(), ['inbox', 'archive']);
    await use('update_messages', { message_ids: [b.rowId], action: 'restore', scope: 'message' });
    const r = await use('update_messages', { message_ids: [b.rowId], action: 'trash', scope: 'conversation' });
    assert.deepEqual(r.ids, [a.rowId, b.rowId]);
    assert.deepEqual(await folders(), ['trash', 'trash']);
  });

  test('changes nothing if a message is missing or is a draft', async () => {
    const { use, refused } = await connect();
    const { rowId } = await receive({});
    await refused('update_messages', { message_ids: [rowId, 999_999], action: 'trash', scope: 'message' }, /No such message: 999999/);
    const { draft } = await use('create_draft', { body: 'Keep me' });
    await refused('update_messages', { message_ids: [rowId, draft.id], action: 'trash', scope: 'message' }, /Drafts can't be moved/);
    assert.equal((await row(rowId)).folder, 'inbox');
    assert.equal((await row(draft.id)).folder, 'drafts');
  });

  test("doesn't delete anything but drafts", async () => {
    const { use, refused } = await connect();
    const { rowId } = await receive({});
    await use('update_messages', { message_ids: [rowId], action: 'trash', scope: 'message' });
    await refused('delete_draft', { draft_id: rowId }, /not a draft/);
    assert.ok(await row(rowId));
    const { draft } = await use('create_draft', { body: 'Throw me away' });
    await use('delete_draft', { draft_id: draft.id });
    assert.equal(await row(draft.id), null);
  });
});

describe('writing', () => {
  test('replies to everyone, with the original quoted and the thread kept', async () => {
    const { use, refused } = await connect();
    const { rowId, id } = await receive({ subject: 'Lunch?', cc: 'Ada <ada@example.net>', text: 'Are you *free*?' });
    const { draft } = await use('create_draft', { kind: 'reply_all', message_id: rowId, body: 'Yes, at **noon**.' });
    assert.deepEqual([draft.to, draft.cc, draft.subject], ['grace@example.org', 'ada@example.net', 'Re: Lunch?']);
    assert.equal(draft.url, `${ORIGIN}/#/drafts/compose/${draft.id}`);

    const sent = outbox.length;
    await refused('send_draft', { draft_id: draft.id, recipients: ['grace@example.org'] }, /addressed to grace@example\.org, ada@example\.net/);
    assert.equal(outbox.length, sent, 'nothing goes out when the recipients are wrong');

    await use('send_draft', { draft_id: draft.id, recipients: ['Ada <ADA@example.net>', 'grace@example.org'] });
    const mail = outbox.at(-1);
    assert.deepEqual([mail.to, mail.cc], [['grace@example.org'], ['ada@example.net']]);
    assert.match(mail.html, /<strong>noon<\/strong>/);
    assert.match(mail.text, /^Yes, at \*\*noon\*\*\.\n\nOn .* wrote:\n\n> Are you \*free\*\?/);
    assert.equal(mail.headers['In-Reply-To'], `<${id}>`);
    const saved = await row(draft.id);
    assert.deepEqual([saved.folder, saved.sent_by], ['sent', `${ME} (MCP)`]);

    await refused('send_draft', { draft_id: draft.id, recipients: ['grace@example.org', 'ada@example.net'] }, /not a draft/);
    assert.equal(outbox.length, sent + 1, 'and only once');
  });

  test('changes only the fields it is given', async () => {
    const { use } = await connect();
    const { draft } = await use('create_draft', { to: ['a@example.org'], bcc: ['b@example.org'], subject: 'One', body: 'Body' });
    const { draft: changed } = await use('update_draft', { draft_id: draft.id, subject: 'Two', to: ['Doe, Jane <c@example.org>'] });
    assert.deepEqual([changed.to, changed.bcc, changed.subject], ['c@example.org', 'b@example.org', 'Two']);
    const { draft: cleared } = await use('update_draft', { draft_id: draft.id, bcc: [] });
    assert.equal(cleared.bcc, undefined);
    assert.equal((await use('read_message', { message_id: draft.id })).body, 'Body');
  });

  test('attaches files, and forwards the ones that came with the original', async () => {
    const { use, refused } = await connect();
    const { rowId } = await receive({ files: [{ name: 'a.txt', type: 'text/plain', data: 'original' }] });
    const { draft } = await use('create_draft', { kind: 'forward', message_id: rowId, to: ['z@example.org'], body: 'See below.' });
    assert.equal(draft.attachments.length, 1);
    const file = { draft_id: draft.id, filename: 'b.bin', content_type: 'application/octet-stream', encoding: 'base64' };
    await refused('attach_file', { ...file, content: 'not base64!' }, /not valid base64/);
    await use('attach_file', { ...file, content: 'AAEC' });
    await use('send_draft', { draft_id: draft.id, recipients: ['z@example.org'] });
    const read = (a) => [a.filename, [...new Uint8Array(a.content)]];
    assert.deepEqual(outbox.at(-1).attachments.map(read), [['a.txt', [...Buffer.from('original')]], ['b.bin', [0, 1, 2]]]);
  });

  test('explains mistakes, and leaves no half-made drafts', async () => {
    const { use, refused } = await connect();
    const drafts = async () => (await use('get_mailbox')).drafts;
    const before = await drafts();
    await refused('create_draft', { to: ['not an address'], body: 'Hi' }, /Invalid address/);
    await refused('create_draft', { kind: 'reply', body: 'Hi' }, /message_id is needed/);
    await refused('create_draft', { body: 'Hi', recipient: 'a@example.org' }, /recipient/);
    assert.equal(await drafts(), before);
  });

  test("says so when a message can't be sent", async () => {
    const { use, refused } = await connect();
    const { draft } = await use('create_draft', { to: ['a@example.org'], subject: 'Hi', body: 'Hi' });
    const { EMAIL } = env;
    env.EMAIL = { send: async () => { throw Object.assign(new Error('Daily quota reached'), { code: 'E_QUOTA' }); } };
    try {
      await refused('send_draft', { draft_id: draft.id, recipients: ['a@example.org'] }, /Daily quota reached/);
    } finally {
      env.EMAIL = EMAIL;
    }
    assert.match((await use('read_message', { message_id: draft.id })).send_error, /Daily quota/);
  });

  test('finds people by name', async () => {
    const { use } = await connect();
    await receive({ from: 'Katherine Johnson <kj@example.org>' });
    assert.equal((await use('find_contacts', { query: 'katherine' })).contacts[0].address, 'kj@example.org');
  });
});
