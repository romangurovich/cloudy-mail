---
title: Local development
description: Run the mailbox on your computer, with nothing sent and no Cloudflare account needed.
---
## Run the app

Create the local database:

```bash
npm run db:migrate:local
```

Start the app, then open `http://localhost:8787`:

```bash
npm run dev
```

There's no sign-in here: `npm run dev` starts `src/dev.js`, which leaves out the Access check. Deploys use `src/index.js`, which always has it.

The database and bucket are local copies, so nothing you do here touches your real mailbox. If you've run setup, the app still uses the name and address from `wrangler.local.jsonc`.

## Receive a test message

Save a message as `message.eml`, then post it to the Worker's email handler:

```bash
curl -X POST 'http://localhost:8787/cdn-cgi/handler/email?from=a@example.org&to=you@example.com' \
  --data-binary @message.eml
```

A small one to start with:

```text
From: Grace Hopper <grace@example.org>
To: you@example.com
Subject: Compiler notes
Message-ID: <notes-1@example.org>
Content-Type: text/plain; charset=utf-8

The notes are ready.
```

A message that's already stored, with the same `Message-ID` and contents, is ignored.

## Send a test message

Nothing is delivered. Wrangler prints each outgoing message and writes its parts under `.wrangler/tmp/email/`.

## Connect an agent

The MCP server is at `http://localhost:8787/mcp`, also without sign-in. To try its tools by hand:

```bash
npx @modelcontextprotocol/inspector
```

## Check your changes

```bash
npm run check
```

That checks the JavaScript for syntax errors. The tests cover the MCP server and the Access check, with local copies of the database and bucket:

```bash
npm test
```

Pull requests also bundle the Worker without deploying it:

```bash
npm run wrangler -- deploy --dry-run
```

## Work on this website

The site is in `site/`. The documentation pages are Markdown files in `site/docs/`.

```bash
npm run site:dev
```

`npm run site:build` builds it without serving it, and fails if an internal link is broken.
