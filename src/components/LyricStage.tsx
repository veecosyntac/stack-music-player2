import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {LyricLine, ThemeSettings} from '../types';
import {findActiveLineIndex, findActiveWordIndex} from '../utils/lrcParser';
import {
  buildInterlockingPoster,
  computePortraitSplitTime,
  findPortraitSmartSplitIndex,
  POSTER_LINE_HEIGHT,
  PosterRow,
  PosterWordItem,
  shouldPortraitSmartSplit,
} from '../utils/posterLayout';

interface LyricStageProps {
  lines: LyricLine[];
  currentTime: number;
  timingOffsetSec?: number;
  theme: ThemeSettings;
  isPlaying: boolean;
  cleanCapture: boolean;
  leadInCountdown: number | null;
  trackTitle: string;
  trackArtist: string;
  tapSyncActive?: boolean;
  tapSyncLineIdx?: number;
  tapSyncStamped?: Record<number, number>;
  onTapSyncWord?: (wordIdx: number) => void;
  onDoubleTap: () => void;
  onSingleTap?: () => void;
}

const REF_FONT_SIZE = 100;

function getAnimClass(animation: ThemeSettings['animation']): string {
  switch (animation) {
    case 'mask-wipe':
      return 'anim-mask-wipe';
    case 'sharp-pop':
      return 'anim-sharp-pop';
    case 'slide-tilt':
      return 'anim-slide-tilt';
    case 'flash-cut':
    default:
      return 'anim-flash-cut';
  }
}

interface SlideSlice {
  key: string;
  lineSeed: number;
  words: string[];
  originalIndices: number[];
}

interface SplitPlan {
  isSplit: boolean;
  splitTime: number;
  slideA: SlideSlice;
  slideB: SlideSlice | null;
}

function readIsPortraitViewport(): boolean {
  if (typeof window === 'undefined') return true;
  return window.innerHeight > window.innerWidth * 1.15;
}

const LyricStageInner: React.FC<LyricStageProps> = ({
  lines,
  currentTime,
  timingOffsetSec = 0,
  theme,
  cleanCapture,
  leadInCountdown,
  trackTitle,
  trackArtist,
  tapSyncActive = false,
  tapSyncLineIdx = 0,
  tapSyncStamped,
  onTapSyncWord,
  onDoubleTap,
}) => {
  const effectiveTime = currentTime - timingOffsetSec;
  const stageRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const ratioCacheRef = useRef<Map<string, number>>(new Map());

  const [box, setBox] = useState<{w: number; h: number}>(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 390,
    h: typeof window !== 'undefined' ? Math.max(300, window.innerHeight - 140) : 640,
  }));
  const [isPortraitViewport, setIsPortraitViewport] = useState<boolean>(readIsPortraitViewport);
  const [fontReadyTick, setFontReadyTick] = useState(0);
  const lastTapRef = useRef<number>(0);

  // Gracefully map any legacy saved layout id ('split') to 'poster'
  const rawLayout = (theme.layout as string) === 'split' ? 'poster' : theme.layout;
  // In Tap-Sync Mode, always show the full interlocking line so every word is visible to tap
  const activeLayout = tapSyncActive ? 'poster' : rawLayout;
  const safeFitNoClip = theme.safeFitNoClip ?? true;
  const portraitSmartSplit = theme.portraitSmartSplit ?? true;
  const positionRandomness = Math.max(0, Math.min(100, theme.positionRandomness ?? 35));

  // Track exact viewport Portrait orientation rule (window.innerHeight > window.innerWidth * 1.15)
  useEffect(() => {
    const syncOrientation = () => {
      setIsPortraitViewport(readIsPortraitViewport());
    };
    syncOrientation();
    window.addEventListener('resize', syncOrientation);
    window.addEventListener('orientationchange', syncOrientation);
    return () => {
      window.removeEventListener('resize', syncOrientation);
      window.removeEventListener('orientationchange', syncOrientation);
    };
  }, []);

  // Re-measure once Big Shoulders Display finishes loading for exact glyph width ratios
  useEffect(() => {
    let active = true;
    if (document.fonts && typeof document.fonts.ready?.then === 'function') {
      document.fonts.ready.then(() => {
        if (active) {
          ratioCacheRef.current.clear();
          setFontReadyTick((t) => t + 1);
        }
      });
    }
    return () => {
      active = false;
    };
  }, []);

  // Lightweight ResizeObserver tracking full stage viewport in Portrait & Landscape
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBox((prev) =>
          Math.abs(prev.w - rect.width) > 0.5 || Math.abs(prev.h - rect.height) > 0.5
            ? {w: rect.width, h: rect.height}
            : prev,
        );
      }
      setIsPortraitViewport(readIsPortraitViewport());
    };

    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Flatten all words for Fixed Rolling Window layout
  const allWords = useMemo(() => {
    const flat: Array<{key: string; text: string; time: number; lineIdx: number; wordIdx: number}> = [];
    for (const line of lines) {
      for (let wi = 0; wi < line.words.length; wi++) {
        const w = line.words[wi];
        flat.push({
          key: `${line.index}-${wi}-${w.text}`,
          text: w.text,
          time: w.time,
          lineIdx: line.index,
          wordIdx: wi,
        });
      }
    }
    return flat;
  }, [lines]);

  // Suspend auto-advance when Tap-Sync Mode is ON
  const activeLineIdx = useMemo(() => {
    if (tapSyncActive) {
      return lines.length > 0 ? Math.max(0, Math.min(lines.length - 1, tapSyncLineIdx)) : -1;
    }
    return findActiveLineIndex(lines, effectiveTime);
  }, [effectiveTime, lines, tapSyncActive, tapSyncLineIdx]);

  const effectiveLineIdx = activeLineIdx >= 0 ? activeLineIdx : lines.length > 0 ? 0 : -1;
  const activeLine = effectiveLineIdx >= 0 ? lines[effectiveLineIdx] : null;
  const rawWordIdx = useMemo(
    () =>
      !tapSyncActive && activeLineIdx >= 0 && activeLine
        ? findActiveWordIndex(activeLine, effectiveTime)
        : -1,
    [activeLineIdx, activeLine, effectiveTime, tapSyncActive],
  );

  const formatWord = useCallback(
    (w: string) => (theme.uppercase ? w.toUpperCase() : w),
    [theme.uppercase],
  );

  const activeLineIndexKey = activeLine?.index ?? -1;
  const activeLineTextKey = activeLine?.text ?? '';
  const activeLineStart = activeLine?.time ?? 0;
  const activeLineEnd = activeLine?.endTime ?? 0;
  const activeLineHasWordSync = activeLine?.hasWordSync ?? false;

  // Pre-compute Portrait Smart-Split plan strictly once per line/orientation/toggle change
  const splitPlan = useMemo<SplitPlan>(() => {
    if (!activeLine || lines.length === 0) {
      const words = [formatWord(trackTitle || 'STACK'), formatWord(trackArtist || 'LOAD LYRICS')];
      return {
        isSplit: false,
        splitTime: Number.POSITIVE_INFINITY,
        slideA: {
          key: `empty::${words.join('|')}`,
          lineSeed: 0,
          words,
          originalIndices: words.map((_, i) => i),
        },
        slideB: null,
      };
    }

    const formattedWords = activeLine.words.map((w) => formatWord(w.text));
    const allIndices = formattedWords.map((_, i) => i);

    const allowSmartSplit =
      portraitSmartSplit &&
      isPortraitViewport &&
      !tapSyncActive &&
      (activeLayout === 'poster' || activeLayout === 'square');

    if (shouldPortraitSmartSplit(formattedWords, activeLine.text, allowSmartSplit)) {
      const rawWords = activeLine.words.map((w) => w.text);
      const splitIdx = findPortraitSmartSplitIndex(rawWords);
      const splitTime = computePortraitSplitTime(
        activeLine.words,
        splitIdx,
        activeLineStart,
        activeLineEnd,
        activeLineHasWordSync,
      );

      const wordsA = formattedWords.slice(0, splitIdx);
      const indicesA = allIndices.slice(0, splitIdx);
      const wordsB = formattedWords.slice(splitIdx);
      const indicesB = allIndices.slice(splitIdx);

      return {
        isSplit: true,
        splitTime,
        slideA: {
          key: `line-${activeLine.index}-sA-${splitIdx}`,
          lineSeed: activeLine.index * 2,
          words: wordsA,
          originalIndices: indicesA,
        },
        slideB: {
          key: `line-${activeLine.index}-sB-${splitIdx}`,
          lineSeed: activeLine.index * 2 + 1,
          words: wordsB,
          originalIndices: indicesB,
        },
      };
    }

    return {
      isSplit: false,
      splitTime: Number.POSITIVE_INFINITY,
      slideA: {
        key: `line-${activeLine.index}-full`,
        lineSeed: activeLine.index,
        words: formattedWords,
        originalIndices: allIndices,
      },
      slideB: null,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeLayout,
    activeLineEnd,
    activeLineHasWordSync,
    activeLineIndexKey,
    activeLineStart,
    activeLineTextKey,
    formatWord,
    isPortraitViewport,
    lines.length,
    portraitSmartSplit,
    tapSyncActive,
    trackArtist,
    trackTitle,
  ]);

  const isPreviewState = !tapSyncActive && (lines.length === 0 || activeLineIdx < 0);
  const showingSlideB =
    splitPlan.isSplit && splitPlan.slideB !== null && !isPreviewState && effectiveTime >= splitPlan.splitTime;
  const activeSlide = showingSlideB && splitPlan.slideB ? splitPlan.slideB : splitPlan.slideA;

  // Lightweight reveal-only state (strictly GPU opacity/transform updates on pre-reserved slots)
  const revealedCount = useMemo(() => {
    if (tapSyncActive) return activeSlide.originalIndices.length + (activeSlide.originalIndices[0] ?? 0);
    if (isPreviewState) return Number.POSITIVE_INFINITY;
    const minRevealedForSlide = (activeSlide.originalIndices[0] ?? 0) + 1;
    return Math.max(minRevealedForSlide, rawWordIdx + 1);
  }, [activeSlide.originalIndices, isPreviewState, rawWordIdx, tapSyncActive]);

  // Rolling window slice
  const rollingSlice = useMemo(() => {
    if (activeLayout !== 'rolling') {
      return {words: [] as Array<{key: string; text: string}>, signature: '', isPreview: true};
    }
    const winSize = theme.rollingCount;
    let latestIdx = -1;
    for (let i = 0; i < allWords.length; i++) {
      if (allWords[i].time <= effectiveTime) latestIdx = i;
      else break;
    }
    const slice =
      latestIdx < 0
        ? allWords.slice(0, winSize)
        : allWords.slice(Math.max(0, latestIdx - winSize + 1), latestIdx + 1);
    const items = slice.map((w) => ({
      key: `roll-${w.key}`,
      text: formatWord(w.text),
    }));
    return {
      words: items,
      signature: `roll::${items.map((x) => x.text).join('|')}`,
      isPreview: latestIdx < 0,
    };
  }, [activeLayout, allWords, effectiveTime, formatWord, theme.rollingCount]);

  // Single Punch active word (uses full line words regardless of Portrait Smart-Split)
  const punchWord = useMemo(() => {
    const fullWords = activeLine ? activeLine.words.map((w) => formatWord(w.text)) : splitPlan.slideA.words;
    const idx = isPreviewState ? 0 : Math.max(0, rawWordIdx);
    const text = fullWords[idx] || fullWords[0] || formatWord(trackTitle || 'STACK');
    return {
      key: `punch-${activeLineIndexKey}-${idx}-${text}`,
      text,
    };
  }, [activeLine, activeLineIndexKey, formatWord, isPreviewState, rawWordIdx, splitPlan.slideA.words, trackTitle]);

  const measureWordRatio = useCallback(
    (word: string): number => {
      const cacheKey = `${theme.fontWeight}|${theme.uppercase ? 1 : 0}|${fontReadyTick}|${word}`;
      const cached = ratioCacheRef.current.get(cacheKey);
      if (cached !== undefined) return cached;

      let ratio = 0;
      const measurer = measureRef.current;
      if (measurer) {
        measurer.textContent = word || 'M';
        const w = measurer.getBoundingClientRect().width;
        if (w > 0) ratio = w / REF_FONT_SIZE;
      }

      if (ratio <= 0) {
        let weighted = 0;
        for (const ch of word) {
          if (/[MW]/.test(ch)) weighted += 0.58;
          else if (/[IJ1il!|.,:'`]/.test(ch)) weighted += 0.24;
          else if (/[A-Z0-9]/.test(ch)) weighted += 0.41;
          else if (/[a-z]/.test(ch)) weighted += 0.35;
          else if (/[\u3000-\u9fff\uac00-\ud7af]/.test(ch)) weighted += 0.98;
          else weighted += 0.35;
        }
        ratio = Math.max(weighted, 0.75);
      }

      if (ratioCacheRef.current.size > 600) ratioCacheRef.current.clear();
      ratioCacheRef.current.set(cacheKey, ratio);
      return ratio;
    },
    [fontReadyTick, theme.fontWeight, theme.uppercase],
  );

  // Synchronous poster geometry calculation — computes ALL word slots ONCE per slide/resize
  // so Slide A -> Slide B and Line N -> Line N+1 render atomically with zero stale-frame jump!
  const computedLayout = useMemo(() => {
    const padPx = Math.max(16, Math.min(40, box.w * 0.04));
    const isSquare = activeLayout === 'square';
    const side = Math.min(box.w, box.h);

    const availW = isSquare
      ? Math.max(120, side * 0.92 - padPx * 2)
      : Math.max(120, box.w - padPx * 2);

    const extraBottomReserve = tapSyncActive ? 84 : 0;
    const availH = isSquare
      ? Math.max(120, side * 0.92 - padPx * 2)
      : Math.max(120, box.h - padPx * 2 - extraBottomReserve);

    if (activeLayout === 'poster' || isSquare) {
      const words = activeSlide.words.length > 0 ? activeSlide.words : ['STACK'];
      const ratios = words.map((w) => measureWordRatio(w));
      const poster = buildInterlockingPoster(
        words,
        ratios,
        availW,
        availH,
        activeSlide.lineSeed,
        safeFitNoClip,
        tapSyncActive ? Math.min(positionRandomness, 20) : positionRandomness,
        activeSlide.originalIndices,
      );
      return {
        poster,
        singleFontSize: 120,
        rollingFontSize: 80,
      };
    }

    if (activeLayout === 'punch') {
      const r = Math.max(0.32, measureWordRatio(punchWord.text)) + (safeFitNoClip ? 0.16 : 0.08);
      const byW = (availW * 0.92) / r;
      const byH = (availH * 0.88) / POSTER_LINE_HEIGHT;
      return {
        poster: {rows: [] as PosterRow[], colGap: 8, rowGap: 6},
        singleFontSize: Math.max(40, Math.min(byW, byH)),
        rollingFontSize: 80,
      };
    }

    const list = rollingSlice.words.length > 0 ? rollingSlice.words.map((w) => w.text) : ['STACK'];
    const maxRatio =
      Math.max(...list.map((w) => measureWordRatio(w)), 0.8) + (safeFitNoClip ? 0.16 : 0.08);
    const byW = (availW * 0.92) / maxRatio;
    const byH =
      (availH * 0.92) / (Math.max(theme.rollingCount, list.length) * POSTER_LINE_HEIGHT);
    return {
      poster: {rows: [] as PosterRow[], colGap: 8, rowGap: 6},
      singleFontSize: 120,
      rollingFontSize: Math.max(24, Math.min(byW, byH)),
    };
  }, [
    activeLayout,
    activeSlide,
    box.h,
    box.w,
    measureWordRatio,
    positionRandomness,
    punchWord.text,
    rollingSlice.words,
    safeFitNoClip,
    tapSyncActive,
    theme.rollingCount,
  ]);

  const {poster: posterLayout, singleFontSize, rollingFontSize} = computedLayout;

  const handlePointerUp = () => {
    if (tapSyncActive) return;
    const now = performance.now();
    if (now - lastTapRef.current < 320) {
      onDoubleTap();
      lastTapRef.current = 0;
    } else {
      lastTapRef.current = now;
    }
  };

  const useTextGradient = theme.gradientEnabled && !theme.chromaEnabled;
  const wordColorStyle: React.CSSProperties = useTextGradient
    ? {
        backgroundImage: `linear-gradient(${theme.gradientAngle}deg, ${theme.textColor}, ${theme.textGradientEnd})`,
        WebkitBackgroundClip: 'text',
        backgroundClip: 'text',
        color: 'transparent',
        WebkitTextFillColor: 'transparent',
      }
    : {
        color: theme.textColor,
      };

  const animClass = getAnimClass(theme.animation);
  const isMaskWipe = theme.animation === 'mask-wipe' && !tapSyncActive;
  const isSquare = activeLayout === 'square';
  const stagePad = 'clamp(16px, 4vw, 40px)';

  const renderAnimatedGlyph = (
    text: string,
    isPreview: boolean,
    revealed: boolean,
    scaleX = 1,
    disableAnim = false,
  ) => {
    const safeScaleX = Math.max(0.86, Math.min(1.12, scaleX));
    const shouldAnimate = revealed && !disableAnim && !isPreview;
    const glyphSpan = (
      <span
        className={`font-display-lyric inline-block whitespace-nowrap tracking-[-0.015em] ${
          isPreview && !disableAnim ? 'opacity-92' : ''
        } ${shouldAnimate ? animClass : ''}`}
        style={{
          ...wordColorStyle,
          fontWeight: theme.fontWeight,
          lineHeight: POSTER_LINE_HEIGHT,
          paddingInline: '0.08em',
          paddingBlock: '0.04em',
          marginInline: '-0.08em',
          willChange: 'transform, opacity',
        }}
      >
        {text}
      </span>
    );

    const innerContent =
      safeScaleX !== 1 ? (
        <span
          className="inline-block origin-center"
          style={{transform: `scaleX(${safeScaleX.toFixed(3)})`, willChange: 'transform'}}
        >
          {glyphSpan}
        </span>
      ) : (
        glyphSpan
      );

    if (isMaskWipe) {
      return (
        <span
          className="inline-flex items-end justify-center overflow-hidden"
          style={{
            paddingInline: '0.08em',
            paddingBlock: '0.04em',
            marginInline: '-0.08em',
            marginBlock: '-0.04em',
          }}
        >
          {innerContent}
        </span>
      );
    }

    return innerContent;
  };

  const renderPosterWord = (item: PosterWordItem, fullWidth = false) => {
    const revealed = item.index < revealedCount;
    const isStamped = tapSyncActive && tapSyncStamped?.[item.index] !== undefined;

    if (tapSyncActive) {
      return (
        <button
          key={`tap-${activeSlide.key}-${item.index}`}
          type="button"
          onPointerDown={(e) => {
            e.stopPropagation();
            onTapSyncWord?.(item.index);
          }}
          className={`relative overflow-visible flex flex-col items-center justify-end shrink-0 cursor-pointer transition-opacity duration-150 focus:outline-none ${
            fullWidth ? 'w-full' : ''
          } ${isStamped ? 'opacity-100' : 'opacity-50 hover:opacity-80'}`}
          style={{
            fontSize: `${item.fontSize.toFixed(2)}px`,
            lineHeight: POSTER_LINE_HEIGHT,
            paddingInline: '0.08em',
            paddingBlock: '0.04em',
            transform: isStamped ? 'scale(1.02)' : undefined,
            contain: 'layout style',
          }}
        >
          {renderAnimatedGlyph(item.text, false, true, item.scaleX, true)}
          <span
            className={`block w-full h-[3px] rounded-full mt-1 transition-opacity ${
              isStamped ? 'bg-emerald-400 opacity-100' : 'bg-current opacity-25'
            }`}
          />
        </button>
      );
    }

    // Pre-reserved stable slot: NEVER unmounted or re-keyed on reveal!
    // Upcoming words sit in their final layout position at opacity: 0; pointer-events: none.
    return (
      <div
        key={`slot-${activeSlide.key}-${item.index}`}
        className={`overflow-visible flex items-baseline justify-center shrink-0 ${
          fullWidth ? 'w-full' : ''
        }`}
        style={{
          fontSize: `${item.fontSize.toFixed(2)}px`,
          lineHeight: POSTER_LINE_HEIGHT,
          paddingInline: '0.08em',
          paddingBlock: '0.04em',
          opacity: revealed ? 1 : 0,
          pointerEvents: 'none',
          willChange: 'transform, opacity',
          contain: 'layout style',
        }}
      >
        {renderAnimatedGlyph(item.text, isPreviewState, revealed, item.scaleX)}
      </div>
    );
  };

  return (
    <div
      ref={stageRef}
      onPointerUp={handlePointerUp}
      className="relative flex-1 w-full h-full flex items-center justify-center overflow-hidden select-none touch-manipulation box-border"
      style={{contain: 'layout style'}}
    >
      {/* Hidden offscreen span using identical display font metrics for exact width-fit */}
      <span
        ref={measureRef}
        aria-hidden="true"
        className="font-display-lyric pointer-events-none fixed -top-[9999px] left-0 whitespace-nowrap tracking-[-0.015em] opacity-0"
        style={{
          fontSize: `${REF_FONT_SIZE}px`,
          fontWeight: theme.fontWeight,
          lineHeight: POSTER_LINE_HEIGHT,
        }}
      />

      {/* Lead-in countdown overlay for Clean Capture screen recording */}
      {leadInCountdown !== null && leadInCountdown > 0 && (
        <div className="absolute inset-0 z-30 flex items-center justify-center pointer-events-none">
          <div
            className="font-display-lyric font-extrabold leading-none tabular-nums anim-sharp-pop"
            key={leadInCountdown}
            style={{
              fontSize: `clamp(6rem, 32vw, 22rem)`,
              color: theme.textColor,
            }}
          >
            {leadInCountdown}
          </div>
        </div>
      )}

      {/* Main full-bleed canvas with safe outer margin & GPU layer isolation */}
      <div
        className={`flex flex-col justify-center w-full max-h-full max-w-full overflow-visible box-border ${
          isSquare
            ? 'aspect-square max-w-[min(92vw,92dvh)] max-h-[min(92vw,92dvh)] border border-current/15'
            : 'h-full'
        } ${leadInCountdown !== null && leadInCountdown > 0 ? 'opacity-10' : 'opacity-100'}`}
        style={{
          padding: stagePad,
          paddingBottom: tapSyncActive ? 'calc(clamp(16px, 4vw, 40px) + 64px)' : stagePad,
          fontWeight: theme.fontWeight,
          color: theme.textColor,
          lineHeight: POSTER_LINE_HEIGHT,
          transition: 'opacity 140ms ease',
          contain: 'layout style',
          willChange: 'transform, opacity',
        }}
      >
        {(activeLayout === 'poster' || isSquare) && (
          <div
            key={activeSlide.key}
            className="flex flex-col justify-center items-center w-full max-h-full overflow-visible"
            style={{
              gap: `${posterLayout.rowGap}px`,
              willChange: 'transform, opacity',
              contain: 'layout style',
            }}
          >
            {posterLayout.rows.map((row) => {
              const rowTransform =
                row.offsetX !== 0 ? `translate3d(${row.offsetX}px, 0, 0)` : undefined;

              if (row.kind === 'row') {
                return (
                  <div
                    key={row.key}
                    className={`flex items-baseline w-full flex-nowrap overflow-visible ${
                      row.edgeFlush ? 'justify-between max-w-[92%]' : 'justify-center'
                    }`}
                    style={{
                      gap: `${posterLayout.colGap}px`,
                      transform: rowTransform,
                      willChange: rowTransform ? 'transform' : undefined,
                      contain: 'layout style',
                    }}
                  >
                    {row.items.map((item) => renderPosterWord(item, row.items.length === 1))}
                  </div>
                );
              }

              // Interlocking cluster: 2-row mini-stack tucked neatly beside tall anchor word
              const innerGap = Math.max(3, Math.round(posterLayout.rowGap * 0.7));
              const anchorEl = (
                <div
                  className="flex items-center justify-center overflow-visible min-w-0"
                  style={{flex: `${row.anchorWidthPct} 1 0%`}}
                >
                  {renderPosterWord(row.anchor, true)}
                </div>
              );

              const clusterAlignClass =
                row.anchorSide === 'left' ? 'items-start' : 'items-end';
              const miniJustifyClass =
                row.anchorSide === 'left' ? 'justify-start' : 'justify-end';

              const clusterEl = (
                <div
                  className={`flex flex-col justify-center ${clusterAlignClass} min-w-0 overflow-visible`}
                  style={{
                    flex: `${row.clusterWidthPct} 1 0%`,
                    gap: `${innerGap}px`,
                  }}
                >
                  <div
                    className={`flex items-baseline ${miniJustifyClass} w-full flex-nowrap overflow-visible`}
                    style={{gap: `${posterLayout.colGap}px`}}
                  >
                    {row.topMini.map((item) => renderPosterWord(item, row.topMini.length === 1))}
                  </div>
                  <div
                    className={`flex items-baseline ${miniJustifyClass} w-full flex-nowrap overflow-visible`}
                    style={{gap: `${posterLayout.colGap}px`}}
                  >
                    {row.bottomMini.map((item) => renderPosterWord(item, row.bottomMini.length === 1))}
                  </div>
                </div>
              );

              return (
                <div
                  key={row.key}
                  className="flex items-center justify-center w-full max-w-[92%] flex-nowrap overflow-visible"
                  style={{
                    gap: `${posterLayout.colGap}px`,
                    transform: rowTransform,
                    willChange: rowTransform ? 'transform' : undefined,
                    contain: 'layout style',
                  }}
                >
                  {row.anchorSide === 'left' ? (
                    <>
                      {anchorEl}
                      {clusterEl}
                    </>
                  ) : (
                    <>
                      {clusterEl}
                      {anchorEl}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {activeLayout === 'rolling' && (
          <div
            className="flex flex-col items-center justify-center w-full max-h-full gap-[0.04em] overflow-visible"
            style={{contain: 'layout style', willChange: 'transform, opacity'}}
          >
            {rollingSlice.words.map((item) => (
              <div
                key={item.key}
                className="overflow-visible w-full text-center flex justify-center"
                style={{
                  fontSize: `${rollingFontSize.toFixed(1)}px`,
                  lineHeight: POSTER_LINE_HEIGHT,
                  paddingInline: '0.08em',
                  paddingBlock: '0.04em',
                }}
              >
                {renderAnimatedGlyph(item.text, rollingSlice.isPreview, true)}
              </div>
            ))}
          </div>
        )}

        {activeLayout === 'punch' && (
          <div
            className="flex items-center justify-center w-full h-full max-h-full overflow-visible"
            style={{contain: 'layout style', willChange: 'transform, opacity'}}
          >
            <div
              key={punchWord.key}
              className="overflow-visible w-full text-center flex justify-center"
              style={{
                fontSize: `${singleFontSize.toFixed(1)}px`,
                lineHeight: POSTER_LINE_HEIGHT,
                paddingInline: '0.08em',
                paddingBlock: '0.04em',
              }}
            >
              {renderAnimatedGlyph(punchWord.text, isPreviewState, true)}
            </div>
          </div>
        )}
      </div>

      {/* Subtle hint only on initial empty state */}
      {lines.length === 0 && !cleanCapture && (
        <div
          className="absolute bottom-6 left-1/2 -translate-x-1/2 text-sm font-ui tracking-wider opacity-60 whitespace-nowrap"
          style={{color: theme.textColor}}
        >
          Open Lyric Sources to fetch or paste LRC lyrics
        </div>
      )}
    </div>
  );
};

export const LyricStage = React.memo(LyricStageInner);
