import { Item, itemLabel } from '../types';

/** File exports, for a backup or for a spreadsheet. */

const CSV_COLUMNS: [string, (item: Item) => string | number | null][] = [
  ['Name', (i) => itemLabel(i)],
  ['Brand', (i) => i.brand],
  ['Model', (i) => i.model],
  ['Category', (i) => i.category],
  ['Quantity', (i) => i.quantity],
  ['Tags', (i) => i.tags.join(', ')],
  ['Description', (i) => i.description],
  ['Documentation', (i) => i.documentationUrl],
  ['Product page', (i) => i.productUrl],
  ['Unit price', (i) => i.priceAmount],
  ['Currency', (i) => (i.priceAmount !== null ? i.priceCurrency : '')],
  ['Price source', (i) => i.priceSourceUrl],
  ['Price date', (i) => i.priceDate],
  ['Location', (i) => i.location],
  ['Condition', (i) => i.condition],
  ['Serial', (i) => i.serial],
  ['Notes', (i) => [i.notes, i.quantityNote].filter(Boolean).join(' / ')],
  ['Confidence', (i) => i.confidence ?? ''],
  ['Product picture', (i) => i.imageUrl],
  ['Added', (i) => i.createdAt],
];

function csvCell(value: string | number | null): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  // A cell starting with one of these is run as a formula by spreadsheets.
  if (/^[=+\-@\t\r]/.test(s) && typeof value !== 'number') s = `'${s}`;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(items: Item[]): string {
  const rows = [CSV_COLUMNS.map(([name]) => csvCell(name)).join(',')];
  for (const item of items) rows.push(CSV_COLUMNS.map(([, read]) => csvCell(read(item))).join(','));
  // The BOM makes Excel read the file as UTF-8.
  return `﻿${rows.join('\r\n')}\r\n`;
}

/**
 * A full backup. `withPhotos: false` drops the analysis photos and keeps only
 * the small thumbnails, which makes the file far smaller.
 */
export function toJson(items: Item[], withPhotos: boolean): string {
  const data = withPhotos ? items : items.map((item) => ({ ...item, photos: [] }));
  return JSON.stringify({ app: 'ainventory', version: 1, exportedAt: new Date().toISOString(), items: data }, null, 2);
}

/** Reads a backup made by `toJson`. Returns only entries that look like items. */
export function fromJson(text: string): Item[] {
  const parsed = JSON.parse(text);
  const list = Array.isArray(parsed) ? parsed : parsed?.items;
  if (!Array.isArray(list)) throw new Error('This file is not an AInventory backup.');
  return list.filter((entry: any) => entry && typeof entry.id === 'string' && typeof entry.createdAt === 'string');
}

export function downloadFile(filename: string, content: string, mimeType: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportFilename(extension: string): string {
  return `ainventory-${new Date().toISOString().slice(0, 10)}.${extension}`;
}
