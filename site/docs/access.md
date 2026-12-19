---
title: Protect it with Cloudflare Access
nav: Cloudflare Access
description: Access decides who can open your mailbox. Setup connects it, or you can do it by hand.
---
Cloudy Mail has no passwords of its own. Cloudflare Access signs people in before they reach the app, and the Worker checks the token Access adds to each request. Until you connect the two, the app refuses everyone.

`npm run setup` connects them for you.

## What setup does

Wrangler can't manage Access, so for this step setup uses [`cf`](https://developers.cloudflare.com/cf/), Cloudflare's newer command-line tool. npm downloads it when setup gets there.

1. **You sign in to `cf`.** It doesn't share wrangler's sign-in. It prints a link and a code, and you approve it in your browser. The sign-in can only change Access settings, and setup removes it when the step is done. If you already use `cf` and its sign-in covers Access, setup uses that one and leaves it alone.
2. **Setup looks for an Access application on your app's hostname.** If there is one, it uses that and doesn't change who can sign in.
3. **Otherwise it creates one.** It asks for the one email address to let in, and suggests the one you use for Cloudflare.
4. **It saves the application's AUD tag and your team domain** in `wrangler.local.jsonc`, and deploys again.

If your account has never used Zero Trust, setup gives you a link to pick a team name and the Free plan, and waits. Cloudflare asks for a payment method there, but the plan costs nothing.

> Everyone your policy allows can read and send all the mail in this mailbox. Only include people you'd give your password to.

To change who can sign in later, edit the application's policy in the dashboard, under **Zero Trust → Access controls → Applications**. To let an AI agent in as well, see [Connect an AI agent](/docs/agents/).

## Use an API token

If `CLOUDFLARE_API_TOKEN` is set, `cf` uses it and you don't sign in. Besides what the rest of setup needs, the token needs these account permissions:

- **Access: Apps and Policies Write**
- **Access: Organizations, Identity Providers, and Groups Read**

## Do it by hand

Answer `n` when setup offers to create the application. It prints a direct link and waits for you to paste the tag.

1. In the Cloudflare dashboard, go to **Zero Trust → Access controls → Applications → Add an application → Self-hosted**. The first time, it asks you to pick a team name and the free plan.
2. Set the **public hostname** to your app's hostname, such as `mail.example.com`.
3. Add a policy: **Allow → Include → Emails →** your email address.
4. Save, then copy the **Application Audience (AUD) Tag**. It's on the application, under **Additional settings**, and is 64 characters long.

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
| "Cloudy Mail is almost ready" | The Worker has no Access settings. Run setup again, or give it the tag as above. |
| "Not signed in" | The request had no valid Access token. Check that the application's hostname matches the app's, and that `ACCESS_AUD` and `ACCESS_TEAM_DOMAIN` belong to that application. |
| Access says you don't have permission | Your email isn't in the application's policy. |
| A sign-in page with no way in that works for you | Add a login method in Zero Trust, such as [One-time PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/). A new team may only offer signing in with Cloudflare, which is limited to members of your Cloudflare account. |
| The sign-in code goes to the mailbox you're trying to open | Let in an address you can read somewhere else. Change it in the application's policy. |
