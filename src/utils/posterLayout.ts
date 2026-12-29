// Interlocking Typographic Poster Layout Engine (Clean Archetype Edition)
// - ZERO random vertical jitter (strict shared baseline alignment on every row)
// - Safe outer margins + strict 92% inner safe-fit width and max scaleX <= 1.12
// - Position Randomness (0..100%) deterministically selects clean poster archetypes per line:
//     1. Left Anchor + Right Sub-Stack
//     2. Right Anchor + Left Sub-Stack
//     3. Staircase Left-to-Right (left -> center -> right)
//     4. Staircase Right-to-Left (right -> center -> left)
//     5. Full-Width Edge Flush

export type PosterArchetype =
  | 'centered'
  | 'anchor-left'
  | 'anchor-right'
  | 'stair-ltr'
  | 'stair-rtl'
  | 'edge-flush';

export interface PosterWordItem {
  index: number; // original word index in the lyric line
  text: string;
  ratio: number; // measured rendered width at REF_FONT_SIZE / REF_FONT_SIZE
  fontSize: number; // final fitted pixel font size
  scaleX: number; // capped safe horizontal factor (0.86..1.12)
}

export interface PosterRowSimple {
  kind: 'row';
  key: string;
  items: PosterWordItem[];
  height: number;
  offsetX: number; // deterministic horizontal shift (px) applied via GPU translate3d(X, 0, 0)
  edgeFlush: boolean; // true only on Full-Width Edge Flush archetype
}

export interface PosterRowCluster {
  kind: 'cluster';
  key: string;
  anchorSide: 'left' | 'right';
  anchor: PosterWordItem;
  topMini: PosterWordItem[];
  bottomMini: PosterWordItem[];
  anchorWidthPct: number;
  clusterWidthPct: number;
  height: number;
  offsetX: number;
}

export type PosterRow = PosterRowSimple | PosterRowCluster;

const CONNECTOR_WORDS = new Set([
  'I', 'A', 'AN', 'OR', 'AND', 'OF', 'TO', 'IN', 'ON', 'AT', 'BY', 'MY', 'NO',
  'SO', 'IF', 'IS', 'IT', 'UP', 'US', 'WE', 'ME', 'HE', 'BE', 'DO', 'GO', 'AS',
  'ARE', 'YOU', 'THE', 'FOR', 'NOT', 'BUT', 'ALL', 'CAN', 'NOW', 'OUR', 'OUT',
  'WHO', 'TOO', 'YET', 'HOW', 'WHY', 'HIS', 'HER', 'ITS', 'WAS', 'HAS', 'HAD',
  'SHE', 'HIM', 'GOT', 'LET', 'SAY', 'SEE', 'WAY', 'DAY', 'ONE', 'TWO', 'NEW',
  'CAUSE', 'CUZ', 'COS', 'YOUR', 'FEAR', 'WITH', 'FROM', 'THAT', 'THIS', 'WHAT',
  'WHEN', 'INTO', 'OVER', 'BACK', 'DOWN', 'JUST', 'LIKE', 'WILL', 'HAVE', 'BEEN',
  'WERE', 'THEY', 'THEM', 'THEN', 'THAN', 'SOME', 'MORE', 'ONLY', 'EVEN', 'MUCH',
]);

// Comfortable tight poster leading that keeps descenders/parentheses legible without chopping
export const POSTER_LINE_HEIGHT = 0.86;

// Vertical padding reserved per row (matches slot + glyph paddingBlock in LyricStage so blocks never clip vertically)
export const POSTER_VERTICAL_PAD_EM = 0.16;
const EFFECTIVE_ROW_HEIGHT_EM = POSTER_LINE_HEIGHT + POSTER_VERTICAL_PAD_EM;

// Breathing padding reserved per glyph token (matches 0.08em inline padding on each side in LyricStage)
const TOKEN_PAD_EM = 0.16;

// Hard caps so no glyph is ever forced off-edge or distorted
const MAX_SAFE_WIDTH_FRACTION = 0.92;
const MAX_SAFE_SCALEX = 1.12;
const MIN_SAFE_SCALEX = 0.86;

// Connectors preferred right AFTER a Portrait Smart-Split break
const SMART_SPLIT_CONNECTORS = new Set([
  'AND', 'BUT', 'OR', 'CAUSE', 'CUZ', 'COS', 'WHEN', 'IF', 'THAT',
]);

/**
 * Returns true when a lyric line should auto-split into two balanced slides in Portrait mode.
 * Requires at least 4 words so neither slide ever has a single orphan word (min 2 words per slide).
 */
export function shouldPortraitSmartSplit(
  words: string[],
  fullText: string,
  isPortrait: boolean,
): boolean {
  if (!isPortrait) return false;
  if (words.length < 4) return false;
  return words.length >= 7 || fullText.length >= 36;
}

/**
 * Finds the best balanced split index `k` (Slide A = [0..k-1], Slide B = [k..n-1]).
 * Constrained to ~35%..65% of words with a hard minimum of 2 words per slide.
 */
export function findPortraitSmartSplitIndex(words: string[]): number {
  const n = words.length;
  if (n < 4) return Math.floor(n / 2);

  let minK = Math.max(2, Math.ceil(n * 0.35));
  let maxK = Math.min(n - 2, Math.floor(n * 0.65));
  if (minK > maxK) {
    minK = 2;
    maxK = n - 2;
  }

  const charLengths = words.map((w) => w.length);
  const totalChars = charLengths.reduce((sum, len) => sum + len, 0) + Math.max(0, n - 1);

  let bestK = Math.round(n / 2);
  let bestScore = Number.NEGATIVE_INFINITY;

  let runningCharsA = 0;
  for (let i = 0; i < minK; i++) {
    runningCharsA += charLengths[i] + (i > 0 ? 1 : 0);
  }

  for (let k = minK; k <= maxK; k++) {
    const prevWord = words[k - 1] || '';
    const nextWord = words[k] || '';
    const cleanNext = nextWord
      .replace(/^[^A-Za-z0-9]+/, '')
      .replace(/[^A-Za-z0-9]+$/, '')
      .toUpperCase();

    const charsA = runningCharsA;
    const charsB = Math.max(1, totalChars - charsA - 1);
    const charDiffRatio = Math.abs(charsA - charsB) / Math.max(1, totalChars);

    // Base balance score: closer to 0 char difference = closer to 0 penalty
    let score = -charDiffRatio * 10;

    // Strong bonus for breaking right after punctuation (, ; — – ))
    if (/[,;—–)]$/.test(prevWord)) {
      score += 4.2;
    }

    // Strong bonus for breaking right before an opening parenthesis
    if (/^\(/.test(nextWord)) {
      score += 3.8;
    }

    // Medium-strong bonus for breaking right before a natural connector word
    if (SMART_SPLIT_CONNECTORS.has(cleanNext)) {
      score += 2.6;
    }

    if (score > bestScore) {
      bestScore = score;
      bestK = k;
    }

    runningCharsA += charLengths[k] + 1;
  }

  return bestK;
}

/**
 * Computes the timestamp where Slide A swaps cleanly to Slide B.
 * Uses Slide B's first word timestamp when word-synced, else divides duration proportionally by char count.
 */
export function computePortraitSplitTime(
  words: Array<{text: string; time: number}>,
  splitIdx: number,
  lineStart: number,
  lineEnd: number,
  hasWordSync: boolean,
): number {
  const safeIdx = Math.max(1, Math.min(words.length - 1, splitIdx));
  if (hasWordSync) {
    const bStart = words[safeIdx]?.time;
    const aStart = words[0]?.time ?? lineStart;
    if (Number.isFinite(bStart) && bStart > aStart + 0.05 && (lineEnd <= aStart || bStart < lineEnd)) {
      return bStart;
    }
  }

  const charsA = words
    .slice(0, safeIdx)
    .reduce((sum, w) => sum + w.text.length, 0) + Math.max(0, safeIdx - 1);
  const charsB = words
    .slice(safeIdx)
    .reduce((sum, w) => sum + w.text.length, 0) + Math.max(0, words.length - safeIdx - 1);
  const total = Math.max(1, charsA + charsB);
  const dur = Math.max(0.2, lineEnd - lineStart);
  return lineStart + dur * (charsA / total);
}

/** Fast deterministic hash returning 0..1 from an integer seed */
function hashLineSeed(seed: number): number {
  let x = (Math.imul(seed + 11, 2654435761) ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function isShortOrConnector(text: string): boolean {
  const clean = text.replace(/[^A-Za-z0-9\u3040-\u9fff\uac00-\ud7af]/g, '').toUpperCase();
  if (!clean) return true;
  if (clean.length <= 3) return true;
  return CONNECTOR_WORDS.has(clean);
}

/** Deterministic poster archetype picker driven by lineSeed + Position Randomness (0..100) */
export function pickPosterArchetype(
  lineSeed: number,
  wordCount: number,
  positionRandomness: number,
): PosterArchetype {
  const rand = Math.max(0, Math.min(100, positionRandomness));
  if (rand <= 0) return 'centered';

  const r = hashLineSeed(lineSeed);
  const canCluster = wordCount >= 3;

  const fullPalette: PosterArchetype[] = canCluster
    ? ['anchor-left', 'anchor-right', 'stair-ltr', 'stair-rtl', 'edge-flush']
    : ['stair-ltr', 'stair-rtl', 'edge-flush'];

  // Low randomness keeps most lines centered with occasional clean structural variation
  if (rand < 30) {
    const chanceOfArchetype = rand / 30; // 0..1
    if (r > chanceOfArchetype) return 'centered';
    const subIdx = Math.abs(lineSeed) % fullPalette.length;
    return fullPalette[subIdx];
  }

  // Mid randomness mixes centered with clean archetypes
  if (rand < 60) {
    const midPalette: PosterArchetype[] = canCluster
      ? ['centered', 'anchor-left', 'stair-ltr', 'edge-flush', 'anchor-right', 'stair-rtl']
      : ['centered', 'stair-ltr', 'edge-flush', 'stair-rtl'];
    return midPalette[Math.abs(lineSeed * 3 + Math.floor(r * 5)) % midPalette.length];
  }

  // High randomness cycles cleanly through all 5 distinct poster archetypes per line
  const idx = Math.abs(lineSeed + Math.floor(r * fullPalette.length)) % fullPalette.length;
  return fullPalette[idx];
}

interface RawToken {
  index: number;
  text: string;
  ratio: number;
}

function computeSimpleRow(
  tokens: RawToken[],
  availW: number,
  colGap: number,
  rowKey: string,
  safeFitNoClip: boolean,
  maxSingleRowCapPx: number,
  edgeFlush: boolean,
): PosterRowSimple & {renderedWidth: number} {
  const totalGap = colGap * Math.max(0, tokens.length - 1);
  const widthFraction = safeFitNoClip ? MAX_SAFE_WIDTH_FRACTION : 0.95;
  const netW = Math.max(60, availW * widthFraction - totalGap);

  const padPerToken = safeFitNoClip ? TOKEN_PAD_EM : 0.08;
  const sumRatio = Math.max(0.45, tokens.reduce((s, t) => s + t.ratio + padPerToken, 0));

  const fs = Math.max(12, Math.min(netW / sumRatio, maxSingleRowCapPx));
  const rawWidth = fs * sumRatio + totalGap;

  // On Full-Width Edge Flush, gently expand single-word or narrow rows safely up to max scaleX 1.12
  let appliedScaleX = 1;
  if (edgeFlush && rawWidth < availW * widthFraction && tokens.length === 1) {
    const wanted = (availW * widthFraction) / Math.max(1, rawWidth);
    appliedScaleX = Math.max(MIN_SAFE_SCALEX, Math.min(MAX_SAFE_SCALEX, wanted));
  }

  const items: PosterWordItem[] = tokens.map((t) => ({
    ...t,
    fontSize: fs,
    scaleX: Number(appliedScaleX.toFixed(3)),
  }));

  const finalWidth = Math.min(availW * widthFraction, rawWidth * appliedScaleX);
  return {
    kind: 'row',
    key: rowKey,
    items,
    height: fs * EFFECTIVE_ROW_HEIGHT_EM,
    offsetX: 0,
    edgeFlush: edgeFlush && tokens.length >= 2,
    renderedWidth: finalWidth,
  };
}

function computeClusterRow(
  anchor: RawToken,
  topMini: RawToken[],
  bottomMini: RawToken[],
  anchorSide: 'left' | 'right',
  availW: number,
  colGap: number,
  innerRowGap: number,
  rowKey: string,
  safeFitNoClip: boolean,
): PosterRowCluster & {renderedWidth: number} {
  const padPerToken = safeFitNoClip ? TOKEN_PAD_EM : 0.08;
  const widthFraction = safeFitNoClip ? MAX_SAFE_WIDTH_FRACTION : 0.95;
  const netW = Math.max(80, availW * widthFraction - colGap);
  const topGap = colGap * Math.max(0, topMini.length - 1);
  const botGap = colGap * Math.max(0, bottomMini.length - 1);

  const topRatio = Math.max(0.45, topMini.reduce((s, t) => s + t.ratio + padPerToken, 0));
  const botRatio = Math.max(0.45, bottomMini.reduce((s, t) => s + t.ratio + padPerToken, 0));
  const anchorRatio = Math.max(0.45, anchor.ratio + padPerToken);

  const A = 1 / anchorRatio;
  const K = 1 / topRatio + 1 / botRatio;
  const extraOffset =
    topGap / topRatio + botGap / botRatio - innerRowGap / EFFECTIVE_ROW_HEIGHT_EM;

  let wCluster = (netW * A + extraOffset) / (A + K);
  wCluster = Math.max(netW * 0.34, Math.min(netW * 0.54, wCluster));
  const wAnchor = netW - wCluster;

  const topFs = Math.max(12, (wCluster - topGap) / topRatio);
  const botFs = Math.max(12, (wCluster - botGap) / botRatio);
  const anchorFs = Math.max(16, wAnchor / anchorRatio);

  const clusterH = (topFs + botFs) * EFFECTIVE_ROW_HEIGHT_EM + innerRowGap;
  const anchorH = anchorFs * EFFECTIVE_ROW_HEIGHT_EM;

  // Use the smaller shared height so neither column overflows horizontally or leaves a crooked top/bottom
  const targetH = Math.min(clusterH, anchorH);
  const safeAnchorFs = Math.min(anchorFs, targetH / EFFECTIVE_ROW_HEIGHT_EM);
  const clusterScale = clusterH > targetH && clusterH > 0 ? targetH / clusterH : 1;

  return {
    kind: 'cluster',
    key: rowKey,
    anchorSide,
    anchor: {...anchor, fontSize: Math.max(14, safeAnchorFs), scaleX: 1},
    topMini: topMini.map((t) => ({
      ...t,
      fontSize: Math.max(10, topFs * clusterScale),
      scaleX: 1,
    })),
    bottomMini: bottomMini.map((t) => ({
      ...t,
      fontSize: Math.max(10, botFs * clusterScale),
      scaleX: 1,
    })),
    anchorWidthPct: (wAnchor / netW) * 100,
    clusterWidthPct: (wCluster / netW) * 100,
    height: targetH,
    offsetX: 0,
    renderedWidth: wAnchor + wCluster + colGap,
  };
}

/**
 * Picks the single strongest anchor word inside a slice (longest/widest word).
 */
function pickAnchorIndex(slice: RawToken[]): number {
  let best = 0;
  let bestScore = -1;
  for (let i = 0; i < slice.length; i++) {
    const score = slice[i].ratio + (isShortOrConnector(slice[i].text) ? 0 : 0.9);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/**
 * Packs a lyric line into a crisp, zero-jitter poster layout using clean structural archetypes.
 */
export function buildInterlockingPoster(
  words: string[],
  ratios: number[],
  availW: number,
  availH: number,
  lineSeed: number,
  safeFitNoClip = true,
  positionRandomness = 35,
  originalIndices?: number[],
): {rows: PosterRow[]; colGap: number; rowGap: number; archetype: PosterArchetype} {
  const n = words.length;
  if (n === 0) return {rows: [], colGap: 0, rowGap: 0, archetype: 'centered'};

  const randFactor = Math.max(0, Math.min(1, positionRandomness / 100));
  const archetype = pickPosterArchetype(lineSeed, n, positionRandomness);

  const tokens: RawToken[] = words.map((text, pos) => ({
    index: originalIndices ? originalIndices[pos] ?? pos : pos,
    text,
    ratio: Math.max(0.38, ratios[pos] || 1),
  }));

  const isLandscape = availW > availH * 1.15;
  const colGap = Math.max(8, Math.min(20, Math.round(availW * 0.018)));
  const rowGap = Math.max(5, Math.min(16, Math.round(availH * 0.014)));
  const innerRowGap = Math.max(3, Math.round(rowGap * 0.7));
  // Stricter vertical cap in Portrait so long blocks never push off the top/bottom edges
  const safeAvailH = availH * (isLandscape ? 0.94 : 0.90);

  const isStaircase = archetype === 'stair-ltr' || archetype === 'stair-rtl';
  const isEdgeFlush = archetype === 'edge-flush';
  const isAnchorArchetype = archetype === 'anchor-left' || archetype === 'anchor-right';

  // Slightly tighter row cap for Staircase so horizontal diagonal travel is clearly visible
  const estimatedRows = Math.max(1, Math.min(6, Math.ceil(n / (isLandscape ? 3.0 : 2.1))));
  const maxSingleRowCapPx = Math.min(
    (safeAvailH / EFFECTIVE_ROW_HEIGHT_EM) *
      (estimatedRows === 1 ? 0.78 : estimatedRows === 2 ? 0.46 : estimatedRows === 3 ? 0.32 : 0.25),
    availW * (isStaircase ? 0.25 : 0.34),
  );

  type BuiltRow = (PosterRowSimple | PosterRowCluster) & {renderedWidth: number};
  const builtRows: BuiltRow[] = [];

  // 1. Anchor + Sub-Stack Archetypes (Left Anchor + Right Sub-Stack OR mirrored Right Anchor + Left Sub-Stack)
  if (isAnchorArchetype && n >= 3) {
    const anchorSide: 'left' | 'right' = archetype === 'anchor-left' ? 'left' : 'right';
    const clusterSize = Math.min(n, n >= 5 ? 5 : 3);
    const slice = tokens.slice(0, clusterSize);
    const aIdx = pickAnchorIndex(slice);
    const anchor = slice[aIdx];
    const others = slice.filter((_, i) => i !== aIdx);

    const splitAt = Math.ceil(others.length / 2);
    const topMini = others.slice(0, splitAt);
    const bottomMini = others.slice(splitAt);

    builtRows.push(
      computeClusterRow(
        anchor,
        topMini,
        bottomMini,
        anchorSide,
        availW,
        colGap,
        innerRowGap,
        `c-${lineSeed}-${anchorSide}`,
        safeFitNoClip,
      ),
    );

    // Remaining words below the anchor cluster sit as clean centered/flush rows
    let cursor = clusterSize;
    while (cursor < n) {
      const rem = n - cursor;
      const take = Math.min(rem, isLandscape ? 4 : 3);
      builtRows.push(
        computeSimpleRow(
          tokens.slice(cursor, cursor + take),
          availW,
          colGap,
          `r-${lineSeed}-${cursor}`,
          safeFitNoClip,
          maxSingleRowCapPx,
          false,
        ),
      );
      cursor += take;
    }
  } else {
    // 2. Centered, Staircase (LTR / RTL), or Full-Width Edge Flush row packing
    let cursor = 0;
    const maxPerRow = isStaircase ? (isLandscape ? 3 : 2) : isLandscape ? 4 : 3;
    const ratioBudget = isStaircase ? (isLandscape ? 5.6 : 4.1) : isLandscape ? 7.6 : 5.2;

    while (cursor < n) {
      const rem = n - cursor;
      let take = Math.min(rem, maxPerRow);

      while (take > 1) {
        const slice = tokens.slice(cursor, cursor + take);
        const sumR = slice.reduce((s, t) => s + t.ratio + (safeFitNoClip ? TOKEN_PAD_EM : 0.08), 0);
        if (sumR <= ratioBudget) break;
        take--;
      }

      if (
        !isStaircase &&
        rem - take === 1 &&
        isShortOrConnector(tokens[cursor + take].text) &&
        take < 4
      ) {
        take += 1;
      }

      builtRows.push(
        computeSimpleRow(
          tokens.slice(cursor, cursor + take),
          availW,
          colGap,
          `r-${lineSeed}-${cursor}`,
          safeFitNoClip,
          maxSingleRowCapPx,
          isEdgeFlush,
        ),
      );
      cursor += take;
    }
  }

  // Uniform vertical scale-down pass if stacked rows exceed safe viewport height
  const totalHeight =
    builtRows.reduce((sum, r) => sum + r.height, 0) + rowGap * Math.max(0, builtRows.length - 1);
  let finalColGap = colGap;
  let finalRowGap = rowGap;

  if (totalHeight > safeAvailH && totalHeight > 0) {
    const scale = safeAvailH / totalHeight;
    for (const r of builtRows) {
      if (r.kind === 'row') {
        r.items.forEach((it) => {
          it.fontSize = Math.max(11, it.fontSize * scale);
        });
      } else {
        r.anchor.fontSize = Math.max(12, r.anchor.fontSize * scale);
        r.topMini.forEach((it) => {
          it.fontSize = Math.max(9.5, it.fontSize * scale);
        });
        r.bottomMini.forEach((it) => {
          it.fontSize = Math.max(9.5, it.fontSize * scale);
        });
      }
      r.renderedWidth *= scale;
      r.height *= scale;
    }
    finalColGap = Math.max(3, Math.round(colGap * scale));
    finalRowGap = Math.max(2, Math.round(rowGap * scale));
  }

  // Clean horizontal staircase alignment: left -> center -> right (or mirrored right -> center -> left)
  // Computed strictly inside remaining horizontal slack so NOTHING ever escapes safe canvas margins
  if (isStaircase && builtRows.length > 0) {
    const stepStrength = Math.max(0.35, Math.min(1, 0.35 + randFactor * 0.65));
    const count = builtRows.length;
    builtRows.forEach((row, idx) => {
      const progress = count === 1 ? (archetype === 'stair-ltr' ? -0.5 : 0.5) : idx / (count - 1) - 0.5;
      // progress goes -0.5 -> 0 -> +0.5 for LTR; invert for RTL
      const dir = archetype === 'stair-ltr' ? progress * 2 : -progress * 2; // -1 .. +1
      const maxSlack = Math.max(0, (availW * 0.94 - row.renderedWidth) * 0.5);
      row.offsetX = Number((dir * maxSlack * stepStrength).toFixed(2));
    });
  }

  const rows: PosterRow[] = builtRows.map(({renderedWidth: _omit, ...rest}) => rest);
  return {rows, colGap: finalColGap, rowGap: finalRowGap, archetype};
}
