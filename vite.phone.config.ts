import { defineConfig } from 'vite';

/** The family phone app (docs/plans/01-family-phone-app.md): served by the phone listener under /app/. */
export default defineConfig({
  root: 'phone',
  base: '/app/',
  build: {
    outDir: '../dist/phone',
    emptyOutDir: true,
    // iOS 16.4+ and current Android browsers.
    target: 'es2022',
    rollupOptions: {
      input: { index: 'phone/index.html', sw: 'phone/src/sw.ts' },
      // The service worker keeps a fixed name (its address is its identity); everything else is hashed.
      output: { entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js') },
    },
  },
  server: {
    port: 5174,
    proxy: { '/api': 'http://127.0.0.1:8789' },
  },
});
