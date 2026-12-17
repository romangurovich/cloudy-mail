---
title: Limits and cost
description: What Cloudflare charges, how much you can send, and what Cloudy Mail doesn't do.
---
## Cost

Cloudy Mail is free. You pay Cloudflare for what it runs on, and for most of that the Workers Paid plan is enough: it's $5 a month for your whole account, not for each Worker.

| Service | Included | After that |
|---|---|---|
| Sending | 3,000 emails a month | $0.35 per 1,000 |
| Receiving | Unlimited | |
| D1 storage, for message text | 5 GB | $0.75 per GB a month |
| R2 storage, for files | 10 GB | About $0.02 per GB a month |

These allowances cover your whole Cloudflare account, so anything else you run there shares them. Workers, D1 and R2 also charge for very high numbers of requests. Cloudflare Access has a free plan.

Prices were checked in December 2026. Cloudflare's own pages have the current ones: [Email Service](https://developers.cloudflare.com/email-service/platform/pricing/), [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [D1](https://developers.cloudflare.com/d1/platform/pricing/) and [R2](https://developers.cloudflare.com/r2/pricing/).

### On the free plan

You can receive mail, but you can only send to addresses you've verified in your Cloudflare account. Processing a large message may also go over the free plan's CPU limit.

## Sending and receiving

| Limit | Value |
|---|---|
| Recipients in one message, across To, Cc and Bcc | 50 |
| Attachments in one message | 32 |
| Total size of attachments | 18 MB, which is about 25 MiB once encoded |
| Size of an incoming message | 25 MiB |
| Messages a day | Starts low for a new account, and grows with good sending reputation |

Except for the 18 MB cap, which Cloudy Mail sets to stay under the message size limit, these come from [Cloudflare Email Service](https://developers.cloudflare.com/email-service/platform/limits/). Email Sending is in beta, so they may change.

## What it doesn't do

- **More than one address.** Each install sends and receives as a single address. Everyone who can sign in shares the same mailbox. For a separate one, [install it again](/docs/setup/#adding-a-separate-mailbox).
- **Other mail apps.** There's no IMAP, POP or SMTP access. You use it in a browser.
- **Notifications.** New mail shows up while the app is open in a tab. To get alerts on your phone, forward copies to an inbox that sends them.
- **Spam filtering.** There's no spam folder in the app.
- **Importing.** It starts empty, and can't bring in mail from another provider.
