import { applications, localeForLanguage } from '@remoteai/i18n';
import { expect, it } from 'vitest';
import { copyNoteCode, editorMessage, editorSettings } from '../../../../../shared/notes/document';
import { notePreferences } from '../../../../../shared/notes/preferences';

it('keeps editor bookmarks numeric and scoped to a single request', () => {
  const request = 9;
  const selection = { start: 0, end: 4, backwards: true };
  const position = { mode: 'sv', ratio: .25, preview: .5, selection, visible: true };
  const message = { type: 'bookmark', request, position };
  const noisy = { ...position, markdown: 'ignored', selection: { ...selection, text: 'ignored' } };
  expect(editorMessage({ ...message, position: noisy, markdown: 'ignored' })).toEqual(message);
  expect(editorMessage({ ...message, composing: true })).toEqual({ type: 'bookmark', request, composing: true });
  for (const invalid of [null, undefined, -1, 2.1, NaN, Infinity, '0', 2 ** 54]) {
    expect(editorMessage({ ...message, request: invalid })).toBeUndefined();
  }
  for (const invalid of [
    { mode: 'html' }, { ratio: -1 }, { ratio: NaN }, { ratio: 2 }, { preview: Infinity }, { preview: '0.1' },
    { selection: null }, { selection: { ...selection, start: 5 } }, { selection: { ...selection, end: 1.4 } },
    { selection: { ...selection, backwards: 1 } }, { selection: { ...selection, end: 2 ** 55 } },
  ]) {
    expect(editorMessage({ ...message, position: { ...position, ...invalid } })).toBeUndefined();
  }
});

it('only accepts text for a code copy and confirms the actual clipboard result', async () => {
  const text = 'const name = "<城市>";\n\t// 河畔书店';
  const message = { type: 'copyCode', text };
  expect(editorMessage({ ...message, markdown: 'ignored' })).toEqual(message);
  for (const invalid of [undefined, 1, false, [], {}, '']) {
    expect(editorMessage({ ...message, text: invalid })).toBeUndefined();
  }
  const received: string[] = [];
  expect(await copyNoteCode(async value => { received.push(value); }, text)).toBe(true);
  expect(received).toEqual([text]);
  expect(await copyNoteCode(async () => false, text)).toBe(false);
  expect(await copyNoteCode(async () => { throw new Error('denied'); }, text)).toBe(false);
});

it('keeps writing preferences on the device and rejects malformed settings from the editor and storage', () => {
  const saved = new Map<string, string>();
  const preferences = notePreferences({
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key),
  });
  const defaults = { focus: false, typewriter: false };
  expect(preferences.writing()).toEqual(defaults);
  for (const writing of [{ focus: true, typewriter: false }, { focus: false, typewriter: true }]) {
    expect(editorMessage({ type: 'writing', writing, markdown: 'ignored' })).toEqual({ type: 'writing', writing });
    preferences.saveWriting(writing);
    expect(preferences.writing()).toEqual(writing);
  }
  const key = 'remoteai:notes:writing';
  expect([...saved.keys()]).toEqual([key]);
  for (const writing of [null, [], true, { focus: false }, { ...defaults, typewriter: 1 }, { ...defaults, text: '' }]) {
    expect(editorMessage({ type: 'writing', writing })).toBeUndefined();
    saved.set(key, JSON.stringify(writing));
    expect(preferences.writing()).toEqual(defaults);
  }
  saved.set(key, '{');
  expect(preferences.writing()).toEqual(defaults);
});

it('resolves all reading labels offline for every released editor locale', () => {
  const languages = new Set([...applications.desktop, ...applications.web, ...applications.native]);
  for (const language of languages) {
    const { locale, readingLabels } = editorSettings(language, false, 14);
    expect(locale).toBe(localeForLanguage(language).replace('-', '_'));
    for (const label of Object.values(readingLabels)) {
      expect(label.trim()).not.toBe('');
      expect(label).not.toMatch(/^client\./);
    }
    expect(readingLabels.minutes).toContain('{minutes}');
  }
});
