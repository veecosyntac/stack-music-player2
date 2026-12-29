import React, {useRef} from 'react';
import {FileX, Link2, Loader2, Plus, Trash2, Upload} from 'lucide-react';
import {ImportProgress, TrackMeta} from '../../types';
import {formatTimecode} from '../../utils/lrcParser';
import {getFallbackCoverDataUrl} from '../../utils/coverArt';
import {formatBytes} from '../../utils/audioStorage';

interface LibraryTabProps {
  tracks: TrackMeta[];
  activeTrackId: string;
  lyricStatusMap: Record<string, boolean>;
  hasAudioUrlMap: Record<string, boolean>;
  coverUrlMap: Record<string, string>;
  importProgress: ImportProgress | null;
  onSelectTrack: (id: string) => void;
  onAddFiles: (files: FileList | File[]) => void;
  onRelinkAudio: (id: string, file: File) => void;
  onRemoveAudio: (id: string) => void;
  onRemoveTrack: (id: string) => void;
}

function getStorageLabel(track: TrackMeta, hasAudio: boolean): string {
  if (track.isDemo) return 'Built-in';
  if (track.audioStorage === 'remote' || track.remoteAudioUrl) return 'Hosted';
  if (!hasAudio) return 'No audio';
  if (track.audioStorage === 'opfs') return 'OPFS';
  if (track.audioStorage === 'idb') return 'IDB';
  return 'Saved';
}

export const LibraryTab: React.FC<LibraryTabProps> = ({
  tracks,
  activeTrackId,
  lyricStatusMap,
  hasAudioUrlMap,
  coverUrlMap,
  importProgress,
  onSelectTrack,
  onAddFiles,
  onRelinkAudio,
  onRemoveAudio,
  onRemoveTrack,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const relinkInputRef = useRef<HTMLInputElement>(null);
  const relinkTargetIdRef = useRef<string | null>(null);

  const importPct =
    importProgress && importProgress.total > 0
      ? Math.round((importProgress.completed / importProgress.total) * 100)
      : 0;

  return (
    <div className="space-y-5">
      <div>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={Boolean(importProgress?.active)}
          className="w-full min-h-[52px] flex items-center justify-center gap-2.5 rounded-xl bg-current/10 hover:bg-current/15 disabled:opacity-60 border border-current/20 font-semibold text-base tracking-wide transition-colors"
        >
          {importProgress?.active ? (
            <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
          ) : (
            <Upload className="w-4 h-4 shrink-0" />
          )}
          <span>
            {importProgress?.active
              ? `Importing ${importProgress.completed} / ${importProgress.total}…`
              : 'Add Local Audio (.mp3, .wav, .flac, .m4a, .ogg)'}
          </span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".mp3,.wav,.flac,.m4a,.ogg,.aac,.opus,.webm,audio/*"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              onAddFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />
        <input
          ref={relinkInputRef}
          type="file"
          accept=".mp3,.wav,.flac,.m4a,.ogg,.aac,.opus,.webm,audio/*"
          className="hidden"
          onChange={(e) => {
            const targetId = relinkTargetIdRef.current;
            const file = e.target.files?.[0];
            e.target.value = '';
            relinkTargetIdRef.current = null;
            if (targetId && file) {
              onRelinkAudio(targetId, file);
            }
          }}
        />

        {importProgress?.active && (
          <div className="mt-2.5 rounded-xl border border-current/15 bg-current/6 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2 text-xs font-semibold tabular-nums">
              <span className="truncate opacity-85">
                {importProgress.currentName || 'Saving audio…'}
              </span>
              <span className="shrink-0 opacity-70">
                {importProgress.completed}/{importProgress.total}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-current/15 overflow-hidden">
              <div
                className="h-full bg-current transition-transform duration-150 origin-left"
                style={{transform: `scaleX(${Math.max(0.03, importPct / 100)})`}}
              />
            </div>
            {importProgress.quotaSkipped > 0 && (
              <p className="text-xs opacity-75 leading-snug">
                {importProgress.quotaSkipped} audio file{importProgress.quotaSkipped > 1 ? 's' : ''} skipped due to storage quota (metadata & lyrics still saved).
              </p>
            )}
          </div>
        )}

        <p className="mt-2 text-sm opacity-60 leading-snug">
          You can also drag and drop audio files anywhere onto the lyric screen. Songs persist locally and load one track at a time to save memory.
        </p>
      </div>

      <div className="flex items-baseline justify-between border-b border-current/15 pb-2">
        <h3 className="text-base font-semibold tracking-wide">Queue</h3>
        <span className="text-sm opacity-60 tabular-nums">{tracks.length} tracks</span>
      </div>

      <div className="divide-y divide-current/10">
        {tracks.map((track) => {
          const isActive = track.id === activeTrackId;
          const hasLyrics = Boolean(lyricStatusMap[track.id]);
          const hasAudio = Boolean(hasAudioUrlMap[track.id]);
          const isRemote = track.audioStorage === 'remote' || Boolean(track.remoteAudioUrl);
          const isMissingAudio = !track.isDemo && !isRemote && !hasAudio;
          const storageLabel = getStorageLabel(track, hasAudio);
          const thumbSrc =
            coverUrlMap[track.id] ||
            track.remoteCoverUrl ||
            getFallbackCoverDataUrl(track.id, track.title, track.artist);

          return (
            <div
              key={track.id}
              className={`flex items-center gap-2 py-2.5 px-2 -mx-2 rounded-xl transition-colors ${
                isActive ? 'bg-current/10' : 'hover:bg-current/5'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelectTrack(track.id)}
                className="flex items-center gap-3 flex-1 min-w-0 text-left min-h-[48px]"
              >
                <div className="w-11 h-11 rounded-lg overflow-hidden bg-current/10 shrink-0">
                  <img
                    src={thumbSrc}
                    alt={track.title}
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="text-base font-semibold truncate leading-tight">
                    {track.title}
                  </div>
                  <div className="text-sm opacity-65 truncate mt-0.5 tabular-nums">
                    {track.artist}
                    <span aria-hidden="true"> · </span>
                    {track.duration > 0 ? formatTimecode(track.duration) : '--:--'}
                    <span aria-hidden="true"> · </span>
                    {hasLyrics ? 'Synced' : 'No LRC'}
                    <span aria-hidden="true"> · </span>
                    {storageLabel}
                    {track.fileSize && hasAudio && !isRemote && !track.isDemo
                      ? ` (${formatBytes(track.fileSize)})`
                      : ''}
                  </div>
                </div>
              </button>

              {isMissingAudio && (
                <button
                  type="button"
                  onClick={() => {
                    relinkTargetIdRef.current = track.id;
                    relinkInputRef.current?.click();
                  }}
                  className="min-h-[36px] px-2.5 flex items-center justify-center gap-1.5 rounded-lg border border-current/25 bg-current/10 hover:bg-current/20 text-xs font-semibold tracking-wide shrink-0 transition-colors"
                  title="Relink local audio file to this track"
                  aria-label={`Relink audio for ${track.title}`}
                >
                  <Link2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Relink</span>
                </button>
              )}

              {!track.isDemo && !isRemote && hasAudio && (
                <button
                  type="button"
                  onClick={() => onRemoveAudio(track.id)}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg opacity-55 hover:opacity-100 hover:bg-current/10 shrink-0"
                  title="Remove stored audio (keep metadata & lyrics)"
                  aria-label={`Remove stored audio for ${track.title}`}
                >
                  <FileX className="w-4 h-4" />
                </button>
              )}

              {!track.isDemo && (
                <button
                  type="button"
                  onClick={() => onRemoveTrack(track.id)}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg opacity-55 hover:opacity-100 hover:bg-current/10 shrink-0"
                  title="Remove track from library"
                  aria-label={`Remove ${track.title}`}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          );
        })}

        {tracks.length === 0 && (
          <div className="py-10 text-center opacity-60">
            <Plus className="w-6 h-6 mx-auto mb-2 opacity-60" />
            <p className="text-base">No tracks yet. Add an audio file above.</p>
          </div>
        )}
      </div>
    </div>
  );
};
