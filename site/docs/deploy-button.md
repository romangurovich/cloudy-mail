---
title: Start with the Deploy button
nav: Deploy button
description: Let Cloudflare copy the repository and create the resources, then finish with the setup script.
---
<p><a href="{{deploy}}"><strong>Deploy to Cloudflare</strong></a></p>

1. Open the link and follow the steps. Cloudflare copies the repository into your GitHub or GitLab account, then creates and deploys the Worker, the database and the bucket.
2. Clone your copy, and run setup in it. It asks for your address, creates the database tables, and connects email and Access:

```bash
npm install && npm run setup
```

If you gave the Worker another name than `cloudy-mail`, pass it to setup: `npm run setup -- --worker <name>`. Setup then finds that Worker and goes on with its database and bucket.

Until Access is set up, the app shows a page saying it's almost ready and refuses every request.

## Later pushes

The button also turns on Workers Builds, which deploys every push to your copy. Those builds don't have the `mailbox.local.json` that setup wrote on your computer, so they put the default settings in place of yours. Those have no Access settings, so the mailbox locks itself.

Choose one way to deploy:

- **From your computer.** Disconnect the repository in the Worker's build settings, and run `npm run deploy` when you want to deploy.
- **From Workers Builds.** Make your copy of the repository private, commit `mailbox.local.json` to it, and set the build's deploy command to `npm run deploy`. The file is ignored by Git, so add it with `git add -f mailbox.local.json`.
- **From GitHub Actions.** Disconnect Workers Builds and follow [Deploying on merge](/docs/deploy-on-merge/), which keeps your settings in a secret.
