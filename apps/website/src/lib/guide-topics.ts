import { featureContent, features } from '@remoteai/i18n/website-content/features';
import { clientGuide } from '@remoteai/i18n/website-content/guide';
import type { Language } from '@remoteai/i18n/website-content/types';

export function additionalGuides(language: Language) {
  const { topics } = clientGuide(language);
  const labels = new Map([
    ['computer-use', topics.computer],
    ['themes', topics.appearance],
    ['two-factor', topics.verification],
    ['floating-usage', topics.widget],
  ]);
  return features.flatMap(feature => {
    const title = labels.get(feature.slug);
    if (!title) return [];
    const content = featureContent(feature, language);
    const keywords = [content.title, content.summary, ...content.steps];
    return [{ title, keywords, path: `features/${feature.slug}/#getting-started` }];
  });
}
