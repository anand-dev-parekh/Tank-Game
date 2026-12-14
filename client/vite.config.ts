import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 5173,
    proxy: { '/api': { target: 'http://localhost:8787', ws: true } },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
