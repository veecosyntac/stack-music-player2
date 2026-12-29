import React from 'react';
import {
  Clock,
  Library,
  Palette,
  Search,
  Settings,
  Tag,
  X,
} from 'lucide-react';
import {DrawerTab} from '../types';

interface ControlDrawerProps {
  open: boolean;
  activeTab: DrawerTab;
  onSelectTab: (tab: DrawerTab) => void;
  onClose: () => void;
  isLightSurface: boolean;
  children: React.ReactNode;
}

const TABS: Array<{id: DrawerTab; label: string; icon: React.ComponentType<{className?: string}>}> = [
  {id: 'library', label: 'Library', icon: Library},
  {id: 'sources', label: 'Lyrics', icon: Search},
  {id: 'timing', label: 'Timing', icon: Clock},
  {id: 'style', label: 'Style', icon: Palette},
  {id: 'tags', label: 'Tags', icon: Tag},
  {id: 'settings', label: 'Cache', icon: Settings},
];

export const ControlDrawer: React.FC<ControlDrawerProps> = ({
  open,
  activeTab,
  onSelectTab,
  onClose,
  isLightSurface,
  children,
}) => {
  if (!open) return null;

  const surfaceClass = isLightSurface
    ? 'bg-[#F4F1EA]/95 text-[#14171A] border-[#14171A]/15'
    : 'bg-[#10131A]/95 text-[#F4F1EA] border-[#F4F1EA]/15';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-stretch md:justify-end bg-black/50 backdrop-blur-xs"
      onClick={onClose}
    >
      <aside
        className={`w-full md:w-[440px] max-h-[86dvh] md:max-h-full md:h-full rounded-t-3xl md:rounded-t-none md:rounded-l-2xl border-t md:border-t-0 md:border-l flex flex-col shadow-2xl ${surfaceClass}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile grab affordance */}
        <div className="md:hidden pt-2.5 flex justify-center">
          <div className="w-10 h-1 rounded-full bg-current opacity-25" />
        </div>

        {/* Drawer header */}
        <div className="flex items-center justify-between gap-4 px-5 pt-3 pb-2 border-b border-current/12">
          <h2 className="font-display-lyric text-2xl font-extrabold tracking-tight uppercase">
            {activeTab === 'library'
              ? 'Queue & Library'
              : activeTab === 'sources'
                ? 'Lyric Sources'
                : activeTab === 'timing'
                  ? 'Word Timing'
                  : activeTab === 'style'
                    ? 'Style & Chroma'
                    : activeTab === 'tags'
                      ? 'Tag Editor'
                      : 'Cache & Settings'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-current/10"
            aria-label="Close drawer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Bar */}
        <nav className="grid grid-cols-6 gap-1 px-2 py-2 border-b border-current/12 shrink-0">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors ${
                  active ? 'bg-current/15 font-semibold' : 'opacity-60 hover:opacity-100 hover:bg-current/6'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="text-[11px] leading-none tracking-wide whitespace-nowrap">
                  {tab.label}
                </span>
              </button>
            );
          })}
        </nav>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto stack-scroll px-5 py-4 pb-safe">
          {children}
        </div>
      </aside>
    </div>
  );
};
