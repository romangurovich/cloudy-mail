// Runs Cloudflare's command-line tool, cf, for the other scripts.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

// Started directly rather than through npx, which needs a shell on Windows that would mangle JSON arguments.
const CF = join(import.meta.dirname, '../node_modules/cf/bin/cf');

const strip = (s) => (s || '').replace(/\x1b\[[0-9;]*m/g, '');

/**
 * Returns { ok, result, error, output }: the JSON that cf printed, or why it failed ({ message, status, errors }).
 * `interactive` gives cf the terminal instead, so only `ok` is set. `input` is piped to it, e.g. a
 * secret's value, so that never appears in the command line or the shell history.
 */
export function cf(args, { interactive = false, input, env = process.env } = {}) {
  const r = spawnSync(process.execPath, [CF, ...args], {
    env,
    encoding: 'utf8',
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: interactive ? 'inherit' : [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  });
  const ok = r.status === 0;
  const stdout = strip(r.stdout);
  const stderr = strip(r.stderr);
  const output = `${stdout}${stderr}`.trim();
  let result = null;
  let error = null;
  if (ok) {
    try {
      result = JSON.parse(stdout);
    } catch {} // Not every command prints JSON.
  } else if (!interactive) {
    try {
      // One line of JSON, though others may follow it.
      error = JSON.parse(stderr.split('\n').findLast((l) => l.startsWith('{"error"'))).error;
    } catch {
      error = { message: r.error?.message || output || `cf ${args[0]} stopped before it finished.` };
    }
  }
  return { ok, result, error, output };
}

/**
 * What Cloudy Mail asks for when you sign in. Left to itself, cf asks for every permission it knows, nearly 500.
 * These are the ones Cloudflare documents for the requests that setup and deploys make.
 */
export const SCOPES = [
  'account:read', 'user:read', 'zone:read', // which account, login and domain
  'workers_scripts:write', 'workers_routes:write', 'workers-observability.read', // deploy, secrets, hostname, live logs
  'd1:write', 'workers-r2.read', 'workers-r2.write', // database and bucket
  'email-sending.read', 'email-sending.write',
  'email-routing-address.read', 'email-routing-address.write', // where copies are forwarded
  'email-routing-account-rule.read', 'email-routing-rule.read', 'email-routing-rule.write',
  'zone-settings.read', 'zone-settings.write', // turning on Email Routing
  'access-org.read', 'access-app.read', 'access-app.write', 'access-policy.read', 'access-policy.write',
];
