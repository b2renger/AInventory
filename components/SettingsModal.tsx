import React, { useState } from 'react';
import { listGeminiModels } from '../services/gemini';
import { listOpenAICompatibleModels } from '../services/openaiCompatible';
import { GEMINI_FALLBACK_MODELS, Keys, OPENAI_PRESETS, ProviderId, Settings, cleanKey, getPreset, presetName } from '../services/settings';
import { NotifyState, notifyState, setNotifications } from '../lib/background';
import { isLocalHost, LOCAL_PROXY } from '../lib/proxyFetch';
import { CloseIcon } from './common/Icons';
import { Spinner } from './common/Spinner';

interface SettingsModalProps {
  settings: Settings;
  keys: Keys;
  onSave: (settings: Settings, keys: Keys) => void;
  onClose: () => void;
}

const input =
  'w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-400';
const labelClass = 'block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1';
const help = 'mt-1 text-xs text-slate-500 dark:text-slate-400';
const sectionTitle = 'text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400';
const smallButton =
  'flex-shrink-0 inline-flex items-center gap-2 rounded-lg bg-slate-200 dark:bg-slate-700 px-3 py-2 text-sm font-medium text-slate-700 dark:text-slate-200 disabled:opacity-50';
const link = 'text-blue-600 dark:text-blue-300 underline';

const PROVIDERS: { id: ProviderId; label: string; blurb: string }[] = [
  {
    id: 'gemini',
    label: 'Google Gemini (your key)',
    blurb: 'Recommended. Reads photos well and searches the web itself, so links and prices come from Google Search. Works on phones.',
  },
  {
    id: 'openai-compatible',
    label: 'Other provider or local server',
    blurb: 'Groq, OpenRouter, Mistral, Ollama, LM Studio or any OpenAI-compatible endpoint. The model must accept images. It cannot search the web, so the app searches for it.',
  },
];

function withCurrent(list: string[], current: string): string[] {
  return !current || list.includes(current) ? list : [current, ...list];
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ settings, keys, onSave, onClose }) => {
  const [draft, setDraft] = useState<Settings>(settings);
  const [draftKeys, setDraftKeys] = useState<Keys>(keys);
  const [geminiModels, setGeminiModels] = useState<string[]>(GEMINI_FALLBACK_MODELS);
  const [openaiModels, setOpenaiModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelMessage, setModelMessage] = useState('');
  const [notify, setNotify] = useState<NotifyState>(() => notifyState());

  const set = (patch: Partial<Settings>) => setDraft((d) => ({ ...d, ...patch }));
  const preset = getPreset(draft.openai.presetId);
  const presetKey = draftKeys.openai[preset.id] ?? '';

  const choosePreset = (id: string) => {
    const next = getPreset(id);
    // A custom endpoint keeps whatever URL was typed; a named one brings its own.
    set({ openai: { presetId: next.id, baseUrl: next.id === 'custom' ? '' : next.baseUrl, model: '' } });
    setOpenaiModels([]);
    setModelMessage('');
  };

  const loadModels = async () => {
    setLoadingModels(true);
    setModelMessage('');
    try {
      if (draft.provider === 'gemini') {
        const list = await listGeminiModels(cleanKey(draftKeys.gemini));
        if (list.length === 0) setModelMessage('This key lists no usable model.');
        else {
          setGeminiModels(list);
          setModelMessage(`${list.length} models available with this key.`);
        }
      } else {
        const list = await listOpenAICompatibleModels({ baseUrl: draft.openai.baseUrl, apiKey: cleanKey(presetKey), label: presetName(preset) });
        if (list.length === 0) setModelMessage('This endpoint lists no model.');
        else {
          setOpenaiModels(list);
          setModelMessage(`${list.length} models listed. Pick one that accepts images.`);
        }
      }
    } catch (err: any) {
      setModelMessage(err?.message || 'Could not load the model list.');
    } finally {
      setLoadingModels(false);
    }
  };

  const save = () => {
    const openaiKeys: Record<string, string> = {};
    for (const [id, value] of Object.entries(draftKeys.openai)) {
      const cleaned = cleanKey(value);
      if (cleaned) openaiKeys[id] = cleaned;
    }
    onSave(
      {
        ...draft,
        currency: (draft.currency || 'EUR').toUpperCase().slice(0, 3),
        notionProxyUrl: draft.notionProxyUrl.trim(),
        openai: { ...draft.openai, baseUrl: draft.openai.baseUrl.trim(), model: draft.openai.model.trim() },
      },
      { gemini: cleanKey(draftKeys.gemini), notion: cleanKey(draftKeys.notion), openai: openaiKeys, jina: cleanKey(draftKeys.jina) },
    );
    onClose();
  };

  const openaiModelList = withCurrent(openaiModels, draft.openai.model);

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Settings">
      <div className="w-full sm:max-w-xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white dark:bg-slate-800 shadow-xl">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-3">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Settings</h2>
          <button onClick={onClose} aria-label="Close" className="p-1 text-slate-500 hover:text-slate-800 dark:hover:text-slate-100">
            <CloseIcon />
          </button>
        </div>

        <div className="space-y-6 p-4">
          <section className="space-y-3">
            <h3 className={sectionTitle}>AI model</h3>
            <div className="space-y-2">
              {PROVIDERS.map((p) => (
                <label
                  key={p.id}
                  className={`flex items-start gap-2 rounded-lg border p-3 text-sm cursor-pointer ${
                    draft.provider === p.id ? 'border-blue-400 bg-blue-50 dark:bg-blue-950' : 'border-slate-200 dark:border-slate-700'
                  }`}
                >
                  <input
                    type="radio"
                    name="provider"
                    className="mt-0.5"
                    checked={draft.provider === p.id}
                    onChange={() => {
                      set({ provider: p.id });
                      setModelMessage('');
                    }}
                  />
                  <span className="text-slate-700 dark:text-slate-200">
                    <span className="font-medium">{p.label}</span>
                    <span className={`block ${help}`}>{p.blurb}</span>
                  </span>
                </label>
              ))}
            </div>

            {draft.provider === 'gemini' ? (
              <>
                <div>
                  <label className={labelClass} htmlFor="gemini-key">API key</label>
                  <input
                    id="gemini-key"
                    type="password"
                    autoComplete="off"
                    className={input}
                    value={draftKeys.gemini}
                    onChange={(e) => setDraftKeys((k) => ({ ...k, gemini: e.target.value }))}
                    placeholder="Paste your Gemini API key"
                  />
                  <p className={help}>
                    Create one in{' '}
                    <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer" className={link}>Google AI Studio</a>
                    . It stays in this browser and is sent only to Google.
                  </p>
                </div>
                <div>
                  <label className={labelClass} htmlFor="gemini-model">Model</label>
                  <div className="flex gap-2">
                    <select id="gemini-model" className={input} value={draft.geminiModel} onChange={(e) => set({ geminiModel: e.target.value })}>
                      {withCurrent(geminiModels, draft.geminiModel).map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                    <button onClick={loadModels} disabled={loadingModels || !draftKeys.gemini.trim()} className={smallButton}>
                      {loadingModels && <Spinner className="h-4 w-4 border-current" />} Load list
                    </button>
                  </div>
                  <p className={help}>{modelMessage || 'Model names change often. Load the list to see what your key can use today.'}</p>
                </div>
                <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
                  <input type="checkbox" className="mt-0.5" checked={draft.useSearch} onChange={(e) => set({ useSearch: e.target.checked })} />
                  <span>
                    Search the web (Google Search grounding)
                    <span className={`block ${help}`}>
                      Needed for documentation links and prices. Google bills search separately from tokens; check your plan. Without it, records get a description and tags only.
                    </span>
                  </span>
                </label>
              </>
            ) : (
              <>
                <div>
                  <label className={labelClass} htmlFor="openai-preset">Service</label>
                  <select id="openai-preset" className={input} value={preset.id} onChange={(e) => choosePreset(e.target.value)}>
                    {OPENAI_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                  <p className={help}>{preset.hint}</p>
                </div>
                <div>
                  <label className={labelClass} htmlFor="openai-url">Endpoint URL</label>
                  <input
                    id="openai-url"
                    className={input}
                    value={draft.openai.baseUrl}
                    onChange={(e) => set({ openai: { ...draft.openai, baseUrl: e.target.value } })}
                    placeholder="https://…/v1"
                  />
                </div>
                {!preset.local && (
                  <div>
                    <label className={labelClass} htmlFor="openai-key">API key</label>
                    <input
                      id="openai-key"
                      type="password"
                      autoComplete="off"
                      className={input}
                      value={presetKey}
                      onChange={(e) => setDraftKeys((k) => ({ ...k, openai: { ...k.openai, [preset.id]: e.target.value } }))}
                      placeholder={`Paste your ${presetName(preset)} key`}
                    />
                    <p className={help}>
                      {preset.keyUrl && (
                        <>
                          <a href={preset.keyUrl} target="_blank" rel="noopener noreferrer" className={link}>Get a key</a>.{' '}
                        </>
                      )}
                      It stays in this browser and is sent only to this endpoint.
                    </p>
                  </div>
                )}
                <div>
                  <label className={labelClass} htmlFor="openai-model">Model (must accept images)</label>
                  <div className="flex gap-2">
                    {openaiModelList.length > 0 ? (
                      <select id="openai-model" className={input} value={draft.openai.model} onChange={(e) => set({ openai: { ...draft.openai, model: e.target.value } })}>
                        {!draft.openai.model && <option value="">Choose…</option>}
                        {openaiModelList.map((m) => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id="openai-model"
                        className={input}
                        value={draft.openai.model}
                        onChange={(e) => set({ openai: { ...draft.openai, model: e.target.value } })}
                        placeholder="Model name"
                      />
                    )}
                    <button onClick={loadModels} disabled={loadingModels || !draft.openai.baseUrl.trim()} className={smallButton}>
                      {loadingModels && <Spinner className="h-4 w-4 border-current" />} Load list
                    </button>
                  </div>
                  <p className={help}>
                    {modelMessage || 'The list does not say which models accept images. Check the service’s documentation for its vision models.'}
                  </p>
                </div>
                <div>
                  <label className={labelClass} htmlFor="web-search">Web search for documentation and prices</label>
                  <select id="web-search" className={input} value={draft.webSearch} onChange={(e) => set({ webSearch: e.target.value as Settings['webSearch'] })}>
                    <option value="jina">Jina Search (s.jina.ai)</option>
                    <option value="none">None: description and tags only</option>
                  </select>
                  {draft.webSearch === 'jina' && (
                    <>
                      <input
                        type="password"
                        autoComplete="off"
                        className={`${input} mt-2`}
                        value={draftKeys.jina}
                        onChange={(e) => setDraftKeys((k) => ({ ...k, jina: e.target.value }))}
                        placeholder="Jina API key"
                      />
                      <p className={help}>
                        The brand and model of each object are sent to jina.ai to run the search. Get a key at{' '}
                        <a href="https://jina.ai/api-dashboard" target="_blank" rel="noopener noreferrer" className={link}>jina.ai</a>
                        ; each search uses part of its token balance.
                      </p>
                    </>
                  )}
                </div>
              </>
            )}

            <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
              <input type="checkbox" className="mt-0.5" checked={draft.autoResearch} onChange={(e) => set({ autoResearch: e.target.checked })} />
              <span>
                Research straight away when the brand and model were read on the object
                <span className={`block ${help}`}>Other items wait for you to check them first.</span>
              </span>
            </label>
          </section>

          <section className="space-y-3">
            <h3 className={sectionTitle}>Records</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="language">Written in</label>
                <select id="language" className={input} value={draft.language} onChange={(e) => set({ language: e.target.value as Settings['language'] })}>
                  <option value="en">English</option>
                  <option value="fr">Français</option>
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="currency">Price currency</label>
                <input id="currency" className={`${input} uppercase`} maxLength={3} value={draft.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />
              </div>
            </div>
          </section>

          <section className="space-y-3">
            <h3 className={sectionTitle}>Photos</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="analysis-size">Sent to the AI (px)</label>
                <input id="analysis-size" type="number" min={512} max={2048} step={64} className={input} value={draft.analysisMaxSide} onChange={(e) => set({ analysisMaxSide: Number(e.target.value) })} />
              </div>
              <div>
                <label className={labelClass} htmlFor="thumb-size">Kept and sent to Notion (px)</label>
                <input id="thumb-size" type="number" min={96} max={640} step={16} className={input} value={draft.thumbMaxSide} onChange={(e) => set({ thumbMaxSide: Number(e.target.value) })} />
              </div>
            </div>
            <p className={help}>Longest side. Applies to photos added from now on. Small labels need the larger size to stay readable.</p>
          </section>

          <section className="space-y-3">
            <h3 className={sectionTitle}>In the background</h3>
            <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={notify === 'on'}
                disabled={notify === 'unsupported' || notify === 'blocked'}
                onChange={async (e) => setNotify(await setNotifications(e.target.checked))}
              />
              <span>
                Notify me when a batch finishes or pauses in the background
                <span className={`block ${help}`}>
                  {notify === 'blocked'
                    ? 'Notifications are blocked for this site. Allow them in the browser’s site settings, then come back here.'
                    : notify === 'unsupported'
                      ? 'This browser cannot show notifications for this app.'
                      : 'Analyses keep running for a while after you leave the app, but the browser may pause them. Unfinished items resume when you open the app again.'}
                </span>
              </span>
            </label>
          </section>

          <section className="space-y-3">
            <h3 className={sectionTitle}>Notion</h3>
            <div>
              <label className={labelClass} htmlFor="notion-key">API token</label>
              <input
                id="notion-key"
                type="password"
                autoComplete="off"
                className={input}
                value={draftKeys.notion}
                onChange={(e) => setDraftKeys((k) => ({ ...k, notion: e.target.value }))}
                placeholder="Token of your internal connection"
              />
              <p className={help}>
                Create an internal connection in Notion’s{' '}
                <a href="https://app.notion.com/developers/connections" target="_blank" rel="noopener noreferrer" className={link}>Developer portal</a>
                , copy its API token from the Configuration tab, then give it access to your inventory table (••• &gt; Connections). The README has the steps.
              </p>
            </div>
            <div>
              <label className={labelClass} htmlFor="notion-proxy">Proxy URL</label>
              <input
                id="notion-proxy"
                className={input}
                value={draft.notionProxyUrl}
                onChange={(e) => set({ notionProxyUrl: e.target.value })}
                placeholder="https://your-worker.workers.dev/?"
              />
              <p className={help}>
                Notion refuses calls made directly from a browser. Deploy proxy/cloudflare-worker.js on your own Cloudflare account and paste its address here, ending in “/?”.
                {isLocalHost() && (
                  <>
                    {' '}Running locally, you can use the built-in one:{' '}
                    <button type="button" className="underline" onClick={() => set({ notionProxyUrl: LOCAL_PROXY })}>{LOCAL_PROXY}</button>
                  </>
                )}
              </p>
            </div>
          </section>
        </div>

        <div className="sticky bottom-0 flex justify-end gap-2 border-t border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-3">
          <button onClick={onClose} className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700">
            Cancel
          </button>
          <button onClick={save} className="rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-sm font-semibold text-white dark:text-slate-900">
            Save
          </button>
        </div>
      </div>
    </div>
  );
};
