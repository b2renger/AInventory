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

export interface Settings {
  geminiModel: string;
  /** Google Search grounding for the research step. */
  useSearch: boolean;
  language: OutputLanguage;
  /** ISO 4217 code prices are asked for in. */
  currency: string;
  /** Start the web research without waiting when the identification is confident. */
  autoResearch: boolean;
  analysisMaxSide: number;
  thumbMaxSide: number;
  notionProxyUrl: string;
  notionDatabaseId: string;
  /** Add quantities to a Notion row with the same brand and model instead of creating a second row. */
  notionMerge: boolean;
}

export interface Keys {
  gemini: string;
  notion: string;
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
  geminiModel: DEFAULT_GEMINI_MODEL,
  useSearch: true,
  language: 'en',
  currency: 'EUR',
  autoResearch: true,
  analysisMaxSide: DEFAULT_IMAGE_SIZES.analysisMaxSide,
  thumbMaxSide: DEFAULT_IMAGE_SIZES.thumbMaxSide,
  notionProxyUrl: '',
  notionDatabaseId: '',
  notionMerge: true,
};

export const EMPTY_KEYS: Keys = { gemini: '', notion: '' };

function read<T extends object>(key: string, defaults: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { ...defaults };
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? { ...defaults, ...parsed } : { ...defaults };
  } catch {
    return { ...defaults };
  }
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}

export function loadSettings(): Settings {
  const s = read(SETTINGS_KEY, DEFAULT_SETTINGS);
  s.analysisMaxSide = clamp(s.analysisMaxSide, 512, 2048, DEFAULT_SETTINGS.analysisMaxSide);
  s.thumbMaxSide = clamp(s.thumbMaxSide, 96, 640, DEFAULT_SETTINGS.thumbMaxSide);
  s.currency = String(s.currency || 'EUR').toUpperCase().slice(0, 3);
  // The dev server ships its own proxy, so local runs work with no setup.
  if (!s.notionProxyUrl && isLocalHost()) s.notionProxyUrl = LOCAL_PROXY;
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
  return read(KEYS_KEY, EMPTY_KEYS);
}

export function saveKeys(keys: Keys): void {
  try {
    localStorage.setItem(KEYS_KEY, JSON.stringify(keys));
  } catch {
    /* see saveSettings */
  }
}
