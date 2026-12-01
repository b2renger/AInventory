import { dataUrlToBlob } from '../lib/image';
import { proxyFetch } from '../lib/proxyFetch';
import { sleep } from '../lib/timers';
import { CATEGORIES, CONDITIONS, Item, NotionDatabase, itemLabel } from '../types';

/**
 * Notion sync, ported from the bookmark manager's services/notionService.ts.
 *
 * Calls go straight from the browser to api.notion.com, as in the bookmark
 * manager: Notion's API answers cross-origin requests. A proxy can still be
 * set in Settings as a fallback (a network that blocks Notion, or a browser
 * that refuses the direct call); it is not needed otherwise.
 *
 * Photos: a Notion file is either a public HTTPS link or an upload. A base64
 * string cannot be stored as an image, so the small thumbnail is sent through
 * the File Upload API (create, send, attach) and attached to the row's
 * "Photo" column. A product picture found online is added next to it as a link.
 */

const NOTION_API_BASE = 'https://api.notion.com/v1';
/** Same version as the bookmark manager, so `database_id` parents keep working. */
const NOTION_VERSION = '2022-06-28';
/** Pause after each call. Notion allows about three requests a second on average. */
const PACE_MS = 350;
const RICH_TEXT_MAX = 2000;

export class NotionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotionError';
  }
}

function unreachableMessage(proxyUrl: string): string {
  return proxyUrl
    ? 'Could not reach Notion through the proxy. Check the proxy URL in Settings, or clear it to call Notion directly.'
    : 'Could not reach Notion from this browser. Check your connection. If it keeps failing, an optional proxy can be set in Settings > Notion.';
}

async function notionRequest(
  endpoint: string,
  init: { method: string; token: string; proxyUrl: string; json?: unknown; form?: FormData },
  maxRetries = 4,
): Promise<any> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${init.token}`,
    'Notion-Version': NOTION_VERSION,
  };
  // For a form the browser sets the type itself, with the multipart boundary.
  if (!init.form) headers['Content-Type'] = 'application/json';

  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await proxyFetch(
        `${NOTION_API_BASE}${endpoint}`,
        { method: init.method, headers, body: init.form ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined) },
        init.proxyUrl,
      );
    } catch {
      throw new NotionError(unreachableMessage(init.proxyUrl));
    }
    const text = await response.text();
    await sleep(PACE_MS);

    if (response.status === 429 && attempt < maxRetries) {
      const retryAfter = Number(response.headers.get('Retry-After'));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * Math.pow(2, attempt));
      continue;
    }

    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) {
      const message = data?.message || data?.error || `HTTP ${response.status}`;
      throw new NotionError(typeof message === 'string' ? message : `HTTP ${response.status}`);
    }
    return data;
  }
}

/** Databases the integration has been given access to. */
export async function listDatabases(token: string, proxyUrl: string): Promise<NotionDatabase[]> {
  const data = await notionRequest('/search', {
    method: 'POST',
    token,
    proxyUrl,
    json: { filter: { value: 'database', property: 'object' }, page_size: 100 },
  });
  return (data?.results ?? []).map((db: any) => ({
    id: db.id,
    title: db.title?.[0]?.plain_text || 'Untitled database',
    url: db.url,
    properties: db.properties ?? {},
  }));
}

// ---------------------------------------------------------------------------
// Table layout
// ---------------------------------------------------------------------------

/** The columns this app writes, besides the table's own title column. */
const COLUMNS: Record<string, { type: string; create: any }> = {
  Brand: { type: 'rich_text', create: { rich_text: {} } },
  Model: { type: 'rich_text', create: { rich_text: {} } },
  Category: { type: 'select', create: { select: { options: CATEGORIES.map((name) => ({ name })) } } },
  Quantity: { type: 'number', create: { number: { format: 'number' } } },
  Tags: { type: 'multi_select', create: { multi_select: {} } },
  Description: { type: 'rich_text', create: { rich_text: {} } },
  Documentation: { type: 'url', create: { url: {} } },
  'Product page': { type: 'url', create: { url: {} } },
  'Unit price': { type: 'number', create: { number: { format: 'number' } } },
  Currency: { type: 'select', create: { select: {} } },
  'Price source': { type: 'url', create: { url: {} } },
  'Price date': { type: 'date', create: { date: {} } },
  Location: { type: 'rich_text', create: { rich_text: {} } },
  Condition: { type: 'select', create: { select: { options: CONDITIONS.filter(Boolean).map((name) => ({ name })) } } },
  Serial: { type: 'rich_text', create: { rich_text: {} } },
  Notes: { type: 'rich_text', create: { rich_text: {} } },
  Confidence: { type: 'select', create: { select: { options: [{ name: 'High', color: 'green' }, { name: 'Medium', color: 'yellow' }, { name: 'Low', color: 'red' }] } } },
  Photo: { type: 'files', create: { files: {} } },
  Added: { type: 'date', create: { date: {} } },
};

interface Layout {
  titleName: string;
  /** Columns that exist with the expected type and can be written. */
  usable: Set<string>;
  /** Columns that exist under our name with another type: left untouched. */
  conflicts: string[];
}

/**
 * Adds the missing columns to the table. A column that already exists under
 * the same name with a different type is never changed: changing a column's
 * type in Notion can discard what it holds.
 */
async function prepareLayout(token: string, proxyUrl: string, database: NotionDatabase): Promise<Layout> {
  const existing = new Map<string, string>();
  let titleName = 'Name';
  for (const [key, prop] of Object.entries(database.properties)) {
    const name = (prop as any)?.name ?? key;
    const type = (prop as any)?.type;
    existing.set(name, type);
    if (type === 'title') titleName = name;
  }

  const toCreate: Record<string, any> = {};
  const usable = new Set<string>();
  const conflicts: string[] = [];
  for (const [name, column] of Object.entries(COLUMNS)) {
    const current = existing.get(name);
    if (!current) toCreate[name] = column.create;
    else if (current === column.type) usable.add(name);
    else conflicts.push(name);
  }

  if (Object.keys(toCreate).length > 0) {
    await notionRequest(`/databases/${database.id}`, { method: 'PATCH', token, proxyUrl, json: { properties: toCreate } });
    for (const name of Object.keys(toCreate)) usable.add(name);
  }
  return { titleName, usable, conflicts };
}

function richText(value: string) {
  const text = value.slice(0, RICH_TEXT_MAX);
  return { rich_text: text ? [{ type: 'text', text: { content: text } }] : [] };
}

function selectName(value: string): string {
  // Notion refuses commas in option names.
  return value.replace(/,/g, ' ').trim().slice(0, 100);
}

function buildProperties(item: Item, layout: Layout, photoFiles: any[] | null): Record<string, any> {
  const p: Record<string, any> = {};
  const set = (name: string, value: any) => {
    if (layout.usable.has(name)) p[name] = value;
  };

  p[layout.titleName] = { title: [{ type: 'text', text: { content: itemLabel(item).slice(0, RICH_TEXT_MAX) } }] };
  set('Brand', richText(item.brand));
  set('Model', richText(item.model));
  set('Category', { select: { name: selectName(item.category) } });
  set('Quantity', { number: item.quantity });
  set('Tags', { multi_select: item.tags.map((t) => ({ name: selectName(t) })).filter((t) => t.name) });
  set('Description', richText(item.description));
  set('Documentation', { url: item.documentationUrl || null });
  set('Product page', { url: item.productUrl || null });
  set('Unit price', { number: item.priceAmount });
  set('Currency', { select: item.priceAmount !== null && item.priceCurrency ? { name: item.priceCurrency } : null });
  set('Price source', { url: item.priceSourceUrl || null });
  set('Price date', { date: item.priceAmount !== null && item.priceDate ? { start: item.priceDate } : null });
  set('Location', richText(item.location));
  set('Condition', { select: item.condition ? { name: item.condition } : null });
  set('Serial', richText(item.serial));
  set('Notes', richText([item.notes, item.quantityNote].filter(Boolean).join('\n')));
  set('Confidence', { select: item.confidence ? { name: item.confidence[0].toUpperCase() + item.confidence.slice(1) } : null });
  set('Added', { date: { start: item.createdAt } });
  if (photoFiles) set('Photo', { files: photoFiles });
  return p;
}

/** Page body: where the information came from, and what still needs checking. */
function buildChildren(item: Item): any[] {
  const children: any[] = [];
  const paragraph = (content: string) => ({
    object: 'block',
    type: 'paragraph',
    paragraph: { rich_text: [{ type: 'text', text: { content: content.slice(0, RICH_TEXT_MAX) } }] },
  });
  const heading = (content: string) => ({
    object: 'block',
    type: 'heading_3',
    heading_3: { rich_text: [{ type: 'text', text: { content } }] },
  });

  if (item.unverifiedUrls.length > 0) {
    children.push(paragraph(`To check: these links were not confirmed by the web search: ${item.unverifiedUrls.join(' , ')}`));
  }
  if (item.visibleText.length > 0) {
    children.push(heading('Text read on the object'));
    children.push(paragraph(item.visibleText.join(' ; ')));
  }
  if (item.sources.length > 0) {
    children.push(heading('Sources'));
    for (const source of item.sources.slice(0, 8)) {
      children.push({
        object: 'block',
        type: 'bulleted_list_item',
        bulleted_list_item: {
          rich_text: [{ type: 'text', text: { content: (source.title || source.uri).slice(0, 200), link: { url: source.uri } } }],
        },
      });
    }
  }
  return children;
}

/** Sends the thumbnail to Notion and returns the upload's id. */
async function uploadThumbnail(token: string, proxyUrl: string, item: Item): Promise<string> {
  const filename = `${item.id.slice(0, 8)}.jpg`;
  const created = await notionRequest('/file_uploads', {
    method: 'POST',
    token,
    proxyUrl,
    json: { filename, content_type: 'image/jpeg' },
  });
  const form = new FormData();
  form.append('file', dataUrlToBlob(item.thumb), filename);
  await notionRequest(`/file_uploads/${created.id}/send`, { method: 'POST', token, proxyUrl, form });
  return created.id;
}

async function findSameModel(token: string, proxyUrl: string, databaseId: string, item: Item): Promise<any | null> {
  const data = await notionRequest(`/databases/${databaseId}/query`, {
    method: 'POST',
    token,
    proxyUrl,
    json: {
      page_size: 1,
      filter: {
        and: [
          { property: 'Model', rich_text: { equals: item.model } },
          { property: 'Brand', rich_text: { equals: item.brand } },
        ],
      },
    },
  });
  return data?.results?.[0] ?? null;
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

export type SyncAction = 'created' | 'updated' | 'merged' | 'failed';

export interface SyncReport {
  created: number;
  updated: number;
  merged: number;
  failed: { label: string; message: string }[];
  /** Things that worked around a problem and that the user should know about. */
  warnings: string[];
}

export async function syncToNotion(opts: {
  token: string;
  proxyUrl: string;
  database: NotionDatabase;
  items: Item[];
  /** Add quantities to an existing row with the same brand and model. */
  merge: boolean;
  onProgress?: (done: number, total: number, message: string) => void;
  /** Called after each item so the caller can save what changed locally. */
  onItemSynced?: (id: string, patch: Partial<Item>) => void;
}): Promise<SyncReport> {
  const { token, proxyUrl, database, items } = opts;
  const report: SyncReport = { created: 0, updated: 0, merged: 0, failed: [], warnings: [] };

  opts.onProgress?.(0, items.length, 'Preparing the table...');
  const layout = await prepareLayout(token, proxyUrl, database);
  if (layout.conflicts.length > 0) {
    report.warnings.push(
      `Not written, because the table already has ${layout.conflicts.length === 1 ? 'a column' : 'columns'} with that name and another type: ${layout.conflicts.join(', ')}.`,
    );
  }
  const canMerge = opts.merge && layout.usable.has('Brand') && layout.usable.has('Model') && layout.usable.has('Quantity');
  let photoWarned = false;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const label = itemLabel(item);
    opts.onProgress?.(i, items.length, `Syncing: ${label}`);
    try {
      const syncedAt = new Date().toISOString();

      // A row with the same brand and model that this item is not linked to yet.
      if (!item.notionPageId && canMerge && item.brand && item.model) {
        const existing = await findSameModel(token, proxyUrl, database.id, item);
        if (existing) {
          const current = Number(existing.properties?.Quantity?.number) || 0;
          const total = current + item.quantity;
          await notionRequest(`/pages/${existing.id}`, {
            method: 'PATCH',
            token,
            proxyUrl,
            json: { properties: { Quantity: { number: total } } },
          });
          // The local item now stands for that row, so it carries its total.
          opts.onItemSynced?.(item.id, { notionPageId: existing.id, notionPhotoDone: true, quantity: total, syncedAt });
          report.merged++;
          continue;
        }
      }

      let photoFiles: any[] | null = null;
      let photoDone = item.notionPhotoDone ?? false;
      if (!photoDone && layout.usable.has('Photo')) {
        photoFiles = [];
        if (item.thumb) {
          try {
            const uploadId = await uploadThumbnail(token, proxyUrl, item);
            photoFiles.push({ type: 'file_upload', file_upload: { id: uploadId }, name: 'photo.jpg' });
            photoDone = true;
          } catch (err: any) {
            if (!photoWarned) {
              report.warnings.push(`Photos could not be uploaded (${err?.message || 'unknown error'}). The rows were written without them.`);
              photoWarned = true;
            }
          }
        }
        if (item.imageUrl) photoFiles.push({ type: 'external', name: 'product picture', external: { url: item.imageUrl } });
        if (photoFiles.length === 0) photoFiles = null;
      }

      const properties = buildProperties(item, layout, photoFiles);

      if (item.notionPageId) {
        await notionRequest(`/pages/${item.notionPageId}`, { method: 'PATCH', token, proxyUrl, json: { properties } });
        opts.onItemSynced?.(item.id, { notionPhotoDone: photoDone, syncedAt });
        report.updated++;
      } else {
        const children = buildChildren(item);
        const page = await notionRequest('/pages', {
          method: 'POST',
          token,
          proxyUrl,
          json: { parent: { database_id: database.id }, properties, children: children.length > 0 ? children : undefined },
        });
        opts.onItemSynced?.(item.id, { notionPageId: page.id, notionPhotoDone: photoDone, syncedAt });
        report.created++;
      }
    } catch (err: any) {
      report.failed.push({ label, message: err?.message || 'Unknown error' });
    }
  }

  opts.onProgress?.(items.length, items.length, 'Done.');
  return report;
}
