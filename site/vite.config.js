// Serves dist/ the way Cloudflare will, for `npm run site:dev`. Deploys don't use this.
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [cloudflare()], publicDir: 'dist', server: { port: 8787, strictPort: true } });
