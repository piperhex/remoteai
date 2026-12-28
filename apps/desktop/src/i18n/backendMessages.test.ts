import { afterEach, describe, expect, it } from 'vitest';
import { resources } from '@remoteai/i18n/client';
import { remoteErrorText, formatRemoteError } from '../../../../shared/localization/errors';
import { setInterfaceLanguage } from '../../../../shared/localization/interfaceLanguage';
import templateKeys from '@remoteai/i18n/error-templates';
import { messageVariants, sourceTemplate } from '../../scripts/testing/clientMessages';

const languages = ['en', 'ru'] as const;
const chinese = /[\u4e00-\u9fff]/;
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();

describe('formatRemoteError', () => {
  afterEach(() => setInterfaceLanguage('zh'));

  it('uses the shared dictionaries and the interface language', () => {
    expect(formatRemoteError('zh', '取消')).toBe('取消');
    expect(formatRemoteError('en', '取消')).toBe('Cancel');
    expect(formatRemoteError('ru', '取消')).toBe('Отмена');
    expect(formatRemoteError('ru', '未匹配的后端内容')).toBe('未匹配的后端内容');
    expect(formatRemoteError('en', undefined)).toBe('undefined');
    setInterfaceLanguage('ru');
    expect(remoteErrorText('取消')).toBe('Отмена');
    expect(remoteErrorText('取消', 'en')).toBe('Cancel');
    setInterfaceLanguage('zh');
    expect(remoteErrorText('取消')).toBe('取消');
  });

  it('keeps English and Russian keys in sync and preserves shared message placeholders', () => {
    expect(Object.keys(resources.ru).sort()).toEqual(Object.keys(resources.en).sort());
    for (const language of languages) {
      for (const [source, value] of Object.entries(resources[language])) {
        const label = `${language}: ${source}`;
        const original = sourceTemplate(source);
        for (const text of messageVariants(value)) {
          expect(placeholders(text), label).toEqual(placeholders(original));
          if (language === 'ru' || text !== original) expect(text, label).not.toMatch(chinese);
        }
      }
    }
  });

  it('matches every shared template against a message of its own shape', () => {
    for (const language of languages) {
      for (const source of templateKeys) {
        const original = sourceTemplate(source);
        const names = placeholders(original);
        if (!names.length || !chinese.test(original.replace(/\{\w+\}/g, ''))) continue;
        const sample = original.replace(/\{(\w+)\}/g, (_, name: string) => `X${names.indexOf(name)}`);
        const result = formatRemoteError(language, sample);
        expect(typeof result, source).toBe('string');
        expect(result, `${language}: ${source}`).not.toBe(sample);
      }
    }
  });
});
