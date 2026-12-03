import React, { useEffect, useState } from 'react';
import { listGeminiModels } from '../services/gemini';
import { listOpenAICompatibleModels } from '../services/openaiCompatible';
import { testModel, testNotion, testWebSearch } from '../services/diagnostics';
import {
  ON_DEVICE_MODELS,
  OnDeviceState,
  RUN_MODE_LABELS,
  resetRunModes,
  clearOnDeviceCache,
  getOnDeviceModel,
  getOnDeviceState,
  hasWebGpu,
  onDeviceCacheSizeMb,
  preloadOnDevice,
  subscribeOnDevice,
} from '../services/onDevice';
import { GEMINI_FALLBACK_MODELS, Keys, OPENAI_PRESETS, ProviderId, Settings, cleanKey, getPreset, presetName } from '../services/settings';
import { NotifyState, notifyState, setNotifications } from '../lib/background';
import { isLocalHost, LOCAL_PROXY } from '../lib/proxyFetch';
import { versionDetails } from '../lib/version';
import { CloseIcon } from './common/Icons';
import { HelpLinks, IDLE_TEST, TestButton, TestState, guideUrl } from './HelpLinks';

interface SettingsModalProps {
  settings: Settings;
  keys: Keys;
  onSave: (settings: Settings, keys: Keys) => void;
  onClose: () => void;
}

const input =
  'w-full p-2.5 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none transition-colors text-slate-900 dark:text-white text-sm placeholder-slate-400';
const labelClass = 'block text-sm font-medium text-slate-700 dark:text-slate-300 mb-2';
const hint = 'mt-2 text-xs text-slate-500 dark:text-slate-400';
const card = 'p-4 bg-slate-50 dark:bg-slate-700/30 rounded-lg border border-slate-100 dark:border-slate-700';
const cardTitle = 'text-md font-semibold text-slate-800 dark:text-slate-200 mb-3';
const divider = 'pt-4 border-t border-slate-200 dark:border-slate-600';
const smallButton =
  'px-3 py-2 text-sm font-medium bg-slate-200 hover:bg-slate-300 dark:bg-slate-600 dark:hover:bg-slate-500 text-slate-800 dark:text-slate-100 rounded-lg transition-colors disabled:opacity-50 flex-shrink-0';
const code = 'font-mono text-[11px] bg-slate-200 dark:bg-slate-700 rounded px-1 py-0.5 break-all';

const PROVIDERS: { id: ProviderId; label: string; blurb: string }[] = [
  {
    id: 'gemini',
    label: 'Google Gemini (your key)',
    blurb: 'Recommended. Reads photos well and searches the web itself, so links and prices come from Google Search. Works on phones.',
  },
  {
    id: 'openai-compatible',
    label: 'Other provider or local server',
    blurb: 'Groq, OpenRouter, Mistral, Ollama, LM Studio or any OpenAI-compatible endpoint. The model must accept images. It cannot search the web, so the app runs the search for it.',
  },
  {
    id: 'on-device',
    label: 'On this device, in the browser (experimental)',
    blurb: 'A small vision model downloaded once and run inside this browser. Photos never leave the device and no key is needed. Slower and less accurate than Gemini, and it may not run on every phone.',
  },
];

const WORKER_PLACEHOLDER = 'https://your-worker-name.workers.dev/?';

export const SettingsModal: React.FC<SettingsModalProps> = ({ settings, keys, onSave, onClose }) => {
  const [draft, setDraft] = useState<Settings>(settings);
  const [draftKeys, setDraftKeys] = useState<Keys>(keys);
  const [geminiModels, setGeminiModels] = useState<string[]>([]);
  const [openaiModels, setOpenaiModels] = useState<string[]>([]);
  const [listStatus, setListStatus] = useState<{ loading: boolean; message: string; error: boolean }>({ loading: false, message: '', error: false });
  const [notify, setNotify] = useState<NotifyState>(() => notifyState());
  const [modelTest, setModelTest] = useState<TestState>(IDLE_TEST);
  const [searchTest, setSearchTest] = useState<TestState>(IDLE_TEST);
  const [notionTest, setNotionTest] = useState<TestState>(IDLE_TEST);

  const [onDevice, setOnDevice] = useState<OnDeviceState>(() => getOnDeviceState());
  const [cacheMb, setCacheMb] = useState(0);
  useEffect(() => subscribeOnDevice(setOnDevice), []);
  useEffect(() => {
    if (draft.provider === 'on-device') void onDeviceCacheSizeMb().then(setCacheMb);
  }, [draft.provider, onDevice.phase]);
  const onDeviceModel = getOnDeviceModel(draft.onDeviceModel);
  const downloadOnDevice = () => {
    // The error, if any, is shown through the on-device state.
    void preloadOnDevice(onDeviceModel.id, draft.onDeviceRun).catch(() => undefined);
  };
  const deleteOnDevice = async () => {
    if (!window.confirm('Delete the downloaded model files from this browser? They will be downloaded again when needed.')) return;
    await clearOnDeviceCache().catch(() => undefined);
    setCacheMb(await onDeviceCacheSizeMb());
  };

  const origin = window.location.origin;
  const local = isLocalHost();
  const preset = getPreset(draft.openai.presetId);
  const presetKey = draftKeys.openai[preset.id] ?? '';

  /** Editing anything about the model makes earlier test answers stale. */
  const resetModelTests = () => {
    setModelTest(IDLE_TEST);
    setSearchTest(IDLE_TEST);
  };
  const set = (patch: Partial<Settings>) => {
    setDraft((d) => ({ ...d, ...patch }));
    resetModelTests();
  };
  const setKey = (patch: Partial<Keys>) => {
    setDraftKeys((k) => ({ ...k, ...patch }));
    resetModelTests();
  };

  /** What would be saved right now: trimmed, with pasted quotes and "Bearer " removed. */
  const cleaned = (): { settings: Settings; keys: Keys } => {
    const openaiKeys: Record<string, string> = {};
    for (const [id, value] of Object.entries(draftKeys.openai)) {
      const key = cleanKey(String(value ?? ''));
      if (key) openaiKeys[id] = key;
    }
    return {
      settings: {
        ...draft,
        currency: (draft.currency || 'EUR').toUpperCase().slice(0, 3),
        notionProxyUrl: draft.notionProxyUrl.trim(),
        openai: { ...draft.openai, baseUrl: draft.openai.baseUrl.trim(), model: draft.openai.model.trim() },
      },
      keys: { gemini: cleanKey(draftKeys.gemini), notion: cleanKey(draftKeys.notion), openai: openaiKeys, jina: cleanKey(draftKeys.jina) },
    };
  };

  const save = () => {
    const next = cleaned();
    onSave(next.settings, next.keys);
    onClose();
  };

  const changePreset = (id: string) => {
    const next = getPreset(id);
    setOpenaiModels([]);
    setListStatus({ loading: false, message: '', error: false });
    set({ openai: { presetId: next.id, baseUrl: next.baseUrl, model: '' } });
  };

  const loadGeminiModels = async () => {
    setListStatus({ loading: true, message: '', error: false });
    try {
      const models = await listGeminiModels(cleanKey(draftKeys.gemini));
      setGeminiModels(models);
      setListStatus(
        models.length
          ? { loading: false, message: `The key works: ${models.length} models available.`, error: false }
          : { loading: false, message: 'The key works, but no usable model was returned for it.', error: true },
      );
    } catch (e: any) {
      setListStatus({ loading: false, message: e?.message || 'Could not load the model list.', error: true });
    }
  };

  const loadOpenaiModels = async () => {
    setListStatus({ loading: true, message: '', error: false });
    try {
      const models = await listOpenAICompatibleModels({ baseUrl: draft.openai.baseUrl, apiKey: cleanKey(presetKey), label: presetName(preset) });
      setOpenaiModels(models);
      setListStatus(
        models.length
          ? { loading: false, message: `Connected: ${models.length} models listed. Pick one that accepts images, then test it below.`, error: false }
          : { loading: false, message: 'Connected, but the endpoint returned no models.', error: true },
      );
    } catch (e: any) {
      setListStatus({ loading: false, message: e?.message || 'Could not load the model list.', error: true });
    }
  };

  const runModelTest = async () => {
    setModelTest({ loading: true, result: null });
    const now = cleaned();
    setModelTest({ loading: false, result: await testModel(now.settings, now.keys) });
  };
  const runSearchTest = async () => {
    setSearchTest({ loading: true, result: null });
    const now = cleaned();
    setSearchTest({ loading: false, result: await testWebSearch(now.settings, now.keys) });
  };
  const runNotionTest = async () => {
    setNotionTest({ loading: true, result: null });
    const now = cleaned();
    setNotionTest({ loading: false, result: await testNotion(now.keys.notion, now.settings.notionProxyUrl) });
  };

  const geminiOptions = Array.from(new Set([draft.geminiModel, ...(geminiModels.length ? geminiModels : GEMINI_FALLBACK_MODELS)])).filter(Boolean);

  const proxyPresets = [
    { label: 'None: call Notion directly (default)', value: '' },
    { label: 'Your own Cloudflare Worker (set the URL below)', value: WORKER_PLACEHOLDER },
    ...(local ? [{ label: 'Built-in local proxy (npm run dev)', value: LOCAL_PROXY }] : []),
  ];
  const proxyPresetValue = proxyPresets.some((p) => p.value === draft.notionProxyUrl) ? draft.notionProxyUrl : 'custom';
  const setProxy = (value: string) => {
    setDraft((d) => ({ ...d, notionProxyUrl: value }));
    setNotionTest(IDLE_TEST);
  };

  const jinaKeyField = (
    <div className="mt-3">
      <label htmlFor="jina-key" className={labelClass}>Jina API key</label>
      <input
        id="jina-key"
        type="password"
        autoComplete="off"
        value={draftKeys.jina}
        onChange={(e) => setKey({ jina: e.target.value })}
        placeholder="jina_…"
        className={input}
      />
      <p className={hint}>A new key comes with free tokens, and every search takes a fixed amount from that balance. The test below runs one search.</p>
      <HelpLinks links={[
        { label: 'Get a key (jina.ai)', href: 'https://jina.ai/api-dashboard' },
        { label: 'Step-by-step guide', href: guideUrl('jina-search') },
      ]} />
    </div>
  );

  /** For the providers whose model cannot search by itself. */
  const webSearchBlock = (
    <div>
      <label htmlFor="web-search" className={labelClass}>Web search for documentation and prices</label>
      <select id="web-search" value={draft.webSearch} onChange={(e) => set({ webSearch: e.target.value as Settings['webSearch'] })} className={input}>
        <option value="jina">Jina Search (s.jina.ai)</option>
        <option value="none">None: description and tags only</option>
      </select>
      <p className={hint}>
        These models cannot search the web. With Jina Search, the app searches for the brand and model, then gives the titles, links and snippets to your model. The brand and model of each object are sent to jina.ai.
      </p>
      {draft.webSearch === 'jina' && jinaKeyField}
    </div>
  );

  const listMessage = listStatus.message && (
    <p className={`mt-2 text-xs ${listStatus.error ? 'text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400'}`}>{listStatus.message}</p>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="Settings">
      <div className="w-full sm:max-w-xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white dark:bg-slate-800 shadow-2xl animate-fade-in">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-3">
          <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100">Settings</h2>
          <button onClick={onClose} aria-label="Close" className="p-2 text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 transition-colors">
            <CloseIcon className="h-6 w-6" />
          </button>
        </div>

        <div className="space-y-6 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Everything here is saved in this browser only. Each key is sent only to its own service.{' '}
            <a href={guideUrl('setup-guide')} target="_blank" rel="noreferrer" className="text-blue-600 dark:text-blue-400 hover:underline">Setup guide ↗</a>
          </p>

          {/* ---------------- AI model ---------------- */}
          <div className={card}>
            <h3 className={cardTitle}>AI model</h3>

            <label htmlFor="ai-provider" className={labelClass}>Where photos are analysed</label>
            <select
              id="ai-provider"
              value={draft.provider}
              onChange={(e) => {
                setListStatus({ loading: false, message: '', error: false });
                set({ provider: e.target.value as ProviderId });
              }}
              className={input}
            >
              {PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
            <p className={hint}>{PROVIDERS.find((p) => p.id === draft.provider)?.blurb}</p>

            {draft.provider === 'gemini' && (
              <div className="mt-4 space-y-4">
                <div>
                  <label htmlFor="gemini-key" className={labelClass}>Gemini API key</label>
                  <input
                    id="gemini-key"
                    type="password"
                    autoComplete="off"
                    value={draftKeys.gemini}
                    onChange={(e) => setKey({ gemini: e.target.value })}
                    placeholder="Paste your key"
                    className={input}
                  />
                  <p className={hint}>
                    Sign in to Google AI Studio, create an API key and paste it here. Free-tier requests are limited per minute and per day; a “rate limit” error means wait, or switch model.
                  </p>
                  <HelpLinks links={[
                    { label: 'Get a key (Google AI Studio)', href: 'https://aistudio.google.com/apikey' },
                    { label: 'Step-by-step guide', href: guideUrl('google-gemini') },
                  ]} />
                </div>

                <div>
                  <label htmlFor="gemini-model" className={labelClass}>Model</label>
                  <div className="flex gap-2">
                    <select id="gemini-model" value={draft.geminiModel} onChange={(e) => set({ geminiModel: e.target.value })} className={input}>
                      {geminiOptions.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                    <button type="button" onClick={loadGeminiModels} disabled={listStatus.loading || !draftKeys.gemini.trim()} className={smallButton}>
                      {listStatus.loading ? 'Loading…' : 'Load list'}
                    </button>
                  </div>
                  <p className={hint}>
                    “Load list” asks Google which models your key can use right now, and checks the key. The names shown before that are a starting list and may be out of date.
                  </p>
                  {listMessage}
                </div>

                <div>
                  <label htmlFor="gemini-search" className={labelClass}>Web search for documentation and prices</label>
                  <select id="gemini-search" value={draft.geminiSearch} onChange={(e) => set({ geminiSearch: e.target.value as Settings['geminiSearch'] })} className={input}>
                    <option value="google">Google Search (through Gemini)</option>
                    <option value="jina">Jina Search (s.jina.ai)</option>
                    <option value="none">None: description and tags only</option>
                  </select>
                  {draft.geminiSearch === 'google' && (
                    <p className={hint}>
                      Gemini searches Google itself. On a <strong>free</strong> key, Google does not include search with Gemini 3 models, and gives no error: the model just answers from memory. When that happens the app asks a Gemini 2.5 Flash model to run the search instead, which the free tier does include (with a daily limit). On a key with billing enabled, your chosen model searches. The test below says which case you are in.
                    </p>
                  )}
                  {draft.geminiSearch === 'jina' && (
                    <p className={hint}>
                      The app searches with Jina for the brand and model, then gives the titles, links and snippets to Gemini. The brand and model of each object are sent to jina.ai.
                    </p>
                  )}
                  {draft.geminiSearch === 'jina' && jinaKeyField}
                </div>
                <HelpLinks links={[{ label: 'Gemini pricing and free tier (Google)', href: 'https://ai.google.dev/gemini-api/docs/pricing' }]} />
              </div>
            )}

            {draft.provider === 'openai-compatible' && (
              <div className="mt-4 space-y-4">
                <div>
                  <label htmlFor="openai-preset" className={labelClass}>Service</label>
                  <select id="openai-preset" value={preset.id} onChange={(e) => changePreset(e.target.value)} className={input}>
                    {OPENAI_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>{p.label}</option>
                    ))}
                  </select>
                  <p className={hint}>{preset.hint}</p>
                  {preset.local && (
                    <p className={hint}>
                      This page’s origin, to give to the local server: <code className={code}>{origin}</code>
                      {!local && ' . A phone cannot reach a server on your computer from this page: use a cloud service there.'}
                    </p>
                  )}
                  <HelpLinks links={[
                    ...(preset.keyUrl ? [{ label: `Get a key (${preset.keyUrl.replace(/^https:\/\//, '').split('/')[0]})`, href: preset.keyUrl }] : []),
                    ...(preset.docsUrl ? [{ label: 'Official instructions', href: preset.docsUrl }] : []),
                    ...(preset.guideAnchor ? [{ label: 'Step-by-step guide', href: guideUrl(preset.guideAnchor) }] : []),
                  ]} />
                </div>

                <div>
                  <label htmlFor="openai-base" className={labelClass}>Endpoint URL</label>
                  <input
                    id="openai-base"
                    type="text"
                    value={draft.openai.baseUrl}
                    onChange={(e) => set({ openai: { ...draft.openai, baseUrl: e.target.value } })}
                    placeholder="https://example.com/v1"
                    className={input}
                  />
                  <p className={hint}>The address that ends in <code className={code}>/v1</code>. The app adds <code className={code}>/chat/completions</code> and <code className={code}>/models</code> itself.</p>
                </div>

                {!preset.local && (
                  <div>
                    <label htmlFor="openai-key" className={labelClass}>API key</label>
                    <input
                      id="openai-key"
                      type="password"
                      autoComplete="off"
                      value={presetKey}
                      onChange={(e) => setKey({ openai: { ...draftKeys.openai, [preset.id]: e.target.value } })}
                      placeholder="Paste your key"
                      className={input}
                    />
                    <p className={hint}>Kept separately for each service, so switching service does not lose a key.</p>
                  </div>
                )}

                <div>
                  <label htmlFor="openai-model" className={labelClass}>Model (must accept images)</label>
                  <div className="flex gap-2">
                    <input
                      id="openai-model"
                      type="text"
                      list="openai-model-list"
                      value={draft.openai.model}
                      onChange={(e) => set({ openai: { ...draft.openai, model: e.target.value } })}
                      placeholder="Model name"
                      className={input}
                    />
                    <datalist id="openai-model-list">
                      {openaiModels.map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                    <button type="button" onClick={loadOpenaiModels} disabled={listStatus.loading || !draft.openai.baseUrl.trim()} className={smallButton}>
                      {listStatus.loading ? 'Loading…' : 'Load list'}
                    </button>
                  </div>
                  <p className={hint}>
                    “Load list” also tests the connection and the key. The list does not say which models accept images: check the service’s documentation for its vision models, then use the test below.
                  </p>
                  {listMessage}
                </div>

                {webSearchBlock}
              </div>
            )}

            {draft.provider === 'on-device' && (
              <div className="mt-4 space-y-4">
                <div>
                  <label htmlFor="ondevice-model" className={labelClass}>Model</label>
                  <select id="ondevice-model" value={onDeviceModel.id} onChange={(e) => set({ onDeviceModel: e.target.value })} className={input}>
                    {ON_DEVICE_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>{m.label}</option>
                    ))}
                  </select>
                  <p className={hint}>{onDeviceModel.note}</p>
                  <HelpLinks links={[
                    { label: 'Model card (Hugging Face)', href: `https://huggingface.co/${onDeviceModel.repo}` },
                    { label: 'Step-by-step guide', href: guideUrl('on-this-device') },
                  ]} />
                </div>

                <div>
                  <label htmlFor="ondevice-run" className={labelClass}>Run on</label>
                  <select id="ondevice-run" value={draft.onDeviceRun} onChange={(e) => set({ onDeviceRun: e.target.value as Settings['onDeviceRun'] })} className={input}>
                    <option value="auto">Automatic: find what works on this device</option>
                    <option value="gpu">The graphics chip (WebGPU) only</option>
                    <option value="cpu">The processor only (slow, most compatible)</option>
                  </select>
                  <p className={hint}>
                    A phone’s graphics chip does not always survive a model. On Automatic, when a way of running crashes the app reloads the model another way (graphics chip, then graphics chip for text only, then processor) and remembers what worked.
                    {onDevice.mode && ` Loaded now on ${RUN_MODE_LABELS[onDevice.mode]}.`}{' '}
                    <button type="button" className="underline" onClick={() => resetRunModes()}>Forget what crashed</button>
                  </p>
                </div>

                <ul className="list-disc pl-5 space-y-1 text-xs text-slate-500 dark:text-slate-400">
                  <li>
                    {hasWebGpu()
                      ? 'This browser has WebGPU: the model will try to run on the graphics chip.'
                      : 'This browser has no WebGPU: the model will run on the processor, which is much slower. Chrome on a recent Android phone or computer has WebGPU.'}
                  </li>
                  <li>The first use downloads about {onDeviceModel.sizeMb} MB from Hugging Face. Use Wi-Fi. The files stay in this browser’s storage{cacheMb > 0 ? ` (${cacheMb} MB stored now)` : ''}.</li>
                  <li>Up to two photos per item are read. Keep the label close and sharp.</li>
                  <li>This is an experiment: it has not been confirmed on phones. The test below tells you whether your device can run it.</li>
                </ul>

                <div className="space-y-2">
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={downloadOnDevice} disabled={onDevice.phase === 'downloading' || onDevice.phase === 'loading' || onDevice.phase === 'working'} className={smallButton}>
                      {onDevice.phase === 'ready' && onDevice.modelId === onDeviceModel.id ? 'Model loaded' : 'Download and load the model'}
                    </button>
                    <button type="button" onClick={deleteOnDevice} disabled={onDevice.phase === 'downloading' || onDevice.phase === 'loading' || onDevice.phase === 'working'} className={smallButton}>
                      Delete downloaded models
                    </button>
                  </div>
                  {(onDevice.phase === 'downloading' || onDevice.phase === 'loading') && (
                    <div>
                      <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                        <div className="h-full bg-blue-600 transition-all" style={{ width: `${Math.round(onDevice.progress * 100)}%` }} />
                      </div>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        {onDevice.phase === 'downloading' ? `Downloading… ${Math.round(onDevice.progress * 100)}%` : 'Loading the model into memory…'}
                      </p>
                    </div>
                  )}
                  {onDevice.phase === 'error' && <p className="text-xs text-red-600 dark:text-red-400">{onDevice.message}</p>}
                </div>

                {webSearchBlock}
              </div>
            )}

            <div className={`mt-4 space-y-3 ${divider}`}>
              <TestButton label="Test the model with a photo" busyLabel="Sending a test photo…" state={modelTest} onRun={runModelTest} />
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {draft.provider === 'on-device'
                  ? 'Downloads the model if needed, then reads one small generated picture of a label. This is the test of whether your device can run it; the first run can take a few minutes.'
                  : 'Sends one small generated picture of a label and checks that the model reads it. This is the only way to know a model accepts images.'}
              </p>
              <TestButton label="Test the web search" busyLabel="Searching…" state={searchTest} onRun={runSearchTest} />
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {draft.provider === 'gemini'
                  ? draft.geminiSearch === 'jina'
                    ? 'Runs one Jina search for “Arduino Uno R3” from this browser.'
                    : 'Looks up “Arduino Uno R3” and reports whether Google Search really answered, and through which model. Uses a few requests from your quota.'
                  : 'Runs one Jina search for “Arduino Uno R3” from this browser.'}
              </p>
            </div>

            <label className={`mt-4 flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300 ${divider}`}>
              <input type="checkbox" checked={draft.autoResearch} onChange={(e) => setDraft((d) => ({ ...d, autoResearch: e.target.checked }))} className="mt-1" />
              <span>
                Research straight away when the brand and model were read on the object
                <span className="block text-xs text-slate-500 dark:text-slate-400">Other items wait for you to check them first.</span>
              </span>
            </label>
          </div>

          {/* ---------------- Records and photos ---------------- */}
          <div className={card}>
            <h3 className={cardTitle}>Records and photos</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="language">Written in</label>
                <select id="language" className={input} value={draft.language} onChange={(e) => setDraft((d) => ({ ...d, language: e.target.value as Settings['language'] }))}>
                  <option value="en">English</option>
                  <option value="fr">Français</option>
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="currency">Price currency</label>
                <input id="currency" className={`${input} uppercase`} maxLength={3} value={draft.currency} onChange={(e) => setDraft((d) => ({ ...d, currency: e.target.value.toUpperCase() }))} />
              </div>
              <div>
                <label className={labelClass} htmlFor="analysis-size">Sent to the AI (px)</label>
                <input id="analysis-size" type="number" min={512} max={2048} step={64} className={input} value={draft.analysisMaxSide} onChange={(e) => setDraft((d) => ({ ...d, analysisMaxSide: Number(e.target.value) }))} />
              </div>
              <div>
                <label className={labelClass} htmlFor="thumb-size">Kept and sent to Notion (px)</label>
                <input id="thumb-size" type="number" min={96} max={640} step={16} className={input} value={draft.thumbMaxSide} onChange={(e) => setDraft((d) => ({ ...d, thumbMaxSide: Number(e.target.value) }))} />
              </div>
            </div>
            <p className={hint}>
              Photo sizes are the longest side, and apply to photos added from now on. Small labels need the larger size to stay readable; the copy kept in the inventory only has to be recognisable.
            </p>
          </div>

          {/* ---------------- Background ---------------- */}
          <div className={card}>
            <h3 className={cardTitle}>Background analysis</h3>
            <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                className="mt-1"
                checked={notify === 'on'}
                disabled={notify === 'unsupported' || notify === 'blocked'}
                onChange={async (e) => setNotify(await setNotifications(e.target.checked))}
              />
              <span>
                Notify me when a batch finishes or pauses in the background
                <span className="block text-xs text-slate-500 dark:text-slate-400">
                  {notify === 'blocked'
                    ? 'Notifications are blocked for this site. Allow them in the browser’s site settings, then come back here.'
                    : notify === 'unsupported'
                      ? 'This browser does not support notifications for web apps.'
                      : 'Only shown when the app is not on screen.'}
                </span>
              </span>
            </label>
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
              Photos are saved before any analysis starts. A batch keeps going for a while after you switch away; if the browser stops it, the remaining items continue by themselves the next time you open the app.
            </p>
          </div>

          {/* ---------------- Notion ---------------- */}
          <div className={card}>
            <h3 className={cardTitle}>Notion</h3>
            <ol className="mb-4 list-decimal pl-5 space-y-1 text-xs text-slate-600 dark:text-slate-300">
              <li>In Notion, create a new page and choose <strong>Table</strong>. Leave it empty: the app adds its columns.</li>
              <li>In Notion’s Developer portal, create a <strong>New connection</strong> with the authentication method <strong>API token</strong> (workspace owners only).</li>
              <li>In its <strong>Configuration</strong> tab, allow reading, updating and inserting content, and copy the API token.</li>
              <li>Open your table, then <strong>•••</strong> &gt; <strong>Connections</strong> &gt; <strong>Add connection</strong>, and pick your connection. Without this the token works but sees no table.</li>
              <li>Paste the token here and press the test button.</li>
            </ol>

            <label htmlFor="notion-key" className={labelClass}>Notion API token</label>
            <input
              id="notion-key"
              type="password"
              autoComplete="off"
              value={draftKeys.notion}
              onChange={(e) => {
                setDraftKeys((k) => ({ ...k, notion: e.target.value }));
                setNotionTest(IDLE_TEST);
              }}
              placeholder="ntn_… (older tokens start with secret_)"
              className={input}
            />
            <p className={hint}>
              Sent only to Notion, straight from this browser{draft.notionProxyUrl.trim() ? ' through the proxy set below' : ''}. No proxy is needed.
            </p>
            <HelpLinks links={[
              { label: 'Developer portal (Notion)', href: 'https://app.notion.com/developers/connections' },
              { label: 'Notion’s own instructions', href: 'https://developers.notion.com/guides/connections-and-tokens/internal-connections' },
              { label: 'Step-by-step guide', href: guideUrl('notion') },
            ]} />

            <div className={`mt-4 ${divider}`}>
              <TestButton label="Test the Notion connection" busyLabel="Testing the connection…" state={notionTest} onRun={runNotionTest} />
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                Checks three things in order and says which one fails: Notion can be reached, it accepts the token, and the connection can see at least one table. It reads only; nothing is written to Notion.
              </p>
            </div>

            <details className={`mt-4 ${divider}`} open={Boolean(draft.notionProxyUrl.trim())}>
              <summary className="cursor-pointer text-sm font-medium text-slate-700 dark:text-slate-300">Optional: use a proxy</summary>
              <p className={hint}>
                Leave this empty unless the test above cannot reach Notion (a network that blocks it, for example). A proxy relays the calls, so your Notion token passes through it: only use one you run yourself. The repository includes a small private one, <code className={code}>proxy/cloudflare-worker.js</code>, for your own free Cloudflare account.
              </p>

              <label htmlFor="proxy-preset" className={`${labelClass} mt-3`}>Proxy service</label>
              <select
                id="proxy-preset"
                value={proxyPresetValue}
                onChange={(e) => {
                  if (e.target.value !== 'custom') setProxy(e.target.value);
                }}
                className={`${input} mb-3`}
              >
                {proxyPresets.map((p) => (
                  <option key={p.value} value={p.value}>{p.label}</option>
                ))}
                <option value="custom">Custom URL…</option>
              </select>

              <label htmlFor="proxy-url" className={labelClass}>Proxy URL</label>
              <input id="proxy-url" type="text" value={draft.notionProxyUrl} onChange={(e) => setProxy(e.target.value)} placeholder="No proxy: call Notion directly" className={input} />
              <ul className="mt-2 list-disc pl-5 space-y-1 text-xs text-slate-500 dark:text-slate-400">
                <li>The URL is the Worker’s address followed by <code className={code}>/?</code>, for example <code className={code}>{WORKER_PLACEHOLDER}</code></li>
                <li>In the Worker, <code className={code}>ALLOWED_ORIGINS</code> must contain exactly this page’s origin: <code className={code}>{origin}</code></li>
                {local && <li>Running locally, the built-in proxy <code className={code}>{LOCAL_PROXY}</code> needs no setup.</li>}
              </ul>
              <HelpLinks links={[
                { label: 'Set up your own proxy (guide)', href: guideUrl('optional-proxy') },
                { label: 'The Worker’s code', href: 'https://github.com/b2renger/AInventory/blob/main/proxy/cloudflare-worker.js' },
              ]} />
            </details>
          </div>
        </div>

        <p className="px-4 text-center text-xs text-slate-500 dark:text-slate-400">AInventory {versionDetails()}</p>

        <div className="sticky bottom-0 mt-4 flex justify-end gap-3 border-t border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 py-3">
          <button onClick={onClose} className="px-4 py-2 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg transition-colors">
            Cancel
          </button>
          <button onClick={save} className="px-4 py-2 text-sm font-medium text-white dark:text-slate-900 bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm transition-colors">
            Save settings
          </button>
        </div>
      </div>
    </div>
  );
};
