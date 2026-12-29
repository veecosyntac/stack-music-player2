import {LyricLine, LyricWord} from '../types';

const LINE_TAG_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const WORD_TAG_RE = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g;
const META_TAG_RE = /^\[(ar|ti|al|by|offset|re|ve|length|id|la):(.*)\]$/i;

function parseTimeTag(minStr: string, secStr: string, fracStr?: string): number {
  const min = Number(minStr) || 0;
  const sec = Number(secStr) || 0;
  let frac = 0;
  if (fracStr) {
    if (fracStr.length === 1) frac = Number(fracStr) / 10;
    else if (fracStr.length === 2) frac = Number(fracStr) / 100;
    else frac = Number(fracStr.slice(0, 3)) / 1000;
  }
  return min * 60 + sec + frac;
}

function splitWordsClean(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);
}

/**
 * Parses standard .lrc (line-synced) and enhanced .elrc (word-synced `<mm:ss.xx>`)
 * into normalized LyricLine entries with word-level start/end timestamps.
 */
export function parseLyrics(rawInput: string, totalDurationSec = 0): LyricLine[] {
  const raw = rawInput.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = raw.split('\n');
  let offsetSec = 0;

  interface TempLine {
    time: number;
    rawContent: string;
  }

  const timedLines: TempLine[] = [];
  const plainLines: string[] = [];

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const metaMatch = trimmed.match(META_TAG_RE);
    if (metaMatch) {
      if (metaMatch[1].toLowerCase() === 'offset') {
        const ms = Number(metaMatch[2].trim());
        if (Number.isFinite(ms)) offsetSec = ms / 1000;
      }
      continue;
    }

    LINE_TAG_RE.lastIndex = 0;
    const matches: Array<{time: number; endIdx: number}> = [];
    let m: RegExpExecArray | null;
    while ((m = LINE_TAG_RE.exec(trimmed)) !== null) {
      matches.push({
        time: parseTimeTag(m[1], m[2], m[3]),
        endIdx: m.index + m[0].length,
      });
    }

    if (matches.length > 0) {
      // Grab text after the final leading bracket timestamp
      const lastEnd = matches[matches.length - 1].endIdx;
      const content = trimmed.slice(lastEnd).trim();
      for (const match of matches) {
        timedLines.push({
          time: Math.max(0, match.time + offsetSec),
          rawContent: content,
        });
      }
    } else {
      plainLines.push(trimmed);
    }
  }

  // Fallback for plain unsynced lyrics: distribute evenly across track duration
  if (timedLines.length === 0) {
    if (plainLines.length === 0) return [];
    const safeDur = totalDurationSec > 10 ? totalDurationSec : plainLines.length * 4;
    const step = safeDur / plainLines.length;
    plainLines.forEach((text, i) => {
      timedLines.push({time: i * step, rawContent: text});
    });
  }

  timedLines.sort((a, b) => a.time - b.time);

  const lines: LyricLine[] = [];
  for (let i = 0; i < timedLines.length; i++) {
    const entry = timedLines[i];
    const nextTime =
      i + 1 < timedLines.length
        ? timedLines[i + 1].time
        : totalDurationSec > entry.time + 0.5
          ? totalDurationSec
          : entry.time + 4;

    const lineEnd = Math.max(entry.time + 0.4, nextTime);
    const content = entry.rawContent;

    // Check for enhanced word tags `<mm:ss.xx>`
    WORD_TAG_RE.lastIndex = 0;
    const hasWordTag = WORD_TAG_RE.test(content);

    let words: LyricWord[] = [];
    let cleanText = '';

    if (hasWordTag) {
      WORD_TAG_RE.lastIndex = 0;
      const segments: Array<{time: number; startIdx: number; endIdx: number}> = [];
      let wm: RegExpExecArray | null;
      while ((wm = WORD_TAG_RE.exec(content)) !== null) {
        segments.push({
          time: Math.max(0, parseTimeTag(wm[1], wm[2], wm[3]) + offsetSec),
          startIdx: wm.index,
          endIdx: wm.index + wm[0].length,
        });
      }

      // Optional leading text before first `<tag>`
      const prefixRaw = content.slice(0, segments[0].startIdx);
      const prefixHasTrailingSpace = /\s$/.test(prefixRaw);
      const prefix = prefixRaw.trim();
      let pendingGlue = '';
      let pendingGlueTime = entry.time;

      if (prefix) {
        const prefixWords = splitWordsClean(prefix);
        const span = Math.max(0.15, segments[0].time - entry.time);
        const step = span / prefixWords.length;
        if (!prefixHasTrailingSpace && prefixWords.length > 0) {
          // Last piece of prefix touches the first `<tag>` with no space — keep glued to next token
          const glued = prefixWords.pop()!;
          pendingGlue = glued;
          pendingGlueTime = entry.time + prefixWords.length * step;
        }
        prefixWords.forEach((w, wi) => {
          words.push({
            text: w,
            time: entry.time + wi * step,
            endTime: entry.time + (wi + 1) * step,
          });
        });
      }

      for (let s = 0; s < segments.length; s++) {
        const seg = segments[s];
        const segEndIdx = s + 1 < segments.length ? segments[s + 1].startIdx : content.length;
        const segRaw = content.slice(seg.endIdx, segEndIdx);
        const hasLeadingSpace = /^\s/.test(segRaw);
        const hasTrailingSpace = /\s$/.test(segRaw);
        const segTrimmed = segRaw.trim();

        if (!segTrimmed) {
          if (pendingGlue && (hasLeadingSpace || hasTrailingSpace || s === segments.length - 1)) {
            words.push({
              text: pendingGlue,
              time: pendingGlueTime,
              endTime: Math.max(pendingGlueTime + 0.08, seg.time),
            });
            pendingGlue = '';
          }
          continue;
        }

        const segNextTime = s + 1 < segments.length ? segments[s + 1].time : lineEnd;
        const segWords = splitWordsClean(segTrimmed);

        if (pendingGlue) {
          if (!hasLeadingSpace) {
            // Merge glued syllable/punctuation directly into the first word of this segment
            segWords[0] = `${pendingGlue}${segWords[0]}`;
          } else {
            words.push({
              text: pendingGlue,
              time: pendingGlueTime,
              endTime: Math.max(pendingGlueTime + 0.08, seg.time),
            });
          }
          pendingGlue = '';
        }

        // If this segment touches the next `<tag>` with no trailing space, hold its last piece to glue cleanly
        if (s + 1 < segments.length && !hasTrailingSpace && segWords.length > 0) {
          const span = Math.max(0.12, segNextTime - seg.time);
          const step = span / segWords.length;
          const tail = segWords.pop()!;
          segWords.forEach((w, wi) => {
            words.push({
              text: w,
              time: seg.time + wi * step,
              endTime: seg.time + (wi + 1) * step,
            });
          });
          pendingGlue = tail;
          pendingGlueTime = segWords.length === 0 ? seg.time : seg.time + segWords.length * step;
          continue;
        }

        const span = Math.max(0.12, segNextTime - seg.time);
        const step = span / segWords.length;
        segWords.forEach((w, wi) => {
          words.push({
            text: w,
            time: seg.time + wi * step,
            endTime: seg.time + (wi + 1) * step,
          });
        });
      }

      if (pendingGlue) {
        words.push({
          text: pendingGlue,
          time: pendingGlueTime,
          endTime: Math.max(pendingGlueTime + 0.08, lineEnd),
        });
      }

      // Normalize word timings to prevent zero/negative durations
      for (let wi = 0; wi < words.length; wi++) {
        if (wi > 0 && words[wi].time < words[wi - 1].time) {
          words[wi].time = words[wi - 1].time;
        }
        const minEnd = words[wi].time + 0.05;
        if (words[wi].endTime < minEnd) {
          words[wi].endTime = minEnd;
        }
      }

      cleanText = words.map((w) => w.text).join(' ');
    } else {
      cleanText = content.trim();
      const tokens = splitWordsClean(cleanText);
      if (tokens.length > 0) {
        const duration = Math.max(0.3, lineEnd - entry.time);
        // Leave a tiny visual breathing gap if the line duration is generous
        const activeSpan = duration > 1.2 ? duration * 0.92 : duration;
        const step = activeSpan / tokens.length;
        words = tokens.map((w, wi) => ({
          text: w,
          time: entry.time + wi * step,
          endTime: entry.time + (wi + 1) * step,
        }));
      }
    }

    // Skip completely empty trailing instrumental lines except keeping timing break
    if (!cleanText) continue;

    lines.push({
      index: lines.length,
      time: entry.time,
      endTime: lineEnd,
      text: cleanText,
      words,
      hasWordSync: hasWordTag,
    });
  }

  return lines;
}

/**
 * Replaces each line's text (for translation or romanization) while keeping
 * the original line duration and distributing word intervals evenly (or scaling
 * if word count matches).
 */
export function applyTransformedLines(
  baseLines: LyricLine[],
  transformedTexts: string[],
): LyricLine[] {
  return baseLines.map((line, idx) => {
    const newText = (transformedTexts[idx] ?? line.text).trim();
    if (!newText || newText === line.text) return line;
    const tokens = splitWordsClean(newText);
    if (tokens.length === 0) return line;

    // If word count matches original word-synced line, preserve exact word timestamps
    if (line.hasWordSync && tokens.length === line.words.length) {
      return {
        ...line,
        text: newText,
        words: line.words.map((orig, wi) => ({...orig, text: tokens[wi]})),
      };
    }

    const duration = Math.max(0.3, line.endTime - line.time);
    const activeSpan = duration > 1.2 ? duration * 0.92 : duration;
    const step = activeSpan / tokens.length;

    return {
      ...line,
      text: newText,
      words: tokens.map((w, wi) => ({
        text: w,
        time: line.time + wi * step,
        endTime: line.time + (wi + 1) * step,
      })),
    };
  });
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatLrcTimestamp(seconds: number): string {
  const safe = Math.max(0, seconds);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const hundredths = Math.round((safe - Math.floor(safe)) * 100);
  if (hundredths >= 100) {
    return formatLrcTimestamp(Math.floor(safe) + 1);
  }
  return `[${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${hundredths
    .toString()
    .padStart(2, '0')}]`;
}

export function formatWordTag(seconds: number): string {
  const safe = Math.max(0, seconds);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const hundredths = Math.round((safe - Math.floor(safe)) * 100);
  if (hundredths >= 100) {
    return formatWordTag(Math.floor(safe) + 1);
  }
  return `<${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${hundredths
    .toString()
    .padStart(2, '0')}>`;
}

export function exportLinesToLrc(
  lines: LyricLine[],
  meta?: {title?: string; artist?: string; album?: string},
): string {
  const header: string[] = [];
  if (meta?.title) header.push(`[ti:${meta.title}]`);
  if (meta?.artist) header.push(`[ar:${meta.artist}]`);
  if (meta?.album) header.push(`[al:${meta.album}]`);
  const body = lines.map((line) => `${formatLrcTimestamp(line.time)}${line.text}`);
  return [...header, ...body].join('\n');
}

/**
 * Exports word-synced enhanced .elrc preserving exact per-word start timestamps
 * so edited timings persist losslessly in IndexedDB and cache backups.
 */
export function exportLinesToElrc(
  lines: LyricLine[],
  meta?: {title?: string; artist?: string; album?: string},
): string {
  const header: string[] = [];
  if (meta?.title) header.push(`[ti:${meta.title}]`);
  if (meta?.artist) header.push(`[ar:${meta.artist}]`);
  if (meta?.album) header.push(`[al:${meta.album}]`);
  const body = lines
    .filter((line) => line.words.length > 0)
    .map((line) => {
      const lineStart = line.words[0].time;
      const wordStr = line.words
        .map((w) => `${formatWordTag(w.time)}${w.text}`)
        .join(' ');
      return `${formatLrcTimestamp(lineStart)}${wordStr}`;
    });
  return [...header, ...body].join('\n');
}

export function hashString(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** Binary search for the active LyricLine index at currentTime */
export function findActiveLineIndex(lines: LyricLine[], currentTime: number): number {
  if (lines.length === 0) return -1;
  if (currentTime < lines[0].time) return -1;

  let lo = 0;
  let hi = lines.length - 1;
  let ans = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= currentTime) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** Finds the active word index within a line at currentTime */
export function findActiveWordIndex(line: LyricLine | null, currentTime: number): number {
  if (!line || line.words.length === 0) return -1;
  let idx = 0;
  for (let i = 0; i < line.words.length; i++) {
    if (line.words[i].time <= currentTime) idx = i;
    else break;
  }
  return idx;
}
