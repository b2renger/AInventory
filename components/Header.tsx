import React, { useEffect, useRef, useState } from 'react';
import { CogIcon, DownloadIcon, MoonIcon, SunIcon } from './common/Icons';
import { APP_VERSION, versionDetails } from '../lib/version';

interface HeaderProps {
  itemCount: number;
  isDarkMode: boolean;
  onToggleDarkMode: () => void;
  onOpenSettings: () => void;
  onOpenNotionSync: () => void;
  onExportCsv: () => void;
  onExportJson: (withPhotos: boolean) => void;
  onImportJson: (file: File) => void;
  onClearAll: () => void;
}

const button =
  'flex items-center gap-2 px-3 py-2 text-sm font-medium text-slate-600 dark:text-slate-300 bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 rounded-md transition-colors';
const menuItem =
  'block w-full text-left px-3 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 disabled:hover:bg-transparent';

export const Header: React.FC<HeaderProps> = (props) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const empty = props.itemCount === 0;

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menuOpen]);

  const pick = (action: () => void) => () => {
    setMenuOpen(false);
    action();
  };

  return (
    <header className="bg-white/85 dark:bg-slate-900/85 backdrop-blur-sm sticky top-0 z-20 border-b border-slate-200 dark:border-slate-800">
      <div className="container mx-auto px-4 py-3 flex justify-between items-center gap-3">
        <div className="min-w-0">
          <h1 className="text-base sm:text-xl md:text-2xl font-bold leading-tight text-slate-900 dark:text-slate-100 truncate">
            <span className="text-blue-600 dark:text-blue-300">AI</span>nventory
          </h1>
          <p className="text-[11px] leading-tight text-slate-500 dark:text-slate-400" title={versionDetails()}>
            v{APP_VERSION}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-shrink-0">
          <div className="relative" ref={menuRef}>
            <button onClick={() => setMenuOpen((open) => !open)} className={button} aria-haspopup="menu" aria-expanded={menuOpen}>
              <DownloadIcon className="h-4 w-4" />
              <span className="hidden sm:inline">Export</span>
            </button>
            {menuOpen && (
              <div role="menu" className="absolute right-0 mt-2 w-60 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-lg py-1 animate-fade-in">
                <button role="menuitem" className={menuItem} disabled={empty} onClick={pick(props.onOpenNotionSync)}>
                  Sync to Notion…
                </button>
                <div className="my-1 border-t border-slate-200 dark:border-slate-700" />
                <button role="menuitem" className={menuItem} disabled={empty} onClick={pick(props.onExportCsv)}>
                  CSV (spreadsheet)
                </button>
                <button role="menuitem" className={menuItem} disabled={empty} onClick={pick(() => props.onExportJson(false))}>
                  JSON backup, thumbnails only
                </button>
                <button role="menuitem" className={menuItem} disabled={empty} onClick={pick(() => props.onExportJson(true))}>
                  JSON backup, with photos
                </button>
                <div className="my-1 border-t border-slate-200 dark:border-slate-700" />
                <button role="menuitem" className={menuItem} onClick={pick(() => importRef.current?.click())}>
                  Import a JSON backup…
                </button>
                <button role="menuitem" className={`${menuItem} text-red-600 dark:text-red-400`} disabled={empty} onClick={pick(props.onClearAll)}>
                  Delete everything…
                </button>
              </div>
            )}
            <input
              ref={importRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) props.onImportJson(file);
              }}
            />
          </div>

          <button onClick={props.onOpenSettings} className={`${button} px-2`} aria-label="Settings" title="Settings">
            <CogIcon className="h-5 w-5" />
          </button>
          <button
            onClick={props.onToggleDarkMode}
            className={`${button} px-2`}
            aria-label={props.isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            title={props.isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {props.isDarkMode ? <SunIcon className="h-5 w-5" /> : <MoonIcon className="h-5 w-5" />}
          </button>
        </div>
      </div>
    </header>
  );
};
