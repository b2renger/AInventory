import { CATEGORIES, Category, Confidence, Source } from '../types';
import { AiParseError } from './errors';

/** What step 1 returns. */
export interface Identification {
  name: string;
  brand: string;
  model: string;
  category: Category;
  quantity: number;
  quantityNote: string;
  visibleText: string[];
  confidence: Confidence;
  confidenceReason: string;
}

/** What step 2 returns, before its URLs are checked. */
export interface Research {
  description: string;
  tags: string[];
  documentationUrl: string;
  productUrl: string;
  priceAmount: number | null;
  priceCurrency: string;
  priceSourceUrl: string;
  imageUrl: string;
  match: 'exact' | 'similar' | 'none';
}

/**
 * Pulls the first complete JSON object out of a model reply.
 *
 * A reply that is not schema-constrained is often wrapped in a code fence or
 * a sentence. Braces are matched with string awareness so a "}" inside a
 * description does not end the object early.
 */
export function extractJsonObject(raw: string): unknown {
  const text = raw.replace(/```(?:json)?/gi, '').trim();
  const start = text.indexOf('{');
  if (start === -1) throw new AiParseError('The model did not return JSON.');

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          throw new AiParseError('The model returned malformed JSON.');
        }
      }
    }
  }
  throw new AiParseError('The model returned incomplete JSON.');
}

function asObject(value: unknown): Record<string, unknown> {
  // Some models wrap the object in a one-element array.
  const obj = Array.isArray(value) ? value[0] : value;
  if (!obj || typeof obj !== 'object') throw new AiParseError('The model reply was not an object.');
  return obj as Record<string, unknown>;
}

const EMPTY_WORDS = /^(null|none|unknown|n\/a|not found|not visible|unbranded|generic|-|—)$/i;

function asString(value: unknown): string {
  if (typeof value !== 'string') return '';
  const s = value.trim();
  return EMPTY_WORDS.test(s) ? '' : s;
}

function asStringList(value: unknown, max: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    const s = asString(entry);
    const key = s.toLowerCase();
    if (!s || s.length > maxLength || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/** Only a plain https link survives; anything else becomes an empty string. */
export function asHttpsUrl(value: unknown): string {
  const s = asString(value);
  if (!s) return '';
  try {
    const url = new URL(s);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : '';
  } catch {
    return '';
  }
}

export function toIdentification(value: unknown): Identification {
  const o = asObject(value);
  const category = CATEGORIES.includes(o.category as Category) ? (o.category as Category) : 'Other';
  const quantityRaw = Number(o.quantity);
  const quantity = Number.isFinite(quantityRaw) && quantityRaw >= 1 ? Math.min(100000, Math.round(quantityRaw)) : 1;
  const confidenceRaw = asString(o.confidence).toLowerCase();
  const confidence: Confidence = confidenceRaw === 'high' || confidenceRaw === 'medium' ? confidenceRaw : 'low';
  const brand = asString(o.brand);
  const model = asString(o.model);
  return {
    name: asString(o.name) || [brand, model].filter(Boolean).join(' '),
    brand,
    model,
    category,
    quantity,
    quantityNote: asString(o.quantityNote),
    visibleText: asStringList(o.visibleText, 30, 120),
    confidence,
    confidenceReason: asString(o.confidenceReason),
  };
}

export function toResearch(value: unknown, fallbackCurrency: string): Research {
  const o = asObject(value);
  const matchRaw = asString(o.match).toLowerCase();
  const match = matchRaw === 'exact' || matchRaw === 'similar' ? matchRaw : 'none';

  const amountRaw = typeof o.priceAmount === 'string' ? Number(o.priceAmount.replace(',', '.')) : o.priceAmount;
  const priceSourceUrl = asHttpsUrl(o.priceSourceUrl);
  // A price with no page behind it is a guess, and guesses are not recorded.
  const priceAmount =
    typeof amountRaw === 'number' && Number.isFinite(amountRaw) && amountRaw > 0 && priceSourceUrl
      ? Math.round(amountRaw * 100) / 100
      : null;
  const currency = asString(o.priceCurrency).toUpperCase();

  return {
    description: asString(o.description),
    tags: asStringList(o.tags, 8, 40).map((t) => t.replace(/^#/, '').replace(/,/g, ' ').toLowerCase()),
    documentationUrl: asHttpsUrl(o.documentationUrl),
    productUrl: asHttpsUrl(o.productUrl),
    priceAmount,
    priceCurrency: priceAmount === null ? '' : /^[A-Z]{3}$/.test(currency) ? currency : fallbackCurrency,
    priceSourceUrl: priceAmount === null ? '' : priceSourceUrl,
    imageUrl: asHttpsUrl(o.imageUrl),
    match,
  };
}

// ---------------------------------------------------------------------------
// URL checking
// ---------------------------------------------------------------------------

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function sameSite(a: string, b: string): boolean {
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

function withoutTrailingSlash(url: string): string {
  return url.replace(/[#?].*$/, '').replace(/\/+$/, '').toLowerCase();
}

/**
 * Whether a URL written by the model is backed by something the API reported.
 *
 * Two kinds of evidence count:
 *  - the model opened that very page (URL context reported a successful fetch);
 *  - the page's site is among the search results the answer was grounded on.
 *    Gemini lists those as redirect links titled with the site's domain, so
 *    the comparison is made on the domain.
 * A URL that passes neither is not necessarily wrong, but nothing shows the
 * model saw it, so the app marks it for the user to check.
 */
export function isUrlBacked(url: string, sources: Source[], fetchedUrls: string[]): boolean {
  if (!url) return true;
  const target = withoutTrailingSlash(url);
  if (fetchedUrls.some((f) => withoutTrailingSlash(f) === target)) return true;
  const host = hostOf(url);
  if (!host) return false;
  return sources.some((s) => {
    const fromTitle = s.title.trim().toLowerCase().replace(/^www\./, '');
    if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(fromTitle) && sameSite(host, fromTitle)) return true;
    const fromUri = hostOf(s.uri);
    return !!fromUri && !fromUri.includes('vertexaisearch') && sameSite(host, fromUri);
  });
}
