import React, { useEffect, useRef, useState } from 'react';
import { CATEGORIES, CONDITIONS, Category, Condition, Item, isIncomplete, itemLabel, missingFields } from '../types';
import { MAX_PHOTOS_PER_ITEM } from '../services/gemini';
import { CameraIcon, CheckIcon, ExternalLinkIcon, RetryIcon, SearchIcon, TrashIcon, WarningIcon } from './common/Icons';
import { Spinner } from './common/Spinner';

interface ItemCardProps {
  item: Item;
  onChange: (id: string, patch: Partial<Item>) => void;
  onResearch: (id: string) => void;
  onIdentify: (id: string) => void;
  onAddPhoto: (id: string, file: File) => Promise<void>;
  onRemovePhoto: (id: string, index: number) => void;
  onDelete: (id: string) => void;
}

const input =
  'w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-400';
const labelClass = 'block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1';
const secondary =
  'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium bg-slate-200 hover:bg-slate-300 text-slate-700 dark:bg-slate-700 dark:hover:bg-slate-600 dark:text-slate-200 transition-colors disabled:opacity-50';

const Field: React.FC<{ label: string; className?: string; children: React.ReactNode }> = ({ label, className, children }) => (
  <label className={`block ${className ?? ''}`}>
    <span className={labelClass}>{label}</span>
    {children}
  </label>
);

function StatusBadge({ item }: { item: Item }) {
  const base = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap';
  switch (item.status) {
    case 'queued':
      return <span className={`${base} bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200`}>Waiting</span>;
    case 'identifying':
      return <span className={`${base} bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200`}><Spinner className="h-3 w-3 border-current" /> Identifying</span>;
    case 'review':
      return <span className={`${base} bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200`}>To check</span>;
    case 'researching':
      return <span className={`${base} bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200`}><Spinner className="h-3 w-3 border-current" /> Researching</span>;
    case 'done':
      return isIncomplete(item)
        ? <span className={`${base} bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200`}>Incomplete</span>
        : <span className={`${base} bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200`}><CheckIcon className="h-3 w-3" /> Done</span>;
    default:
      return <span className={`${base} bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200`}>Error</span>;
  }
}

/** A URL field with an "open" link and a mark when nothing backs the URL up. */
const UrlField: React.FC<{ label: string; value: string; unverified: boolean; onChange: (value: string) => void }> = ({
  label,
  value,
  unverified,
  onChange,
}) => (
  <Field label={label}>
    <div className="flex items-center gap-1.5">
      <input type="url" inputMode="url" className={input} value={value} placeholder="https://" onChange={(e) => onChange(e.target.value.trim())} />
      {value && (
        <a href={value} target="_blank" rel="noopener noreferrer" className="p-1.5 text-slate-500 hover:text-blue-600 dark:hover:text-blue-300" title="Open">
          <ExternalLinkIcon className="h-4 w-4" />
        </a>
      )}
    </div>
    {value && unverified && (
      <span className="mt-1 flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300">
        <WarningIcon className="h-3.5 w-3.5" /> Not confirmed by the web search. Open it to check.
      </span>
    )}
  </Field>
);

export const ItemCard: React.FC<ItemCardProps> = ({ item, onChange, onResearch, onIdentify, onAddPhoto, onRemovePhoto, onDelete }) => {
  const needsAttention = item.status === 'review' || item.status === 'error';
  const [open, setOpen] = useState(needsAttention);
  const [tagsText, setTagsText] = useState(item.tags.join(', '));
  const [addingPhoto, setAddingPhoto] = useState(false);
  const photoRef = useRef<HTMLInputElement>(null);
  const busy = item.status === 'identifying' || item.status === 'researching';

  // Open the card when a step finishes and the item needs the user.
  useEffect(() => {
    if (needsAttention) setOpen(true);
  }, [needsAttention]);

  // Tags rewritten by the research step replace what is in the text box.
  const tagsKey = item.tags.join(', ');
  useEffect(() => {
    setTagsText(tagsKey);
  }, [tagsKey]);

  const set = (patch: Partial<Item>) => onChange(item.id, patch);
  const commitTags = () => {
    const tags = tagsText
      .split(',')
      .map((t) => t.trim())
      .filter((t, index, all) => t && all.indexOf(t) === index)
      .slice(0, 12);
    set({ tags });
  };

  const subline = [item.category, `× ${item.quantity}`, item.location].filter(Boolean).join(' · ');
  const identified = item.status !== 'queued' && item.status !== 'identifying';
  const canAddPhoto = item.photos.length < MAX_PHOTOS_PER_ITEM;
  const missing = missingFields(item);
  const incomplete = isIncomplete(item);

  return (
    <article className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm animate-fade-in overflow-hidden">
      <button type="button" onClick={() => setOpen((o) => !o)} className="w-full flex items-center gap-3 p-3 text-left" aria-expanded={open}>
        {item.thumb ? (
          <img src={item.thumb} alt="" className="h-16 w-16 flex-shrink-0 rounded-lg object-cover bg-slate-100 dark:bg-slate-900" />
        ) : (
          <div className="h-16 w-16 flex-shrink-0 rounded-lg bg-slate-100 dark:bg-slate-900" />
        )}
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">{identified ? itemLabel(item) : 'New photo'}</div>
          {identified && <div className="text-xs text-slate-500 dark:text-slate-400 truncate">{subline}</div>}
          {item.tags.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1 max-h-5 overflow-hidden">
              {item.tags.slice(0, 5).map((tag) => (
                <span key={tag} className="rounded bg-slate-100 dark:bg-slate-700 px-1.5 text-[11px] leading-5 text-slate-600 dark:text-slate-300">
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-col items-end gap-1 flex-shrink-0">
          <StatusBadge item={item} />
          {item.syncedAt && <span className="text-[11px] text-slate-400">in Notion</span>}
        </div>
      </button>

      {open && (
        <div className="border-t border-slate-200 dark:border-slate-700 p-3 space-y-4">
          {item.status === 'error' && (
            <div className="rounded-lg bg-red-50 dark:bg-red-950 border border-red-200 dark:border-red-800 p-3 text-sm text-red-800 dark:text-red-200">
              <p>{item.errorMessage || 'Something went wrong.'}</p>
              <button
                onClick={() => (item.errorStage === 'research' ? onResearch(item.id) : onIdentify(item.id))}
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-red-600 hover:bg-red-700 px-3 py-1.5 text-sm font-medium text-white dark:text-slate-900"
              >
                <RetryIcon className="h-4 w-4" /> Retry
              </button>
            </div>
          )}

          {item.status === 'review' && (
            <div className="rounded-lg bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-800 p-3 text-sm text-amber-900 dark:text-amber-100">
              <p className="font-medium">
                Check the brand and model before the web search.
                {item.confidence && <span className="font-normal"> Confidence: {item.confidence}.</span>}
              </p>
              {item.confidenceReason && <p className="mt-1">{item.confidenceReason}</p>}
            </div>
          )}

          {item.status === 'done' && item.grounded === false && (
            <p className="rounded-lg bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-800 p-3 text-sm text-amber-900 dark:text-amber-100">
              No web search backed this record, so it has no links and no price. The description comes from the model alone.
              {item.researchNote && <span className="mt-1 block">{item.researchNote}</span>}
            </p>
          )}
          {item.status === 'done' && item.grounded && item.researchNote && (
            <p className="text-xs text-slate-500 dark:text-slate-400">{item.researchNote}</p>
          )}
          {item.status === 'done' && item.grounded && item.match && item.match !== 'exact' && (
            <p className="rounded-lg bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-800 p-3 text-sm text-amber-900 dark:text-amber-100">
              {item.match === 'similar'
                ? 'The search found a close variant, not this exact model. Check the links.'
                : 'The search found nothing reliable for this model.'}
            </p>
          )}

          {/* Photos */}
          <div>
            <div className="flex flex-wrap items-center gap-2">
              {item.photos.map((photo, index) => (
                <div key={index} className="relative">
                  <img src={photo} alt={`View ${index + 1}`} className="h-20 w-20 rounded-lg object-cover bg-slate-100 dark:bg-slate-900" />
                  {item.photos.length > 1 && !busy && (
                    <button
                      onClick={() => onRemovePhoto(item.id, index)}
                      className="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full bg-slate-700 text-white text-xs leading-5"
                      aria-label={`Remove view ${index + 1}`}
                    >
                      ✕
                    </button>
                  )}
                </div>
              ))}
              {canAddPhoto && (
                <button
                  onClick={() => photoRef.current?.click()}
                  disabled={busy || addingPhoto}
                  className="h-20 w-20 rounded-lg border-2 border-dashed border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-400 flex flex-col items-center justify-center gap-1 text-[11px] hover:border-blue-400 disabled:opacity-50"
                >
                  {addingPhoto ? <Spinner className="h-4 w-4 border-current" /> : <CameraIcon className="h-5 w-5" />}
                  Add a view
                </button>
              )}
              <input
                ref={photoRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  setAddingPhoto(true);
                  try {
                    await onAddPhoto(item.id, file);
                  } finally {
                    setAddingPhoto(false);
                  }
                }}
              />
            </div>
            <Field label="Note for the AI (used when identifying and researching)" className="mt-3">
              <input className={input} value={item.hint} onChange={(e) => set({ hint: e.target.value })} placeholder="Anything you know: type, year, where it came from…" />
            </Field>
          </div>

          {identified && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Name" className="sm:col-span-2">
                  <input className={input} value={item.name} onChange={(e) => set({ name: e.target.value })} />
                </Field>
                <Field label="Brand">
                  <input className={input} value={item.brand} onChange={(e) => set({ brand: e.target.value })} />
                </Field>
                <Field label="Model">
                  <input className={input} value={item.model} onChange={(e) => set({ model: e.target.value })} />
                </Field>
                <Field label="Category">
                  <select className={input} value={item.category} onChange={(e) => set({ category: e.target.value as Category })}>
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </Field>
                <Field label={item.quantityNote ? `Quantity (${item.quantityNote})` : 'Quantity'}>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    inputMode="numeric"
                    className={input}
                    value={item.quantity}
                    onChange={(e) => set({ quantity: Math.max(1, Math.round(Number(e.target.value) || 1)) })}
                  />
                </Field>
                <Field label="Location">
                  <input className={input} value={item.location} onChange={(e) => set({ location: e.target.value })} placeholder="Shelf, box, room…" />
                </Field>
                <Field label="Condition">
                  <select className={input} value={item.condition} onChange={(e) => set({ condition: e.target.value as Condition })}>
                    {CONDITIONS.map((c) => (
                      <option key={c} value={c}>{c || 'Not set'}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Serial number">
                  <input className={input} value={item.serial} onChange={(e) => set({ serial: e.target.value })} />
                </Field>
                <Field label="Notes">
                  <input className={input} value={item.notes} onChange={(e) => set({ notes: e.target.value })} />
                </Field>
              </div>

              {item.visibleText.length > 0 && (
                <div>
                  <span className={labelClass}>Text read on the object</span>
                  <div className="flex flex-wrap gap-1.5">
                    {item.visibleText.map((text, index) => (
                      <span key={index} className="rounded bg-slate-100 dark:bg-slate-700 px-2 py-0.5 text-xs font-mono text-slate-700 dark:text-slate-200">
                        {text}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {missing.length > 0 && (
                <div className={`rounded-lg border p-3 text-sm flex flex-wrap items-center justify-between gap-2 ${
                  incomplete
                    ? 'bg-amber-50 dark:bg-amber-950 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-100'
                    : 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}>
                  <span>
                    {incomplete ? 'The web search did not fill this record. ' : ''}Not found: {missing.join(', ')}.
                    <span className="block text-xs opacity-80">
                      A corrected brand or model, or a note for the AI, gives the next search more to go on.
                    </span>
                  </span>
                  <button
                    onClick={() => onResearch(item.id)}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white dark:text-slate-900 disabled:opacity-50"
                  >
                    <SearchIcon className="h-4 w-4" /> Search the web again
                  </button>
                </div>
              )}

              <div className="grid gap-3">
                <Field label="Description">
                  <textarea className={`${input} min-h-[5rem]`} value={item.description} onChange={(e) => set({ description: e.target.value })} />
                </Field>
                <Field label="Tags (separated by commas)">
                  <input className={input} value={tagsText} onChange={(e) => setTagsText(e.target.value)} onBlur={commitTags} />
                </Field>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <UrlField label="Documentation" value={item.documentationUrl} unverified={item.unverifiedUrls.includes(item.documentationUrl)} onChange={(v) => set({ documentationUrl: v })} />
                <UrlField label="Product page" value={item.productUrl} unverified={item.unverifiedUrls.includes(item.productUrl)} onChange={(v) => set({ productUrl: v })} />
                <Field label={item.priceDate ? `Unit price, new (looked up ${item.priceDate})` : 'Unit price, new'}>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      inputMode="decimal"
                      className={input}
                      value={item.priceAmount ?? ''}
                      onChange={(e) => set({ priceAmount: e.target.value === '' ? null : Math.max(0, Number(e.target.value) || 0) })}
                    />
                    <input
                      className={`${input} w-20 uppercase`}
                      maxLength={3}
                      value={item.priceCurrency}
                      placeholder="EUR"
                      onChange={(e) => set({ priceCurrency: e.target.value.toUpperCase() })}
                    />
                  </div>
                </Field>
                <UrlField label="Price source" value={item.priceSourceUrl} unverified={item.unverifiedUrls.includes(item.priceSourceUrl)} onChange={(v) => set({ priceSourceUrl: v })} />
              </div>

              {item.imageUrl && (
                <div>
                  <span className={labelClass}>Product picture found online</span>
                  <div className="flex items-center gap-3">
                    <img src={item.imageUrl} alt="" referrerPolicy="no-referrer" className="h-20 w-20 rounded-lg object-contain bg-white border border-slate-200 dark:border-slate-700" />
                    <button onClick={() => set({ imageUrl: '' })} className="text-xs text-slate-500 underline">Remove</button>
                  </div>
                </div>
              )}

              {item.sources.length > 0 && (
                <details className="text-sm">
                  <summary className="cursor-pointer text-slate-600 dark:text-slate-300">Search results used ({item.sources.length})</summary>
                  <ul className="mt-2 space-y-1 pl-4 list-disc">
                    {item.sources.map((source) => (
                      <li key={source.uri}>
                        <a href={source.uri} target="_blank" rel="noopener noreferrer" className="text-blue-600 dark:text-blue-300 hover:underline break-all">
                          {source.title}
                        </a>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {identified && (
              <button
                onClick={() => onResearch(item.id)}
                disabled={busy}
                className={
                  item.status === 'review'
                    ? 'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white dark:text-slate-900 disabled:opacity-50'
                    : secondary
                }
              >
                <SearchIcon className="h-4 w-4" />
                {item.status === 'review' ? 'Looks right, search the web' : 'Search the web again'}
              </button>
            )}
            <button onClick={() => onIdentify(item.id)} disabled={busy} className={secondary}>
              <RetryIcon className="h-4 w-4" />
              {identified ? 'Identify again' : 'Identify now'}
            </button>
            {item.modelUsed && <span className="text-xs text-slate-400">Answered by {item.modelUsed}</span>}
            <button
              onClick={() => onDelete(item.id)}
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950"
            >
              <TrashIcon className="h-4 w-4" /> Delete
            </button>
          </div>
        </div>
      )}
    </article>
  );
};
