# cloudy-mail.dev

The website: a landing page and the documentation. It's deployed as its own Worker, `cloudy-mail-site`, with static files only. It shares nothing with the mailbox.

| Path | What |
|---|---|
| `home.html`, `routes.html`, `demo.md` | The landing page, the message diagram, and the text in the composer demo |
| `docs/*.md` | Documentation pages. Their order is `NAV` in `build.mjs`. |
| `assets/` | Styles, scripts, fonts, screenshots |
| `build.mjs` | Builds everything into `dist/` and fails on a broken internal link |
| `sky.mjs` | Draws the clouds |
| `_headers`, `cloudflare.config.ts` | Response headers and the Worker's config |
| `vite.config.js` | Serves `dist/` for `npm run site:dev` |

There's no site generator. The app already depends on `marked`, so one Node script and that library are enough. The composer demo runs a copy of the app's `src/markdown.js`, so it always matches what the app sends.

```bash
npm run site:dev
```

The screenshots and all the sample mail use made-up people at `example.com` addresses. Keep it that way.

## Putting it online

`.github/workflows/site.yml` checks the site on pull requests and, once turned on, deploys it when its files change on `main`. Set that up once:

1. Deploy the site from your computer and attach the domain. This needs cloudy-mail.dev to be in the Cloudflare account you're logged in to, and it makes the site public:

   ```bash
   SITE_DOMAIN=cloudy-mail.dev npm run site:deploy
   ```

2. Create an API token that can only deploy this one Worker. In the Cloudflare dashboard, go to **Account API tokens → Create Token**, limit it to the Worker `cloudy-mail-site`, and give it **Editor**. It needs nothing else. The Worker has to exist before you can pick it, which is why this comes second.

3. Store the token. `CLOUDFLARE_ACCOUNT_ID` is the same secret the mailbox deploy uses.

   ```bash
   gh secret set SITE_CLOUDFLARE_API_TOKEN
   ```

4. Turn deploys on:

   ```bash
   gh variable set DEPLOY_SITE --body true
   ```

`cloudflare.config.ts` only has the domain when `SITE_DOMAIN` is set. Later deploys leave it attached, and the token needs no access to the domain.
