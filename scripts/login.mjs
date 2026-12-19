#!/usr/bin/env node
// Signs cf in to Cloudflare with only the permissions Cloudy Mail needs: `npm run login`.
// It replaces the sign-in cf already has, if any.
import { SCOPES, cf } from './cf.mjs';

process.exit(cf(['auth', 'login', '--force', '--scopes', ...SCOPES], { interactive: true }).ok ? 0 : 1);
