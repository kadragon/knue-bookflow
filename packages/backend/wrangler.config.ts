import { defineWranglerConfig } from 'wrangler/experimental-config';

export default defineWranglerConfig({
  // Keep the local identity check on loopback instead of the production route.
  dev: { host: 'localhost' },
  assetsDirectory: '../frontend/dist',
});
