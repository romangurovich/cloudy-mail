---
title: Set up Cloudy Mail
nav: Setup
description: One script connects sending, receiving, storage and your hostname. You can run it again at any time.
---
Check that you have [what you need](/docs/#what-you-need), then run:

{{install}}

## What it asks

1. The address to send and receive as, such as `you@example.com`.
2. Your display name on outgoing mail.
3. The hostname for the app, such as `mail.example.com`.
4. An address to forward copies of incoming mail to. This is optional.

If your Cloudflare login has more than one account, it also asks which one to use.

Your answers go in `mailbox.local.json`. Git ignores that file, so your address, hostname and database id stay out of the repository and `git pull` never conflicts. The forwarding address is stored as a Worker secret, not in a file.

## What it does

Setup uses Cloudflare's command-line tool, [`cf`](https://developers.cloudflare.com/cf/), which `npm install` brings along. The first time, it prints a link and a code, and you approve the sign-in in your browser. It asks for about 20 permissions: your Workers, D1, R2, Email Sending, Email Routing and Access, plus zone settings, which Cloudflare requires for turning on Email Routing.

| Step | With |
|---|---|
| Logs in to Cloudflare | `cf auth login` |
| Turns on Email Sending for your domain, which adds SPF, DKIM and bounce records | `cf email-sending subdomains create` |
| Turns on Email Routing for your domain, which adds MX and SPF records | `cf email-routing enable` |
| Creates the D1 database and the R2 bucket | `cf d1`, `cf r2` |
| Applies the database schema and deploys the Worker to your hostname | `cf d1 migrations apply`, `cf deploy` |
| Stores the forwarding address, if you gave one | `cf workers secrets update FORWARD_TO` |
| Routes your address to the Worker | `cf email-routing rules` |
| Connects Cloudflare Access | `cf zero-trust access applications create`, then `cf deploy` again. See [Cloudflare Access](/docs/access/). |

New sending records usually take 5 to 15 minutes to work. Until then, sending fails with `E_EMAIL_SENDING_NOT_READY`.

If you set a forwarding address that Cloudflare hasn't verified yet, it emails that address a link. Mail is stored but not forwarded until you click it. If copies still don't arrive, see [what to check](/docs/configuration/#if-forwarded-mail-doesnt-arrive).

## When it stops to ask

- **R2 isn't turned on in your account.** Cloudflare only lets you do that in the dashboard, so the script checks before it changes anything, gives you the link and waits. R2 has a free tier. With `--yes` it stops instead.
- **Your domain receives mail somewhere else.** The script lists the current MX records and warns that Email Routing would replace them. The default answer is no.
- **Your domain has no DMARC record.** Cloudflare will add one with `p=reject`. Mail from your domain that isn't signed by Cloudflare, or by another service with DKIM, will then be rejected.
- **Your address already has a routing rule.** The script shows where mail goes today before it switches the rule to the Worker.
- **The Worker's name is taken.** In a fresh clone, if there's already a Worker or a database with that name, the script tells you which mailbox it belongs to. The default answer is no. If it's the mailbox you're setting up, such as one from the [Deploy button](/docs/deploy-button/), it carries on without asking.

## Flags

Pass flags after `--`, for example `npm run setup -- --help`.

| Flag | Meaning |
|---|---|
| `--address` | The address to send and receive as |
| `--display-name` | Display name on outgoing mail |
| `--hostname` | Where the app is served |
| `--forward-to` | Also forward incoming mail here. `none` stops forwarding. Leave it out to keep the current setting. |
| `--worker` | Name of the Worker. A new install's database and bucket get the same name. The default is `cloudy-mail`. |
| `--access-email` | Who can sign in, when setup creates the Access application. The default is the email of your Cloudflare login. |
| `--access-aud` | AUD tag of an Access application you made yourself. Leave it out to have setup create one. |
| `--access-team-domain` | Access team domain. Detected if you leave it out. |
| `--skip-receive` | Send only, and leave Email Routing alone |
| `--yes` | Accept the defaults and confirm every step without asking |

For a run with no questions, give it everything:

```bash
npm run setup -- --yes --address you@example.com --display-name "Your Name" \
  --hostname mail.example.com --forward-to you@gmail.com
```

Without a terminal, such as in CI, nobody can approve a sign-in in the browser. Set `CLOUDFLARE_API_TOKEN` to a token that [can also manage Access](/docs/access/#use-an-api-token). If it can't, pass `--access-aud`.

> **`--yes` also agrees to the warnings.** If your domain receives mail somewhere else, it switches the MX records without asking. Add `--skip-receive` to prevent that. The one exception is a Worker name that's taken: it stops, unless you also pass `--worker`.

## If it stops partway

Run `npm run setup` again. It shows the answers you gave and asks whether to carry on with them, then skips what's already done. Say no to change them.

Until setup finishes, your answers are in `.setup-progress.json`, which Git ignores. The forwarding address is never saved in a file, so if setup stopped before storing it as a secret, it asks for that one again.

## Running it again

Each run checks what's already in place and only changes what's missing, so you can run it again after an error or to change an answer. Press Enter to keep an answer as it is. To change only the forwarding address, pass that flag and press Enter for the rest:

```bash
npm run setup -- --forward-to new@example.net
```

If a step fails with an authentication error, your `cf` sign-in may be missing a permission. Run `npm run login` and try again.

## Adding a separate mailbox

Each install is one mailbox. For another address with its own mail and its own sign-in, install Cloudy Mail again in a new folder, under another Worker name:

```bash
git clone https://github.com/romangurovich/cloudy-mail cloudy-mail-2
cd cloudy-mail-2
npm install
npm run setup -- --worker cloudy-mail-2
```

Give it a hostname of its own, and its own [Access application](/docs/access/) that only lets in the people who should read that mailbox. The address can be on the same domain as your first one.

Keep the two folders. Each has its own `mailbox.local.json`, and you [upgrade](/docs/upgrading/) each install from its own folder.
