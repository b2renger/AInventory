// Only the address of the engine file: the file itself is fetched when the model is first loaded.
import engineWasmUrl from '@wllama/wllama/esm/wasm/wllama.wasm?url';
import { dataUrlToBlob } from '../lib/image';
import { Identity, ResearchOutcome } from './gemini';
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
 * EXPERIMENTAL: a vision model that runs inside this browser, on this device.
 *
 * The model is a GGUF file run by llama.cpp compiled to WebAssembly (wllama),
 * on the GPU through WebGPU when the browser has it and on the CPU otherwise.
 * Photos never leave the device. The model files are downloaded once from
 * Hugging Face and kept in the browser's storage.
 *
 * Why wllama and these models: VisionPsy2 is published as GGUF for llama.cpp,
 * and wllama 4 bundles a llama.cpp newer than the one VisionPsy2 was tested
 * with. That makes it loadable on paper. Whether a given phone has the memory
 * and the WebGPU support to run it is only known by trying, which is what the
 * "Test the model with a photo" button in Settings is for.
 *
 * Everything from the wllama package is imported lazily, so the app's normal
 * start-up does not pay for it.
 */

export interface OnDeviceModel {
  id: string;
  label: string;
  /** Hugging Face repository holding the GGUF files. */
  repo: string;
  /** Substring of the language-model file name to pick, e.g. a quantisation. */
  quant: string;
  /** Substring of the vision projector file name to pick. */
  mmprojQuant: string;
  /** Download size, both files together. */
  sizeMb: number;
  note: string;
}

export const ON_DEVICE_MODELS: OnDeviceModel[] = [
  {
    id: 'visionpsy2-490m',
    label: 'VisionPsy2 490M (about 360 MB)',
    repo: 'qvac/VisionPsy2-490M-GGUF',
    quant: 'Q4_K_M',
    mmprojQuant: 'Q8',
    sizeMb: 358,
    note: 'The smallest build. Start here on a phone.',
  },
  {
    id: 'visionpsy2-850m',
    label: 'VisionPsy2 850M (about 580 MB)',
    repo: 'qvac/VisionPsy2-850M-GGUF',
    quant: 'Q4_K_M',
    mmprojQuant: 'Q8',
    sizeMb: 578,
    note: 'Reads text better according to its authors, and needs more memory.',
  },
];

export const DEFAULT_ON_DEVICE_MODEL = ON_DEVICE_MODELS[0].id;

export function getOnDeviceModel(id: string): OnDeviceModel {
  return ON_DEVICE_MODELS.find((m) => m.id === id) ?? ON_DEVICE_MODELS[0];
}

/** More photos than this takes too long on a phone to be worth it. */
const MAX_PHOTOS = 2;
/** Tokens the model's context can hold: photos, prompt and answer together. */
const CONTEXT_TOKENS = 8192;
/** Cap on the tokens one photo may use. Higher reads smaller text, and is slower. */
const IMAGE_MAX_TOKENS = 1024;

// ---------------------------------------------------------------------------
// State, for the progress shown in the app
// ---------------------------------------------------------------------------

export interface OnDeviceState {
  phase: 'idle' | 'downloading' | 'loading' | 'ready' | 'working' | 'error';
  /** 0 to 1, while downloading. */
  progress: number;
  modelId: string;
  message: string;
}

let state: OnDeviceState = { phase: 'idle', progress: 0, modelId: '', message: '' };
const listeners = new Set<(s: OnDeviceState) => void>();

function setState(patch: Partial<OnDeviceState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener(state);
}

export function getOnDeviceState(): OnDeviceState {
  return state;
}

export function subscribeOnDevice(listener: (s: OnDeviceState) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** True when the browser exposes WebGPU. Without it the model runs on the CPU. */
export function hasWebGpu(): boolean {
  return typeof navigator !== 'undefined' && !!(navigator as any).gpu;
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

/** The loaded wllama instance. Typed loosely: the package is imported lazily. */
let engine: any = null;
let loadedId = '';

/** The engine does one thing at a time; requests wait their turn. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.catch(() => undefined);
  return run;
}

const SOURCE_KEY = 'ainventory-ondevice-source-';

/**
 * The download addresses of a model. Looked up on Hugging Face the first time
 * and remembered, so later starts need no network at all.
 */
async function resolveSource(model: OnDeviceModel, getHFModelSource: (p: any) => Promise<any>): Promise<{ url: string; mmprojUrl?: string }> {
  try {
    const stored = JSON.parse(localStorage.getItem(SOURCE_KEY + model.id) ?? 'null');
    if (stored?.url && stored?.mmprojUrl) return stored;
  } catch {
    /* look it up again */
  }
  const source = await getHFModelSource({ repo: model.repo, quant: model.quant, mmprojQuant: model.mmprojQuant });
  if (!source?.mmprojUrl) throw new Error(`The vision file of ${model.label} was not found on Hugging Face.`);
  try {
    localStorage.setItem(SOURCE_KEY + model.id, JSON.stringify({ url: source.url, mmprojUrl: source.mmprojUrl }));
  } catch {
    /* it will be looked up again next time */
  }
  return source;
}

function explain(err: any, model: OnDeviceModel): Error {
  const raw = String(err?.message || err || 'Unknown error');
  const type = err?.type as string | undefined;
  if (type === 'download_error' || /failed to fetch|network|download/i.test(raw)) {
    return new Error(`The model could not be downloaded (${raw}). Check the connection and free space (${model.sizeMb} MB needed), then try again.`);
  }
  if (type === 'kv_cache_full') {
    return new Error('The photos do not fit in the on-device model’s memory. Keep one photo for this item, or lower “Sent to the AI” in Settings.');
  }
  if (type === 'load_error' || err?.name === 'RuntimeError' || /out of memory|oom|memory/i.test(raw)) {
    return new Error(`The model could not run on this device (${raw}). This usually means not enough memory, or a browser without the WebGPU features it needs. Try the smaller model, close other tabs, or use Gemini.`);
  }
  return new Error(`On-device model error: ${raw}`);
}

async function ensureLoaded(modelId: string): Promise<any> {
  const model = getOnDeviceModel(modelId);
  if (engine && loadedId === model.id) return engine;

  if (engine) {
    try {
      await engine.exit();
    } catch {
      /* already gone */
    }
    engine = null;
    loadedId = '';
  }

  setState({ phase: 'downloading', progress: 0, modelId: model.id, message: '' });
  try {
    const wllama = await import('@wllama/wllama');
    const source = await resolveSource(model, wllama.getHFModelSource);
    const instance = new wllama.Wllama({ default: engineWasmUrl }, { logger: wllama.LoggerWithoutDebug, allowOffline: true });
    await instance.loadModelFromUrl(source, {
      n_ctx: CONTEXT_TOKENS,
      n_parallel: 1,
      jinja: true,
      // VisionPsy2's authors: thinking must be off, or the answer is hidden in the reasoning.
      default_template_kwargs: { enable_thinking: false },
      image_min_tokens: 64,
      image_max_tokens: IMAGE_MAX_TOKENS,
      progressCallback: ({ loaded, total }: { loaded: number; total: number }) => {
        const progress = total > 0 ? loaded / total : 0;
        setState(progress >= 1 ? { phase: 'loading', progress: 1 } : { phase: 'downloading', progress });
      },
    });
    engine = instance;
    loadedId = model.id;
    setState({ phase: 'ready', progress: 1 });
    return engine;
  } catch (err) {
    engine = null;
    loadedId = '';
    const explained = explain(err, model);
    setState({ phase: 'error', message: explained.message });
    throw explained;
  }
}

/** One chat request that must come back as JSON. */
async function chatJson(llm: any, request: { system: string; content: any; schemaName: string; schema: unknown; maxTokens: number }): Promise<string> {
  const base = {
    messages: [
      { role: 'system', content: request.system },
      { role: 'user', content: request.content },
    ],
    max_tokens: request.maxTokens,
    temperature: 0.1,
    chat_template_kwargs: { enable_thinking: false },
  };
  let response: any;
  try {
    // llama.cpp turns the schema into a grammar, so the output is valid JSON by construction.
    response = await llm.createChatCompletion({
      ...base,
      response_format: { type: 'json_schema', json_schema: { name: request.schemaName, schema: request.schema, strict: true } },
    });
  } catch (err: any) {
    if (err?.type === 'kv_cache_full') throw err;
    // A schema this build cannot compile: ask again and parse the text.
    response = await llm.createChatCompletion(base);
  }
  const text = response?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new Error('The on-device model returned an empty answer.');
  return text;
}

async function withEngine<T>(settings: Settings, work: (llm: any) => Promise<T>): Promise<T> {
  return serial(async () => {
    const llm = await ensureLoaded(settings.onDeviceModel);
    setState({ phase: 'working' });
    try {
      return await work(llm);
    } catch (err) {
      throw explain(err, getOnDeviceModel(settings.onDeviceModel));
    } finally {
      if (engine) setState({ phase: 'ready' });
    }
  });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Downloads and loads the model without analysing anything, for the Settings button. */
export function preloadOnDevice(modelId: string): Promise<void> {
  return serial(async () => {
    await ensureLoaded(modelId);
  });
}

/** Frees the model from memory. The downloaded files stay. */
export function unloadOnDevice(): Promise<void> {
  return serial(async () => {
    if (!engine) return;
    try {
      await engine.exit();
    } catch {
      /* already gone */
    }
    engine = null;
    loadedId = '';
    setState({ phase: 'idle', progress: 0, message: '' });
  });
}

/** Deletes every downloaded model file from this browser. */
export async function clearOnDeviceCache(): Promise<void> {
  await unloadOnDevice();
  const { CacheManager } = await import('@wllama/wllama');
  await new CacheManager().clear();
}

/** Megabytes of model files currently stored in this browser. */
export async function onDeviceCacheSizeMb(): Promise<number> {
  try {
    const { CacheManager } = await import('@wllama/wllama');
    const entries = await new CacheManager().list();
    return Math.round(entries.reduce((sum: number, entry: { size: number }) => sum + entry.size, 0) / (1024 * 1024));
  } catch {
    return 0;
  }
}

export async function identifyOnDevice(
  input: { photos: string[]; hint: string },
  settings: Settings,
): Promise<{ identification: Identification; modelUsed?: string }> {
  const photos = input.photos.slice(0, MAX_PHOTOS);
  if (photos.length === 0) throw new Error('This item has no photo to analyse.');

  return withEngine(settings, async (llm) => {
    const images = await Promise.all(
      photos.map(async (photo) => ({ type: 'image' as const, data: await dataUrlToBlob(photo).arrayBuffer() })),
    );
    // Images first, then the text: the order the model's authors ask for.
    const text = await chatJson(llm, {
      system: IDENTIFY_SYSTEM_PROMPT,
      content: [...images, { type: 'text', text: buildIdentifyPrompt(photos.length, input.hint, settings.language) }],
      schemaName: 'identification',
      schema: IDENTIFY_JSON_SCHEMA,
      maxTokens: 700,
    });
    return { identification: toIdentification(extractJsonObject(text)) };
  });
}

/**
 * The research step. The model cannot search, so the app runs the search
 * (Jina) and the model only writes the record from the results. A model this
 * small is far weaker at this than at reading a label.
 */
export async function researchOnDevice(identity: Identity, settings: Settings, jinaKey: string): Promise<ResearchOutcome> {
  const results = settings.webSearch === 'jina' ? await searchWeb(buildSearchQuery(identity), jinaKey, settings.language) : [];

  return withEngine(settings, async (llm) => {
    if (results.length === 0) {
      const text = await chatJson(llm, {
        system: RESEARCH_SYSTEM_PROMPT,
        content: buildResearchPrompt(identity, { language: settings.language, currency: settings.currency, withWeb: false }),
        schemaName: 'research',
        schema: RESEARCH_JSON_SCHEMA,
        maxTokens: 500,
      });
      const research = toResearch(extractJsonObject(text), settings.currency);
      return {
        research: { ...research, documentationUrl: '', productUrl: '', priceAmount: null, priceCurrency: '', priceSourceUrl: '', imageUrl: '', match: 'none' as const },
        sources: [],
        grounded: false,
        unverifiedUrls: [],
        detail: settings.webSearch === 'jina' ? 'Jina Search returned no result for this item.' : undefined,
      };
    }

    const text = await chatJson(llm, {
      system: RESEARCH_FROM_RESULTS_SYSTEM_PROMPT,
      content: buildResearchFromResultsPrompt(identity, results, { language: settings.language, currency: settings.currency }),
      schemaName: 'research',
      schema: RESEARCH_JSON_SCHEMA,
      maxTokens: 700,
    });
    const research = toResearch(extractJsonObject(text), settings.currency);
    const sources = results.map((r) => ({ uri: r.url, title: r.title || r.url }));
    const resultUrls = results.map((r) => r.url);
    const unverifiedUrls = [research.documentationUrl, research.productUrl, research.priceSourceUrl]
      .filter((url, index, all) => url && all.indexOf(url) === index)
      .filter((url) => !isUrlBacked(url, sources, resultUrls));
    return { research: { ...research, imageUrl: '' }, sources, grounded: true, unverifiedUrls };
  });
}
