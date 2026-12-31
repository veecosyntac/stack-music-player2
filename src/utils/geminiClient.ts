// Optional browser-side Gemini REST API client for static hosting (e.g., GitHub Pages)
// Uses a user-supplied key stored strictly in this browser's localStorage.
// No key is ever committed, bundled, or sent to any third-party proxy.

const GEMINI_LOCAL_KEY_STORAGE = 'stack_gemini_api_key_v1';
const GEMINI_INTERACTIONS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';

export interface LyricBatchItem {
  i: number;
  t: string;
}

export function loadLocalGeminiKey(): string {
  try {
    return (localStorage.getItem(GEMINI_LOCAL_KEY_STORAGE) || '').trim();
  } catch {
    return '';
  }
}

export function saveLocalGeminiKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  try {
    if (trimmed) {
      localStorage.setItem(GEMINI_LOCAL_KEY_STORAGE, trimmed);
    } else {
      localStorage.removeItem(GEMINI_LOCAL_KEY_STORAGE);
    }
  } catch {
    // ignore storage quota/privacy mode failures
  }
  return trimmed;
}

export function clearLocalGeminiKey(): void {
  try {
    localStorage.removeItem(GEMINI_LOCAL_KEY_STORAGE);
  } catch {
    // ignore
  }
}

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

interface RawInteractionContentBlock {
  type?: string;
  text?: string;
}

interface RawInteractionStep {
  type?: string;
  content?: RawInteractionContentBlock[];
}

interface RawInteractionResponse {
  output_text?: string;
  steps?: RawInteractionStep[];
  error?: {code?: number; status?: string; message?: string};
}

function extractInteractionText(data: RawInteractionResponse): string {
  if (typeof data.output_text === 'string' && data.output_text.trim().length > 0) {
    return data.output_text;
  }
  if (Array.isArray(data.steps)) {
    const parts: string[] = [];
    for (let i = data.steps.length - 1; i >= 0; i--) {
      const step = data.steps[i];
      if (!step) continue;
      if (step.type === 'user_input') break;
      if (step.type === 'model_output' && Array.isArray(step.content)) {
        for (let j = step.content.length - 1; j >= 0; j--) {
          const block = step.content[j];
          if (block && block.type === 'text' && typeof block.text === 'string') {
            parts.push(block.text);
          }
        }
      }
    }
    return parts.reverse().join('');
  }
  return '';
}

function formatDirectGeminiError(status: number, rawMessage: string, apiKey: string): string {
  const safe = apiKey ? rawMessage.split(apiKey).join('[redacted]') : rawMessage;
  const upper = safe.toUpperCase();

  if (
    status === 401 ||
    upper.includes('API_KEY_INVALID') ||
    upper.includes('API KEY NOT VALID') ||
    upper.includes('UNAUTHENTICATED')
  ) {
    return 'Invalid Gemini API key. Check the key saved in Settings > Language & Romanization.';
  }
  if (
    status === 403 ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('REFERRER_BLOCKED') ||
    upper.includes('RESTRICTED')
  ) {
    return 'Gemini API key is restricted or denied permission (403). Check HTTP referrer restrictions in Google AI Studio.';
  }
  if (status === 429 || upper.includes('RESOURCE_EXHAUSTED') || upper.includes('QUOTA')) {
    return 'Gemini API quota reached (429). Try again later or check your API plan.';
  }
  if (status === 404 || upper.includes('NOT_FOUND')) {
    return 'Gemini model not found (404). Verify model availability for your key.';
  }
  const concise = safe.replace(/\s+/g, ' ').trim().slice(0, 140);
  return concise
    ? `Gemini API error (${status}): ${concise}`
    : `Gemini API request failed (HTTP ${status}).`;
}

export async function transformLyricsDirectWithGemini(params: {
  apiKey: string;
  mode: 'romanize' | 'translate';
  targetLang: string;
  lines: LyricBatchItem[];
}): Promise<LyricBatchItem[]> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    throw new Error('No local Gemini API key saved.');
  }

  const sanitized = params.lines.slice(0, 250).map((item, idx) => ({
    i: typeof item.i === 'number' && Number.isInteger(item.i) ? item.i : idx,
    t: typeof item.t === 'string' ? item.t.slice(0, 400) : '',
  }));

  const nonEmpty = sanitized.filter((item) => item.t.trim().length > 0);
  if (nonEmpty.length === 0) {
    return sanitized;
  }

  const safeLang = (params.targetLang || 'English')
    .trim()
    .slice(0, 48)
    .replace(/[^a-zA-Z0-9\s\-()]/g, '') || 'English';

  const taskInstruction =
    params.mode === 'romanize'
      ? 'Provide accurate phonetic romanization (Hepburn for Japanese, Revised Romanization for Korean, Hanyu Pinyin without tone marks or clean spaced syllables for Chinese, and standard Latin transliteration for any other non-Latin script). Keep lines that are already pure Latin unchanged. Preserve poetic pacing and word breaks.'
      : `Provide a faithful, natural literary translation into ${safeLang}. Preserve line brevity and musical phrasing so each line stays concise for poster typography display. Keep instrumental markers like "[Instrumental]" or "(Ooh)" brief.`;

  const systemInstruction = [
    'You are a literary and musical lyric localization tool.',
    'Your task is strictly linguistic conversion of song lyrics provided as a numbered JSON array [{"i": number, "t": string}].',
    taskInstruction,
    'Always return a valid JSON array containing every input index "i" with its converted text "t".',
    'If any individual line cannot be processed or is sensitive, keep its original source text verbatim for that index instead of omitting it or refusing the array.',
  ].join(' ');

  const res = await fetch(GEMINI_INTERACTIONS_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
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
    }),
  });

  const contentType = res.headers.get('content-type') || '';
  const body = contentType.includes('application/json')
    ? ((await res.json()) as RawInteractionResponse)
    : null;

  if (!res.ok) {
    const errMsg = body?.error?.message || `HTTP ${res.status}`;
    throw new Error(formatDirectGeminiError(res.status, errMsg, apiKey));
  }

  if (!body) {
    throw new Error('Unexpected non-JSON response from Gemini API.');
  }

  const rawText = stripJsonCodeFence(extractInteractionText(body) || '[]');
  let parsed: LyricBatchItem[] = [];
  try {
    const maybeArray = JSON.parse(rawText);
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
    throw new Error('Gemini returned no usable output. Original lyrics were kept unchanged.');
  }

  return sanitized.map((orig) => ({
    i: orig.i,
    t: orig.t.trim().length === 0 ? orig.t : mapped.get(orig.i) || orig.t,
  }));
}
