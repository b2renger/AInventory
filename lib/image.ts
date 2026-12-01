/**
 * Photo handling, all in the browser.
 *
 * A phone photo is several megabytes. Nothing downstream needs that:
 *  - Gemini reads labels fine at around 1280 px on the long side;
 *  - the copy kept in the inventory and sent to Notion only has to be
 *    recognisable, so it is a few kilobytes.
 * Each photo is therefore drawn onto a canvas twice and kept as two JPEG
 * data URLs (base64). Base64 is what the Gemini API takes for inline images
 * and what IndexedDB and a JSON export can hold without extra files.
 *
 * Notion is the one place base64 cannot go: its file objects are either an
 * HTTPS link or an upload. See services/notion.ts.
 */

export interface PreparedPhoto {
  /** For the model. */
  analysis: string;
  /** For lists and Notion. */
  thumb: string;
}

export interface ImageSizes {
  analysisMaxSide: number;
  thumbMaxSide: number;
}

export const DEFAULT_IMAGE_SIZES: ImageSizes = { analysisMaxSide: 1280, thumbMaxSide: 320 };

type Drawable = ImageBitmap | HTMLImageElement;

function loadWithImageElement(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('This file could not be read as an image.'));
    };
    img.src = url;
  });
}

async function decode(file: Blob): Promise<Drawable> {
  if (typeof createImageBitmap === 'function') {
    try {
      // 'from-image' applies the EXIF rotation, so portrait shots stay upright.
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      /* fall through: some formats only decode through an <img> */
    }
  }
  return loadWithImageElement(file);
}

/** Target size that fits `maxSide` without ever enlarging. */
export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxSide || longest === 0) return { width, height };
  const scale = maxSide / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function draw(source: Drawable, maxSide: number, quality: number): string {
  const size = fitWithin(source.width, source.height, maxSide);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot resize images.');
  // JPEG has no transparency: without this, transparent PNG areas turn black.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, size.width, size.height);
  return canvas.toDataURL('image/jpeg', quality);
}

/** Resizes one photo into its analysis copy and its thumbnail. */
export async function preparePhoto(file: Blob, sizes: ImageSizes = DEFAULT_IMAGE_SIZES): Promise<PreparedPhoto> {
  const source = await decode(file);
  try {
    return {
      analysis: draw(source, sizes.analysisMaxSide, 0.8),
      thumb: draw(source, sizes.thumbMaxSide, 0.6),
    };
  } finally {
    if ('close' in source) source.close();
  }
}

/** Splits "data:image/jpeg;base64,AAAA" into its MIME type and base64 payload. */
export function splitDataUrl(dataUrl: string): { mimeType: string; base64: string } {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) throw new Error('Not a base64 data URL.');
  return { mimeType: match[1], base64: match[2] };
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const { mimeType, base64 } = splitDataUrl(dataUrl);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

/** Approximate decoded size of a data URL, for display. */
export function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  return Math.floor(((dataUrl.length - comma - 1) * 3) / 4);
}

/**
 * Checks that a picture URL really serves an image, by letting the browser
 * load it. Works across origins because an <img> needs no CORS permission.
 * A URL invented by the model, or one that blocks hot-linking, fails here.
 */
export function imageUrlLoads(url: string, timeoutMs = 8000): Promise<boolean> {
  return new Promise((resolve) => {
    if (!/^https:\/\//i.test(url)) return resolve(false);
    const img = new Image();
    const timer = setTimeout(() => {
      img.src = '';
      resolve(false);
    }, timeoutMs);
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      clearTimeout(timer);
      resolve(img.naturalWidth > 32 && img.naturalHeight > 32);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(false);
    };
    img.src = url;
  });
}

/** What is printed on the test label. */
export const TEST_LABEL = 'AINV-42';

/**
 * A small picture of a printed label, drawn in the browser. Settings sends it
 * to the chosen model to check that the model really reads images: a model
 * without vision cannot return the code written on it.
 */
export function makeTestPhoto(): string {
  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 240;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot draw the test picture.');
  ctx.fillStyle = '#f4f4f4';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#171717';
  ctx.lineWidth = 4;
  ctx.fillRect(40, 40, 400, 160);
  ctx.strokeRect(40, 40, 400, 160);
  ctx.fillStyle = '#171717';
  ctx.textAlign = 'center';
  ctx.font = 'bold 22px sans-serif';
  ctx.fillText('MODEL', 240, 84);
  ctx.font = 'bold 64px monospace';
  ctx.fillText(TEST_LABEL, 240, 160);
  return canvas.toDataURL('image/jpeg', 0.85);
}
