---
title: Upgrading
description: Get the latest version, and move an older install to the current settings file.
---
## Get the latest version

```bash
git pull
```

```bash
npm install
```

```bash
npm run deploy
```

`npm run deploy` applies any new database migrations and then deploys the Worker. Your settings are in `mailbox.local.json`, which Git ignores, so pulling doesn't touch them.

If you started with the Deploy button, your copy isn't linked to this repository, so `git pull` won't bring in new versions. Clone this repository instead, copy your `mailbox.local.json` into it, and run `npm install` and `npm run deploy` there. If Workers Builds still deploys your old copy, [disconnect it](/docs/deploy-button/#later-pushes) first.

## Hear about new versions

Security fixes and changes that need action are announced as [releases](https://github.com/romangurovich/cloudy-mail/releases). To be notified of each one, open the [repository](https://github.com/romangurovich/cloudy-mail) on GitHub and choose **Watch → Custom → Releases**.

## Installs that used Wrangler

Cloudy Mail used to run on Wrangler, and kept your settings in `wrangler.local.jsonc`. That file still works. The new tool, `cf`, has a sign-in of its own, so sign in once before you deploy:

```bash
npx cf auth login
```

The next time you run `npm run setup`, it writes your settings to `mailbox.local.json` and no longer uses the old file. It carries over your address, names, hostname, Access settings, database and bucket. If you added anything else to the old file by hand, put it in `cloudflare.config.ts`.

If GitHub Actions deploys for you, its `WRANGLER_LOCAL_CONFIG` secret still works too. After you've run setup, [set the new one](/docs/deploy-on-merge/#when-your-settings-change).

### If your settings are still in `wrangler.jsonc`

The earliest versions kept them in that file, which Git tracked and which no longer exists. Move them out of the way before you pull:

```bash
mv wrangler.jsonc wrangler.local.jsonc
```

```bash
git checkout wrangler.jsonc && git pull && npm install
```

Then run `npm run setup`, which also turns `FORWARD_TO` into a secret.
