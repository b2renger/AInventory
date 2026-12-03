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
/** Tokens the model's context can hold: photos, prompt and answer together. Kept low for phones. */
const CONTEXT_TOKENS = 4096;
/** Cap on the tokens one photo may use. Higher reads smaller text, and costs memory and time. */
const IMAGE_MAX_TOKENS = 768;

/**
 * Where the model runs. A phone's WebGPU does not always survive a model:
 * when a mode crashes, the next one is tried, and the result is remembered.
 */
export type RunMode = 'gpu' | 'gpu-text' | 'cpu';
/** The person's choice in Settings. */
export type RunPreference = 'auto' | 'gpu' | 'cpu';

export const RUN_MODE_LABELS: Record<RunMode, string> = {
  gpu: 'the graphics chip (WebGPU)',
  'gpu-text': 'the graphics chip for text, the processor for pictures',
  cpu: 'the processor only',
};

/** What each mode changes when the model is loaded. */
const RUN_MODE_PARAMS: Record<RunMode, Record<string, unknown>> = {
  gpu: {},
  // The picture encoder is the part most likely to hit something a phone's WebGPU lacks.
  'gpu-text': { mmproj_offload: false },
  cpu: { n_gpu_layers: 0 },
};

// ---------------------------------------------------------------------------
// State, for the progress shown in the app
// ---------------------------------------------------------------------------

export interface OnDeviceState {
  phase: 'idle' | 'downloading' | 'loading' | 'ready' | 'working' | 'error';
  /** 0 to 1, while downloading. */
  progress: number;
  modelId: string;
  message: string;
  /** How the loaded model runs. Empty until a model is loaded. */
  mode: RunMode | '';
}

let state: OnDeviceState = { phase: 'idle', progress: 0, modelId: '', message: '', mode: '' };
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
let loadedMode: RunMode | '' = '';

/** The engine does one thing at a time; requests wait their turn. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * The engine's own warnings and errors. When it crashes, the reason is only in
 * these lines, so the last ones are kept to show to the person.
 */
const nativeLog: string[] = [];
function keep(level: string, args: unknown[]) {
  const line = args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ').trim();
  if (!line || /^Stack trace/.test(line)) return;
  nativeLog.push(`${level}: ${line.slice(0, 300)}`);
  if (nativeLog.length > 40) nativeLog.shift();
}
const engineLogger = {
  debug: () => undefined,
  log: () => undefined,
  warn: (...args: unknown[]) => keep('warn', args),
  error: (...args: unknown[]) => {
    keep('error', args);
    console.error('[on-device]', ...args);
  },
};
function lastNativeErrors(): string {
  const errors = nativeLog.filter((l) => l.startsWith('error:'));
  const lines = (errors.length > 0 ? errors : nativeLog).slice(-2);
  return lines.map((l) => l.replace(/^(error|warn): /, '')).join(' | ');
}

const SOURCE_KEY = 'ainventory-ondevice-source-';
const MODE_KEY = 'ainventory-ondevice-mode-';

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

interface ModeMemory {
  /** The mode that last completed a request on this device. */
  works?: RunMode;
  /** Modes that crashed on this device. */
  crashed: RunMode[];
}

function readModeMemory(modelId: string): ModeMemory {
  try {
    const stored = JSON.parse(localStorage.getItem(MODE_KEY + modelId) ?? 'null');
    if (stored && Array.isArray(stored.crashed)) return stored;
  } catch {
    /* start fresh */
  }
  return { crashed: [] };
}

function writeModeMemory(modelId: string, memory: ModeMemory) {
  try {
    localStorage.setItem(MODE_KEY + modelId, JSON.stringify(memory));
  } catch {
    /* it will be found out again */
  }
}

/** Forget what crashed, for example after a browser update. Used by Settings. */
export function resetRunModes(): void {
  for (const model of ON_DEVICE_MODELS) {
    try {
      localStorage.removeItem(MODE_KEY + model.id);
    } catch {
      /* nothing to forget */
    }
  }
}

/** The modes to try, in order, for this model and this preference. */
export function modesToTry(modelId: string, preference: RunPreference, gpu = hasWebGpu()): RunMode[] {
  if (preference === 'cpu' || !gpu) return ['cpu'];
  if (preference === 'gpu') return ['gpu'];
  const memory = readModeMemory(modelId);
  const ladder: RunMode[] = ['gpu', 'gpu-text', 'cpu'];
  const usable = ladder.filter((mode) => !memory.crashed.includes(mode));
  const ordered = memory.works && usable.includes(memory.works) ? [memory.works, ...usable.filter((m) => m !== memory.works)] : usable;
  // Everything crashed once: the processor is still the best last try.
  return ordered.length > 0 ? ordered : ['cpu'];
}

/** A failure of the engine itself, as opposed to a bad answer or a lost connection. */
function isCrash(err: any): boolean {
  if (!err) return false;
  if (err.type === 'kv_cache_full' || err.type === 'download_error') return false;
  const raw = String(err?.message || err);
  return (
    err.name === 'RuntimeError' ||
    err.type === 'load_error' ||
    /crashed|\(ABORT\)|abort|unreachable|out of memory|memory access|device.*lost|exit\(/i.test(raw)
  );
}

function explain(err: any, model: OnDeviceModel, tried: RunMode[] = []): Error {
  const raw = String(err?.message || err || 'Unknown error');
  const type = err?.type as string | undefined;
  if (type === 'download_error' || /failed to fetch|network|download/i.test(raw)) {
    return new Error(`The model could not be downloaded (${raw}). Check the connection and free space (${model.sizeMb} MB needed), then try again.`);
  }
  if (type === 'kv_cache_full') {
    return new Error('The photos do not fit in the on-device model’s memory. Keep one photo for this item, or lower “Sent to the AI” in Settings.');
  }
  if (isCrash(err)) {
    const details = lastNativeErrors();
    const where = tried.length > 0 ? ` Tried on: ${tried.map((m) => RUN_MODE_LABELS[m]).join('; ')}.` : '';
    return new Error(
      `The model crashed on this device (${raw}).${where}${details ? ` Engine said: ${details}.` : ''} This usually means not enough memory, or a browser whose WebGPU lacks something the model needs. Try the smaller model, close other tabs, or use Gemini.`,
    );
  }
  return new Error(`On-device model error: ${raw}`);
}

/** Stops the engine, whatever state it is in. */
async function dropEngine(): Promise<void> {
  const instance = engine;
  engine = null;
  loadedId = '';
  loadedMode = '';
  if (!instance) return;
  try {
    await instance.exit();
  } catch {
    /* a crashed engine cannot say goodbye */
  }
}

/** Loads a model in one mode. Throws the engine's own error. */
async function load(model: OnDeviceModel, mode: RunMode): Promise<any> {
  if (engine && loadedId === model.id && loadedMode === mode) return engine;
  await dropEngine();

  setState({ phase: 'downloading', progress: 0, modelId: model.id, message: '', mode: '' });
  const wllama = await import('@wllama/wllama');
  const source = await resolveSource(model, wllama.getHFModelSource);
  const instance = new wllama.Wllama({ default: engineWasmUrl }, { logger: engineLogger as any, allowOffline: true });
  nativeLog.length = 0;
  try {
    await instance.loadModelFromUrl(source, {
      n_ctx: CONTEXT_TOKENS,
      n_parallel: 1,
      jinja: true,
      // VisionPsy2's authors: thinking must be off, or the answer is hidden in the reasoning.
      default_template_kwargs: { enable_thinking: false },
      image_min_tokens: 64,
      image_max_tokens: IMAGE_MAX_TOKENS,
      ...RUN_MODE_PARAMS[mode],
      progressCallback: ({ loaded, total }: { loaded: number; total: number }) => {
        const progress = total > 0 ? loaded / total : 0;
        setState(progress >= 1 ? { phase: 'loading', progress: 1 } : { phase: 'downloading', progress });
      },
    });
  } catch (err) {
    try {
      await instance.exit();
    } catch {
      /* nothing was running */
    }
    throw err;
  }
  engine = instance;
  loadedId = model.id;
  loadedMode = mode;
  setState({ phase: 'ready', progress: 1, mode });
  return engine;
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
    // A crash or a full context is not about the schema: asking again would
    // only hide the real error behind "the engine has crashed".
    if (err?.type === 'kv_cache_full' || isCrash(err)) throw err;
    // A schema this build cannot compile: ask again and parse the text.
    response = await llm.createChatCompletion(base);
  }
  const text = response?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new Error('The on-device model returned an empty answer.');
  return text;
}

/**
 * Runs `work` on the model, moving to the next run mode when one crashes.
 * A crash kills the engine, so each new try reloads it; the files are already
 * downloaded by then, so this costs seconds, not a new download.
 */
async function withEngine<T>(settings: Settings, work: (llm: any) => Promise<T>): Promise<T> {
  return serial(async () => {
    const model = getOnDeviceModel(settings.onDeviceModel);
    const modes = modesToTry(model.id, settings.onDeviceRun);
    const tried: RunMode[] = [];
    let lastError: any = null;

    for (const mode of modes) {
      tried.push(mode);
      try {
        const llm = await load(model, mode);
        setState({ phase: 'working' });
        const result = await work(llm);
        writeModeMemory(model.id, { ...readModeMemory(model.id), works: mode });
        setState({ phase: 'ready' });
        return result;
      } catch (err: any) {
        lastError = err;
        if (!isCrash(err)) {
          if (engine) setState({ phase: 'ready' });
          throw explain(err, model);
        }
        // This mode does not survive on this device: remember it and try the next.
        const memory = readModeMemory(model.id);
        writeModeMemory(model.id, { works: memory.works === mode ? undefined : memory.works, crashed: Array.from(new Set([...memory.crashed, mode])) });
        await dropEngine();
      }
    }

    const explained = explain(lastError, model, tried);
    setState({ phase: 'error', message: explained.message, mode: '' });
    throw explained;
  });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Downloads and loads the model without analysing anything, for the Settings
 * button. Loading alone does not prove a mode works: only a request does.
 */
export function preloadOnDevice(modelId: string, preference: RunPreference): Promise<void> {
  return serial(async () => {
    const model = getOnDeviceModel(modelId);
    const tried: RunMode[] = [];
    let lastError: any = null;
    for (const mode of modesToTry(model.id, preference)) {
      tried.push(mode);
      try {
        await load(model, mode);
        return;
      } catch (err) {
        lastError = err;
        if (!isCrash(err)) break;
        const memory = readModeMemory(model.id);
        writeModeMemory(model.id, { ...memory, crashed: Array.from(new Set([...memory.crashed, mode])) });
      }
    }
    const explained = explain(lastError, model, tried);
    setState({ phase: 'error', message: explained.message, mode: '' });
    throw explained;
  });
}

/** Frees the model from memory. The downloaded files stay. */
export function unloadOnDevice(): Promise<void> {
  return serial(async () => {
    await dropEngine();
    setState({ phase: 'idle', progress: 0, message: '', mode: '' });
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
