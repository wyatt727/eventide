// Editor build. `base: './'` keeps every asset path relative so the app works under any sub-path
// (for example https://example.com/eventide/) and from a plain static file server.
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    target: 'es2020',
    chunkSizeWarningLimit: 900,
  },
  server: { host: '127.0.0.1', port: 5173 },
});
