import { defineConfig } from 'vitest/config'; // Vite's config, plus the `test` section
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  server: {
    host: '127.0.0.1', // localhost only, like the API (FR-API-3)
    port: 5173,
    open: true,
    // Send /api/* to the Hono server, so the browser sees one origin.
    proxy: { '/api': 'http://127.0.0.1:3001' },
  },
  build: { outDir: 'dist', emptyOutDir: true },
  // Tests live in test/ at the repo root, not under web/.
  test: { root: import.meta.dirname, include: ['test/**/*.test.js'] },
});
