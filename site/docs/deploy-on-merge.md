---
title: Deploying on merge
description: Let GitHub Actions deploy your mailbox each time something is merged to main.
---
The repository includes a workflow, `.github/workflows/ci.yml`, that checks every pull request. It can also deploy `main` and apply new migrations after each merge. That part is off until you turn it on.

## Turn it on

1. Run `npm run setup` first, so that the Worker and `wrangler.local.jsonc` exist.
2. In the Cloudflare dashboard, go to **Account API tokens → Create Token** and pick the **Edit Cloudflare Workers** template. Add **D1: Edit**, which the template leaves out. Limit the token to your account and your domain.
3. In your copy of the repository, add three secrets and then the variable that turns deploys on. The first two commands ask for the value:

```bash
gh secret set CLOUDFLARE_API_TOKEN
```

```bash
gh secret set CLOUDFLARE_ACCOUNT_ID
```

```bash
gh secret set WRANGLER_LOCAL_CONFIG < wrangler.local.jsonc
```

```bash
gh variable set DEPLOY_ON_MERGE --body true
```

The next push to `main` deploys.

## When your settings change

The workflow deploys with the settings in the `WRANGLER_LOCAL_CONFIG` secret, not the file on your computer. After you change `wrangler.local.jsonc`, by hand or with setup, set the secret again:

```bash
gh secret set WRANGLER_LOCAL_CONFIG < wrangler.local.jsonc
```

Otherwise the next merge puts the old settings back. Worker secrets such as `FORWARD_TO` aren't affected by deploys.

## What ends up in the logs

Anyone can read the Actions logs of a public repository. Wrangler normally prints a Worker's settings when it deploys, including your address and Access details, so the workflow limits it to errors. Keep `WRANGLER_LOG: error` if you change the deploy step.

## Turn it off

```bash
gh variable set DEPLOY_ON_MERGE --body false
```
