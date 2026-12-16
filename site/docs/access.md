---
title: Protect it with Cloudflare Access
nav: Cloudflare Access
description: The one step you do by hand. Access decides who can open your mailbox.
---
Cloudy Mail has no passwords of its own. Cloudflare Access signs people in before they reach the app, and the Worker checks the token Access adds to each request. Until you connect the two, the app refuses everyone.

Wrangler can't create Access applications, so you do this part in the dashboard. `npm run setup` stops at the right moment, prints a direct link and waits for you to paste the tag.

## Create the application

1. In the Cloudflare dashboard, go to **Zero Trust → Access controls → Applications → Add an application → Self-hosted**. The first time, it asks you to pick a team name and the free plan.
2. Set the **public hostname** to your app's hostname, such as `mail.example.com`.
3. Add a policy: **Allow → Include → Emails →** your email address.
4. Save, then copy the **Application Audience (AUD) Tag**. It's on the application, under **Additional settings**, and is 64 characters long.

> Everyone your policy allows can read and send all the mail in this mailbox. Only include people you'd give your password to.

To let an AI agent in as well, see [Connect an AI agent](/docs/agents/).

## Give the tag to Cloudy Mail

Paste it when setup asks. If setup isn't running, pass it as a flag:

```bash
npm run setup -- --access-aud <aud>
```

Or edit `wrangler.local.jsonc` yourself. Set `ACCESS_AUD` to the tag and `ACCESS_TEAM_DOMAIN` to `https://<team>.cloudflareaccess.com`, then deploy:

```bash
npm run deploy
```

## If you can't get in

| You see | Do this |
|---|---|
| "Cloudy Mail is almost ready" | The Worker has no Access settings. Give it the tag, as above. |
| "Not signed in" | The request had no valid Access token. Check that the application's hostname matches the app's, and that `ACCESS_AUD` and `ACCESS_TEAM_DOMAIN` belong to that application. |
| Access says you don't have permission | Your email isn't in the application's policy. |
