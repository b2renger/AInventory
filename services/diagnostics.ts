import { TEST_LABEL, makeTestPhoto } from '../lib/image';
import { proxyFetch } from '../lib/proxyFetch';
import * as ai from './ai';
import { RUN_MODE_LABELS, getOnDeviceModel, getOnDeviceState } from './onDevice';
import { searchWeb } from './search';
import { Keys, Settings, providerProblem } from './settings';

/**
 * The "Test" buttons of the Settings screen.
 *
 * Each test makes one real request with the values currently typed in, and
 * says in plain words which part answered. A setup has three places where it
 * can break (this browser, the proxy, the service), and an error message is
 * only useful if it says which one.
 */

export interface TestResult {
  ok: boolean;
  message: string;
}

function origin(): string {
  return typeof location !== 'undefined' ? location.origin : 'this site';
}

// ---------------------------------------------------------------------------
// The AI model: can it read a photo?
// ---------------------------------------------------------------------------

function modelName(settings: Settings): string {
  if (settings.provider === 'on-device') return getOnDeviceModel(settings.onDeviceModel).label;
  return settings.provider === 'gemini' ? settings.geminiModel : settings.openai.model;
}

/**
 * Sends a generated picture of a label through the real identification step.
 * A model that does not accept images either errors or cannot return the code.
 */
export async function testModel(settings: Settings, keys: Keys): Promise<TestResult> {
  const problem = providerProblem(settings, keys);
  if (problem) return { ok: false, message: problem };

  try {
    const { identification, modelUsed } = await ai.identify(
      { photos: [makeTestPhoto()], hint: 'This is a test picture of a printed label.' },
      settings,
      keys,
    );
    const seen = [identification.name, identification.model, ...identification.visibleText].join(' ');
    const normalise = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const name = modelUsed || modelName(settings);
    if (normalise(seen).includes(normalise(TEST_LABEL))) {
      const fallback = modelUsed ? ` (${modelName(settings)} was overloaded, so ${modelUsed} answered.)` : '';
      const mode = settings.provider === 'on-device' ? getOnDeviceState().mode : '';
      const ranOn = mode ? ` It ran on ${RUN_MODE_LABELS[mode]}.` : '';
      return { ok: true, message: `Success. ${name} read the test label “${TEST_LABEL}” and returned a valid record.${fallback}${ranOn}` };
    }
    return {
      ok: false,
      message: `${name} answered, but did not read the test label “${TEST_LABEL}”${seen.trim() ? ` (it returned: ${seen.trim().slice(0, 120)})` : ''}. ${settings.provider === 'on-device' ? 'The model runs on this device but misread the label: try the larger model, or use Gemini.' : 'It probably does not accept images. Choose a vision model.'}`,
    };
  } catch (err: any) {
    return { ok: false, message: err?.message || 'The test request failed.' };
  }
}

// ---------------------------------------------------------------------------
// Web search: does the research step get real results?
// ---------------------------------------------------------------------------

const SAMPLE = { name: 'Arduino Uno R3', brand: 'Arduino', model: 'Uno R3', category: 'Microcontroller / dev board' as const, visibleText: [], hint: '' };

export async function testWebSearch(settings: Settings, keys: Keys): Promise<TestResult> {
  try {
    const mode = settings.provider === 'gemini' ? settings.geminiSearch : settings.webSearch;
    if (mode === 'none') return { ok: false, message: 'Web search is set to “None”. Choose a search service to test it.' };

    if (mode === 'google') {
      if (!keys.gemini) return { ok: false, message: 'Add your Gemini API key first.' };
      const outcome = await ai.research(SAMPLE, settings, keys);
      if (!outcome.grounded) {
        return {
          ok: false,
          message: `${outcome.detail ?? 'Gemini answered without any search result.'} Until this works, records get a description and tags only. Two ways out: set “Web search” to Jina Search, or enable billing on your Google key.`,
        };
      }
      const link = outcome.research.documentationUrl || outcome.research.productUrl;
      const count = outcome.sources.length;
      return {
        ok: true,
        message: `Success. Google Search answered for “Arduino Uno R3”${count > 0 ? ` with ${count} source${count === 1 ? '' : 's'}` : ''}${link ? `, and the record links to ${new URL(link).hostname}` : ''}.${outcome.detail ? ` ${outcome.detail}` : ''}`,
      };
    }

    const results = await searchWeb('Arduino Uno R3', keys.jina, settings.language);
    if (results.length === 0) {
      return { ok: false, message: 'Jina answered, but with no result the app could read. Records would get a description and tags only.' };
    }
    return {
      ok: true,
      message: `Success. Jina Search returned ${results.length} result${results.length === 1 ? '' : 's'} for “Arduino Uno R3”. First: ${results[0].title || results[0].url}.`,
    };
  } catch (err: any) {
    const message = err?.message || 'The test request failed.';
    // A browser reports a blocked cross-origin call as a plain network failure.
    const usesJina = (settings.provider === 'gemini' ? settings.geminiSearch : settings.webSearch) === 'jina';
    const blocked = /could not reach/i.test(message) && usesJina;
    return {
      ok: false,
      message: blocked ? `${message} Jina may be refusing calls from this page (${origin()}).` : message,
    };
  }
}

// ---------------------------------------------------------------------------
// Notion: reachable, then token, then access
// ---------------------------------------------------------------------------

export async function testNotion(token: string, proxyUrl: string): Promise<TestResult> {
  if (!token) return { ok: false, message: 'Paste your Notion API token first.' };
  const viaProxy = Boolean(proxyUrl);
  const route = viaProxy ? 'The proxy works' : 'This browser reaches Notion directly';
  const shape = !viaProxy || /[?=]$/.test(proxyUrl)
    ? ''
    : ' The proxy URL should end with “/?” (for example https://something.workers.dev/?).';

  let response: Response;
  try {
    response = await proxyFetch(
      'https://api.notion.com/v1/search',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
        body: JSON.stringify({ filter: { value: 'database', property: 'object' }, page_size: 100 }),
      },
      proxyUrl,
    );
  } catch {
    return {
      ok: false,
      message: viaProxy
        ? `Could not reach the proxy. Check its address, and that ALLOWED_ORIGINS in the Worker contains exactly ${origin()} (a proxy that does not allow this site looks like a network failure from here). Or clear the proxy URL to call Notion directly.${shape}`
        : 'Could not reach Notion from this browser. Check your connection and any content blocker. If the direct call keeps failing here, set the optional proxy below.',
    };
  }

  const text = await response.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }

  // Our Worker signs its own refusals, so they are not mistaken for Notion's.
  if (data && typeof data.source === 'string' && /proxy/i.test(data.source)) {
    const hint = response.status === 403 && /origin|own app/i.test(String(data.error))
      ? ` Add ${origin()} to ALLOWED_ORIGINS in the Worker and deploy it again, or clear the proxy URL to call Notion directly.`
      : '';
    return {
      ok: false,
      message: `The proxy refused the request (status ${response.status}: ${data.error}). This is not an answer from Notion, so the token was not tested.${hint}`,
    };
  }

  if (data?.object === 'error') {
    if (response.status === 401) {
      return {
        ok: false,
        message: `${route}, but Notion rejected the token. Copy the API token again from the connection’s Configuration tab in Notion’s Developer portal.`,
      };
    }
    return { ok: false, message: `${route}, but Notion answered ${response.status}: ${data.message || data.code}.` };
  }

  if (!response.ok || !Array.isArray(data?.results)) {
    return {
      ok: false,
      message: viaProxy
        ? `The proxy URL answered with something that is not Notion (status ${response.status}). Check the address.${shape}`
        : `Notion answered with something unexpected (status ${response.status}).`,
    };
  }

  const titles: string[] = data.results.map((db: any) => db?.title?.[0]?.plain_text || 'Untitled');
  if (titles.length === 0) {
    return {
      ok: false,
      message: `${route} and Notion accepted the token, but the connection cannot see any table yet. In Notion, open your table, then ••• > Connections > Add connection, and pick your connection.`,
    };
  }
  const shown = titles.slice(0, 4).map((t) => `“${t}”`).join(', ');
  return {
    ok: true,
    message: `Success. ${route}, Notion accepted the token, and it can see ${titles.length} table${titles.length === 1 ? '' : 's'}: ${shown}${titles.length > 4 ? '…' : ''}.`,
  };
}
