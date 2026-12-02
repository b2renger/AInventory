import { splitDataUrl } from '../lib/image';
import { Item, Source } from '../types';
import { AiBusyError, AiConfigError, AiRateLimitError } from './errors';
import { errorMessageFrom, requestJson } from './http';
import { Identification, Research, extractJsonObject, isUrlBacked, toIdentification, toResearch } from './json';
import {
  IDENTIFY_SCHEMA,
  IDENTIFY_SYSTEM_PROMPT,
  RESEARCH_FROM_NOTES_SYSTEM_PROMPT,
  RESEARCH_FROM_RESULTS_SYSTEM_PROMPT,
  RESEARCH_NOTES_SYSTEM_PROMPT,
  RESEARCH_SCHEMA,
  RESEARCH_SYSTEM_PROMPT,
  buildIdentifyPrompt,
  buildResearchFromNotesPrompt,
  buildResearchFromResultsPrompt,
  buildResearchNotesPrompt,
  buildResearchPrompt,
  buildSearchQuery,
} from './prompt';
import { SearchResult, searchWeb } from './search';
import { GEMINI_FALLBACK_MODELS, Settings } from './settings';

/**
 * Gemini, called straight from the browser with the user's own key.
 * Ported from the bookmark manager's services/ai/gemini.ts.
 */

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const LABEL = 'Gemini';

function headers(apiKey: string): Record<string, string> {
  return { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey };
}

function readText(candidate: any): string {
  const parts = candidate?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p: any) => typeof p?.text === 'string' && !p.thought)
    .map((p: any) => p.text)
    .join('');
}

function readSources(candidate: any): Source[] {
  const chunks = candidate?.groundingMetadata?.groundingChunks ?? candidate?.grounding_metadata?.grounding_chunks;
  if (!Array.isArray(chunks)) return [];
  const seen = new Set<string>();
  const out: Source[] = [];
  for (const c of chunks) {
    const uri = c?.web?.uri ? String(c.web.uri) : '';
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    out.push({ uri, title: String(c.web.title || uri) });
    if (out.length >= 8) break;
  }
  return out;
}

/** Pages the URL context tool reports as fetched successfully. */
function readFetchedUrls(candidate: any): string[] {
  const meta = candidate?.urlContextMetadata ?? candidate?.url_context_metadata;
  const list = meta?.urlMetadata ?? meta?.url_metadata;
  if (!Array.isArray(list)) return [];
  return list
    .filter((m: any) => String(m?.urlRetrievalStatus ?? m?.url_retrieval_status ?? '').toUpperCase().includes('SUCCESS'))
    .map((m: any) => String(m?.retrievedUrl ?? m?.retrieved_url ?? ''))
    .filter(Boolean);
}

interface CallResult {
  /** False on HTTP 400: this request shape is not accepted by this model. */
  ok: boolean;
  candidate: any;
  text: string;
  /** The API's message when `ok` is false. */
  badRequest: string;
  /** Tokens spent on tool use, as reported by the API. Above zero when a tool ran. */
  toolTokens: number;
}

/** One generateContent call, with the error handling every caller needs. */
async function generate(apiKey: string, model: string, body: any, timeoutMs: number): Promise<CallResult> {
  if (!apiKey) throw new AiConfigError('Add your Gemini API key in Settings.');

  const result = await requestJson(
    `${API_BASE}/models/${encodeURIComponent(model)}:generateContent`,
    { method: 'POST', headers: headers(apiKey), body: JSON.stringify(body) },
    { providerLabel: LABEL, timeoutMs },
  );

  if (!result.ok) {
    const message = errorMessageFrom(result);
    if (result.status === 401 || result.status === 403 || /api key not valid|api_key_invalid/i.test(message)) {
      throw new AiConfigError(`Gemini rejected the API key: ${message}`);
    }
    if (result.status === 404) {
      throw new AiConfigError(`Gemini does not know the model "${model}". Choose another model in Settings.`);
    }
    if (result.status === 400) return { ok: false, candidate: null, text: '', badRequest: message, toolTokens: 0 };
    throw new Error(`Gemini error: ${message}`);
  }

  const candidate = result.body?.candidates?.[0];
  const text = readText(candidate);
  if (!text.trim()) {
    const block = result.body?.promptFeedback?.blockReason;
    const finish = candidate?.finishReason;
    throw new Error(
      block ? `Gemini declined this request (${block}).` : `Gemini returned an empty answer${finish ? ` (${finish})` : ''}.`,
    );
  }
  const toolTokens = Number(result.body?.usageMetadata?.toolUsePromptTokenCount) || 0;
  return { ok: true, candidate, text, badRequest: '', toolTokens };
}

/** Models found overloaded recently, so later items do not wait on them again. */
const busyUntil = new Map<string, number>();
const BUSY_MEMORY_MS = 3 * 60 * 1000;

/**
 * Runs `work` with the chosen model, moving to a sibling model when the chosen
 * one is overloaded. That error is about the model, not the user's quota, so
 * another model usually answers straight away.
 */
async function withFallbacks<T>(chosen: string, work: (model: string) => Promise<T>): Promise<{ value: T; modelUsed?: string }> {
  const alternatives = GEMINI_FALLBACK_MODELS.filter((m) => m !== chosen);
  const sameClass = alternatives.filter((m) => m.includes('lite') === chosen.includes('lite'));
  const candidates = [chosen, ...sameClass, ...alternatives.filter((m) => !sameClass.includes(m))].slice(0, 3);

  const now = Date.now();
  const ordered = [
    ...candidates.filter((m) => (busyUntil.get(m) ?? 0) <= now),
    ...candidates.filter((m) => (busyUntil.get(m) ?? 0) > now),
  ];

  let busyError: unknown = null;
  for (const model of ordered) {
    try {
      const value = await work(model);
      return model === chosen ? { value } : { value, modelUsed: model };
    } catch (err) {
      if (err instanceof AiBusyError) {
        busyUntil.set(model, Date.now() + BUSY_MEMORY_MS);
        busyError = busyError ?? err;
        continue;
      }
      // A fallback model this key cannot use is not the user's problem.
      if (model !== chosen && err instanceof AiConfigError) continue;
      throw err;
    }
  }
  throw busyError ?? new AiBusyError('Gemini is overloaded right now. Try again in a few minutes.');
}

// ---------------------------------------------------------------------------
// Step 1: identification from photos
// ---------------------------------------------------------------------------

/** Sending more photos than this adds cost without adding evidence. */
export const MAX_PHOTOS_PER_ITEM = 4;

export async function identifyItem(
  input: { photos: string[]; hint: string },
  settings: Settings,
  apiKey: string,
): Promise<{ identification: Identification; modelUsed?: string }> {
  const photos = input.photos.slice(0, MAX_PHOTOS_PER_ITEM);
  if (photos.length === 0) throw new Error('This item has no photo to analyse.');

  const imageParts = photos.map((photo) => {
    const { mimeType, base64 } = splitDataUrl(photo);
    return { inlineData: { mimeType, data: base64 } };
  });

  const { value, modelUsed } = await withFallbacks(settings.geminiModel, async (model) => {
    // With a schema first; without one if the model refuses the combination.
    let lastError = '';
    for (const withSchema of [true, false]) {
      const generationConfig: any = { temperature: 0.1 };
      if (withSchema) {
        generationConfig.responseMimeType = 'application/json';
        generationConfig.responseSchema = IDENTIFY_SCHEMA;
      }
      const result = await generate(
        apiKey,
        model,
        {
          systemInstruction: { parts: [{ text: IDENTIFY_SYSTEM_PROMPT }] },
          contents: [
            { role: 'user', parts: [...imageParts, { text: buildIdentifyPrompt(photos.length, input.hint, settings.language) }] },
          ],
          generationConfig,
        },
        90_000,
      );
      if (result.ok) return toIdentification(extractJsonObject(result.text));
      lastError = result.badRequest;
    }
    throw new Error(`Gemini refused the request: ${lastError || 'unknown error'}`);
  });

  return { identification: value, modelUsed };
}

// ---------------------------------------------------------------------------
// Step 2: research on the web
// ---------------------------------------------------------------------------

/**
 * Research is done in two requests, on purpose.
 *
 * Asking Gemini for JSON and for Google Search in the same request does not
 * work reliably: the search is silently skipped, or its sources are left out
 * of the response, and the answer then comes from the model's memory. So:
 *
 *   1. a request WITH Google Search and NO output format, which returns plain
 *      notes together with the list of sources it used;
 *   2. a request with NO tools and a JSON schema, which only turns those notes
 *      into a record.
 */

/** Tool sets for the first request, tried in order. */
const NOTE_TOOLS: any[][] = [
  [{ google_search: {} }, { url_context: {} }],
  [{ google_search: {} }],
];

/**
 * Models tried for the search request when the chosen one does not search.
 *
 * Google's pricing page lists "Grounding with Google Search" as not available
 * on the free tier for Gemini 3 models, and as free of charge (with a daily
 * limit) for the 2.5 Flash models. On a free key the chosen model therefore
 * answers without searching, with no error. These are asked instead, only for
 * the search; the chosen model still writes the record.
 */
export const SEARCH_FALLBACK_MODELS = ['gemini-2.5-flash-lite', 'gemini-2.5-flash'];

/** For a chosen model, the model that last returned real search results. */
const searchingModel = new Map<string, string>();

function readQueries(candidate: any): string[] {
  const queries = candidate?.groundingMetadata?.webSearchQueries ?? candidate?.grounding_metadata?.web_search_queries;
  return Array.isArray(queries) ? queries.map(String).filter(Boolean) : [];
}

interface Notes {
  model: string;
  text: string;
  sources: Source[];
  fetchedUrls: string[];
  /** The response shows a search happened, even if it lists no source. */
  searched: boolean;
}

/** The search request, for one model. Null when the model refuses the search tool. */
async function takeNotes(apiKey: string, model: string, identity: Identity, settings: Settings, toolSets: any[][]): Promise<Notes | null> {
  let unsearched: Notes | null = null;
  for (const tools of toolSets) {
    const result = await generate(
      apiKey,
      model,
      {
        systemInstruction: { parts: [{ text: RESEARCH_NOTES_SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: buildResearchNotesPrompt(identity, { language: settings.language, currency: settings.currency }) }] }],
        tools,
        generationConfig: { temperature: 0.2 },
      },
      120_000,
    );
    if (!result.ok) continue;
    const sources = readSources(result.candidate);
    const fetchedUrls = readFetchedUrls(result.candidate);
    const searched = sources.length > 0 || fetchedUrls.length > 0 || readQueries(result.candidate).length > 0 || result.toolTokens > 0;
    const notes: Notes = { model, text: result.text, sources, fetchedUrls, searched };
    if (searched) return notes;
    // Answered from memory. Another tool set sometimes does search.
    unsearched = unsearched ?? notes;
  }
  return unsearched;
}

export interface ResearchOutcome {
  research: Research;
  sources: Source[];
  /** False when no web search backed the answer. */
  grounded: boolean;
  /** URLs from the record that nothing the API reported backs up. */
  unverifiedUrls: string[];
  /** What happened with the search, in a sentence, when it is worth telling the user. */
  detail?: string;
  modelUsed?: string;
}

export type Identity = Pick<Item, 'name' | 'brand' | 'model' | 'category' | 'visibleText' | 'hint'>;

function withoutWebFields(research: Research): Research {
  return { ...research, documentationUrl: '', productUrl: '', priceAmount: null, priceCurrency: '', priceSourceUrl: '', imageUrl: '', match: 'none' };
}

/** Turns text (notes, or nothing) into a record. No tools, so a schema is safe. */
async function formatRecord(apiKey: string, model: string, system: string, prompt: string, fallbackCurrency: string): Promise<Research> {
  let lastError = '';
  for (const withSchema of [true, false]) {
    const generationConfig: any = { temperature: 0.1 };
    if (withSchema) {
      generationConfig.responseMimeType = 'application/json';
      generationConfig.responseSchema = RESEARCH_SCHEMA;
    }
    const result = await generate(
      apiKey,
      model,
      { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig },
      90_000,
    );
    if (result.ok) return toResearch(extractJsonObject(result.text), fallbackCurrency);
    lastError = result.badRequest;
  }
  throw new Error(`Gemini refused the request: ${lastError || 'unknown error'}`);
}

/** A description and tags from what the model knows, when the web is not available. */
async function researchOffline(identity: Identity, settings: Settings, apiKey: string, model: string): Promise<Omit<ResearchOutcome, 'modelUsed'>> {
  const research = await formatRecord(
    apiKey,
    model,
    RESEARCH_SYSTEM_PROMPT,
    buildResearchPrompt(identity, { language: settings.language, currency: settings.currency, withWeb: false }),
    settings.currency,
  );
  // Nothing was looked up, so links and prices would be recollection.
  return { research: withoutWebFields(research), sources: [], grounded: false, unverifiedUrls: [] };
}

async function researchWithGoogle(identity: Identity, settings: Settings, apiKey: string, model: string): Promise<Omit<ResearchOutcome, 'modelUsed'>> {
  // --- 1. Search, and take notes in plain text -------------------------------
  const remembered = searchingModel.get(model);
  const candidates = [remembered ?? model, model, ...SEARCH_FALLBACK_MODELS].filter((m, index, all) => m && all.indexOf(m) === index);
  const tried: string[] = [];
  let notes: Notes | null = null;

  for (const candidate of candidates) {
    tried.push(candidate);
    try {
      const taken = await takeNotes(apiKey, candidate, identity, settings, candidate === model ? NOTE_TOOLS : [NOTE_TOOLS[1]]);
      if (taken?.searched) {
        notes = taken;
        break;
      }
    } catch (err) {
      // A stand-in model this key cannot use, or that is busy, is not the
      // user's problem: move on to the next one.
      if (candidate !== model && (err instanceof AiConfigError || err instanceof AiBusyError || err instanceof AiRateLimitError)) continue;
      if (err instanceof AiRateLimitError) {
        throw new AiRateLimitError(`${err.message} If this keeps happening on searches, change “Web search” in Settings.`);
      }
      throw err;
    }
  }

  if (!notes) {
    searchingModel.delete(model);
    const offline = await researchOffline(identity, settings, apiKey, model);
    return {
      ...offline,
      detail: `Google Search did not run with this key (tried ${tried.join(', ')}). Google does not include search in the free tier for Gemini 3 models. In Settings, use “Test the web search”, or set “Web search” to Jina Search.`,
    };
  }
  searchingModel.set(model, notes.model);

  // --- 2. Turn the notes into a record ----------------------------------------
  const research = await formatRecord(
    apiKey,
    model,
    RESEARCH_FROM_NOTES_SYSTEM_PROMPT,
    buildResearchFromNotesPrompt(identity, notes.text, notes.fetchedUrls, { language: settings.language, currency: settings.currency }),
    settings.currency,
  );

  const unverifiedUrls = [research.documentationUrl, research.productUrl, research.priceSourceUrl]
    .filter((url, index, all) => url && all.indexOf(url) === index)
    .filter((url) => !isUrlBacked(url, notes.sources, notes.fetchedUrls));
  const details: string[] = [];
  if (notes.model !== model) details.push(`The search was run by ${notes.model}, because ${model} does not search with this key.`);
  if (notes.sources.length === 0 && notes.fetchedUrls.length === 0) {
    details.push('Google searched but did not list its sources, so the links could not be confirmed. Open them to check.');
  }
  return { research, sources: notes.sources, grounded: true, unverifiedUrls, detail: details.join(' ') || undefined };
}

/** Research from a list of search results fetched by the app (Jina), with Gemini only writing the record. */
async function researchFromResults(identity: Identity, results: SearchResult[], settings: Settings, apiKey: string, model: string): Promise<Omit<ResearchOutcome, 'modelUsed'>> {
  const research = await formatRecord(
    apiKey,
    model,
    RESEARCH_FROM_RESULTS_SYSTEM_PROMPT,
    buildResearchFromResultsPrompt(identity, results, { language: settings.language, currency: settings.currency }),
    settings.currency,
  );
  const sources = results.map((r) => ({ uri: r.url, title: r.title || r.url }));
  const resultUrls = results.map((r) => r.url);
  const unverifiedUrls = [research.documentationUrl, research.productUrl, research.priceSourceUrl]
    .filter((url, index, all) => url && all.indexOf(url) === index)
    .filter((url) => !isUrlBacked(url, sources, resultUrls));
  // Snippets carry no pictures, so a picture link could only be invented.
  return { research: { ...research, imageUrl: '' }, sources, grounded: true, unverifiedUrls };
}

export async function researchItem(identity: Identity, settings: Settings, apiKey: string, jinaKey = ''): Promise<ResearchOutcome> {
  // The app's own search runs once, outside the model fallback loop.
  const results = settings.geminiSearch === 'jina' ? await searchWeb(buildSearchQuery(identity), jinaKey, settings.language) : [];

  const { value, modelUsed } = await withFallbacks(settings.geminiModel, async (model) => {
    if (settings.geminiSearch === 'google') return researchWithGoogle(identity, settings, apiKey, model);
    if (results.length > 0) return researchFromResults(identity, results, settings, apiKey, model);
    const offline = await researchOffline(identity, settings, apiKey, model);
    return settings.geminiSearch === 'jina' ? { ...offline, detail: 'Jina Search returned no result for this item.' } : offline;
  });
  return { ...value, modelUsed };
}

// ---------------------------------------------------------------------------
// Model list
// ---------------------------------------------------------------------------

/** Text-generation models this key can use, newest naming first. */
export async function listGeminiModels(apiKey: string): Promise<string[]> {
  if (!apiKey) throw new AiConfigError('Enter your Gemini API key first.');
  const result = await requestJson(
    `${API_BASE}/models?pageSize=200`,
    { method: 'GET', headers: { 'x-goog-api-key': apiKey } },
    { providerLabel: LABEL, timeoutMs: 20_000 },
  );
  if (!result.ok) {
    const message = errorMessageFrom(result);
    if (result.status === 400 || result.status === 401 || result.status === 403) {
      throw new AiConfigError(`Gemini rejected the API key: ${message}`);
    }
    throw new Error(`Could not load Gemini models: ${message}`);
  }
  const models: any[] = Array.isArray(result.body?.models) ? result.body.models : [];
  const excluded = /(tts|image|live|embedding|transcribe|robotics|audio|banana|omni|computer-use)/i;
  return models
    .filter((m) => Array.isArray(m?.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
    .map((m) => String(m.name || '').replace(/^models\//, ''))
    .filter((id) => id.startsWith('gemini') && !excluded.test(id))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}
