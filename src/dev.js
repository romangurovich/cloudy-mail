import { createApp } from './app.js';

// The Worker without sign-in, for `npm run dev` on your own computer. Never deploy this file: wrangler.jsonc
// points at index.js, which doesn't contain any of it.
export default createApp({ ready: () => true, authenticate: async () => ({ email: 'dev@localhost' }) });
