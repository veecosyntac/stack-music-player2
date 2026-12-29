// Reliable 512x512 cover art pipeline:
// - Resizes uploaded/embedded covers to max 512x512 WebP/JPEG Blobs for IndexedDB storage
// - Exports 512x512 cover-cropped JPEG Data URLs (`data:image/jpeg;base64,...`) specifically
//   for Android / Samsung Internet MediaSession notifications (which reject cross-process blob: URLs)
// - Generates & caches poster-style 512x512 JPEG fallback Data URLs (never a blank grey box)

const fallbackCache = new Map<string, string>();
const dataUrlCache = new Map<string, string>();

const FALLBACK_PALETTES: Array<[string, string, string]> = [
  ['#0B0C0E', '#F4F1EA', '#E05A47'],
  ['#10131A', '#EBF1F6', '#6BA7E8'],
  ['#191714', '#F4F1EA', '#C48A3A'],
  ['#131E15', '#EEF2ED', '#68A378'],
  ['#141A24', '#EBF1F6', '#9D8CE0'],
];

function hashForPalette(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/**
 * Generates and caches a crisp 512x512 JPEG data URL poster fallback per track ID.
 * Never returns a blank grey box.
 */
export function getFallbackCoverDataUrl(
  trackId: string,
  title: string,
  artist: string,
): string {
  const safeTitle = (title || 'STACK').trim();
  const safeArtist = (artist || 'Unknown Artist').trim();
  const cacheKey = `${trackId}::${safeTitle}::${safeArtist}`;

  const existing = fallbackCache.get(cacheKey);
  if (existing) return existing;

  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const [bg, fg, accent] = FALLBACK_PALETTES[hashForPalette(trackId) % FALLBACK_PALETTES.length];

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = accent;
  ctx.fillRect(48, 48, 96, 12);

  ctx.fillStyle = fg;
  ctx.textBaseline = 'top';
  const words = safeTitle
    .toUpperCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3);
  const displayLines = words.length > 0 ? words : ['STACK'];

  const longest = displayLines.reduce((m, w) => Math.max(m, w.length), 4);
  const fontSize = Math.max(54, Math.min(128, Math.floor(416 / (longest * 0.56))));
  ctx.font = `800 ${fontSize}px "Big Shoulders Display", "Arial Narrow", Impact, sans-serif`;

  let y = 104;
  for (const line of displayLines) {
    ctx.fillText(line.slice(0, 14), 48, y, size - 96);
    y += Math.round(fontSize * 0.88);
  }

  ctx.fillStyle = fg;
  ctx.globalAlpha = 0.2;
  ctx.fillRect(48, size - 96, size - 96, 2);
  ctx.globalAlpha = 0.85;
  ctx.font = '600 28px "Barlow Condensed", Arial, sans-serif';
  ctx.fillText(safeArtist.slice(0, 28), 48, size - 74, size - 96);
  ctx.globalAlpha = 1;

  const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
  fallbackCache.set(cacheKey, dataUrl);
  return dataUrl;
}

/**
 * Draws any image Blob onto a centered 512x512 cover-cropped offscreen canvas
 * and returns a JPEG Data URL (`canvas.toDataURL('image/jpeg', 0.9)`).
 * Used for Android / Samsung Internet MediaSession notifications so thumbnails always render.
 */
export async function blobToMediaSessionJpegDataUrl(
  blob: Blob,
  cacheKey?: string,
  size = 512,
): Promise<string> {
  if (cacheKey) {
    const cached = dataUrlCache.get(cacheKey);
    if (cached) return cached;
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image failed to decode'));
      el.src = objectUrl;
    });

    const natW = img.naturalWidth || size;
    const natH = img.naturalHeight || size;
    const side = Math.min(natW, natH);
    const sx = Math.floor((natW - side) / 2);
    const sy = Math.floor((natH - side) / 2);

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    // Solid dark backing avoids black/transparent artifacts if source PNG has alpha
    ctx.fillStyle = '#0B0C0E';
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    if (cacheKey && dataUrl.startsWith('data:image/jpeg')) {
      dataUrlCache.set(cacheKey, dataUrl);
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function invalidateMediaSessionDataUrlCache(trackId?: string): void {
  if (!trackId) {
    dataUrlCache.clear();
    return;
  }
  const prefix = `${trackId}::`;
  for (const key of Array.from(dataUrlCache.keys())) {
    if (key.startsWith(prefix)) dataUrlCache.delete(key);
  }
}

/**
 * Resizes an uploaded or embedded image Blob to fit inside maxSize x maxSize (default 512x512)
 * encoded as WebP (falling back to JPEG if WebP encoding isn't available).
 */
export async function resizeCoverToBlob(
  source: Blob,
  maxSize = 512,
): Promise<{blob: Blob; mimeType: string}> {
  const objectUrl = URL.createObjectURL(source);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unsupported or corrupted cover image.'));
      el.src = objectUrl;
    });

    const natW = img.naturalWidth || maxSize;
    const natH = img.naturalHeight || maxSize;
    const side = Math.min(natW, natH);
    const sx = Math.floor((natW - side) / 2);
    const sy = Math.floor((natH - side) / 2);
    const targetSide = Math.min(maxSize, side);

    const canvas = document.createElement('canvas');
    canvas.width = targetSide;
    canvas.height = targetSide;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable.');

    ctx.fillStyle = '#0B0C0E';
    ctx.fillRect(0, 0, targetSide, targetSide);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, targetSide, targetSide);

    const encode = (mime: string, q: number) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, q));

    const webp = await encode('image/webp', 0.86);
    if (webp && webp.type === 'image/webp' && webp.size > 0) {
      return {blob: webp, mimeType: 'image/webp'};
    }

    const jpeg = await encode('image/jpeg', 0.9);
    if (jpeg && jpeg.size > 0) {
      return {blob: jpeg, mimeType: 'image/jpeg'};
    }

    throw new Error('Could not encode resized cover image.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function clearCoverVerification(_src?: string): void {
  // Retained as a safe no-op export for callers; Data URLs are invalidated via invalidateMediaSessionDataUrlCache.
}
