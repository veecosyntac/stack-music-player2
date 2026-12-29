import React, {useEffect, useMemo, useRef, useState} from 'react';
import {RotateCcw, Trash2} from 'lucide-react';
import {TrackMeta} from '../../types';
import {getFallbackCoverDataUrl, resizeCoverToBlob} from '../../utils/coverArt';

interface TagsTabProps {
  track: TrackMeta;
  activeCoverUrl?: string;
  coverSourceLabel: 'Custom Cover' | 'Embedded Art' | 'Generated Fallback';
  onSaveTrack: (
    updated: {title: string; artist: string; album: string; year: string},
    coverChange?: {mode: 'keep'} | {mode: 'replace'; blob: Blob; mimeType: string} | {mode: 'remove'},
  ) => Promise<void>;
  onResetTrack: () => Promise<void>;
}

export const TagsTab: React.FC<TagsTabProps> = ({
  track,
  activeCoverUrl,
  coverSourceLabel,
  onSaveTrack,
  onResetTrack,
}) => {
  const [title, setTitle] = useState(track.title);
  const [artist, setArtist] = useState(track.artist);
  const [album, setAlbum] = useState(track.album);
  const [year, setYear] = useState(track.year);
  const [pendingCover, setPendingCover] = useState<{
    mode: 'keep' | 'replace' | 'remove';
    blob?: Blob;
    mimeType?: string;
    previewUrl?: string;
  }>({mode: 'keep'});
  const [busy, setBusy] = useState(false);
  const [savedFlag, setSavedFlag] = useState<string | null>(null);
  const [coverError, setCoverError] = useState<string | null>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const previewUrlRef = useRef<string | null>(null);

  const revokePendingPreview = () => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  };

  useEffect(() => {
    setTitle(track.title);
    setArtist(track.artist);
    setAlbum(track.album);
    setYear(track.year);
    revokePendingPreview();
    setPendingCover({mode: 'keep'});
    setCoverError(null);
    setSavedFlag(null);
    return () => {
      revokePendingPreview();
    };
  }, [track.id, track.title, track.artist, track.album, track.year]);

  const fallbackCoverUrl = useMemo(
    () => getFallbackCoverDataUrl(track.id, title || track.title, artist || track.artist),
    [track.id, track.title, track.artist, title, artist],
  );

  const previewSrc =
    pendingCover.mode === 'replace' && pendingCover.previewUrl
      ? pendingCover.previewUrl
      : pendingCover.mode === 'remove'
        ? fallbackCoverUrl
        : activeCoverUrl || fallbackCoverUrl;

  const displayedSourceLabel =
    pendingCover.mode === 'replace'
      ? 'Pending Custom Cover (512×512)'
      : pendingCover.mode === 'remove'
        ? 'Will restore original / fallback'
        : coverSourceLabel;

  const handleCoverFile = async (file: File) => {
    setCoverError(null);
    if (!file.type.startsWith('image/')) {
      setCoverError('Select a JPEG, PNG, or WebP image.');
      return;
    }
    try {
      const resized = await resizeCoverToBlob(file, 512);
      revokePendingPreview();
      const nextPreview = URL.createObjectURL(resized.blob);
      previewUrlRef.current = nextPreview;
      setPendingCover({
        mode: 'replace',
        blob: resized.blob,
        mimeType: resized.mimeType,
        previewUrl: nextPreview,
      });
    } catch {
      setCoverError('Could not process that image. Try a standard JPEG or PNG.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const coverChange =
        pendingCover.mode === 'replace' && pendingCover.blob && pendingCover.mimeType
          ? ({mode: 'replace', blob: pendingCover.blob, mimeType: pendingCover.mimeType} as const)
          : pendingCover.mode === 'remove'
            ? ({mode: 'remove'} as const)
            : ({mode: 'keep'} as const);

      await onSaveTrack(
        {
          title: title.trim() || track.title,
          artist: artist.trim() || 'Unknown Artist',
          album: album.trim(),
          year: year.trim().slice(0, 10),
        },
        coverChange,
      );
      revokePendingPreview();
      setPendingCover({mode: 'keep'});
      setSavedFlag('Tags & cover saved');
      window.setTimeout(() => setSavedFlag(null), 1800);
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    setBusy(true);
    try {
      revokePendingPreview();
      setPendingCover({mode: 'keep'});
      await onResetTrack();
      setSavedFlag('Restored original tags & cover');
      window.setTimeout(() => setSavedFlag(null), 1800);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div className="flex items-center gap-4">
        <div className="w-20 h-20 rounded-xl overflow-hidden bg-current/10 border border-current/15 shrink-0">
          <img
            src={previewSrc}
            alt={title}
            className="w-full h-full object-cover"
            referrerPolicy="no-referrer"
          />
        </div>

        <div className="space-y-2 flex-1 min-w-0">
          <div className="text-xs opacity-65 tracking-wide">{displayedSourceLabel}</div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => coverInputRef.current?.click()}
              className="min-h-[42px] px-3.5 rounded-lg bg-current/12 hover:bg-current/20 border border-current/20 text-sm font-semibold disabled:opacity-50"
            >
              Replace Cover
            </button>
            {(track.hasCustomCover || pendingCover.mode === 'replace') && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  revokePendingPreview();
                  setPendingCover({mode: 'remove'});
                }}
                className="min-h-[42px] px-3 rounded-lg border border-current/15 opacity-75 hover:opacity-100 inline-flex items-center gap-1.5 text-sm"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove</span>
              </button>
            )}
          </div>
          {coverError ? (
            <p className="text-xs text-red-400">{coverError}</p>
          ) : (
            <p className="text-xs opacity-60">
              Resized to 512×512 WebP/JPEG Blob in IndexedDB. Text tags save to localStorage.
            </p>
          )}
          <input
            ref={coverInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleCoverFile(f);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      <div className="space-y-3">
        <label className="block">
          <span className="text-xs opacity-65 tracking-wide">Title</span>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-current/8 border border-current/15 text-base focus:outline-none focus:border-current/50"
          />
        </label>

        <label className="block">
          <span className="text-xs opacity-65 tracking-wide">Artist</span>
          <input
            type="text"
            value={artist}
            onChange={(e) => setArtist(e.target.value)}
            className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-current/8 border border-current/15 text-base focus:outline-none focus:border-current/50"
          />
        </label>

        <div className="grid grid-cols-3 gap-3">
          <label className="block col-span-2">
            <span className="text-xs opacity-65 tracking-wide">Album</span>
            <input
              type="text"
              value={album}
              onChange={(e) => setAlbum(e.target.value)}
              className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-current/8 border border-current/15 text-base focus:outline-none focus:border-current/50"
            />
          </label>
          <label className="block">
            <span className="text-xs opacity-65 tracking-wide">Year</span>
            <input
              type="text"
              value={year}
              onChange={(e) => setYear(e.target.value)}
              placeholder="2026"
              className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-current/8 border border-current/15 text-base tabular-nums focus:outline-none focus:border-current/50"
            />
          </label>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={busy}
          className="flex-1 min-h-[48px] rounded-xl bg-current/15 hover:bg-current/25 border border-current/25 font-semibold text-base tracking-wide disabled:opacity-50"
        >
          {savedFlag || 'Save Tags'}
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={handleReset}
          className="min-h-[48px] px-4 rounded-xl border border-current/20 opacity-80 hover:opacity-100 hover:bg-current/10 inline-flex items-center justify-center gap-1.5 text-sm font-semibold disabled:opacity-50"
          title="Delete custom cover Blob, clear override, and restore original metadata/cover"
        >
          <RotateCcw className="w-4 h-4 shrink-0" />
          <span>Reset</span>
        </button>
      </div>
    </form>
  );
};
