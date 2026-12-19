// The website at cloudy-mail.dev: static files only, in a Worker of its own. It shares nothing with the
// mailbox Worker, whose config is ../cloudflare.config.ts. cf uses the one in the folder it runs in, so run
// it from site/ (the site:* npm scripts do).
//
// The domain is only set when SITE_DOMAIN is. It's attached once, by hand, and later deploys leave it alone,
// so the token that deploys the site needs no access to the zone. See site/README.md.
import { defineConfig } from 'cf/config';

const domain = process.env.SITE_DOMAIN;

export default defineConfig({
  worker: {
    name: 'cloudy-mail-site',
    compatibilityDate: '2026-12-01',
    assets: { notFoundHandling: '404-page' },
    ...(domain && { domains: [domain] }),
    workersDev: false,
    previewUrls: false,
  },
});
