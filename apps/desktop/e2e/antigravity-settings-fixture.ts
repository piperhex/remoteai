import { sample } from '../../../shared/accounts/testing/antigravityAccount';
import { imageSettingsFixture } from '../../../shared/remote-chat/testing/imageSettingsFixture';
import type { Provider } from '../src/types';
import { sliderProvider } from './antigravity-slider-provider';
import { poolProviders, poolSettings } from './concurrent-accounts-fixture';

const catalog = sliderProvider();
const outputs = ['gemini-3.1-flash-image', 'gemini-nano-banana-3'];
const fallbackModels = [...catalog.models.filter(model => !outputs.includes(model)),
  'gemini-2.5-pro', 'gemini-3.6-flash', 'gemini-3.6-pro', 'claude-haiku-4-5', 'claude-sonnet-4-6'];
export const managedBackup: Provider = {
  ...poolProviders[0], id: sample.id, name: catalog.name, model: catalog.model,
  models: [...fallbackModels, ...outputs], fallbackModels, imageInputModels: fallbackModels,
  apiFormat: 'geminiGenerateContent', hasApiKey: false,
};
export const managedSettings = { ...poolSettings, fallbackProviderId: sample.id, fallbackModel: null };

export function managedImages() {
  const store = imageSettingsFixture(1);
  return { ...store, read: async () => {
    const settings = await store.read();
    return { ...settings, providers: [{ id: sample.id, name: catalog.name, models: outputs,
      imageInputModels: fallbackModels }, ...settings.providers ?? []] };
  } };
}
