import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the built site works from any static host or file path.
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true
  },
  server: {
    port: 5173
  }
});
