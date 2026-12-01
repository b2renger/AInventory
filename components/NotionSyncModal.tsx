import React, { useEffect, useMemo, useState } from 'react';
import { Item, NotionDatabase } from '../types';
import { testNotion } from '../services/diagnostics';
import { SyncReport, listDatabases, syncToNotion } from '../services/notion';
import { Keys, Settings } from '../services/settings';
import { CloseIcon } from './common/Icons';
import { Spinner } from './common/Spinner';

interface NotionSyncModalProps {
  items: Item[];
  settings: Settings;
  keys: Keys;
  onSettingsChange: (patch: Partial<Settings>) => void;
  onItemSynced: (id: string, patch: Partial<Item>) => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

const select =
  'w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100';

export const NotionSyncModal: React.FC<NotionSyncModalProps> = ({ items, settings, keys, onSettingsChange, onItemSynced, onOpenSettings, onClose }) => {
  const [databases, setDatabases] = useState<NotionDatabase[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [includeUnresearched, setIncludeUnresearched] = useState(false);
  const [onlyNew, setOnlyNew] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; message: string } | null>(null);
  const [report, setReport] = useState<SyncReport | null>(null);

  const configured = Boolean(keys.notion && settings.notionProxyUrl);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const list = await listDatabases(keys.notion, settings.notionProxyUrl);
      setDatabases(list);
      if (list.length > 0 && !list.some((db) => db.id === settings.notionDatabaseId)) {
        onSettingsChange({ notionDatabaseId: list[0].id });
      }
    } catch {
      // The same check as the Settings test button: it says whether the proxy,
      // the token or the table access is at fault.
      const diagnosis = await testNotion(keys.notion, settings.notionProxyUrl);
      setError(diagnosis.ok ? 'Could not load your Notion tables. Try again.' : diagnosis.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (configured) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const candidates = useMemo(
    () =>
      items.filter((item) => {
        const ready = item.status === 'done' || (includeUnresearched && item.status === 'review');
        return ready && (!onlyNew || !item.syncedAt);
      }),
    [items, includeUnresearched, onlyNew],
  );

  const database = databases?.find((db) => db.id === settings.notionDatabaseId) ?? null;

  const sync = async () => {
    if (!database || candidates.length === 0) return;
    setSyncing(true);
    setError('');
    setReport(null);
    try {
      const result = await syncToNotion({
        token: keys.notion,
        proxyUrl: settings.notionProxyUrl,
        database,
        // Oldest first, so the table reads in the order things were photographed.
        items: [...candidates].reverse(),
        merge: settings.notionMerge,
        onProgress: (done, total, message) => setProgress({ done, total, message }),
        onItemSynced,
      });
      setReport(result);
    } catch (err: any) {
      setError(err?.message || 'The sync stopped.');
    } finally {
      setSyncing(false);
      setProgress(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Sync to Notion">
      <div className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white dark:bg-slate-800 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-700 px-4 py-3">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Sync to Notion</h2>
          <button onClick={onClose} disabled={syncing} aria-label="Close" className="p-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-100 disabled:opacity-40">
            <CloseIcon />
          </button>
        </div>

        <div className="space-y-4 p-4 text-sm text-slate-700 dark:text-slate-200">
          {!configured ? (
            <div>
              <p>
                {!keys.notion && !settings.notionProxyUrl
                  ? 'Two things are missing: your Notion API token, and a proxy URL.'
                  : !keys.notion
                    ? 'Your Notion API token is missing.'
                    : 'A proxy URL is missing. Notion refuses calls made directly from a web page.'}{' '}
                Settings explains how to get each one and has a button to test them.
              </p>
              <button onClick={onOpenSettings} className="mt-3 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 font-semibold text-white dark:text-slate-900">
                Open Settings
              </button>
            </div>
          ) : (
            <>
              <div>
                <label className="block font-medium mb-1" htmlFor="notion-db">Table</label>
                <div className="flex gap-2">
                  <select
                    id="notion-db"
                    className={select}
                    value={settings.notionDatabaseId}
                    disabled={!databases || databases.length === 0 || syncing}
                    onChange={(e) => onSettingsChange({ notionDatabaseId: e.target.value })}
                  >
                    {(!databases || databases.length === 0) && <option value="">{loading ? 'Loading…' : 'No table found'}</option>}
                    {databases?.map((db) => (
                      <option key={db.id} value={db.id}>{db.title}</option>
                    ))}
                  </select>
                  <button onClick={load} disabled={loading || syncing} className="flex-shrink-0 inline-flex items-center gap-2 rounded-lg bg-slate-200 dark:bg-slate-700 px-3 py-2 font-medium disabled:opacity-50">
                    {loading && <Spinner className="h-4 w-4 border-current" />} Refresh
                  </button>
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Create an empty table in Notion and share it with your integration. The missing columns (Brand, Model, Quantity, Tags, Photo…) are added to it; existing columns are never retyped.
                </p>
                {databases && databases.length === 0 && !loading && (
                  <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">The integration cannot see any table. In Notion, open the table’s ••• menu &gt; Connections and add it.</p>
                )}
              </div>

              <div className="space-y-2">
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5" checked={onlyNew} disabled={syncing} onChange={(e) => setOnlyNew(e.target.checked)} />
                  <span>Only items not sent yet<span className="block text-xs text-slate-500 dark:text-slate-400">Untick to also update the rows of items already in Notion with your latest edits.</span></span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5" checked={includeUnresearched} disabled={syncing} onChange={(e) => setIncludeUnresearched(e.target.checked)} />
                  <span>Include items still waiting for their web research</span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5" checked={settings.notionMerge} disabled={syncing} onChange={(e) => onSettingsChange({ notionMerge: e.target.checked })} />
                  <span>Same brand and model already in the table: add the quantity to that row<span className="block text-xs text-slate-500 dark:text-slate-400">Instead of creating a second row.</span></span>
                </label>
              </div>

              {progress && (
                <div>
                  <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                    <div className="h-full bg-blue-600 transition-all" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
                  </div>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 truncate">{progress.message}</p>
                </div>
              )}

              {report && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 space-y-1">
                  <p className="font-medium">
                    {report.created} created, {report.updated} updated, {report.merged} merged into existing rows
                    {report.failed.length > 0 && `, ${report.failed.length} failed`}.
                  </p>
                  {report.warnings.map((warning, index) => (
                    <p key={index} className="text-xs text-amber-700 dark:text-amber-300">{warning}</p>
                  ))}
                  {report.failed.map((failure, index) => (
                    <p key={index} className="text-xs text-red-600 dark:text-red-400">{failure.label}: {failure.message}</p>
                  ))}
                </div>
              )}
            </>
          )}

          {error && <p className="text-red-600 dark:text-red-400">{error}</p>}
        </div>

        {configured && (
          <div className="flex items-center justify-between gap-2 border-t border-slate-200 dark:border-slate-700 px-4 py-3">
            <span className="text-sm text-slate-500 dark:text-slate-400">{candidates.length} item{candidates.length === 1 ? '' : 's'} to send</span>
            <button
              onClick={sync}
              disabled={syncing || !database || candidates.length === 0}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-sm font-semibold text-white dark:text-slate-900 disabled:opacity-50"
            >
              {syncing && <Spinner className="h-4 w-4 border-current" />} {syncing ? 'Syncing…' : 'Sync'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
