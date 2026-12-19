#!/usr/bin/env node
// Cloudy Mail setup: connects this project to your Cloudflare account, end to end.
//
//   npm run setup                       interactive
//   npm run setup -- --help             all flags (for scripted / repeat runs)
//
// Safe to re-run: every step checks the current state first and only changes what's missing.
//
// Your install's settings go in mailbox.local.json (gitignored), which cloudflare.config.ts reads, so no
// tracked file changes and `git pull` keeps working. The forwarding address is a Worker secret, never a file.
// Until a run finishes, your answers are also in .setup-progress.json, so the next one can carry on.

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout, argv, env as processEnv, exit } from 'node:process';
import { SCOPES, cf as runCf } from './cf.mjs';
import { DEFAULTS, SETTINGS, loadSettings, saveSettings } from './settings.mjs';

/* ------------------------------------------------------------------------------------------------ */
/* Flags                                                                                            */

const FLAGS = {
  address: 'Address to send and receive as, e.g. you@example.com',
  'display-name': 'Display name on outgoing mail',
  hostname: 'Where the app is served, e.g. mail.example.com',
  'forward-to': 'Also forward incoming mail here ("none" to stop; omit to keep the current setting)',
  worker: 'Worker name (default: cloudy-mail, or the one in your settings)',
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
/* cf                                                                                               */

const childEnv = { ...processEnv };

/** Runs cf for the account you picked. Returns { ok, result, error, output }; see scripts/cf.mjs. */
function cf(argList, options = {}) {
  if (options.interactive) {
    rl?.close(); // or the terminal stays in readline's raw mode, where Ctrl+C can't stop cf
    rl = undefined;
  }
  return runCf(argList, { env: childEnv, ...options });
}

/** Whether an error has one of these Cloudflare API codes. */
const hasCode = (error, ...codes) => Boolean(error?.errors?.some((e) => codes.includes(e.code)));
const notAllowed = (error) => [401, 403].includes(error?.status) || hasCode(error, 9106, 9109, 10000);

/** Stops setup because cf couldn't do something. */
function failed(what, error) {
  if (error) console.error(dim(error.message.trim().split('\n').slice(-15).join('\n')));
  if (!notAllowed(error)) fail(`Couldn't ${what}.`);
  if (processEnv.CLOUDFLARE_API_TOKEN) fail(`Couldn't ${what}. Your CLOUDFLARE_API_TOKEN doesn't have permission to do that.`);
  return fail(`Couldn't ${what}. If your cf sign-in is missing a permission, run \`npm run login\` and then setup again.`);
}

/** Like cf(), but returns only the result, and stops setup if there isn't one. `what` completes "Couldn't …". */
function must(what, argList, options) {
  const r = cf(argList, options);
  return r.ok ? r.result : failed(what, r.error);
}

/** Every page of a list. */
function listAll(what, argList) {
  const all = [];
  for (let page = 1; ; page++) {
    const items = must(what, [...argList, '--per-page', '50', '--page', String(page)]) || [];
    all.push(...items);
    if (items.length < 50) return all;
  }
}

const findDatabase = (name) => must('list your D1 databases', ['d1', 'list', '--name', name])?.find((d) => d.name === name);

/**
 * Finds an R2 bucket. Until someone subscribes to R2, which has a free tier but goes through the dashboard's
 * checkout, every R2 request fails with code 10042. No command can do that step, so wait for it.
 */
async function findBucket(name, accountId) {
  for (let first = true; ; first = false) {
    const { ok, result, error } = cf(['r2', 'buckets', 'list', '--name-contains', name]);
    if (ok) return (Array.isArray(result) ? result : result?.buckets || []).find((b) => b.name === name);
    if (!hasCode(error, 10042)) failed('list your R2 buckets', error);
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

/** The zone a domain belongs to: its own, or the one of a parent domain. */
function findZone(domain, accountId) {
  const labels = domain.split('.');
  for (let i = 0; i <= labels.length - 2; i++) {
    const name = labels.slice(i).join('.');
    const zones = must('look up your domain', ['zones', 'list', '--name', name, ...(accountId ? ['--account-id', accountId] : [])]);
    const zone = zones?.find((z) => z.name === name);
    if (zone) return zone;
  }
  return fail(`${domain} isn't in this Cloudflare account. Add the domain to it first: https://developers.cloudflare.com/fundamentals/manage-domains/add-site/`);
}

/**
 * What a deployed Worker is connected to: null if there's no such Worker. `address` is the one it sends as,
 * or '' if it isn't a Cloudy Mail.
 */
function deployedWorker(worker) {
  const { ok, result, error } = cf(['workers', 'deployments', 'list', '--worker', worker]);
  if (!ok && hasCode(error, 10007)) return null; // "This Worker does not exist on your account."
  if (!ok) failed(`check whether the Worker "${worker}" already exists`, error);
  const active = (Array.isArray(result) ? result : result?.deployments || [])[0];
  if (!active) return null;
  const version = must(`read the settings of the Worker "${worker}"`, ['workers', 'versions', 'get', active.versions[0].version_id, '--worker', worker]);
  const binding = (name) => version?.bindings?.find((b) => b.name === name);
  return {
    address: binding('FROM_EMAIL')?.text?.toLowerCase() || '',
    databaseId: binding('DB')?.database_id || binding('DB')?.id || null,
    bucket: binding('MAIL')?.bucket_name || null,
  };
}

/** Whether the Worker forwards incoming mail: false if it doesn't or there's no such Worker, null if that can't be told. */
function isForwarding(worker) {
  const { ok, result, error } = cf(['workers', 'secrets', 'list', '--worker', worker]);
  if (ok) return Boolean(result?.some((secret) => secret.name === 'FORWARD_TO'));
  return hasCode(error, 10007) ? false : null;
}

/** Cloudflare only forwards to addresses whose owner has clicked the link it emails them. */
function verifyDestination(address) {
  const known = listAll('list your forwarding addresses', ['email-routing', 'addresses', 'list']).find((a) => a.email.toLowerCase() === address.toLowerCase());
  if (!known) {
    must(`ask Cloudflare to verify ${address}`, ['email-routing', 'addresses', 'create', '--email', address]);
    warn(`Sent a verification email to ${address}. Click its link; until then, mail is stored but not forwarded.`);
  } else if (!known.verified) {
    warn(`${address} isn't verified yet. Click the link Cloudflare emailed it; until then, mail is stored but not forwarded.`);
  } else ok(`${address} is verified.`);
}

/**
 * A fresh clone doesn't know about other installs in the account. Under the same Worker name it would deploy
 * over one and share its database, so stop unless it's the same mailbox, or one from the Deploy button that
 * has no address yet. Then it returns that Worker, so that setup can go on with its database and bucket.
 */
async function checkNameIsFree(worker, address) {
  const found = deployedWorker(worker);
  const current = found && found.address;
  if (current === address || current === DEFAULTS.address) {
    ok(`Found your existing install (Worker "${worker}").`);
    return found;
  }
  if (current) warn(`The Worker "${worker}" already exists. It's the mailbox for ${current}.`);
  else if (current === '') warn(`A Worker named "${worker}" already exists, and it doesn't look like Cloudy Mail.`);
  else if (findDatabase(worker)) warn(`There's no Worker named "${worker}", but there is a database with that name.`);
  else return null;
  if (current !== null) info(`Going on would replace it with the mailbox for ${address}, using the database and bucket named "${worker}" if they exist.`);
  else info(`Going on would keep the mail for ${address} in that database, along with anything already there.`);
  // --yes alone isn't enough: the name may only be the default. Passing --worker as well says it's meant.
  const goOn = args.yes ? Boolean(args.worker) : await confirm('Use it anyway?', false);
  if (!goOn) {
    fail(`Nothing was changed. For a separate mailbox, pick another name: npm run setup -- --worker ${worker}-2${args.yes ? `\n  To use this one anyway, add --worker ${worker}.` : ''}`);
  }
  return null;
}

/* ------------------------------------------------------------------------------------------------ */
/* Progress                                                                                         */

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
  let who = cf(['auth', 'whoami']);
  if (!who.ok) failed('start cf. Run `npm install` first', who.error);
  if (!who.result?.authenticated || who.result.tokenValid === false) {
    if (processEnv.CLOUDFLARE_API_TOKEN) fail('Cloudflare doesn\'t accept your CLOUDFLARE_API_TOKEN.');
    if (!stdin.isTTY) fail('You\'re not signed in to Cloudflare. Run `npm run login`, or set CLOUDFLARE_API_TOKEN.');
    info('Signing in to Cloudflare with its command-line tool, cf. Approve it in your browser.');
    if (!cf(['auth', 'login', '--scopes', ...SCOPES], { interactive: true }).ok) fail('Couldn\'t sign in to Cloudflare.');
    who = cf(['auth', 'whoami']);
    if (!who.result?.authenticated) failed('sign in to Cloudflare', who.error);
  }
  const loginEmail = who.result.email || null;
  const accounts = who.result.accounts || [];
  const { settings: existing, file: settingsFile } = loadSettings();
  let accountId = processEnv.CLOUDFLARE_ACCOUNT_ID || existing.accountId || null;
  if (!accountId && resume && accounts.some((a) => a.id === saved.accountId)) accountId = saved.accountId;
  if (!accountId && accounts.length > 1) {
    accounts.forEach((a, i) => info(`${i + 1}) ${a.name} ${dim(a.id)}`));
    const n = await ask('Which account?', '1', { validate: (v) => (accounts[Number(v) - 1] ? null : 'Pick a number from the list.') });
    accountId = accounts[Number(n) - 1].id;
  }
  accountId ||= accounts[0]?.id || null;
  if (accountId) childEnv.CLOUDFLARE_ACCOUNT_ID = accountId;
  ok(`Logged in${loginEmail ? ` as ${loginEmail}` : ''}${accountId ? ` ${dim(`(account ${accountId})`)}` : ''}`);
  // Now rather than at the storage step, so that nothing has been asked or changed if it has to stop here.
  await findBucket(existing.bucket, accountId);
  ok('R2 is turned on.');

  /* --- 2. Your settings --------------------------------------------------------------------------- */
  step('Your mailbox');
  if (args['access-email'] && !EMAIL_RE.test(args['access-email'])) fail(`Invalid address for --access-email: ${args['access-email']}`);
  const current = (key, fallback) => (existing[key] && existing[key] !== DEFAULTS[key] ? existing[key] : fallback);
  const answered = resume ? saved : {};
  const address = (args.address || answered.address || (await ask('Email address to send and receive as', saved?.address || current('address', ''), {
    validate: (a) => (EMAIL_RE.test(a) ? null : 'That doesn\'t look like an email address.'),
  }))).toLowerCase();
  if (!EMAIL_RE.test(address)) fail(`Invalid address: ${address}`);
  const domain = address.split('@')[1];
  const displayName = args['display-name'] || answered.displayName || (await ask('Display name on outgoing mail', saved?.displayName || current('displayName', address.split('@')[0])));
  const hostname = (args.hostname || answered.hostname || (await ask('Hostname for the web app', saved?.hostname || existing.hostname || `mail.${domain}`, {
    validate: (h) => (HOST_RE.test(h) ? null : 'Use a hostname like mail.example.com.'),
  }))).toLowerCase();
  const worker = args.worker || saved?.worker || existing.worker;
  const skipReceive = Boolean(args['skip-receive'] || answered.skipReceive);
  // undefined = leave forwarding as it is; '' = stop forwarding; an address = forward there.
  // A FORWARD_TO var from an older install moves to a secret.
  const forwardProblem = (a) => {
    if (!a || a === 'none') return null;
    if (!EMAIL_RE.test(a)) return `Invalid forwarding address: ${a}`;
    return a.toLowerCase() === address ? 'Forwarding to the same address would loop. Pick a different one or leave it empty.' : null;
  };
  let forwardTo = args['forward-to'] ?? (existing.forwardTo || undefined);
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
  if (saved?.checked === install) {
    progress.checked = install;
    if (saved.databaseId) progress.databaseId = saved.databaseId;
    if (saved.bucket) progress.bucket = saved.bucket;
  }
  saveProgress(progress);

  // Already-configured projects keep their resources; fresh ones name them after the Worker.
  const configured = Boolean(existing.databaseId);
  const cfg = {
    ...existing,
    worker,
    accountId: existing.accountId || (accounts.length > 1 ? accountId : null),
    hostname,
    address,
    displayName,
    databaseName: configured ? existing.databaseName : worker,
    bucket: configured ? existing.bucket : worker,
  };
  ok(`${displayName} <${address}> at https://${hostname} ${dim(`(Worker "${worker}")`)}`);
  // Once is enough: after that, a database with this name is the one the last run made.
  if (!configured && progress.checked !== install) {
    const found = await checkNameIsFree(worker, address);
    if (found?.databaseId) progress.databaseId = found.databaseId;
    if (found?.bucket) progress.bucket = found.bucket;
    progress.checked = install;
    saveProgress(progress);
  }
  if (!configured && progress.databaseId) cfg.databaseId = progress.databaseId;
  if (!configured && progress.bucket) cfg.bucket = progress.bucket;

  /* --- 3. Sending ---------------------------------------------------------------------------------- */
  step(`Email Sending for ${domain}`);
  const zone = findZone(domain, accountId);
  if (zone.name !== domain && !skipReceive) {
    fail(`Setup can only turn on receiving for a whole domain, and ${domain} is part of ${zone.name}.\n  Add ${domain} to Email Routing in the Cloudflare dashboard, then run setup again with --skip-receive.`);
  }
  if (cf(['email-sending', 'subdomains', 'list', '--zone', zone.id]).result?.some((s) => s.name === domain && s.enabled)) {
    ok('Already enabled.');
  } else {
    const dmarc = (await dns(`_dmarc.${domain}`, 'TXT'))?.find((t) => /^v=DMARC1/i.test(t));
    info('Cloudflare adds SPF, DKIM and bounce (MX) records on cf-bounce.' + domain + '.');
    if (dmarc) info(`Your DMARC record stays as it is: ${dim(dmarc)}`);
    else warn(`No DMARC record found, so Cloudflare will add "v=DMARC1; p=reject;". Mail from @${domain} that isn't signed by Cloudflare (or another service with DKIM) will then be rejected.`);
    if (!(await confirm(`Enable Email Sending for ${domain}?`))) fail('Sending is required. Re-run setup when you\'re ready.');
    must('enable Email Sending', ['email-sending', 'subdomains', 'create', '--name', domain, '--zone', zone.id]);
    ok('Enabled. DNS usually takes 5–15 minutes; sends fail with E_EMAIL_SENDING_NOT_READY until then.');
  }

  /* --- 4. Receiving -------------------------------------------------------------------------------- */
  let receive = !skipReceive;
  if (receive) {
    step(`Email Routing for ${domain}`);
    if (cf(['email-routing', 'settings', 'get', '--zone', zone.id]).result?.enabled) {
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
        must('enable Email Routing', ['email-routing', 'enable', '--zone', zone.id]);
        ok('Enabled.');
      } else {
        warn('Skipping receiving. The app will still send; re-run setup to add receiving later.');
      }
    }
  }

  /* --- 5. Storage ---------------------------------------------------------------------------------- */
  step('Storage (D1 database + R2 bucket)');
  if (!cfg.databaseId) {
    const found = findDatabase(cfg.databaseName);
    cfg.databaseId = (found || must('create the database', ['d1', 'create', '--name', cfg.databaseName]))?.uuid;
    if (!cfg.databaseId) fail('Created the database but couldn\'t read its ID. Run setup again to carry on with it.');
    ok(found ? `Using existing database ${cfg.databaseName}.` : `Created database ${cfg.databaseName}.`);
  } else ok(`Database ${cfg.databaseName} is configured.`);
  if (await findBucket(cfg.bucket, accountId)) ok(`Using existing bucket ${cfg.bucket}.`);
  else {
    must('create the bucket', ['r2', 'buckets', 'create', '--name', cfg.bucket]);
    ok(`Created bucket ${cfg.bucket}.`);
  }

  /* --- 6. Deploy ------------------------------------------------------------------------------------ */
  step('Deploy');
  saveSettings(cfg);
  ok(`Wrote ${SETTINGS}.`);
  if (settingsFile && settingsFile !== SETTINGS) info(`It replaces ${settingsFile}, which isn't used any more.`);
  const migrated = cf(['d1', 'migrations', 'apply', cfg.databaseId, '--dir', 'migrations'], { interactive: !args.yes });
  if (!migrated.ok) failed('apply the database migrations', migrated.error);
  ok('Database schema is up to date.');
  deploy();
  ok(`Deployed to https://${hostname}`);

  // After the deploy: a secret can't share its name with a var, and an older install's FORWARD_TO var
  // is only gone once the new config is deployed.
  const forwarding = isForwarding(worker);
  if (forwardTo) {
    must('store the forwarding address', ['workers', 'secrets', 'update', 'FORWARD_TO', '--worker', worker, '--type', 'secret_text'], { input: forwardTo });
    ok(`Forwarding to ${forwardTo} ${dim('(stored as the FORWARD_TO secret)')}.`);
    // Only now, so that nobody gets the verification email, clicks it and waits for mail from a run that
    // stopped before it stored the address.
    if (receive) verifyDestination(forwardTo);
  } else if (forwardTo === '') {
    if (forwarding !== false) must('remove the forwarding address', ['workers', 'secrets', 'delete', 'FORWARD_TO', '--worker', worker, '--force']);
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
    const rules = listAll('list your routing rules', ['email-routing', 'rules', 'list-account', '--zone', zone.id]);
    const rule = rules.find((r) => r.matchers?.some((m) => m.type === 'literal' && m.field === 'to' && m.value?.toLowerCase() === address));
    const ruleArgs = [
      '--zone', zone.id,
      '--enabled',
      '--matchers', JSON.stringify([{ type: 'literal', field: 'to', value: address }]),
      '--actions', JSON.stringify([{ type: 'worker', value: [worker] }]),
    ];
    if (!rule) {
      must('create the routing rule', ['email-routing', 'rules', 'create', '--name', `Cloudy Mail: ${address}`, ...ruleArgs]);
      ok(`Created a rule: ${address} → Worker ${worker}.`);
    } else {
      const action = (rule.actions || []).map((a) => [a.type, ...(a.value || [])].join(':')).join(', ');
      if (action === `worker:${worker}`) ok('Already routed to the Worker.');
      else {
        info(`${address} currently goes to: ${action}`);
        if (forwardTo) info(`The Worker will store each message and then forward it to ${forwardTo}.`);
        else if (forwardTo === '') warn('No forwarding address is set, so mail will only be in Cloudy Mail.');
        if (await confirm('Send it to the Worker instead?')) {
          const priority = rule.priority === undefined ? [] : ['--priority', String(rule.priority)];
          must('update the routing rule', ['email-routing', 'rules', 'update', rule.id, '--name', rule.name || `Cloudy Mail: ${address}`, ...priority, ...ruleArgs]);
          ok(`Updated: ${address} → Worker ${worker}.`);
        } else warn('Left the rule unchanged. Incoming mail won\'t reach Cloudy Mail.');
      }
    }
  }

  /* --- 8. Cloudflare Access ------------------------------------------------------------------------- */
  step('Lock it down with Cloudflare Access');
  let signInAs = loginEmail;
  const accessReady = cfg.accessAud && cfg.accessTeamDomain && !args['access-aud'];
  if (accessReady) {
    ok(`Already configured ${dim(`(${cfg.accessTeamDomain})`)}.`);
  } else {
    const app = args['access-aud'] ? null : await setUpAccess({ accountId, hostname, address, loginEmail });
    if (app) {
      cfg.accessAud = app.aud;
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
    if (!app) cfg.accessAud = args['access-aud'] || (await ask('Paste the AUD tag', '', { validate: (a) => (/^[0-9a-f]{64}$/.test(a) ? null : 'The AUD tag is 64 hex characters.') }));
    cfg.accessTeamDomain = (args['access-team-domain'] || app?.teamDomain || cfg.accessTeamDomain || (await detectTeamDomain(hostname)) || (await ask('Access team domain', '', {
      validate: (t) => (/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(t) ? null : 'Expected https://<team>.cloudflareaccess.com'),
    }))).replace(/\/+$/, '');
    ok(`Team domain: ${cfg.accessTeamDomain}`);
    saveSettings(cfg);
    deploy();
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

/** Deploys with the settings just saved. If nobody can answer a question, they win over changes made elsewhere. */
function deploy() {
  if (!cf(['deploy', ...(args.yes || !stdin.isTTY ? ['--force'] : [])], { interactive: true }).ok) fail('Couldn\'t deploy the Worker.');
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
/* Access                                                                                           */

const accessNotEnabled = (r) => (r.ok ? !r.result?.auth_domain : r.error.status === 404 || /not[ _]enabled/i.test(JSON.stringify(r.error)));

/**
 * Creates the Access application for the hostname, or finds the one that's there. Returns its
 * { aud, teamDomain, email }, or null if it has to be done in the dashboard.
 */
async function setUpAccess({ accountId, hostname, address, loginEmail }) {
  if (!(await confirm('Create the Access application now? (Answer n to do it in the dashboard instead.)'))) return null;

  const giveUp = (error) => {
    if (!notAllowed(error)) warn(`Cloudflare couldn't do it: ${error.message}`);
    else if (processEnv.CLOUDFLARE_API_TOKEN) {
      warn('Your CLOUDFLARE_API_TOKEN can\'t do this. It needs these account permissions:');
      info('  Access: Apps and Policies Write');
      info('  Access: Organizations, Identity Providers, and Groups Read');
    } else warn('Your cf sign-in can\'t change Access. Run `npm run login` and then setup again, or do it in the dashboard.');
    return null;
  };
  const getOrganization = () => cf(['zero-trust', 'organization', 'get']);
  let org = getOrganization();
  while (accessNotEnabled(org)) {
    warn('This account doesn\'t use Zero Trust yet, which Access is part of.');
    info(`  1. Open ${bold(`https://dash.cloudflare.com/${accountId || ''}/one`)}`);
    info('  2. Pick a team name and the Free plan. Cloudflare asks for a payment method, but the plan costs nothing.');
    if (args.yes || !(await confirm('Done?'))) return null;
    org = getOrganization();
  }
  if (!org.ok) return giveUp(org.error);
  const teamDomain = `https://${org.result.auth_domain}`;

  const apps = cf(['zero-trust', 'access', 'applications', 'list', '--domain', hostname]);
  if (!apps.ok) return giveUp(apps.error);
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
  const created = cf(['zero-trust', 'access', 'applications', 'create', '--body', JSON.stringify(app)]);
  if (!created.ok) return giveUp(created.error);
  if (!created.result?.aud) return giveUp({ message: 'it didn\'t return the application\'s AUD tag.' });
  ok(`Created the Access application "${app.name}". Only ${email} can sign in.`);
  return { aud: created.result.aud, teamDomain, email };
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
