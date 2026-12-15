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

`npm run deploy` applies any new database migrations and then deploys the Worker. Your settings are in `wrangler.local.jsonc`, which Git ignores, so pulling doesn't touch them.

If you started with the Deploy button, your copy isn't linked to this repository, so `git pull` won't bring in new versions. Clone this repository instead, copy your `wrangler.local.jsonc` into it, and run `npm install` and `npm run deploy` there. If Workers Builds still deploys your old copy, [disconnect it](/docs/deploy-button/#later-pushes) first.

## Hear about new versions

Security fixes and changes that need action are announced as [releases](https://github.com/romangurovich/cloudy-mail/releases). To be notified of each one, open the [repository](https://github.com/romangurovich/cloudy-mail) on GitHub and choose **Watch → Custom → Releases**.

## Installs that kept settings in `wrangler.jsonc`

Early versions stored your settings in `wrangler.jsonc`. Run setup once to move them:

```bash
npm run setup
```

It copies your settings into `wrangler.local.jsonc` and turns `FORWARD_TO` into a secret. Then restore the template:

```bash
git checkout wrangler.jsonc
```
