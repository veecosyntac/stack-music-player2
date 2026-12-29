import {
  AppSettings,
  CacheExportPayload,
  DEFAULT_SETTINGS,
  StoredAlignmentRecord,
  StoredCoverRecord,
  StoredLyricRecord,
  StoredTransformRecord,
  TagOverride,
  TrackMeta,
} from '../types';

const DB_NAME = 'stack-lyric-db';
const DB_VERSION = 4;

const STORE_TRACKS = 'tracks';
const STORE_LYRICS = 'lyrics';
const STORE_TRANSFORMS = 'transforms';
const STORE_SETTINGS = 'settings';
const STORE_CUSTOM_COVERS = 'customCovers';
const STORE_EMBEDDED_COVERS = 'embeddedCovers';
const STORE_ALIGNMENTS = 'alignments';
const STORE_AUDIO_BLOBS = 'audioBlobs';

// localStorage keys (text metadata ONLY — never store image Blobs or base64 covers here!)
const LS_TAG_OVERRIDES_KEY = 'stack-tag-overrides-v1';
const LS_PLAYLIST_META_KEY = 'stack-playlist-meta-v1';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_TRACKS)) {
        db.createObjectStore(STORE_TRACKS, {keyPath: 'id'});
      }
      if (!db.objectStoreNames.contains(STORE_LYRICS)) {
        db.createObjectStore(STORE_LYRICS, {keyPath: 'trackId'});
      }
      if (!db.objectStoreNames.contains(STORE_TRANSFORMS)) {
        const store = db.createObjectStore(STORE_TRANSFORMS, {keyPath: 'cacheKey'});
        store.createIndex('byTrackId', 'trackId', {unique: false});
      }
      if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
        db.createObjectStore(STORE_SETTINGS, {keyPath: 'key'});
      }
      if (!db.objectStoreNames.contains(STORE_CUSTOM_COVERS)) {
        db.createObjectStore(STORE_CUSTOM_COVERS, {keyPath: 'trackId'});
      }
      if (!db.objectStoreNames.contains(STORE_EMBEDDED_COVERS)) {
        db.createObjectStore(STORE_EMBEDDED_COVERS, {keyPath: 'trackId'});
      }
      if (!db.objectStoreNames.contains(STORE_ALIGNMENTS)) {
        db.createObjectStore(STORE_ALIGNMENTS, {keyPath: 'trackId'});
      }
      if (!db.objectStoreNames.contains(STORE_AUDIO_BLOBS)) {
        db.createObjectStore(STORE_AUDIO_BLOBS, {keyPath: 'trackId'});
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

function runTx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = op(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

// -----------------------------------------------------------------------------
// localStorage: Lightweight text overrides & playlist metadata (no cover data)
// -----------------------------------------------------------------------------

export function getTagOverridesMap(): Record<string, TagOverride> {
  try {
    const raw = localStorage.getItem(LS_TAG_OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, TagOverride>) : {};
  } catch {
    return {};
  }
}

export function saveTagOverride(trackId: string, override: TagOverride): void {
  try {
    const map = getTagOverridesMap();
    map[trackId] = {
      title: override.title,
      artist: override.artist,
      album: override.album,
      year: override.year,
      hasCustomCover: Boolean(override.hasCustomCover),
      updatedAt: override.updatedAt || Date.now(),
    };
    localStorage.setItem(LS_TAG_OVERRIDES_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota/privacy-mode errors gracefully
  }
}

export function deleteTagOverride(trackId: string): void {
  try {
    const map = getTagOverridesMap();
    delete map[trackId];
    localStorage.setItem(LS_TAG_OVERRIDES_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function clearHasCustomCoverFlags(): void {
  try {
    const map = getTagOverridesMap();
    for (const id of Object.keys(map)) {
      map[id] = {...map[id], hasCustomCover: false, updatedAt: Date.now()};
    }
    localStorage.setItem(LS_TAG_OVERRIDES_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function savePlaylistMeta(tracks: TrackMeta[]): void {
  try {
    // Strip transient coverUrl/blob/data URLs strictly before saving to localStorage
    const light = tracks.map(({coverUrl: _omit, ...rest}) => rest);
    localStorage.setItem(LS_PLAYLIST_META_KEY, JSON.stringify(light));
  } catch {
    // ignore
  }
}

export function loadPlaylistMeta(): TrackMeta[] {
  try {
    const raw = localStorage.getItem(LS_PLAYLIST_META_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as TrackMeta[]) : [];
  } catch {
    return [];
  }
}

// -----------------------------------------------------------------------------
// IndexedDB: Custom & Embedded Cover Art Blobs (max 512x512 WebP/JPEG)
// -----------------------------------------------------------------------------

export async function getCustomCover(trackId: string): Promise<StoredCoverRecord | null> {
  try {
    const rec = await runTx<StoredCoverRecord | undefined>(STORE_CUSTOM_COVERS, 'readonly', (s) =>
      s.get(trackId),
    );
    return rec ?? null;
  } catch {
    return null;
  }
}

export async function saveCustomCover(trackId: string, blob: Blob, mimeType: string): Promise<void> {
  const rec: StoredCoverRecord = {
    trackId,
    blob,
    mimeType,
    updatedAt: Date.now(),
  };
  await runTx(STORE_CUSTOM_COVERS, 'readwrite', (s) => s.put(rec));
}

export async function deleteCustomCover(trackId: string): Promise<void> {
  try {
    await runTx(STORE_CUSTOM_COVERS, 'readwrite', (s) => s.delete(trackId));
  } catch {
    // ignore
  }
}

export async function clearAllCustomCovers(): Promise<void> {
  await runTx(STORE_CUSTOM_COVERS, 'readwrite', (s) => s.clear());
  clearHasCustomCoverFlags();
}

export async function countCustomCovers(): Promise<number> {
  try {
    return await runTx<number>(STORE_CUSTOM_COVERS, 'readonly', (s) => s.count());
  } catch {
    return 0;
  }
}

export async function getEmbeddedCover(trackId: string): Promise<StoredCoverRecord | null> {
  try {
    const rec = await runTx<StoredCoverRecord | undefined>(STORE_EMBEDDED_COVERS, 'readonly', (s) =>
      s.get(trackId),
    );
    return rec ?? null;
  } catch {
    return null;
  }
}

export async function saveEmbeddedCover(trackId: string, blob: Blob, mimeType: string): Promise<void> {
  const rec: StoredCoverRecord = {
    trackId,
    blob,
    mimeType,
    updatedAt: Date.now(),
  };
  await runTx(STORE_EMBEDDED_COVERS, 'readwrite', (s) => s.put(rec));
}

export async function deleteEmbeddedCover(trackId: string): Promise<void> {
  try {
    await runTx(STORE_EMBEDDED_COVERS, 'readwrite', (s) => s.delete(trackId));
  } catch {
    // ignore
  }
}

// -----------------------------------------------------------------------------
// Track metadata records (coverUrl stripped so base64/blob URLs never bloat IDB/LS)
// -----------------------------------------------------------------------------

export async function getAllTracks(): Promise<TrackMeta[]> {
  try {
    const items = await runTx<TrackMeta[]>(STORE_TRACKS, 'readonly', (s) => s.getAll());
    if (!Array.isArray(items)) return [];
    const overrides = getTagOverridesMap();
    return items
      .map(({coverUrl: _omit, ...t}) => {
        const ov = overrides[t.id];
        if (!ov) return t;
        return {
          ...t,
          title: ov.title ?? t.title,
          artist: ov.artist ?? t.artist,
          album: ov.album ?? t.album,
          year: ov.year ?? t.year,
          hasCustomCover: ov.hasCustomCover,
        };
      })
      .sort((a, b) => a.addedAt - b.addedAt);
  } catch {
    return [];
  }
}

export async function saveTrack(track: TrackMeta): Promise<void> {
  const {coverUrl: _omit, ...clean} = track;
  await runTx(STORE_TRACKS, 'readwrite', (s) => s.put(clean));
}

export async function deleteTrackRecord(trackId: string): Promise<void> {
  await runTx(STORE_TRACKS, 'readwrite', (s) => s.delete(trackId));
  deleteTagOverride(trackId);
  await Promise.all([deleteCustomCover(trackId), deleteEmbeddedCover(trackId)]);
}

// -----------------------------------------------------------------------------
// Lyrics cache
// -----------------------------------------------------------------------------

export async function getLyric(trackId: string): Promise<StoredLyricRecord | null> {
  try {
    const rec = await runTx<StoredLyricRecord | undefined>(STORE_LYRICS, 'readonly', (s) =>
      s.get(trackId),
    );
    return rec ?? null;
  } catch {
    return null;
  }
}

export async function getAllLyrics(): Promise<StoredLyricRecord[]> {
  try {
    const items = await runTx<StoredLyricRecord[]>(STORE_LYRICS, 'readonly', (s) => s.getAll());
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

export async function saveLyric(record: StoredLyricRecord): Promise<void> {
  await runTx(STORE_LYRICS, 'readwrite', (s) => s.put(record));
}

export async function deleteLyric(trackId: string): Promise<void> {
  await runTx(STORE_LYRICS, 'readwrite', (s) => s.delete(trackId));
}

// -----------------------------------------------------------------------------
// Gemini transform cache keyed by `${trackId}::${mode}::${targetLang}`
// -----------------------------------------------------------------------------

export function makeTransformCacheKey(
  trackId: string,
  mode: 'romanize' | 'translate',
  targetLang: string,
): string {
  return `${trackId}::${mode}::${targetLang.toLowerCase().trim()}`;
}

export async function getTransform(
  trackId: string,
  mode: 'romanize' | 'translate',
  targetLang: string,
): Promise<StoredTransformRecord | null> {
  try {
    const key = makeTransformCacheKey(trackId, mode, targetLang);
    const rec = await runTx<StoredTransformRecord | undefined>(STORE_TRANSFORMS, 'readonly', (s) =>
      s.get(key),
    );
    return rec ?? null;
  } catch {
    return null;
  }
}

export async function getAllTransforms(): Promise<StoredTransformRecord[]> {
  try {
    const items = await runTx<StoredTransformRecord[]>(STORE_TRANSFORMS, 'readonly', (s) =>
      s.getAll(),
    );
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

export async function saveTransform(record: StoredTransformRecord): Promise<void> {
  await runTx(STORE_TRANSFORMS, 'readwrite', (s) => s.put(record));
}

// -----------------------------------------------------------------------------
// Gemini Align cache keyed by trackId (never re-runs automatically for same hash)
// -----------------------------------------------------------------------------

export async function getAlignment(trackId: string): Promise<StoredAlignmentRecord | null> {
  try {
    const rec = await runTx<StoredAlignmentRecord | undefined>(STORE_ALIGNMENTS, 'readonly', (s) =>
      s.get(trackId),
    );
    return rec ?? null;
  } catch {
    return null;
  }
}

export async function getAllAlignments(): Promise<StoredAlignmentRecord[]> {
  try {
    const items = await runTx<StoredAlignmentRecord[]>(STORE_ALIGNMENTS, 'readonly', (s) =>
      s.getAll(),
    );
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

export async function saveAlignment(record: StoredAlignmentRecord): Promise<void> {
  await runTx(STORE_ALIGNMENTS, 'readwrite', (s) => s.put(record));
}

export async function deleteAlignment(trackId: string): Promise<void> {
  try {
    await runTx(STORE_ALIGNMENTS, 'readwrite', (s) => s.delete(trackId));
  } catch {
    // ignore
  }
}

// -----------------------------------------------------------------------------
// App settings
// -----------------------------------------------------------------------------

export async function loadSettings(): Promise<AppSettings> {
  try {
    const rec = await runTx<{key: string; value: AppSettings} | undefined>(
      STORE_SETTINGS,
      'readonly',
      (s) => s.get('app-settings'),
    );
    if (!rec?.value) return DEFAULT_SETTINGS;
    const mergedTheme = {
      ...DEFAULT_SETTINGS.theme,
      ...(rec.value.theme || {}),
    };
    if ((mergedTheme.layout as string) === 'split') {
      mergedTheme.layout = 'poster';
    }
    if (typeof mergedTheme.safeFitNoClip !== 'boolean') {
      mergedTheme.safeFitNoClip = true;
    }
    if (
      typeof mergedTheme.positionRandomness !== 'number' ||
      !Number.isFinite(mergedTheme.positionRandomness)
    ) {
      mergedTheme.positionRandomness = 35;
    } else {
      mergedTheme.positionRandomness = Math.max(0, Math.min(100, mergedTheme.positionRandomness));
    }
    return {
      ...DEFAULT_SETTINGS,
      ...rec.value,
      theme: mergedTheme,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await runTx(STORE_SETTINGS, 'readwrite', (s) =>
    s.put({key: 'app-settings', value: settings}),
  );
}

// -----------------------------------------------------------------------------
// Full backup & restore (text metadata + lyrics + AI cache + settings)
// -----------------------------------------------------------------------------

export async function exportFullCache(): Promise<CacheExportPayload> {
  const [tracks, lyrics, transforms, alignments, settings] = await Promise.all([
    getAllTracks(),
    getAllLyrics(),
    getAllTransforms(),
    getAllAlignments(),
    loadSettings(),
  ]);
  return {
    app: 'STACK',
    version: 1,
    exportedAt: new Date().toISOString(),
    tracks,
    lyrics,
    transforms,
    alignments,
    settings,
  };
}

export async function importFullCache(payload: CacheExportPayload): Promise<{
  tracks: number;
  lyrics: number;
  transforms: number;
}> {
  let trackCount = 0;
  let lyricCount = 0;
  let transformCount = 0;

  if (Array.isArray(payload.tracks)) {
    for (const t of payload.tracks) {
      if (t && typeof t.id === 'string' && typeof t.title === 'string') {
        await saveTrack(t);
        trackCount++;
      }
    }
  }
  if (Array.isArray(payload.lyrics)) {
    for (const l of payload.lyrics) {
      if (l && typeof l.trackId === 'string' && typeof l.lrc === 'string') {
        await saveLyric(l);
        lyricCount++;
      }
    }
  }
  if (Array.isArray(payload.transforms)) {
    for (const tr of payload.transforms) {
      if (tr && typeof tr.cacheKey === 'string' && Array.isArray(tr.lines)) {
        await saveTransform(tr);
        transformCount++;
      }
    }
  }
  if (Array.isArray(payload.alignments)) {
    for (const al of payload.alignments) {
      if (al && typeof al.trackId === 'string' && Array.isArray(al.lineStarts)) {
        await saveAlignment(al);
      }
    }
  }
  if (payload.settings) {
    await saveSettings({
      ...DEFAULT_SETTINGS,
      ...payload.settings,
      theme: {
        ...DEFAULT_SETTINGS.theme,
        ...(payload.settings.theme || {}),
      },
    });
  }

  return {tracks: trackCount, lyrics: lyricCount, transforms: transformCount};
}

export async function clearLyricTransforms(): Promise<void> {
  await runTx(STORE_TRANSFORMS, 'readwrite', (s) => s.clear());
}
