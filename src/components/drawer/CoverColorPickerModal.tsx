import React, {useCallback, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {ImagePlus, Pipette, RotateCcw, X} from 'lucide-react';
import {isLightColor, loadImageForCanvas, rgbToHex} from '../../utils/colorPalette';

interface CoverColorPickerModalProps {
  open: boolean;
  slotLabel: string;
  initialColor: string;
  coverSrc: string;
  onPick: (hex: string) => void;
  onClose: () => void;
}

const CANVAS_SIZE = 320;
const LOUPE_GRID = 9; // 9x9 pixel magnification window inside the loupe
const LOUPE_SIZE = 88; // px
const LOUPE_OFFSET_Y = 76; // Float loupe above finger so thumb never obscures target pixel

export const CoverColorPickerModal: React.FC<CoverColorPickerModalProps> = ({
  open,
  slotLabel,
  initialColor,
  coverSrc,
  onPick,
  onClose,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const imageDataRef = useRef<ImageData | null>(null);
  const activeHexRef = useRef<string>(initialColor || '#0B0C0E');
  const uploadedUrlRef = useRef<string | null>(null);
  const rafRef = useRef<number>(0);
  const pendingPointerRef = useRef<{x: number; y: number; px: number; py: number; w: number; h: number} | null>(null);
  const isDraggingRef = useRef(false);

  // GPU-only loupe DOM refs (zero React re-renders per pointer frame for 60fps Android dragging)
  const loupeWrapRef = useRef<HTMLDivElement>(null);
  const loupeRingRef = useRef<HTMLDivElement>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement>(null);
  const hexPillRef = useRef<HTMLDivElement>(null);
  const hexSwatchRef = useRef<HTMLSpanElement>(null);
  const hexTextRef = useRef<HTMLSpanElement>(null);
  const crosshairRef = useRef<HTMLDivElement>(null);

  const [customImageUrl, setCustomImageUrl] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');

  const activeSrc = customImageUrl || coverSrc;

  // Cleanup any temporary uploaded image object URL on unmount / close
  const clearCustomUpload = useCallback(() => {
    if (uploadedUrlRef.current) {
      URL.revokeObjectURL(uploadedUrlRef.current);
      uploadedUrlRef.current = null;
    }
    setCustomImageUrl(null);
  }, []);

  useEffect(() => {
    if (!open) {
      isDraggingRef.current = false;
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      clearCustomUpload();
    }
  }, [clearCustomUpload, open]);

  useEffect(() => {
    return () => {
      if (uploadedUrlRef.current) {
        URL.revokeObjectURL(uploadedUrlRef.current);
      }
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  useEffect(() => {
    activeHexRef.current = initialColor || '#0B0C0E';
  }, [initialColor, open]);

  // Draw active image onto canvas & cache ImageData once for O(1) touch sampling
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    imageDataRef.current = null;
    setLoadState('loading');

    (async () => {
      const img = await loadImageForCanvas(activeSrc);
      if (cancelled) return;
      const canvas = canvasRef.current;
      if (!canvas || !img) {
        setLoadState('error');
        return;
      }
      const ctx = canvas.getContext('2d', {willReadFrequently: true});
      if (!ctx) {
        setLoadState('error');
        return;
      }

      canvas.width = CANVAS_SIZE;
      canvas.height = CANVAS_SIZE;

      // Neutral dark backing so transparent or non-square images remain clean & centered
      ctx.fillStyle = '#0E1014';
      ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);

      const natW = img.naturalWidth || CANVAS_SIZE;
      const natH = img.naturalHeight || CANVAS_SIZE;
      const scale = Math.min(CANVAS_SIZE / natW, CANVAS_SIZE / natH);
      const drawW = Math.round(natW * scale);
      const drawH = Math.round(natH * scale);
      const dx = Math.floor((CANVAS_SIZE - drawW) / 2);
      const dy = Math.floor((CANVAS_SIZE - drawH) / 2);

      ctx.drawImage(img, 0, 0, natW, natH, dx, dy, drawW, drawH);

      try {
        imageDataRef.current = ctx.getImageData(0, 0, CANVAS_SIZE, CANVAS_SIZE);
        setLoadState('ready');
      } catch {
        // Remote cover blocked pixel reads via CORS
        imageDataRef.current = null;
        setLoadState('error');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeSrc, open]);

  const applyLoupeFrame = useCallback(() => {
    rafRef.current = 0;
    const p = pendingPointerRef.current;
    const imgData = imageDataRef.current;
    if (!p || !imgData) return;

    const sx = Math.max(0, Math.min(CANVAS_SIZE - 1, Math.floor((p.x / p.w) * CANVAS_SIZE)));
    const sy = Math.max(0, Math.min(CANVAS_SIZE - 1, Math.floor((p.y / p.h) * CANVAS_SIZE)));

    const idx = (sy * CANVAS_SIZE + sx) * 4;
    const r = imgData.data[idx];
    const g = imgData.data[idx + 1];
    const b = imgData.data[idx + 2];
    const hex = rgbToHex(r, g, b);
    activeHexRef.current = hex;

    // Paint zoomed 9x9 neighborhood onto loupe canvas
    const lCanvas = loupeCanvasRef.current;
    if (lCanvas) {
      const lCtx = lCanvas.getContext('2d');
      if (lCtx) {
        const half = Math.floor(LOUPE_GRID / 2);
        lCtx.imageSmoothingEnabled = false;
        lCtx.fillStyle = '#0E1014';
        lCtx.fillRect(0, 0, LOUPE_GRID, LOUPE_GRID);
        const srcCanvas = canvasRef.current;
        if (srcCanvas) {
          lCtx.drawImage(
            srcCanvas,
            sx - half,
            sy - half,
            LOUPE_GRID,
            LOUPE_GRID,
            0,
            0,
            LOUPE_GRID,
            LOUPE_GRID,
          );
        }
      }
    }

    // Clamp loupe inside horizontal bounds and flip below near the top edge
    const clampedX = Math.max(LOUPE_SIZE / 2, Math.min(p.w - LOUPE_SIZE / 2, p.x));
    const flipBelow = p.y < LOUPE_OFFSET_Y + LOUPE_SIZE / 2 + 12;
    const loupeCenterY = flipBelow ? p.y + LOUPE_OFFSET_Y : p.y - LOUPE_OFFSET_Y;

    if (loupeWrapRef.current) {
      loupeWrapRef.current.style.transform = `translate3d(${clampedX - LOUPE_SIZE / 2}px, ${loupeCenterY - LOUPE_SIZE / 2}px, 0)`;
      loupeWrapRef.current.style.opacity = '1';
    }
    if (crosshairRef.current) {
      crosshairRef.current.style.transform = `translate3d(${p.x - 10}px, ${p.y - 10}px, 0)`;
      crosshairRef.current.style.opacity = '1';
    }
    if (loupeRingRef.current) {
      loupeRingRef.current.style.borderColor = hex;
    }
    if (hexSwatchRef.current) {
      hexSwatchRef.current.style.backgroundColor = hex;
      hexSwatchRef.current.style.borderColor = isLightColor(hex)
        ? 'rgba(0,0,0,0.28)'
        : 'rgba(255,255,255,0.28)';
    }
    if (hexTextRef.current) {
      hexTextRef.current.textContent = hex;
    }
    if (hexPillRef.current) {
      hexPillRef.current.style.opacity = '1';
    }
  }, []);

  const queuePointerSample = useCallback(
    (clientX: number, clientY: number, commitImmediate = false) => {
      const stage = stageRef.current;
      if (!stage || !imageDataRef.current) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
      pendingPointerRef.current = {x, y, px: clientX, py: clientY, w: rect.width, h: rect.height};

      if (commitImmediate) {
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        applyLoupeFrame();
        return;
      }
      if (!rafRef.current) {
        rafRef.current = requestAnimationFrame(applyLoupeFrame);
      }
    },
    [applyLoupeFrame],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (loadState !== 'ready' || !imageDataRef.current) return;
    e.preventDefault();
    isDraggingRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    queuePointerSample(e.clientX, e.clientY, true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    e.preventDefault();
    queuePointerSample(e.clientX, e.clientY);
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (loupeWrapRef.current) loupeWrapRef.current.style.opacity = '0';
    if (crosshairRef.current) crosshairRef.current.style.opacity = '0';

    if (!cancelled && imageDataRef.current) {
      queuePointerSample(e.clientX, e.clientY, true);
      onPick(activeHexRef.current);
      onClose();
    }
  };

  const handleUploadImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (uploadedUrlRef.current) {
      URL.revokeObjectURL(uploadedUrlRef.current);
    }
    const url = URL.createObjectURL(file);
    uploadedUrlRef.current = url;
    setCustomImageUrl(url);
  };

  // Escape key closes modal
  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9500] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`Pick ${slotLabel} color from cover`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[372px] rounded-2xl bg-[#111318] text-[#F4F1EA] border border-white/15 shadow-2xl overflow-visible">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-white/10">
          <div className="flex items-center gap-2 min-w-0">
            <Pipette className="w-4 h-4 shrink-0 opacity-80" />
            <div className="min-w-0">
              <div className="text-base font-semibold leading-tight truncate">
                Pick {slotLabel}
              </div>
              <div className="text-xs opacity-60 leading-tight">
                Tap or drag on the image — release to apply
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg bg-white/8 hover:bg-white/15 shrink-0"
            aria-label="Close color picker"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Canvas Sampling Stage */}
        <div className="p-4 flex flex-col items-center gap-3">
          <div
            ref={stageRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(e) => handlePointerEnd(e, false)}
            onPointerCancel={(e) => handlePointerEnd(e, true)}
            className="relative w-full max-w-[320px] aspect-square rounded-xl border border-white/15 bg-[#0E1014] touch-none select-none cursor-crosshair overflow-visible"
          >
            <canvas
              ref={canvasRef}
              className="w-full h-full rounded-xl block"
              aria-label="Color sampling canvas"
            />

            {loadState === 'loading' && (
              <div className="absolute inset-0 rounded-xl bg-[#0E1014]/85 flex items-center justify-center text-sm opacity-75">
                Loading image…
              </div>
            )}

            {loadState === 'error' && (
              <div className="absolute inset-0 rounded-xl bg-[#0E1014]/95 flex flex-col items-center justify-center text-center p-5 gap-3">
                <p className="text-sm opacity-80 leading-snug">
                  This cover image cannot be sampled directly (blocked by remote host).
                </p>
                <button
                  type="button"
                  onClick={() => uploadInputRef.current?.click()}
                  className="min-h-[42px] px-4 rounded-xl bg-white/15 hover:bg-white/25 border border-white/20 text-sm font-semibold flex items-center gap-2"
                >
                  <ImagePlus className="w-4 h-4" />
                  <span>Upload Image</span>
                </button>
              </div>
            )}

            {/* Live Pixel Crosshair (GPU transform + opacity only) */}
            <div
              ref={crosshairRef}
              className="pointer-events-none absolute top-0 left-0 w-5 h-5 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.8)] will-change-transform"
              style={{
                opacity: 0,
                transform: 'translate3d(-999px, -999px, 0)',
                transition: 'opacity 90ms ease-out',
              }}
            />

            {/* Magnifying Loupe + Hex Readout (GPU transform + opacity only) */}
            <div
              ref={loupeWrapRef}
              className="pointer-events-none absolute top-0 left-0 z-20 flex flex-col items-center will-change-transform"
              style={{
                width: LOUPE_SIZE,
                opacity: 0,
                transform: 'translate3d(-999px, -999px, 0)',
                transition: 'opacity 90ms ease-out',
              }}
            >
              <div
                ref={loupeRingRef}
                className="relative rounded-full overflow-hidden shadow-2xl border-[4px] bg-[#0E1014]"
                style={{
                  width: LOUPE_SIZE,
                  height: LOUPE_SIZE,
                  borderColor: initialColor,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.65), 0 0 0 1px rgba(255,255,255,0.4)',
                }}
              >
                <canvas
                  ref={loupeCanvasRef}
                  width={LOUPE_GRID}
                  height={LOUPE_GRID}
                  className="w-full h-full block"
                  style={{imageRendering: 'pixelated'}}
                />
                {/* Center pixel indicator */}
                <div
                  className="absolute inset-0 m-auto border border-white shadow-[0_0_0_1px_rgba(0,0,0,0.85)]"
                  style={{
                    width: `${100 / LOUPE_GRID}%`,
                    height: `${100 / LOUPE_GRID}%`,
                  }}
                />
              </div>

              <div
                ref={hexPillRef}
                className="mt-1.5 px-2.5 py-0.5 rounded-full bg-[#0B0C0E]/95 border border-white/20 shadow-lg flex items-center gap-1.5 whitespace-nowrap"
              >
                <span
                  ref={hexSwatchRef}
                  className="w-2.5 h-2.5 rounded-full border border-white/30 shrink-0"
                  style={{backgroundColor: initialColor}}
                />
                <span
                  ref={hexTextRef}
                  className="text-xs font-mono font-semibold uppercase tracking-wide tabular-nums"
                >
                  {initialColor}
                </span>
              </div>
            </div>
          </div>

          {/* Footer actions */}
          <div className="w-full flex items-center justify-between gap-2 pt-0.5">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                className="min-h-[40px] px-3 rounded-xl bg-white/10 hover:bg-white/18 border border-white/15 text-xs font-semibold flex items-center gap-1.5 transition-colors"
              >
                <ImagePlus className="w-3.5 h-3.5 shrink-0" />
                <span>{customImageUrl ? 'Change Image' : 'Pick from Image'}</span>
              </button>
              {customImageUrl && (
                <button
                  type="button"
                  onClick={clearCustomUpload}
                  className="min-h-[40px] px-2.5 rounded-xl bg-white/6 hover:bg-white/12 border border-white/12 text-xs font-semibold flex items-center gap-1 opacity-80 hover:opacity-100"
                  title="Return to active song cover art"
                  aria-label="Return to song cover"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Cover</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] px-3.5 rounded-xl bg-white/6 hover:bg-white/12 border border-white/12 text-xs font-semibold opacity-80 hover:opacity-100"
            >
              Cancel
            </button>
          </div>
        </div>

        <input
          ref={uploadInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleUploadImage}
        />
      </div>
    </div>,
    document.body,
  );
};
