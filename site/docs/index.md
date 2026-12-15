---
title: Documentation
nav: Overview
description: What Cloudy Mail is, what you need before you start, and which way to install it.
---
Cloudy Mail is a mail client for one address on your own domain. It's a single Cloudflare Worker that serves the web app, receives your mail and sends your replies. Messages are stored in your own D1 database and R2 bucket, and Cloudflare Access controls who can sign in.

## What you need

- **A Cloudflare account, with your domain's DNS on Cloudflare.** The address you want to use has to be on that domain.
- **The Workers Paid plan,** $5 a month, to send to any address. On the free plan, Email Service only delivers to addresses you've verified. See [Limits and cost](/docs/limits/).
- **R2 turned on in your account.** R2 has a free tier, but Cloudflare asks you to [subscribe to it once](https://developers.cloudflare.com/r2/get-started/) in the dashboard before you can create a bucket.
- **Node.js 26 (the current LTS) or newer,** for the setup script.

## Choose a way to install

| Compare | [Setup script](/docs/setup/) | [Deploy button](/docs/deploy-button/) |
|---|---|---|
| **Starts in** | Your terminal | Your browser |
| **Does** | Everything except creating the Access application | Copies the repository, then creates the Worker, database and bucket |
| **Then you** | Create the Access application when the script asks | Clone your copy and run the setup script |

Most people should use the setup script. The button still needs it to connect email and Access, so it only changes how you begin.

## If your domain already receives mail

Receiving mail in Cloudy Mail means turning on Cloudflare Email Routing, which takes over the MX records for the **whole domain**. If Google Workspace, Fastmail or another provider handles that domain today, its mail would stop arriving there.

Setup warns you before it does this. You can also run it with `--skip-receive`, which lets you send from Cloudy Mail and leaves your incoming mail alone.
