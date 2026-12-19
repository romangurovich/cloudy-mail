// This install's settings. `npm run setup` writes them to mailbox.local.json (gitignored), and
// cloudflare.config.ts turns them into the Worker's config. Without that file you get the defaults below.
//
// Installs from before Cloudy Mail used the cf CLI have a Wrangler config instead. It's still read, so they
// keep deploying as they are, and the next `npm run setup` writes mailbox.local.json from it.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
export const SETTINGS = 'mailbox.local.json';
const OLD_CONFIGS = ['wrangler.local.jsonc', 'wrangler.jsonc'];

/** What `npm run dev` calls its database. cf needs an ID even for one that's only on this computer. */
export const LOCAL_DATABASE_ID = '3f2b8c1e-5a4d-4e6f-9a7b-1c2d3e4f5a6b';

export const DEFAULTS = {
  /** Name of the Worker. */
  worker: 'cloudy-mail',
  /** Only needed if your Cloudflare login has several accounts. */
  accountId: null,
  /** Where the app is served. Without one, it's on workers.dev. */
  hostname: null,
  /** The address you send and receive as. Its domain must be on Cloudflare. */
  address: 'you@example.com',
  /** Display name on outgoing mail. */
  displayName: 'Your Name',
  /** Shown in the app header and browser tab. */
  appName: 'Cloudy Mail',
  /** Cloudflare Access: the team domain and the application's AUD tag. The app stays locked until both are set. */
  accessTeamDomain: '',
  accessAud: '',
  /** What AI agents connected to /mcp may do: "full", "draft" (no sending), "read" or "off". */
  mcpAccess: 'full',
  databaseName: 'cloudy-mail',
  /** Without an ID, the first deploy creates the database. */
  databaseId: null,
  bucket: 'cloudy-mail',
};

function parseJsonc(text) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      out += ch;
      if (ch === '\\') out += text[++i];
      else if (ch === '"') inStr = false;
    } else if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1;
    } else out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** Reads a Wrangler config the way older versions of setup wrote it. */
function fromWrangler(config) {
  const vars = config.vars || {};
  const database = config.d1_databases?.[0] || {};
  const settings = {
    worker: config.name,
    accountId: config.account_id,
    hostname: config.routes?.find((r) => r.custom_domain)?.pattern,
    address: vars.FROM_EMAIL,
    displayName: vars.FROM_NAME,
    appName: vars.APP_NAME,
    accessTeamDomain: vars.ACCESS_TEAM_DOMAIN,
    accessAud: vars.ACCESS_AUD,
    mcpAccess: vars.MCP_ACCESS,
    databaseName: database.database_name,
    databaseId: database.database_id,
    bucket: config.r2_buckets?.[0]?.bucket_name,
    // Once a plain variable, now a secret. Setup moves it.
    forwardTo: vars.FORWARD_TO,
  };
  return Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== undefined));
}

/** Returns { settings, file }. `file` is where they came from, or null if these are only the defaults. */
export function loadSettings() {
  for (const file of [SETTINGS, ...OLD_CONFIGS]) {
    const path = join(ROOT, file);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, 'utf8');
    try {
      const own = file === SETTINGS ? JSON.parse(text) : fromWrangler(parseJsonc(text));
      return { settings: { ...DEFAULTS, ...own }, file };
    } catch (err) {
      throw new Error(`Couldn't read ${file}: ${err.message}`);
    }
  }
  return { settings: { ...DEFAULTS }, file: null };
}

export function saveSettings(settings) {
  const own = Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, settings[key] ?? DEFAULTS[key]]));
  writeFileSync(join(ROOT, SETTINGS), `${JSON.stringify(own, null, 2)}\n`);
}
