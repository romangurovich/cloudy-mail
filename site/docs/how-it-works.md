---
title: How it works
description: One Worker, a database and a bucket. Here is what each part does and where to find it in the code.
---
Everything runs in one Cloudflare Worker with two entry points. `fetch` serves the web app and its JSON API. `email` receives each message that Email Routing delivers.

## The path of a message

{{routes}}

## Receiving

1. Email Routing has a rule that sends your address to the Worker.
2. The Worker parses the message and looks for an earlier message named in its `In-Reply-To` or `References` headers. If it finds one, the new message joins that conversation.
3. The original `.eml` file and the attachments go to R2. The headers, text and HTML go to D1.
4. If `FORWARD_TO` is set, the Worker forwards the message there.

Messages are stored before they're forwarded, so a forward that fails never loses a stored message. If a message can't be stored and there's nowhere to forward it, the delivery fails, which tells the sending server to try again. A message that's delivered twice is stored once, because the Worker checks its Message-ID and contents.

## Sending

The composer saves Markdown to a draft in D1. When you send, the Worker turns that into HTML with the styles written into each element, because most mail apps ignore stylesheets. It adds a plain-text part, the attachments from R2, and the headers that keep replies threaded. Then it hands the message to Email Service, and moves the draft to Sent.

Setup limits the Worker's sending permission to your own address.

## Storage

| Where | What |
|---|---|
| D1 | Messages, drafts, conversations, folders, read and star state, and details of attachments |
| R2, under `raw/` | The original file of every message you received, by date |
| R2, under `att/` | Attachments, for mail in both directions |

## The code

There's no framework, and the client is served as it's written. `cf` uses Vite to bundle the Worker's code.

| Path | What |
|---|---|
| `src/index.js` | Entry point: the app behind the Access check |
| `src/app.js` | `fetch` checks who is asking, then serves the API or the app. `email` takes incoming mail. |
| `src/api.js` | JSON API: messages, conversations, drafts, attachments, sending, search and contacts |
| `src/mcp.js` | [MCP server](/docs/agents/) for AI agents, on top of the same API |
| `src/inbound.js` | Parses incoming mail with `postal-mime`, threads it, stores it, then forwards it |
| `src/markdown.js` | Turns Markdown into email-safe HTML and plain text, using `marked` |
| `src/auth.js` | Checks the Cloudflare Access token |
| `public/` | The client, in plain JavaScript |
| `migrations/` | Database schema |
| `scripts/setup.mjs` | The setup script |
| `test/` | Tests for the MCP server and the Access check |
| `.github/workflows/ci.yml` | Checks pull requests and, once turned on, deploys `main` |
| `site/` | This website |

[Browse the repository]({{repo}})
