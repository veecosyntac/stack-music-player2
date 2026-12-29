// Persistent Audio Storage for STACK
// - Primary: Origin Private File System (OPFS) under `stack-audio/` keyed by trackId
// - Fallback: IndexedDB (`audioBlobs` store in `stack-lyric-db` v4) when OPFS is unavailable
// - Zero startup RAM spikes: lists keys only, lazily reads single active audio file on demand

const OPFS_DIR_NAME = 'stack-audio';
const DB_NAME = 'stack-lyric-db';
const DB_VERSION = 4;
const STORE_AUDIO_BLOBS = 'audioBlobs';

export type AudioStorageBackend = 'opfs' | 'idb';

export interface StorageQuotaInfo {
  usageBytes: number;
  quotaBytes: number;
  availableBytes: number;
  persisted: boolean;
  backend: AudioStorageBackend;
  storedTrackCount: number;
}

export interface StoredAudioSaveResult {
  ok: boolean;
  backend?: AudioStorageBackend;
  quotaExceeded?: boolean;
  error?: string;
}

function sanitizeKey(trackId: string): string {
  return trackId.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export function isQuotaError(err: unknown): boolean {
  if (!err) return false;
  if (typeof DOMException !== 'undefined' && err instanceof DOMException) {
    if (
      err.name === 'QuotaExceededError' ||
      err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      err.code === 22 ||
      err.code === 1014
    ) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /quota|storage limit|no space|disk full/i.test(msg);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

let cachedOpfsSupport: boolean | null = null;

async function getOpfsAudioDir(create = false): Promise<FileSystemDirectoryHandle | null> {
  if (cachedOpfsSupport === false) return null;
  if (
    typeof navigator === 'undefined' ||
    !navigator.storage ||
    typeof navigator.storage.getDirectory !== 'function'
  ) {
    cachedOpfsSupport = false;
    return null;
  }

  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(OPFS_DIR_NAME, {create});
    cachedOpfsSupport = true;
    return dir;
  } catch (err) {
    if (!create && err instanceof DOMException && err.name === 'NotFoundError') {
      cachedOpfsSupport = true;
      return null;
    }
    if (create) {
      cachedOpfsSupport = false;
    }
    return null;
  }
}

export async function detectAudioBackend(): Promise<AudioStorageBackend> {
  const dir = await getOpfsAudioDir(true);
  return dir ? 'opfs' : 'idb';
}

// -----------------------------------------------------------------------------
// IndexedDB Fallback Helpers (only used if OPFS is unavailable)
// -----------------------------------------------------------------------------

interface StoredAudioBlobRecord {
  trackId: string;
  blob: Blob;
  mimeType: string;
  size: number;
  updatedAt: number;
}

function openAudioFallbackDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('tracks')) db.createObjectStore('tracks', {keyPath: 'id'});
      if (!db.objectStoreNames.contains('lyrics')) db.createObjectStore('lyrics', {keyPath: 'trackId'});
      if (!db.objectStoreNames.contains('transforms')) {
        const s = db.createObjectStore('transforms', {keyPath: 'cacheKey'});
        s.createIndex('byTrackId', 'trackId', {unique: false});
      }
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', {keyPath: 'key'});
      if (!db.objectStoreNames.contains('customCovers')) db.createObjectStore('customCovers', {keyPath: 'trackId'});
      if (!db.objectStoreNames.contains('embeddedCovers')) db.createObjectStore('embeddedCovers', {keyPath: 'trackId'});
      if (!db.objectStoreNames.contains('alignments')) db.createObjectStore('alignments', {keyPath: 'trackId'});
      if (!db.objectStoreNames.contains(STORE_AUDIO_BLOBS)) {
        db.createObjectStore(STORE_AUDIO_BLOBS, {keyPath: 'trackId'});
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbSaveAudioBlob(trackId: string, blob: Blob, mimeType: string): Promise<void> {
  const db = await openAudioFallbackDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_AUDIO_BLOBS, 'readwrite');
    const store = tx.objectStore(STORE_AUDIO_BLOBS);
    const rec: StoredAudioBlobRecord = {
      trackId,
      blob,
      mimeType,
      size: blob.size,
      updatedAt: Date.now(),
    };
    const req = store.put(rec);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGetAudioBlob(trackId: string): Promise<Blob | null> {
  try {
    const db = await openAudioFallbackDb();
    return await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(STORE_AUDIO_BLOBS, 'readonly');
      const req = tx.objectStore(STORE_AUDIO_BLOBS).get(trackId);
      req.onsuccess = () => {
        const rec = req.result as StoredAudioBlobRecord | undefined;
        resolve(rec?.blob ?? null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbDeleteAudioBlob(trackId: string): Promise<void> {
  try {
    const db = await openAudioFallbackDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_AUDIO_BLOBS, 'readwrite');
      const req = tx.objectStore(STORE_AUDIO_BLOBS).delete(trackId);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

async function idbListAudioKeys(): Promise<string[]> {
  try {
    const db = await openAudioFallbackDb();
    return await new Promise<string[]>((resolve) => {
      const tx = db.transaction(STORE_AUDIO_BLOBS, 'readonly');
      const req = tx.objectStore(STORE_AUDIO_BLOBS).getAllKeys();
      req.onsuccess = () => {
        const keys = Array.isArray(req.result) ? req.result.map(String) : [];
        resolve(keys);
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

async function idbClearAudioBlobs(): Promise<void> {
  try {
    const db = await openAudioFallbackDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_AUDIO_BLOBS, 'readwrite');
      const req = tx.objectStore(STORE_AUDIO_BLOBS).clear();
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

// -----------------------------------------------------------------------------
// Public OPFS-first Audio Storage API
// -----------------------------------------------------------------------------

export async function saveStoredAudio(
  trackId: string,
  fileOrBlob: File | Blob,
): Promise<StoredAudioSaveResult> {
  const fileKey = sanitizeKey(trackId);
  const opfsDir = await getOpfsAudioDir(true);

  if (opfsDir) {
    try {
      const handle = await opfsDir.getFileHandle(fileKey, {create: true});
      const writable = await handle.createWritable();
      try {
        await writable.write(fileOrBlob);
        await writable.close();
      } catch (writeErr) {
        await writable.abort().catch(() => {});
        throw writeErr;
      }
      return {ok: true, backend: 'opfs'};
    } catch (err) {
      if (isQuotaError(err)) {
        // Attempt removing any partial file cleanly
        await opfsDir.removeEntry(fileKey).catch(() => {});
        return {
          ok: false,
          quotaExceeded: true,
          error: 'Storage quota exceeded while saving audio.',
        };
      }
      // Fall back to IndexedDB if OPFS write isn't supported in this browser context
    }
  }

  try {
    await idbSaveAudioBlob(trackId, fileOrBlob, fileOrBlob.type || 'audio/mpeg');
    return {ok: true, backend: 'idb'};
  } catch (err) {
    if (isQuotaError(err)) {
      return {
        ok: false,
        quotaExceeded: true,
        error: 'Storage quota exceeded while saving audio.',
      };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to save audio locally.',
    };
  }
}

/**
 * Lazily reads a single track's audio File/Blob from OPFS (or IndexedDB fallback).
 * Call only when playing/selecting a track to avoid loading 30+ songs into RAM.
 */
export async function loadStoredAudioBlob(trackId: string): Promise<File | Blob | null> {
  const fileKey = sanitizeKey(trackId);
  const opfsDir = await getOpfsAudioDir(false);
  if (opfsDir) {
    try {
      const handle = await opfsDir.getFileHandle(fileKey, {create: false});
      const file = await handle.getFile();
      if (file && file.size > 0) return file;
    } catch {
      // Check IDB fallback below
    }
  }
  return idbGetAudioBlob(trackId);
}

/**
 * Lightweight startup check: lists stored track IDs without reading audio bytes into memory.
 */
export async function listStoredAudioTrackIds(): Promise<Set<string>> {
  const ids = new Set<string>();
  const opfsDir = await getOpfsAudioDir(false);
  if (opfsDir) {
    try {
      // Use async iterator over OPFS directory entries (names only, zero blob reads)
      const iterDir = opfsDir as unknown as AsyncIterable<[string, FileSystemHandle]>;
      for await (const [name, handle] of iterDir) {
        if (handle.kind === 'file') ids.add(name);
      }
    } catch {
      // fallback to IDB list
    }
  }
  const idbKeys = await idbListAudioKeys();
  for (const k of idbKeys) ids.add(sanitizeKey(k));
  return ids;
}

export async function deleteStoredAudio(trackId: string): Promise<void> {
  const fileKey = sanitizeKey(trackId);
  const opfsDir = await getOpfsAudioDir(false);
  if (opfsDir) {
    await opfsDir.removeEntry(fileKey).catch(() => {});
  }
  await idbDeleteAudioBlob(trackId);
}

export async function clearAllStoredAudio(): Promise<void> {
  const opfsDir = await getOpfsAudioDir(false);
  if (opfsDir) {
    try {
      const names: string[] = [];
      const iterDir = opfsDir as unknown as AsyncIterable<[string, FileSystemHandle]>;
      for await (const [name] of iterDir) {
        names.push(name);
      }
      for (const name of names) {
        await opfsDir.removeEntry(name).catch(() => {});
      }
    } catch {
      // ignore
    }
  }
  await idbClearAudioBlobs();
}

export function trackMatchesStoredAudioKey(trackId: string, storedKeys: Set<string>): boolean {
  return storedKeys.has(trackId) || storedKeys.has(sanitizeKey(trackId));
}

// -----------------------------------------------------------------------------
// StorageManager Persistence & Quota Estimation
// -----------------------------------------------------------------------------

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage) return false;
    if (typeof navigator.storage.persisted === 'function') {
      const already = await navigator.storage.persisted();
      if (already) return true;
    }
    if (typeof navigator.storage.persist === 'function') {
      return await navigator.storage.persist();
    }
    return false;
  } catch {
    return false;
  }
}

export async function getStorageQuotaEstimate(): Promise<StorageQuotaInfo> {
  const [backend, keys] = await Promise.all([detectAudioBackend(), listStoredAudioTrackIds()]);
  let usageBytes = 0;
  let quotaBytes = 0;
  let persisted = false;

  try {
    if (typeof navigator !== 'undefined' && navigator.storage) {
      if (typeof navigator.storage.estimate === 'function') {
        const est = await navigator.storage.estimate();
        usageBytes = est.usage ?? 0;
        quotaBytes = est.quota ?? 0;
      }
      if (typeof navigator.storage.persisted === 'function') {
        persisted = await navigator.storage.persisted();
      }
    }
  } catch {
    // ignore
  }

  return {
    usageBytes,
    quotaBytes,
    availableBytes: Math.max(0, quotaBytes - usageBytes),
    persisted,
    backend,
    storedTrackCount: keys.size,
  };
}
