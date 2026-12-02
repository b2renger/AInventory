import { CATEGORIES, Item } from '../types';
import { SearchResult } from './search';
import { OutputLanguage } from './settings';

/**
 * Two prompts, one per step.
 *
 * Step 1 looks at the photos and says what the object is, without the web.
 * Step 2 takes the identity the user confirmed and looks it up, without the
 * photos. Keeping them apart means the web search runs on a model name a
 * person has checked, and that a failed search never costs the identification.
 */

function languageName(language: OutputLanguage): string {
  return language === 'fr' ? 'French' : 'English';
}

// ---------------------------------------------------------------------------
// Step 1: identification
// ---------------------------------------------------------------------------

export const IDENTIFY_SYSTEM_PROMPT = `You catalogue technical equipment from photos: electronics, dev boards, components, DMX and stage lighting, projectors, screens, speakers, cameras, computers, peripherals, cables, tools.

All the photos in one request show the SAME kind of object (several angles, or a close-up of its label). Write ONE record.

Rules:
- Read every piece of printed or engraved text you can see (brand, model, part number, ratings, serial) and list it in "visibleText". This text is your best evidence: prefer it over what the object looks like.
- "brand" and "model": fill them only when you read them on the object or when the object is unmistakable (for example an Arduino Uno R3). Otherwise leave them empty. Never guess a model number.
- "name": a short, plain name a person would use to find it, e.g. "LED PAR 18x10W RGBW", "HDMI to SDI converter", "ESP32 dev board". Include brand and model when known.
- "category": the closest one from the list.
- "quantity": how many identical units are visible. If they cannot be counted reliably (a pile, a bag, a reel), give your best estimate and explain it in "quantityNote". For a single object, 1 and an empty note.
- "confidence": "high" when brand and model were read on the object; "medium" when the type is clear but the exact model is not; "low" when you are unsure what it is.
- "confidenceReason": one short sentence saying what the identification rests on, and what photo would settle it when it is not "high" (for example "a photo of the rear label").
- If the user gave a note, treat it as true: they know their own gear.
- Reply with a single JSON object and nothing else.`;

export const IDENTIFY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    name: { type: 'STRING' },
    brand: { type: 'STRING' },
    model: { type: 'STRING' },
    category: { type: 'STRING', enum: [...CATEGORIES] },
    quantity: { type: 'INTEGER' },
    quantityNote: { type: 'STRING' },
    visibleText: { type: 'ARRAY', items: { type: 'STRING' } },
    confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] },
    confidenceReason: { type: 'STRING' },
  },
  required: ['name', 'brand', 'model', 'category', 'quantity', 'confidence', 'confidenceReason'],
} as const;

export function buildIdentifyPrompt(photoCount: number, hint: string, language: OutputLanguage): string {
  const note = hint.trim() ? `\n\nNote from the owner: """${hint.trim().slice(0, 500)}"""` : '';
  return `Identify the object in ${photoCount === 1 ? 'this photo' : `these ${photoCount} photos`}.${note}

Write "name", "quantityNote" and "confidenceReason" in ${languageName(language)}. Copy "visibleText" exactly as printed.
JSON keys: "name", "brand", "model", "category", "quantity", "quantityNote", "visibleText", "confidence", "confidenceReason".
"category" must be one of: ${CATEGORIES.join(' | ')}.`;
}

// ---------------------------------------------------------------------------
// Step 2: research
// ---------------------------------------------------------------------------

/** What each field must hold. Shared by both ways of doing the research. */
const RESEARCH_FIELD_RULES = `- "documentationUrl": the manufacturer's manual, datasheet or documentation page. Prefer the manufacturer's own site, then a well-known distributor.
- "productUrl": the manufacturer's product page, or a major retailer's page for this exact model.
- "priceAmount": the current price of ONE new unit as shown in what you found, as a plain number in the requested currency. If only another currency is shown, return that amount and put its code in "priceCurrency". If the product is discontinued or no price is shown, return null. Never estimate.
- "priceSourceUrl": the page the price comes from. Required whenever "priceAmount" is not null.
- "imageUrl": a direct link to a product picture (ending in .jpg, .png or .webp) from the manufacturer or a retailer, if you saw one. Otherwise empty.
- "description": two or three factual sentences: what it is, its key specifications (power, resolution, channels, connectors, voltage...), and what it is used for. No marketing tone.
- "tags": 3 to 6 short lower-case keywords useful for filtering an inventory (type, protocol, connector, use). No brand names.
- "match": "exact" if what you found is about this exact model; "similar" if you only found a close variant or the product family; "none" if you found nothing reliable. With "none", leave URLs empty and the price null, and describe only what the given identity itself states.
- Reply with a single JSON object and nothing else.`;

/** For a model that searches the web itself (Gemini with Google Search). */
export const RESEARCH_SYSTEM_PROMPT = `You complete an inventory record for one piece of technical equipment by looking it up on the web.

Rules:
- Search for the exact brand and model given. Use ONLY what the search results and pages you opened say. Do not fill gaps from memory.
- Every URL you return must be one you actually saw in the results or opened. If you did not find one, return an empty string. Never build a URL from a pattern.
${RESEARCH_FIELD_RULES}`;

/** First of two requests with Gemini: search, and write notes in plain text. */
export const RESEARCH_NOTES_SYSTEM_PROMPT = `You research one piece of technical equipment on the web for an inventory. You MUST use Google Search: search for the exact brand and model, then open the most relevant pages when you can.

Write your findings as plain notes under these headings, in this order. Do not write JSON.

WHAT IT IS: one or two sentences.
KEY SPECIFICATIONS: the main figures (power, resolution, channels, connectors, voltage, dimensions...).
USE: what it is used for.
DOCUMENTATION: the full URL of the manufacturer's manual, datasheet or documentation page.
PRODUCT PAGE: the full URL of the manufacturer's product page, or a major retailer's page for this exact model.
PRICE: the current price of one new unit, its currency, and the full URL of the page that shows it.
PICTURE: a direct link to a product picture, if you saw one.
MATCH: "exact", "similar" or "none", and one line saying why.

Rules:
- Report ONLY what the search results and the pages say. Do not fill gaps from memory.
- Write every URL in full, exactly as you found it. Never build a URL from a pattern.
- When something was not found, write "not found" under its heading. Never guess a price.`;

/** Second request: turn those notes into the record. */
export const RESEARCH_FROM_NOTES_SYSTEM_PROMPT = `You complete an inventory record for one piece of technical equipment from research notes taken on the web.

Rules:
- Use ONLY what the notes say. Do not add anything from memory.
- Copy URLs exactly as they are written in the notes. Where the notes say "not found", return an empty string, or null for the price.
${RESEARCH_FIELD_RULES}`;

/** For a model that cannot search: the results are handed to it in the prompt. */
export const RESEARCH_FROM_RESULTS_SYSTEM_PROMPT = `You complete an inventory record for one piece of technical equipment from a list of web search results.

Rules:
- Use ONLY what the search results in the message say. Do not fill gaps from memory.
- Every URL you return must be copied exactly from the "URL" line of one of the results. If none fits, return an empty string. Never build a URL from a pattern.
${RESEARCH_FIELD_RULES}`;

export const RESEARCH_SCHEMA = {
  type: 'OBJECT',
  properties: {
    description: { type: 'STRING' },
    tags: { type: 'ARRAY', items: { type: 'STRING' } },
    documentationUrl: { type: 'STRING' },
    productUrl: { type: 'STRING' },
    priceAmount: { type: 'NUMBER', nullable: true },
    priceCurrency: { type: 'STRING' },
    priceSourceUrl: { type: 'STRING' },
    imageUrl: { type: 'STRING' },
    match: { type: 'STRING', enum: ['exact', 'similar', 'none'] },
  },
  required: ['description', 'tags', 'documentationUrl', 'productUrl', 'priceCurrency', 'priceSourceUrl', 'imageUrl', 'match'],
} as const;

/** The identity handed to the research step: only what the user has confirmed. */
export function describeIdentity(item: Pick<Item, 'name' | 'brand' | 'model' | 'category' | 'visibleText' | 'hint'>): string {
  const lines = [
    `Name: ${item.name || '(unknown)'}`,
    `Brand: ${item.brand || '(unknown)'}`,
    `Model: ${item.model || '(unknown)'}`,
    `Category: ${item.category}`,
  ];
  if (item.visibleText.length > 0) lines.push(`Text printed on the object: ${item.visibleText.slice(0, 20).join(' ; ')}`);
  if (item.hint.trim()) lines.push(`Owner's note: ${item.hint.trim().slice(0, 500)}`);
  return lines.join('\n');
}

export function buildResearchPrompt(
  item: Pick<Item, 'name' | 'brand' | 'model' | 'category' | 'visibleText' | 'hint'>,
  opts: { language: OutputLanguage; currency: string; withWeb: boolean },
): string {
  const web = opts.withWeb
    ? 'Look this equipment up on the web and complete its record.'
    : 'No web access is available for this request. Write only "description" and "tags" from what the identity below states and what is certain about this exact product. Leave every URL empty, set "priceAmount" to null and "match" to "none".';
  return `${web}

${describeIdentity(item)}

Write "description" and "tags" in ${languageName(opts.language)}. Prices in ${opts.currency}.
JSON keys: "description", "tags", "documentationUrl", "productUrl", "priceAmount", "priceCurrency", "priceSourceUrl", "imageUrl", "match".`;
}

/** The research prompt for a model that is given the search results as text. */
export function buildResearchFromResultsPrompt(
  item: Pick<Item, 'name' | 'brand' | 'model' | 'category' | 'visibleText' | 'hint'>,
  results: SearchResult[],
  opts: { language: OutputLanguage; currency: string },
): string {
  const list = results
    .map((r, index) => `[${index + 1}] ${r.title || '(no title)'}\nURL: ${r.url}\n${r.snippet}`)
    .join('\n\n');
  return `Complete the record of this equipment from the search results below.

${describeIdentity(item)}

Search results:
"""
${list}
"""

Write "description" and "tags" in ${languageName(opts.language)}. Prices in ${opts.currency}.
JSON keys: "description", "tags", "documentationUrl", "productUrl", "priceAmount", "priceCurrency", "priceSourceUrl", "imageUrl", "match".`;
}

/** What to type into a search engine for this equipment. */
export function buildSearchQuery(item: Pick<Item, 'name' | 'brand' | 'model'>): string {
  const brandModel = [item.brand, item.model].filter(Boolean).join(' ');
  // Brand and model are the precise part; the name alone is the fallback.
  return item.brand && item.model ? brandModel : [brandModel, item.name].filter(Boolean).join(' ');
}

// ---------------------------------------------------------------------------
// JSON Schema dialect
// ---------------------------------------------------------------------------

/**
 * The schemas above are written in the OpenAPI subset that Gemini takes.
 * OpenAI-compatible endpoints take standard JSON Schema, and their strict mode
 * wants every property listed as required and no extra properties.
 */
function toJsonSchema(schema: any): any {
  const type = String(schema.type).toLowerCase();
  const out: any = { type: schema.nullable ? [type, 'null'] : type };
  if (schema.enum) out.enum = [...schema.enum];
  if (schema.items) out.items = toJsonSchema(schema.items);
  if (schema.properties) {
    out.properties = {};
    for (const [key, value] of Object.entries(schema.properties)) out.properties[key] = toJsonSchema(value);
    out.required = Object.keys(schema.properties);
    out.additionalProperties = false;
  }
  return out;
}

export const IDENTIFY_JSON_SCHEMA = toJsonSchema(IDENTIFY_SCHEMA);
export const RESEARCH_JSON_SCHEMA = toJsonSchema(RESEARCH_SCHEMA);

/** The user message of the note-taking request. */
export function buildResearchNotesPrompt(
  item: Pick<Item, 'name' | 'brand' | 'model' | 'category' | 'visibleText' | 'hint'>,
  opts: { language: OutputLanguage; currency: string },
): string {
  return `Look this equipment up on the web and write your notes.

${describeIdentity(item)}

Write the notes in ${languageName(opts.language)}. Look for a price in ${opts.currency} first.`;
}

/** The user message of the request that turns notes into a record. */
export function buildResearchFromNotesPrompt(
  item: Pick<Item, 'name' | 'brand' | 'model' | 'category' | 'visibleText' | 'hint'>,
  notes: string,
  openedUrls: string[],
  opts: { language: OutputLanguage; currency: string },
): string {
  const opened = openedUrls.length > 0 ? `\nPages that were opened during the research:\n${openedUrls.slice(0, 10).join('\n')}\n` : '';
  return `Complete the record of this equipment from the research notes below.

${describeIdentity(item)}

Research notes:
"""
${notes.slice(0, 12000)}
"""
${opened}
Write "description" and "tags" in ${languageName(opts.language)}. Prices in ${opts.currency}.
JSON keys: "description", "tags", "documentationUrl", "productUrl", "priceAmount", "priceCurrency", "priceSourceUrl", "imageUrl", "match".`;
}
