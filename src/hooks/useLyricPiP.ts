import React, {useCallback, useEffect, useRef, useState} from 'react';
import {LyricLine, ThemeSettings} from '../types';
import {findActiveLineIndex, findActiveWordIndex} from '../utils/lrcParser';

const PIP_WIDTH = 640;
const PIP_HEIGHT = 360;
const PAD_X = 38;
const PAD_TOP = 54;
const PAD_BOTTOM = 42;
const BG_TICK_MS = 150;

interface CanvasVideoTrack extends MediaStreamTrack {
  requestFrame?: () => void;
}

interface UseLyricPiPOptions {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  lines: LyricLine[];
  getCurrentTime: () => number;
  timingOffsetSec: number;
  theme: ThemeSettings;
  isPlaying: boolean;
  trackTitle: string;
  trackArtist: string;
  duration: number;
  onMediaPlay?: () => void;
  onMediaPause?: () => void;
  onNotify?: (msg: string) => void;
}

interface WrappedWord {
  text: string;
  wordIndex: number;
  width: number;
}

interface WrappedRow {
  words: WrappedWord[];
  totalWidth: number;
}

function getContrastInk(bgHex: string): string {
  const clean = bgHex.replace('#', '');
  if (clean.length !== 6) return '#FFFFFF';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return '#FFFFFF';
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.56 ? '#0B0C0E' : '#FFFFFF';
}

function createLinearGradientByAngle(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  angleDeg: number,
  startColor: string,
  endColor: string,
): CanvasGradient {
  // Convert CSS angle (0deg = bottom->top, 90deg = left->right) to canvas vector
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  const cx = w / 2;
  const cy = h / 2;
  const halfLen = (Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad))) / 2;
  const dx = Math.cos(rad) * halfLen;
  const dy = Math.sin(rad) * halfLen;
  const grad = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
  grad.addColorStop(0, startColor);
  grad.addColorStop(1, endColor);
  return grad;
}

function wrapWordsIntoRows(
  ctx: CanvasRenderingContext2D,
  rawWords: string[],
  maxWidth: number,
  spaceWidth: number,
): WrappedRow[] {
  const rows: WrappedRow[] = [];
  let current: WrappedWord[] = [];
  let currentWidth = 0;

  for (let i = 0; i < rawWords.length; i++) {
    const text = rawWords[i];
    const width = ctx.measureText(text).width;
    const nextWidth = current.length === 0 ? width : currentWidth + spaceWidth + width;
    if (current.length > 0 && nextWidth > maxWidth) {
      rows.push({words: current, totalWidth: currentWidth});
      current = [{text, wordIndex: i, width}];
      currentWidth = width;
    } else {
      current.push({text, wordIndex: i, width});
      currentWidth = nextWidth;
    }
  }
  if (current.length > 0) {
    rows.push({words: current, totalWidth: currentWidth});
  }
  return rows;
}

function checkPiPSupport(): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;
  const hasDocPiP = Boolean(
    'pictureInPictureEnabled' in document && document.pictureInPictureEnabled,
  );
  const hasVideoPiP =
    typeof HTMLVideoElement !== 'undefined' &&
    typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function';
  const hasCaptureStream =
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function';
  return hasDocPiP && hasVideoPiP && hasCaptureStream;
}

function syncMediaSessionPlaybackState(playing: boolean): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  } catch {
    // Ignore on restricted browsers
  }
}

export function useLyricPiP({
  audioRef,
  lines,
  getCurrentTime,
  timingOffsetSec,
  theme,
  isPlaying,
  trackTitle,
  trackArtist,
  duration,
  onMediaPlay,
  onMediaPause,
  onNotify,
}: UseLyricPiPOptions) {
  const [isPiPSupported] = useState<boolean>(() => checkPiPSupport());
  const [isPiPActive, setIsPiPActive] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const intervalRef = useRef<number | null>(null);
  const cleanupAudioListenersRef = useRef<(() => void) | null>(null);
  const internalVideoActionRef = useRef<boolean>(false);
  const lastSigRef = useRef<string>('');
  const dirtyRef = useRef<boolean>(true);
  const activeRef = useRef<boolean>(false);

  // Latest state ref so background timers & audio events never restart the MediaStream
  const latestRef = useRef({
    lines,
    getCurrentTime,
    timingOffsetSec,
    theme,
    isPlaying,
    trackTitle,
    trackArtist,
    duration,
    onMediaPlay,
    onMediaPause,
  });
  latestRef.current = {
    lines,
    getCurrentTime,
    timingOffsetSec,
    theme,
    isPlaying,
    trackTitle,
    trackArtist,
    duration,
    onMediaPlay,
    onMediaPause,
  };

  const pushStreamFrame = useCallback(() => {
    const track = streamRef.current?.getVideoTracks()[0] as CanvasVideoTrack | undefined;
    if (track && typeof track.requestFrame === 'function') {
      try {
        track.requestFrame();
      } catch {
        // Ignore if stream ended mid-frame
      }
    }
  }, []);

  const stopLoopsOnly = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (intervalRef.current !== null) {
      window.clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (cleanupAudioListenersRef.current) {
      cleanupAudioListenersRef.current();
      cleanupAudioListenersRef.current = null;
    }
  }, []);

  const stopStreamAndLoop = useCallback(() => {
    activeRef.current = false;
    stopLoopsOnly();

    const video = videoRef.current;
    if (video) {
      internalVideoActionRef.current = true;
      try {
        video.pause();
        if (video.srcObject) {
          video.srcObject = null;
        }
      } finally {
        window.setTimeout(() => {
          internalVideoActionRef.current = false;
        }, 0);
      }
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    lastSigRef.current = '';
    setIsPiPActive(false);
  }, [stopLoopsOnly]);

  const drawFrame = useCallback(
    (force = false): string => {
      const canvas = canvasRef.current;
      if (!canvas) return '';
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';

      const {
        lines: curLines,
        getCurrentTime: readTime,
        timingOffsetSec: offset,
        theme: curTheme,
        isPlaying: playingState,
        trackTitle: title,
        trackArtist: artist,
        duration: durState,
      } = latestRef.current;

      // Read audio element directly so background/minimized updates never lag behind React state
      const audioEl = audioRef.current;
      const rawTime = audioEl ? audioEl.currentTime : readTime();
      const dur =
        audioEl && Number.isFinite(audioEl.duration) && audioEl.duration > 0
          ? audioEl.duration
          : durState;
      const playing = audioEl ? !audioEl.paused && !audioEl.ended : playingState;

      const effectiveT = rawTime - offset;
      const li = findActiveLineIndex(curLines, effectiveT);
      const activeLine = li >= 0 ? curLines[li] : undefined;
      const wi = activeLine ? findActiveWordIndex(activeLine, effectiveT) : -1;
      const progressStep = dur > 0 ? Math.floor((rawTime / dur) * 200) : 0;

      const sig = [
        title,
        artist,
        li,
        wi,
        playing ? 1 : 0,
        progressStep,
        curTheme.chromaEnabled ? curTheme.chromaColor : 'nc',
        curTheme.gradientEnabled ? 1 : 0,
        curTheme.gradientAngle,
        curTheme.bgColor,
        curTheme.bgGradientEnd,
        curTheme.textColor,
        curTheme.textGradientEnd,
        curTheme.fontWeight,
        curTheme.uppercase ? 1 : 0,
        activeLine?.text || '',
      ].join('|');

      if (!force && !dirtyRef.current && sig === lastSigRef.current) {
        return sig;
      }
      dirtyRef.current = false;
      lastSigRef.current = sig;

      const w = PIP_WIDTH;
      const h = PIP_HEIGHT;
      const contentW = w - PAD_X * 2;
      const contentH = h - PAD_TOP - PAD_BOTTOM;

      // 1. Background (respects Chroma Key & Custom Palette Gradient)
      if (curTheme.chromaEnabled) {
        ctx.fillStyle = curTheme.chromaColor;
        ctx.fillRect(0, 0, w, h);
      } else if (curTheme.gradientEnabled) {
        ctx.fillStyle = createLinearGradientByAngle(
          ctx,
          w,
          h,
          curTheme.gradientAngle,
          curTheme.bgColor,
          curTheme.bgGradientEnd,
        );
        ctx.fillRect(0, 0, w, h);
      } else {
        ctx.fillStyle = curTheme.bgColor;
        ctx.fillRect(0, 0, w, h);
      }

      const inkColor = curTheme.chromaEnabled
        ? getContrastInk(curTheme.chromaColor)
        : curTheme.textColor;

      const inkFill: string | CanvasGradient =
        !curTheme.chromaEnabled && curTheme.gradientEnabled
          ? createLinearGradientByAngle(
              ctx,
              w,
              h,
              curTheme.gradientAngle,
              curTheme.textColor,
              curTheme.textGradientEnd,
            )
          : inkColor;

      // 2. Minimal header meta (STACK + track title + live PLAYING/PAUSED badge)
      ctx.save();
      ctx.fillStyle = inkColor;
      ctx.globalAlpha = 0.56;
      ctx.font = '700 18px "Barlow Condensed", system-ui, sans-serif';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillText('STACK', PAD_X, 20);

      const statusText = playing ? 'PLAYING' : 'PAUSED';
      ctx.textAlign = 'right';
      ctx.font = '600 15px "Barlow Condensed", system-ui, sans-serif';
      ctx.fillText(statusText, w - PAD_X, 22);

      ctx.textAlign = 'left';
      ctx.font = '500 17px "Barlow Condensed", system-ui, sans-serif';
      ctx.globalAlpha = 0.45;
      const maxTitleW = w - PAD_X * 2 - 150;
      const metaLabel = title || 'Untitled';
      ctx.fillText(metaLabel, PAD_X + 58, 21, Math.max(40, maxTitleW));
      ctx.restore();

      // 3. Lyric text (or track title fallback when waiting / no lyrics)
      const transform = (s: string) => (curTheme.uppercase ? s.toUpperCase() : s);

      if (!activeLine || !activeLine.text.trim()) {
        ctx.save();
        ctx.fillStyle = inkFill;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `${curTheme.fontWeight} 64px "Big Shoulders Display", "Arial Narrow", Impact, sans-serif`;
        const fallbackText = transform(
          curLines.length > 0 ? title || 'STACK' : title || 'NO LYRICS',
        );
        ctx.fillText(fallbackText, w / 2, h / 2 - 10, contentW);

        ctx.globalAlpha = 0.6;
        ctx.font = '600 22px "Barlow Condensed", system-ui, sans-serif';
        const subText = curLines.length > 0 ? artist || 'Ready to play' : 'Add lyrics to sync';
        ctx.fillText(subText, w / 2, h / 2 + 40, contentW);
        ctx.restore();
      } else {
        const rawWords =
          activeLine.words && activeLine.words.length > 0
            ? activeLine.words.map((wd) => transform(wd.text))
            : activeLine.text
                .trim()
                .split(/\s+/)
                .map(transform);

        let fontSize = rawWords.length <= 3 ? 98 : rawWords.length <= 6 ? 78 : 64;
        const minFontSize = 32;
        let rows: WrappedRow[] = [];
        let spaceW = 14;
        let lineHeight = fontSize * 0.94;

        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';

        while (fontSize >= minFontSize) {
          ctx.font = `${curTheme.fontWeight} ${fontSize}px "Big Shoulders Display", "Arial Narrow", Impact, sans-serif`;
          spaceW = Math.max(8, fontSize * 0.21);
          lineHeight = fontSize * 0.96;
          rows = wrapWordsIntoRows(ctx, rawWords, contentW, spaceW);
          const maxRows = 3;
          const fitsHeight = rows.length * lineHeight <= contentH;
          const fitsWidth = rows.every((r) => r.totalWidth <= contentW + 1);
          if ((rows.length <= maxRows && fitsHeight && fitsWidth) || fontSize === minFontSize) {
            break;
          }
          fontSize -= 4;
        }

        const blockH = rows.length * lineHeight;
        const startY = PAD_TOP + (contentH - blockH) / 2 + lineHeight / 2;
        const hasHighlight = wi >= 0 && rawWords.length > 1;

        for (let rIdx = 0; rIdx < rows.length; rIdx++) {
          const row = rows[rIdx];
          let x = (w - row.totalWidth) / 2;
          const y = startY + rIdx * lineHeight;

          for (let wIdx = 0; wIdx < row.words.length; wIdx++) {
            const word = row.words[wIdx];
            const isCurrent = hasHighlight && word.wordIndex === wi;
            const isPast = hasHighlight && word.wordIndex < wi;

            ctx.save();
            ctx.fillStyle = inkFill;
            ctx.globalAlpha = !hasHighlight ? 1 : isCurrent ? 1 : isPast ? 0.8 : 0.36;
            ctx.fillText(word.text, x, y);

            if (isCurrent) {
              ctx.globalAlpha = 0.85;
              const barH = Math.max(3, Math.round(fontSize * 0.055));
              const barY = Math.round(y + fontSize * 0.41);
              ctx.fillRect(x, barY, word.width, barH);
            }
            ctx.restore();

            x += word.width + spaceW;
          }
        }
      }

      // 4. Minimal bottom progress bar
      if (dur > 0) {
        const pct = Math.max(0, Math.min(1, rawTime / dur));
        const barW = w - PAD_X * 2;
        const barY = h - 22;
        ctx.save();
        ctx.fillStyle = inkColor;
        ctx.globalAlpha = 0.2;
        ctx.fillRect(PAD_X, barY, barW, 3);
        ctx.globalAlpha = 0.8;
        ctx.fillRect(PAD_X, barY, barW * pct, 3);
        ctx.restore();
      }

      // Immediately push the freshly drawn frame to Android/Chromium floating PiP windows
      pushStreamFrame();

      return sig;
    },
    [audioRef, pushStreamFrame],
  );

  // Start background-safe update drivers:
  // - <audio> timeupdate / play / pause / seeked / ended events
  // - 150ms setInterval fallback (keeps running even when document.hidden === true on Android!)
  // - requestAnimationFrame while visible for ultra-responsive foreground word sync
  const startBackgroundSafeLoop = useCallback(() => {
    stopLoopsOnly();

    const startRafIfVisible = () => {
      if (!activeRef.current || document.hidden) return;
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      const tick = () => {
        if (!activeRef.current || document.hidden) {
          rafRef.current = 0;
          return;
        }
        drawFrame(false);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    };

    // 1. 150ms interval runs even when Android minimizes/hides the tab and suspends rAF
    intervalRef.current = window.setInterval(() => {
      if (!activeRef.current) return;
      drawFrame(false);
    }, BG_TICK_MS);

    // 2. Foreground rAF for instant word transitions while visible
    startRafIfVisible();

    // 3. Native <audio> events + visibilitychange for immediate transitions
    const audioEl = audioRef.current;
    const onTimeUpdate = () => {
      if (!activeRef.current) return;
      drawFrame(false);
    };
    const onAudioStateChange = () => {
      if (!activeRef.current) return;
      const el = audioRef.current;
      if (el) {
        syncMediaSessionPlaybackState(!el.paused && !el.ended);
      }
      dirtyRef.current = true;
      drawFrame(true);
    };
    const onVisibilityChange = () => {
      if (!activeRef.current) return;
      dirtyRef.current = true;
      drawFrame(true);
      if (document.hidden) {
        if (rafRef.current) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = 0;
        }
      } else {
        startRafIfVisible();
      }
    };

    if (audioEl) {
      audioEl.addEventListener('timeupdate', onTimeUpdate);
      audioEl.addEventListener('play', onAudioStateChange);
      audioEl.addEventListener('pause', onAudioStateChange);
      audioEl.addEventListener('seeked', onAudioStateChange);
      audioEl.addEventListener('ended', onAudioStateChange);
    }
    document.addEventListener('visibilitychange', onVisibilityChange);

    cleanupAudioListenersRef.current = () => {
      if (audioEl) {
        audioEl.removeEventListener('timeupdate', onTimeUpdate);
        audioEl.removeEventListener('play', onAudioStateChange);
        audioEl.removeEventListener('pause', onAudioStateChange);
        audioEl.removeEventListener('seeked', onAudioStateChange);
        audioEl.removeEventListener('ended', onAudioStateChange);
      }
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [audioRef, drawFrame, stopLoopsOnly]);

  // Mark canvas dirty and redraw immediately when React updates theme, track, lines, or play state
  useEffect(() => {
    dirtyRef.current = true;
    if (activeRef.current) {
      drawFrame(true);
    }
  }, [lines, theme, isPlaying, trackTitle, trackArtist, timingOffsetSec, duration, drawFrame]);

  // Create hidden canvas + muted playsInline video once and wire PiP lifecycle & transport sync
  useEffect(() => {
    if (typeof document === 'undefined') return;

    const canvas = document.createElement('canvas');
    canvas.width = PIP_WIDTH;
    canvas.height = PIP_HEIGHT;
    canvasRef.current = canvas;

    const video = document.createElement('video');
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('muted', '');
    // Keep video mounted (not display:none) so Android Chrome / Samsung Internet permit PiP
    video.style.position = 'fixed';
    video.style.width = '1px';
    video.style.height = '1px';
    video.style.opacity = '0.001';
    video.style.pointerEvents = 'none';
    video.style.bottom = '0';
    video.style.right = '0';
    video.style.zIndex = '-1';
    video.setAttribute('aria-hidden', 'true');
    video.tabIndex = -1;
    document.body.appendChild(video);
    videoRef.current = video;

    const handleLeavePiP = () => {
      stopStreamAndLoop();
    };

    // Some Android browsers route the floating PiP window's Play/Pause tap to the PiP <video> element
    const handlePiPVideoPlay = () => {
      if (!activeRef.current || internalVideoActionRef.current) return;
      latestRef.current.onMediaPlay?.();
      dirtyRef.current = true;
      drawFrame(true);
    };
    const handlePiPVideoPause = () => {
      if (!activeRef.current || internalVideoActionRef.current) return;
      latestRef.current.onMediaPause?.();
      dirtyRef.current = true;
      drawFrame(true);
    };

    video.addEventListener('leavepictureinpicture', handleLeavePiP);
    video.addEventListener('play', handlePiPVideoPlay);
    video.addEventListener('pause', handlePiPVideoPause);

    return () => {
      video.removeEventListener('leavepictureinpicture', handleLeavePiP);
      video.removeEventListener('play', handlePiPVideoPlay);
      video.removeEventListener('pause', handlePiPVideoPause);
      if (document.pictureInPictureElement === video) {
        document.exitPictureInPicture().catch(() => {});
      }
      stopStreamAndLoop();
      video.remove();
      videoRef.current = null;
      canvasRef.current = null;
    };
  }, [drawFrame, stopStreamAndLoop]);

  const togglePiP = useCallback(async () => {
    if (!isPiPSupported) {
      onNotify?.('Picture-in-Picture is not supported in this browser.');
      return;
    }

    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    if (document.pictureInPictureElement === video || activeRef.current) {
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        }
      } catch {
        // ignore exit errors
      }
      stopStreamAndLoop();
      return;
    }

    try {
      // Paint initial frame synchronously so the stream never starts blank
      dirtyRef.current = true;
      drawFrame(true);

      let stream: MediaStream;
      try {
        stream = canvas.captureStream(30);
      } catch {
        stream = canvas.captureStream(15);
      }
      streamRef.current = stream;
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;

      internalVideoActionRef.current = true;
      try {
        await video.play();
      } finally {
        internalVideoActionRef.current = false;
      }

      if (video.readyState < 1) {
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, 250);
          video.addEventListener(
            'loadedmetadata',
            () => {
              window.clearTimeout(timer);
              resolve();
            },
            {once: true},
          );
        });
      }

      await video.requestPictureInPicture();
      activeRef.current = true;
      setIsPiPActive(true);
      startBackgroundSafeLoop();

      // Re-draw & request frame once stream settles so Android immediately paints crisp art
      window.setTimeout(() => {
        if (activeRef.current) {
          dirtyRef.current = true;
          drawFrame(true);
        }
      }, 120);
      if (document.fonts?.ready) {
        document.fonts.ready
          .then(() => {
            if (activeRef.current) {
              dirtyRef.current = true;
              drawFrame(true);
            }
          })
          .catch(() => {});
      }
    } catch {
      stopStreamAndLoop();
      onNotify?.('Could not open Picture-in-Picture preview on this browser.');
    }
  }, [drawFrame, isPiPSupported, onNotify, startBackgroundSafeLoop, stopStreamAndLoop]);

  return {
    isPiPSupported,
    isPiPActive,
    togglePiP,
  };
}
