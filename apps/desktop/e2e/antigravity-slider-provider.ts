import { sample, sampleProvider } from '../../../shared/accounts/testing/antigravityAccount';

export function sliderProvider() {
  const provider = sampleProvider(sample);
  const models = [...provider.models, 'gemini-4-hydrogen', 'gemini-4-hydrogen-sonar',
    'gemini-4-hydrogen-tiered', 'gemini-2.5-flash', 'gemini-3.8-flash-tiered', 'gemini-3.1-flash-image'];
  const modelReasoningEfforts = { ...provider.modelReasoningEfforts,
    'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
    'gemini-4-hydrogen-sonar': ['medium', 'high', 'xhigh'],
    'gemini-4-hydrogen-tiered': ['high', 'xhigh'] };
  return { ...provider, models, modelReasoningEfforts };
}
