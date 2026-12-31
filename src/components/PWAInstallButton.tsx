import React, {useMemo, useState} from 'react';
import {createPortal} from 'react-dom';
import {Download, X} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  className?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  className = '',
}) => {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  const platformHint = useMemo(() => {
    if (isIOS) {
      return {
        title: 'Add STACK to Home Screen',
        steps: [
          'Tap the Share button in Safari.',
          'Scroll down and choose Add to Home Screen.',
        ],
      };
    }
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
    if (ua.includes('samsungbrowser')) {
      return {
        title: 'Install STACK App',
        steps: [
          'Tap the Menu icon (≡) in Samsung Internet.',
          'Tap Add page to → Home screen or Apps.',
        ],
      };
    }
    if (ua.includes('android')) {
      return {
        title: 'Install STACK App',
        steps: [
          'Tap the browser menu (⋮) in the top corner.',
          'Tap Install app or Add to Home screen.',
        ],
      };
    }
    return {
      title: 'Install STACK App',
      steps: [
        'Click the Install icon in the address bar (or open the browser menu).',
        'Choose Install STACK to run it as a standalone app.',
      ],
    };
  }, [isIOS]);

  // Hide automatically when already running as an installed standalone PWA
  if (isInstalled) return null;

  const handleClick = () => {
    if (isInstallable) {
      void install();
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] ${
          compact ? 'min-w-[40px] px-2 md:min-w-[44px] md:px-2.5' : 'px-4 py-2'
        } rounded-lg font-ui font-semibold text-sm tracking-wide whitespace-nowrap shrink-0 transition-colors active:scale-95 ${className}`}
        title={isInstallable ? 'Install STACK App' : 'Download / Install STACK App'}
        aria-label="Download or install STACK app"
      >
        <Download className="w-4 h-4 shrink-0" />
        <span className={compact ? 'hidden md:inline' : ''}>
          {compact ? 'Download' : isInstallable ? 'Install STACK App' : 'Download App'}
        </span>
      </button>

      {showGuide &&
        createPortal(
          <div
            className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
            role="dialog"
            aria-modal="true"
            aria-label={platformHint.title}
            onClick={() => setShowGuide(false)}
          >
            <div
              className="w-full max-w-sm rounded-2xl bg-[#10131A] text-[#F4F1EA] border border-white/15 p-6 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src="./pwa-192x192.png"
                    alt="STACK icon"
                    className="w-11 h-11 rounded-xl bg-white shrink-0 border border-white/15"
                  />
                  <div className="min-w-0">
                    <h3 className="text-lg font-semibold tracking-wide leading-tight">
                      {platformHint.title}
                    </h3>
                    <p className="text-xs text-[#F4F1EA]/60 leading-snug mt-0.5">
                      Offline playback & full-screen lyric engine
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-white/10 shrink-0"
                  aria-label="Close install instructions"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <ol className="mt-4 space-y-2 text-sm text-[#F4F1EA]/85 leading-relaxed list-decimal list-inside">
                {platformHint.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>

              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="mt-5 w-full min-h-[44px] rounded-xl bg-[#F4F1EA] text-[#0B0C0E] font-semibold text-sm tracking-wide hover:opacity-90 transition-opacity"
              >
                Got it
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};
