import { handleApi } from './api.js';
import { handleEmail } from './inbound.js';
import { handleMcp } from './mcp.js';

const page = (status, title, body) =>
  new Response(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title>
<style>body{font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;max-width:560px;margin:12vh auto;padding:0 20px;color:#1b1b1b}
code{background:#f2f2ef;padding:2px 5px;border-radius:4px}h1{font-size:20px}</style></head><body><h1>${title}</h1>${body}</body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  );

// Message frames inherit this policy on top of their own, so it has to allow what "Show images" loads.
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "connect-src 'self'",
  "style-src 'self' 'unsafe-inline' https: http:",
  "img-src 'self' data: https: http:",
  'font-src data: https: http:',
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const SECURITY_HEADERS = {
  'content-security-policy': CSP, // attachments set a stricter one of their own
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

function secured(response) {
  const out = new Response(response.body, response);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(name)) out.headers.set(name, value);
  return out;
}

async function respond(request, env, { ready, authenticate }) {
  // Fail closed: until Cloudflare Access is configured, nobody gets in.
  if (!ready(env)) {
    return page(
      503,
      'Cloudy Mail is almost ready',
      `<p>This mailbox is locked until it's protected by <a href="https://developers.cloudflare.com/cloudflare-one/applications/configure-apps/self-hosted-public-app/">Cloudflare Access</a>.</p>
<p>From a clone of your repository, run <code>npm run setup</code> to finish, or set the <code>ACCESS_TEAM_DOMAIN</code> and
<code>ACCESS_AUD</code> variables by hand (see the README).</p>`,
    );
  }
  const user = await authenticate(request, env);
  if (!user) return page(401, 'Not signed in', '<p>Sign in through Cloudflare Access to use this mailbox.</p>');

  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/')) return handleApi(request, env, user);
  if (url.pathname === '/mcp') return handleMcp(request, env, user);
  return env.ASSETS.fetch(request);
}

/**
 * The Worker. Who may use it is up to the entry point: index.js, the one that's deployed, checks Cloudflare
 * Access. `ready` says whether that's set up, and `authenticate` returns the user, or null to refuse.
 */
export const createApp = (access) => ({
  async fetch(request, env) {
    return secured(await respond(request, env, access));
  },

  // Incoming mail, delivered by an Email Routing rule that sends your address to this Worker.
  async email(message, env) {
    await handleEmail(message, env);
  },
});
