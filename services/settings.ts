import { DEFAULT_IMAGE_SIZES } from '../lib/image';
import { LOCAL_PROXY, isLocalHost } from '../lib/proxyFetch';

/**
 * Settings and keys live in this browser's localStorage and nowhere else.
 * Keys are stored apart from the other settings so that exporting or logging
 * the settings can never include them.
 */

const SETTINGS_KEY = 'ainventory-settings';
const KEYS_KEY = 'ainventory-keys';

export type OutputLanguage = 'en' | 'fr';

export type ProviderId = 'gemini' | 'openai-compatible' | 'on-device';

/** Where the research step gets web results when the model cannot search itself. */
export type WebSearchMode = 'jina' | 'none';

/** The same choice for Gemini, which can also search with Google itself. */
export type GeminiSearchMode = 'google' | 'jina' | 'none';

export interface OpenAICompatibleSettings {
  presetId: string;
  baseUrl: string;
  model: string;
}

export interface Settings {
  provider: ProviderId;

  geminiModel: string;
  /** Where Gemini's research step gets its web results. */
  geminiSearch: GeminiSearchMode;

  openai: OpenAICompatibleSettings;
  /** Id of the model run inside the browser (services/onDevice.ts). */
  onDeviceModel: string;
  /** Where the in-browser model runs: 'auto' finds what works on this device. */
  onDeviceRun: 'auto' | 'gpu' | 'cpu';
  /** Web results for the research step with a provider that cannot search itself. */
  webSearch: WebSearchMode;

  language: OutputLanguage;
  /** ISO 4217 code prices are asked for in. */
  currency: string;
  /** Start the web research without waiting when the identification is confident. */
  autoResearch: boolean;
  analysisMaxSide: number;
  thumbMaxSide: number;
  /** Optional relay for Notion calls. Empty: the browser calls Notion directly. */
  notionProxyUrl: string;
  notionDatabaseId: string;
  /** Add quantities to a Notion row with the same brand and model instead of creating a second row. */
  notionMerge: boolean;
}

export interface Keys {
  gemini: string;
  notion: string;
  /** One key per OpenAI-compatible preset id, so switching preset keeps each key. */
  openai: Record<string, string>;
  jina: string;
}

export interface OpenAIPreset {
  id: string;
  label: string;
  baseUrl: string;
  /** Runs on the user's own machine: no key, no rate limit. */
  local: boolean;
  keyUrl?: string;
  /** The provider's own setup page, when there is no key to fetch. */
  docsUrl?: string;
  /** Anchor of this service's section in docs/SETUP.md. */
  guideAnchor?: string;
  hint: string;
}

/**
 * Presets for the generic OpenAI-compatible provider, ported from the
 * bookmark manager.
 *
 * No default model is given: identifying a photo needs a model that accepts
 * images, and which ones do changes too often to hard-code. Settings loads
 * the live list from the provider's /models endpoint.
 */
export const OPENAI_PRESETS: OpenAIPreset[] = [
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    local: false,
    keyUrl: 'https://console.groq.com/keys',
    guideAnchor: 'groq',
    hint: 'Fast open models. The free plan is limited per minute, so a long batch is processed slowly.',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    local: false,
    keyUrl: 'https://openrouter.ai/keys',
    guideAnchor: 'openrouter',
    hint: 'Many models behind one key. Models whose name ends in ":free" cost nothing, with a small daily quota.',
  },
  {
    id: 'mistral',
    label: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    local: false,
    keyUrl: 'https://console.mistral.ai/api-keys',
    guideAnchor: 'mistral',
    hint: 'European provider, strong in French.',
  },
  {
    id: 'ollama',
    label: 'Ollama (this computer)',
    baseUrl: 'http://localhost:11434/v1',
    local: true,
    docsUrl: 'https://docs.ollama.com/faq',
    guideAnchor: 'ollama',
    hint: 'Ollama must allow this site: set OLLAMA_ORIGINS to this page\'s origin and restart Ollama. Works only in a browser on the computer that runs Ollama.',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (this computer)',
    baseUrl: 'http://localhost:1234/v1',
    local: true,
    docsUrl: 'https://lmstudio.ai/docs/developer/core/server/settings',
    guideAnchor: 'lm-studio',
    hint: 'Start the LM Studio server and turn on "Enable CORS" in its server settings. Works only in a browser on the computer that runs LM Studio.',
  },
  {
    id: 'custom',
    label: 'Custom endpoint',
    baseUrl: '',
    local: false,
    hint: 'Any endpoint that implements POST /chat/completions with image input and allows browser (CORS) requests.',
  },
];

export function getPreset(id: string): OpenAIPreset {
  return OPENAI_PRESETS.find((p) => p.id === id) ?? OPENAI_PRESETS[OPENAI_PRESETS.length - 1];
}

/** "Groq", "Ollama": the preset's name without its parenthesis. */
export function presetName(preset: OpenAIPreset): string {
  return preset.label.replace(/\s*\(.*\)$/, '');
}

/**
 * Used when the live model list cannot be loaded, and as stand-ins when the
 * chosen model is overloaded. Names change often: Settings > Load list asks
 * Google which models the key can use right now.
 */
export const GEMINI_FALLBACK_MODELS = [
  'gemini-3.6-flash',
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
];

export const DEFAULT_GEMINI_MODEL = 'gemini-3.6-flash';

export const DEFAULT_SETTINGS: Settings = {
  provider: 'gemini',
  geminiModel: DEFAULT_GEMINI_MODEL,
  geminiSearch: 'google',
  openai: { presetId: 'groq', baseUrl: OPENAI_PRESETS[0].baseUrl, model: '' },
  onDeviceModel: 'visionpsy2-490m',
  onDeviceRun: 'auto',
  webSearch: 'jina',
  language: 'en',
  currency: 'EUR',
  autoResearch: true,
  analysisMaxSide: DEFAULT_IMAGE_SIZES.analysisMaxSide,
  thumbMaxSide: DEFAULT_IMAGE_SIZES.thumbMaxSide,
  notionProxyUrl: '',
  notionDatabaseId: '',
  notionMerge: true,
};

export const EMPTY_KEYS: Keys = { gemini: '', notion: '', openai: {}, jina: '' };

function readJson(key: string): Record<string, any> | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}

export function loadSettings(): Settings {
  const stored = readJson(SETTINGS_KEY) ?? {};
  const s: Settings = { ...DEFAULT_SETTINGS, ...stored, openai: { ...DEFAULT_SETTINGS.openai, ...(stored.openai ?? {}) } };
  if (s.provider !== 'openai-compatible' && s.provider !== 'on-device') s.provider = 'gemini';
  if (s.webSearch !== 'none') s.webSearch = 'jina';
  if (!['auto', 'gpu', 'cpu'].includes(s.onDeviceRun)) s.onDeviceRun = 'auto';
  if (!['google', 'jina', 'none'].includes(s.geminiSearch)) s.geminiSearch = 'google';
  // Settings saved before this choice existed had an on/off switch.
  if (stored.geminiSearch === undefined && stored.useSearch === false) s.geminiSearch = 'none';
  delete (s as any).useSearch;
  s.analysisMaxSide = clamp(s.analysisMaxSide, 512, 2048, DEFAULT_SETTINGS.analysisMaxSide);
  s.thumbMaxSide = clamp(s.thumbMaxSide, 96, 640, DEFAULT_SETTINGS.thumbMaxSide);
  s.currency = String(s.currency || 'EUR').toUpperCase().slice(0, 3);
  // The dev server's proxy does not exist on the published site.
  if (s.notionProxyUrl === LOCAL_PROXY && !isLocalHost()) s.notionProxyUrl = '';
  return s;
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* private mode or full storage: the settings last for this session only */
  }
}

export function loadKeys(): Keys {
  const stored = readJson(KEYS_KEY) ?? {};
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return {
    gemini: text(stored.gemini),
    notion: text(stored.notion),
    openai: stored.openai && typeof stored.openai === 'object' ? { ...stored.openai } : {},
    jina: text(stored.jina),
  };
}

export function saveKeys(keys: Keys): void {
  try {
    localStorage.setItem(KEYS_KEY, JSON.stringify(keys));
  } catch {
    /* see saveSettings */
  }
}

/** Strips whitespace, wrapping quotes and a pasted "Bearer " prefix. */
export function cleanKey(value: string): string {
  return value.trim().replace(/^["']|["']$/g, '').replace(/^Bearer\s+/i, '').trim();
}

/** Why the chosen provider cannot run yet, or null when it is ready. */
export function providerProblem(settings: Settings, keys: Keys): string | null {
  if (settings.provider === 'gemini') {
    return keys.gemini ? null : 'Add your Gemini API key to analyse photos.';
  }
  // The on-device model needs no key: it is downloaded when first used.
  if (settings.provider === 'on-device') return null;
  const preset = getPreset(settings.openai.presetId);
  if (!settings.openai.baseUrl) return 'Set the endpoint URL in Settings.';
  if (!settings.openai.model) return 'Choose a model that accepts images in Settings.';
  if (!preset.local && preset.id !== 'custom' && !keys.openai[preset.id]) {
    return `Add your ${presetName(preset)} API key to analyse photos.`;
  }
  return null;
}
