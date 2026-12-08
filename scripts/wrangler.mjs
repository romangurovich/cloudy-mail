#!/usr/bin/env node
// Runs wrangler against this install's config: wrangler.local.jsonc (written by `npm run setup`,
// gitignored) when it exists, otherwise the tracked wrangler.jsonc template.
//
//   npm run wrangler -- tail
//   npm run wrangler -- secret put FORWARD_TO
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const LOCAL = 'wrangler.local.jsonc';
const args = process.argv.slice(2);
const config = existsSync(LOCAL) && !args.includes('--config') && !args.includes('-c') ? ['--config', LOCAL] : [];

const r = spawnSync('npx', ['--no-install', 'wrangler', ...args, ...config], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
process.exit(r.status ?? 1);
