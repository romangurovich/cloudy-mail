#!/usr/bin/env node
// Applies new database migrations: `npm run db:migrate`, or `npm run db:migrate:local` for `npm run dev`.
import { cf } from './cf.mjs';
import { LOCAL_DATABASE_ID, loadSettings } from './settings.mjs';

const { settings } = loadSettings();
const local = process.argv.includes('--local');

// The first deploy creates the database, so its ID may not be in the settings yet.
function findId() {
  const { ok, result, error } = cf(['d1', 'list', '--name', settings.databaseName]);
  const id = result?.find((d) => d.name === settings.databaseName)?.uuid;
  if (id) return id;
  console.error(ok ? `There's no database named "${settings.databaseName}". Run \`npm run setup\` first.` : error.message);
  return process.exit(1);
}

const id = local ? LOCAL_DATABASE_ID : settings.databaseId || findId();
const r = cf(['d1', 'migrations', 'apply', id, '--dir', 'migrations', ...(local ? ['--local'] : [])], { interactive: true });
process.exit(r.ok ? 0 : 1);
