// Auto-Match Timing Engines for STACK
// 1. Weighted Flow (instant offline syllable/letter/punctuation weighting)
// 2. Energy Snap (one-shot Web Audio peak/onset scan — zero continuous loops)
// 3. Shared offset helper for global real-time sync shifting

import {LyricLine, LyricWord} from '../types';

const TINY_CONNECTORS = new Set([
  'a', 'an', 'the', 'to', 'of', 'in', 'on', 'at', 'by', 'is', 'it', 'if',
  'or', 'as', 'be', 'do', 'go', 'so', 'no', 'up', 'us', 'we', 'me', 'he',
  'my', 'am', 'and', 'but', 'for', 'nor', 'are', 'was', 'has', 'had', 'its',
  'can', 'may', 'let', 'got', 'you', 'our', 'her', 'his', 'him', 'she', 'who',
]);

function countWordSyllables(word: string): number {
  const cleaned = word.trim();
  if (!cleaned) return 0.5;

  // CJK / Hangul characters map roughly 1 syllable per glyph
  const cjkMatches = cleaned.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g);
  if (cjkMatches && cjkMatches.length > 0) {
    return Math.max(1, cjkMatches.length * 1.05);
  }

  // Strip surrounding punctuation for syllable counting
  const letters = cleaned.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!letters) return 0.4;
  if (letters.length <= 2) return 0.85;

  // English vowel-group heuristic
  let syl = letters
    .replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/i, '')
    .replace(/^y/i, '')
    .match(/[aeiouy]{1,2}/g)?.length ?? 1;

  // Account for digit bursts (e.g. "24", "100")
  if (/\d/.test(letters)) {
    syl = Math.max(syl, Math.min(4, letters.length * 0.8));
  }

  return Math.max(1, syl);
}

function computeWordWeight(word: string): {speakWeight: number; pauseAfter: number} {
  const core = word.toLowerCase().replace(/[^a-z0-9\u3040-\u9fff\uac00-\ud7af']/g, '');
  const syl = countWordSyllables(word);
  const letterBonus = Math.min(0.9, core.length * 0.065);
  let speakWeight = syl + letterBonus;

  // Shorter hold on tiny connectors so rhythmic phrasing breathes naturally
  if (TINY_CONNECTORS.has(core)) {
    speakWeight *= 0.62;
  } else if (core.length >= 8) {
    speakWeight *= 1.08;
  }

  // Subtle trailing pause after punctuation
  let pauseAfter = 0;
  if (/[.!?;…—]+["')\]»]*$/.test(word)) {
    pauseAfter = 1.05;
  } else if (/[,:–\-]+["')\]»]*$/.test(word)) {
    pauseAfter = 0.52;
  } else if (/[)\]]$/.test(word)) {
    pauseAfter = 0.25;
  }

  return {speakWeight: Math.max(0.32, speakWeight), pauseAfter};
}

/**
 * Checks if lines look like un-timed plain lyrics (strictly even default spacing or zero spread)
 */
function shouldRedistributeLinesAcrossTrack(lines: LyricLine[], totalDurationSec: number): boolean {
  if (lines.length <= 1 || totalDurationSec <= 5) return false;
  if (lines.every((l) => l.time === 0)) return true;

  // Detect identical synthetic step size created from plain text fallback
  const diffs: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    diffs.push(lines[i].time - lines[i - 1].time);
  }
  const avg = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  const maxDev = Math.max(...diffs.map((d) => Math.abs(d - avg)));
  const isUniform = maxDev < 0.02 && avg > 0.5;
  return isUniform && !lines.some((l) => l.hasWordSync);
}

/**
 * Weighted Flow (Instant / Offline):
 * Distributes 1-word timings proportionally by syllable/letter weight with
 * slight pauses after punctuation and shorter holds on tiny connectors.
 */
export function weightedFlowAlign(
  lines: LyricLine[],
  totalDurationSec = 0,
): LyricLine[] {
  if (lines.length === 0) return [];

  // Build line-level windows first (redistribute proportionally across song if plain text)
  const workingLines = lines.filter((l) => l.words.length > 0);
  if (workingLines.length === 0) return [];

  const redistributeLines = shouldRedistributeLinesAcrossTrack(workingLines, totalDurationSec);
  const lineWindows: Array<{start: number; end: number}> = [];

  if (redistributeLines) {
    const intro = Math.min(2.5, totalDurationSec * 0.05);
    const outro = Math.min(2.5, totalDurationSec * 0.05);
    const usable = Math.max(workingLines.length * 1.2, totalDurationSec - intro - outro);
    const weights = workingLines.map((l) =>
      l.words.reduce((s, w) => {
        const ww = computeWordWeight(w.text);
        return s + ww.speakWeight + ww.pauseAfter * 0.5;
      }, 0.8),
    );
    const totalW = weights.reduce((a, b) => a + b, 0) || 1;
    let cursor = intro;
    for (let i = 0; i < workingLines.length; i++) {
      const span = (weights[i] / totalW) * usable;
      lineWindows.push({start: cursor, end: cursor + span});
      cursor += span;
    }
  } else {
    for (let i = 0; i < workingLines.length; i++) {
      const start = Math.max(0, workingLines[i].time);
      const nextStart =
        i + 1 < workingLines.length
          ? Math.max(start + 0.35, workingLines[i + 1].time)
          : totalDurationSec > start + 0.4
            ? totalDurationSec
            : Math.max(start + 2.5, workingLines[i].endTime);
      lineWindows.push({start, end: nextStart});
    }
  }

  return workingLines.map((line, li) => {
    const win = lineWindows[li];
    const totalSpan = Math.max(0.35, win.end - win.start);
    // Keep a subtle visual breathing gap at the end of generous lines
    const activeSpan = totalSpan > 1.8 ? totalSpan * 0.92 : totalSpan * 0.96;

    const weights = line.words.map((w) => computeWordWeight(w.text));
    const totalWeight = weights.reduce(
      (sum, w, idx) => sum + w.speakWeight + (idx < weights.length - 1 ? w.pauseAfter : 0),
      0,
    ) || 1;

    let cursor = win.start;
    const nextWords: LyricWord[] = line.words.map((w, wi) => {
      const wt = weights[wi];
      const speakDur = (wt.speakWeight / totalWeight) * activeSpan;
      const pauseDur = wi < weights.length - 1 ? (wt.pauseAfter / totalWeight) * activeSpan : 0;
      const wordStart = Number(cursor.toFixed(3));
      const wordEnd = Number(Math.max(wordStart + 0.06, cursor + speakDur).toFixed(3));
      cursor += speakDur + pauseDur;
      return {
        text: w.text,
        time: wordStart,
        endTime: wordEnd,
      };
    });

    return {
      ...line,
      index: li,
      time: nextWords[0].time,
      endTime: Number(Math.max(nextWords[nextWords.length - 1].endTime, win.end).toFixed(3)),
      words: nextWords,
      hasWordSync: true,
    };
  });
}

export interface AudioOnsetScanResult {
  onsets: number[];
  duration: number;
  activeStart: number;
  activeEnd: number;
}

/**
 * One-shot Web Audio peak/onset detector.
 * Decodes the active audio URL once, scans RMS energy flux on 20ms frames,
 * extracts audible transient timestamps, and releases the AudioContext immediately.
 */
export async function detectAudioOnsets(audioUrl: string): Promise<AudioOnsetScanResult> {
  if (!audioUrl) {
    throw new Error('No playable audio loaded for this track.');
  }

  const res = await fetch(audioUrl);
  if (!res.ok) {
    throw new Error('Could not read audio data for transient scanning.');
  }
  const arrayBuffer = await res.arrayBuffer();

  const AudioCtx = window.AudioContext || (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Web Audio API is unavailable in this browser.');
  }

  const ctx = new AudioCtx();
  try {
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    const sampleRate = audioBuffer.sampleRate;
    const length = audioBuffer.length;
    const numChannels = audioBuffer.numberOfChannels;

    // Mix up to 2 channels into lightweight mono pass without copying full buffer
    const ch0 = audioBuffer.getChannelData(0);
    const ch1 = numChannels > 1 ? audioBuffer.getChannelData(1) : null;

    const hopSize = Math.max(256, Math.round(sampleRate * 0.02)); // 20ms hops
    const frameCount = Math.floor(length / hopSize);
    if (frameCount < 4) {
      return {onsets: [], duration: audioBuffer.duration, activeStart: 0, activeEnd: audioBuffer.duration};
    }

    const rms = new Float32Array(frameCount);
    let maxRms = 0;

    for (let f = 0; f < frameCount; f++) {
      const start = f * hopSize;
      const end = Math.min(length, start + hopSize);
      let sumSq = 0;
      const stride = 2; // Sub-sample by 2x for fast mobile decoding while preserving transients
      let count = 0;
      for (let i = start; i < end; i += stride) {
        const s = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
        sumSq += s * s;
        count++;
      }
      const val = count > 0 ? Math.sqrt(sumSq / count) : 0;
      rms[f] = val;
      if (val > maxRms) maxRms = val;
    }

    // Track overall active audio boundaries (skipping leading/trailing dead silence)
    const silenceThresh = maxRms * 0.05;
    let firstActive = 0;
    let lastActive = frameCount - 1;
    while (firstActive < frameCount - 1 && rms[firstActive] < silenceThresh) firstActive++;
    while (lastActive > firstActive && rms[lastActive] < silenceThresh) lastActive--;

    // Positive energy flux (onset strength)
    const flux = new Float32Array(frameCount);
    for (let f = 1; f < frameCount; f++) {
      const diff = rms[f] - rms[f - 1];
      flux[f] = diff > 0 ? diff : 0;
    }

    // Adaptive local peak picking (~0.5s window around each hop)
    const winHalf = 12;
    const minSepFrames = Math.max(4, Math.round(0.095 / (hopSize / sampleRate))); // >=95ms apart
    const onsets: number[] = [];
    let lastPeakFrame = -minSepFrames;

    for (let f = 2; f < frameCount - 2; f++) {
      const val = flux[f];
      if (val <= 0.008 * maxRms) continue;
      if (val < flux[f - 1] || val < flux[f + 1]) continue;
      if (f - lastPeakFrame < minSepFrames) continue;

      const lo = Math.max(0, f - winHalf);
      const hi = Math.min(frameCount - 1, f + winHalf);
      let sum = 0;
      for (let k = lo; k <= hi; k++) sum += flux[k];
      const localMean = sum / (hi - lo + 1);

      if (val > localMean * 1.65 && rms[f] > silenceThresh) {
        onsets.push(Number(((f * hopSize) / sampleRate).toFixed(3)));
        lastPeakFrame = f;
      }
    }

    return {
      onsets,
      duration: audioBuffer.duration,
      activeStart: Number(((firstActive * hopSize) / sampleRate).toFixed(3)),
      activeEnd: Number(((lastActive * hopSize) / sampleRate).toFixed(3)),
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}

function findNearestOnset(onsets: number[], target: number, maxDist: number, minTime: number): number | null {
  if (onsets.length === 0) return null;
  let lo = 0;
  let hi = onsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (onsets[mid] < target) lo = mid + 1;
    else hi = mid;
  }

  let best: number | null = null;
  let bestScore = Infinity;

  for (let i = Math.max(0, lo - 3); i <= Math.min(onsets.length - 1, lo + 3); i++) {
    const candidate = onsets[i];
    if (candidate < minTime) continue;
    const dist = Math.abs(candidate - target);
    if (dist > maxDist) continue;
    // Slight preference for transients arriving right at or just before target
    const score = candidate <= target ? dist * 0.92 : dist;
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

/**
 * Energy Snap (Web Audio):
 * Starts from Weighted Flow cadence, then snaps line starts (±0.42s) and
 * individual word starts (±0.18s) onto nearby audible peaks/transients.
 */
export function energySnapAlign(
  lines: LyricLine[],
  onsets: number[],
  totalDurationSec = 0,
): {lines: LyricLine[]; snappedLines: number; snappedWords: number} {
  const base = weightedFlowAlign(lines, totalDurationSec);
  if (onsets.length === 0) {
    return {lines: base, snappedLines: 0, snappedWords: 0};
  }

  let snappedLines = 0;
  let snappedWords = 0;
  let prevLineStart = -1;

  const snapped = base.map((line, li) => {
    const nextOrigStart = li + 1 < base.length ? base[li + 1].time : totalDurationSec || line.endTime + 1;
    const lineMinTime = Math.max(0, prevLineStart + 0.25);
    const hitLine = findNearestOnset(onsets, line.time, 0.42, lineMinTime);
    const shift =
      hitLine !== null && hitLine < nextOrigStart - 0.25 ? hitLine - line.time : 0;

    if (hitLine !== null && Math.abs(shift) > 0.015) {
      snappedLines++;
    }

    const lineStart = Math.max(lineMinTime, line.time + shift);
    prevLineStart = lineStart;

    let prevWordStart = lineStart - 0.06;
    const words: LyricWord[] = line.words.map((w, wi) => {
      const shiftedTarget = Math.max(lineStart, w.time + shift);
      if (wi === 0) {
        prevWordStart = lineStart;
        return {
          text: w.text,
          time: Number(lineStart.toFixed(3)),
          endTime: Number(Math.max(lineStart + 0.06, w.endTime + shift).toFixed(3)),
        };
      }

      const maxUpper =
        wi + 1 < line.words.length
          ? Math.max(shiftedTarget + 0.08, line.words[wi + 1].time + shift - 0.05)
          : Math.max(shiftedTarget + 0.2, nextOrigStart - 0.05);

      const hitWord = findNearestOnset(onsets, shiftedTarget, 0.18, prevWordStart + 0.06);
      let finalStart = shiftedTarget;
      if (hitWord !== null && hitWord <= maxUpper) {
        finalStart = hitWord;
        if (Math.abs(hitWord - shiftedTarget) > 0.012) snappedWords++;
      } else {
        finalStart = Math.max(prevWordStart + 0.06, shiftedTarget);
      }

      prevWordStart = finalStart;
      return {
        text: w.text,
        time: Number(finalStart.toFixed(3)),
        endTime: Number(Math.max(finalStart + 0.06, w.endTime + shift).toFixed(3)),
      };
    });

    // Cleanly close each word's endTime against the next word's start
    for (let wi = 0; wi < words.length - 1; wi++) {
      if (words[wi].endTime > words[wi + 1].time && words[wi + 1].time > words[wi].time + 0.05) {
        words[wi].endTime = words[wi + 1].time;
      }
    }

    return {
      ...line,
      time: words[0].time,
      endTime: Number(Math.max(words[words.length - 1].endTime, line.endTime + shift).toFixed(3)),
      words,
      hasWordSync: true,
    };
  });

  return {lines: snapped, snappedLines, snappedWords};
}

/**
 * Applies a global timing offset (in seconds) across all lines and words.
 */
export function applyOffsetToLines(lines: LyricLine[], offsetSec: number): LyricLine[] {
  if (!Number.isFinite(offsetSec) || Math.abs(offsetSec) < 0.001) return lines;
  return lines.map((line) => {
    const words = line.words.map((w) => {
      const start = Math.max(0, Number((w.time + offsetSec).toFixed(3)));
      const span = Math.max(0.06, w.endTime - w.time);
      const end = Number(Math.max(start + 0.06, start + span).toFixed(3));
      return {text: w.text, time: start, endTime: end};
    });
    return {
      ...line,
      time: words.length > 0 ? words[0].time : Math.max(0, Number((line.time + offsetSec).toFixed(3))),
      endTime:
        words.length > 0
          ? words[words.length - 1].endTime
          : Math.max(0.06, Number((line.endTime + offsetSec).toFixed(3))),
      words,
    };
  });
}

/**
 * Applies Gemini-estimated line start timestamps and distributes words via Weighted Flow
 * inside each estimated line window.
 */
export function applyAlignedLineStarts(
  lines: LyricLine[],
  lineStarts: Array<{i: number; start: number}>,
  totalDurationSec = 0,
): LyricLine[] {
  const startMap = new Map<number, number>();
  for (const item of lineStarts) {
    if (typeof item.i === 'number' && Number.isFinite(item.start)) {
      startMap.set(item.i, Math.max(0, item.start));
    }
  }

  let prevStart = 0;
  const adjustedLines: LyricLine[] = lines.map((line, idx) => {
    const raw = startMap.get(idx);
    let nextStart = raw !== undefined ? raw : idx === 0 ? line.time : Math.max(prevStart + 0.4, line.time);
    if (idx > 0 && nextStart <= prevStart + 0.25) {
      nextStart = prevStart + 0.35;
    }
    if (totalDurationSec > 2 && nextStart > totalDurationSec - 0.3) {
      nextStart = Math.max(prevStart, totalDurationSec - 0.35);
    }
    prevStart = nextStart;
    return {
      ...line,
      time: Number(nextStart.toFixed(3)),
      hasWordSync: false,
    };
  });

  // Compute endTimes from next line starts
  for (let i = 0; i < adjustedLines.length; i++) {
    const nextStart =
      i + 1 < adjustedLines.length
        ? adjustedLines[i + 1].time
        : totalDurationSec > adjustedLines[i].time + 0.5
          ? totalDurationSec
          : adjustedLines[i].time + 3.2;
    adjustedLines[i].endTime = Math.max(adjustedLines[i].time + 0.4, nextStart);
  }

  return weightedFlowAlign(adjustedLines, totalDurationSec);
}
