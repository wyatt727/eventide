// Builds the standalone game player (public/player.js) that exported games embed.
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'public',
    emptyOutDir: false,
    target: 'es2019',
    minify: true,
    lib: {
      entry: 'src/player-entry.js',
      name: 'EventidePlayer',
      formats: ['iife'],
      fileName: () => 'player.js',
    },
  },
});
