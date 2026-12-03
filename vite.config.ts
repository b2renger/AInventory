import path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import pkg from './package.json';

/**
 * Version shown in the app: major.minor come from package.json, and the last
 * number is the deployment counter supplied by the deploy workflow
 * (BUILD_NUMBER = the GitHub Actions run number). Local builds show "-dev".
 */
const [major, minor] = pkg.version.split('.');
const buildNumber = process.env.BUILD_NUMBER;
const appVersion = buildNumber ? `${major}.${minor}.${buildNumber}` : `${pkg.version}-dev`;

/** The only service the local proxy forwards to. */
const DEV_PROXY_HOSTS = ['api.notion.com'];
const FORWARDED_HEADERS = ['authorization', 'content-type', 'accept', 'notion-version'];

/**
 * Local stand-in for proxy/cloudflare-worker.js, for trying the optional
 * proxy route with `npm run dev` or `npm run preview`. Notion sync does not
 * need it: the app calls Notion directly by default.
 *
 * Same calling convention as the Worker: /api/proxy/?https://api.notion.com/v1/...
 * The body is passed through as raw bytes, which is what lets the photo
 * upload (multipart) work.
 */
function localNotionProxy(): Plugin {
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, message: string) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: message, source: 'ainventory-dev-proxy' }));
    };
    try {
      const raw = req.url ?? '';
      const index = raw.indexOf('?');
      let target: URL;
      try {
        target = new URL(raw.slice(index + 1));
      } catch {
        return send(400, 'Expected /api/proxy/?https://api.notion.com/...');
      }
      if (index === -1 || target.protocol !== 'https:' || !DEV_PROXY_HOSTS.includes(target.hostname)) {
        return send(403, `Host not allowed: ${target.hostname}`);
      }

      const headers: Record<string, string> = {};
      for (const name of FORWARDED_HEADERS) {
        const value = req.headers[name];
        if (typeof value === 'string') headers[name] = value;
      }

      const method = req.method ?? 'GET';
      let body: Buffer | undefined;
      if (!['GET', 'HEAD'].includes(method)) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        body = Buffer.concat(chunks);
      }

      const upstream = await fetch(target, { method, headers, body });
      res.statusCode = upstream.status;
      const contentType = upstream.headers.get('content-type');
      if (contentType) res.setHeader('Content-Type', contentType);
      const retryAfter = upstream.headers.get('retry-after');
      if (retryAfter) res.setHeader('Retry-After', retryAfter);
      res.end(Buffer.from(await upstream.arrayBuffer()));
    } catch (err: any) {
      send(502, err?.message || 'Proxy error');
    }
  };
  return {
    name: 'ainventory-local-notion-proxy',
    configureServer(server) {
      server.middlewares.use('/api/proxy', handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/proxy', handler);
    },
  };
}

/**
 * Static build, deployable to GitHub Pages and installable as a PWA.
 *
 * No API key is read here: keys are entered by the user in Settings and stay
 * in their browser. Anything defined at build time would be published with
 * the bundle.
 *
 * `base` is './' so the same build works under https://<user>.github.io/<repo>/,
 * on a custom domain, or from `vite preview`, with no configuration.
 */
export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
    __BUILD_COMMIT__: JSON.stringify(process.env.BUILD_COMMIT ?? ''),
  },
  server: {
    port: 3000,
    host: '0.0.0.0',
  },
  plugins: [
    react(),
    localNotionProxy(),
    VitePWA({
      // 'prompt': a new version waits until the user accepts it (see lib/pwa.ts).
      registerType: 'prompt',
      // Registration is done in lib/pwa.ts so update callbacks have somewhere to go.
      injectRegister: null,
      includeAssets: ['favicon-32.png', 'apple-touch-icon-180.png'],
      manifest: {
        name: 'AInventory',
        short_name: 'AInventory',
        description: 'Photograph your gear, let an AI model identify and document it, and sync the inventory to Notion.',
        theme_color: '#171717',
        background_color: '#171717',
        display: 'standalone',
        display_override: ['standalone', 'minimal-ui'],
        orientation: 'any',
        start_url: './',
        scope: './',
        lang: 'en',
        categories: ['productivity', 'utilities'],
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        navigateFallback: 'index.html',
        // Keep-alive and notification handling (public/sw-background.js).
        importScripts: ['sw-background.js'],
        // The on-device model's engine is a large lazy chunk; it must not break the build.
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        runtimeCaching: [
          {
            // The on-device engine (llama.cpp as WebAssembly): kept after first use,
            // so the on-device model also starts offline.
            urlPattern: /\.wasm$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'on-device-engine',
              expiration: { maxEntries: 4 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            // Styling is loaded from the Tailwind CDN; keep a copy for offline starts.
            urlPattern: /^https:\/\/cdn\.tailwindcss\.com\//,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'tailwind-cdn',
              expiration: { maxEntries: 4 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
  build: {
    target: 'es2022',
  },
});
