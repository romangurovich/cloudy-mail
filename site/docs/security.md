---
title: Security
description: How the app keeps other people out of your mailbox, and keeps the mail itself from doing harm.
---
## Who can get in

Cloudflare Access signs you in before a request reaches the Worker. The Worker doesn't rely on that alone. It checks the Access token on every request, for the pages as well as the API: its signature, issuer, audience and expiry.

It fails closed. If the Access settings are missing, the app refuses everyone.

Access is the only lock, and the mailbox has no separate user accounts. Anyone your Access policy allows can read, send and delete all the mail.

## Mail is treated as untrusted

- **No scripts.** HTML messages open in a sandboxed `iframe` that doesn't allow scripts.
- **No remote content by default.** A content security policy on that frame blocks images and fonts from the internet until you choose **Show images**. That includes tracking pixels.
- **Attachments can't act as the app.** They're served with `Content-Security-Policy: sandbox` and `nosniff`. Only PNG, JPEG, GIF and WebP images and PDFs can open in the browser. Everything else downloads.
- **Quoted text stays text.** When you reply or forward, characters in the received text that would turn into formatting or HTML are escaped.

## Changes have to come from the app

Every request that changes something needs an `X-Requested-With` header, which another website can't add without permission the app never gives. Requests that the browser labels as cross-origin are refused as well.

## Where your data is

Your mail is in the D1 database and R2 bucket in your own Cloudflare account. Cloudy Mail sends nothing to its developers and has no analytics.

It isn't end-to-end encrypted. Cloudflare handles your messages to deliver and store them, and anyone who can manage your Cloudflare account can read them. Protect that account with two-factor authentication.

## Settings to be careful with

- `DEV_BYPASS_AUTH` turns sign-in off for local development. Never set it on a deployed Worker.
- `wrangler.local.jsonc` has your address, hostname, database id and Access settings. Don't commit it to a public repository.

## Report a problem

Describe what you found in a [GitHub issue]({{repo}}/issues). Issues are public, so leave out your own address, hostname and mail.
