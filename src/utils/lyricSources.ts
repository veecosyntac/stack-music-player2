import {LyricSearchResult} from '../types';

function validateHttpUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function searchLrclib(query: {
  title: string;
  artist?: string;
  album?: string;
}): Promise<LyricSearchResult[]> {
  const qParts = [query.title.trim(), query.artist?.trim()].filter(Boolean);
  if (qParts.length === 0) return [];

  const params = new URLSearchParams();
  if (query.title.trim() && query.artist?.trim()) {
    params.set('track_name', query.title.trim());
    params.set('artist_name', query.artist.trim());
    if (query.album?.trim()) params.set('album_name', query.album.trim());
  } else {
    params.set('q', qParts.join(' '));
  }

  const res = await fetch(`https://lrclib.net/api/search?${params.toString()}`, {
    headers: {Accept: 'application/json'},
  });

  if (!res.ok) {
    throw new Error(`LRCLIB responded with status ${res.status}`);
  }

  const data = (await res.json()) as Array<{
    id?: number;
    trackName?: string;
    name?: string;
    artistName?: string;
    albumName?: string;
    duration?: number;
    syncedLyrics?: string | null;
    plainLyrics?: string | null;
  }>;

  if (!Array.isArray(data)) return [];

  return data
    .filter((item) => item && (item.syncedLyrics || item.plainLyrics))
    .slice(0, 20)
    .map((item, idx) => ({
      id: `lrclib-${item.id ?? idx}`,
      sourceId: 'lrclib',
      sourceName: 'LRCLIB',
      title: item.trackName || item.name || query.title,
      artist: item.artistName || query.artist || 'Unknown Artist',
      album: item.albumName || undefined,
      duration: typeof item.duration === 'number' ? item.duration : undefined,
      syncedLyrics: item.syncedLyrics || undefined,
      plainLyrics: item.plainLyrics || undefined,
    }));
}

/**
 * Queries a user-configured CORS proxy endpoint directly from the browser
 * for non-CORS sources (NetEase, QQ, KuGou, Musixmatch, etc.).
 * Expects either an LRCLIB-compatible JSON array or { syncedLyrics, plainLyrics, lyrics }.
 */
export async function searchViaCorsProxy(
  proxyBaseUrl: string,
  sourceId: string,
  sourceName: string,
  query: {title: string; artist?: string},
): Promise<LyricSearchResult[]> {
  const valid = validateHttpUrl(proxyBaseUrl);
  if (!valid) {
    throw new Error('Enter a valid http:// or https:// CORS proxy URL in Settings first.');
  }

  const trimmed = proxyBaseUrl.trim().replace(/\/+$/, '');
  const sep = trimmed.includes('?') ? '&' : '?';
  const params = new URLSearchParams({
    source: sourceId,
    q: [query.title.trim(), query.artist?.trim()].filter(Boolean).join(' '),
    title: query.title.trim(),
    artist: query.artist?.trim() || '',
  });

  const targetUrl = `${trimmed}${sep}${params.toString()}`;
  const res = await fetch(targetUrl, {
    headers: {Accept: 'application/json, text/plain'},
  });

  if (!res.ok) {
    throw new Error(`${sourceName} proxy returned status ${res.status}`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const json = (await res.json()) as unknown;
    const list = Array.isArray(json)
      ? json
      : json && typeof json === 'object' && Array.isArray((json as {results?: unknown}).results)
        ? ((json as {results: unknown[]}).results)
        : [json];

    return list
      .filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object')
      .map((item, idx) => {
        const synced =
          typeof item.syncedLyrics === 'string'
            ? item.syncedLyrics
            : typeof item.lrc === 'string'
              ? item.lrc
              : undefined;
        const plain =
          typeof item.plainLyrics === 'string'
            ? item.plainLyrics
            : typeof item.lyrics === 'string'
              ? item.lyrics
              : undefined;
        return {
          id: `${sourceId}-${idx}-${Date.now()}`,
          sourceId,
          sourceName,
          title: typeof item.trackName === 'string' ? item.trackName : typeof item.title === 'string' ? item.title : query.title,
          artist: typeof item.artistName === 'string' ? item.artistName : typeof item.artist === 'string' ? item.artist : query.artist || 'Unknown',
          album: typeof item.albumName === 'string' ? item.albumName : undefined,
          duration: typeof item.duration === 'number' ? item.duration : undefined,
          syncedLyrics: synced,
          plainLyrics: plain,
        };
      })
      .filter((r) => r.syncedLyrics || r.plainLyrics);
  }

  const text = (await res.text()).trim();
  if (!text) return [];
  return [
    {
      id: `${sourceId}-raw-${Date.now()}`,
      sourceId,
      sourceName,
      title: query.title,
      artist: query.artist || 'Unknown Artist',
      syncedLyrics: /\[\d{1,3}:\d{2}/.test(text) ? text : undefined,
      plainLyrics: text,
    },
  ];
}
