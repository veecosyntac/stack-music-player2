import React, {useMemo, useState} from 'react';
import {Check, Loader2, Search} from 'lucide-react';
import {LYRIC_SOURCES, LyricSearchResult, TrackMeta} from '../../types';
import {formatTimecode, parseLyrics} from '../../utils/lrcParser';
import {searchLrclib, searchViaCorsProxy} from '../../utils/lyricSources';

interface SourcesTabProps {
  track: TrackMeta;
  currentLrc: string;
  currentSource: string;
  corsProxyUrl: string;
  onSaveLyrics: (lrc: string, sourceLabel: string) => void;
  onOpenSettings: () => void;
}

export const SourcesTab: React.FC<SourcesTabProps> = ({
  track,
  currentLrc,
  currentSource,
  corsProxyUrl,
  onSaveLyrics,
  onOpenSettings,
}) => {
  const [subTab, setSubTab] = useState<'search' | 'paste'>('search');
  const [selectedSourceId, setSelectedSourceId] = useState<string>('lrclib');
  const [queryTitle, setQueryTitle] = useState<string>(track.title);
  const [queryArtist, setQueryArtist] = useState<string>(track.isDemo ? '' : track.artist);
  const [results, setResults] = useState<LyricSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editorText, setEditorText] = useState<string>(currentLrc);

  // Sync editor when switching tracks
  React.useEffect(() => {
    setQueryTitle(track.title);
    setQueryArtist(track.isDemo ? '' : track.artist);
    setEditorText(currentLrc);
    setResults([]);
    setError(null);
  }, [track.id, track.title, track.artist, track.isDemo, currentLrc]);

  const previewLines = useMemo(() => parseLyrics(editorText, track.duration), [editorText, track.duration]);
  const selectedSource = LYRIC_SOURCES.find((s) => s.id === selectedSourceId) || LYRIC_SOURCES[0];
  const proxyConfigured = corsProxyUrl.trim().length > 0;

  const handleSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const title = queryTitle.trim();
    if (!title) {
      setError('Enter a track title to search.');
      return;
    }

    setLoading(true);
    setError(null);
    setResults([]);

    try {
      let found: LyricSearchResult[] = [];
      if (selectedSource.access === 'direct') {
        found = await searchLrclib({
          title,
          artist: queryArtist.trim(),
          album: track.isDemo ? '' : track.album,
        });
      } else {
        if (!proxyConfigured) {
          throw new Error(
            `${selectedSource.name} requires a CORS proxy URL. Configure one in Cache / Settings or use LRCLIB directly.`,
          );
        }
        found = await searchViaCorsProxy(corsProxyUrl, selectedSource.id, selectedSource.name, {
          title,
          artist: queryArtist.trim(),
        });
      }
      setResults(found);
      if (found.length === 0) {
        setError(`No lyrics returned from ${selectedSource.name}. Try shortening the title or switch to Paste / Edit LRC.`);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Search failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-current/10">
        <button
          type="button"
          onClick={() => setSubTab('search')}
          className={`min-h-[42px] rounded-lg text-sm font-semibold tracking-wide transition-colors ${
            subTab === 'search' ? 'bg-current/15' : 'opacity-65 hover:opacity-100'
          }`}
        >
          Find Online
        </button>
        <button
          type="button"
          onClick={() => setSubTab('paste')}
          className={`min-h-[42px] rounded-lg text-sm font-semibold tracking-wide transition-colors ${
            subTab === 'paste' ? 'bg-current/15' : 'opacity-65 hover:opacity-100'
          }`}
        >
          Paste / Edit LRC
        </button>
      </div>

      {subTab === 'search' ? (
        <div className="space-y-4">
          <form onSubmit={handleSearch} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="block">
                <span className="text-xs opacity-65 tracking-wide">Title</span>
                <input
                  type="text"
                  value={queryTitle}
                  onChange={(e) => setQueryTitle(e.target.value)}
                  placeholder="Song title"
                  className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-current/8 border border-current/15 text-base focus:outline-none focus:border-current/50"
                />
              </label>
              <label className="block">
                <span className="text-xs opacity-65 tracking-wide">Artist</span>
                <input
                  type="text"
                  value={queryArtist}
                  onChange={(e) => setQueryArtist(e.target.value)}
                  placeholder="Optional artist"
                  className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-current/8 border border-current/15 text-base focus:outline-none focus:border-current/50"
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[46px] flex items-center justify-center gap-2 rounded-xl bg-current/15 hover:bg-current/20 border border-current/20 font-semibold text-base tracking-wide disabled:opacity-50"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
              <span>Search {selectedSource.name}</span>
            </button>
          </form>

          {error && (
            <div className="rounded-xl border border-current/20 bg-current/8 p-3 text-sm leading-snug">
              <p>{error}</p>
              {selectedSource.access === 'proxy' && !proxyConfigured && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="mt-2 underline font-semibold text-sm"
                >
                  Configure CORS Proxy in Settings
                </button>
              )}
            </div>
          )}

          {results.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs opacity-65 tracking-wide border-b border-current/15 pb-1.5">
                {results.length} matches from {selectedSource.name}
              </div>
              <div className="divide-y divide-current/10 max-h-60 overflow-y-auto stack-scroll pr-1">
                {results.map((r) => (
                  <div key={r.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-base font-semibold truncate">{r.title}</div>
                      <div className="text-sm opacity-65 truncate tabular-nums">
                        {r.artist}
                        {r.duration ? ` · ${formatTimecode(r.duration)}` : ''}
                        {' · '}
                        {r.syncedLyrics ? 'Synced LRC' : 'Plain Text'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const content = r.syncedLyrics || r.plainLyrics || '';
                        setEditorText(content);
                        onSaveLyrics(content, r.sourceName);
                      }}
                      className="min-h-[40px] px-3.5 rounded-lg bg-current/15 hover:bg-current/25 text-sm font-semibold whitespace-nowrap shrink-0"
                    >
                      Apply
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Source directory with live browser status labels (unboxed text metadata) */}
          <div className="pt-2">
            <div className="flex items-baseline justify-between border-b border-current/15 pb-1.5 mb-2">
              <h3 className="text-base font-semibold tracking-wide">Sources Directory</h3>
              <span className="text-xs opacity-60">Active: {currentSource || 'None'}</span>
            </div>

            <div className="divide-y divide-current/10">
              {LYRIC_SOURCES.map((src) => {
                const isSelected = src.id === selectedSourceId;
                const statusLabel =
                  src.access === 'direct'
                    ? 'Direct CORS'
                    : proxyConfigured
                      ? 'Proxy Ready'
                      : 'Needs Proxy';

                return (
                  <button
                    key={src.id}
                    type="button"
                    onClick={() => {
                      setSelectedSourceId(src.id);
                      setError(null);
                    }}
                    className={`w-full text-left py-2.5 px-2 -mx-2 rounded-lg flex items-center justify-between gap-3 min-h-[48px] transition-colors ${
                      isSelected ? 'bg-current/12' : 'hover:bg-current/5'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-base font-semibold">{src.name}</span>
                        <span className="text-xs opacity-60" aria-hidden="true">·</span>
                        <span className="text-xs opacity-75">{statusLabel}</span>
                      </div>
                      <div className="text-xs opacity-55 truncate">{src.note}</div>
                    </div>
                    {isSelected && <Check className="w-4 h-4 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-baseline justify-between">
            <span className="text-sm opacity-70">Supports .lrc, word-synced .elrc, or plain text</span>
            <span className="text-xs opacity-60 tabular-nums">{previewLines.length} lines</span>
          </div>

          <textarea
            value={editorText}
            onChange={(e) => setEditorText(e.target.value)}
            rows={8}
            placeholder="[00:00.00]<00:00.00>Words <00:00.50>appear <00:01.00>cleanly"
            className="w-full p-3 rounded-xl bg-current/8 border border-current/15 font-mono text-xs leading-relaxed focus:outline-none focus:border-current/50"
          />

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSaveLyrics(editorText, 'Manual Edit')}
              className="flex-1 min-h-[46px] rounded-xl bg-current/15 hover:bg-current/25 border border-current/20 font-semibold text-base tracking-wide"
            >
              Save Lyrics to Track
            </button>
            <button
              type="button"
              onClick={() => setEditorText(currentLrc)}
              className="min-h-[46px] px-4 rounded-xl border border-current/15 opacity-75 hover:opacity-100 text-sm font-semibold"
            >
              Reset
            </button>
          </div>

          {previewLines.length > 0 && (
            <div className="pt-2 border-t border-current/15">
              <div className="text-xs opacity-60 mb-2 tracking-wide">Instant Timing Preview</div>
              <div className="max-h-40 overflow-y-auto stack-scroll space-y-1 text-sm">
                {previewLines.slice(0, 12).map((line) => (
                  <div key={line.index} className="flex items-baseline gap-2.5">
                    <span className="text-xs opacity-55 tabular-nums w-10 shrink-0">
                      {formatTimecode(line.time)}
                    </span>
                    <span className="truncate opacity-85">
                      {line.text}
                      {line.hasWordSync ? ' (word-synced)' : ''}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
