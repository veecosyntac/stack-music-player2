export type LyricLayout =
  | 'poster'
  | 'rolling'
  | 'square'
  | 'punch';

export type LyricAnimation =
  | 'mask-wipe'
  | 'sharp-pop'
  | 'flash-cut'
  | 'slide-tilt';

export type LoopMode = 'off' | 'all' | 'one';

export type ThemePresetId =
  | 'ice'
  | 'parchment'
  | 'sage'
  | 'charcoal'
  | 'slate'
  | 'custom';

export type ChromaPreset = '#00FF00' | '#0000FF' | '#FF00FF';

export type DrawerTab =
  | 'library'
  | 'sources'
  | 'timing'
  | 'style'
  | 'tags'
  | 'settings';

export type TextTransformMode = 'original' | 'romanize-offline' | 'romanize-ai' | 'translate';

export interface LyricWord {
  text: string;
  time: number; // seconds
  endTime: number; // seconds
}

export interface LyricLine {
  index: number;
  time: number; // seconds
  endTime: number; // seconds
  text: string;
  words: LyricWord[];
  hasWordSync: boolean;
}

export interface TrackMeta {
  id: string;
  title: string;
  artist: string;
  albumArtist?: string;
  album: string;
  year: string;
  hasCustomCover?: boolean;
  hasEmbeddedCover?: boolean;
  originalTitle?: string;
  originalArtist?: string;
  originalAlbum?: string;
  originalYear?: string;
  coverUrl?: string; // transient in-memory blob:/data: URL — never persisted to localStorage
  duration: number;
  fileName?: string;
  fileSize?: number;
  mimeType?: string;
  audioStorage?: 'opfs' | 'idb' | 'remote' | 'demo' | 'none';
  hasStoredAudio?: boolean;
  remoteAudioUrl?: string;
  remoteCoverUrl?: string;
  isDemo?: boolean;
  addedAt: number;
}

export interface ImportProgress {
  active: boolean;
  completed: number;
  total: number;
  currentName: string;
  quotaSkipped: number;
}

export interface HostedPlaylistTrackInput {
  id?: string;
  title: string;
  artist?: string;
  album?: string;
  year?: string;
  duration?: number;
  audioUrl: string;
  coverUrl?: string;
  lrc?: string;
  lrcUrl?: string;
}

export interface HostedPlaylistPayload {
  name?: string;
  tracks: HostedPlaylistTrackInput[];
}

export interface TagOverride {
  title?: string;
  artist?: string;
  album?: string;
  year?: string;
  hasCustomCover: boolean;
  updatedAt: number;
}

export interface StoredCoverRecord {
  trackId: string;
  blob: Blob;
  mimeType: string;
  updatedAt: number;
}

export interface StoredLyricRecord {
  trackId: string;
  lrc: string;
  source: string;
  updatedAt: number;
}

export interface StoredTransformRecord {
  cacheKey: string; // `${trackId}::${mode}::${targetLang}`
  trackId: string;
  mode: 'romanize' | 'translate';
  targetLang: string;
  lines: string[]; // aligned by LyricLine.index
  sourceLrcHash: string;
  createdAt: number;
}

export interface StoredAlignmentRecord {
  trackId: string;
  sourceLrcHash: string;
  lineStarts: Array<{i: number; start: number}>;
  model: string;
  createdAt: number;
}

export interface ThemeSettings {
  presetId: ThemePresetId;
  bgColor: string;
  textColor: string;
  gradientEnabled: boolean;
  bgGradientEnd: string;
  textGradientEnd: string;
  gradientAngle: number;
  chromaEnabled: boolean;
  chromaColor: ChromaPreset;
  layout: LyricLayout;
  animation: LyricAnimation;
  fontWeight: 600 | 800;
  uppercase: boolean;
  leadInEnabled: boolean;
  rollingCount: 3 | 4;
  safeFitNoClip: boolean;
  portraitSmartSplit: boolean;
  positionRandomness: number; // 0..100 seeded per-line poster offset/variation
}

export interface AppSettings {
  corsProxyUrl: string;
  targetLang: string;
  theme: ThemeSettings;
}

export interface LyricSourceDefinition {
  id: string;
  name: string;
  access: 'direct' | 'proxy';
  note: string;
  endpointHint: string;
}

export interface LyricSearchResult {
  id: string;
  sourceId: string;
  sourceName: string;
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  syncedLyrics?: string;
  plainLyrics?: string;
}

export interface CacheExportPayload {
  app: 'STACK';
  version: 1;
  exportedAt: string;
  tracks: TrackMeta[];
  lyrics: StoredLyricRecord[];
  transforms: StoredTransformRecord[];
  alignments?: StoredAlignmentRecord[];
  settings?: AppSettings;
}

export const THEME_PRESETS: Array<{
  id: Exclude<ThemePresetId, 'custom'>;
  label: string;
  isDark: boolean;
  bgColor: string;
  bgGradientEnd: string;
  textColor: string;
  textGradientEnd: string;
}> = [
  {
    id: 'ice',
    label: 'Soft Ice Blue',
    isDark: false,
    bgColor: '#EBF1F6',
    bgGradientEnd: '#D6E2EC',
    textColor: '#0E1726',
    textGradientEnd: '#25446B',
  },
  {
    id: 'parchment',
    label: 'Warm Parchment',
    isDark: false,
    bgColor: '#F4F1EA',
    bgGradientEnd: '#E6DFD1',
    textColor: '#191714',
    textGradientEnd: '#6E2B20',
  },
  {
    id: 'sage',
    label: 'Pale Sage',
    isDark: false,
    bgColor: '#EEF2ED',
    bgGradientEnd: '#DAE4D8',
    textColor: '#131E15',
    textGradientEnd: '#2C5835',
  },
  {
    id: 'charcoal',
    label: 'Deep Charcoal',
    isDark: true,
    bgColor: '#0B0C0E',
    bgGradientEnd: '#191D24',
    textColor: '#F4F1EA',
    textGradientEnd: '#E05A47',
  },
  {
    id: 'slate',
    label: 'Midnight Slate',
    isDark: true,
    bgColor: '#10131A',
    bgGradientEnd: '#1D2536',
    textColor: '#EBF1F6',
    textGradientEnd: '#6BA7E8',
  },
];

export const DEFAULT_THEME: ThemeSettings = {
  presetId: 'charcoal',
  bgColor: '#0B0C0E',
  textColor: '#F4F1EA',
  gradientEnabled: false,
  bgGradientEnd: '#191D24',
  textGradientEnd: '#E05A47',
  gradientAngle: 145,
  chromaEnabled: false,
  chromaColor: '#00FF00',
  layout: 'poster',
  animation: 'mask-wipe',
  fontWeight: 800,
  uppercase: true,
  leadInEnabled: true,
  rollingCount: 4,
  safeFitNoClip: true,
  portraitSmartSplit: true,
  positionRandomness: 35,
};

export const DEFAULT_SETTINGS: AppSettings = {
  corsProxyUrl: '',
  targetLang: 'English',
  theme: DEFAULT_THEME,
};

export const LYRIC_SOURCES: LyricSourceDefinition[] = [
  {
    id: 'lrclib',
    name: 'LRCLIB',
    access: 'direct',
    note: 'Primary open-CORS synced & plain lyric library.',
    endpointHint: 'https://lrclib.net/api/search',
  },
  {
    id: 'netease',
    name: 'NetEase',
    access: 'proxy',
    note: 'Extensive CJK and global synced LRC catalog.',
    endpointHint: 'music.163.com',
  },
  {
    id: 'qq',
    name: 'QQ Music',
    access: 'proxy',
    note: 'High-coverage Asian and international QRC/LRC.',
    endpointHint: 'c.y.qq.com',
  },
  {
    id: 'kugou',
    name: 'KuGou',
    access: 'proxy',
    note: 'Word-level KRC timing via custom proxy.',
    endpointHint: 'lyrics.kugou.com',
  },
  {
    id: 'musixmatch',
    name: 'Musixmatch',
    access: 'proxy',
    note: 'Rich word-by-word catalog via proxy endpoint.',
    endpointHint: 'apic-desktop.musixmatch.com',
  },
  {
    id: 'genius',
    name: 'Genius',
    access: 'proxy',
    note: 'Plain lyric transcriptions & annotations.',
    endpointHint: 'api.genius.com',
  },
  {
    id: 'apple',
    name: 'Apple Music',
    access: 'proxy',
    note: 'TTML syllable-synced feed via user proxy.',
    endpointHint: 'amp-api.music.apple.com',
  },
  {
    id: 'amll',
    name: 'AMLL',
    access: 'proxy',
    note: 'Apple Music-like Lyrics community TTML db.',
    endpointHint: 'github.com/Steve-xmh/amll-ttml-db',
  },
  {
    id: 'simpmusic',
    name: 'SimpMusic',
    access: 'proxy',
    note: 'Community LRC mirror via CORS proxy.',
    endpointHint: 'api-lyrics.simpmusic.org',
  },
  {
    id: 'blyrics',
    name: 'BetterLyrics (bLyrics)',
    access: 'proxy',
    note: 'Synced community lyric mirror.',
    endpointHint: 'lyrics-api.boidu.dev',
  },
  {
    id: 'unison',
    name: 'Unison',
    access: 'proxy',
    note: 'Aggregated synced LRC proxy source.',
    endpointHint: 'custom endpoint',
  },
  {
    id: 'lrcred',
    name: 'LrcRed',
    access: 'proxy',
    note: 'Community time-synced LRC feed.',
    endpointHint: 'custom endpoint',
  },
  {
    id: 'soda',
    name: 'Soda (Luna)',
    access: 'proxy',
    note: 'ByteDance / Luna synced lyrics via proxy.',
    endpointHint: 'custom endpoint',
  },
  {
    id: 'petitlyrics',
    name: 'PetitLyrics',
    access: 'proxy',
    note: 'Japanese word-synced catalog via proxy.',
    endpointHint: 'petitlyrics.com',
  },
  {
    id: 'rmm',
    name: 'RMM Revival',
    access: 'proxy',
    note: 'Archive synced lyrics proxy source.',
    endpointHint: 'custom endpoint',
  },
];
