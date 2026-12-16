// The Access check, with tokens signed by a stand-in for Cloudflare Access.

import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { authenticate } from '../src/auth.js';

const env = { ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com', ACCESS_AUD: 'a'.repeat(64) };
const b64url = (data) => Buffer.from(data).toString('base64url');
let keys;

before(async () => {
  keys = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const jwk = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'k1' };
  globalThis.fetch = async (url) => {
    assert.equal(url, `${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
    return Response.json({ keys: [jwk] });
  };
});

async function signIn(claims) {
  const payload = { iss: env.ACCESS_TEAM_DOMAIN, aud: [env.ACCESS_AUD], exp: Date.now() / 1000 + 60, ...claims };
  const signed = `${b64url(JSON.stringify({ alg: 'RS256', kid: 'k1' }))}.${b64url(JSON.stringify(payload))}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(signed));
  const headers = { 'Cf-Access-Jwt-Assertion': `${signed}.${b64url(signature)}` };
  return authenticate(new Request('https://mail.example.com/mcp', { headers }), env);
}

test('knows people by email, and service tokens by client ID', async () => {
  assert.deepEqual(await signIn({ email: 'you@example.com', sub: 'user-1' }), { email: 'you@example.com' });
  assert.deepEqual(await signIn({ common_name: 'abc.access', sub: '' }), { email: 'abc.access' });
});

test('refuses tokens for another app or team, and expired ones', async () => {
  const email = 'you@example.com';
  assert.equal(await signIn({ email, aud: ['b'.repeat(64)] }), null);
  assert.equal(await signIn({ email, iss: 'https://other.cloudflareaccess.com' }), null);
  assert.equal(await signIn({ email, exp: Date.now() / 1000 - 60 }), null);
});
