---
title: Configuration
description: Where your settings live, what each one does, and how to change them.
---
Your install's settings are in `mailbox.local.json`. `npm run setup` writes that file, and Git ignores it. `cloudflare.config.ts`, which is the same for every install, turns them into the Worker's config.

After you edit the file, run `npm run deploy`. If GitHub Actions deploys for you, [update its copy](/docs/deploy-on-merge/#when-your-settings-change) too.

## Settings

| Setting | Meaning |
|---|---|
| `address` | The address you send and receive as |
| `displayName` | Display name on outgoing mail |
| `appName` | Name shown in the app's header and the browser tab |
| `hostname` | Where the app is served |
| `accessTeamDomain` | `https://<team>.cloudflareaccess.com` |
| `accessAud` | The Access application's AUD tag. The app stays locked until this and the team domain are set. |
| `mcpAccess` | What [AI agents](/docs/agents/#choose-what-agents-may-do) may do: `full`, `draft`, `read` or `off`. It's `full` if you leave it out. |
| `worker`, `databaseName`, `databaseId`, `bucket` | The Worker, database and bucket this install uses. Pointing them somewhere else doesn't move your mail. |
| `accountId` | The Cloudflare account, if your login has more than one |

To change your address, run `npm run setup` instead of editing `address`. The address is also part of the routing rule and of the Worker's permission to send.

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
npx cf workers secrets update FORWARD_TO --type secret_text
```

### If forwarded mail doesn't arrive

1. **Check that forwarding is on.** The app shows the address at the bottom of the sidebar. If it isn't there, the secret isn't set, even if you verified the address with Cloudflare. Run setup with `--forward-to` as above.
2. **Check that the address is verified** in the same Cloudflare account as your mailbox. In the output of `npx cf email-routing addresses list`, `verified` is `null` if it isn't.
3. **Test from a third address.** Some providers [discard mail](https://developers.cloudflare.com/email-service/get-started/route-emails/) that seems to come from the account it's delivered to, so don't send the test from the inbox you forward to. Look in its spam folder too.
4. **Look for the reason.** Run `npx cf observability tail --worker <name>`, send another message, and look for `Failed to forward`.

## Commands

Each of these uses `mailbox.local.json` when it exists, and the defaults when it doesn't.

| Command | Does |
|---|---|
| `npm run deploy` | Applies new database migrations, then deploys the Worker |
| `npm run db:migrate` | Applies new database migrations only |
| `npm run dev` | Runs the app [on your computer](/docs/development/) |
| `npx cf <command>` | Runs any other [`cf`](https://developers.cloudflare.com/cf/) command, such as `npx cf observability tail --worker cloudy-mail` for live logs |

`cf` is Cloudflare's command-line tool. It has its own sign-in, which setup takes care of. To sign in again, run `npm run login`, which only asks for the permissions Cloudy Mail needs. `npx cf auth login` asks for every permission there is. Deploy with `npm run deploy` and not `npx cf deploy`, which doesn't apply migrations.
