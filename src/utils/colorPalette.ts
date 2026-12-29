// Offscreen canvas color sampling & dominant palette extraction utilities.
// Designed for 60fps Android touch sampling with CORS-safe fallbacks.

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const toHex = (n: number) => clamp(n).toString(16).padStart(2, '0').toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function isLightColor(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return false;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.58;
}

export function loadImageForCanvas(src: string): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    // Request CORS access only for remote http(s) URLs so canvas getImageData works when allowed
    if (/^https?:\/\//i.test(src)) {
      img.crossOrigin = 'anonymous';
    }
    let settled = false;
    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

interface ColorBucket {
  rSum: number;
  gSum: number;
  bSum: number;
  count: number;
  weight: number;
}

function colorDistSq(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  // Red-mean weighted perceptual approximation
  return 0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db;
}

/**
 * Extracts 5–6 dominant, visually distinct hex colors from an image URL using an offscreen canvas.
 * Returns an empty array if the image cannot be read (e.g., CORS-blocked remote artwork).
 */
export async function extractDominantPalette(
  imageSrc: string,
  maxColors = 6,
): Promise<string[]> {
  const img = await loadImageForCanvas(imageSrc);
  if (!img) return [];

  const sampleSize = 64;
  const canvas = document.createElement('canvas');
  canvas.width = sampleSize;
  canvas.height = sampleSize;
  const ctx = canvas.getContext('2d', {willReadFrequently: true});
  if (!ctx) return [];

  try {
    const natW = img.naturalWidth || sampleSize;
    const natH = img.naturalHeight || sampleSize;
    const side = Math.min(natW, natH);
    const sx = Math.floor((natW - side) / 2);
    const sy = Math.floor((natH - side) / 2);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, sampleSize, sampleSize);

    const {data} = ctx.getImageData(0, 0, sampleSize, sampleSize);
    const buckets = new Map<number, ColorBucket>();

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 180) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      // Quantize into 16-level bins per channel (4096 possible keys)
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
      // Slightly boost chromatic colors so accents survive alongside dominant dark/light backgrounds
      const pixelWeight = 1 + sat * 0.45;

      const existing = buckets.get(key);
      if (existing) {
        existing.rSum += r;
        existing.gSum += g;
        existing.bSum += b;
        existing.count += 1;
        existing.weight += pixelWeight;
      } else {
        buckets.set(key, {rSum: r, gSum: g, bSum: b, count: 1, weight: pixelWeight});
      }
    }

    if (buckets.size === 0) return [];

    const candidates = Array.from(buckets.values())
      .map((b) => ({
        r: Math.round(b.rSum / b.count),
        g: Math.round(b.gSum / b.count),
        b: Math.round(b.bSum / b.count),
        weight: b.weight,
      }))
      .sort((a, b) => b.weight - a.weight);

    const chosen: Array<{r: number; g: number; b: number}> = [];

    // First pass: ensure clear visual separation between swatches
    const strictThresholdSq = 46 * 46;
    for (const c of candidates) {
      if (chosen.length >= maxColors) break;
      const tooClose = chosen.some(
        (k) => colorDistSq(c.r, c.g, c.b, k.r, k.g, k.b) < strictThresholdSq,
      );
      if (!tooClose) chosen.push({r: c.r, g: c.g, b: c.b});
    }

    // Second pass for minimal / monochromatic artwork so we still offer 5-6 shades
    if (chosen.length < Math.min(5, maxColors)) {
      const relaxedThresholdSq = 20 * 20;
      for (const c of candidates) {
        if (chosen.length >= maxColors) break;
        const tooClose = chosen.some(
          (k) => colorDistSq(c.r, c.g, c.b, k.r, k.g, k.b) < relaxedThresholdSq,
        );
        if (!tooClose) chosen.push({r: c.r, g: c.g, b: c.b});
      }
    }

    // Deduplicate identical rounded hex strings while preserving dominance order
    const seen = new Set<string>();
    const result: string[] = [];
    for (const c of chosen) {
      const hex = rgbToHex(c.r, c.g, c.b);
      if (!seen.has(hex)) {
        seen.add(hex);
        result.push(hex);
      }
    }
    return result;
  } catch {
    // Tainted canvas (CORS blocked)
    return [];
  }
}
