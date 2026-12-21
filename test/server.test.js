import { describe, expect, it } from 'vitest';
import { app } from '../server/app.js';

describe('API', () => {
  it('GET /api/health reports ok', async () => {
    // app.request() runs the route in-process: no port, no network.
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, name: 'db-anatomy', engines: [] });
  });

  it('unknown API routes return 404', async () => {
    const res = await app.request('/api/nope');
    expect(res.status).toBe(404);
  });
});
