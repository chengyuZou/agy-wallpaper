import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

const uiDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(uiDir, '..');

export default defineConfig({
  root: uiDir,
  base: './',
  plugins: [vue()],
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:32190',
      '/media': 'http://127.0.0.1:32190',
    },
  },
  build: {
    outDir: path.join(rootDir, 'dist/ui'),
    emptyOutDir: true,
  },
});
