#!/usr/bin/env node
// Deploys the Worker and applies new migrations: `npm run deploy`.
//
// Migrations go first, so the new code never meets the old schema and mail that arrives meanwhile is
// still stored. They have to keep working with the code that's already running. Without a database ID
// this is a first deploy with the default settings, which is what creates the database.
import { spawnSync } from 'node:child_process';
import { loadSettings } from './settings.mjs';

const { settings } = loadSettings();
// In CI, where nobody can answer, cf stops if the Worker was changed some other way, such as in the
// dashboard. These settings win, as they do when you accept cf's question.
const deploy = ['node_modules/cf/bin/cf', 'deploy', ...(process.env.CI || !process.stdin.isTTY ? ['--force'] : [])];
const migrate = ['scripts/migrate.mjs'];

// cf lists the Worker's settings (address, Access details), and a public repository's logs are public.
// So in CI it's only shown if something fails, without those values.
const quiet = Boolean(process.env.CI);
const redact = (text) => {
  const domain = settings.address.split('@')[1];
  const values = [...Object.values(settings), domain].filter((v) => typeof v === 'string' && v.length > 3);
  return values.sort((a, b) => b.length - a.length).reduce((t, v) => t.replaceAll(v, '***'), text);
};

for (const args of settings.databaseId ? [migrate, deploy] : [deploy, migrate]) {
  const r = spawnSync(process.execPath, args, quiet ? { encoding: 'utf8' } : { stdio: 'inherit' });
  if (r.status === 0) continue;
  if (quiet) console.error(redact(`${r.stdout}${r.stderr}`));
  process.exit(r.status ?? 1);
}
