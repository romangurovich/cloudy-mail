// Verifies the Cloudflare Access JWT on every request.
// Docs: https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/

let certCache = { url: null, keys: null, fetchedAt: 0 };
const CERT_TTL_MS = 60 * 60 * 1000;

function b64urlToBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function b64urlToJson(s) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));
}

async function getKeys(teamDomain, forceRefresh = false) {
  const url = `${teamDomain}/cdn-cgi/access/certs`;
  const fresh = certCache.url === url && Date.now() - certCache.fetchedAt < CERT_TTL_MS;
  if (fresh && !forceRefresh) return certCache.keys;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not fetch Access certs (${res.status})`);
  const { keys } = await res.json();
  certCache = { url, keys, fetchedAt: Date.now() };
  return keys;
}

async function verifyAccessJwt(token, teamDomain, aud) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed token');
  const [h, p, sig] = parts;
  const header = b64urlToJson(h);
  const payload = b64urlToJson(p);
  if (header.alg !== 'RS256') throw new Error('Unexpected alg');

  let keys = await getKeys(teamDomain);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    // Access rotates keys; refetch once before failing.
    keys = await getKeys(teamDomain, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error('Unknown signing key');

  const key = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    b64urlToBytes(sig),
    new TextEncoder().encode(`${h}.${p}`),
  );
  if (!ok) throw new Error('Bad signature');

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp < now) throw new Error('Token expired');
  if (typeof payload.nbf === 'number' && payload.nbf > now + 60) throw new Error('Token not yet valid');
  if (payload.iss !== teamDomain) throw new Error('Wrong issuer');
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(aud)) throw new Error('Wrong audience');

  return payload;
}

export const accessConfigured = (env) => Boolean(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD);

/**
 * Returns { email } for an authenticated request, or null.
 * Fails closed: if Access isn't configured, nobody gets in (except local dev with DEV_BYPASS_AUTH).
 */
export async function authenticate(request, env) {
  // Local dev only: set in the git-ignored .dev.vars, which `wrangler deploy` never uploads.
  // (Host checks don't work here: wrangler dev rewrites the URL to the configured route.)
  if (env.DEV_BYPASS_AUTH === 'true') return { email: 'dev@localhost' };

  const teamDomain = (env.ACCESS_TEAM_DOMAIN || '').replace(/\/+$/, '');
  if (!teamDomain || !env.ACCESS_AUD) return null;

  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return null;

  try {
    const payload = await verifyAccessJwt(token, teamDomain, env.ACCESS_AUD);
    return { email: payload.email || payload.sub };
  } catch (err) {
    console.warn('Access JWT rejected:', err.message);
    return null;
  }
}
