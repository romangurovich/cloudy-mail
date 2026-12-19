// The Worker's config. It's the same for every install: your own settings are in mailbox.local.json, which
// `npm run setup` writes and git ignores. scripts/settings.mjs lists them, with the defaults used without it.
//
// To also forward incoming mail somewhere, run `npm run setup -- --forward-to <address>`. The address is
// stored as a Worker secret, so it isn't in a file.
import { bindings, defineConfig } from 'cf/config';
import { DEFAULTS, LOCAL_DATABASE_ID, loadSettings } from './scripts/settings.mjs';

const { settings } = loadSettings();
// `npm run dev` runs src/dev.js, which has no sign-in, with a database of its own. See vite.config.js.
const dev = Boolean(process.env.CLOUDY_MAIL_DEV);
const databaseId = dev ? LOCAL_DATABASE_ID : settings.databaseId;

export default defineConfig({
  ...(settings.accountId && { accountId: settings.accountId }),
  worker: {
    name: settings.worker,
    entrypoint: dev ? 'src/dev.js' : 'src/index.js',
    compatibilityDate: '2026-12-01',

    // Your own hostname, behind a Cloudflare Access application.
    ...(settings.hostname && { domains: [settings.hostname], workersDev: false, previewUrls: false }),

    // public/, through Vite. The Worker runs before it, so the Access check covers the UI too.
    assets: { runWorkerFirst: true },

    env: {
      ASSETS: bindings.assets(),
      // Cloudflare Email Service, restricted to your own address once there is one.
      EMAIL: bindings.sendEmail(settings.address === DEFAULTS.address ? {} : { allowedSenderAddresses: [settings.address] }),
      // Created by the first deploy if they don't exist.
      DB: bindings.d1({ name: settings.databaseName, ...(databaseId && { id: databaseId }) }),
      MAIL: bindings.r2({ name: settings.bucket }),

      FROM_EMAIL: bindings.text(settings.address),
      FROM_NAME: bindings.text(settings.displayName),
      APP_NAME: bindings.text(settings.appName),
      ACCESS_TEAM_DOMAIN: bindings.text(settings.accessTeamDomain),
      ACCESS_AUD: bindings.text(settings.accessAud),
      MCP_ACCESS: bindings.text(settings.mcpAccess),
      // Only in the config of an old install. Setup makes it a secret.
      ...(settings.forwardTo && { FORWARD_TO: bindings.text(settings.forwardTo) }),
    },

    observability: { enabled: true },
  },
});
