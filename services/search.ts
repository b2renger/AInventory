import { AiConfigError } from './errors';
import { errorMessageFrom, requestJson } from './http';

/**
 * Web search for providers that cannot search by themselves.
 *
 * Gemini has Google Search built in. Groq, Mistral, a local Ollama and the
 * like do not, so the research step would have nothing to stand on. Jina's
 * Search API (s.jina.ai) fills that gap: it returns titles, links and
 * snippets, which are handed to the model as the only material it may use.
 *
 * The search query (brand and model of the object) is sent to jina.ai. The
 * Settings screen says so.
 */

const LABEL = 'Jina Search';
const MAX_RESULTS = 8;

export interface SearchResult {
  url: string;
  title: string;
  snippet: string;
}

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/** Results from the JSON form of the answer. */
function fromJson(body: any): SearchResult[] {
  const list: any[] = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : Array.isArray(body?.results) ? body.results : [];
  return list
    .map((r) => ({
      url: clean(r?.url ?? r?.link, 2000),
      title: clean(r?.title, 200),
      snippet: clean(r?.description ?? r?.snippet ?? r?.content, 500),
    }))
    .filter((r) => /^https?:\/\//i.test(r.url));
}

/**
 * Results from the plain-text form, which looks like:
 *   [1] Title: ...
 *   [1] URL Source: https://...
 *   [1] Description: ...
 */
export function fromText(text: string): SearchResult[] {
  const byIndex = new Map<string, SearchResult>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\[(\d+)\]\s*(Title|URL Source|Description):\s*(.*)$/.exec(line.trim());
    if (!match) continue;
    const entry = byIndex.get(match[1]) ?? { url: '', title: '', snippet: '' };
    if (match[2] === 'Title') entry.title = clean(match[3], 200);
    else if (match[2] === 'URL Source') entry.url = clean(match[3], 2000);
    else entry.snippet = clean(match[3], 500);
    byIndex.set(match[1], entry);
  }
  return Array.from(byIndex.values()).filter((r) => /^https?:\/\//i.test(r.url));
}

export async function searchWeb(query: string, jinaKey: string, language: string): Promise<SearchResult[]> {
  const q = query.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!q) return [];

  const headers: Record<string, string> = {
    Accept: 'application/json',
    // Links and snippets only: fetching every result page would cost far more.
    'X-Respond-With': 'no-content',
  };
  if (jinaKey) headers.Authorization = `Bearer ${jinaKey}`;

  const result = await requestJson(
    `https://s.jina.ai/${encodeURIComponent(q)}?num=${MAX_RESULTS}&hl=${encodeURIComponent(language)}`,
    { method: 'GET', headers },
    { providerLabel: LABEL, timeoutMs: 45_000 },
  );

  if (!result.ok) {
    const message = errorMessageFrom(result);
    if (result.status === 401 || result.status === 403) {
      throw new AiConfigError(
        jinaKey
          ? `Jina rejected the API key: ${message}`
          : 'Jina Search needs an API key. Add one in Settings, or set web search to "None".',
      );
    }
    if (result.status === 402) {
      throw new AiConfigError('Your Jina key has no tokens left. Top it up, or set web search to "None" in Settings.');
    }
    throw new Error(`Web search failed: ${message}`);
  }

  const results = result.body ? fromJson(result.body) : fromText(result.text);
  const seen = new Set<string>();
  return results.filter((r) => (seen.has(r.url) ? false : (seen.add(r.url), true))).slice(0, MAX_RESULTS);
}
