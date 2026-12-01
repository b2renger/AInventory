/** The dev server's proxy (see vite.config.ts). Same convention as the Worker. */
export const LOCAL_PROXY = '/api/proxy/?';

/** True when the page is served by `npm run dev` or `npm run preview`. */
export function isLocalHost(): boolean {
  if (typeof location === 'undefined') return false;
  return ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
}

/**
 * Fetches a URL through a prefix-style CORS proxy: the target URL is appended
 * to the proxy URL as-is (see proxy/cloudflare-worker.js).
 *
 * An empty `proxyUrl` means a direct browser request, which is the default:
 * Notion's API answers cross-origin calls. The proxy is a fallback.
 */
export async function proxyFetch(targetUrl: string, init?: RequestInit, proxyUrl?: string): Promise<Response> {
  const chosen = (proxyUrl ?? '').trim();
  if (!chosen || chosen === 'none') return fetch(targetUrl, init);
  return fetch(`${chosen}${targetUrl}`, init);
}
