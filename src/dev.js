import { createApp } from './app.js';

// The Worker without sign-in, for `npm run dev` on your own computer. Never deploy this file: a build
// always starts from index.js, which doesn't contain any of it (see vite.config.js).
export default createApp({ ready: () => true, authenticate: async () => ({ email: 'dev@localhost' }) });
