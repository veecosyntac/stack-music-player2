import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  EyeOff,
  Languages,
  Maximize2,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import {
  AppSettings,
  CacheExportPayload,
  DEFAULT_SETTINGS,
  DrawerTab,
  HostedPlaylistPayload,
  ImportProgress,
  LoopMode,
  StoredLyricRecord,
  TextTransformMode,
  ThemeSettings,
  TrackMeta,
} from './types';
import {
  applyTransformedLines,
  exportLinesToElrc,
  exportLinesToLrc,
  findActiveLineIndex,
  findActiveWordIndex,
  formatTimecode,
  hashString,
  parseLyrics,
} from './utils/lrcParser';
import {detectScriptSummary, offlineTransliterate} from './utils/transliterate';
import {
  clearAllCustomCovers,
  clearLyricTransforms,
  countCustomCovers,
  deleteCustomCover,
  deleteLyric,
  deleteTagOverride,
  deleteTrackRecord,
  exportFullCache,
  getAllLyrics,
  getAllTracks,
  getAllTransforms,
  getCustomCover,
  getEmbeddedCover,
  getTagOverridesMap,
  getTransform,
  importFullCache,
  loadSettings,
  makeTransformCacheKey,
  saveCustomCover,
  saveEmbeddedCover,
  saveLyric,
  savePlaylistMeta,
  saveSettings,
  saveTagOverride,
  saveTrack,
  saveTransform,
} from './utils/db';
import {
  StorageQuotaInfo,
  clearAllStoredAudio,
  deleteStoredAudio,
  getStorageQuotaEstimate,
  listStoredAudioTrackIds,
  loadStoredAudioBlob,
  requestPersistentStorage,
  saveStoredAudio,
  trackMatchesStoredAudioKey,
} from './utils/audioStorage';
import {isMeaningfulTag, parseID3FromFile, pickBestArtist} from './utils/id3Parser';
import {clearCoverVerification, invalidateMediaSessionDataUrlCache, resizeCoverToBlob} from './utils/coverArt';
import {
  computePortraitSplitTime,
  findPortraitSmartSplitIndex,
  shouldPortraitSmartSplit,
} from './utils/posterLayout';
import {useMediaSession} from './hooks/useMediaSession';
import {useLyricPiP} from './hooks/useLyricPiP';
import {DEMO_TRACK_ID, DEMO_TRACKS, generatePreviewWavUrl} from './utils/demoTracks';
import {LyricStage} from './components/LyricStage';
import {ControlDrawer} from './components/ControlDrawer';
import {LibraryTab} from './components/drawer/LibraryTab';
import {SourcesTab} from './components/drawer/SourcesTab';
import {TimingTab} from './components/drawer/TimingTab';
import {StyleTab} from './components/drawer/StyleTab';
import {TagsTab} from './components/drawer/TagsTab';
import {SettingsTab} from './components/drawer/SettingsTab';
import {OfflineIndicator} from './components/OfflineIndicator';
import {PWAInstallButton} from './components/PWAInstallButton';
import {
  loadLocalGeminiKey,
  transformLyricsDirectWithGemini,
} from './utils/geminiClient';

function isLightHex(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return false;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.56;
}

function cleanFileNameToMeta(fileName: string): {title: string; artist: string} {
  const base = fileName.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  const parts = base.split(/\s+-\s+/);
  if (parts.length >= 2) {
    return {artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim()};
  }
  return {title: base || 'Untitled Track', artist: 'Unknown Artist'};
}

function isSafeMediaUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return true;
  if (/^https?:\/\//i.test(trimmed)) return true;
  return false;
}

const IMPORT_CONCURRENCY = 2;
const AUDIO_FILE_REGEX = /\.(mp3|wav|flac|m4a|ogg|aac|opus|webm)$/i;

function isAudioFile(file: File): boolean {
  return file.type.startsWith('audio/') || AUDIO_FILE_REGEX.test(file.name);
}

function normalizeMatchValue(value?: string): string {
  return (value ?? '').trim().toLowerCase();
}

function stripFileExtension(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '').trim();
}

function probeAudioDuration(file: File): Promise<number> {
  const probeUrl = URL.createObjectURL(file);
  return new Promise<number>((resolve) => {
    const temp = new Audio();
    temp.preload = 'metadata';
    temp.src = probeUrl;
    let settled = false;
    const finish = (val: number) => {
      if (settled) return;
      settled = true;
      temp.removeAttribute('src');
      temp.load();
      URL.revokeObjectURL(probeUrl);
      resolve(val);
    };
    temp.onloadedmetadata = () => finish(Number.isFinite(temp.duration) ? temp.duration : 0);
    temp.onerror = () => finish(0);
    window.setTimeout(() => finish(0), 1500);
  });
}

function findMissingAudioMatch(
  tracks: TrackMeta[],
  hasAudioUrlMap: Record<string, boolean>,
  claimedIds: Set<string>,
  candidate: {
    id: string;
    fileName: string;
    parsedTitle: string;
    id3Title?: string;
    artist?: string;
  },
): TrackMeta | undefined {
  const missingLocal = tracks.filter((t) => {
    if (t.isDemo) return false;
    if (t.audioStorage === 'remote' || Boolean(t.remoteAudioUrl)) return false;
    if (hasAudioUrlMap[t.id]) return false;
    if (claimedIds.has(t.id)) return false;
    return true;
  });

  if (missingLocal.length === 0) return undefined;

  const normId = normalizeMatchValue(candidate.id);
  const normFileName = normalizeMatchValue(candidate.fileName);
  const normBaseName = normalizeMatchValue(stripFileExtension(candidate.fileName));
  const titleCandidates = new Set(
    [candidate.id3Title, candidate.parsedTitle, normBaseName]
      .map((s) => normalizeMatchValue(s))
      .filter(Boolean),
  );
  const normArtist = normalizeMatchValue(candidate.artist);

  // 1. Exact ID match (case-insensitive)
  const byId = missingLocal.find((t) => normalizeMatchValue(t.id) === normId);
  if (byId) return byId;

  // 2. Exact filename match (case-insensitive)
  if (normFileName) {
    const byFileName = missingLocal.find((t) => {
      const tf = normalizeMatchValue(t.fileName);
      return Boolean(tf) && tf === normFileName;
    });
    if (byFileName) return byFileName;
  }

  // 3. Exact title / originalTitle match (case-insensitive), preferring matching artist on ties
  const byTitle = missingLocal.filter((t) => {
    const titles = [t.title, t.originalTitle]
      .map((s) => normalizeMatchValue(s))
      .filter(Boolean);
    return titles.some((tt) => titleCandidates.has(tt));
  });
  if (byTitle.length === 1) return byTitle[0];
  if (byTitle.length > 1) {
    if (normArtist) {
      const artistMatch = byTitle.find((t) => {
        const artists = [t.artist, t.originalArtist]
          .map((s) => normalizeMatchValue(s))
          .filter(Boolean);
        return artists.includes(normArtist);
      });
      if (artistMatch) return artistMatch;
    }
    return byTitle[0];
  }

  return undefined;
}

export default function App() {
  const rootRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const progressFillRef = useRef<HTMLDivElement>(null);
  const timeTextRef = useRef<HTMLSpanElement>(null);
  const audioUrlsRef = useRef<Record<string, string>>({});
  const activeLocalAudioRef = useRef<{trackId: string; url: string} | null>(null);
  const coverUrlsRef = useRef<Record<string, string>>({});
  const leadInTimerRef = useRef<number | null>(null);
  const tapSyncAdvanceTimerRef = useRef<number | null>(null);

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [tracks, setTracks] = useState<TrackMeta[]>(() => DEMO_TRACKS.map((d) => d.meta));
  const [lyricsMap, setLyricsMap] = useState<Record<string, StoredLyricRecord>>(() => {
    const init: Record<string, StoredLyricRecord> = {};
    for (const d of DEMO_TRACKS) {
      init[d.meta.id] = {
        trackId: d.meta.id,
        lrc: d.lrc,
        source: 'Built-In Preview',
        updatedAt: d.meta.addedAt,
      };
    }
    return init;
  });
  const [activeTrackId, setActiveTrackId] = useState<string>(DEMO_TRACK_ID);
  const [hasAudioUrlMap, setHasAudioUrlMap] = useState<Record<string, boolean>>({});
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [storageQuota, setStorageQuota] = useState<StorageQuotaInfo | null>(null);
  const [coverUrlMap, setCoverUrlMap] = useState<Record<string, string>>({});
  const [coverMetaMap, setCoverMetaMap] = useState<
    Record<string, {mimeType: string; source: 'custom' | 'embedded'}>
  >({});
  const [customCoverCount, setCustomCoverCount] = useState(0);
  const [mediaSyncVersion, setMediaSyncVersion] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [lyricClock, setLyricClock] = useState(0); // Only updated when word/line changes or scrubbing
  const [timingOffsetSec, setTimingOffsetSec] = useState(0);
  const [duration, setDuration] = useState(DEMO_TRACKS[0].meta.duration);
  const [shuffle, setShuffle] = useState(false);
  const [loopMode, setLoopMode] = useState<LoopMode>('all');

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('library');
  const [cleanCapture, setCleanCapture] = useState(false);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isFallbackFullscreen, setIsFallbackFullscreen] = useState(false);
  const [leadInCountdown, setLeadInCountdown] = useState<number | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // On-screen Tap Word to Sync state
  const [tapSyncActive, setTapSyncActive] = useState(false);
  const [tapSyncLineIdx, setTapSyncLineIdx] = useState(0);
  const [tapSyncDrafts, setTapSyncDrafts] = useState<Record<number, Record<number, number>>>({});
  const [tapSyncUndoStack, setTapSyncUndoStack] = useState<
    Array<{lineIdx: number; wordIdx: number; prevTime?: number}>
  >([]);

  const [transformMode, setTransformMode] = useState<TextTransformMode>('original');
  const [transformLines, setTransformLines] = useState<string[] | null>(null);
  const [transformBusy, setTransformBusy] = useState(false);
  const [transformError, setTransformError] = useState<string | null>(null);
  const [transformCacheCount, setTransformCacheCount] = useState(0);

  const showToast = useCallback((msg: string, durationMs = 2600) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, durationMs);
  }, []);

  // Safely replace or clear a track's cover blob: URL without ever revoking an active URL prematurely
  const setTrackCoverBlob = useCallback(
    (trackId: string, blob: Blob | null, mimeType?: string, source?: 'custom' | 'embedded') => {
      const prevUrl = coverUrlsRef.current[trackId];
      if (!blob) {
        delete coverUrlsRef.current[trackId];
        setCoverUrlMap((prev) => {
          const next = {...prev};
          delete next[trackId];
          return next;
        });
        setCoverMetaMap((prev) => {
          const next = {...prev};
          delete next[trackId];
          return next;
        });
        if (prevUrl) {
          clearCoverVerification(prevUrl);
          // Defer revoke by one frame so current <img> / MediaSession transitions cleanly
          window.setTimeout(() => URL.revokeObjectURL(prevUrl), 250);
        }
        return;
      }

      const nextUrl = URL.createObjectURL(blob);
      coverUrlsRef.current[trackId] = nextUrl;
      setCoverUrlMap((prev) => ({...prev, [trackId]: nextUrl}));
      setCoverMetaMap((prev) => ({
        ...prev,
        [trackId]: {mimeType: mimeType || blob.type || 'image/jpeg', source: source || 'custom'},
      }));
      if (prevUrl && prevUrl !== nextUrl) {
        clearCoverVerification(prevUrl);
        window.setTimeout(() => URL.revokeObjectURL(prevUrl), 250);
      }
    },
    [],
  );

  const hydrateTrackCover = useCallback(
    async (trackId: string) => {
      const custom = await getCustomCover(trackId);
      if (custom?.blob) {
        setTrackCoverBlob(trackId, custom.blob, custom.mimeType, 'custom');
        return;
      }
      const embedded = await getEmbeddedCover(trackId);
      if (embedded?.blob) {
        setTrackCoverBlob(trackId, embedded.blob, embedded.mimeType, 'embedded');
        return;
      }
      setTrackCoverBlob(trackId, null);
    },
    [setTrackCoverBlob],
  );

  const refreshStorageQuota = useCallback(async () => {
    const info = await getStorageQuotaEstimate();
    setStorageQuota(info);
  }, []);

  const revokeLazyLocalAudio = useCallback((exceptTrackId?: string) => {
    const active = activeLocalAudioRef.current;
    if (!active) return;
    if (exceptTrackId && active.trackId === exceptTrackId) return;
    delete audioUrlsRef.current[active.trackId];
    activeLocalAudioRef.current = null;
    const staleUrl = active.url;
    window.setTimeout(() => URL.revokeObjectURL(staleUrl), 250);
  }, []);

  const ensureAudioUrlForTrack = useCallback(
    async (track: TrackMeta): Promise<string> => {
      if (track.isDemo) {
        return audioUrlsRef.current[track.id] || '';
      }
      if (track.remoteAudioUrl && isSafeMediaUrl(track.remoteAudioUrl)) {
        return track.remoteAudioUrl;
      }
      if (activeLocalAudioRef.current?.trackId === track.id) {
        return activeLocalAudioRef.current.url;
      }
      const blob = await loadStoredAudioBlob(track.id);
      if (!blob) return '';
      const nextUrl = URL.createObjectURL(blob);
      const prev = activeLocalAudioRef.current;
      activeLocalAudioRef.current = {trackId: track.id, url: nextUrl};
      audioUrlsRef.current[track.id] = nextUrl;
      if (prev && prev.url !== nextUrl) {
        delete audioUrlsRef.current[prev.trackId];
        window.setTimeout(() => URL.revokeObjectURL(prev.url), 250);
      }
      return nextUrl;
    },
    [],
  );

  // Load persisted IndexedDB state, OPFS key manifest (no blob reads!), localStorage text overrides, covers & demo WAV preview URLs
  useEffect(() => {
    let cancelled = false;

    const demoUrls: Record<string, string> = {};
    for (const demo of DEMO_TRACKS) {
      demoUrls[demo.meta.id] = generatePreviewWavUrl(demo.meta.duration, demo.bpm);
    }
    audioUrlsRef.current = {...demoUrls};
    setHasAudioUrlMap((prev) => {
      const next = {...prev};
      for (const id of Object.keys(demoUrls)) next[id] = true;
      return next;
    });

    (async () => {
      // Request persistent storage silently once per session to guard 30+ song libraries against eviction
      void requestPersistentStorage();

      const [storedSettings, storedTracks, storedLyrics, storedTransforms, coverCnt, storedAudioKeys] =
        await Promise.all([
          loadSettings(),
          getAllTracks(),
          getAllLyrics(),
          getAllTransforms(),
          countCustomCovers(),
          listStoredAudioTrackIds(),
        ]);
      if (cancelled) return;

      setSettings(storedSettings);
      setTransformCacheCount(storedTransforms.length);
      setCustomCoverCount(coverCnt);

      const overrides = getTagOverridesMap();
      const mergedTracks = (() => {
        const map = new Map<string, TrackMeta>();
        for (const d of DEMO_TRACKS) {
          const ov = overrides[d.meta.id];
          map.set(
            d.meta.id,
            ov
              ? {
                  ...d.meta,
                  title: ov.title ?? d.meta.title,
                  artist: ov.artist ?? d.meta.artist,
                  album: ov.album ?? d.meta.album,
                  year: ov.year ?? d.meta.year,
                  hasCustomCover: ov.hasCustomCover,
                }
              : d.meta,
          );
        }
        for (const s of storedTracks) {
          const hasRemote = Boolean(s.remoteAudioUrl && isSafeMediaUrl(s.remoteAudioUrl));
          const hasLocalStored = trackMatchesStoredAudioKey(s.id, storedAudioKeys);
          map.set(s.id, {
            ...s,
            hasStoredAudio: hasLocalStored,
            audioStorage: hasRemote
              ? 'remote'
              : hasLocalStored
                ? s.audioStorage === 'idb'
                  ? 'idb'
                  : 'opfs'
                : 'none',
          });
        }
        return Array.from(map.values()).sort((a, b) => a.addedAt - b.addedAt);
      })();

      setTracks(mergedTracks);
      savePlaylistMeta(mergedTracks);

      setHasAudioUrlMap(() => {
        const next: Record<string, boolean> = {};
        for (const t of mergedTracks) {
          if (t.isDemo && demoUrls[t.id]) {
            next[t.id] = true;
          } else if (t.remoteAudioUrl && isSafeMediaUrl(t.remoteAudioUrl)) {
            next[t.id] = true;
          } else if (trackMatchesStoredAudioKey(t.id, storedAudioKeys)) {
            next[t.id] = true;
          }
        }
        return next;
      });

      // Hydrate covers (custom override first, then embedded APIC art) without revoking active blob URLs
      await Promise.all(mergedTracks.map((t) => hydrateTrackCover(t.id)));

      if (storedLyrics.length > 0) {
        setLyricsMap((prev) => {
          const next = {...prev};
          for (const rec of storedLyrics) next[rec.trackId] = rec;
          return next;
        });
      }
      await refreshStorageQuota();
      setMediaSyncVersion((v) => v + 1);
    })();

    return () => {
      cancelled = true;
      for (const url of Object.values(audioUrlsRef.current)) {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      }
      if (activeLocalAudioRef.current?.url.startsWith('blob:')) {
        URL.revokeObjectURL(activeLocalAudioRef.current.url);
      }
      activeLocalAudioRef.current = null;
      for (const url of Object.values(coverUrlsRef.current)) {
        URL.revokeObjectURL(url);
      }
      if (leadInTimerRef.current !== null) {
        window.clearTimeout(leadInTimerRef.current);
      }
      if (tapSyncAdvanceTimerRef.current !== null) {
        window.clearTimeout(tapSyncAdvanceTimerRef.current);
      }
    };
  }, [hydrateTrackCover, refreshStorageQuota]);

  // Keep <meta name="theme-color"> synced to background for Android Chrome toolbar cohesion
  useEffect(() => {
    const color = settings.theme.chromaEnabled
      ? settings.theme.chromaColor
      : settings.theme.bgColor;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', color);
  }, [settings.theme.bgColor, settings.theme.chromaColor, settings.theme.chromaEnabled]);

  const activeTrack = useMemo(
    () => tracks.find((t) => t.id === activeTrackId) || tracks[0] || DEMO_TRACKS[0].meta,
    [tracks, activeTrackId],
  );

  const activeLyricRecord = lyricsMap[activeTrack.id];
  const activeLrcText = activeLyricRecord?.lrc || '';

  const baseLines = useMemo(
    () => parseLyrics(activeLrcText, activeTrack.duration || duration),
    [activeLrcText, activeTrack.duration, duration],
  );

  const displayedLines = useMemo(() => {
    if (transformMode === 'original' || baseLines.length === 0) return baseLines;
    if (transformMode === 'romanize-offline') {
      return applyTransformedLines(
        baseLines,
        baseLines.map((l) => offlineTransliterate(l.text)),
      );
    }
    if (transformLines && transformLines.length === baseLines.length) {
      return applyTransformedLines(baseLines, transformLines);
    }
    return baseLines;
  }, [baseLines, transformLines, transformMode]);

  const scriptHint = useMemo(() => {
    const sample = baseLines.slice(0, 8).map((l) => l.text).join(' ');
    return detectScriptSummary(sample);
  }, [baseLines]);

  // Reset per-track transform, live offset & tap-sync drafts when track changes
  useEffect(() => {
    setTransformError(null);
    setTransformLines(null);
    setTransformMode('original');
    setTimingOffsetSec(0);
    setTapSyncActive(false);
    setTapSyncLineIdx(0);
    setTapSyncDrafts({});
    setTapSyncUndoStack([]);
    if (tapSyncAdvanceTimerRef.current !== null) {
      window.clearTimeout(tapSyncAdvanceTimerRef.current);
      tapSyncAdvanceTimerRef.current = null;
    }
  }, [activeTrack.id]);

  // Lazily attach audio src for ONLY the active track (keeps RAM flat across 30+ songs)
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    let cancelled = false;

    const resetUiForTrack = () => {
      setDuration(activeTrack.duration || 0);
      setLyricClock(0);
      if (progressFillRef.current) progressFillRef.current.style.transform = 'scaleX(0)';
      if (timeTextRef.current) timeTextRef.current.textContent = '0:00';
    };

    const attachUrl = (url: string) => {
      if (audio.src !== url) {
        audio.src = url;
        audio.load();
        resetUiForTrack();
      }
    };

    if (activeTrack.isDemo) {
      revokeLazyLocalAudio();
      const demoUrl = audioUrlsRef.current[activeTrack.id];
      if (demoUrl) {
        attachUrl(demoUrl);
      } else {
        audio.removeAttribute('src');
        audio.load();
        setIsPlaying(false);
        resetUiForTrack();
      }
      return;
    }

    if (activeTrack.remoteAudioUrl && isSafeMediaUrl(activeTrack.remoteAudioUrl)) {
      revokeLazyLocalAudio();
      attachUrl(activeTrack.remoteAudioUrl);
      return;
    }

    // Local persisted audio: read single file lazily from OPFS / IndexedDB fallback
    (async () => {
      const url = await ensureAudioUrlForTrack(activeTrack);
      if (cancelled) return;
      if (url) {
        attachUrl(url);
        setHasAudioUrlMap((prev) => (prev[activeTrack.id] ? prev : {...prev, [activeTrack.id]: true}));
      } else {
        revokeLazyLocalAudio();
        audio.removeAttribute('src');
        audio.load();
        setIsPlaying(false);
        resetUiForTrack();
        setHasAudioUrlMap((prev) => {
          if (!prev[activeTrack.id]) return prev;
          const next = {...prev};
          delete next[activeTrack.id];
          return next;
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeTrack, ensureAudioUrlForTrack, revokeLazyLocalAudio]);

  // 60fps requestAnimationFrame sync loop (minimizes React re-renders strictly to word/line/split changes!)
  useEffect(() => {
    let rafId = 0;
    let lastWordSig = '';
    let lastTimeLabel = '';
    let cachedSplitLineIdx = -1;
    let cachedSplitTime = Number.POSITIVE_INFINITY;
    const smartSplitEnabled = settings.theme.portraitSmartSplit ?? true;

    const tick = () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        const t = audio.currentTime;
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;

        // Direct DOM update for smooth 60fps scrubber bar without React re-render
        if (progressFillRef.current && dur > 0) {
          progressFillRef.current.style.transform = `scaleX(${Math.min(1, Math.max(0, t / dur))})`;
        }

        const formatted = formatTimecode(t);
        if (timeTextRef.current && formatted !== lastTimeLabel) {
          timeTextRef.current.textContent = formatted;
          lastTimeLabel = formatted;
        }

        const effectiveT = t - timingOffsetSec;
        const li = findActiveLineIndex(displayedLines, effectiveT);
        const wi = li >= 0 ? findActiveWordIndex(displayedLines[li], effectiveT) : -1;

        let slideFlag = 0;
        if (li >= 0 && smartSplitEnabled && window.innerHeight > window.innerWidth * 1.15) {
          if (li !== cachedSplitLineIdx) {
            cachedSplitLineIdx = li;
            const line = displayedLines[li];
            const rawWords = line.words.map((w) => w.text);
            if (shouldPortraitSmartSplit(rawWords, line.text, true)) {
              const splitIdx = findPortraitSmartSplitIndex(rawWords);
              cachedSplitTime = computePortraitSplitTime(
                line.words,
                splitIdx,
                line.time,
                line.endTime,
                line.hasWordSync,
              );
            } else {
              cachedSplitTime = Number.POSITIVE_INFINITY;
            }
          }
          if (effectiveT >= cachedSplitTime) slideFlag = 1;
        }

        const sig = `${li}:${wi}:${slideFlag}`;
        if (sig !== lastWordSig) {
          lastWordSig = sig;
          setLyricClock(t);
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    if (isPlaying) {
      rafId = requestAnimationFrame(tick);
    }
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, displayedLines, duration, settings.theme.portraitSmartSplit, timingOffsetSec]);

  // Cancel lead-in if paused or toggled
  const clearLeadIn = useCallback(() => {
    if (leadInTimerRef.current !== null) {
      window.clearTimeout(leadInTimerRef.current);
      leadInTimerRef.current = null;
    }
    setLeadInCountdown(null);
  }, []);

  const togglePlay = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio) return;

    if (leadInCountdown !== null) {
      clearLeadIn();
      return;
    }

    let resolvedUrl =
      audioUrlsRef.current[activeTrack.id] ||
      (activeTrack.remoteAudioUrl && isSafeMediaUrl(activeTrack.remoteAudioUrl)
        ? activeTrack.remoteAudioUrl
        : '');
    if (!resolvedUrl) {
      resolvedUrl = await ensureAudioUrlForTrack(activeTrack);
      if (resolvedUrl && audio.src !== resolvedUrl) {
        audio.src = resolvedUrl;
        audio.load();
      }
    }

    if (!resolvedUrl) {
      setDrawerTab('library');
      setDrawerOpen(true);
      showToast('Re-add this local audio file to resume playback.');
      return;
    }

    if (!audio.paused) {
      audio.pause();
      setIsPlaying(false);
      return;
    }

    // Optional 2-Second Lead-In when starting playback in Clean Capture Mode
    if (cleanCapture && settings.theme.leadInEnabled && audio.currentTime < 0.25) {
      setLeadInCountdown(2);
      leadInTimerRef.current = window.setTimeout(() => {
        setLeadInCountdown(1);
        leadInTimerRef.current = window.setTimeout(async () => {
          setLeadInCountdown(null);
          leadInTimerRef.current = null;
          try {
            await audio.play();
            setIsPlaying(true);
          } catch {
            setIsPlaying(false);
          }
        }, 1000);
      }, 1000);
      return;
    }

    try {
      await audio.play();
      setIsPlaying(true);
    } catch {
      showToast('Tap Play again to start audio playback.');
    }
  }, [activeTrack, cleanCapture, clearLeadIn, ensureAudioUrlForTrack, leadInCountdown, settings.theme.leadInEnabled, showToast]);

  const handleSelectTrack = useCallback(
    (id: string, autoPlay = false) => {
      clearLeadIn();
      setActiveTrackId(id);
      const target = tracks.find((t) => t.id === id);
      if (autoPlay && target && hasAudioUrlMap[id]) {
        void (async () => {
          const url = await ensureAudioUrlForTrack(target);
          const audio = audioRef.current;
          if (!url || !audio) return;
          if (audio.src !== url) {
            audio.src = url;
            audio.load();
          }
          audio.play().then(() => setIsPlaying(true)).catch(() => {});
        })();
      } else {
        setIsPlaying(false);
      }
    },
    [clearLeadIn, ensureAudioUrlForTrack, hasAudioUrlMap, tracks],
  );

  const handleStepTrack = useCallback(
    (dir: 1 | -1) => {
      if (tracks.length === 0) return;
      const idx = tracks.findIndex((t) => t.id === activeTrack.id);
      let nextIdx = idx;
      if (shuffle && tracks.length > 1) {
        while (nextIdx === idx) {
          nextIdx = Math.floor(Math.random() * tracks.length);
        }
      } else {
        nextIdx = (idx + dir + tracks.length) % tracks.length;
      }
      handleSelectTrack(tracks[nextIdx].id, isPlaying);
    },
    [activeTrack.id, handleSelectTrack, isPlaying, shuffle, tracks],
  );

  const handleAudioEnded = useCallback(() => {
    const audio = audioRef.current;
    if (loopMode === 'one' && audio) {
      audio.currentTime = 0;
      setLyricClock(0);
      audio.play().catch(() => {});
      return;
    }
    if (tracks.length > 1 && (loopMode === 'all' || shuffle)) {
      handleStepTrack(1);
      return;
    }
    const idx = tracks.findIndex((t) => t.id === activeTrack.id);
    if (idx < tracks.length - 1) {
      handleStepTrack(1);
    } else {
      setIsPlaying(false);
    }
  }, [activeTrack.id, handleStepTrack, loopMode, shuffle, tracks]);

  const handleSeek = useCallback(
    (fraction: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
      if (dur <= 0) return;
      const clamped = Math.max(0, Math.min(dur, fraction * dur));
      audio.currentTime = clamped;
      setLyricClock(clamped);
      if (progressFillRef.current) {
        progressFillRef.current.style.transform = `scaleX(${clamped / dur})`;
      }
      if (timeTextRef.current) {
        timeTextRef.current.textContent = formatTimecode(clamped);
      }
      setMediaSyncVersion((v) => v + 1);
    },
    [duration],
  );

  const handleSeekToSeconds = useCallback(
    (seconds: number, fastSeek?: boolean) => {
      const audio = audioRef.current;
      if (!audio) return;
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
      const clamped =
        Number.isFinite(dur) && dur > 0
          ? Math.max(0, Math.min(dur, seconds))
          : Math.max(0, seconds);
      if (fastSeek && typeof audio.fastSeek === 'function') {
        audio.fastSeek(clamped);
      } else {
        audio.currentTime = clamped;
      }
      setLyricClock(clamped);
      if (progressFillRef.current && dur > 0) {
        progressFillRef.current.style.transform = `scaleX(${clamped / dur})`;
      }
      if (timeTextRef.current) {
        timeTextRef.current.textContent = formatTimecode(clamped);
      }
      setMediaSyncVersion((v) => v + 1);
    },
    [duration],
  );

  const getCurrentTime = useCallback(() => audioRef.current?.currentTime || 0, []);
  const getAudioUrl = useCallback(
    () =>
      audioUrlsRef.current[activeTrack.id] ||
      (activeTrack.remoteAudioUrl && isSafeMediaUrl(activeTrack.remoteAudioUrl)
        ? activeTrack.remoteAudioUrl
        : ''),
    [activeTrack.id, activeTrack.remoteAudioUrl],
  );

  const handleStageDoubleTap = useCallback(() => {
    setCleanCapture((prev) => {
      if (prev) {
        clearLeadIn();
        return false;
      }
      return true;
    });
  }, [clearLeadIn]);

  const handlePreviewWord = useCallback(
    (seconds: number) => {
      handleSeekToSeconds(seconds);
      const audio = audioRef.current;
      if (audio && audio.paused && (audioUrlsRef.current[activeTrack.id] || activeTrack.remoteAudioUrl)) {
        audio.play().then(() => setIsPlaying(true)).catch(() => {});
      }
    },
    [activeTrack.id, activeTrack.remoteAudioUrl, handleSeekToSeconds],
  );

  // Sync OS MediaSession metadata, artwork, position state, and hardware/lock-screen controls
  const activeCoverUrl = coverUrlMap[activeTrack.id] || activeTrack.remoteCoverUrl;
  const activeCoverMeta = coverMetaMap[activeTrack.id];
  const {updatePositionState, syncMediaSessionNow} = useMediaSession({
    track: activeTrack,
    isPlaying,
    duration,
    getCurrentTime,
    syncVersion: mediaSyncVersion,
    onPlay: () => {
      const audio = audioRef.current;
      if (audio && audio.paused) void togglePlay();
    },
    onPause: () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        audio.pause();
        setIsPlaying(false);
        setMediaSyncVersion((v) => v + 1);
      }
    },
    onPrev: () => handleStepTrack(-1),
    onNext: () => handleStepTrack(1),
    onSeekTo: handleSeekToSeconds,
  });

  // Floating Picture-in-Picture mini lyric preview (Android Chrome, Samsung Internet Beta, Desktop)
  const {isPiPSupported, isPiPActive, togglePiP} = useLyricPiP({
    audioRef,
    lines: displayedLines,
    getCurrentTime,
    timingOffsetSec,
    theme: settings.theme,
    isPlaying,
    trackTitle: activeTrack.title,
    trackArtist: activeTrack.artist,
    duration,
    onMediaPlay: () => {
      const audio = audioRef.current;
      if (audio && audio.paused) void togglePlay();
    },
    onMediaPause: () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        audio.pause();
        setIsPlaying(false);
        setMediaSyncVersion((v) => v + 1);
      }
    },
    onNotify: showToast,
  });

  // Relink a single audio file directly onto an existing track ID (preserving all lyrics, translations, timings & tags)
  const handleRelinkAudio = useCallback(
    async (targetId: string, file: File) => {
      if (!isAudioFile(file)) {
        showToast('Select .mp3, .wav, .flac, .m4a, or .ogg audio files.');
        return;
      }

      const existing = tracks.find((t) => t.id === targetId);
      if (!existing) {
        showToast('Track not found in queue.');
        return;
      }

      const [id3, measuredDur] = await Promise.all([
        parseID3FromFile(file),
        probeAudioDuration(file),
      ]);

      const saveRes = await saveStoredAudio(existing.id, file);
      if (!saveRes.ok) {
        showToast(
          saveRes.quotaExceeded
            ? 'Storage quota exceeded while relinking audio.'
            : saveRes.error || 'Could not relink audio file.',
        );
        return;
      }

      // If this track had a stale blob URL loaded, revoke it so the lazy loader reads the fresh blob
      if (activeLocalAudioRef.current?.trackId === existing.id) {
        revokeLazyLocalAudio();
      }

      // Only add embedded cover if the track has neither a custom override nor an embedded cover yet
      let hasEmbeddedCover = Boolean(existing.hasEmbeddedCover);
      if (id3.coverBlob && !existing.hasCustomCover && !existing.hasEmbeddedCover) {
        hasEmbeddedCover = true;
        try {
          const resized = await resizeCoverToBlob(id3.coverBlob, 512);
          await saveEmbeddedCover(existing.id, resized.blob, resized.mimeType);
        } catch {
          await saveEmbeddedCover(existing.id, id3.coverBlob, id3.coverMimeType || 'image/jpeg').catch(() => {});
        }
        await hydrateTrackCover(existing.id);
      }

      const updated: TrackMeta = {
        ...existing,
        hasEmbeddedCover,
        duration: measuredDur > 0 ? measuredDur : existing.duration,
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.type || existing.mimeType || 'audio/mpeg',
        hasStoredAudio: true,
        audioStorage: saveRes.backend || 'opfs',
      };

      await saveTrack(updated);

      setHasAudioUrlMap((prev) => ({...prev, [existing.id]: true}));
      setTracks((prev) => {
        const nextList = prev.map((t) => (t.id === existing.id ? updated : t));
        savePlaylistMeta(nextList);
        return nextList;
      });

      await refreshStorageQuota();
      setMediaSyncVersion((v) => v + 1);
      showToast(`Relinked audio to "${existing.title}"`);
    },
    [hydrateTrackCover, refreshStorageQuota, revokeLazyLocalAudio, showToast, tracks],
  );

  // Add local audio files with bounded concurrency (2 at a time), smart relinking, OPFS persistence, ID3v2 parsing & QuotaExceeded safety
  const handleAddFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList).filter(isAudioFile);
      if (files.length === 0) {
        showToast('Select .mp3, .wav, .flac, .m4a, or .ogg audio files.');
        return;
      }

      const overrides = getTagOverridesMap();
      const baseAddedAt = Date.now();
      const results: Array<{meta: TrackMeta; hasAudio: boolean; relinked: boolean; order: number}> = [];
      const claimedRelinkIds = new Set<string>();
      let completed = 0;
      let quotaSkipped = 0;
      let nextIdx = 0;

      setImportProgress({
        active: true,
        completed: 0,
        total: files.length,
        currentName: files[0].name,
        quotaSkipped: 0,
      });

      const processOne = async (file: File, order: number) => {
        const fallbackParsed = cleanFileNameToMeta(file.name);
        const generatedId = `local-${hashString(`${file.name}:${file.size}:${file.lastModified}`)}`;

        // Pre-claim match synchronously on id / filename / parsed title so concurrent workers never collide
        let relinkTarget = findMissingAudioMatch(tracks, hasAudioUrlMap, claimedRelinkIds, {
          id: generatedId,
          fileName: file.name,
          parsedTitle: fallbackParsed.title,
          artist: fallbackParsed.artist,
        });
        if (relinkTarget) {
          claimedRelinkIds.add(relinkTarget.id);
        }

        const [id3, measuredDur] = await Promise.all([
          parseID3FromFile(file),
          probeAudioDuration(file),
        ]);

        const origTitle = isMeaningfulTag(id3.title) ? id3.title.trim() : fallbackParsed.title;
        const origArtist = pickBestArtist(id3.artist, id3.albumArtist, fallbackParsed.artist);
        const origAlbum = isMeaningfulTag(id3.album) ? id3.album.trim() : '';
        const origYear = id3.year?.trim() || '';

        // Second match pass using parsed ID3 title if filename alone didn't match a missing-audio track
        if (!relinkTarget) {
          relinkTarget = findMissingAudioMatch(tracks, hasAudioUrlMap, claimedRelinkIds, {
            id: generatedId,
            fileName: file.name,
            parsedTitle: fallbackParsed.title,
            id3Title: isMeaningfulTag(id3.title) ? id3.title.trim() : undefined,
            artist: origArtist,
          });
          if (relinkTarget) {
            claimedRelinkIds.add(relinkTarget.id);
          }
        }

        const targetId = relinkTarget ? relinkTarget.id : generatedId;

        // Persist audio to OPFS (or IndexedDB fallback) under existing ID when relinking
        const saveRes = await saveStoredAudio(targetId, file);
        const hasAudio = saveRes.ok;
        if (!saveRes.ok && saveRes.quotaExceeded) {
          quotaSkipped += 1;
        }

        if (relinkTarget && hasAudio && activeLocalAudioRef.current?.trackId === relinkTarget.id) {
          revokeLazyLocalAudio();
        }

        let hasEmbeddedCover = Boolean(relinkTarget?.hasEmbeddedCover);
        const shouldSaveEmbedded =
          Boolean(id3.coverBlob) &&
          (!relinkTarget || (!relinkTarget.hasCustomCover && !relinkTarget.hasEmbeddedCover));

        if (shouldSaveEmbedded && id3.coverBlob) {
          hasEmbeddedCover = true;
          try {
            const resized = await resizeCoverToBlob(id3.coverBlob, 512);
            await saveEmbeddedCover(targetId, resized.blob, resized.mimeType);
          } catch {
            // Keep raw APIC blob if resize canvas couldn't decode format; MediaSession verifies & falls back cleanly
            await saveEmbeddedCover(targetId, id3.coverBlob, id3.coverMimeType || 'image/jpeg').catch(() => {});
          }
        }

        let meta: TrackMeta;
        if (relinkTarget) {
          // Preserve all existing metadata, tags, custom cover flags, lyrics, transforms & timings
          meta = {
            ...relinkTarget,
            hasEmbeddedCover,
            duration: measuredDur > 0 ? measuredDur : relinkTarget.duration,
            fileName: file.name,
            fileSize: file.size,
            mimeType: file.type || relinkTarget.mimeType || 'audio/mpeg',
            hasStoredAudio: hasAudio,
            audioStorage: hasAudio ? saveRes.backend || 'opfs' : 'none',
          };
        } else {
          const existing = tracks.find((t) => t.id === targetId);
          const ov = overrides[targetId];
          meta = {
            id: targetId,
            title: ov?.title ?? existing?.title ?? origTitle,
            artist: ov?.artist ?? existing?.artist ?? origArtist,
            albumArtist: id3.albumArtist ?? existing?.albumArtist,
            album: ov?.album ?? existing?.album ?? origAlbum,
            year: ov?.year ?? existing?.year ?? origYear,
            originalTitle: origTitle,
            originalArtist: origArtist,
            originalAlbum: origAlbum,
            originalYear: origYear,
            hasCustomCover: ov?.hasCustomCover ?? existing?.hasCustomCover ?? false,
            hasEmbeddedCover: hasEmbeddedCover || existing?.hasEmbeddedCover || false,
            duration: measuredDur || existing?.duration || 0,
            fileName: file.name,
            fileSize: file.size,
            mimeType: file.type || 'audio/mpeg',
            hasStoredAudio: hasAudio,
            audioStorage: hasAudio ? saveRes.backend || 'opfs' : 'none',
            addedAt: existing?.addedAt ?? baseAddedAt + order,
          };
        }

        await saveTrack(meta);
        if (shouldSaveEmbedded || !relinkTarget) {
          await hydrateTrackCover(targetId);
        }
        results.push({meta, hasAudio, relinked: Boolean(relinkTarget), order});

        completed += 1;
        setImportProgress({
          active: true,
          completed,
          total: files.length,
          currentName: file.name,
          quotaSkipped,
        });
      };

      const workerCount = Math.min(IMPORT_CONCURRENCY, files.length);
      const workers = Array.from({length: workerCount}, async () => {
        while (nextIdx < files.length) {
          const current = nextIdx++;
          await processOne(files[current], current);
        }
      });

      await Promise.all(workers);

      results.sort((a, b) => a.order - b.order);
      const newMetas = results.map((r) => r.meta);
      const relinkedResults = results.filter((r) => r.relinked);
      const addedCount = results.length - relinkedResults.length;

      setHasAudioUrlMap((prev) => {
        const next = {...prev};
        for (const r of results) {
          if (r.hasAudio) next[r.meta.id] = true;
          else delete next[r.meta.id];
        }
        return next;
      });

      setTracks((prev) => {
        const map = new Map<string, TrackMeta>();
        for (const t of prev) map.set(t.id, t);
        for (const m of newMetas) map.set(m.id, m);
        const nextList = Array.from(map.values()).sort((a, b) => a.addedAt - b.addedAt);
        savePlaylistMeta(nextList);
        return nextList;
      });

      setImportProgress(null);
      await refreshStorageQuota();

      const firstItem = results[0]?.meta;
      if (firstItem) {
        setActiveTrackId(firstItem.id);
        setIsPlaying(false);
        setMediaSyncVersion((v) => v + 1);
        if (quotaSkipped > 0) {
          showToast(
            `Processed ${newMetas.length} track${newMetas.length > 1 ? 's' : ''}; ${quotaSkipped} audio file${quotaSkipped > 1 ? 's' : ''} skipped (storage full).`,
          );
        } else if (relinkedResults.length > 0 && addedCount === 0) {
          showToast(
            relinkedResults.length === 1
              ? `Relinked audio to "${relinkedResults[0].meta.title}"`
              : `Relinked audio for ${relinkedResults.length} tracks`,
          );
        } else if (relinkedResults.length > 0) {
          showToast(`Added ${addedCount} new · Relinked ${relinkedResults.length} existing`);
        } else {
          showToast(`Saved ${addedCount} track${addedCount > 1 ? 's' : ''} to persistent storage`);
        }
      }
    },
    [hasAudioUrlMap, hydrateTrackCover, refreshStorageQuota, revokeLazyLocalAudio, showToast, tracks],
  );

  // Remove only the stored audio file for a track (keeps metadata, tags, covers & lyrics)
  const handleRemoveTrackAudio = useCallback(
    async (id: string) => {
      if (activeLocalAudioRef.current?.trackId === id) {
        const audio = audioRef.current;
        if (audio) {
          audio.pause();
          audio.removeAttribute('src');
          audio.load();
        }
        setIsPlaying(false);
        revokeLazyLocalAudio();
      }
      await deleteStoredAudio(id);

      setHasAudioUrlMap((prev) => {
        const next = {...prev};
        delete next[id];
        return next;
      });

      let updated: TrackMeta | null = null;
      setTracks((prev) => {
        const nextList = prev.map((t) => {
          if (t.id !== id) return t;
          updated = {...t, hasStoredAudio: false, audioStorage: 'none'};
          return updated;
        });
        savePlaylistMeta(nextList);
        return nextList;
      });
      if (updated) await saveTrack(updated);
      await refreshStorageQuota();
      showToast('Stored audio removed (metadata & lyrics kept)');
    },
    [refreshStorageQuota, revokeLazyLocalAudio, showToast],
  );

  const handleClearAllStoredAudio = useCallback(async () => {
    const active = tracks.find((t) => t.id === activeTrackId);
    if (active && !active.isDemo && !active.remoteAudioUrl) {
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      }
      setIsPlaying(false);
    }
    revokeLazyLocalAudio();
    await clearAllStoredAudio();

    const toSave: TrackMeta[] = [];
    setTracks((prev) => {
      const nextList = prev.map((t) => {
        if (t.isDemo || t.remoteAudioUrl) return t;
        const patched: TrackMeta = {...t, hasStoredAudio: false, audioStorage: 'none'};
        toSave.push(patched);
        return patched;
      });
      savePlaylistMeta(nextList);
      return nextList;
    });
    await Promise.all(toSave.map((t) => saveTrack(t)));

    setHasAudioUrlMap((prev) => {
      const next: Record<string, boolean> = {};
      for (const t of tracks) {
        if ((t.isDemo && prev[t.id]) || t.remoteAudioUrl) next[t.id] = true;
      }
      return next;
    });

    await refreshStorageQuota();
    showToast('Cleared stored audio files (tags & lyrics kept)');
  }, [activeTrackId, refreshStorageQuota, revokeLazyLocalAudio, showToast, tracks]);

  const handleRequestPersist = useCallback(async () => {
    const granted = await requestPersistentStorage();
    await refreshStorageQuota();
    showToast(
      granted
        ? 'Persistent storage enabled'
        : 'Browser kept standard storage (use Free Space or Export JSON to back up)',
    );
  }, [refreshStorageQuota, showToast]);

  const handleRemoveTrack = useCallback(
    async (id: string) => {
      if (activeLocalAudioRef.current?.trackId === id) {
        revokeLazyLocalAudio();
      } else if (audioUrlsRef.current[id]?.startsWith('blob:')) {
        URL.revokeObjectURL(audioUrlsRef.current[id]);
        delete audioUrlsRef.current[id];
      }
      setTrackCoverBlob(id, null);
      await Promise.all([deleteStoredAudio(id), deleteTrackRecord(id), deleteLyric(id)]);
      setCustomCoverCount(await countCustomCovers());
      await refreshStorageQuota();

      setHasAudioUrlMap((prev) => {
        const next = {...prev};
        delete next[id];
        return next;
      });
      setLyricsMap((prev) => {
        const next = {...prev};
        delete next[id];
        return next;
      });
      setTracks((prev) => {
        const filtered = prev.filter((t) => t.id !== id);
        savePlaylistMeta(filtered);
        if (activeTrackId === id) {
          setActiveTrackId(filtered[0]?.id || DEMO_TRACK_ID);
        }
        return filtered;
      });
      setMediaSyncVersion((v) => v + 1);
      showToast('Track removed from local library');
    },
    [activeTrackId, refreshStorageQuota, revokeLazyLocalAudio, setTrackCoverBlob, showToast],
  );

  const handleSaveLyrics = useCallback(
    async (lrc: string, source: string) => {
      const rec: StoredLyricRecord = {
        trackId: activeTrack.id,
        lrc,
        source,
        updatedAt: Date.now(),
      };
      await saveLyric(rec);
      setLyricsMap((prev) => ({...prev, [activeTrack.id]: rec}));
      setTransformMode('original');
      setTransformLines(null);
      setTimingOffsetSec(0);
      setLyricClock(audioRef.current?.currentTime || 0);
      showToast(`Saved lyrics (${source})`);
    },
    [activeTrack.id, showToast],
  );

  const handleStartTapSync = useCallback(() => {
    if (baseLines.length === 0) {
      showToast('Load lyrics first before starting Tap-Sync Mode.');
      return;
    }
    const now = audioRef.current?.currentTime || lyricClock;
    const currentIdx = findActiveLineIndex(baseLines, now - timingOffsetSec);
    setTapSyncLineIdx(Math.max(0, currentIdx));
    setTapSyncActive(true);
    setDrawerOpen(false);
    setCleanCapture(false);
    showToast('Tap each word on screen as it is sung');
  }, [baseLines, lyricClock, showToast, timingOffsetSec]);

  const handleTapSyncWord = useCallback(
    (wordIdx: number) => {
      const line = baseLines[tapSyncLineIdx];
      if (!line) return;
      const now = Math.max(0, Number(((audioRef.current?.currentTime || lyricClock) - timingOffsetSec).toFixed(3)));
      const prevTime = tapSyncDrafts[tapSyncLineIdx]?.[wordIdx];

      setTapSyncDrafts((prev) => ({
        ...prev,
        [tapSyncLineIdx]: {
          ...(prev[tapSyncLineIdx] || {}),
          [wordIdx]: now,
        },
      }));
      setTapSyncUndoStack((prev) => [...prev, {lineIdx: tapSyncLineIdx, wordIdx, prevTime}]);

      // Auto-advance smoothly to the next line once the last word (or all words) on this line is tapped
      const isLastWord = wordIdx >= line.words.length - 1;
      const stampedCount = Object.keys({
        ...(tapSyncDrafts[tapSyncLineIdx] || {}),
        [wordIdx]: now,
      }).length;
      if ((isLastWord || stampedCount >= line.words.length) && tapSyncLineIdx < baseLines.length - 1) {
        if (tapSyncAdvanceTimerRef.current !== null) {
          window.clearTimeout(tapSyncAdvanceTimerRef.current);
        }
        tapSyncAdvanceTimerRef.current = window.setTimeout(() => {
          tapSyncAdvanceTimerRef.current = null;
          setTapSyncLineIdx((idx) => Math.min(baseLines.length - 1, idx + 1));
        }, 180);
      }
    },
    [baseLines, lyricClock, tapSyncDrafts, tapSyncLineIdx, timingOffsetSec],
  );

  const handleTapSyncUndo = useCallback(() => {
    if (tapSyncAdvanceTimerRef.current !== null) {
      window.clearTimeout(tapSyncAdvanceTimerRef.current);
      tapSyncAdvanceTimerRef.current = null;
    }
    setTapSyncUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setTapSyncDrafts((drafts) => {
        const lineCopy = {...(drafts[last.lineIdx] || {})};
        if (last.prevTime !== undefined) lineCopy[last.wordIdx] = last.prevTime;
        else delete lineCopy[last.wordIdx];
        const next = {...drafts};
        if (Object.keys(lineCopy).length === 0) delete next[last.lineIdx];
        else next[last.lineIdx] = lineCopy;
        return next;
      });
      setTapSyncLineIdx(last.lineIdx);
      return prev.slice(0, -1);
    });
  }, []);

  const handleTapSyncRestartLine = useCallback(() => {
    if (tapSyncAdvanceTimerRef.current !== null) {
      window.clearTimeout(tapSyncAdvanceTimerRef.current);
      tapSyncAdvanceTimerRef.current = null;
    }
    setTapSyncDrafts((prev) => {
      const next = {...prev};
      delete next[tapSyncLineIdx];
      return next;
    });
    setTapSyncUndoStack((prev) => prev.filter((item) => item.lineIdx !== tapSyncLineIdx));
    showToast(`Cleared Line ${tapSyncLineIdx + 1} taps`);
  }, [showToast, tapSyncLineIdx]);

  const handleSaveAndExitTapSync = useCallback(async () => {
    if (tapSyncAdvanceTimerRef.current !== null) {
      window.clearTimeout(tapSyncAdvanceTimerRef.current);
      tapSyncAdvanceTimerRef.current = null;
    }

    const touchedLineCount = Object.keys(tapSyncDrafts).length;
    if (touchedLineCount > 0 && baseLines.length > 0) {
      const updated = baseLines.map((line, li) => {
        const stamps = tapSyncDrafts[li];
        if (!stamps || Object.keys(stamps).length === 0) return line;

        const words = line.words.map((w, wi) => {
          const stamped = stamps[wi];
          const time = stamped !== undefined ? stamped : w.time;
          return {
            text: w.text,
            time: Math.max(0, Number(time.toFixed(3))),
            endTime: Math.max(time + 0.06, Number(w.endTime.toFixed(3))),
          };
        });

        // Fill monotonically so partial taps stay smooth & cleanly ordered
        for (let wi = 1; wi < words.length; wi++) {
          if (words[wi].time < words[wi - 1].time + 0.05) {
            words[wi].time = Number((words[wi - 1].time + 0.05).toFixed(3));
          }
          words[wi - 1].endTime = Math.max(words[wi - 1].time + 0.05, words[wi].time);
        }
        const lastW = words[words.length - 1];
        lastW.endTime = Math.max(lastW.time + 0.15, line.endTime);

        return {
          ...line,
          time: words[0].time,
          endTime: lastW.endTime,
          words,
          hasWordSync: true,
        };
      });

      const elrc = exportLinesToElrc(updated, {
        title: activeTrack.title,
        artist: activeTrack.artist,
        album: activeTrack.album,
      });
      await handleSaveLyrics(elrc, 'Tap-Sync Mode');
    }

    setTapSyncActive(false);
    setTapSyncDrafts({});
    setTapSyncUndoStack([]);
  }, [activeTrack.album, activeTrack.artist, activeTrack.title, baseLines, handleSaveLyrics, tapSyncDrafts]);

  const handleCancelTapSync = useCallback(() => {
    if (tapSyncAdvanceTimerRef.current !== null) {
      window.clearTimeout(tapSyncAdvanceTimerRef.current);
      tapSyncAdvanceTimerRef.current = null;
    }
    setTapSyncActive(false);
    setTapSyncDrafts({});
    setTapSyncUndoStack([]);
  }, []);

  const handleSaveTrackMeta = useCallback(
    async (
      updatedFields: {title: string; artist: string; album: string; year: string},
      coverChange?: {mode: 'keep'} | {mode: 'replace'; blob: Blob; mimeType: string} | {mode: 'remove'},
    ) => {
      let hasCustomCover = Boolean(activeTrack.hasCustomCover);
      let replacedBlob: Blob | null = null;

      if (coverChange?.mode === 'replace') {
        invalidateMediaSessionDataUrlCache(activeTrack.id);
        await saveCustomCover(activeTrack.id, coverChange.blob, coverChange.mimeType);
        setTrackCoverBlob(activeTrack.id, coverChange.blob, coverChange.mimeType, 'custom');
        replacedBlob = coverChange.blob;
        hasCustomCover = true;
      } else if (coverChange?.mode === 'remove') {
        invalidateMediaSessionDataUrlCache(activeTrack.id);
        await deleteCustomCover(activeTrack.id);
        hasCustomCover = false;
        await hydrateTrackCover(activeTrack.id);
      }

      // Split storage: lightweight text overrides + hasCustomCover flag go in localStorage
      saveTagOverride(activeTrack.id, {
        title: updatedFields.title,
        artist: updatedFields.artist,
        album: updatedFields.album,
        year: updatedFields.year,
        hasCustomCover,
        updatedAt: Date.now(),
      });

      const updated: TrackMeta = {
        ...activeTrack,
        ...updatedFields,
        hasCustomCover,
      };
      await saveTrack(updated);
      setTracks((prev) => {
        const nextList = prev.map((t) => (t.id === updated.id ? updated : t));
        savePlaylistMeta(nextList);
        return nextList;
      });
      setCustomCoverCount(await countCustomCovers());
      // Explicitly update navigator.mediaSession.metadata inside Save Tags with a 512x512 JPEG Data URL
      await syncMediaSessionNow({
        track: updated,
        coverBlob: replacedBlob,
        forceRefresh: true,
      });
      setMediaSyncVersion((v) => v + 1);
      showToast('Tags & cover saved');
    },
    [activeTrack, hydrateTrackCover, setTrackCoverBlob, showToast, syncMediaSessionNow],
  );

  const handleResetTrack = useCallback(async () => {
    invalidateMediaSessionDataUrlCache(activeTrack.id);
    await deleteCustomCover(activeTrack.id);
    deleteTagOverride(activeTrack.id);
    await hydrateTrackCover(activeTrack.id);

    const demoMatch = DEMO_TRACKS.find((d) => d.meta.id === activeTrack.id);
    const restored: TrackMeta = demoMatch
      ? {...demoMatch.meta, hasCustomCover: false}
      : {
          ...activeTrack,
          title: activeTrack.originalTitle || activeTrack.title,
          artist: pickBestArtist(activeTrack.originalArtist, activeTrack.albumArtist),
          album: activeTrack.originalAlbum ?? '',
          year: activeTrack.originalYear ?? '',
          hasCustomCover: false,
        };

    await saveTrack(restored);
    setTracks((prev) => {
      const nextList = prev.map((t) => (t.id === restored.id ? restored : t));
      savePlaylistMeta(nextList);
      return nextList;
    });
    setCustomCoverCount(await countCustomCovers());
    await syncMediaSessionNow({track: restored, forceRefresh: true});
    setMediaSyncVersion((v) => v + 1);
    showToast('Restored original tags & cover');
  }, [activeTrack, hydrateTrackCover, showToast, syncMediaSessionNow]);

  const handleClearCachedCovers = useCallback(async () => {
    invalidateMediaSessionDataUrlCache();
    await clearAllCustomCovers();
    setCustomCoverCount(0);
    setTracks((prev) => {
      const nextList = prev.map((t) => ({...t, hasCustomCover: false}));
      savePlaylistMeta(nextList);
      return nextList;
    });
    await Promise.all(tracks.map((t) => hydrateTrackCover(t.id)));
    await syncMediaSessionNow({forceRefresh: true});
    setMediaSyncVersion((v) => v + 1);
    showToast('Cleared custom cover Blobs');
  }, [hydrateTrackCover, showToast, syncMediaSessionNow, tracks]);

  const handleUpdateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next: AppSettings = {...prev, ...patch};
      saveSettings(next).catch(() => {});
      return next;
    });
  }, []);

  const handleUpdateTheme = useCallback((patch: Partial<ThemeSettings>) => {
    setSettings((prev) => {
      const next: AppSettings = {
        ...prev,
        theme: {...prev.theme, ...patch},
      };
      saveSettings(next).catch(() => {});
      return next;
    });
  }, []);

  // Offline transliteration + quota-safe Gemini translation/CJK romanization
  const handleSelectTransform = useCallback(
    async (mode: TextTransformMode) => {
      setTransformError(null);
      if (mode === 'original') {
        setTransformMode('original');
        setTransformLines(null);
        return;
      }

      if (mode === 'romanize-offline') {
        setTransformMode('romanize-offline');
        setTransformLines(null);
        return;
      }

      if (baseLines.length === 0) {
        const msg = 'Load or paste lyrics first before translating or romanizing.';
        setTransformError(msg);
        showToast(msg, 3600);
        return;
      }

      const apiMode: 'romanize' | 'translate' = mode === 'romanize-ai' ? 'romanize' : 'translate';
      const targetLang = apiMode === 'romanize' ? 'romanized' : settings.targetLang;
      const lrcHash = hashString(baseLines.map((l) => l.text).join('\n'));

      setTransformMode(mode);
      setTransformBusy(true);

      try {
        // Strict IndexedDB cache check: NEVER send the same song/mode/lang twice!
        const cached = await getTransform(activeTrack.id, apiMode, targetLang);
        if (
          cached &&
          cached.sourceLrcHash === lrcHash &&
          cached.lines.length === baseLines.length
        ) {
          setTransformLines(cached.lines);
          setTransformBusy(false);
          showToast(
            apiMode === 'romanize'
              ? 'Loaded cached romanization'
              : `Loaded cached ${targetLang} translation`,
          );
          return;
        }

        const rawLines = baseLines.map((line, i) => ({i, t: line.text}));
        const localGeminiKey = loadLocalGeminiKey();
        let transformedItems: Array<{i: number; t: string}>;

        if (localGeminiKey) {
          transformedItems = await transformLyricsDirectWithGemini({
            apiKey: localGeminiKey,
            mode: apiMode,
            targetLang,
            lines: rawLines,
          });
        } else {
          const payload = {
            mode: apiMode,
            targetLang,
            lines: rawLines,
          };

          const res = await fetch('/api/lyrics/transform', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify(payload),
          });

          if (res.status === 405) {
            throw new Error(
              'Static hosting detected (HTTP 405). Paste your Gemini API key below to enable Translate and AI Romanize (CJK).',
            );
          }

          const contentType = res.headers.get('content-type') || '';
          const data = contentType.includes('application/json')
            ? ((await res.json()) as {
                items?: Array<{i: number; t: string}>;
                error?: string;
              })
            : null;

          if (!res.ok || !data || !Array.isArray(data.items)) {
            throw new Error(
              data?.error || `Translation server error (HTTP ${res.status}). Check Settings > Secrets.`,
            );
          }
          transformedItems = data.items;
        }

        const lineLookup = new Map<number, string>();
        for (const item of transformedItems) {
          if (typeof item.i === 'number' && typeof item.t === 'string') {
            lineLookup.set(item.i, item.t);
          }
        }
        const aligned = baseLines.map((line, idx) => lineLookup.get(idx) || line.text);

        await saveTransform({
          cacheKey: makeTransformCacheKey(activeTrack.id, apiMode, targetLang),
          trackId: activeTrack.id,
          mode: apiMode,
          targetLang,
          lines: aligned,
          sourceLrcHash: lrcHash,
          createdAt: Date.now(),
        });

        setTransformLines(aligned);
        setTransformCacheCount((c) => c + 1);
        showToast(
          apiMode === 'romanize'
            ? 'Romanized & cached offline'
            : `Translated to ${targetLang} & cached`,
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unable to reach translation service.';
        setTransformError(msg);
        setTransformMode('original');
        setTransformLines(null);
        showToast(msg, 5200);
      } finally {
        setTransformBusy(false);
      }
    },
    [activeTrack.id, baseLines, settings.targetLang, showToast],
  );

  // Fullscreen API + fixed fallback overlay
  useEffect(() => {
    const onFsChange = () => {
      setIsNativeFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
      setIsFallbackFullscreen(false);
      return;
    }
    if (isFallbackFullscreen) {
      setIsFallbackFullscreen(false);
      return;
    }
    const el = rootRef.current;
    if (el && typeof el.requestFullscreen === 'function') {
      try {
        await el.requestFullscreen();
        return;
      } catch {
        // Blocked by preview iframe sandbox; use clean fixed fallback overlay
        setIsFallbackFullscreen(true);
        return;
      }
    }
    setIsFallbackFullscreen(true);
  }, [isFallbackFullscreen]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        if (cleanCapture) {
          setCleanCapture(false);
          clearLeadIn();
        } else if (drawerOpen) {
          setDrawerOpen(false);
        } else if (isFallbackFullscreen) {
          setIsFallbackFullscreen(false);
        }
        return;
      }

      if (inInput) return;

      if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight') {
        const audio = audioRef.current;
        if (audio) handleSeek((audio.currentTime + 5) / Math.max(1, duration));
      } else if (e.key === 'ArrowLeft') {
        const audio = audioRef.current;
        if (audio) handleSeek((audio.currentTime - 5) / Math.max(1, duration));
      } else if (e.key.toLowerCase() === 'f') {
        toggleFullscreen();
      } else if (e.key.toLowerCase() === 'c') {
        setCleanCapture((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cleanCapture, clearLeadIn, drawerOpen, duration, handleSeek, isFallbackFullscreen, toggleFullscreen, togglePlay]);

  // Export & Import helpers
  const downloadBlob = (content: string, fileName: string, mime: string) => {
    const blob = new Blob([content], {type: mime});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportJson = useCallback(async () => {
    const payload = await exportFullCache();
    downloadBlob(
      JSON.stringify(payload, null, 2),
      `stack-lyric-cache-${new Date().toISOString().slice(0, 10)}.json`,
      'application/json',
    );
    showToast('Exported full JSON cache');
  }, [showToast]);

  const handleExportLrc = useCallback(() => {
    const hasWordSync = displayedLines.some((l) => l.hasWordSync);
    const lrc =
      displayedLines.length > 0
        ? hasWordSync
          ? exportLinesToElrc(displayedLines, {
              title: activeTrack.title,
              artist: activeTrack.artist,
              album: activeTrack.album,
            })
          : exportLinesToLrc(displayedLines, {
              title: activeTrack.title,
              artist: activeTrack.artist,
              album: activeTrack.album,
            })
        : activeLrcText;
    if (!lrc.trim()) {
      showToast('No lyrics on this track to export.');
      return;
    }
    const ext = hasWordSync ? 'elrc' : 'lrc';
    const safeName = activeTrack.title.replace(/[^a-zA-Z0-9\-_]+/g, '_').slice(0, 48) || 'track';
    downloadBlob(lrc, `${safeName}.${ext}`, 'text/plain;charset=utf-8');
    showToast(`Exported .${ext} file`);
  }, [activeLrcText, activeTrack.album, activeTrack.artist, activeTrack.title, displayedLines, showToast]);

  const mergeHostedPlaylist = useCallback(
    async (payload: HostedPlaylistPayload, label?: string) => {
      if (!payload || !Array.isArray(payload.tracks) || payload.tracks.length === 0) {
        showToast('Playlist JSON contains no tracks.');
        return;
      }

      const overrides = getTagOverridesMap();
      const baseAddedAt = Date.now();
      const mergedMetas: TrackMeta[] = [];
      const newLyrics: StoredLyricRecord[] = [];
      let skipped = 0;

      for (let idx = 0; idx < payload.tracks.length; idx++) {
        const item = payload.tracks[idx];
        if (!item || !item.title || !item.audioUrl || !isSafeMediaUrl(item.audioUrl)) {
          skipped += 1;
          continue;
        }
        const id = item.id?.trim() || `hosted-${hashString(item.audioUrl.trim())}`;
        const existing = tracks.find((t) => t.id === id);
        const ov = overrides[id];

        const meta: TrackMeta = {
          id,
          title: ov?.title ?? existing?.title ?? item.title.trim(),
          artist: ov?.artist ?? existing?.artist ?? (item.artist?.trim() || 'Unknown Artist'),
          album: ov?.album ?? existing?.album ?? (item.album?.trim() || ''),
          year: ov?.year ?? existing?.year ?? (item.year?.trim() || ''),
          originalTitle: item.title.trim(),
          originalArtist: item.artist?.trim() || 'Unknown Artist',
          originalAlbum: item.album?.trim() || '',
          originalYear: item.year?.trim() || '',
          hasCustomCover: ov?.hasCustomCover ?? existing?.hasCustomCover ?? false,
          hasEmbeddedCover: existing?.hasEmbeddedCover ?? false,
          duration: Number.isFinite(item.duration) && (item.duration || 0) > 0 ? Number(item.duration) : existing?.duration || 0,
          audioStorage: 'remote',
          hasStoredAudio: false,
          remoteAudioUrl: item.audioUrl.trim(),
          remoteCoverUrl:
            item.coverUrl && isSafeMediaUrl(item.coverUrl) ? item.coverUrl.trim() : existing?.remoteCoverUrl,
          addedAt: existing?.addedAt ?? baseAddedAt + idx,
        };

        await saveTrack(meta);
        mergedMetas.push(meta);

        // Attach inline or fetched LRC only if user has no local lyric override for this track
        if (!lyricsMap[id]) {
          let lrcText = typeof item.lrc === 'string' ? item.lrc : '';
          if (!lrcText && item.lrcUrl && isSafeMediaUrl(item.lrcUrl)) {
            try {
              const lrcRes = await fetch(item.lrcUrl.trim());
              if (lrcRes.ok) lrcText = await lrcRes.text();
            } catch {
              // ignore optional lrc fetch error
            }
          }
          if (lrcText.trim()) {
            const rec: StoredLyricRecord = {
              trackId: id,
              lrc: lrcText,
              source: payload.name || label || 'Hosted Playlist',
              updatedAt: Date.now(),
            };
            await saveLyric(rec);
            newLyrics.push(rec);
          }
        }
      }

      if (mergedMetas.length === 0) {
        showToast('No valid http(s) or relative track URLs found in playlist.');
        return;
      }

      setHasAudioUrlMap((prev) => {
        const next = {...prev};
        for (const m of mergedMetas) next[m.id] = true;
        return next;
      });
      if (newLyrics.length > 0) {
        setLyricsMap((prev) => {
          const next = {...prev};
          for (const rec of newLyrics) next[rec.trackId] = rec;
          return next;
        });
      }
      setTracks((prev) => {
        const map = new Map<string, TrackMeta>();
        for (const t of prev) map.set(t.id, t);
        for (const m of mergedMetas) map.set(m.id, m);
        const nextList = Array.from(map.values()).sort((a, b) => a.addedAt - b.addedAt);
        savePlaylistMeta(nextList);
        return nextList;
      });
      setMediaSyncVersion((v) => v + 1);
      showToast(
        `Merged ${mergedMetas.length} hosted track${mergedMetas.length > 1 ? 's' : ''}${
          skipped > 0 ? ` (${skipped} skipped)` : ''
        }`,
      );
    },
    [lyricsMap, showToast, tracks],
  );

  const handleLoadPlaylistUrl = useCallback(
    async (rawUrl: string) => {
      if (!isSafeMediaUrl(rawUrl)) {
        showToast('Enter a relative path (/playlist.json) or http(s) URL.');
        return;
      }
      try {
        const res = await fetch(rawUrl.trim());
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as HostedPlaylistPayload;
        await mergeHostedPlaylist(data, rawUrl.trim());
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Fetch failed';
        showToast(`Could not load playlist JSON (${msg}).`);
      }
    },
    [mergeHostedPlaylist, showToast],
  );

  const handleImportFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        if (/\.(lrc|elrc)$/i.test(file.name)) {
          await handleSaveLyrics(text, `Imported (${file.name})`);
          return;
        }
        const parsed = JSON.parse(text) as CacheExportPayload & Partial<HostedPlaylistPayload>;
        if (parsed && parsed.app === 'STACK' && parsed.version === 1) {
          const counts = await importFullCache(parsed);
          const [newTracks, newLyrics, newTransforms, newSettings] = await Promise.all([
            getAllTracks(),
            getAllLyrics(),
            getAllTransforms(),
            loadSettings(),
          ]);
          setTracks((prev) => {
            const map = new Map<string, TrackMeta>();
            for (const p of prev) map.set(p.id, p);
            for (const nt of newTracks) map.set(nt.id, nt);
            return Array.from(map.values()).sort((a, b) => a.addedAt - b.addedAt);
          });
          setLyricsMap((prev) => {
            const next = {...prev};
            for (const nl of newLyrics) next[nl.trackId] = nl;
            return next;
          });
          setTransformCacheCount(newTransforms.length);
          setSettings(newSettings);
          showToast(`Imported ${counts.tracks} tracks, ${counts.lyrics} LRC, ${counts.transforms} AI`);
        } else if (parsed && Array.isArray(parsed.tracks)) {
          await mergeHostedPlaylist(parsed as HostedPlaylistPayload, file.name);
        } else {
          showToast('Unrecognized JSON backup or playlist file.');
        }
      } catch {
        showToast('Could not import file. Check .json, .lrc, or .elrc format.');
      }
    },
    [handleSaveLyrics, mergeHostedPlaylist, showToast],
  );

  const handleClearTransforms = useCallback(async () => {
    await clearLyricTransforms();
    setTransformCacheCount(0);
    if (transformMode === 'romanize-ai' || transformMode === 'translate') {
      setTransformMode('original');
      setTransformLines(null);
    }
    showToast('Cleared cached AI transforms');
  }, [showToast, transformMode]);

  // Global drag-and-drop audio import
  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (!isDraggingFile) setIsDraggingFile(true);
  };
  const onDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsDraggingFile(false);
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingFile(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleAddFiles(e.dataTransfer.files);
    }
  };

  // Compute active background styling (Chroma Key overrides gradient)
  const theme = settings.theme;
  const stageBackgroundStyle: React.CSSProperties = theme.chromaEnabled
    ? {backgroundColor: theme.chromaColor}
    : theme.gradientEnabled
      ? {
          backgroundImage: `linear-gradient(${theme.gradientAngle}deg, ${theme.bgColor}, ${theme.bgGradientEnd})`,
          backgroundColor: theme.bgColor,
        }
      : {backgroundColor: theme.bgColor};

  const lightChrome = theme.chromaEnabled
    ? isLightHex(theme.chromaColor)
    : isLightHex(theme.bgColor);

  const chromeInkColor = theme.chromaEnabled
    ? lightChrome
      ? '#0B0C0E'
      : '#FFFFFF'
    : theme.textColor;

  const isFsActive = isNativeFullscreen || isFallbackFullscreen;
  const lyricStatusMap = useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(lyricsMap)) {
      map[k] = v.lrc.trim().length > 0;
    }
    return map;
  }, [lyricsMap]);

  return (
    <div
      ref={rootRef}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`relative w-full h-[100dvh] flex flex-col overflow-hidden ${
        isFallbackFullscreen ? 'stack-fullscreen-fallback' : ''
      }`}
      style={{
        ...stageBackgroundStyle,
        color: chromeInkColor,
      }}
    >
      <audio
        ref={audioRef}
        preload="auto"
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          if (Number.isFinite(el.duration) && el.duration > 0) {
            setDuration(el.duration);
            updatePositionState(el.currentTime, el.duration);
          }
        }}
        onEnded={handleAudioEnded}
        onPause={() => {
          setIsPlaying(false);
          setMediaSyncVersion((v) => v + 1);
        }}
        onPlay={() => {
          setIsPlaying(true);
          // Explicitly trigger MediaSession metadata + 512x512 JPEG Data URL inside audio.onplay
          void syncMediaSessionNow();
          setMediaSyncVersion((v) => v + 1);
        }}
      />

      {!cleanCapture && <OfflineIndicator />}

      {/* Drag & drop overlay */}
      {isDraggingFile && (
        <div className="fixed inset-0 z-[9000] bg-black/70 backdrop-blur-xs flex items-center justify-center p-6 pointer-events-none">
          <div className="border-2 border-dashed border-[#F4F1EA]/70 rounded-3xl px-10 py-12 text-center text-[#F4F1EA]">
            <Upload className="w-10 h-10 mx-auto mb-3" />
            <div className="font-display-lyric text-4xl font-extrabold uppercase tracking-tight">
              Drop Audio Files
            </div>
            <div className="font-ui text-base opacity-75 mt-1">
              .mp3 · .wav · .flac · .m4a · .ogg
            </div>
          </div>
        </div>
      )}

      {/* Top minimal chrome (hidden in Clean Capture Mode) */}
      {!cleanCapture && (
        <header
          className="relative z-20 flex items-center justify-between gap-4 px-safe pt-safe pb-2 shrink-0"
          style={{color: chromeInkColor}}
        >
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-display-lyric text-2xl font-extrabold tracking-tight uppercase leading-none whitespace-nowrap shrink-0">
              STACK
            </span>
            <div className="hidden sm:flex items-center gap-2 text-sm opacity-70 min-w-0">
              <span aria-hidden="true">·</span>
              <span className="truncate max-w-[200px] md:max-w-[300px] font-semibold">
                {activeTrack.title}
              </span>
              <span aria-hidden="true">·</span>
              <span className="truncate max-w-[160px]">{activeTrack.artist}</span>
            </div>
          </div>

          <div className="flex items-center gap-0.5 md:gap-1 shrink-0">
            <PWAInstallButton
              compact
              className="rounded-xl hover:bg-current/10"
            />

            <button
              type="button"
              onClick={() => {
                setCleanCapture(true);
                showToast('Clean Capture — double-tap or press Esc to show controls');
              }}
              className="min-h-[44px] min-w-[40px] md:min-w-[44px] px-2 md:px-2.5 flex items-center justify-center gap-1.5 rounded-xl hover:bg-current/10 transition-colors whitespace-nowrap"
              title="Clean Capture Mode (C)"
              aria-label="Enter clean capture mode"
            >
              <EyeOff className="w-4 h-4 shrink-0" />
              <span className="hidden md:inline text-sm font-semibold tracking-wide">Capture</span>
            </button>

            <button
              type="button"
              onClick={() => void togglePiP()}
              aria-disabled={!isPiPSupported}
              className={`min-h-[44px] min-w-[40px] md:min-w-[44px] px-2 md:px-2.5 flex items-center justify-center gap-1.5 rounded-xl transition-colors whitespace-nowrap ${
                isPiPActive
                  ? 'bg-current/20 hover:bg-current/25'
                  : isPiPSupported
                    ? 'hover:bg-current/10'
                    : 'opacity-40 hover:opacity-60'
              }`}
              title={
                !isPiPSupported
                  ? 'Picture-in-Picture not supported in this browser'
                  : isPiPActive
                    ? 'Exit Picture-in-Picture lyric preview'
                    : 'Picture-in-Picture Lyric Preview'
              }
              aria-label={isPiPActive ? 'Exit Picture-in-Picture' : 'Open Picture-in-Picture lyric preview'}
            >
              <PictureInPicture2 className="w-4 h-4 shrink-0" />
              <span className="hidden md:inline text-sm font-semibold tracking-wide">
                {isPiPActive ? 'Exit PiP' : 'PiP'}
              </span>
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              className="min-h-[44px] min-w-[40px] md:min-w-[44px] px-2 md:px-2.5 flex items-center justify-center gap-1.5 rounded-xl hover:bg-current/10 transition-colors whitespace-nowrap"
              title="True Fullscreen Preview (F)"
              aria-label={isFsActive ? 'Exit fullscreen' : 'Enter fullscreen'}
            >
              {isFsActive ? (
                <Minimize2 className="w-4 h-4 shrink-0" />
              ) : (
                <Maximize2 className="w-4 h-4 shrink-0" />
              )}
              <span className="hidden md:inline text-sm font-semibold tracking-wide">
                {isFsActive ? 'Exit' : 'Fullscreen'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="min-h-[44px] min-w-[44px] px-2.5 md:px-3 flex items-center justify-center gap-1.5 rounded-xl bg-current/12 hover:bg-current/18 transition-colors whitespace-nowrap"
              aria-label="Open controls drawer"
            >
              <SlidersHorizontal className="w-4 h-4 shrink-0" />
              <span className="text-sm font-semibold tracking-wide">Controls</span>
            </button>
          </div>
        </header>
      )}

      {/* Full-viewport 60fps typographic lyric stage */}
      <main className="relative flex-1 w-full min-h-0 flex">
        <LyricStage
          lines={displayedLines}
          currentTime={lyricClock}
          timingOffsetSec={timingOffsetSec}
          theme={theme}
          isPlaying={isPlaying}
          cleanCapture={cleanCapture}
          leadInCountdown={leadInCountdown}
          trackTitle={activeTrack.title}
          trackArtist={activeTrack.artist}
          tapSyncActive={tapSyncActive}
          tapSyncLineIdx={tapSyncLineIdx}
          tapSyncStamped={tapSyncDrafts[tapSyncLineIdx]}
          onTapSyncWord={handleTapSyncWord}
          onDoubleTap={handleStageDoubleTap}
        />

        {/* Compact floating Tap Word to Sync control bar */}
        {tapSyncActive && baseLines.length > 0 && (
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 max-w-[96vw] flex items-center gap-1.5 px-2.5 py-1.5 rounded-2xl border border-white/20 bg-[#10131A]/92 text-[#F4F1EA] shadow-2xl">
            <button
              type="button"
              disabled={tapSyncLineIdx <= 0}
              onClick={() => setTapSyncLineIdx((i) => Math.max(0, i - 1))}
              className="min-h-[38px] min-w-[34px] flex items-center justify-center rounded-xl hover:bg-white/10 disabled:opacity-30"
              aria-label="Previous lyric line"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <span className="text-xs font-semibold tabular-nums whitespace-nowrap px-1">
              L{tapSyncLineIdx + 1}/{baseLines.length} ·{' '}
              {Object.keys(tapSyncDrafts[tapSyncLineIdx] || {}).length}/
              {baseLines[tapSyncLineIdx]?.words.length || 0}
            </span>

            <button
              type="button"
              disabled={tapSyncLineIdx >= baseLines.length - 1}
              onClick={() => setTapSyncLineIdx((i) => Math.min(baseLines.length - 1, i + 1))}
              className="min-h-[38px] min-w-[34px] flex items-center justify-center rounded-xl hover:bg-white/10 disabled:opacity-30"
              aria-label="Next lyric line"
            >
              <ChevronRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              disabled={tapSyncUndoStack.length === 0}
              onClick={handleTapSyncUndo}
              className="min-h-[38px] px-2.5 rounded-xl bg-white/10 hover:bg-white/18 disabled:opacity-35 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
            >
              <Undo2 className="w-3.5 h-3.5 shrink-0" />
              <span>Undo</span>
            </button>

            <button
              type="button"
              onClick={handleTapSyncRestartLine}
              className="min-h-[38px] px-2.5 rounded-xl bg-white/10 hover:bg-white/18 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Restart Line</span>
              <span className="sm:hidden">Reset</span>
            </button>

            <button
              type="button"
              onClick={() => void handleSaveAndExitTapSync()}
              className="min-h-[38px] px-3 rounded-xl bg-emerald-500 text-black hover:bg-emerald-400 text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap"
            >
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span>Save</span>
            </button>

            <button
              type="button"
              onClick={handleCancelTapSync}
              className="min-h-[38px] min-w-[34px] flex items-center justify-center rounded-xl hover:bg-white/12 opacity-75 hover:opacity-100"
              aria-label="Cancel Tap-Sync Mode"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </main>

      {/* Bottom minimal transport dock (hidden in Clean Capture Mode; compact height under mobile 15% cap) */}
      {!cleanCapture && (
        <footer
          className="relative z-20 shrink-0 px-safe pb-safe pt-1"
          style={{color: chromeInkColor}}
        >
          {/* Scrubber line */}
          <div className="flex items-center gap-3 px-1">
            <span
              ref={timeTextRef}
              className="text-xs font-semibold tabular-nums w-9 text-right opacity-75 shrink-0"
            >
              0:00
            </span>

            <div
              role="slider"
              tabIndex={0}
              aria-label="Seek audio position"
              aria-valuemin={0}
              aria-valuemax={Math.round(duration || 0)}
              aria-valuenow={Math.round(lyricClock)}
              className="relative flex-1 h-7 flex items-center cursor-pointer touch-none"
              onPointerDown={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                handleSeek((e.clientX - rect.left) / rect.width);
              }}
            >
              <div className="w-full h-[3px] rounded-full bg-current opacity-20 overflow-hidden">
                <div
                  ref={progressFillRef}
                  className="h-full w-full bg-current origin-left"
                  style={{transform: 'scaleX(0)'}}
                />
              </div>
            </div>

            <span className="text-xs font-semibold tabular-nums w-9 opacity-75 shrink-0">
              {formatTimecode(duration)}
            </span>
          </div>

          {/* Transport controls row */}
          <div className="flex items-center justify-between gap-2 px-1">
            {/* Quick mode switchers (left) */}
            <div className="flex items-center gap-1 min-w-0">
              <button
                type="button"
                onClick={() => {
                  if (transformMode === 'romanize-offline') handleSelectTransform('original');
                  else if (scriptHint === 'cjk') handleSelectTransform('romanize-ai');
                  else handleSelectTransform('romanize-offline');
                }}
                className={`min-h-[44px] px-2.5 rounded-xl text-xs font-semibold tracking-wide inline-flex items-center gap-1 whitespace-nowrap transition-colors ${
                  transformMode === 'romanize-offline' || transformMode === 'romanize-ai'
                    ? 'bg-current/20'
                    : 'opacity-70 hover:opacity-100 hover:bg-current/8'
                }`}
                title="Toggle romanization"
              >
                <span className="hidden sm:inline">Romanize</span>
                <span className="sm:hidden">Rom</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (transformMode === 'translate') handleSelectTransform('original');
                  else handleSelectTransform('translate');
                }}
                className={`min-h-[44px] px-2.5 rounded-xl text-xs font-semibold tracking-wide inline-flex items-center gap-1 whitespace-nowrap transition-colors ${
                  transformMode === 'translate'
                    ? 'bg-current/20'
                    : 'opacity-70 hover:opacity-100 hover:bg-current/8'
                }`}
                title={`Translate to ${settings.targetLang}`}
              >
                <Languages className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">Translate</span>
              </button>
            </div>

            {/* Center playback controls */}
            <div className="flex items-center gap-1 sm:gap-2">
              <button
                type="button"
                onClick={() => setShuffle((s) => !s)}
                className={`hidden sm:flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition-colors ${
                  shuffle ? 'bg-current/18 opacity-100' : 'opacity-60 hover:opacity-100 hover:bg-current/8'
                }`}
                aria-label="Toggle shuffle"
              >
                <Shuffle className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => handleStepTrack(-1)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl opacity-85 hover:opacity-100 hover:bg-current/10"
                aria-label="Previous track"
              >
                <SkipBack className="w-5 h-5" />
              </button>

              <button
                type="button"
                onClick={togglePlay}
                className="min-h-[48px] min-w-[56px] px-4 flex items-center justify-center rounded-2xl bg-current/15 hover:bg-current/22 transition-transform active:scale-95"
                aria-label={isPlaying ? 'Pause' : 'Play'}
              >
                {isPlaying ? (
                  <Pause className="w-5 h-5 fill-current" />
                ) : (
                  <Play className="w-5 h-5 fill-current ml-0.5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => handleStepTrack(1)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl opacity-85 hover:opacity-100 hover:bg-current/10"
                aria-label="Next track"
              >
                <SkipForward className="w-5 h-5" />
              </button>

              <button
                type="button"
                onClick={() =>
                  setLoopMode((m) => (m === 'off' ? 'all' : m === 'all' ? 'one' : 'off'))
                }
                className={`hidden sm:flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition-colors ${
                  loopMode !== 'off'
                    ? 'bg-current/18 opacity-100'
                    : 'opacity-60 hover:opacity-100 hover:bg-current/8'
                }`}
                aria-label={`Loop mode: ${loopMode}`}
                title={`Loop: ${loopMode}`}
              >
                {loopMode === 'one' ? (
                  <Repeat1 className="w-4 h-4" />
                ) : (
                  <Repeat className="w-4 h-4" />
                )}
              </button>
            </div>

            {/* Right quick drawer trigger label */}
            <div className="flex items-center justify-end gap-1 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setDrawerTab('style');
                  setDrawerOpen(true);
                }}
                className="min-h-[44px] px-2.5 rounded-xl text-xs font-semibold tracking-wide opacity-75 hover:opacity-100 hover:bg-current/8 whitespace-nowrap"
              >
                {theme.chromaEnabled ? 'Chroma' : 'Style'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDrawerTab('sources');
                  setDrawerOpen(true);
                }}
                className="hidden sm:inline-flex min-h-[44px] px-2.5 rounded-xl text-xs font-semibold tracking-wide opacity-75 hover:opacity-100 hover:bg-current/8 whitespace-nowrap"
              >
                Lyrics
              </button>
            </div>
          </div>
        </footer>
      )}

      {/* Subtle transient toast (hidden in Clean Capture Mode) */}
      {toast && !cleanCapture && (
        <div
          role="status"
          className="fixed top-16 left-1/2 -translate-x-1/2 z-[8000] px-4 py-2 rounded-xl bg-[#10131A]/95 text-[#F4F1EA] border border-white/15 text-sm font-semibold tracking-wide shadow-xl max-w-[92vw] text-center leading-snug"
        >
          {toast}
        </div>
      )}

      {/* Collapsible tabbed Control Drawer */}
      <ControlDrawer
        open={drawerOpen}
        activeTab={drawerTab}
        onSelectTab={setDrawerTab}
        onClose={() => setDrawerOpen(false)}
        isLightSurface={lightChrome && !theme.chromaEnabled}
      >
        {drawerTab === 'library' && (
          <LibraryTab
            tracks={tracks}
            activeTrackId={activeTrack.id}
            lyricStatusMap={lyricStatusMap}
            hasAudioUrlMap={hasAudioUrlMap}
            coverUrlMap={coverUrlMap}
            importProgress={importProgress}
            onSelectTrack={(id) => handleSelectTrack(id, false)}
            onAddFiles={handleAddFiles}
            onRelinkAudio={handleRelinkAudio}
            onRemoveAudio={handleRemoveTrackAudio}
            onRemoveTrack={handleRemoveTrack}
          />
        )}

        {drawerTab === 'sources' && (
          <SourcesTab
            track={activeTrack}
            currentLrc={activeLrcText}
            currentSource={activeLyricRecord?.source || ''}
            corsProxyUrl={settings.corsProxyUrl}
            onSaveLyrics={handleSaveLyrics}
            onOpenSettings={() => setDrawerTab('settings')}
          />
        )}

        {drawerTab === 'timing' && (
          <TimingTab
            track={activeTrack}
            lines={baseLines}
            isPlaying={isPlaying}
            duration={duration}
            offsetSec={timingOffsetSec}
            tapSyncActive={tapSyncActive}
            tapSyncDirty={Object.keys(tapSyncDrafts).length > 0}
            getCurrentTime={getCurrentTime}
            getAudioUrl={getAudioUrl}
            onOffsetChange={setTimingOffsetSec}
            onSeekAndPreview={handlePreviewWord}
            onStartTapSync={handleStartTapSync}
            onStopTapSync={() => void handleSaveAndExitTapSync()}
            onSaveElrc={(elrc, sourceLabel) => handleSaveLyrics(elrc, sourceLabel || 'Word Timing')}
            onOpenSources={() => setDrawerTab('sources')}
          />
        )}

        {drawerTab === 'style' && (
          <StyleTab
            theme={theme}
            onChange={handleUpdateTheme}
            activeCoverUrl={activeCoverUrl}
            activeTrackId={activeTrack.id}
            activeTrackTitle={activeTrack.title}
            activeTrackArtist={activeTrack.artist}
          />
        )}

        {drawerTab === 'tags' && (
          <TagsTab
            track={activeTrack}
            activeCoverUrl={activeCoverUrl}
            coverSourceLabel={
              activeCoverMeta?.source === 'custom'
                ? 'Custom Cover'
                : activeCoverMeta?.source === 'embedded'
                  ? 'Embedded Art'
                  : 'Generated Fallback'
            }
            onSaveTrack={handleSaveTrackMeta}
            onResetTrack={handleResetTrack}
          />
        )}

        {drawerTab === 'settings' && (
          <SettingsTab
            settings={settings}
            transformMode={transformMode}
            transformBusy={transformBusy}
            transformError={transformError}
            scriptHint={scriptHint}
            cacheCounts={{
              tracks: tracks.length,
              lyrics: Object.keys(lyricsMap).length,
              transforms: transformCacheCount,
              covers: customCoverCount,
            }}
            storageQuota={storageQuota}
            onUpdateSettings={handleUpdateSettings}
            onSelectTransform={handleSelectTransform}
            onExportJson={handleExportJson}
            onExportLrc={handleExportLrc}
            onImportFile={handleImportFile}
            onClearTransforms={handleClearTransforms}
            onClearCachedCovers={handleClearCachedCovers}
            onRequestPersist={handleRequestPersist}
            onClearStoredAudio={handleClearAllStoredAudio}
            onLoadPlaylistUrl={handleLoadPlaylistUrl}
            onGeminiKeyChange={(saved) => {
              setTransformError(null);
              showToast(
                saved
                  ? 'Gemini API key saved locally in this browser'
                  : 'Cleared local Gemini API key',
              );
            }}
          />
        )}
      </ControlDrawer>
    </div>
  );
}
