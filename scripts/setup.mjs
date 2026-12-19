#!/usr/bin/env node
// Cloudy Mail setup: connects this project to your Cloudflare account, end to end.
//
//   npm run setup                       interactive
//   npm run setup -- --help             all flags (for scripted / repeat runs)
//
// Safe to re-run: every step checks the current state first and only changes what's missing.
//
// Your install's settings go in wrangler.local.jsonc (gitignored), so the tracked wrangler.jsonc stays
// the template and `git pull` keeps working. The forwarding address is a Worker secret, never a file.
// Until a run finishes, your answers are also in .setup-progress.json, so the next one can carry on.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout, argv, env as processEnv, exit } from 'node:process';

/* ------------------------------------------------------------------------------------------------ */
/* Flags                                                                                            */

const FLAGS = {
  address: 'Address to send and receive as, e.g. you@example.com',
  'display-name': 'Display name on outgoing mail',
  hostname: 'Where the app is served, e.g. mail.example.com',
  'forward-to': 'Also forward incoming mail here ("none" to stop; omit to keep the current setting)',
  worker: 'Worker name (default: from wrangler.jsonc)',
  'access-email': 'Who can sign in, when setup creates the Access application (default: your Cloudflare login)',
  'access-aud': 'AUD tag of an Access application you made yourself (omit to have setup create one)',
  'access-team-domain': 'Access team domain, e.g. https://yourteam.cloudflareaccess.com (detected if omitted)',
  'skip-receive': 'Send-only: leave Email Routing alone',
  yes: 'Accept defaults and confirm every step without asking',
};

const args = {};
for (let i = 2; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--help' || a === '-h') {
    console.log('Usage: npm run setup -- [flags]\n');
    for (const [k, v] of Object.entries(FLAGS)) console.log(`  --${k.padEnd(20)} ${v}`);
    exit(0);
  }
  const m = a.match(/^--([a-z-]+)(?:=(.*))?$/);
  if (!m || !(m[1] in FLAGS)) fail(`Unknown argument: ${a}. Run with --help.`);
  const boolean = m[1] === 'yes' || m[1] === 'skip-receive';
  args[m[1]] = boolean ? true : m[2] ?? argv[++i];
}

/* ------------------------------------------------------------------------------------------------ */
/* Output and prompts                                                                               */

const c = (code) => (s) => (stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = c(1);
const dim = c(2);
const green = c(32);
const yellow = c(33);
const red = c(31);

let stepNo = 0;
const step = (title) => console.log(`\n${bold(`${++stepNo}. ${title}`)}`);
const ok = (msg) => console.log(`   ${green('✓')} ${msg}`);
const info = (msg) => console.log(`   ${msg}`);
const warn = (msg) => console.log(`   ${yellow('!')} ${msg}`);
let answersSaved = false;
function fail(msg) {
  console.error(`\n${red('✘')} ${msg}`);
  if (answersSaved) console.error(dim('  Your answers are saved. Run setup again to carry on with them.'));
  exit(1);
}

let rl;
const prompt = () => (rl ||= createInterface({ input: stdin, output: stdout }));

async function ask(question, def, { validate } = {}) {
  if (args.yes && def) return def;
  if (!stdin.isTTY) fail(`No terminal to ask "${question}". Pass it as a flag (see --help).`);
  for (;;) {
    const answer = (await prompt().question(`   ${question}${def ? dim(` [${def}]`) : ''}: `)).trim() || def || '';
    const problem = validate?.(answer);
    if (!problem) return answer;
    warn(problem);
  }
}

async function confirm(question, def = true) {
  if (args.yes) return true;
  if (!stdin.isTTY) fail(`No terminal to confirm "${question}". Re-run with --yes to accept every step.`);
  const a = (await prompt().question(`   ${question} ${dim(def ? '[Y/n]' : '[y/N]')} `)).trim().toLowerCase();
  return a ? a.startsWith('y') : def;
}

/* ------------------------------------------------------------------------------------------------ */
/* Wrangler                                                                                         */

const childEnv = { ...processEnv };
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

/**
 * Runs wrangler and returns its output. `interactive` streams to the terminal instead. `config` points
 * it at this install's wrangler.local.jsonc (for commands about the Worker itself). `input` is piped
 * to stdin, e.g. a secret's value, so it never appears in the command line or the shell history.
 */
function wrangler(argList, { interactive = false, allowFail = false, config = false, input } = {}) {
  const r = spawnSync('npx', ['--no-install', 'wrangler', ...argList, ...(config ? ['--config', CONFIG] : [])], {
    env: childEnv,
    encoding: 'utf8',
    input,
    stdio: interactive ? 'inherit' : [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });
  const out = interactive ? '' : strip(`${r.stdout || ''}${r.stderr || ''}`);
  if (r.status !== 0 && !allowFail) {
    if (out) console.error(dim(out.trim().split('\n').slice(-15).join('\n')));
    fail(`wrangler ${argList.join(' ')} failed.`);
  }
  return { ok: r.status === 0, out, stdout: interactive ? '' : strip(r.stdout || '') };
}

const findDatabase = (name) => JSON.parse(wrangler(['d1', 'list', '--json']).out.replace(/^[^[]*/, '')).find((d) => d.name === name);

/**
 * Lists the account's R2 buckets. Until someone subscribes to R2, which has a free tier but goes through
 * the dashboard's checkout, every R2 request fails with code 10042. No command can do that step, so wait for it.
 */
async function listBuckets(accountId) {
  for (let first = true; ; first = false) {
    const r = wrangler(['r2', 'bucket', 'list'], { allowFail: true });
    if (r.ok) return r.out;
    if (!/code: 10042\b/.test(r.out)) {
      console.error(dim(r.out.trim().split('\n').slice(-15).join('\n')));
      fail('Couldn\'t list your R2 buckets.');
    }
    const dash = accountId ? `https://dash.cloudflare.com/${accountId}/r2/overview` : 'https://dash.cloudflare.com/?to=/:account/r2/overview';
    if (args.yes || !stdin.isTTY) fail(`R2 isn't turned on in this Cloudflare account. Subscribe to it at ${dash} (it has a free tier), then run setup again.`);
    if (first) {
      warn('R2 isn\'t turned on in this Cloudflare account. Cloudy Mail keeps attachments there.');
      info('Cloudflare only lets you do that in the dashboard, once per account:');
      info(`  1. Open ${bold(dash)}`);
      info('  2. Complete the checkout. R2 has a free tier, and bills monthly for use beyond it.');
    } else warn('R2 still isn\'t on. It can take a moment after the checkout.');
    await prompt().question('   Press Enter when it\'s done (Ctrl+C to stop): ');
  }
}

/** The address a deployed Worker sends as: null if there's no such Worker, '' if it isn't a Cloudy Mail. */
function deployedAddress(worker) {
  const json = (argList) => {
    const r = wrangler([...argList, '--name', worker, '--json'], { allowFail: true });
    if (r.ok) return JSON.parse(r.stdout.slice(r.stdout.indexOf('{')));
    if (/code: 10007/.test(r.out)) return null; // "This Worker does not exist on your account."
    console.error(dim(r.out.trim()));
    return fail(`Couldn't check whether the Worker "${worker}" already exists.`);
  };
  const deployment = json(['deployments', 'status']);
  if (!deployment) return null;
  const version = json(['versions', 'view', deployment.versions[0].version_id]);
  return version?.resources?.bindings?.find((b) => b.name === 'FROM_EMAIL')?.text?.toLowerCase() || '';
}

/** Whether the Worker forwards incoming mail: false if it doesn't or there's no such Worker, null if that can't be told. */
function isForwarding(worker) {
  const r = wrangler(['secret', 'list', '--name', worker, '--format', 'json'], { allowFail: true });
  if (r.ok) return /"name":\s*"FORWARD_TO"/.test(r.stdout);
  return /code: 10007|Worker ".*" not found/.test(r.out) ? false : null;
}

/** Cloudflare only forwards to addresses whose owner has clicked the link it emails them. */
function verifyDestination(address) {
  const row = wrangler(['email', 'routing', 'addresses', 'list'], { allowFail: true })
    .out.split('\n')
    .map((l) => l.split('│').map((cell) => cell.trim()))
    .find((cells) => cells[2]?.toLowerCase() === address.toLowerCase());
  if (!row) {
    wrangler(['email', 'routing', 'addresses', 'create', address]);
    warn(`Sent a verification email to ${address}. Click its link; until then, mail is stored but not forwarded.`);
  } else if (!/^\d{4}-\d\d-\d\d/.test(row[3] || '')) {
    warn(`${address} isn't verified yet. Click the link Cloudflare emailed it; until then, mail is stored but not forwarded.`);
  } else ok(`${address} is verified.`);
}

/**
 * A fresh clone doesn't know about other installs in the account. Under the same Worker name it would deploy
 * over one and share its database, so stop unless it's the same mailbox (say, from the Deploy button).
 */
async function checkNameIsFree(worker, address) {
  const current = deployedAddress(worker);
  if (current === address) return ok(`Found your existing install (Worker "${worker}").`);
  if (current) warn(`The Worker "${worker}" already exists. It's the mailbox for ${current}.`);
  else if (current === '') warn(`A Worker named "${worker}" already exists, and it doesn't look like Cloudy Mail.`);
  else if (findDatabase(worker)) warn(`There's no Worker named "${worker}", but there is a database with that name.`);
  else return;
  if (current !== null) info(`Going on would replace it with the mailbox for ${address}, using the database and bucket named "${worker}" if they exist.`);
  else info(`Going on would keep the mail for ${address} in that database, along with anything already there.`);
  // --yes alone isn't enough: the name may only be the default. Passing --worker as well says it's meant.
  const goOn = args.yes ? Boolean(args.worker) : await confirm('Use it anyway?', false);
  if (!goOn) {
    fail(`Nothing was changed. For a separate mailbox, pick another name: npm run setup -- --worker ${worker}-2${args.yes ? `\n  To use this one anyway, add --worker ${worker}.` : ''}`);
  }
}

/* ------------------------------------------------------------------------------------------------ */
/* wrangler.jsonc                                                                                   */

/** The tracked template (also what the Deploy button uses) and this install's own copy. */
const TEMPLATE = 'wrangler.jsonc';
const CONFIG = 'wrangler.local.jsonc';

/** Your answers from a run that hasn't finished (gitignored, and deleted at the end). */
const PROGRESS = '.setup-progress.json';

function loadProgress() {
  try {
    return JSON.parse(readFileSync(PROGRESS, 'utf8'));
  } catch {
    return null;
  }
}

function saveProgress(answers) {
  writeFileSync(PROGRESS, `${JSON.stringify(answers, null, 2)}\n`, { mode: 0o600 });
  answersSaved = true;
}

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

function renderConfig(cfg) {
  const j = (v) => JSON.stringify(v);
  return `// This install's config, written by \`npm run setup\` and gitignored. The tracked wrangler.jsonc
// is the template. The forwarding address (FORWARD_TO) is a Worker secret, not a var.
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": ${j(cfg.worker)},
  "main": "src/index.js",
  "compatibility_date": ${j(cfg.compatibilityDate)},
${cfg.accountId ? `  "account_id": ${j(cfg.accountId)},\n` : ''}
  // Served on your own hostname, behind a Cloudflare Access application.
  "routes": [{ "pattern": ${j(cfg.hostname)}, "custom_domain": true }],
  "workers_dev": false,
  "preview_urls": false,

  // The Worker runs before static assets, so the Access check covers the UI too.
  "assets": {
    "directory": "./public",
    "binding": "ASSETS",
    "run_worker_first": true
  },

  // Cloudflare Email Service, restricted to your own address.
  "send_email": [{ "name": "EMAIL", "allowed_sender_addresses": [${j(cfg.address)}] }],

  "d1_databases": [{ "binding": "DB", "database_name": ${j(cfg.dbName)}, ${cfg.dbId ? `"database_id": ${j(cfg.dbId)}, ` : ''}"migrations_dir": "migrations" }],
  "r2_buckets": [{ "binding": "MAIL", "bucket_name": ${j(cfg.bucket)} }],

  "vars": {
    "FROM_EMAIL": ${j(cfg.address)},
    "FROM_NAME": ${j(cfg.displayName)},
    "APP_NAME": ${j(cfg.appName)},
    "ACCESS_TEAM_DOMAIN": ${j(cfg.teamDomain)},
    "ACCESS_AUD": ${j(cfg.aud)},
    // What AI agents connected to /mcp may do: "full", "draft" (no sending), "read" or "off".
    "MCP_ACCESS": ${j(cfg.mcpAccess)}
  },

  "observability": { "enabled": true }
}
`;
}

/* ------------------------------------------------------------------------------------------------ */
/* DNS (over HTTPS, so nothing here touches your local resolver cache)                              */

async function dns(name, type) {
  try {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, {
      headers: { accept: 'application/dns-json' },
    });
    const d = await r.json();
    return (d.Answer || []).filter((a) => a.type === { MX: 15, TXT: 16 }[type]).map((a) => a.data.replace(/^"|"$/g, '').replace(/" "/g, ''));
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------------------------------ */

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

async function main() {
  console.log(bold('\nCloudy Mail setup'));
  console.log(dim('Connects this project to Cloudflare: sending, receiving, storage, Access and deploy.'));

  // Flags win over the saved answers. Another address means another mailbox, so then none of them apply.
  let saved = loadProgress();
  if (saved && args.address && args.address.toLowerCase() !== saved.address) saved = null;
  let resume = false;
  if (saved) {
    saved = {
      ...saved,
      displayName: args['display-name'] || saved.displayName,
      hostname: args.hostname?.toLowerCase() || saved.hostname,
      worker: args.worker || saved.worker,
      skipReceive: args['skip-receive'] || saved.skipReceive,
    };
    console.log('\n   Setup didn\'t finish last time. These are your answers:');
    info(bold(`${saved.displayName} <${saved.address}> at https://${saved.hostname}`) + dim(` (Worker "${saved.worker}"${saved.skipReceive ? ', send-only' : ''})`));
    resume = await confirm('Carry on with them?');
  }

  /* --- 1. Cloudflare login ------------------------------------------------------------------------ */
  step('Cloudflare account');
  if (!wrangler(['--version'], { allowFail: true }).ok) fail('Wrangler is not installed here. Run `npm install` first.');
  let who = wrangler(['whoami'], { allowFail: true }).out;
  if (/not authenticated|You are not logged in/i.test(who)) {
    info('Opening the browser to log in to Cloudflare…');
    wrangler(['login'], { interactive: true });
    who = wrangler(['whoami']).out;
  }
  const loginEmail = who.match(/associated with the email (\S+?)\.?$/m)?.[1] || null;
  const accounts = [...who.matchAll(/│\s*(.+?)\s*│\s*([0-9a-f]{32})\s*│/g)].map((m) => ({ name: m[1], id: m[2] }));
  // An install from before wrangler.local.jsonc kept its settings in wrangler.jsonc; start from those.
  const existing = parseJsonc(readFileSync(existsSync(CONFIG) ? CONFIG : TEMPLATE, 'utf8'));
  let accountId = processEnv.CLOUDFLARE_ACCOUNT_ID || existing.account_id || null;
  if (!accountId && resume && accounts.some((a) => a.id === saved.accountId)) accountId = saved.accountId;
  if (!accountId && accounts.length > 1) {
    accounts.forEach((a, i) => info(`${i + 1}) ${a.name} ${dim(a.id)}`));
    const n = await ask('Which account?', '1', { validate: (v) => (accounts[Number(v) - 1] ? null : 'Pick a number from the list.') });
    accountId = accounts[Number(n) - 1].id;
  }
  accountId ||= accounts[0]?.id || null;
  if (accountId) childEnv.CLOUDFLARE_ACCOUNT_ID = accountId;
  ok(`Logged in${loginEmail ? ` as ${loginEmail}` : ''}${accountId ? ` ${dim(`(account ${accountId})`)}` : ''}`);
  if (!/email_sending/.test(who)) warn('Your wrangler login may predate Email Service. If a step fails with an auth error, run `npx wrangler login` again.');
  // Now rather than at the storage step, so that nothing has been asked or changed if it has to stop here.
  const buckets = await listBuckets(accountId);
  ok('R2 is turned on.');

  /* --- 2. Your settings --------------------------------------------------------------------------- */
  step('Your mailbox');
  if (args['access-email'] && !EMAIL_RE.test(args['access-email'])) fail(`Invalid address for --access-email: ${args['access-email']}`);
  const v = existing.vars || {};
  const fromEnv = (k, fallback) => (v[k] && !/example\.com|^Your Name$/.test(v[k]) ? v[k] : fallback);
  const answered = resume ? saved : {};
  const address = (args.address || answered.address || (await ask('Email address to send and receive as', saved?.address || fromEnv('FROM_EMAIL', ''), {
    validate: (a) => (EMAIL_RE.test(a) ? null : 'That doesn\'t look like an email address.'),
  }))).toLowerCase();
  if (!EMAIL_RE.test(address)) fail(`Invalid address: ${address}`);
  const domain = address.split('@')[1];
  const displayName = args['display-name'] || answered.displayName || (await ask('Display name on outgoing mail', saved?.displayName || fromEnv('FROM_NAME', address.split('@')[0])));
  const existingHost = existing.routes?.find((r) => r.custom_domain)?.pattern;
  const hostname = (args.hostname || answered.hostname || (await ask('Hostname for the web app', saved?.hostname || existingHost || `mail.${domain}`, {
    validate: (h) => (HOST_RE.test(h) ? null : 'Use a hostname like mail.example.com.'),
  }))).toLowerCase();
  const worker = args.worker || saved?.worker || existing.name || 'cloudy-mail';
  const skipReceive = Boolean(args['skip-receive'] || answered.skipReceive);
  // undefined = leave forwarding as it is; '' = stop forwarding; an address = forward there.
  // A FORWARD_TO var from an older install moves to a secret.
  const forwardProblem = (a) => {
    if (!a || a === 'none') return null;
    if (!EMAIL_RE.test(a)) return `Invalid forwarding address: ${a}`;
    return a.toLowerCase() === address ? 'Forwarding to the same address would loop. Pick a different one or leave it empty.' : null;
  };
  let forwardTo = args['forward-to'] ?? (v.FORWARD_TO || undefined);
  if (forwardTo === undefined && answered.forwarding === 'none') forwardTo = '';
  const askAgain = forwardTo === undefined && answered.forwarding === 'address';
  if (askAgain && args.yes) warn('You also gave a forwarding address, but that\'s never saved in a file. Pass it again with --forward-to.');
  else if (askAgain) info('Your forwarding address is never saved in a file, so enter that one again.');
  if (forwardTo === undefined && !args.yes && (!resume || askAgain)) {
    // Enter has to say what it does: after a run that stopped early there's no current address to keep.
    const enter = { true: 'Enter keeps the current address, "none" stops it', false: 'Enter for none', null: 'Enter changes nothing, "none" stops it' }[isForwarding(worker)];
    forwardTo = (await ask(`Also forward incoming mail to (optional, e.g. your Gmail; ${enter})`, '', { validate: forwardProblem })) || undefined;
  }
  if (forwardProblem(forwardTo)) fail(forwardProblem(forwardTo));
  if (forwardTo === 'none') forwardTo = '';

  // `forwarding` is what's still to be done: store an address, stop ("none"), or nothing.
  const progress = { address, displayName, hostname, worker, accountId, skipReceive };
  if (forwardTo !== undefined) progress.forwarding = forwardTo ? 'address' : 'none';
  else if (askAgain && args.yes) progress.forwarding = 'address';
  const install = `${accountId}/${worker}/${address}`;
  if (saved?.checked === install) progress.checked = install;
  saveProgress(progress);

  const cfg = {
    worker,
    compatibilityDate: existing.compatibility_date || '2026-12-01',
    accountId: existing.account_id || (accounts.length > 1 ? accountId : null),
    hostname,
    address,
    displayName,
    appName: v.APP_NAME || 'Cloudy Mail',
    teamDomain: v.ACCESS_TEAM_DOMAIN || '',
    aud: v.ACCESS_AUD || '',
    mcpAccess: v.MCP_ACCESS || 'full',
    // Already-configured projects keep their resources; fresh ones name them after the Worker.
    dbName: (existing.d1_databases?.[0]?.database_id && existing.d1_databases[0].database_name) || worker,
    dbId: existing.d1_databases?.[0]?.database_id || null,
    bucket: (existing.d1_databases?.[0]?.database_id && existing.r2_buckets?.[0]?.bucket_name) || worker,
  };
  ok(`${displayName} <${address}> at https://${hostname} ${dim(`(Worker "${worker}")`)}`);
  // Once is enough: after that, a database with this name is the one the last run made.
  if (!existsSync(CONFIG) && !cfg.dbId && progress.checked !== install) {
    await checkNameIsFree(worker, address);
    progress.checked = install;
    saveProgress(progress);
  }

  /* --- 3. Sending ---------------------------------------------------------------------------------- */
  step(`Email Sending for ${domain}`);
  const sending = wrangler(['email', 'sending', 'settings', domain], { allowFail: true });
  if (sending.ok && /Enabled:\s*true/.test(sending.out)) {
    ok('Already enabled.');
  } else {
    const dmarc = (await dns(`_dmarc.${domain}`, 'TXT'))?.find((t) => /^v=DMARC1/i.test(t));
    info('Cloudflare adds SPF, DKIM and bounce (MX) records on cf-bounce.' + domain + '.');
    if (dmarc) info(`Your DMARC record stays as it is: ${dim(dmarc)}`);
    else warn(`No DMARC record found, so Cloudflare will add "v=DMARC1; p=reject;". Mail from @${domain} that isn't signed by Cloudflare (or another service with DKIM) will then be rejected.`);
    if (!(await confirm(`Enable Email Sending for ${domain}?`))) fail('Sending is required. Re-run setup when you\'re ready.');
    wrangler(['email', 'sending', 'enable', domain]);
    ok('Enabled. DNS usually takes 5–15 minutes; sends fail with E_EMAIL_SENDING_NOT_READY until then.');
  }

  /* --- 4. Receiving -------------------------------------------------------------------------------- */
  let receive = !skipReceive;
  if (receive) {
    step(`Email Routing for ${domain}`);
    const routing = wrangler(['email', 'routing', 'settings', domain], { allowFail: true });
    if (routing.ok && /Enabled:\s*true/.test(routing.out)) {
      ok('Already enabled.');
    } else {
      const mx = (await dns(domain, 'MX')) || [];
      const foreign = mx.filter((r) => !/\.mx\.cloudflare\.net\.?$/i.test(r));
      if (foreign.length) {
        warn(`${domain} currently receives mail elsewhere: ${foreign.join(', ')}`);
        warn('Enabling Email Routing replaces those MX records, so ALL mail for the domain would come to Cloudflare.');
        receive = await confirm('Enable Email Routing anyway?', false);
      } else {
        receive = await confirm(`Enable Email Routing for ${domain}? (adds Cloudflare MX and SPF records)`);
      }
      if (receive) {
        wrangler(['email', 'routing', 'enable', domain]);
        ok('Enabled.');
      } else {
        warn('Skipping receiving. The app will still send; re-run setup to add receiving later.');
      }
    }
  }

  /* --- 5. Storage ---------------------------------------------------------------------------------- */
  step('Storage (D1 database + R2 bucket)');
  if (!cfg.dbId) {
    const found = findDatabase(cfg.dbName);
    if (found) {
      cfg.dbId = found.uuid;
      ok(`Using existing database ${cfg.dbName}.`);
    } else {
      const out = wrangler(['d1', 'create', cfg.dbName]).out;
      cfg.dbId = out.match(/"database_id":\s*"([0-9a-f-]{36})"/)?.[1] || out.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/)?.[1];
      if (!cfg.dbId) fail('Created the database but could not read its ID. Run `npx wrangler d1 list` and add it to wrangler.jsonc.');
      ok(`Created database ${cfg.dbName}.`);
    }
  } else ok(`Database ${cfg.dbName} is configured.`);
  if (new RegExp(`^name:\\s+${cfg.bucket.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm').test(buckets)) ok(`Using existing bucket ${cfg.bucket}.`);
  else {
    wrangler(['r2', 'bucket', 'create', cfg.bucket]);
    ok(`Created bucket ${cfg.bucket}.`);
  }

  /* --- 6. Deploy ------------------------------------------------------------------------------------ */
  step('Deploy');
  writeFileSync(CONFIG, renderConfig(cfg));
  ok(`Wrote ${CONFIG}.`);
  wrangler(['d1', 'migrations', 'apply', 'DB', '--remote'], { interactive: !args.yes, config: true });
  ok('Database schema is up to date.');
  wrangler(['deploy'], { interactive: true, config: true });
  ok(`Deployed to https://${hostname}`);

  // After the deploy: a secret can't share its name with a var, and an older install's FORWARD_TO var
  // is only gone once the new config is deployed.
  const forwarding = isForwarding(worker);
  if (forwardTo) {
    wrangler(['secret', 'put', 'FORWARD_TO'], { config: true, input: forwardTo });
    ok(`Forwarding to ${forwardTo} ${dim('(stored as the FORWARD_TO secret)')}.`);
    // Only now, so that nobody gets the verification email, clicks it and waits for mail from a run that
    // stopped before it stored the address.
    if (receive) verifyDestination(forwardTo);
  } else if (forwardTo === '') {
    if (forwarding !== false) wrangler(['secret', 'delete', 'FORWARD_TO'], { config: true, input: 'y\n' });
    ok(forwarding === false ? 'Incoming mail isn\'t forwarded.' : 'Stopped forwarding.');
  } else if (forwarding) {
    ok('Forwarding is unchanged.');
  } else if (forwarding === false) {
    info('Incoming mail isn\'t forwarded. To turn that on, run: npm run setup -- --forward-to <address>');
  } else warn('Couldn\'t check whether incoming mail is forwarded.');
  if (forwardTo !== undefined) {
    delete progress.forwarding;
    saveProgress(progress);
  }

  /* --- 7. Route incoming mail to the Worker --------------------------------------------------------- */
  if (receive) {
    step(`Route ${address} to the Worker`);
    const rules = wrangler(['email', 'routing', 'rules', 'list', domain]).out;
    const block = rules.split(/\n(?=Rule: )/).find((b) => new RegExp(`Matchers:\\s*to:${address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'mi').test(b));
    const ruleArgs = ['--match-type', 'literal', '--match-field', 'to', '--match-value', address, '--action-type', 'worker', '--action-value', worker];
    if (!block) {
      wrangler(['email', 'routing', 'rules', 'create', domain, '--name', `Cloudy Mail: ${address}`, ...ruleArgs]);
      ok(`Created a rule: ${address} → Worker ${worker}.`);
    } else {
      const id = block.match(/Rule:\s*([0-9a-f]+)/)[1];
      const action = block.match(/Actions:\s*(.+)/)?.[1]?.trim();
      if (action === `worker:${worker}`) ok('Already routed to the Worker.');
      else {
        info(`${address} currently goes to: ${action}`);
        if (forwardTo) info(`The Worker will store each message and then forward it to ${forwardTo}.`);
        else if (forwardTo === '') warn('No forwarding address is set, so mail will only be in Cloudy Mail.');
        if (await confirm('Send it to the Worker instead?')) {
          wrangler(['email', 'routing', 'rules', 'update', domain, id, ...ruleArgs]);
          ok(`Updated: ${address} → Worker ${worker}.`);
        } else warn('Left the rule unchanged. Incoming mail won\'t reach Cloudy Mail.');
      }
    }
  }

  /* --- 8. Cloudflare Access ------------------------------------------------------------------------- */
  step('Lock it down with Cloudflare Access');
  let signInAs = loginEmail;
  const accessReady = cfg.aud && cfg.teamDomain && !args['access-aud'];
  if (accessReady) {
    ok(`Already configured ${dim(`(${cfg.teamDomain})`)}.`);
  } else {
    const app = args['access-aud'] ? null : await setUpAccess({ accountId, hostname, address, loginEmail });
    if (app) {
      cfg.aud = app.aud;
      signInAs = app.email || null;
    } else if (!args['access-aud']) {
      const dash = accountId
        ? `https://dash.cloudflare.com/${accountId}/one/access-controls/apps/self-hosted/add`
        : 'https://dash.cloudflare.com → Zero Trust → Access controls → Applications → Add an application → Self-hosted';
      info('To create the Access application in the dashboard:');
      info(`  1. Open ${bold(dash)}`);
      info(`  2. Public hostname: ${bold(hostname)}`);
      info(`  3. Policy: Allow → Include → Emails → ${bold(loginEmail || 'your email')}`);
      info(`  4. Save, then copy the ${bold('Application Audience (AUD) Tag')} (Additional settings).`);
      info(dim('     First time in Zero Trust? It asks you to pick a team name and the free plan first.'));
    }
    if (!app) cfg.aud = args['access-aud'] || (await ask('Paste the AUD tag', '', { validate: (a) => (/^[0-9a-f]{64}$/.test(a) ? null : 'The AUD tag is 64 hex characters.') }));
    cfg.teamDomain = (args['access-team-domain'] || app?.teamDomain || cfg.teamDomain || (await detectTeamDomain(hostname)) || (await ask('Access team domain', '', {
      validate: (t) => (/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(t) ? null : 'Expected https://<team>.cloudflareaccess.com'),
    }))).replace(/\/+$/, '');
    ok(`Team domain: ${cfg.teamDomain}`);
    writeFileSync(CONFIG, renderConfig(cfg));
    wrangler(['deploy'], { interactive: true, config: true });
    ok('Redeployed with Access enabled.');
  }

  rmSync(PROGRESS, { force: true });
  answersSaved = false;

  /* --- Done ---------------------------------------------------------------------------------------- */
  const check = (await waitForDns(hostname, 6)) ? await fetch(`https://${hostname}/`, { redirect: 'manual' }).catch(() => null) : null;
  // With Managed OAuth on (for AI agents), Access answers a script like this one with a 401 and not a redirect.
  const guarded =
    check &&
    ((check.status >= 300 && check.status < 400 && /cloudflareaccess\.com/.test(check.headers.get('location') || '')) ||
      (check.status === 401 && check.headers.has('www-authenticate')));
  console.log(`\n${green(bold('Done.'))} Open ${bold(`https://${hostname}`)} and sign in with ${signInAs || 'your Access login'}.`);
  if (check && !guarded) warn(`https://${hostname} answered without an Access redirect (HTTP ${check.status}). Check the Access application's hostname.`);
  if (!check) info(dim('(The hostname isn\'t reachable from here yet. New custom domains can take a minute or two.)'));
  console.log(dim('Re-run `npm run setup` any time; it only changes what\'s missing.'));
}

/**
 * Waits until public DNS (over HTTPS) has the hostname. Looking a brand-new name up through the system
 * resolver too early makes it cache "doesn't exist" for up to the zone's negative TTL (often 30 minutes).
 */
async function waitForDns(hostname, tries = 24) {
  for (let i = 0; i < tries; i++) {
    const a = await fetch(`https://cloudflare-dns.com/dns-query?name=${hostname}&type=A`, { headers: { accept: 'application/dns-json' } })
      .then((r) => r.json())
      .catch(() => null);
    if (a?.Answer?.length) return true;
    await new Promise((res) => setTimeout(res, 5000));
  }
  return false;
}

/* ------------------------------------------------------------------------------------------------ */
/* cf, for Access                                                                                   */

// Wrangler can't manage Access, and its sign-in doesn't cover it. Cloudflare's cf CLI can, but it would double
// the size of node_modules for a step most installs run once, so npm fetches it when setup gets here.
const CF = 'cf@1.2.0';
// Signing in under a profile of our own leaves any cf login you already have alone.
const CF_PROFILE = 'cloudy-mail-setup';
const CF_SCOPES = ['access-acct.read', 'access-acct.write', 'access-app.read', 'access-app.write', 'access-policy.read', 'access-policy.write', 'access-org.read', 'account:read'];

/**
 * Runs cf and returns its JSON `result`, or its `error` ({ message, status, errors }). Goes through npm's own
 * script when it can, because on Windows npx needs a shell, which would mangle JSON arguments.
 */
function cf(argList, { interactive = false } = {}) {
  const npm = /npm-cli\.js$/.test(processEnv.npm_execpath || '') && processEnv.npm_execpath;
  const [command, prefix] = npm ? [process.execPath, [npm, 'exec', '--yes', '--', CF]] : ['npx', ['--yes', CF]];
  const r = spawnSync(command, [...prefix, ...argList], {
    env: childEnv,
    encoding: 'utf8',
    stdio: interactive ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    shell: !npm && process.platform === 'win32',
  });
  if (interactive) return r.status === 0 ? {} : { error: { message: 'it stopped before it finished.' } };
  try {
    if (r.status === 0) return { result: JSON.parse(r.stdout) };
    // One line of JSON, though npm may print notices of its own after it.
    return { error: JSON.parse(r.stderr.split('\n').findLast((l) => l.startsWith('{"error"'))).error };
  } catch {
    return { error: { message: strip(r.stderr || r.error?.message || 'cf returned something unexpected.').trim() } };
  }
}

const notSignedIn = (error) =>
  Boolean(error) &&
  ((error.kind === 'command' && /authenticat|log ?in/i.test(error.message)) ||
    [401, 403].includes(error.status) ||
    Boolean(error.errors?.some((e) => [9106, 9109, 10000].includes(e.code))));
const accessNotEnabled = (r) => (r.error ? r.error.status === 404 || /not[ _]enabled/i.test(JSON.stringify(r.error)) : !r.result?.auth_domain);

/**
 * Creates the Access application for the hostname, or finds the one that's there. Returns its
 * { aud, teamDomain, email }, or null if it has to be done in the dashboard.
 */
async function setUpAccess({ accountId, hostname, address, loginEmail }) {
  info('Setup can create the Access application for you, with Cloudflare\'s cf command-line tool.');
  if (!(await confirm('Create it now? (Answer n to do it in the dashboard instead.)'))) return null;
  info(dim('Starting cf. The first time, npm downloads it, which can take a minute.'));

  let profile = [];
  const giveUp = (error) => {
    if (processEnv.CLOUDFLARE_API_TOKEN && notSignedIn(error)) {
      warn('Your CLOUDFLARE_API_TOKEN can\'t do this. It needs these account permissions:');
      info('  Access: Apps and Policies Write');
      info('  Access: Organizations, Identity Providers, and Groups Read');
    } else warn(`cf couldn't do it: ${error.message}`);
    return null;
  };
  try {
    let org = cf(['zero-trust', 'organization', 'get']);
    if (!accessNotEnabled(org) && notSignedIn(org.error)) {
      if (processEnv.CLOUDFLARE_API_TOKEN) return giveUp(org.error);
      if (!stdin.isTTY) {
        warn('cf needs a browser to sign in. Set CLOUDFLARE_API_TOKEN to run this without one.');
        return null;
      }
      info('cf has its own sign-in. Approve it in your browser. It can only change Access settings, and setup removes it afterwards.');
      rl?.close(); // or the terminal stays in readline's raw mode, where Ctrl+C can't stop cf
      rl = undefined;
      profile = ['--profile', CF_PROFILE];
      const login = cf(['auth', 'create', CF_PROFILE, '--scopes', ...CF_SCOPES], { interactive: true });
      if (login.error) return giveUp(login.error);
      org = cf(['zero-trust', 'organization', 'get', ...profile]);
    }
    while (accessNotEnabled(org)) {
      warn('This account doesn\'t use Zero Trust yet, which Access is part of.');
      info(`  1. Open ${bold(`https://dash.cloudflare.com/${accountId || ''}/one`)}`);
      info('  2. Pick a team name and the Free plan. Cloudflare asks for a payment method, but the plan costs nothing.');
      if (args.yes || !(await confirm('Done?'))) return null;
      org = cf(['zero-trust', 'organization', 'get', ...profile]);
    }
    if (org.error) return giveUp(org.error);
    const teamDomain = `https://${org.result.auth_domain}`;

    const apps = cf(['zero-trust', 'access', 'applications', 'list', '--domain', hostname, ...profile]);
    if (apps.error) return giveUp(apps.error);
    const existing = (apps.result || []).find((a) => a.type === 'self_hosted' && (a.domain === hostname || a.destinations?.some((d) => d.uri === hostname)));
    if (existing) {
      ok(`Using the Access application "${existing.name}", which already covers ${hostname}. Who can sign in stays as it is.`);
      return { aud: existing.aud, teamDomain };
    }

    info('Whoever you let in can read and send all the mail in this mailbox.');
    const email = (args['access-email'] || (await ask('Email address to let in', loginEmail || '', {
      validate: (a) => (EMAIL_RE.test(a) ? null : 'That doesn\'t look like an email address.'),
    }))).toLowerCase();
    if (email === address) warn('If Access emails you a sign-in code, it will arrive in this mailbox, which you can\'t open without the code.');
    const app = {
      type: 'self_hosted',
      name: `Cloudy Mail: ${address}`,
      destinations: [{ type: 'public', uri: hostname }],
      policies: [{ name: `Cloudy Mail: let in ${email}`, decision: 'allow', include: [{ email: { email } }], precedence: 1 }],
    };
    const created = cf(['zero-trust', 'access', 'applications', 'create', '--body', JSON.stringify(app), ...profile]);
    if (created.error) return giveUp(created.error);
    ok(`Created the Access application "${app.name}". Only ${email} can sign in.`);
    return { aud: created.result.aud, teamDomain, email };
  } finally {
    if (profile.length) cf(['auth', 'delete', CF_PROFILE]);
  }
}

/** Access redirects unauthenticated visitors to <team>.cloudflareaccess.com, which reveals the team domain. */
async function detectTeamDomain(hostname) {
  if (!(await waitForDns(hostname))) return null;
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch(`https://${hostname}/`, { redirect: 'manual' });
      const loc = r.headers.get('location') || '';
      const m = loc.match(/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com/);
      if (m) return m[0];
    } catch {}
    await new Promise((res) => setTimeout(res, 5000));
  }
  return null;
}

main()
  .catch((err) => fail(err?.name === 'AbortError' ? 'Stopped.' : err?.stack || String(err))) // AbortError: Ctrl+C at a question
  .finally(() => rl?.close());
