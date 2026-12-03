import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Header } from './components/Header';
import { CaptureBar } from './components/CaptureBar';
import { ItemCard } from './components/ItemCard';
import { SettingsModal } from './components/SettingsModal';
import { NotionSyncModal } from './components/NotionSyncModal';
import { PwaControls } from './components/PwaControls';
import { PreparedPhoto, imageUrlLoads, preparePhoto } from './lib/image';
import { clearItems, deleteItem, loadItems, requestPersistence, saveItem, saveItems } from './lib/store';
import { batchIsActive, beginBatch, endBatch } from './lib/background';
import * as ai from './services/ai';
import { MAX_PHOTOS_PER_ITEM } from './services/gemini';
import { downloadFile, exportFilename, fromJson, toCsv, toJson } from './services/export';
import { OnDeviceState, getOnDeviceState, subscribeOnDevice } from './services/onDevice';
import { Keys, Settings, loadKeys, loadSettings, providerProblem, saveKeys, saveSettings } from './services/settings';
import { Item, isIncomplete, itemLabel, newItem } from './types';

const THEME_KEY = 'ainventory-theme';
/** Items analysed at the same time. More than this mostly earns rate-limit errors. */
const CONCURRENCY = 2;
const SAVE_DELAY_MS = 500;

type Filter = 'all' | 'review' | 'incomplete' | 'done' | 'error';

const FILTERS: { id: Filter; label: string; match: (item: Item) => boolean }[] = [
  { id: 'all', label: 'All', match: () => true },
  { id: 'review', label: 'To check', match: (i) => i.status === 'review' },
  { id: 'incomplete', label: 'Incomplete', match: (i) => isIncomplete(i) },
  { id: 'done', label: 'Done', match: (i) => i.status === 'done' && !isIncomplete(i) },
  { id: 'error', label: 'Errors', match: (i) => i.status === 'error' },
];

function initialDarkMode(): boolean {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored) return stored === 'dark';
  } catch {
    /* fall through to the system setting */
  }
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;
}

const App: React.FC = () => {
  const [items, setItems] = useState<Item[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [keys, setKeys] = useState<Keys>(loadKeys);
  const [isDarkMode, setIsDarkMode] = useState(initialDarkMode);
  const [showSettings, setShowSettings] = useState(false);
  const [showNotion, setShowNotion] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [activeJobs, setActiveJobs] = useState(0);
  const [notice, setNotice] = useState('');
  const [onDevice, setOnDevice] = useState<OnDeviceState>(() => getOnDeviceState());
  useEffect(() => subscribeOnDevice(setOnDevice), []);

  // The async pipeline reads the latest values through refs: a job started
  // before a settings change or an edit must not work from a stale copy.
  const itemsRef = useRef<Item[]>([]);
  const settingsRef = useRef(settings);
  const keysRef = useRef(keys);
  settingsRef.current = settings;
  keysRef.current = keys;

  const commit = useCallback((next: Item[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);

  // --- Saving ----------------------------------------------------------------

  const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const reportStorageError = useCallback((err: unknown) => {
    console.error(err);
    setNotice('Could not save to this browser’s storage. It may be full, or in private mode. Export a backup.');
  }, []);

  /** Writes an item to IndexedDB. Typing is debounced; pipeline steps save at once. */
  const persist = useCallback(
    (id: string, immediately: boolean) => {
      const timers = saveTimers.current;
      const pending = timers.get(id);
      if (pending) clearTimeout(pending);
      const write = () => {
        timers.delete(id);
        const item = itemsRef.current.find((i) => i.id === id);
        if (item) saveItem(item).catch(reportStorageError);
      };
      if (immediately) write();
      else timers.set(id, setTimeout(write, SAVE_DELAY_MS));
    },
    [reportStorageError],
  );

  const patchItem = useCallback(
    (id: string, patch: Partial<Item>, immediately = true): Item | null => {
      const current = itemsRef.current.find((i) => i.id === id);
      if (!current) return null;
      const updated = { ...current, ...patch };
      commit(itemsRef.current.map((i) => (i.id === id ? updated : i)));
      persist(id, immediately);
      return updated;
    },
    [commit, persist],
  );

  // --- The two AI steps --------------------------------------------------------

  const jobs = useRef<(() => Promise<void>)[]>([]);
  const running = useRef(0);
  /** Items that already have a job waiting or running. */
  const scheduled = useRef(new Set<string>());
  /** Counts for the batch in progress, for the background notification. */
  const batch = useRef({ total: 0, done: 0, failed: 0 });

  const pump = useCallback(() => {
    while (running.current < CONCURRENCY && jobs.current.length > 0) {
      const job = jobs.current.shift()!;
      running.current++;
      setActiveJobs(running.current + jobs.current.length);
      void job().finally(() => {
        running.current--;
        setActiveJobs(running.current + jobs.current.length);
        pump();
        if (running.current === 0 && jobs.current.length === 0) endBatch();
      });
    }
  }, []);

  const research = useCallback(
    async (id: string) => {
      const item = patchItem(id, { status: 'researching', errorMessage: undefined, errorStage: undefined });
      if (!item) return;
      try {
        const outcome = await ai.research(item, settingsRef.current, keysRef.current);
        const r = outcome.research;
        // A picture link is only worth keeping if it actually serves a picture.
        const imageUrl = r.imageUrl && (await imageUrlLoads(r.imageUrl)) ? r.imageUrl : '';
        // Re-read the item: the user may have edited it while the search ran.
        const latest = itemsRef.current.find((i) => i.id === id);
        if (!latest) return;
        // A new search adds to the record; it never erases what an earlier
        // search or the user had already filled in.
        const hasPrice = r.priceAmount !== null;
        const kept = {
          documentationUrl: r.documentationUrl || latest.documentationUrl,
          productUrl: r.productUrl || latest.productUrl,
          priceSourceUrl: hasPrice ? r.priceSourceUrl : latest.priceSourceUrl,
        };
        const keptUrls = Object.values(kept);
        patchItem(id, {
          status: 'done',
          description: r.description || latest.description,
          tags: r.tags.length > 0 ? r.tags : latest.tags,
          ...kept,
          priceAmount: hasPrice ? r.priceAmount : latest.priceAmount,
          priceCurrency: hasPrice ? r.priceCurrency : latest.priceCurrency,
          priceDate: hasPrice ? new Date().toISOString().slice(0, 10) : latest.priceDate,
          imageUrl: imageUrl || latest.imageUrl,
          match: outcome.grounded ? r.match : latest.match ?? r.match,
          grounded: outcome.grounded || latest.grounded === true,
          unverifiedUrls: Array.from(new Set([...outcome.unverifiedUrls, ...latest.unverifiedUrls])).filter((url) => keptUrls.includes(url)),
          sources: outcome.sources.length > 0 ? outcome.sources : latest.sources,
          researchNote: outcome.detail,
          modelUsed: outcome.modelUsed,
        });
      } catch (err: any) {
        patchItem(id, { status: 'error', errorStage: 'research', errorMessage: err?.message || 'The web research failed.' });
      }
    },
    [patchItem],
  );

  const identify = useCallback(
    async (id: string) => {
      const item = patchItem(id, { status: 'identifying', errorMessage: undefined, errorStage: undefined });
      if (!item) return;
      try {
        const { identification, modelUsed } = await ai.identify(item, settingsRef.current, keysRef.current);
        const updated = patchItem(id, { ...identification, status: 'review', modelUsed });
        // Brand and model read on the object: nothing for the user to correct.
        const confident = identification.confidence === 'high' && identification.brand && identification.model;
        if (updated && confident && settingsRef.current.autoResearch) await research(id);
      } catch (err: any) {
        patchItem(id, { status: 'error', errorStage: 'identify', errorMessage: err?.message || 'The identification failed.' });
      }
    },
    [patchItem, research],
  );

  const enqueue = useCallback(
    (id: string, step: 'identify' | 'research') => {
      if (scheduled.current.has(id)) return;
      scheduled.current.add(id);
      if (!batchIsActive()) {
        batch.current = { total: 0, done: 0, failed: 0 };
        beginBatch(() => ({ ...batch.current, toCheck: itemsRef.current.filter((i) => i.status === 'review').length }));
      }
      batch.current.total++;
      jobs.current.push(async () => {
        try {
          await (step === 'identify' ? identify(id) : research(id));
        } finally {
          scheduled.current.delete(id);
          const after = itemsRef.current.find((i) => i.id === id);
          if (after?.status === 'error') batch.current.failed++;
          else batch.current.done++;
        }
      });
      pump();
    },
    [identify, research, pump],
  );

  /** Starts every item that is waiting, provided the provider is ready to run. */
  const processWaiting = useCallback(() => {
    if (providerProblem(settingsRef.current, keysRef.current)) return;
    // Oldest first.
    for (const item of [...itemsRef.current].reverse()) {
      if (item.status === 'queued') enqueue(item.id, 'identify');
    }
  }, [enqueue]);

  // --- Start-up ---------------------------------------------------------------

  useEffect(() => {
    let cancelled = false;
    loadItems()
      .then((stored) => {
        if (cancelled) return;
        // A step that was running when the app closed never finished: put the
        // item back where that step starts.
        const interrupted: Item[] = [];
        const researchAgain: string[] = [];
        const restored = stored.map((raw) => {
          const item = { ...newItem([], ''), ...raw };
          if (item.status === 'identifying') {
            item.status = 'queued';
            interrupted.push(item);
          } else if (item.status === 'researching') {
            item.status = 'review';
            interrupted.push(item);
            researchAgain.push(item.id);
          }
          return item;
        });
        commit(restored);
        if (interrupted.length > 0) saveItems(interrupted).catch(reportStorageError);
        setLoaded(true);
        // Carry on where the last session stopped.
        processWaiting();
        if (!providerProblem(settingsRef.current, keysRef.current)) {
          for (const id of researchAgain.reverse()) enqueue(id, 'research');
        }
      })
      .catch((err) => {
        reportStorageError(err);
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDarkMode);
    try {
      localStorage.setItem(THEME_KEY, isDarkMode ? 'dark' : 'light');
    } catch {
      /* the choice lasts for this session only */
    }
  }, [isDarkMode]);

  // Do not let a pending save be lost when the tab is closed or hidden.
  useEffect(() => {
    const flush = () => {
      for (const id of Array.from(saveTimers.current.keys())) persist(id, true);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
    };
  }, [persist]);

  // --- Actions ----------------------------------------------------------------

  const handleAddPhotos = useCallback(
    async (files: File[], asOneItem: boolean, hint: string) => {
      const sizes = { analysisMaxSide: settingsRef.current.analysisMaxSide, thumbMaxSide: settingsRef.current.thumbMaxSide };
      const prepared: PreparedPhoto[] = [];
      let unreadable = 0;
      for (const file of files) {
        try {
          prepared.push(await preparePhoto(file, sizes));
        } catch {
          unreadable++;
        }
      }
      if (prepared.length === 0) throw new Error('None of these files could be read as an image.');

      const created: Item[] = asOneItem
        ? [newItem(prepared.slice(0, MAX_PHOTOS_PER_ITEM).map((p) => p.analysis), prepared[0].thumb, hint)]
        : prepared.map((p) => newItem([p.analysis], p.thumb, hint));

      // Later photos get later timestamps so the list keeps the shooting order.
      const base = Date.now();
      created.forEach((item, index) => {
        item.createdAt = new Date(base + index).toISOString();
      });

      commit([...created.slice().reverse(), ...itemsRef.current]);
      await saveItems(created).catch(reportStorageError);
      if (itemsRef.current.length === created.length) void requestPersistence();

      const dropped = asOneItem ? Math.max(0, prepared.length - MAX_PHOTOS_PER_ITEM) : 0;
      if (unreadable > 0 || dropped > 0) {
        setNotice(
          [
            unreadable > 0 ? `${unreadable} file${unreadable === 1 ? '' : 's'} could not be read as an image.` : '',
            dropped > 0 ? `Only the first ${MAX_PHOTOS_PER_ITEM} photos were kept for this item.` : '',
          ].filter(Boolean).join(' '),
        );
      }
      processWaiting();
    },
    [commit, processWaiting, reportStorageError],
  );

  const handleAddPhoto = useCallback(
    async (id: string, file: File) => {
      const item = itemsRef.current.find((i) => i.id === id);
      if (!item || item.photos.length >= MAX_PHOTOS_PER_ITEM) return;
      try {
        const photo = await preparePhoto(file, {
          analysisMaxSide: settingsRef.current.analysisMaxSide,
          thumbMaxSide: settingsRef.current.thumbMaxSide,
        });
        const latest = itemsRef.current.find((i) => i.id === id);
        if (!latest) return;
        patchItem(id, { photos: [...latest.photos, photo.analysis], thumb: latest.thumb || photo.thumb });
      } catch (err: any) {
        setNotice(err?.message || 'This photo could not be added.');
      }
    },
    [patchItem],
  );

  const handleRemovePhoto = useCallback(
    (id: string, index: number) => {
      const item = itemsRef.current.find((i) => i.id === id);
      if (!item || item.photos.length <= 1) return;
      patchItem(id, { photos: item.photos.filter((_, i) => i !== index) });
    },
    [patchItem],
  );

  const handleChange = useCallback((id: string, patch: Partial<Item>) => void patchItem(id, patch, false), [patchItem]);

  const handleDelete = useCallback(
    (id: string) => {
      const item = itemsRef.current.find((i) => i.id === id);
      if (!item) return;
      const inNotion = item.notionPageId ? ' Its row in Notion is not removed.' : '';
      if (!window.confirm(`Delete “${itemLabel(item)}” from this device?${inNotion}`)) return;
      const timer = saveTimers.current.get(id);
      if (timer) clearTimeout(timer);
      saveTimers.current.delete(id);
      commit(itemsRef.current.filter((i) => i.id !== id));
      deleteItem(id).catch(reportStorageError);
    },
    [commit, reportStorageError],
  );

  const handleClearAll = useCallback(() => {
    if (!window.confirm(`Delete all ${itemsRef.current.length} items from this device? Rows already in Notion are not removed. This cannot be undone.`)) return;
    jobs.current = [];
    scheduled.current.clear();
    for (const timer of saveTimers.current.values()) clearTimeout(timer);
    saveTimers.current.clear();
    commit([]);
    clearItems().catch(reportStorageError);
  }, [commit, reportStorageError]);

  const handleImport = useCallback(
    async (file: File) => {
      try {
        const known = new Set(itemsRef.current.map((i) => i.id));
        const incoming = fromJson(await file.text())
          .filter((entry) => !known.has(entry.id))
          .map((entry) => {
            const item: Item = { ...newItem([], ''), ...entry };
            // A step cannot be resumed from a file: settle on a resting state.
            if (item.status === 'identifying' || item.status === 'queued') item.status = item.photos.length > 0 ? 'queued' : 'review';
            if (item.status === 'researching') item.status = 'review';
            return item;
          });
        if (incoming.length === 0) {
          setNotice('Nothing to import: every item in this file is already here.');
          return;
        }
        commit([...incoming, ...itemsRef.current].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
        await saveItems(incoming);
        setNotice(`${incoming.length} item${incoming.length === 1 ? '' : 's'} imported.`);
        processWaiting();
      } catch (err: any) {
        setNotice(err?.message || 'This file could not be imported.');
      }
    },
    [commit, processWaiting],
  );

  /** Runs the web research again on every finished item it left empty. Oldest first. */
  const handleResearchIncomplete = useCallback(() => {
    for (const item of [...itemsRef.current].reverse()) {
      if (isIncomplete(item)) enqueue(item.id, 'research');
    }
  }, [enqueue]);

  const handleSaveSettings = useCallback(
    (nextSettings: Settings, nextKeys: Keys) => {
      setSettings(nextSettings);
      setKeys(nextKeys);
      settingsRef.current = nextSettings;
      keysRef.current = nextKeys;
      saveSettings(nextSettings);
      saveKeys(nextKeys);
      processWaiting();
    },
    [processWaiting],
  );

  const handleSettingsPatch = useCallback((patch: Partial<Settings>) => {
    const next = { ...settingsRef.current, ...patch };
    settingsRef.current = next;
    setSettings(next);
    saveSettings(next);
  }, []);

  // --- View -------------------------------------------------------------------

  const counts = useMemo(() => {
    const out: Record<Filter, number> = { all: 0, review: 0, incomplete: 0, done: 0, error: 0 };
    for (const item of items) {
      for (const f of FILTERS) if (f.match(item)) out[f.id]++;
    }
    return out;
  }, [items]);

  const visible = useMemo(() => {
    const match = FILTERS.find((f) => f.id === filter)!.match;
    const needle = query.trim().toLowerCase();
    return items.filter((item) => {
      if (!match(item)) return false;
      if (!needle) return true;
      return [item.name, item.brand, item.model, item.category, item.location, item.description, item.tags.join(' '), item.serial]
        .join(' ')
        .toLowerCase()
        .includes(needle);
    });
  }, [items, filter, query]);

  const totalUnits = useMemo(() => items.reduce((sum, item) => sum + (item.status === 'queued' || item.status === 'identifying' ? 0 : item.quantity), 0), [items]);
  const waiting = items.filter((i) => i.status === 'queued').length;
  const problem = providerProblem(settings, keys);

  return (
    <div className="min-h-screen text-slate-900 dark:text-slate-100">
      <Header
        itemCount={items.length}
        isDarkMode={isDarkMode}
        onToggleDarkMode={() => setIsDarkMode((d) => !d)}
        onOpenSettings={() => setShowSettings(true)}
        onOpenNotionSync={() => setShowNotion(true)}
        onExportCsv={() => downloadFile(exportFilename('csv'), toCsv(itemsRef.current), 'text/csv;charset=utf-8')}
        onExportJson={(withPhotos) => downloadFile(exportFilename('json'), toJson(itemsRef.current, withPhotos), 'application/json')}
        onImportJson={handleImport}
        onClearAll={handleClearAll}
      />

      <main className="container mx-auto max-w-3xl px-4 py-5 pb-28 space-y-4">
        {problem && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 dark:bg-amber-950 dark:border-amber-800 p-3 text-sm text-amber-900 dark:text-amber-100 flex flex-wrap items-center justify-between gap-2">
            <span>
              {problem}
              {waiting > 0 && ` ${waiting} photo${waiting === 1 ? ' is' : 's are'} waiting.`}
            </span>
            <button onClick={() => setShowSettings(true)} className="rounded-lg bg-amber-600 hover:bg-amber-700 px-3 py-1.5 font-semibold text-white dark:text-slate-900">
              Open Settings
            </button>
          </div>
        )}

        <CaptureBar onAddPhotos={handleAddPhotos} />

        {(onDevice.phase === 'downloading' || onDevice.phase === 'loading') && (
          <div role="status" className="rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-3 text-sm">
            <p>
              {onDevice.phase === 'downloading'
                ? `Downloading the on-device model… ${Math.round(onDevice.progress * 100)}%`
                : 'Loading the on-device model into memory…'}
            </p>
            <div className="mt-2 h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
              <div className="h-full bg-blue-600 transition-all" style={{ width: `${Math.round(onDevice.progress * 100)}%` }} />
            </div>
          </div>
        )}

        {notice && (
          <div role="status" className="rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 p-3 text-sm flex items-start justify-between gap-3">
            <span>{notice}</span>
            <button onClick={() => setNotice('')} aria-label="Dismiss" className="text-slate-500">✕</button>
          </div>
        )}

        {items.length > 0 && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  onClick={() => setFilter(f.id)}
                  className={`rounded-full px-3 py-1 text-sm font-medium transition-colors ${
                    filter === f.id
                      ? 'bg-blue-600 text-white dark:text-slate-900'
                      : 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200 hover:bg-slate-300 dark:hover:bg-slate-600'
                  }`}
                >
                  {f.label} {counts[f.id]}
                </button>
              ))}
              <span className="ml-auto text-xs text-slate-500 dark:text-slate-400">
                {totalUnits} unit{totalUnits === 1 ? '' : 's'}
                {activeJobs > 0 && ` · ${activeJobs} in progress`}
              </span>
            </div>
            {counts.incomplete > 0 && (
              <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950 p-3 text-sm text-amber-900 dark:text-amber-100 flex flex-wrap items-center justify-between gap-2">
                <span>
                  {counts.incomplete} item{counts.incomplete === 1 ? ' has' : 's have'} no description or no link after the web search.
                </span>
                <button
                  onClick={handleResearchIncomplete}
                  disabled={Boolean(problem)}
                  className="rounded-lg bg-amber-600 hover:bg-amber-700 px-3 py-1.5 font-semibold text-white dark:text-slate-900 disabled:opacity-50"
                >
                  Search the web again for {counts.incomplete === 1 ? 'it' : `all ${counts.incomplete}`}
                </button>
              </div>
            )}
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, brand, model, tag, location…"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm placeholder-slate-400"
            />
          </div>
        )}

        {loaded && items.length === 0 && (
          <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            <p className="font-medium text-slate-700 dark:text-slate-200">No items yet.</p>
            <p className="mt-1">Photograph a piece of gear. Gemini says what it is, you check, and it looks up the documentation and price.</p>
          </div>
        )}

        <div className="space-y-3">
          {visible.map((item) => (
            <ItemCard
              key={item.id}
              item={item}
              onChange={handleChange}
              onResearch={(id) => enqueue(id, 'research')}
              onIdentify={(id) => enqueue(id, 'identify')}
              onAddPhoto={handleAddPhoto}
              onRemovePhoto={handleRemovePhoto}
              onDelete={handleDelete}
            />
          ))}
          {items.length > 0 && visible.length === 0 && (
            <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">No item matches.</p>
          )}
        </div>
      </main>

      <PwaControls busy={activeJobs > 0} />

      {showSettings && <SettingsModal settings={settings} keys={keys} onSave={handleSaveSettings} onClose={() => setShowSettings(false)} />}
      {showNotion && (
        <NotionSyncModal
          items={items}
          settings={settings}
          keys={keys}
          onSettingsChange={handleSettingsPatch}
          onItemSynced={(id, patch) => void patchItem(id, patch)}
          onOpenSettings={() => {
            setShowNotion(false);
            setShowSettings(true);
          }}
          onClose={() => setShowNotion(false)}
        />
      )}
    </div>
  );
};

export default App;
