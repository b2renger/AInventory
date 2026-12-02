/**
 * One inventory entry: a kind of object the user owns, with how many of it.
 *
 * An item moves through two AI steps, with the user in between:
 *   queued -> identifying -> review -> researching -> done
 * "review" is where the user confirms or corrects brand and model before any
 * web search runs, so a wrong identification cannot turn into a confident,
 * well-documented wrong entry.
 */
export type ItemStatus = 'queued' | 'identifying' | 'review' | 'researching' | 'done' | 'error';

export const CATEGORIES = [
  'Microcontroller / dev board',
  'Electronic component',
  'Sensor',
  'Lighting / DMX',
  'Projector',
  'Screen / display',
  'Audio',
  'Camera / video',
  'Computer',
  'Peripheral',
  'Network',
  'Cable / adapter',
  'Power',
  'Tool',
  'Other',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CONDITIONS = ['', 'New', 'Good', 'Worn', 'To repair', 'Broken'] as const;
export type Condition = (typeof CONDITIONS)[number];

export type Confidence = 'high' | 'medium' | 'low';

export interface Source {
  uri: string;
  title: string;
}

export interface Item {
  id: string;
  createdAt: string; // ISO date
  status: ItemStatus;
  /** Which step failed, so Retry knows what to run again. */
  errorStage?: 'identify' | 'research';
  errorMessage?: string;

  /** Photos resized for analysis, as JPEG data URLs. The first is the main one. */
  photos: string[];
  /** Very small JPEG data URL: shown in lists and uploaded to Notion. */
  thumb: string;
  /** Free text from the user that is handed to the model with the photos. */
  hint: string;

  // --- Step 1: identification, from the photos -----------------------------
  name: string;
  brand: string;
  model: string;
  category: Category;
  quantity: number;
  /** How the count was made, e.g. "about 40, loose in a bin". */
  quantityNote: string;
  /** Text the model read on the object: labels, part numbers, ratings. */
  visibleText: string[];
  confidence?: Confidence;
  confidenceReason?: string;

  // --- Step 2: research, from the web --------------------------------------
  description: string;
  tags: string[];
  documentationUrl: string;
  productUrl: string;
  priceAmount: number | null;
  priceCurrency: string;
  priceSourceUrl: string;
  /** Day the price was looked up (YYYY-MM-DD). Prices go stale. */
  priceDate: string;
  /** A product picture found online, kept only if the browser could load it. */
  imageUrl: string;
  /** Whether the web results were about this exact model. */
  match?: 'exact' | 'similar' | 'none';
  /** False when the answer came from the model's memory, without a web search. */
  grounded?: boolean;
  /** URLs in this record that no search result or page fetch backs up. */
  unverifiedUrls: string[];
  sources: Source[];
  /** What happened with the last web search, when there is something to tell. */
  researchNote?: string;
  /** Model that wrote the research, when it differs from the selected one. */
  modelUsed?: string;

  // --- Filled in by the user ------------------------------------------------
  location: string;
  condition: Condition;
  serial: string;
  notes: string;

  // --- Notion ---------------------------------------------------------------
  notionPageId?: string;
  /** The thumbnail is already attached to the Notion row. */
  notionPhotoDone?: boolean;
  syncedAt?: string;
}

export interface NotionDatabase {
  id: string;
  title: string;
  url: string;
  properties: Record<string, any>;
}

export function newItem(photos: string[], thumb: string, hint = ''): Item {
  return {
    id: typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    createdAt: new Date().toISOString(),
    status: 'queued',
    photos,
    thumb,
    hint,
    name: '',
    brand: '',
    model: '',
    category: 'Other',
    quantity: 1,
    quantityNote: '',
    visibleText: [],
    description: '',
    tags: [],
    documentationUrl: '',
    productUrl: '',
    priceAmount: null,
    priceCurrency: '',
    priceSourceUrl: '',
    priceDate: '',
    imageUrl: '',
    unverifiedUrls: [],
    sources: [],
    location: '',
    condition: '',
    serial: '',
    notes: '',
  };
}

/** "Brand Model", or the name when there is no model to show. */
export function itemLabel(item: Item): string {
  const brandModel = [item.brand, item.model].filter(Boolean).join(' ');
  return item.name || brandModel || 'Unidentified item';
}

/**
 * What the web research was expected to fill in and did not, for a finished
 * item. A price is listed but is often legitimately absent (discontinued gear).
 */
export function missingFields(item: Item): string[] {
  if (item.status !== 'done') return [];
  const missing: string[] = [];
  if (!item.description.trim()) missing.push('description');
  if (item.tags.length === 0) missing.push('tags');
  if (!item.documentationUrl) missing.push('documentation');
  if (!item.productUrl) missing.push('product page');
  if (item.priceAmount === null) missing.push('price');
  return missing;
}

/** Finished, but with no description or no link at all: worth searching again. */
export function isIncomplete(item: Item): boolean {
  if (item.status !== 'done') return false;
  return !item.description.trim() || (!item.documentationUrl && !item.productUrl);
}
