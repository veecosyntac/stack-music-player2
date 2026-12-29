import {useCallback, useEffect, useRef} from 'react';
import {TrackMeta} from '../types';
import {getCustomCover, getEmbeddedCover} from '../utils/db';
import {blobToMediaSessionJpegDataUrl, getFallbackCoverDataUrl} from '../utils/coverArt';
import {pickBestArtist} from '../utils/id3Parser';

interface UseMediaSessionOptions {
  track: TrackMeta;
  isPlaying: boolean;
  duration: number;
  getCurrentTime: () => number;
  syncVersion: number;
  onPlay: () => void;
  onPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeekTo: (seconds: number, fastSeek?: boolean) => void;
}

export interface MediaSessionSyncOverride {
  track?: TrackMeta;
  coverBlob?: Blob | null;
  forceRefresh?: boolean;
}

export function useMediaSession({
  track,
  isPlaying,
  duration,
  getCurrentTime,
  syncVersion,
  onPlay,
  onPause,
  onPrev,
  onNext,
  onSeekTo,
}: UseMediaSessionOptions) {
  const latestHandlers = useRef({onPlay, onPause, onPrev, onNext, onSeekTo, duration, track});
  latestHandlers.current = {onPlay, onPause, onPrev, onNext, onSeekTo, duration, track};

  const updatePositionState = useCallback(
    (overridePos?: number, overrideDuration?: number) => {
      if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
      const ms = navigator.mediaSession;
      if (typeof ms.setPositionState !== 'function') return;

      const dur = overrideDuration ?? latestHandlers.current.duration;
      if (!Number.isFinite(dur) || dur <= 0) return;

      const rawPos = overridePos ?? getCurrentTime();
      const pos = Math.max(0, Math.min(dur, Number.isFinite(rawPos) ? rawPos : 0));

      try {
        ms.setPositionState({
          duration: dur,
          playbackRate: 1,
          position: pos,
        });
      } catch {
        // Ignore transient invalid state on older Android browsers
      }
    },
    [getCurrentTime],
  );

  // Encodes the active track's cover (custom override -> embedded APIC -> poster fallback)
  // onto a 512x512 cover-cropped canvas exported as a JPEG Data URL (`data:image/jpeg;base64,...`)
  // so Android / Samsung Internet notification shades always render the thumbnail reliably.
  const syncMediaSessionNow = useCallback(
    async (override?: MediaSessionSyncOverride) => {
      if (
        typeof navigator === 'undefined' ||
        !('mediaSession' in navigator) ||
        typeof MediaMetadata === 'undefined'
      ) {
        return;
      }

      const targetTrack = override?.track ?? latestHandlers.current.track;
      const title = targetTrack.title?.trim() || 'Untitled Track';
      const artist = pickBestArtist(targetTrack.artist, targetTrack.albumArtist);
      const album = targetTrack.album?.trim() || 'STACK';

      let artworkDataUrl = '';

      try {
        if (override?.coverBlob) {
          const cacheKey = override.forceRefresh
            ? undefined
            : `${targetTrack.id}::override::${targetTrack.hasCustomCover ? 'c' : 'e'}`;
          artworkDataUrl = await blobToMediaSessionJpegDataUrl(override.coverBlob, cacheKey, 512);
        } else {
          let rec = await getCustomCover(targetTrack.id);
          let sourceTag = 'custom';
          if (!rec?.blob) {
            rec = await getEmbeddedCover(targetTrack.id);
            sourceTag = 'embedded';
          }
          if (rec?.blob) {
            const cacheKey = override?.forceRefresh
              ? undefined
              : `${targetTrack.id}::${sourceTag}::${rec.updatedAt}`;
            artworkDataUrl = await blobToMediaSessionJpegDataUrl(rec.blob, cacheKey, 512);
          }
        }
      } catch {
        artworkDataUrl = '';
      }

      if (!artworkDataUrl) {
        artworkDataUrl = getFallbackCoverDataUrl(targetTrack.id, title, artist);
      }

      const artwork: MediaImage[] = artworkDataUrl
        ? [{src: artworkDataUrl, sizes: '512x512', type: 'image/jpeg'}]
        : [];

      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title,
          artist,
          album,
          artwork,
        });
      } catch {
        // Safe no-op on restricted browsers
      }

      updatePositionState();
    },
    [updatePositionState],
  );

  // Sync automatically on track switch, tag/cover changes, playback changes, and seeks
  useEffect(() => {
    void syncMediaSessionNow();
  }, [
    track.id,
    track.title,
    track.artist,
    track.albumArtist,
    track.album,
    track.hasCustomCover,
    track.hasEmbeddedCover,
    isPlaying,
    syncVersion,
    syncMediaSessionNow,
  ]);

  // Playback state sync
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    } catch {
      // ignore
    }
    updatePositionState();
  }, [isPlaying, duration, syncVersion, updatePositionState]);

  // Wire hardware/OS MediaSession action handlers once
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;

    const bind = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Unsupported action on this platform
      }
    };

    bind('play', () => latestHandlers.current.onPlay());
    bind('pause', () => latestHandlers.current.onPause());
    bind('previoustrack', () => latestHandlers.current.onPrev());
    bind('nexttrack', () => latestHandlers.current.onNext());
    bind('seekto', (details) => {
      if (typeof details.seekTime !== 'number' || !Number.isFinite(details.seekTime)) return;
      const dur = latestHandlers.current.duration;
      const clamped =
        Number.isFinite(dur) && dur > 0
          ? Math.max(0, Math.min(dur, details.seekTime))
          : Math.max(0, details.seekTime);
      latestHandlers.current.onSeekTo(clamped, details.fastSeek);
    });

    return () => {
      bind('play', null);
      bind('pause', null);
      bind('previoustrack', null);
      bind('nexttrack', null);
      bind('seekto', null);
    };
  }, []);

  return {updatePositionState, syncMediaSessionNow};
}
