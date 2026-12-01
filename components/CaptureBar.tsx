import React, { useRef, useState } from 'react';
import { CameraIcon, PhotoIcon } from './common/Icons';
import { Spinner } from './common/Spinner';
import { MAX_PHOTOS_PER_ITEM } from '../services/gemini';

interface CaptureBarProps {
  /** `asOneItem`: the photos are several views of the same object. */
  onAddPhotos: (files: File[], asOneItem: boolean, hint: string) => Promise<void>;
}

/**
 * Where photos come in.
 *
 * "Take a photo" opens the camera directly on a phone (`capture`). On a
 * computer the same button opens the file picker, which is the best a browser
 * offers there.
 */
export const CaptureBar: React.FC<CaptureBarProps> = ({ onAddPhotos }) => {
  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  const [asOneItem, setAsOneItem] = useState(false);
  const [hint, setHint] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');

  const handleFiles = async (list: FileList | null) => {
    const files = list ? Array.from(list).filter((f) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name)) : [];
    if (files.length === 0) return;
    setWorking(true);
    setError('');
    try {
      await onAddPhotos(files, asOneItem && files.length > 1, hint);
      setHint('');
    } catch (err: any) {
      setError(err?.message || 'These photos could not be added.');
    } finally {
      setWorking(false);
    }
  };

  const primary =
    'flex-1 flex items-center justify-center gap-2 rounded-xl px-4 py-4 text-base font-semibold transition-colors disabled:opacity-50';

  return (
    <section className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-4 shadow-sm">
      <div className="flex flex-col sm:flex-row gap-3">
        <button
          onClick={() => cameraRef.current?.click()}
          disabled={working}
          className={`${primary} bg-blue-600 hover:bg-blue-700 text-white dark:text-slate-900`}
        >
          {working ? <Spinner className="h-6 w-6 border-current" /> : <CameraIcon className="h-6 w-6" />}
          Take a photo
        </button>
        <button
          onClick={() => libraryRef.current?.click()}
          disabled={working}
          className={`${primary} bg-slate-200 hover:bg-slate-300 text-slate-800 dark:bg-slate-700 dark:hover:bg-slate-600 dark:text-slate-100`}
        >
          <PhotoIcon className="h-6 w-6" />
          Choose photos
        </button>
      </div>

      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          void handleFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={libraryRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleFiles(e.target.files);
          e.target.value = '';
        }}
      />

      <div className="mt-3 grid gap-3 sm:grid-cols-2 sm:items-center">
        <input
          type="text"
          value={hint}
          onChange={(e) => setHint(e.target.value)}
          placeholder="Optional note for the AI, e.g. “DMX moving head, bought 2019”"
          className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400"
        />
        <label className="flex items-start gap-2 text-sm text-slate-600 dark:text-slate-300">
          <input type="checkbox" className="mt-0.5" checked={asOneItem} onChange={(e) => setAsOneItem(e.target.checked)} />
          <span>
            The photos I choose together show one object (up to {MAX_PHOTOS_PER_ITEM} views).
            <span className="block text-xs text-slate-500 dark:text-slate-400">Otherwise each photo becomes its own item.</span>
          </span>
        </label>
      </div>

      <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
        A close-up of the label or nameplate identifies an object far better than a wide shot. You can add one to any item afterwards.
      </p>
      {error && <p className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
    </section>
  );
};
