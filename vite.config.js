// cf builds the Worker with Vite. The files in public/ are copied as they are.
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => {
  // src/dev.js has no sign-in, so only the local server may use it. A build never does, whatever the environment says.
  if (command === 'serve') process.env.CLOUDY_MAIL_DEV = '1';
  else delete process.env.CLOUDY_MAIL_DEV;
  return { plugins: [cloudflare()], server: { port: 8787, strictPort: true } };
});
