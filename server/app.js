// The Hono app: routes only, no networking.
// Keeping it separate from index.js lets tests call it directly with app.request().
import { Hono } from 'hono';
import { ENGINES } from '../engine/index.js';

export const app = new Hono();

// Every API route lives under /api, so the Vite dev server can proxy just that prefix.
const api = new Hono();

api.get('/health', (c) => c.json({ ok: true, name: 'db-anatomy', engines: ENGINES }));

app.route('/api', api);
