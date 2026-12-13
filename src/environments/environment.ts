import packageJson from '../../package.json';

export const environment = {
  production: false,
  appVersion: packageJson.version,
  // Cloudflare Worker URL for Enka API proxy.
  // The worker only accepts requests from https://southxpaw.github.io and
  // localhost (ALLOWED_ORIGINS in cloudflare-worker.js). If the site is ever
  // served from another address, add it there and redeploy the worker, or UID
  // imports will fail with "Couldn't connect".
  enkaProxyUrl: 'https://zzzoptimizer.southxpaw.workers.dev'
};
