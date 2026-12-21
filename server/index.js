// Starts the HTTP server. Run with `npm run dev:server` (auto-restarts on change) or `npm start`.
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createApp, DEFAULT_DATA_DIR } from './app.js';
import { createStore } from './storage/files.js';

// FR-API-3: listen on the loopback interface only, so nothing outside this machine can connect.
export const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT ?? 3001);

// data/ is a local working copy (not in git). On the very first run, fill it with the samples.
const seeded = await createStore(DEFAULT_DATA_DIR).seedIfEmpty();
if (seeded.length > 0) console.log(`Created sample databases in data/: ${seeded.join(', ')}`);

const app = createApp();

// After `npm run build`, serve the built web app too, so `npm start` is a single process.
app.use('/*', serveStatic({ root: './web/dist' }));

serve({ fetch: app.fetch, hostname: HOST, port: PORT }, (info) => {
  console.log(`DB Anatomy API on http://${info.address}:${info.port}`);
});
