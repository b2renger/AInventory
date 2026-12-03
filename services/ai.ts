import { Identity, ResearchOutcome, identifyItem, researchItem } from './gemini';
import { Identification } from './json';
import { Endpoint, identifyWithOpenAICompatible, researchWithOpenAICompatible } from './openaiCompatible';
import { identifyOnDevice, researchOnDevice } from './onDevice';
import { Keys, Settings, getPreset, presetName } from './settings';

/**
 * The two AI steps, whichever provider is selected.
 * The rest of the app calls these and never a provider directly.
 */

function endpointFor(settings: Settings, keys: Keys): Endpoint {
  const preset = getPreset(settings.openai.presetId);
  return {
    baseUrl: settings.openai.baseUrl,
    apiKey: keys.openai[preset.id] ?? '',
    model: settings.openai.model,
    label: presetName(preset),
  };
}

export async function identify(
  input: { photos: string[]; hint: string },
  settings: Settings,
  keys: Keys,
): Promise<{ identification: Identification; modelUsed?: string }> {
  if (settings.provider === 'on-device') return identifyOnDevice(input, settings);
  if (settings.provider === 'openai-compatible') {
    return identifyWithOpenAICompatible(input, settings, endpointFor(settings, keys));
  }
  return identifyItem(input, settings, keys.gemini);
}

export async function research(identity: Identity, settings: Settings, keys: Keys): Promise<ResearchOutcome> {
  if (settings.provider === 'on-device') return researchOnDevice(identity, settings, keys.jina);
  if (settings.provider === 'openai-compatible') {
    return researchWithOpenAICompatible(identity, settings, endpointFor(settings, keys), keys.jina);
  }
  return researchItem(identity, settings, keys.gemini, keys.jina);
}
