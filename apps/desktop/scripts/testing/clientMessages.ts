import type { Message, Messages } from '@remoteai/i18n';
import { resources } from '@remoteai/i18n/client';
import { expect } from 'vitest';

export const english: Messages = resources.en;
export const russian: Messages = resources.ru;
const chinese: Messages = resources.zh;

export function messageVariants(message: Message): string[] {
  return typeof message === 'string' ? [message] : Object.values(message).filter(value => value !== undefined);
}

export function sourceTemplate(key: string) {
  const original = chinese[key];
  return typeof original === 'string' ? original : original.other;
}

export function expectEnglishAndRussian(key: string) {
  for (const dictionary of [english, russian]) {
    expect(dictionary[key], key).toBeTruthy();
    for (const text of messageVariants(dictionary[key])) {
      expect(text, key).toBeTruthy();
      expect(text, key).not.toMatch(/[\u4e00-\u9fff]/);
    }
  }
}
