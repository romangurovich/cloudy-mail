# Cloudy Mail

A self-hosted mail client for an address on your own domain, built entirely on Cloudflare.
It sends through [Email Service](https://developers.cloudflare.com/email-service/), receives through
Email Routing, stores everything in D1 and R2, and sits behind Cloudflare Access. There are no
servers to run and no third-party mail provider.

**[cloudy-mail.dev](https://cloudy-mail.dev)** has a tour and the [full documentation](https://cloudy-mail.dev/docs/).
This README covers the essentials.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/romangurovich/cloudy-mail)

![Inbox](docs/inbox.jpg)

![Markdown composer with live preview](docs/composer.jpg)

## Features

- **Markdown composer:** a formatting toolbar, live split preview, `⌘B` `⌘I` `⌘K`, list and quote
  continuation on Enter, and `⌘↵` to send. Mail goes out as styled HTML plus a plain-text part.
- **Attachments:** add them with the file picker or drag-and-drop. Pasted images are embedded inline
  (`cid:`). Forwarding keeps the original's attachments.
- **Real mailbox:** Inbox, Starred, Sent, Drafts (autosaved), Archive and Trash. Messages are grouped
  into conversations by `In-Reply-To` and `References`. Reply, reply all and forward thread correctly
  in other mail clients.
- **Search, bulk actions with undo, keyboard shortcuts,** contact autocomplete and live unread counts.
- **Dark mode:** follows your system, or pick light or dark. Incoming HTML mail is recolored to match.
- **Keep your current inbox:** optionally forward every incoming message to Gmail or another
  address, so Cloudy Mail runs alongside it.
- **AI agents:** a built-in [MCP](https://modelcontextprotocol.io) server lets agents such as Duet or Claude
  read, organise and write your mail, as far as you allow.
- **Private by default:** Cloudflare Access protects the app, and the Worker also checks the Access
  JWT. Incoming HTML renders in a sandboxed iframe with no scripts. Remote images (tracking pixels)
  are blocked until you click "Show images".

## What you need

- A Cloudflare account, with your domain's DNS on Cloudflare.
- The **Workers Paid** plan ($5/month) to send to any address. On the free plan, Email Service only
  delivers to addresses you've verified. Paid includes 3,000 emails a month, then $0.35 per 1,000.
- R2 turned on in your account. It has a free tier, but Cloudflare asks you to
  [subscribe to it once](https://developers.cloudflare.com/r2/get-started/) in the dashboard. Setup
  checks, and waits while you do it.
- Node.js 26 (the current LTS) or newer. `npm install` brings everything else, including Cloudflare's
  command-line tool, [`cf`](https://developers.cloudflare.com/cf/).

## Setup

```bash
git clone https://github.com/romangurovich/cloudy-mail
cd cloudy-mail
npm install
npm run setup
```

The setup script asks four questions:

1. Your address, e.g. `you@example.com`.
2. Your display name.
3. The hostname for the app, e.g. `mail.example.com`.
4. An optional address to forward copies to.

It writes your answers to `mailbox.local.json`, which is gitignored, so your address, hostname and
database id stay out of the repo and `git pull` never conflicts. The forwarding address is stored as
a Worker secret, not in any file. Then it takes care of these steps:

| Step | How |
|---|---|
| Log in to Cloudflare | `cf auth login` |
| Turn on **Email Sending** for your domain (SPF, DKIM and bounce records) | `cf email-sending subdomains create` |
| Turn on **Email Routing** for your domain | `cf email-routing enable` |
| Create the **D1 database** and **R2 bucket**, and apply the schema | `cf d1` / `cf r2` |
| Deploy the Worker to your hostname | `cf deploy` |
| Store the forwarding address | `cf workers secrets update FORWARD_TO` |
| Route your address to the Worker | `cf email-routing rules` |
| Protect the app with **Cloudflare Access** | `cf zero-trust access applications create`, then `cf deploy` again |

`npm run login` signs in again, with the same short list of permissions that setup asks for. (`cf auth login` on
its own asks for nearly 500.)

The script asks who to let in through Access: you, unless you say otherwise.

Before it changes anything risky, it stops and asks first:

- **Routing:** if your domain already receives mail somewhere else (Google Workspace, Fastmail and so
  on), it warns you that Email Routing would take over the domain's MX records. Use `--skip-receive`
  for a send-only setup.
- **DMARC:** if your domain has no DMARC record, it tells you that Cloudflare will add one with
  `p=reject`.
- **Existing rules:** if your address already has a routing rule, it shows you where mail goes today
  before switching it to the Worker.
- **Existing installs:** if a fresh clone would reuse the Worker or database of another mailbox, it tells
  you which one. For a second, separate mailbox, clone into a new folder and run
  `npm run setup -- --worker cloudy-mail-2`.

It's safe to run again. Each run checks what's already in place and only changes what's missing. If a run
stops partway, the next one offers to carry on with the answers you gave. For
scripted runs, pass `--yes` and flags (`npm run setup -- --help`):

```bash
npm run setup -- --yes --address you@example.com --display-name "Your Name" \
  --hostname mail.example.com --forward-to you@gmail.com
```

Without a terminal, nobody can approve a sign-in in the browser. Run `npm run login` beforehand, or set
`CLOUDFLARE_API_TOKEN`.

### Using the Deploy button instead

The button forks this repo, then creates and deploys the Worker, database and bucket. It doesn't ask for your
address or apply the database schema, so clone your fork and run `npm install && npm run setup` to finish. If
you gave the Worker another name than `cloudy-mail`, add it: `npm run setup -- --worker <name>`. Until Access is
set up, the app shows an "almost ready" page and refuses every request.

The button also sets up Workers Builds, which deploys each push with the default settings, not yours. Disconnect
it and deploy from your machine with `npm run deploy`. Or commit `mailbox.local.json` to your fork (keep the
fork private) and set the build's deploy command to `npm run deploy`.

### Doing the Access step by hand

If you'd rather do it yourself, answer `n` when setup offers to create the Access application:

1. In the Cloudflare dashboard, go to **Zero Trust → Access controls → Applications → Add an
   application → Self-hosted**. The first time, it asks you to pick a team name and the free plan.
2. Set the **public hostname** to your app's hostname.
3. Add a policy: **Allow** → Include → **Emails** → your email.
4. Copy the **Application Audience (AUD) Tag**. It's on the application, under Additional settings.

Then give the tag to `npm run setup -- --access-aud <aud>`. Or set `accessTeamDomain`
(`https://<team>.cloudflareaccess.com`) and `accessAud` in `mailbox.local.json` and run `npm run deploy`.

## Configuration

Your install's settings live in `mailbox.local.json`. `npm run setup` writes it, and it's gitignored. Every
command uses it: `cloudflare.config.ts`, which is the same for everyone, reads your settings from it. After you
edit it, run `npm run deploy`.

| Setting | Meaning |
|---|---|
| `address` | The address you send and receive as |
| `displayName` | Display name on outgoing mail |
| `appName` | Name shown in the header and tab |
| `hostname` | Where the app is served |
| `accessTeamDomain` | `https://<team>.cloudflareaccess.com` |
| `accessAud` | The Access application's AUD tag. The app stays locked until it and the team domain are set. |
| `mcpAccess` | What AI agents may do: `full` (the default), `draft` (everything but send), `read` or `off` |

The rest say which Worker, account, database and bucket are yours. For anything else, run `cf` itself, such as
`npx cf observability tail --worker <name>` for live logs.

One setting is a Worker secret instead, so it never lands in a file:

| Secret | Meaning |
|---|---|
| `FORWARD_TO` | Optional. Forward every incoming message here as well. Must be a verified Email Routing destination. Set it with `npm run setup -- --forward-to <address>`. `--forward-to none` removes it. |

**Upgrading from an install that used Wrangler:** your `wrangler.local.jsonc` still works. Sign in once with
`npm run login`, because `cf` doesn't share Wrangler's sign-in, then deploy as before. The next
`npm run setup` writes your settings to `mailbox.local.json`, and the old file isn't used any more. Changes
you made to it by hand, beyond the settings above, aren't carried over. If your settings are still in
`wrangler.jsonc`, see [Upgrading](https://cloudy-mail.dev/docs/upgrading/).

## Connecting an AI agent

The Worker is also an MCP server, at `https://<your hostname>/mcp` (Streamable HTTP). It's behind the same
Access application as the app, so let the agent in there first, in one of two ways:

- **Managed OAuth**, for agents that can open a sign-in page: edit the application, and turn on **Managed
  OAuth** under **Advanced settings**. If the agent runs on its own website, add its callback address to
  **Allowed redirect URIs**.
- **A service token**, for agents that only take headers: create one under **Service credentials**, add a
  policy to the application with the action **Service Auth** that includes it, and give the agent the
  `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers.

Agents can search, read, organise, draft and send. They can't delete mail for good, except drafts. Anyone
can send you mail that tries to give your agent orders, so have it ask you before it uses `send_draft`, or
set `mcpAccess` to `draft` and send its drafts yourself. The
[documentation](https://cloudy-mail.dev/docs/agents/) has the details.

## Deploying on merge

`.github/workflows/ci.yml` checks every pull request. It can also deploy `main` and apply new
migrations after each merge. That part is off until you turn it on:

1. Run `npm run setup` first, so the Worker and `mailbox.local.json` exist.
2. In the Cloudflare dashboard, go to **Account API tokens → Create Token** and pick the **Edit
   Cloudflare Workers** template. Add **D1: Edit**, which the template leaves out. Limit the token to
   your account and your domain.
3. Add three repository secrets, then the variable that turns deploys on. The first two commands ask
   for the value:

```bash
gh secret set CLOUDFLARE_API_TOKEN
gh secret set CLOUDFLARE_ACCOUNT_ID
gh secret set MAILBOX_SETTINGS < mailbox.local.json
gh variable set DEPLOY_ON_MERGE --body true
```

The workflow deploys with the settings in `MAILBOX_SETTINGS`, not the file on your machine. After
changing `mailbox.local.json`, by hand or with `npm run setup`, set that secret again, or the next
merge puts the old settings back. A `WRANGLER_LOCAL_CONFIG` secret from an older install works until
`MAILBOX_SETTINGS` exists. Worker secrets such as `FORWARD_TO` aren't affected by deploys.

## How it works

```
                       ┌──────────────── Cloudflare ────────────────┐
 you ── Access ──────▶ │ Worker (src/)  ── D1: messages, threads    │
                       │   ├─ fetch: UI (public/) + JSON API        │
 the internet ── MX ─▶ │   ├─ email(): parse → store → forward ──────┼─▶ your Gmail (optional)
                       │   └─ EMAIL.send() ── Email Service ────────┼─▶ recipients
                       │                    R2: raw .eml + files    │
                       └────────────────────────────────────────────┘
```

| Path | What |
|---|---|
| `src/index.js` | Entry point: the app behind the Access check. `src/dev.js` is the same without sign-in, for `npm run dev` only. |
| `src/app.js` | `fetch` (access check, then API or static UI, plus security headers) and `email` |
| `src/api.js` | JSON API: messages, threads, drafts, attachments, sending, search, contacts |
| `src/mcp.js` | MCP server for AI agents, on top of the same API |
| `src/inbound.js` | Parses incoming mail (`postal-mime`), threads it, stores it, then forwards it |
| `src/markdown.js` | Markdown → email-safe HTML (`marked` plus inlined styles) |
| `src/auth.js` | Cloudflare Access JWT verification (signature, issuer, audience, expiry) |
| `public/` | The client (`index.html`, `app.js`, `theme.js`, `app.css`), plain JS that's served as it is |
| `migrations/` | D1 schema |
| `cloudflare.config.ts` | The Worker's config, for `cf`. `vite.config.js` is for the Vite build that `cf` runs. |
| `scripts/settings.mjs` | Reads `mailbox.local.json`, and has the defaults |
| `scripts/setup.mjs` | The setup script, with no dependencies beyond `cf` |
| `test/` | Tests for the MCP server and the Access check |
| `.github/workflows/ci.yml` | Checks pull requests and, once turned on, deploys `main` |
| `site/` | The website at cloudy-mail.dev, deployed separately ([details](site/README.md)) |

**Security notes**
- All mail content is treated as untrusted. HTML bodies render in `sandbox` iframes without
  `allow-scripts`, with a CSP that blocks remote resources until you opt in.
- Attachments are served with `Content-Security-Policy: sandbox` and `nosniff`. Only images and PDFs
  open inline; everything else downloads.
- The app's own pages have a Content Security Policy and can't be framed by other sites.
- Mail whose `From` address failed the sending domain's DMARC check is marked as possibly forged.
- Every request that changes data must be same-origin and carry an `X-Requested-With` header. The MCP
  server refuses requests from other websites.
- Incoming mail is stored before it's forwarded. A message and its attachments are stored together or
  not at all. Redeliveries aren't duplicated: they're recognised by Message-ID and contents together, so
  other mail that reuses a Message-ID can't displace the real message. A failed forward (for example, an
  unverified destination) never loses a message that was stored.

## Local development

```bash
npm run db:migrate:local
npm run dev
```

Simulate incoming mail:

```bash
curl -X POST 'http://localhost:8787/cdn-cgi/local/email?from=a@example.org&to=you@example.com' \
  --data-binary @message.eml
```

Locally nothing is delivered. `cf` prints each outgoing message and writes its parts under
`.cloudflare/tmp/email/`.

## Limits

These come from Cloudflare Email Service, which is in beta, so they may change:

- 50 recipients per message
- 32 attachments, up to 18 MB raw (25 MiB encoded)
- A daily sending quota that starts small and grows with good sending reputation

D1 holds at most 2 MB per message, not counting attachments:

- Longer incoming mail is shown as plain text, cut short if needed, with the complete original attached
  as `full-message.eml`
- Outgoing mail is kept as markdown, HTML and plain text, so it can be about 600 KB of writing. Longer
  messages are refused before they're sent

## Uninstall

1. Point your address's Email Routing rule back to an email destination, or delete the rule.
2. Delete the Worker: `npx cf workers delete <name>`.
3. Delete the database: `npx cf d1 delete <databaseId>`, with the ID from `mailbox.local.json`.
4. Empty the bucket in the dashboard, then delete it: `npx cf r2 buckets delete <name>`.
5. Delete the Access application.

## Contributing

Bug reports, fixes and ideas are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers running it locally and
opening a pull request.

## License

[MIT](LICENSE)

---

Made by [Roman Gurovich](https://0to1.pro/).
