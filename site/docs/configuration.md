---
title: Configuration
description: Where your settings live, what each one does, and how to change them.
---
Your install's settings are in `wrangler.local.jsonc`, under `vars`. `npm run setup` writes that file, and Git ignores it. The tracked `wrangler.jsonc` is only a template.

After you edit the file, run `npm run deploy`. If GitHub Actions deploys for you, [update its copy](/docs/deploy-on-merge/#when-your-settings-change) too.

## Variables

| Variable | Meaning |
|---|---|
| `FROM_EMAIL` | The address you send and receive as |
| `FROM_NAME` | Display name on outgoing mail |
| `APP_NAME` | Name shown in the app's header and the browser tab |
| `ACCESS_TEAM_DOMAIN` | `https://<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | The Access application's AUD tag. The app stays locked until this and the team domain are set. |
| `MCP_ACCESS` | What [AI agents](/docs/agents/#choose-what-agents-may-do) may do: `full`, `draft`, `read` or `off`. It's `full` if you leave it out. |

To change your address, run `npm run setup` instead of editing `FROM_EMAIL`. The address is also part of the routing rule and of the Worker's permission to send.

## The `FORWARD_TO` secret

Set `FORWARD_TO` to send a copy of every incoming message to another inbox as well, such as Gmail. It's a Worker secret, so it's never in a file.

The address has to be a verified Email Routing destination. Setup takes care of that, so it's the easiest way to set it:

```bash
npm run setup -- --forward-to you@gmail.com
```

To stop forwarding:

```bash
npm run setup -- --forward-to none
```

If the address is already verified, you can set the secret directly:

```bash
npm run wrangler -- secret put FORWARD_TO
```

### If forwarded mail doesn't arrive

1. **Check that forwarding is on.** The app shows the address at the bottom of the sidebar. If it isn't there, the secret isn't set, even if you verified the address with Cloudflare. Run setup with `--forward-to` as above.
2. **Check that the address is verified** in the same Cloudflare account as your mailbox. `npm run wrangler -- email routing addresses list` shows `pending` if it isn't.
3. **Test from a third address.** Some providers [discard mail](https://developers.cloudflare.com/email-service/get-started/route-emails/) that seems to come from the account it's delivered to, so don't send the test from the inbox you forward to. Look in its spam folder too.
4. **Look for the reason.** Run `npm run wrangler -- tail`, send another message, and look for `Failed to forward`.

## Commands

Each of these uses `wrangler.local.jsonc` when it exists, and the template when it doesn't.

| Command | Does |
|---|---|
| `npm run deploy` | Applies new database migrations, then deploys the Worker |
| `npm run db:migrate` | Applies new database migrations only |
| `npm run dev` | Runs the app [on your computer](/docs/development/) |
| `npm run wrangler -- <command>` | Runs any wrangler command against your install, such as `npm run wrangler -- tail` for live logs |

Use `npm run wrangler --` instead of `npx wrangler` for anything about your Worker. Plain `npx wrangler` reads the template.
