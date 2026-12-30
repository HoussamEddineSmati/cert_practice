import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const apiTarget = process.env.API_TARGET ?? 'http://127.0.0.1:4310';
const proxy = { '/api': { target: apiTarget, changeOrigin: false } };

/** The server allows the inline theme script by its hash, and a browser hashes it with LF line ends. */
const lfHtml = {
  name: 'lf-html',
  transformIndexHtml: { order: 'post' as const, handler: (html: string) => html.replace(/\r\n?/g, '\n') },
};

export default defineConfig({
  plugins: [react(), lfHtml],
  // From the build's own environment only, never from a .env file. Nothing else of it reaches the page.
  define: {
    __SENTRY_DSN__: JSON.stringify(process.env.SENTRY_DSN?.trim() ?? ''),
    __ANALYTICS__: JSON.stringify(process.env.VERCEL_ENV === 'production'),
  },
  // Nothing becomes a data: URL, which the Content-Security-Policy would refuse for fonts.
  build: { assetsInlineLimit: 0 },
  server: { host: '127.0.0.1', port: 5310, strictPort: true, proxy },
  preview: { host: '127.0.0.1', port: 5310, strictPort: true, proxy },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    restoreMocks: true,
  },
});
