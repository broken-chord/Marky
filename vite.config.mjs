import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome130',
    sourcemap: false,
    chunkSizeWarningLimit: 3000,
    rollupOptions: {
      input: path.resolve(process.cwd(), 'index.html')
    }
  }
});
