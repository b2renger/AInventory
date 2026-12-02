import { splitDataUrl } from '../lib/image';
import { Item, Source } from '../types';
import { AiBusyError, AiConfigError, AiRateLimitError } from './errors';
import { errorMessageFrom, requestJson } from './http';
import { Identification, Research, extractJsonObject, isUrlBacked, toIdentification, toResearch } from './json';
import {
  IDENTIFY_SCHEMA,
  IDENTIFY_SYSTEM_PROMPT,
  RESEARCH_FROM_NOTES_SYSTEM_PROMPT,
  RESEARCH_NOTES_SYSTEM_PROMPT,
  RESEARCH_SCHEMA,
  RESEARCH_SYSTEM_PROMPT,
  buildIdentifyPrompt,
  buildResearchFromNotesPrompt,
  buildResearchNotesPrompt,
  buildResearchPrompt,
} from './prompt';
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
    if (result.status === 400) return { ok: false, candidate: null, text: '', badRequest: message };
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
  return { ok: true, candidate, text, badRequest: '' };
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

/** Tool sets for the first request; a 400 moves to the next one. */
const NOTE_TOOLS: any[][] = [
  [{ google_search: {} }, { url_context: {} }],
  [{ google_search: {} }],
];

/** The tool set that last worked for a model, so later items skip the refused ones. */
const workingTools = new Map<string, number>();

export interface ResearchOutcome {
  research: Research;
  sources: Source[];
  /** False when no web search backed the answer. */
  grounded: boolean;
  /** URLs from the record that nothing the API reported backs up. */
  unverifiedUrls: string[];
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

async function researchWithModel(identity: Identity, settings: Settings, apiKey: string, model: string): Promise<Omit<ResearchOutcome, 'modelUsed'>> {
  if (!settings.useSearch) return researchOffline(identity, settings, apiKey, model);

  // --- 1. Search, and take notes in plain text -------------------------------
  let notes: CallResult | null = null;
  for (let i = workingTools.get(model) ?? 0; i < NOTE_TOOLS.length; i++) {
    let result: CallResult;
    try {
      result = await generate(
        apiKey,
        model,
        {
          systemInstruction: { parts: [{ text: RESEARCH_NOTES_SYSTEM_PROMPT }] },
          contents: [{ role: 'user', parts: [{ text: buildResearchNotesPrompt(identity, { language: settings.language, currency: settings.currency }) }] }],
          tools: NOTE_TOOLS[i],
          generationConfig: { temperature: 0.2 },
        },
        120_000,
      );
    } catch (err) {
      if (err instanceof AiRateLimitError) {
        throw new AiRateLimitError(`${err.message} If your key has no Google Search quota, turn off "Search the web" in Settings.`);
      }
      throw err;
    }
    if (result.ok) {
      workingTools.set(model, i);
      notes = result;
      break;
    }
  }
  // This model or key does not take the search tool at all.
  if (!notes) return researchOffline(identity, settings, apiKey, model);

  const sources = readSources(notes.candidate);
  const fetchedUrls = readFetchedUrls(notes.candidate);
  // The model may answer from memory even with the tool on: only a response
  // that lists what it found counts as grounded.
  if (sources.length === 0 && fetchedUrls.length === 0) return researchOffline(identity, settings, apiKey, model);

  // --- 2. Turn the notes into a record ----------------------------------------
  const research = await formatRecord(
    apiKey,
    model,
    RESEARCH_FROM_NOTES_SYSTEM_PROMPT,
    buildResearchFromNotesPrompt(identity, notes.text, fetchedUrls, { language: settings.language, currency: settings.currency }),
    settings.currency,
  );

  const unverifiedUrls = [research.documentationUrl, research.productUrl, research.priceSourceUrl]
    .filter((url, index, all) => url && all.indexOf(url) === index)
    .filter((url) => !isUrlBacked(url, sources, fetchedUrls));
  return { research, sources, grounded: true, unverifiedUrls };
}

export async function researchItem(identity: Identity, settings: Settings, apiKey: string): Promise<ResearchOutcome> {
  const { value, modelUsed } = await withFallbacks(settings.geminiModel, (model) =>
    researchWithModel(identity, settings, apiKey, model),
  );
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
