---
title: Start with the Deploy button
nav: Deploy button
description: Let Cloudflare copy the repository and create the resources, then finish with the setup script.
---
<p><a href="{{deploy}}"><strong>Deploy to Cloudflare</strong></a></p>

1. Open the link and follow the steps. Cloudflare copies the repository into your GitHub or GitLab account, then creates and deploys the Worker, the database and the bucket.
2. Fill in your address and display name. Leave `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` blank, because there's no Access application yet.
3. Clone your copy, and run setup in it to connect email and Access:

```bash
npm install && npm run setup
```

Until Access is set up, the app shows a page saying it's almost ready and refuses every request.

## Later pushes

The button also turns on Workers Builds, which deploys every push to your copy. Those builds use the tracked `wrangler.jsonc`, not the `wrangler.local.jsonc` that setup wrote on your computer. Deploying the template puts its settings in place of yours, and with its blank Access settings the mailbox locks itself.

Choose one way to deploy:

- **From your computer.** Disconnect the repository in the Worker's build settings, and run `npm run deploy` when you want to deploy.
- **From Workers Builds.** Make your copy of the repository private, commit `wrangler.local.jsonc` to it, and set the build's deploy command to `npm run deploy`. The file is ignored by Git, so add it with `git add -f wrangler.local.jsonc`.
- **From GitHub Actions.** Disconnect Workers Builds and follow [Deploying on merge](/docs/deploy-on-merge/), which keeps your settings in a secret.
