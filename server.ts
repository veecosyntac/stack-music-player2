import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {GoogleGenAI} from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

function hasGeminiApiKey(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return typeof key === 'string' && key.trim().length > 0;
}

// Shared server-side Gemini client
function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('MISSING_GEMINI_API_KEY');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {headers: {'User-Agent': 'aistudio-build'}},
  });
}

function classifyGeminiError(
  err: unknown,
  featureLabel: string,
): {status: number; code: string; error: string} {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const safeMessage = apiKey ? rawMessage.split(apiKey).join('[redacted]') : rawMessage;
  const upper = safeMessage.toUpperCase();

  if (safeMessage === 'MISSING_GEMINI_API_KEY') {
    return {
      status: 503,
      code: 'missing_key',
      error: `Missing GEMINI_API_KEY secret. Add it in Settings > Secrets to enable ${featureLabel}.`,
    };
  }
  if (
    upper.includes('API_KEY_INVALID') ||
    upper.includes('API KEY NOT VALID') ||
    upper.includes('UNAUTHENTICATED') ||
    /\b401\b/.test(safeMessage)
  ) {
    return {
      status: 401,
      code: 'invalid_key',
      error: 'Invalid GEMINI_API_KEY. Verify your key in Settings > Secrets.',
    };
  }
  if (
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('API_KEY_HTTP_REFERRER_BLOCKED') ||
    upper.includes('API_KEY_IP_ADDRESS_BLOCKED') ||
    upper.includes('API_KEY_SERVICE_BLOCKED') ||
    upper.includes('RESTRICTED') ||
    /\b403\b/.test(safeMessage)
  ) {
    return {
      status: 403,
      code: 'restricted_key',
      error: 'GEMINI_API_KEY is restricted or denied permission (403). Check key restrictions in Settings > Secrets.',
    };
  }
  if (upper.includes('RESOURCE_EXHAUSTED') || upper.includes('QUOTA') || /\b429\b/.test(safeMessage)) {
    return {
      status: 429,
      code: 'quota_exceeded',
      error: 'Gemini API quota reached (429). Try again later or check your plan in Settings > Secrets.',
    };
  }
  if (upper.includes('NOT_FOUND') || /\b404\b/.test(safeMessage)) {
    return {
      status: 404,
      code: 'model_not_found',
      error: 'Gemini model not found (404). Check the configured model name on the server.',
    };
  }
  if (upper.includes('INVALID_ARGUMENT') || /\b400\b/.test(safeMessage)) {
    return {
      status: 400,
      code: 'bad_request',
      error: 'Gemini API rejected the request (400). Try fewer lyric lines or retry.',
    };
  }
  if (
    upper.includes('FETCH FAILED') ||
    upper.includes('ENOTFOUND') ||
    upper.includes('ECONNREFUSED') ||
    upper.includes('ETIMEDOUT')
  ) {
    return {
      status: 502,
      code: 'network_error',
      error: 'Network error reaching Gemini API. Check server connectivity and try again.',
    };
  }

  const concise = safeMessage.replace(/\s+/g, ' ').trim().slice(0, 140);
  return {
    status: 500,
    code: 'api_error',
    error: concise ? `Gemini API error: ${concise}` : `Unable to run ${featureLabel} right now.`,
  };
}

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

const MAX_LINES_PER_REQUEST = 250;
const MAX_LINE_LENGTH = 400;

interface LyricBatchItem {
  i: number;
  t: string;
}

const app = express();
app.use(express.json({limit: '1mb'}));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    geminiConfigured: hasGeminiApiKey(),
  });
});

app.post('/api/lyrics/transform', async (req, res) => {
  try {
    const body = req.body as {
      mode?: unknown;
      targetLang?: unknown;
      lines?: unknown;
    };

    const mode = body?.mode === 'romanize' ? 'romanize' : body?.mode === 'translate' ? 'translate' : null;
    if (!mode) {
      res.status(400).json({error: 'Invalid mode. Use "translate" or "romanize".'});
      return;
    }

    const rawLang = typeof body?.targetLang === 'string' ? body.targetLang.trim() : 'English';
    const targetLang = rawLang.slice(0, 48).replace(/[^a-zA-Z0-9\s\-()]/g, '') || 'English';

    if (!Array.isArray(body?.lines) || body.lines.length === 0) {
      res.status(400).json({error: 'Lines array is required.'});
      return;
    }

    if (body.lines.length > MAX_LINES_PER_REQUEST) {
      res.status(400).json({error: `Maximum ${MAX_LINES_PER_REQUEST} lyric lines per request.`});
      return;
    }

    const sanitized: LyricBatchItem[] = [];
    for (let idx = 0; idx < body.lines.length; idx++) {
      const item = body.lines[idx] as {i?: unknown; t?: unknown};
      const i = typeof item?.i === 'number' && Number.isInteger(item.i) ? item.i : idx;
      const t = typeof item?.t === 'string' ? item.t.slice(0, MAX_LINE_LENGTH) : '';
      sanitized.push({i, t});
    }

    // Separate empty/whitespace lines so we save tokens and keep exact alignment
    const nonEmpty = sanitized.filter((item) => item.t.trim().length > 0);
    if (nonEmpty.length === 0) {
      res.json({items: sanitized});
      return;
    }

    const ai = getGeminiClient();

    const taskInstruction =
      mode === 'romanize'
        ? 'Provide accurate phonetic romanization (Hepburn for Japanese, Revised Romanization for Korean, Hanyu Pinyin without tone marks or clean spaced syllables for Chinese, and standard Latin transliteration for any other non-Latin script). Keep lines that are already pure Latin unchanged. Preserve poetic pacing and word breaks.'
        : `Provide a faithful, natural literary translation into ${targetLang}. Preserve line brevity and musical phrasing so each line stays concise for poster typography display. Keep instrumental markers like "[Instrumental]" or "(Ooh)" brief.`;

    const systemInstruction = [
      'You are a literary and musical lyric localization tool.',
      'Your task is strictly linguistic conversion of song lyrics provided as a numbered JSON array [{"i": number, "t": string}].',
      taskInstruction,
      'Always return a valid JSON array containing every input index "i" with its converted text "t".',
      'If any individual line cannot be processed or is sensitive, keep its original source text verbatim for that index instead of omitting it or refusing the array.',
    ].join(' ');

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction: systemInstruction,
      input: JSON.stringify(nonEmpty),
      store: false,
      generation_config: {
        thinking_level: 'low',
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              i: {type: 'integer'},
              t: {type: 'string'},
            },
            required: ['i', 't'],
          },
        },
      },
    });

    const rawOutput = stripJsonCodeFence(interaction.output_text || '[]');
    let parsed: LyricBatchItem[] = [];
    try {
      const maybeArray = JSON.parse(rawOutput);
      if (Array.isArray(maybeArray)) {
        parsed = maybeArray
          .filter((entry): entry is {i: number; t: string} => {
            return (
              entry !== null &&
              typeof entry === 'object' &&
              typeof (entry as {i?: unknown}).i === 'number' &&
              typeof (entry as {t?: unknown}).t === 'string'
            );
          })
          .map((entry) => ({i: entry.i, t: entry.t.trim()}));
      }
    } catch {
      parsed = [];
    }

    const mapped = new Map<number, string>();
    for (const entry of parsed) {
      if (entry.t.length > 0) {
        mapped.set(entry.i, entry.t);
      }
    }

    if (nonEmpty.length > 0 && mapped.size === 0) {
      res.status(502).json({
        code: 'empty_output',
        error: 'Gemini returned no usable output. Original lyrics were kept unchanged.',
      });
      return;
    }

    // Graceful per-line fallback: any missing/blocked line retains original text
    const merged: LyricBatchItem[] = sanitized.map((orig) => ({
      i: orig.i,
      t: orig.t.trim().length === 0 ? orig.t : mapped.get(orig.i) || orig.t,
    }));

    res.json({
      items: merged,
      mode,
      targetLang,
      fallbackCount: nonEmpty.filter((item) => !mapped.has(item.i)).length,
    });
  } catch (err: unknown) {
    const info = classifyGeminiError(err, 'AI Translate & Romanize');
    if (info.code === 'api_error' || info.code === 'network_error') {
      console.error('Lyrics transform error:', info.error);
    }
    res.status(info.status).json({code: info.code, error: info.error});
  }
});

app.post('/api/lyrics/align', async (req, res) => {
  try {
    const body = req.body as {
      title?: unknown;
      artist?: unknown;
      album?: unknown;
      duration?: unknown;
      lines?: unknown;
      onsets?: unknown;
      activeStart?: unknown;
      activeEnd?: unknown;
    };

    if (!Array.isArray(body?.lines) || body.lines.length === 0) {
      res.status(400).json({error: 'Lines array is required.'});
      return;
    }

    if (body.lines.length > MAX_LINES_PER_REQUEST) {
      res.status(400).json({error: `Maximum ${MAX_LINES_PER_REQUEST} lyric lines per request.`});
      return;
    }

    const title = typeof body?.title === 'string' ? body.title.trim().slice(0, 120) : 'Unknown Title';
    const artist = typeof body?.artist === 'string' ? body.artist.trim().slice(0, 120) : 'Unknown Artist';
    const album = typeof body?.album === 'string' ? body.album.trim().slice(0, 120) : '';
    const duration =
      typeof body?.duration === 'number' && Number.isFinite(body.duration) && body.duration > 0
        ? Number(body.duration.toFixed(2))
        : 0;

    const sanitizedLines: Array<{i: number; t: string; hintTime?: number}> = [];
    for (let idx = 0; idx < body.lines.length; idx++) {
      const entry = body.lines[idx] as {i?: unknown; t?: unknown; hintTime?: unknown};
      const i = typeof entry?.i === 'number' && Number.isInteger(entry.i) ? entry.i : idx;
      const t = typeof entry?.t === 'string' ? entry.t.trim().slice(0, MAX_LINE_LENGTH) : '';
      const hint =
        typeof entry?.hintTime === 'number' && Number.isFinite(entry.hintTime) && entry.hintTime >= 0
          ? Number(entry.hintTime.toFixed(2))
          : undefined;
      sanitizedLines.push(hint !== undefined ? {i, t, hintTime: hint} : {i, t});
    }

    // Downsample onset hints to keep request compact while preserving musical phrasing landmarks
    let onsets: number[] = [];
    if (Array.isArray(body?.onsets)) {
      const clean = body.onsets
        .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0)
        .map((n) => Number(n.toFixed(2)));
      if (clean.length > 220) {
        const stride = Math.ceil(clean.length / 220);
        onsets = clean.filter((_, idx) => idx % stride === 0);
      } else {
        onsets = clean;
      }
    }

    const activeStart =
      typeof body?.activeStart === 'number' && Number.isFinite(body.activeStart) && body.activeStart >= 0
        ? Number(body.activeStart.toFixed(2))
        : undefined;
    const activeEnd =
      typeof body?.activeEnd === 'number' && Number.isFinite(body.activeEnd) && body.activeEnd > 0
        ? Number(body.activeEnd.toFixed(2))
        : undefined;

    const ai = getGeminiClient();

    const systemInstruction = [
      'You are a musical lyric timing alignment assistant.',
      'Estimate realistic, strictly non-decreasing line start timestamps (in seconds) for each input lyric line.',
      'Use the song metadata, total duration, existing hintTime values (if realistic rather than flat placeholders), syllable count, verse/chorus repetition, and optional detected audio onset timestamps.',
      'Keep lines inside [0, duration] (leaving room before the track ends), respect instrumental breaks between sections, and snap phrases naturally near nearby onset landmarks when provided.',
      'Return ONLY a valid JSON array of objects with integer index "i" and numeric "start" in seconds for every input line.',
    ].join(' ');

    const payload = {
      track: {title, artist, album, duration, activeStart, activeEnd},
      onsetLandmarksSec: onsets,
      lines: sanitizedLines,
    };

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction: systemInstruction,
      input: JSON.stringify(payload),
      store: false,
      generation_config: {
        thinking_level: 'low',
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              i: {type: 'integer'},
              start: {type: 'number'},
            },
            required: ['i', 'start'],
          },
        },
      },
    });

    const rawOutput = interaction.output_text?.trim() || '[]';
    let parsed: Array<{i: number; start: number}> = [];
    try {
      const maybeArray = JSON.parse(rawOutput);
      if (Array.isArray(maybeArray)) {
        parsed = maybeArray
          .filter((entry): entry is {i: number; start: number} => {
            return (
              entry !== null &&
              typeof entry === 'object' &&
              typeof (entry as {i?: unknown}).i === 'number' &&
              typeof (entry as {start?: unknown}).start === 'number' &&
              Number.isFinite((entry as {start: number}).start)
            );
          })
          .map((entry) => ({
            i: Math.trunc(entry.i),
            start: Math.max(0, Number(entry.start.toFixed(3))),
          }));
      }
    } catch {
      parsed = [];
    }

    if (parsed.length === 0) {
      res.status(502).json({error: 'Gemini could not produce aligned timestamps for this track.'});
      return;
    }

    // Clamp & enforce strictly non-decreasing order
    const byIndex = new Map<number, number>();
    for (const item of parsed) {
      byIndex.set(item.i, item.start);
    }

    let prev = 0;
    const lineStarts: Array<{i: number; start: number}> = sanitizedLines.map((line, idx) => {
      const est = byIndex.get(line.i) ?? line.hintTime ?? prev + 2.2;
      let nextStart = Math.max(0, est);
      if (idx > 0 && nextStart <= prev + 0.25) nextStart = prev + 0.3;
      if (duration > 1 && nextStart > duration - 0.3) {
        nextStart = Math.max(prev, duration - 0.35);
      }
      prev = nextStart;
      return {i: line.i, start: Number(nextStart.toFixed(3))};
    });

    res.json({
      lineStarts,
      model: 'gemini-helium',
    });
  } catch (err: unknown) {
    const info = classifyGeminiError(err, 'Gemini Align');
    if (info.code === 'api_error' || info.code === 'network_error') {
      console.error('Lyrics align error:', info.error);
    }
    res.status(info.status).json({code: info.code, error: info.error});
  }
});

const VITE_CLIENT_SHIM = `
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if ("document" in globalThis) {
  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {
    sheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    linkSheetsMap.set(el.getAttribute("data-vite-dev-id"), el);
  });
}
let lastInsertedStyle;
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => { lastInsertedStyle = undefined; }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement("afterend", style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id="' + CSS.escape(id) + '"]').forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    invalidate: noop,
    decline: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== "." && url[0] !== "/") return url;
  const pathname = url.replace(/[?#].*$/, "");
  const { search, hash } = new URL(url, "http://vite.dev");
  return pathname + "?" + queryToInject + (search ? "&" + search.slice(1) : "") + (hash || "");
}
export class ErrorOverlay extends HTMLElement {}
`;

async function startServer() {
  if (!isProd) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });
    // Serve a WebSocket-free /@vite/client shim so HMR-disabled preview environments
    // never emit "WebSocket closed without opened." errors while preserving CSS updates.
    app.get('/@vite/client', (_req, res) => {
      res.type('application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(VITE_CLIENT_SHIM);
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.use((req, res) => {
        if (req.path.startsWith('/api/')) {
          res.status(404).json({error: 'Not found'});
          return;
        }
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`STACK server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
