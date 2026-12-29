import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ChevronDown,
  Hand,
  Loader2,
  Play,
  Save,
  Sparkles,
  Wand2,
  Waves,
} from 'lucide-react';
import {LyricLine, TrackMeta} from '../../types';
import {exportLinesToElrc, formatLrcTimestamp, hashString} from '../../utils/lrcParser';
import {
  applyAlignedLineStarts,
  applyOffsetToLines,
  detectAudioOnsets,
  energySnapAlign,
  weightedFlowAlign,
} from '../../utils/autoTiming';
import {getAlignment, saveAlignment} from '../../utils/db';

interface TimingTabProps {
  track: TrackMeta;
  lines: LyricLine[];
  isPlaying: boolean;
  duration: number;
  offsetSec: number;
  tapSyncActive: boolean;
  tapSyncDirty: boolean;
  getCurrentTime: () => number;
  getAudioUrl: () => string;
  onOffsetChange: (offsetSec: number) => void;
  onSeekAndPreview: (seconds: number) => void;
  onStartTapSync: () => void;
  onStopTapSync: () => void;
  onSaveElrc: (elrc: string, sourceLabel?: string) => void | Promise<void>;
  onOpenSources: () => void;
}

type AutoMatchMode = 'weighted' | 'energy' | 'gemini';

const AUTO_MATCH_LABELS: Record<AutoMatchMode, {label: string; desc: string}> = {
  weighted: {
    label: 'Weighted Flow',
    desc: 'Instant offline syllable & punctuation cadence',
  },
  energy: {
    label: 'Energy Snap',
    desc: 'One-shot Web Audio peak/onset alignment',
  },
  gemini: {
    label: 'Gemini Align',
    desc: 'One-time AI phrase alignment cached in IndexedDB',
  },
};

export const TimingTab: React.FC<TimingTabProps> = ({
  track,
  lines,
  isPlaying,
  duration,
  offsetSec,
  tapSyncActive,
  tapSyncDirty,
  getCurrentTime,
  getAudioUrl,
  onOffsetChange,
  onSeekAndPreview,
  onStartTapSync,
  onStopTapSync,
  onSaveElrc,
  onOpenSources,
}) => {
  const lyricsTextHash = useMemo(
    () => hashString(lines.map((l) => l.text).join('\n')),
    [lines],
  );

  const [matchMode, setMatchMode] = useState<AutoMatchMode>('weighted');
  const [menuOpen, setMenuOpen] = useState(false);
  const [matchBusy, setMatchBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [matchStatus, setMatchStatus] = useState<string | null>(null);
  const [matchError, setMatchError] = useState<string | null>(null);
  const [geminiCached, setGeminiCached] = useState(false);
  const [activeLineIdx, setActiveLineIdx] = useState<number>(-1);
  const [pendingLines, setPendingLines] = useState<LyricLine[] | null>(null);
  const [pendingSource, setPendingSource] = useState<string>('Auto-Match');

  const menuRef = useRef<HTMLDivElement>(null);

  // Reset staged results when switching tracks
  useEffect(() => {
    setPendingLines(null);
    setMatchError(null);
    setMatchStatus(null);
  }, [track.id, lyricsTextHash]);

  // Check if Gemini Align is already cached for this track & lyrics
  useEffect(() => {
    let cancelled = false;
    getAlignment(track.id).then((rec) => {
      if (!cancelled) {
        setGeminiCached(Boolean(rec && rec.sourceLrcHash === lyricsTextHash && rec.lineStarts.length > 0));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [lyricsTextHash, track.id]);

  // Close Auto-Match dropdown on outside click
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [menuOpen]);

  // Lightweight 6Hz highlight for the read-only line reference list
  useEffect(() => {
    const sync = () => {
      const effectiveTime = getCurrentTime() - offsetSec;
      let idx = -1;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].time <= effectiveTime) idx = i;
        else break;
      }
      setActiveLineIdx((prev) => (prev === idx ? prev : idx));
    };
    sync();
    if (!isPlaying) return;
    const timer = window.setInterval(sync, 160);
    return () => window.clearInterval(timer);
  }, [getCurrentTime, isPlaying, lines, offsetSec]);

  const runAutoMatch = useCallback(
    async (mode: AutoMatchMode) => {
      setMenuOpen(false);
      setMatchMode(mode);
      setMatchError(null);
      setMatchStatus(null);

      if (lines.length === 0) return;

      if (mode === 'weighted') {
        const aligned = weightedFlowAlign(lines, duration);
        setPendingLines(aligned);
        setPendingSource('Auto-Match (Weighted Flow)');
        setMatchStatus(`Weighted Flow ready (${aligned.length} lines) — tap Save to Cache`);
        return;
      }

      if (mode === 'energy') {
        const audioUrl = getAudioUrl();
        if (!audioUrl) {
          setMatchError('Load this track’s audio file first to run Energy Snap.');
          return;
        }
        setMatchBusy(true);
        try {
          const scan = await detectAudioOnsets(audioUrl);
          if (scan.onsets.length === 0) {
            const fallback = weightedFlowAlign(lines, scan.duration || duration);
            setPendingLines(fallback);
            setPendingSource('Auto-Match (Weighted Flow)');
            setMatchStatus('Few sharp transients found — staged Weighted Flow');
          } else {
            const {lines: snapped, snappedLines, snappedWords} = energySnapAlign(
              lines,
              scan.onsets,
              scan.duration || duration,
            );
            setPendingLines(snapped);
            setPendingSource('Auto-Match (Energy Snap)');
            setMatchStatus(
              `Snapped ${snappedLines} lines & ${snappedWords} words to ${scan.onsets.length} peaks`,
            );
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Unable to scan audio transients.';
          setMatchError(msg);
        } finally {
          setMatchBusy(false);
        }
        return;
      }

      // Gemini Align (Cached) — check IndexedDB first so it never re-runs automatically
      setMatchBusy(true);
      try {
        const cached = await getAlignment(track.id);
        if (cached && cached.sourceLrcHash === lyricsTextHash && cached.lineStarts.length > 0) {
          const aligned = applyAlignedLineStarts(lines, cached.lineStarts, duration);
          setPendingLines(aligned);
          setPendingSource('Auto-Match (Gemini Cached)');
          setGeminiCached(true);
          setMatchStatus(`Loaded cached Gemini Align (${cached.lineStarts.length} lines)`);
          return;
        }

        let onsets: number[] = [];
        let activeStart: number | undefined;
        let activeEnd: number | undefined;
        let resolvedDur = duration;

        const audioUrl = getAudioUrl();
        if (audioUrl) {
          try {
            const scan = await detectAudioOnsets(audioUrl);
            onsets = scan.onsets;
            activeStart = scan.activeStart;
            activeEnd = scan.activeEnd;
            if (scan.duration > 0) resolvedDur = scan.duration;
          } catch {
            // Continue cleanly with lyrics + track metadata if audio decoding fails
          }
        }

        const res = await fetch('/api/lyrics/align', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            title: track.title,
            artist: track.artist,
            album: track.album,
            duration: resolvedDur,
            lines: lines.map((l, i) => ({i, t: l.text, hintTime: l.time})),
            onsets,
            activeStart,
            activeEnd,
          }),
        });

        const data = (await res.json()) as {
          lineStarts?: Array<{i: number; start: number}>;
          model?: string;
          error?: string;
        };

        if (!res.ok || !Array.isArray(data.lineStarts) || data.lineStarts.length === 0) {
          throw new Error(data.error || 'Gemini Align returned no timestamps.');
        }

        await saveAlignment({
          trackId: track.id,
          sourceLrcHash: lyricsTextHash,
          lineStarts: data.lineStarts,
          model: data.model || 'gemini-helium',
          createdAt: Date.now(),
        });
        setGeminiCached(true);

        const aligned = applyAlignedLineStarts(lines, data.lineStarts, resolvedDur);
        setPendingLines(aligned);
        setPendingSource('Auto-Match (Gemini Align)');
        setMatchStatus(`Aligned ${aligned.length} lines & cached in IndexedDB`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unable to run Gemini Align right now.';
        setMatchError(msg);
      } finally {
        setMatchBusy(false);
      }
    },
    [duration, getAudioUrl, lines, lyricsTextHash, track.album, track.artist, track.id, track.title],
  );

  const handleSave = useCallback(async () => {
    const base = pendingLines || lines;
    if (base.length === 0) return;

    setSaving(true);
    try {
      const finalLines =
        Math.abs(offsetSec) >= 0.001 ? applyOffsetToLines(base, offsetSec) : base;
      const elrc = exportLinesToElrc(finalLines, {
        title: track.title,
        artist: track.artist,
        album: track.album,
      });
      await onSaveElrc(
        elrc,
        pendingLines ? pendingSource : Math.abs(offsetSec) >= 0.001 ? 'Global Offset Sync' : 'Word Timing',
      );
      setPendingLines(null);
      onOffsetChange(0);
      setMatchStatus('Saved timings to IndexedDB cache');
    } finally {
      setSaving(false);
    }
  }, [lines, offsetSec, onOffsetChange, onSaveElrc, pendingLines, pendingSource, track.album, track.artist, track.title]);

  const handleBakeOffset = useCallback(() => {
    if (Math.abs(offsetSec) < 0.001) return;
    const base = pendingLines || lines;
    setPendingLines(applyOffsetToLines(base, offsetSec));
    setPendingSource('Global Offset Sync');
    onOffsetChange(0);
    setMatchStatus(`Applied ${offsetSec >= 0 ? '+' : ''}${offsetSec.toFixed(2)}s offset — tap Save to Cache`);
  }, [lines, offsetSec, onOffsetChange, pendingLines]);

  if (lines.length === 0) {
    return (
      <div className="space-y-4 py-8 text-center">
        <div className="font-display-lyric text-2xl font-extrabold uppercase tracking-tight opacity-85">
          No Lyrics Loaded
        </div>
        <p className="text-sm opacity-65 max-w-[280px] mx-auto">
          Fetch or paste LRC/ELRC lyrics on this track before auto-matching or tap-syncing.
        </p>
        <button
          type="button"
          onClick={onOpenSources}
          className="min-h-[44px] px-5 rounded-xl bg-current/15 hover:bg-current/22 text-sm font-semibold whitespace-nowrap"
        >
          Open Lyric Sources
        </button>
      </div>
    );
  }

  const hasUnsaved = Boolean(pendingLines) || Math.abs(offsetSec) >= 0.001 || tapSyncDirty;
  const displayLines = pendingLines || lines;

  return (
    <div className="space-y-4">
      {/* On-Screen Tap Word to Sync Mode Toggle */}
      <section className="space-y-2 pb-3 border-b border-current/15">
        <button
          type="button"
          onClick={tapSyncActive ? onStopTapSync : onStartTapSync}
          className={`w-full min-h-[48px] px-4 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2 whitespace-nowrap transition-colors ${
            tapSyncActive
              ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200'
              : 'bg-current/15 border-current/35 hover:bg-current/22'
          }`}
        >
          <Hand className="w-4 h-4 shrink-0" />
          <span>{tapSyncActive ? 'Exit Tap-Sync Mode' : 'Tap Word to Sync (On-Screen)'}</span>
        </button>
        <p className="text-xs opacity-65 leading-snug">
          Shows the full line on the big screen and pauses auto-advance so you can tap each word right as it’s sung.
        </p>
      </section>

      {/* Auto-Match + Save to Cache */}
      <section className="space-y-2.5 pb-3 border-b border-current/15">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs opacity-70 truncate">
            {lines.length} lines
            {hasUnsaved ? ' · Unsaved changes' : ''}
          </div>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap border transition-colors ${
              hasUnsaved
                ? 'bg-current/22 border-current/55 hover:bg-current/28'
                : 'bg-current/10 border-current/20 hover:bg-current/16'
            }`}
          >
            <Save className="w-3.5 h-3.5 shrink-0" />
            <span>{saving ? 'Saving...' : 'Save to Cache'}</span>
          </button>
        </div>

        <div ref={menuRef} className="relative flex items-stretch gap-1.5">
          <button
            type="button"
            disabled={matchBusy}
            onClick={() => void runAutoMatch(matchMode)}
            className="flex-1 min-h-[44px] px-3.5 rounded-xl border border-current/28 bg-current/12 hover:bg-current/18 text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap disabled:opacity-60"
          >
            {matchBusy ? (
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            ) : matchMode === 'energy' ? (
              <Waves className="w-4 h-4 shrink-0" />
            ) : matchMode === 'gemini' ? (
              <Sparkles className="w-4 h-4 shrink-0" />
            ) : (
              <Wand2 className="w-4 h-4 shrink-0" />
            )}
            <span>
              {matchBusy ? 'Matching...' : `Auto-Match: ${AUTO_MATCH_LABELS[matchMode].label}`}
            </span>
          </button>

          <button
            type="button"
            disabled={matchBusy}
            onClick={() => setMenuOpen((o) => !o)}
            className="min-h-[44px] min-w-[44px] rounded-xl border border-current/28 bg-current/10 hover:bg-current/18 flex items-center justify-center shrink-0"
            aria-label="Choose Auto-Match mode"
          >
            <ChevronDown className="w-4 h-4" />
          </button>

          {menuOpen && (
            <div className="absolute right-0 top-[calc(100%+6px)] z-30 w-full rounded-xl border border-white/18 bg-[#141820] text-[#F4F1EA] shadow-2xl p-1.5 space-y-1">
              {(['weighted', 'energy', 'gemini'] as AutoMatchMode[]).map((mode) => {
                const active = matchMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => void runAutoMatch(mode)}
                    className={`w-full text-left px-3 py-2.5 rounded-lg transition-colors flex items-start gap-2.5 ${
                      active ? 'bg-white/14' : 'hover:bg-white/8'
                    }`}
                  >
                    <div className="mt-0.5 shrink-0 opacity-85">
                      {mode === 'weighted' ? (
                        <Wand2 className="w-4 h-4" />
                      ) : mode === 'energy' ? (
                        <Waves className="w-4 h-4" />
                      ) : (
                        <Sparkles className="w-4 h-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold leading-tight flex items-center gap-2">
                        <span>{AUTO_MATCH_LABELS[mode].label}</span>
                        {mode === 'gemini' && geminiCached && (
                          <span className="text-[11px] opacity-65 font-normal">Cached</span>
                        )}
                      </div>
                      <div className="text-xs opacity-65 leading-snug mt-0.5">
                        {AUTO_MATCH_LABELS[mode].desc}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {matchStatus && <div className="text-xs opacity-80 leading-snug">{matchStatus}</div>}
        {matchError && <div className="text-xs text-rose-400 leading-snug">{matchError}</div>}

        {/* Global Offset / Sync Slider (-2.00s to +2.00s, 0.05s step) */}
        <div className="pt-1 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="opacity-70 font-semibold">Global Offset / Sync</span>
            <div className="flex items-center gap-2">
              <span className="font-mono tabular-nums font-semibold">
                {offsetSec >= 0 ? '+' : ''}
                {offsetSec.toFixed(2)}s
              </span>
              {Math.abs(offsetSec) >= 0.001 && (
                <>
                  <button
                    type="button"
                    onClick={handleBakeOffset}
                    className="px-2 py-0.5 rounded border border-current/25 bg-current/12 hover:bg-current/20 text-[11px] font-semibold whitespace-nowrap"
                  >
                    Bake
                  </button>
                  <button
                    type="button"
                    onClick={() => onOffsetChange(0)}
                    className="opacity-65 hover:opacity-100 text-[11px] font-semibold"
                  >
                    Reset
                  </button>
                </>
              )}
            </div>
          </div>

          <input
            type="range"
            min={-2}
            max={2}
            step={0.05}
            value={offsetSec}
            onChange={(e) => onOffsetChange(Number(e.target.value))}
            aria-label="Global lyric sync offset in seconds"
            className="w-full stack-range h-6"
          />
          <div className="flex justify-between text-[10px] opacity-50 tabular-nums -mt-1">
            <span>-2.00s earlier</span>
            <span>0.00s</span>
            <span>+2.00s later</span>
          </div>
        </div>
      </section>

      {/* Lightweight read-only LRC lines list for reference & quick seeking */}
      <section className="space-y-1.5">
        <div className="text-xs opacity-65 font-semibold pb-1">
          Original LRC Lines · Tap to seek
        </div>
        <div className="space-y-1">
          {displayLines.map((line, idx) => {
            const active = idx === activeLineIdx;
            return (
              <button
                key={`${line.index}-${idx}`}
                type="button"
                onClick={() => onSeekAndPreview(Math.max(0, line.time + offsetSec))}
                className={`w-full text-left px-3 py-2 rounded-lg border flex items-center gap-2.5 transition-colors ${
                  active
                    ? 'bg-current/16 border-current/45'
                    : 'bg-current/4 border-current/8 hover:bg-current/10'
                }`}
              >
                <span className="font-mono text-[11px] tabular-nums opacity-70 shrink-0">
                  {formatLrcTimestamp(line.time)}
                </span>
                <span className="text-sm font-medium truncate flex-1 min-w-0">
                  {line.text}
                </span>
                <Play className="w-3.5 h-3.5 opacity-45 shrink-0" />
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
};
