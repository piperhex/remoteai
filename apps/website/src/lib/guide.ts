import type { GuideChapterId, GuideImage } from '@remoteai/i18n/website-content/guide';
import type { Language } from '@remoteai/i18n/website-content/types';
import { chapters } from './tour';

const stepImages: Record<GuideChapterId, GuideImage[][]> = {
  install: [['engines'], ['installation']],
  accounts: [['account-full'], ['signin', 'switcher']],
  providers: [['provider-menu'], ['provider']],
  projects: [['project-menu'], ['new-project']],
  send: [['model-picker', 'permissions'], ['compose']],
  activity: [['approval'], ['execution']],
  review: [['edited'], ['diff']],
  connect: [['cloud-menu', 'cloud'], ['remote-bar']],
  mobile: [['mobile-folders', 'mobile-chat'], ['phone-settings', 'health']],
  checks: [['accept'], ['confirm', 'passed']],
  feedback: [['changes', 'feedback'], ['recovery']],
  history: [['threads', 'search'], ['attach']],
  usage: [['pinned'], ['usage'], ['downloads']],
  tools: [['plan'], ['plugins']],
  troubleshooting: [['settings'], [], [], []],
};

export const guideGroups: GuideChapterId[][] = [
  ['install', 'accounts', 'providers'],
  ['projects', 'send', 'activity', 'review'],
  ['connect', 'mobile', 'checks', 'feedback'],
  ['history', 'usage', 'tools', 'troubleshooting'],
];

export const guideChapters = guideGroups.flatMap((group, section) =>
  group.map(id => ({ id, section, path: `guide/${id}/`, images: stepImages[id] })),
).map((chapter, index) => ({ ...chapter, index, number: String(index + 1).padStart(2, '0') }));

export type GuideChapter = typeof guideChapters[number];

export function guideChapter(path: string) {
  return guideChapters.find(chapter => chapter.path === path);
}

export const guidePhoto = (image: GuideImage) => `guide-${image}` as const;

const demoSections: Partial<Record<GuideChapterId, number>> = { install: 0, activity: 1, review: 2, mobile: 3 };

export function chapterDemo(language: Language, id: GuideChapterId) {
  const index = demoSections[id];
  return index === undefined ? undefined : chapters(language)[index];
}

const featureChapters: Partial<Record<string, GuideChapterId>> = {
  'codex-gui': 'projects',
  'remote-workspace': 'connect',
  conversations: 'history',
  accounts: 'accounts',
  providers: 'providers',
  'token-usage': 'usage',
  skills: 'tools',
  'task-review': 'checks',
  discover: 'usage',
};

export function guidePathForFeature(slug: string) {
  const id = featureChapters[slug];
  return id ? `guide/${id}/` : 'guide/';
}
