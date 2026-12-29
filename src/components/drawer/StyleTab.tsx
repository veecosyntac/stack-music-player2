import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Check, Pipette} from 'lucide-react';
import {
  ChromaPreset,
  LyricAnimation,
  LyricLayout,
  THEME_PRESETS,
  ThemeSettings,
} from '../../types';
import {getFallbackCoverDataUrl} from '../../utils/coverArt';
import {extractDominantPalette, isLightColor} from '../../utils/colorPalette';
import {CoverColorPickerModal} from './CoverColorPickerModal';

type PaletteSlot = 'bgColor' | 'textColor' | 'bgGradientEnd' | 'textGradientEnd';

const SLOT_LABELS: Record<PaletteSlot, string> = {
  bgColor: 'Background',
  textColor: 'Lyric Ink',
  bgGradientEnd: 'Background End',
  textGradientEnd: 'Lyric Ink End',
};

interface StyleTabProps {
  theme: ThemeSettings;
  onChange: (patch: Partial<ThemeSettings>) => void;
  activeCoverUrl?: string;
  activeTrackId?: string;
  activeTrackTitle?: string;
  activeTrackArtist?: string;
}

const LAYOUT_OPTIONS: Array<{id: LyricLayout; label: string; desc: string}> = [
  {id: 'poster', label: 'Poster Block', desc: 'Interlocking rows & mini-clusters'},
  {id: 'rolling', label: 'Rolling Window', desc: 'Last 3–4 words shift smoothly'},
  {id: 'square', label: 'Square Matrix', desc: 'Centered 1:1 interlocking frame'},
  {id: 'punch', label: 'Single Punch', desc: 'One massive word on beat'},
];

const ANIMATION_OPTIONS: Array<{id: LyricAnimation; label: string; desc: string}> = [
  {id: 'mask-wipe', label: 'Mask Wipe', desc: 'Baseline clip slide up'},
  {id: 'sharp-pop', label: 'Sharp Pop', desc: 'Crisp scale 0.88 → 1'},
  {id: 'flash-cut', label: 'Flash Cut', desc: 'Instant frame-accurate cut'},
  {id: 'slide-tilt', label: 'Slide & Tilt', desc: 'Vertical slide + 2° settle'},
];

const CHROMA_PRESETS: Array<{color: ChromaPreset; label: string}> = [
  {color: '#00FF00', label: 'Green'},
  {color: '#0000FF', label: 'Blue'},
  {color: '#FF00FF', label: 'Magenta'},
];

export const StyleTab: React.FC<StyleTabProps> = ({
  theme,
  onChange,
  activeCoverUrl,
  activeTrackId,
  activeTrackTitle,
  activeTrackArtist,
}) => {
  const lightPresets = THEME_PRESETS.filter((p) => !p.isDark);
  const darkPresets = THEME_PRESETS.filter((p) => p.isDark);

  const [focusedSlot, setFocusedSlot] = useState<PaletteSlot>('bgColor');
  const [pickerSlot, setPickerSlot] = useState<PaletteSlot | null>(null);
  const [coverPalette, setCoverPalette] = useState<string[]>([]);
  const [paletteBlocked, setPaletteBlocked] = useState(false);

  const effectiveCoverSrc = useMemo(() => {
    if (activeCoverUrl) return activeCoverUrl;
    return getFallbackCoverDataUrl(
      activeTrackId || 'stack',
      activeTrackTitle || 'STACK',
      activeTrackArtist || 'Unknown Artist',
    );
  }, [activeCoverUrl, activeTrackArtist, activeTrackId, activeTrackTitle]);

  // Keep focused slot visible if gradient is turned off while an end slot was focused
  useEffect(() => {
    if (
      !theme.gradientEnabled &&
      (focusedSlot === 'bgGradientEnd' || focusedSlot === 'textGradientEnd')
    ) {
      setFocusedSlot('bgColor');
    }
  }, [focusedSlot, theme.gradientEnabled]);

  // Extract 5–6 dominant colors from the active song's cover art via offscreen canvas
  useEffect(() => {
    let cancelled = false;
    setPaletteBlocked(false);

    (async () => {
      const colors = await extractDominantPalette(effectiveCoverSrc, 6);
      if (cancelled) return;
      if (colors.length > 0) {
        setCoverPalette(colors);
        setPaletteBlocked(false);
      } else {
        setCoverPalette([]);
        setPaletteBlocked(Boolean(activeCoverUrl && /^https?:\/\//i.test(activeCoverUrl)));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeCoverUrl, effectiveCoverSrc]);

  const applySlotColor = useCallback(
    (slot: PaletteSlot, hex: string) => {
      if (slot === 'bgColor') {
        onChange({presetId: 'custom', bgColor: hex, chromaEnabled: false});
      } else if (slot === 'textColor') {
        onChange({presetId: 'custom', textColor: hex});
      } else if (slot === 'bgGradientEnd') {
        onChange({bgGradientEnd: hex});
      } else {
        onChange({textGradientEnd: hex});
      }
    },
    [onChange],
  );

  const getSlotValue = (slot: PaletteSlot): string => {
    if (slot === 'bgColor') return theme.bgColor;
    if (slot === 'textColor') return theme.textColor;
    if (slot === 'bgGradientEnd') return theme.bgGradientEnd;
    return theme.textGradientEnd;
  };

  const renderColorSlot = (slot: PaletteSlot) => {
    const value = getSlotValue(slot);
    const isFocused = focusedSlot === slot;
    return (
      <div key={slot} className="block">
        <div className="flex items-center justify-between gap-1">
          <button
            type="button"
            onClick={() => setFocusedSlot(slot)}
            className={`text-xs transition-opacity ${
              isFocused ? 'opacity-100 font-semibold' : 'opacity-65 hover:opacity-90'
            }`}
          >
            {SLOT_LABELS[slot]}
          </button>
        </div>
        <div
          onClick={() => setFocusedSlot(slot)}
          className={`mt-1 flex items-center gap-1.5 rounded-lg bg-current/8 border p-1 transition-colors ${
            isFocused ? 'border-current/55' : 'border-current/15'
          }`}
        >
          <input
            type="color"
            value={/^#[0-9a-fA-F]{6}$/.test(value) ? value : '#0B0C0E'}
            onFocus={() => setFocusedSlot(slot)}
            onChange={(e) => {
              setFocusedSlot(slot);
              applySlotColor(slot, e.target.value.toUpperCase());
            }}
            aria-label={`${SLOT_LABELS[slot]} native color picker`}
            className="w-7 h-7 rounded cursor-pointer border-0 bg-transparent shrink-0"
          />
          <input
            type="text"
            value={value}
            onFocus={() => setFocusedSlot(slot)}
            onChange={(e) => {
              const v = e.target.value;
              if (/^#[0-9a-fA-F]{0,6}$/.test(v)) {
                applySlotColor(slot, v);
              }
            }}
            aria-label={`${SLOT_LABELS[slot]} hex color`}
            className="w-full min-w-0 bg-transparent text-xs font-mono uppercase focus:outline-none"
          />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setFocusedSlot(slot);
              setPickerSlot(slot);
            }}
            className="min-h-[30px] min-w-[30px] flex items-center justify-center rounded-md bg-current/10 hover:bg-current/20 shrink-0 transition-colors"
            title={`Pick ${SLOT_LABELS[slot]} from cover art`}
            aria-label={`Eyedropper for ${SLOT_LABELS[slot]}`}
          >
            <Pipette className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Layout Presets */}
      <section className="space-y-2.5">
        <div className="flex items-baseline justify-between border-b border-current/15 pb-1.5">
          <h3 className="text-base font-semibold tracking-wide">Layout Engine</h3>
          {theme.layout === 'rolling' && (
            <div className="flex items-center gap-1">
              {([3, 4] as const).map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  onClick={() => onChange({rollingCount: cnt})}
                  className={`px-2.5 py-1 rounded text-xs font-semibold ${
                    theme.rollingCount === cnt ? 'bg-current/20' : 'opacity-60 hover:opacity-100'
                  }`}
                >
                  {cnt} words
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          {LAYOUT_OPTIONS.map((opt) => {
            const active = theme.layout === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChange({layout: opt.id})}
                className={`text-left p-2.5 rounded-xl border min-h-[56px] transition-colors ${
                  active
                    ? 'bg-current/15 border-current/45'
                    : 'bg-current/5 border-current/12 hover:bg-current/10'
                }`}
              >
                <div className="text-sm font-semibold leading-tight">{opt.label}</div>
                <div className="text-xs opacity-60 mt-0.5 leading-tight">{opt.desc}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* GPU Animation Pack */}
      <section className="space-y-2.5">
        <div className="border-b border-current/15 pb-1.5 flex items-baseline justify-between">
          <h3 className="text-base font-semibold tracking-wide">GPU Motion</h3>
          <span className="text-xs opacity-60">transform & opacity only</span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          {ANIMATION_OPTIONS.map((opt) => {
            const active = theme.animation === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChange({animation: opt.id})}
                className={`text-left p-2.5 rounded-xl border min-h-[54px] transition-colors ${
                  active
                    ? 'bg-current/15 border-current/45'
                    : 'bg-current/5 border-current/12 hover:bg-current/10'
                }`}
              >
                <div className="text-sm font-semibold leading-tight">{opt.label}</div>
                <div className="text-xs opacity-60 mt-0.5 leading-tight">{opt.desc}</div>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => onChange({fontWeight: theme.fontWeight === 800 ? 600 : 800})}
            className="min-h-[40px] px-3.5 rounded-lg border border-current/20 bg-current/8 text-sm font-semibold"
          >
            Weight: {theme.fontWeight}
          </button>
          <button
            type="button"
            onClick={() => onChange({uppercase: !theme.uppercase})}
            className={`min-h-[40px] px-3.5 rounded-lg border text-sm font-semibold ${
              theme.uppercase ? 'border-current/45 bg-current/15' : 'border-current/20 bg-current/8 opacity-75'
            }`}
          >
            Uppercase: {theme.uppercase ? 'On' : 'Off'}
          </button>
          <button
            type="button"
            onClick={() => onChange({leadInEnabled: !theme.leadInEnabled})}
            className={`min-h-[40px] px-3.5 rounded-lg border text-sm font-semibold ${
              theme.leadInEnabled ? 'border-current/45 bg-current/15' : 'border-current/20 bg-current/8 opacity-75'
            }`}
          >
            2s Lead-In: {theme.leadInEnabled ? 'On' : 'Off'}
          </button>
          <button
            type="button"
            onClick={() => onChange({safeFitNoClip: !(theme.safeFitNoClip ?? true)})}
            className={`min-h-[40px] px-3.5 rounded-lg border text-sm font-semibold ${
              (theme.safeFitNoClip ?? true) ? 'border-current/45 bg-current/15' : 'border-current/20 bg-current/8 opacity-75'
            }`}
            title="Reserves extra glyph padding and scales rows uniformly so parentheses and wide letters never clip"
          >
            Safe Fit: {(theme.safeFitNoClip ?? true) ? 'On' : 'Off'}
          </button>
          <button
            type="button"
            onClick={() => onChange({portraitSmartSplit: !(theme.portraitSmartSplit ?? true)})}
            className={`min-h-[40px] px-3.5 rounded-lg border text-sm font-semibold ${
              (theme.portraitSmartSplit ?? true) ? 'border-current/45 bg-current/15' : 'border-current/20 bg-current/8 opacity-75'
            }`}
            title="In Portrait mode, splits long lines (7+ words or 36+ chars) into two balanced slides"
          >
            Portrait Smart-Split: {(theme.portraitSmartSplit ?? true) ? 'On' : 'Off'}
          </button>
        </div>

        {/* Pre-calculated seeded Position Randomness slider */}
        <label className="block pt-2">
          <div className="flex items-center justify-between text-xs mb-1">
            <span className="font-semibold opacity-80">Position Randomness</span>
            <span className="tabular-nums opacity-75">
              {theme.positionRandomness ?? 35}%
              {(theme.positionRandomness ?? 35) === 0 ? ' · Centered' : ''}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={theme.positionRandomness ?? 35}
            onChange={(e) => onChange({positionRandomness: Number(e.target.value)})}
            aria-label="Position Randomness percentage"
            className="w-full stack-range h-6"
          />
          <div className="flex justify-between text-[10px] opacity-50 -mt-1">
            <span>0% centered</span>
            <span>35% mixed</span>
            <span>100% archetypes</span>
          </div>
        </label>
      </section>

      {/* Theme Presets */}
      <section className="space-y-3">
        <h3 className="text-base font-semibold tracking-wide border-b border-current/15 pb-1.5">
          Theme Presets
        </h3>

        <div className="space-y-2">
          <div className="text-xs opacity-60 tracking-wide">Soft Light</div>
          <div className="grid grid-cols-3 gap-2">
            {lightPresets.map((preset) => {
              const active = theme.presetId === preset.id && !theme.chromaEnabled;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() =>
                    onChange({
                      presetId: preset.id,
                      bgColor: preset.bgColor,
                      textColor: preset.textColor,
                      bgGradientEnd: preset.bgGradientEnd,
                      textGradientEnd: preset.textGradientEnd,
                      chromaEnabled: false,
                    })
                  }
                  className={`p-2 rounded-xl border text-left transition-colors ${
                    active ? 'border-current/70' : 'border-current/15 hover:border-current/40'
                  }`}
                >
                  <div
                    className="h-7 rounded-md mb-1.5 flex items-center justify-center font-display-lyric font-extrabold text-sm tracking-tight"
                    style={{backgroundColor: preset.bgColor, color: preset.textColor}}
                  >
                    AA
                  </div>
                  <div className="text-xs font-semibold truncate">{preset.label}</div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-xs opacity-60 tracking-wide">Dark</div>
          <div className="grid grid-cols-2 gap-2">
            {darkPresets.map((preset) => {
              const active = theme.presetId === preset.id && !theme.chromaEnabled;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() =>
                    onChange({
                      presetId: preset.id,
                      bgColor: preset.bgColor,
                      textColor: preset.textColor,
                      bgGradientEnd: preset.bgGradientEnd,
                      textGradientEnd: preset.textGradientEnd,
                      chromaEnabled: false,
                    })
                  }
                  className={`p-2 rounded-xl border text-left transition-colors ${
                    active ? 'border-current/70' : 'border-current/15 hover:border-current/40'
                  }`}
                >
                  <div
                    className="h-7 rounded-md mb-1.5 flex items-center justify-center font-display-lyric font-extrabold text-sm tracking-tight border border-white/10"
                    style={{backgroundColor: preset.bgColor, color: preset.textColor}}
                  >
                    AA
                  </div>
                  <div className="text-xs font-semibold truncate">{preset.label}</div>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Custom Colors & Gradients */}
      <section className="space-y-3">
        <div className="flex items-center justify-between border-b border-current/15 pb-1.5">
          <h3 className="text-base font-semibold tracking-wide">Custom Palette</h3>
          <button
            type="button"
            onClick={() => onChange({gradientEnabled: !theme.gradientEnabled, chromaEnabled: false})}
            className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold border ${
              theme.gradientEnabled && !theme.chromaEnabled
                ? 'bg-current/20 border-current/45'
                : 'bg-current/8 border-current/15 opacity-75'
            }`}
          >
            Gradient: {theme.gradientEnabled ? 'On' : 'Off'}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          {renderColorSlot('bgColor')}
          {renderColorSlot('textColor')}
        </div>

        {theme.gradientEnabled && (
          <div className="space-y-3 pt-1">
            <div className="grid grid-cols-2 gap-3">
              {renderColorSlot('bgGradientEnd')}
              {renderColorSlot('textGradientEnd')}
            </div>

            <label className="block">
              <div className="flex items-center justify-between text-xs opacity-70 mb-1">
                <span>Gradient Angle</span>
                <span className="tabular-nums">{theme.gradientAngle}°</span>
              </div>
              <input
                type="range"
                min={0}
                max={360}
                value={theme.gradientAngle}
                onChange={(e) => onChange({gradientAngle: Number(e.target.value)})}
                className="w-full stack-range"
              />
            </label>
          </div>
        )}

        {/* Instant Cover Palette Row (1-Tap Matching) */}
        <div className="pt-1 space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-semibold opacity-80">Cover Palette</span>
            <span className="text-[11px] opacity-60 truncate">
              Tap to apply → {SLOT_LABELS[focusedSlot]}
            </span>
          </div>

          {coverPalette.length > 0 ? (
            <div className="grid grid-cols-6 gap-2">
              {coverPalette.map((hex) => {
                const isSelected = getSlotValue(focusedSlot).toUpperCase() === hex.toUpperCase();
                const light = isLightColor(hex);
                return (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => applySlotColor(focusedSlot, hex)}
                    style={{backgroundColor: hex}}
                    className={`h-10 rounded-lg border transition-transform active:scale-95 flex items-center justify-center ${
                      isSelected
                        ? 'border-current ring-2 ring-current/45'
                        : 'border-black/20 dark:border-white/20 hover:scale-[1.04]'
                    }`}
                    title={`Apply ${hex} to ${SLOT_LABELS[focusedSlot]}`}
                    aria-label={`Apply ${hex} to ${SLOT_LABELS[focusedSlot]}`}
                  >
                    {isSelected && (
                      <Check
                        className={`w-4 h-4 ${light ? 'text-black' : 'text-white'}`}
                        strokeWidth={2.5}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          ) : paletteBlocked ? (
            <p className="text-xs opacity-60 leading-snug">
              Remote cover blocks palette extraction — tap any Eyedropper button to sample an uploaded image.
            </p>
          ) : (
            <div className="grid grid-cols-6 gap-2" aria-hidden="true">
              {Array.from({length: 6}).map((_, idx) => (
                <div key={idx} className="h-10 rounded-lg bg-current/10 border border-current/10" />
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Chroma Key / Green Screen */}
      <section className="space-y-3">
        <div className="flex items-center justify-between border-b border-current/15 pb-1.5">
          <h3 className="text-base font-semibold tracking-wide">Chroma Key</h3>
          <button
            type="button"
            onClick={() => onChange({chromaEnabled: !theme.chromaEnabled})}
            className={`min-h-[38px] px-4 rounded-lg text-sm font-semibold border transition-colors ${
              theme.chromaEnabled
                ? 'bg-[#00FF00] text-black border-[#00FF00]'
                : 'bg-current/8 border-current/20 opacity-80'
            }`}
          >
            {theme.chromaEnabled ? 'ON' : 'OFF'}
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {CHROMA_PRESETS.map((preset) => {
            const active = theme.chromaEnabled && theme.chromaColor === preset.color;
            return (
              <button
                key={preset.color}
                type="button"
                onClick={() =>
                  onChange({
                    chromaEnabled: true,
                    chromaColor: preset.color,
                  })
                }
                className={`min-h-[44px] rounded-xl border flex items-center justify-center gap-2 text-sm font-semibold transition-colors ${
                  active ? 'border-current/80 bg-current/15' : 'border-current/15 bg-current/5'
                }`}
              >
                <span
                  className="w-3.5 h-3.5 rounded-sm border border-black/25 shrink-0"
                  style={{backgroundColor: preset.color}}
                />
                <span>{preset.label}</span>
              </button>
            );
          })}
        </div>
        <p className="text-xs opacity-60 leading-snug">
          Pair Chroma Key with Clean Capture Mode and Flash Cut animation for crisp video editing overlays.
        </p>
      </section>

      <CoverColorPickerModal
        open={pickerSlot !== null}
        slotLabel={pickerSlot ? SLOT_LABELS[pickerSlot] : 'Color'}
        initialColor={pickerSlot ? getSlotValue(pickerSlot) : theme.bgColor}
        coverSrc={effectiveCoverSrc}
        onPick={(hex) => {
          if (pickerSlot) {
            applySlotColor(pickerSlot, hex);
          }
        }}
        onClose={() => setPickerSlot(null)}
      />
    </div>
  );
};
