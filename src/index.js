import { createApp } from './app.js';
import { accessConfigured, authenticate } from './auth.js';

// The deployed Worker. Every request needs a valid Cloudflare Access token, and no setting turns that off.
export default createApp({ ready: accessConfigured, authenticate });
