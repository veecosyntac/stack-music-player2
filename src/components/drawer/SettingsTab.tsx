import React, {useRef, useState} from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Download,
  HardDrive,
  KeyRound,
  Languages,
  Link2,
  Loader2,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {AppSettings, TextTransformMode} from '../../types';
import {PWAInstallButton} from '../PWAInstallButton';
import {StorageQuotaInfo, formatBytes} from '../../utils/audioStorage';
import {
  clearLocalGeminiKey,
  loadLocalGeminiKey,
  saveLocalGeminiKey,
} from '../../utils/geminiClient';

interface SettingsTabProps {
  settings: AppSettings;
  transformMode: TextTransformMode;
  transformBusy: boolean;
  transformError: string | null;
  scriptHint: 'cjk' | 'cyrillic-greek' | 'latin';
  cacheCounts: {tracks: number; lyrics: number; transforms: number; covers: number};
  storageQuota: StorageQuotaInfo | null;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onSelectTransform: (mode: TextTransformMode) => void;
  onExportJson: () => void;
  onExportLrc: () => void;
  onImportFile: (file: File) => void;
  onClearTransforms: () => void;
  onClearCachedCovers: () => void;
  onRequestPersist: () => void;
  onClearStoredAudio: () => void;
  onLoadPlaylistUrl: (url: string) => Promise<void>;
  onGeminiKeyChange?: (saved: boolean) => void;
}

const TARGET_LANGUAGES = [
  'English',
  'Spanish',
  'French',
  'Japanese',
  'Korean',
  'Mandarin Chinese',
  'German',
  'Portuguese',
  'Indonesian',
  'Hindi',
  'Arabic',
  'Italian',
];

export const SettingsTab: React.FC<SettingsTabProps> = ({
  settings,
  transformMode,
  transformBusy,
  transformError,
  scriptHint,
  cacheCounts,
  storageQuota,
  onUpdateSettings,
  onSelectTransform,
  onExportJson,
  onExportLrc,
  onImportFile,
  onClearTransforms,
  onClearCachedCovers,
  onRequestPersist,
  onClearStoredAudio,
  onLoadPlaylistUrl,
  onGeminiKeyChange,
}) => {
  const importInputRef = useRef<HTMLInputElement>(null);
  const [playlistUrl, setPlaylistUrl] = useState('/playlist.json');
  const [loadingPlaylist, setLoadingPlaylist] = useState(false);
  const [geminiKeyInput, setGeminiKeyInput] = useState(() => loadLocalGeminiKey());
  const [hasSavedGeminiKey, setHasSavedGeminiKey] = useState(() => Boolean(loadLocalGeminiKey()));
  const [showByokSection, setShowByokSection] = useState(false);
  const isStaticGitHubPages =
    typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io');

  const handleSaveGeminiKey = () => {
    const saved = saveLocalGeminiKey(geminiKeyInput);
    setGeminiKeyInput(saved);
    setHasSavedGeminiKey(Boolean(saved));
    onGeminiKeyChange?.(Boolean(saved));
  };

  const handleClearGeminiKey = () => {
    clearLocalGeminiKey();
    setGeminiKeyInput('');
    setHasSavedGeminiKey(false);
    onGeminiKeyChange?.(false);
  };

  const usageRatio =
    storageQuota && storageQuota.quotaBytes > 0
      ? Math.min(1, Math.max(0, storageQuota.usageBytes / storageQuota.quotaBytes))
      : 0;

  const handleLoadPlaylistClick = async () => {
    const trimmed = playlistUrl.trim();
    if (!trimmed) return;
    setLoadingPlaylist(true);
    try {
      await onLoadPlaylistUrl(trimmed);
    } finally {
      setLoadingPlaylist(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Persistent Audio Storage */}
      <section className="space-y-3">
        <div className="flex items-baseline justify-between border-b border-current/15 pb-1.5">
          <h3 className="text-base font-semibold tracking-wide flex items-center gap-2">
            <HardDrive className="w-4 h-4" />
            <span>Persistent Audio Storage</span>
          </h3>
          <span className="text-xs opacity-65 tabular-nums">
            {storageQuota
              ? `${storageQuota.backend === 'opfs' ? 'OPFS' : 'IndexedDB Fallback'} · ${storageQuota.storedTrackCount} saved`
              : 'Checking…'}
          </span>
        </div>

        <div className="rounded-xl border border-current/15 bg-current/6 p-3 space-y-2.5">
          <div className="flex items-baseline justify-between gap-2 text-sm tabular-nums">
            <span className="font-semibold">
              {storageQuota ? `${formatBytes(storageQuota.usageBytes)} used` : '—'}
            </span>
            <span className="text-xs opacity-70">
              {storageQuota && storageQuota.quotaBytes > 0
                ? `${formatBytes(storageQuota.availableBytes)} free of ${formatBytes(storageQuota.quotaBytes)}`
                : 'Quota unavailable'}
            </span>
          </div>

          <div className="h-2 w-full rounded-full bg-current/15 overflow-hidden">
            <div
              className="h-full bg-current transition-transform duration-200 origin-left"
              style={{transform: `scaleX(${Math.max(usageRatio > 0 ? 0.015 : 0, usageRatio)})`}}
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            {storageQuota?.persisted ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold opacity-85">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>Persistent storage granted</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={onRequestPersist}
                className="min-h-[38px] px-3 rounded-lg bg-current/12 hover:bg-current/20 border border-current/20 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                <span>Request Persistent Storage</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClearStoredAudio}
              disabled={!storageQuota || storageQuota.storedTrackCount === 0}
              className="min-h-[38px] px-3 rounded-lg border border-current/18 opacity-75 hover:opacity-100 disabled:opacity-35 inline-flex items-center gap-1.5 text-xs font-semibold"
              title="Delete stored audio files while keeping metadata, covers, and lyrics"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>Clear Audio</span>
            </button>
          </div>
        </div>
        <p className="text-xs opacity-60 leading-snug">
          Imported songs are saved in Origin Private File System (falling back to IndexedDB only if unavailable) and loaded one track at a time during playback.
        </p>
      </section>

      {/* Optional Hosted Playlist JSON */}
      <section className="space-y-2.5">
        <h3 className="text-base font-semibold tracking-wide border-b border-current/15 pb-1.5 flex items-center gap-2">
          <Link2 className="w-4 h-4" />
          <span>Hosted Playlist JSON (Optional)</span>
        </h3>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={playlistUrl}
            onChange={(e) => setPlaylistUrl(e.target.value)}
            placeholder="/playlist.json or https://…"
            className="flex-1 min-w-0 min-h-[44px] px-3 rounded-lg bg-current/8 border border-current/15 text-sm font-mono focus:outline-none focus:border-current/50"
          />
          <button
            type="button"
            disabled={loadingPlaylist || !playlistUrl.trim()}
            onClick={handleLoadPlaylistClick}
            className="min-h-[44px] px-4 rounded-lg bg-current/14 hover:bg-current/22 disabled:opacity-50 border border-current/20 text-sm font-semibold inline-flex items-center gap-1.5 shrink-0"
          >
            {loadingPlaylist && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>Load</span>
          </button>
        </div>
        <p className="text-xs opacity-60 leading-snug">
          Merges remote tracks (and optional LRC lyrics) from a static JSON manifest into your persisted local library without overwriting custom edits.
        </p>
      </section>

      {/* Translation & Romanization */}
      <section className="space-y-3">
        <div className="flex items-baseline justify-between border-b border-current/15 pb-1.5">
          <h3 className="text-base font-semibold tracking-wide flex items-center gap-2">
            <Languages className="w-4 h-4" />
            <span>Language & Romanization</span>
          </h3>
          <span className="text-xs opacity-60">
            {scriptHint === 'cjk'
              ? 'CJK detected'
              : scriptHint === 'cyrillic-greek'
                ? 'Cyrillic/Greek detected'
                : 'Latin script'}
          </span>
        </div>

        <label className="block">
          <span className="text-xs opacity-65 tracking-wide">Translation Target Language</span>
          <select
            value={settings.targetLang}
            onChange={(e) => onUpdateSettings({targetLang: e.target.value})}
            className="mt-1 w-full min-h-[44px] px-3 rounded-lg bg-current/8 border border-current/15 text-base focus:outline-none"
          >
            {TARGET_LANGUAGES.map((lang) => (
              <option key={lang} value={lang} className="bg-[#10131A] text-[#F4F1EA]">
                {lang}
              </option>
            ))}
          </select>
        </label>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={transformBusy}
            onClick={() => onSelectTransform('original')}
            className={`min-h-[44px] px-3 rounded-xl border text-sm font-semibold ${
              transformMode === 'original' ? 'bg-current/20 border-current/50' : 'bg-current/6 border-current/15'
            }`}
          >
            Original
          </button>
          <button
            type="button"
            disabled={transformBusy}
            onClick={() => onSelectTransform('romanize-offline')}
            className={`min-h-[44px] px-3 rounded-xl border text-sm font-semibold ${
              transformMode === 'romanize-offline'
                ? 'bg-current/20 border-current/50'
                : 'bg-current/6 border-current/15'
            }`}
          >
            Offline Romanize
          </button>
          <button
            type="button"
            disabled={transformBusy}
            onClick={() => onSelectTransform('romanize-ai')}
            className={`min-h-[44px] px-3 rounded-xl border text-sm font-semibold inline-flex items-center justify-center gap-1.5 ${
              transformMode === 'romanize-ai'
                ? 'bg-current/20 border-current/50'
                : 'bg-current/6 border-current/15'
            }`}
          >
            {transformBusy && transformMode === 'romanize-ai' && (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            )}
            <span>AI Romanize (CJK)</span>
          </button>
          <button
            type="button"
            disabled={transformBusy}
            onClick={() => onSelectTransform('translate')}
            className={`min-h-[44px] px-3 rounded-xl border text-sm font-semibold inline-flex items-center justify-center gap-1.5 ${
              transformMode === 'translate'
                ? 'bg-current/20 border-current/50'
                : 'bg-current/6 border-current/15'
            }`}
          >
            {transformBusy && transformMode === 'translate' && (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            )}
            <span>Translate</span>
          </button>
        </div>

        <p className="text-xs opacity-60 leading-snug">
          Cyrillic, Greek, and extended Latin romanize instantly offline. CJK romanization and translations batch once per song and cache permanently in IndexedDB.
        </p>

        {transformError && (
          <div className="rounded-xl border border-current/25 bg-current/10 p-3 text-sm leading-snug">
            {transformError}
          </div>
        )}

        {isStaticGitHubPages && (
          <div className="pt-2 border-t border-current/10">
            <button
              type="button"
              onClick={() => setShowByokSection((open) => !open)}
              aria-expanded={showByokSection}
              aria-controls="stack-byok-panel"
              className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg hover:bg-current/8 flex items-center justify-between gap-2 text-left transition-colors"
            >
              <span className="text-xs opacity-75 font-semibold inline-flex items-center gap-1.5 min-w-0">
                <KeyRound className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  Advanced: Bring Your Own API Key (Static Hosting)
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5 shrink-0">
                {hasSavedGeminiKey && (
                  <span className="text-[11px] font-semibold opacity-75 whitespace-nowrap">
                    Saved
                  </span>
                )}
                <ChevronDown
                  className={`w-3.5 h-3.5 opacity-70 transition-transform duration-150 ${
                    showByokSection ? 'rotate-180' : ''
                  }`}
                />
              </span>
            </button>

            {showByokSection && (
              <div id="stack-byok-panel" className="mt-2 px-1 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="stack-local-gemini-key"
                    className="text-xs opacity-70 tracking-wide font-medium"
                  >
                    Gemini API Key
                  </label>
                  {hasSavedGeminiKey && (
                    <span className="text-[11px] font-semibold opacity-75 whitespace-nowrap">
                      Saved locally
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    id="stack-local-gemini-key"
                    type="password"
                    value={geminiKeyInput}
                    onChange={(e) => setGeminiKeyInput(e.target.value)}
                    placeholder="Paste your Gemini API key…"
                    autoComplete="off"
                    spellCheck={false}
                    className="flex-1 min-w-0 min-h-[42px] px-3 rounded-lg bg-current/8 border border-current/15 text-sm font-mono focus:outline-none focus:border-current/50"
                  />
                  <button
                    type="button"
                    onClick={handleSaveGeminiKey}
                    disabled={!geminiKeyInput.trim()}
                    className="min-h-[42px] px-3.5 rounded-lg bg-current/14 hover:bg-current/22 disabled:opacity-45 border border-current/20 text-xs font-semibold shrink-0"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={handleClearGeminiKey}
                    disabled={!hasSavedGeminiKey && !geminiKeyInput}
                    className="min-h-[42px] px-3 rounded-lg border border-current/18 opacity-75 hover:opacity-100 disabled:opacity-35 text-xs font-semibold shrink-0"
                  >
                    Clear
                  </button>
                </div>
                <p className="text-xs opacity-55 leading-snug">
                  Optional. Stored only in this browser&apos;s localStorage and called directly from your browser when set (bypassing <code>/api/lyrics/transform</code>). Restrict your key by HTTP referrer to your GitHub Pages domain in Google AI Studio.
                </p>
              </div>
            )}
          </div>
        )}
      </section>

      {/* CORS Proxy */}
      <section className="space-y-2.5">
        <h3 className="text-base font-semibold tracking-wide border-b border-current/15 pb-1.5">
          CORS Proxy URL (Optional)
        </h3>
        <input
          type="url"
          value={settings.corsProxyUrl}
          onChange={(e) => onUpdateSettings({corsProxyUrl: e.target.value})}
          placeholder="https://your-lyric-proxy.example/search"
          className="w-full min-h-[44px] px-3 rounded-lg bg-current/8 border border-current/15 text-sm font-mono focus:outline-none focus:border-current/50"
        />
        <p className="text-xs opacity-60 leading-snug">
          Leave empty to use LRCLIB directly. Provide your own CORS-enabled endpoint to unlock NetEase, QQ, KuGou, Musixmatch, and the other proxy sources.
        </p>
      </section>

      {/* Cache & Backup */}
      <section className="space-y-3">
        <div className="flex items-baseline justify-between border-b border-current/15 pb-1.5">
          <h3 className="text-base font-semibold tracking-wide">Local Cache & Backup</h3>
          <span className="text-xs opacity-60 tabular-nums">
            {cacheCounts.tracks} tracks · {cacheCounts.lyrics} LRC · {cacheCounts.covers} covers
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onExportJson}
            className="min-h-[44px] px-3 rounded-xl bg-current/10 hover:bg-current/18 border border-current/18 text-sm font-semibold inline-flex items-center justify-center gap-2"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            onClick={onExportLrc}
            className="min-h-[44px] px-3 rounded-xl bg-current/10 hover:bg-current/18 border border-current/18 text-sm font-semibold inline-flex items-center justify-center gap-2"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>Export .LRC</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="flex-1 min-h-[44px] px-3 rounded-xl bg-current/12 hover:bg-current/20 border border-current/20 text-sm font-semibold inline-flex items-center justify-center gap-2"
          >
            <Upload className="w-4 h-4 shrink-0" />
            <span>Import .JSON / Playlist / .LRC</span>
          </button>
          <button
            type="button"
            onClick={onClearTransforms}
            className="min-h-[44px] px-3 rounded-xl border border-current/15 opacity-70 hover:opacity-100 inline-flex items-center gap-1.5 text-xs font-semibold"
            title="Clear cached AI translations & romanizations"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear AI ({cacheCounts.transforms})</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onClearCachedCovers}
          className="w-full min-h-[44px] px-3 rounded-xl border border-current/18 bg-current/6 hover:bg-current/12 inline-flex items-center justify-center gap-2 text-sm font-semibold"
        >
          <Trash2 className="w-4 h-4 shrink-0" />
          <span>Clear Cached Covers ({cacheCounts.covers})</span>
        </button>
        <p className="text-xs opacity-60 leading-snug -mt-1.5">
          Removes only custom cover Blobs from IndexedDB without wiping tags, lyrics, or playlists.
        </p>

        <input
          ref={importInputRef}
          type="file"
          accept=".json,.lrc,.elrc,application/json,text/plain"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onImportFile(f);
            e.target.value = '';
          }}
        />
      </section>

      {/* PWA Install */}
      <section className="pt-1">
        <PWAInstallButton className="w-full bg-current/15 hover:bg-current/22 border border-current/25" />
      </section>
    </div>
  );
};
