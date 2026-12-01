import { AiConfigError } from './errors';
import { Identity, MAX_PHOTOS_PER_ITEM, ResearchOutcome } from './gemini';
import { errorMessageFrom, requestJson } from './http';
import { Identification, extractJsonObject, isUrlBacked, toIdentification, toResearch } from './json';
import {
  IDENTIFY_JSON_SCHEMA,
  IDENTIFY_SYSTEM_PROMPT,
  RESEARCH_FROM_RESULTS_SYSTEM_PROMPT,
  RESEARCH_JSON_SCHEMA,
  RESEARCH_SYSTEM_PROMPT,
  buildIdentifyPrompt,
  buildResearchFromResultsPrompt,
  buildResearchPrompt,
  buildSearchQuery,
} from './prompt';
import { searchWeb } from './search';
import { Settings } from './settings';

/**
 * Any endpoint that speaks the OpenAI chat-completions dialect: Groq,
 * OpenRouter, Mistral, Ollama, LM Studio, or a custom URL.
 * Ported from the bookmark manager's services/ai/openaiCompatible.ts.
 *
 * Two differences from Gemini shape this file:
 *  - the photo goes in as an `image_url` part, so the chosen model has to be
 *    one that accepts images;
 *  - these models cannot search the web. The research step runs a search
 *    itself (services/search.ts) and hands the results to the model as text.
 */

export interface Endpoint {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Shown in error messages, and the key for shared rate-limit back-off. */
  label: string;
}

type FormatMode = 'json_schema' | 'json_object' | 'none';
const FORMAT_LADDER: FormatMode[] = ['json_schema', 'json_object', 'none'];

/** Structured-output mode that last worked for an endpoint + model. */
const workingFormat = new Map<string, number>();

function trimBase(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function authHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

function responseFormat(mode: FormatMode, name: string, schema: unknown): any {
  if (mode === 'json_schema') return { type: 'json_schema', json_schema: { name, strict: true, schema } };
  if (mode === 'json_object') return { type: 'json_object' };
  return undefined;
}

/**
 * One chat completion that must come back as JSON. Walks down the
 * structured-output ladder when the endpoint refuses a mode.
 */
async function chatJson(
  endpoint: Endpoint,
  request: { system: string; user: any; schemaName: string; schema: unknown; hasImages: boolean },
): Promise<string> {
  const base = trimBase(endpoint.baseUrl);
  if (!base) throw new AiConfigError('Set the endpoint URL in Settings.');
  if (!endpoint.model) throw new AiConfigError('Choose a model in Settings.');

  const cacheKey = `${base}|${endpoint.model}|${request.schemaName}`;
  let lastError = '';

  for (let i = workingFormat.get(cacheKey) ?? 0; i < FORMAT_LADDER.length; i++) {
    const body: any = {
      model: endpoint.model,
      temperature: 0.1,
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.user },
      ],
    };
    const format = responseFormat(FORMAT_LADDER[i], request.schemaName, request.schema);
    if (format) body.response_format = format;

    const result = await requestJson(
      `${base}/chat/completions`,
      { method: 'POST', headers: authHeaders(endpoint.apiKey), body: JSON.stringify(body) },
      { providerLabel: endpoint.label, timeoutMs: 180_000 },
    );

    if (!result.ok) {
      const message = errorMessageFrom(result);
      if (result.status === 401 || result.status === 403) {
        throw new AiConfigError(`${endpoint.label} rejected the API key: ${message}`);
      }
      if (result.status === 404) {
        throw new AiConfigError(
          `${endpoint.label} does not know the model "${endpoint.model}" (or the endpoint URL is wrong). Check Settings.`,
        );
      }
      if (result.status === 413) {
        throw new Error(`${endpoint.label} found the photos too large. Lower "Sent to the AI" in Settings and add the photo again.`);
      }
      if (result.status === 400 || result.status === 422) {
        // Usually an unsupported response_format; sometimes a model without vision.
        lastError = message;
        continue;
      }
      throw new Error(`${endpoint.label} error: ${message}`);
    }

    const content = result.body?.choices?.[0]?.message?.content;
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('')
        : '';
    if (!text.trim()) throw new Error(`${endpoint.label} returned an empty answer.`);

    workingFormat.set(cacheKey, i);
    return text;
  }

  const visionHint = request.hasImages ? ' Check that the chosen model accepts images.' : '';
  throw new Error(`${endpoint.label} refused the request: ${lastError || 'unknown error'}.${visionHint}`);
}

// ---------------------------------------------------------------------------
// Step 1: identification from photos
// ---------------------------------------------------------------------------

export async function identifyWithOpenAICompatible(
  input: { photos: string[]; hint: string },
  settings: Settings,
  endpoint: Endpoint,
): Promise<{ identification: Identification }> {
  const photos = input.photos.slice(0, MAX_PHOTOS_PER_ITEM);
  if (photos.length === 0) throw new Error('This item has no photo to analyse.');

  // The photos are already base64 data URLs, which is the form this API takes.
  const user = [
    { type: 'text', text: buildIdentifyPrompt(photos.length, input.hint, settings.language) },
    ...photos.map((url) => ({ type: 'image_url', image_url: { url } })),
  ];
  const text = await chatJson(endpoint, {
    system: IDENTIFY_SYSTEM_PROMPT,
    user,
    schemaName: 'identification',
    schema: IDENTIFY_JSON_SCHEMA,
    hasImages: true,
  });
  return { identification: toIdentification(extractJsonObject(text)) };
}

// ---------------------------------------------------------------------------
// Step 2: research
// ---------------------------------------------------------------------------

export async function researchWithOpenAICompatible(
  identity: Identity,
  settings: Settings,
  endpoint: Endpoint,
  jinaKey: string,
): Promise<ResearchOutcome> {
  const results = settings.webSearch === 'jina' ? await searchWeb(buildSearchQuery(identity), jinaKey, settings.language) : [];

  if (results.length === 0) {
    // No web results: only a description and tags, as with Gemini without search.
    const text = await chatJson(endpoint, {
      system: RESEARCH_SYSTEM_PROMPT,
      user: buildResearchPrompt(identity, { language: settings.language, currency: settings.currency, withWeb: false }),
      schemaName: 'research',
      schema: RESEARCH_JSON_SCHEMA,
      hasImages: false,
    });
    const research = toResearch(extractJsonObject(text), settings.currency);
    return {
      research: { ...research, documentationUrl: '', productUrl: '', priceAmount: null, priceCurrency: '', priceSourceUrl: '', imageUrl: '', match: 'none' },
      sources: [],
      grounded: false,
      unverifiedUrls: [],
    };
  }

  const text = await chatJson(endpoint, {
    system: RESEARCH_FROM_RESULTS_SYSTEM_PROMPT,
    user: buildResearchFromResultsPrompt(identity, results, { language: settings.language, currency: settings.currency }),
    schemaName: 'research',
    schema: RESEARCH_JSON_SCHEMA,
    hasImages: false,
  });
  const research = toResearch(extractJsonObject(text), settings.currency);
  const sources = results.map((r) => ({ uri: r.url, title: r.title || r.url }));
  const resultUrls = results.map((r) => r.url);
  const unverifiedUrls = [research.documentationUrl, research.productUrl, research.priceSourceUrl]
    .filter((url, index, all) => url && all.indexOf(url) === index)
    .filter((url) => !isUrlBacked(url, sources, resultUrls));
  // Snippets carry no pictures, so a picture link could only be invented.
  return { research: { ...research, imageUrl: '' }, sources, grounded: true, unverifiedUrls };
}

// ---------------------------------------------------------------------------
// Model list
// ---------------------------------------------------------------------------

export async function listOpenAICompatibleModels(opts: { baseUrl: string; apiKey: string; label: string }): Promise<string[]> {
  const base = trimBase(opts.baseUrl);
  if (!base) throw new AiConfigError('Set the endpoint URL first.');
  const headers: Record<string, string> = {};
  if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
  const result = await requestJson(`${base}/models`, { method: 'GET', headers }, { providerLabel: opts.label, timeoutMs: 20_000 });
  if (!result.ok) {
    const message = errorMessageFrom(result);
    if (result.status === 401 || result.status === 403) {
      throw new AiConfigError(`${opts.label} rejected the API key: ${message}`);
    }
    throw new Error(`Could not load models from ${opts.label}: ${message}`);
  }
  const list: any[] = Array.isArray(result.body?.data)
    ? result.body.data
    : Array.isArray(result.body?.models)
      ? result.body.models
      : [];
  return list
    .map((m) => String(m?.id ?? m?.name ?? ''))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}
