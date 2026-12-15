#!/usr/bin/env node
// Deploys the Worker and applies new migrations: `npm run deploy`.
//
// Migrations go first, so the new code never meets the old schema and mail that arrives meanwhile is
// still stored. They have to keep working with the code that's already running. Without
// wrangler.local.jsonc this is a first deploy from the template, which is what creates the database.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const deploy = ['deploy'];
const migrate = ['d1', 'migrations', 'apply', 'DB', '--remote'];

for (const args of existsSync('wrangler.local.jsonc') ? [migrate, deploy] : [deploy, migrate]) {
  const r = spawnSync(process.execPath, ['scripts/wrangler.mjs', ...args], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
