import { tour } from '@remoteai/i18n/website-content/tour';
import type { Language } from '@remoteai/i18n/website-content/types';
import { asset, pagePath, SITE_URL } from './site';

export const tourDuration = 40;
export const tourDate = '2027-01-01T00:50:00Z';
export const poster = asset('tour-poster.webp');
export const movie = asset('remote-ai-tour.mp4');
export const webm = asset('remote-ai-tour.webm');
const timings = [[0, 4], [8, 12], [17, 22], [28, 32]];
const endCard = 38;

export function timecode(seconds: number) {
  const pad = (number: number) => String(number).padStart(2, '0');
  return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
}

export function chapters(language: Language) {
  const url = new URL(pagePath(language, 'demo/'), SITE_URL).href;
  return tour(language).chapters.map((chapter, index) => ({
    ...chapter,
    start: timings[index][0],
    split: timings[index][1],
    end: timings[index + 1]?.[0] ?? endCard,
    url: `${url}?t=${timings[index][0]}`,
  }));
}

export function captions(language: Language) {
  // Chromium can display both cues if a seek lands exactly on their shared timestamp.
  // All cuts are on whole seconds. Leave the preceding frame free at 25 fps.
  const cue = (from: number, to: number, text: string) =>
    `00:${timecode(from)}.000 --> 00:${timecode(to - 1)}.960\n${text}\n\n`;
  return 'WEBVTT\n\n' + chapters(language).map(({ start, split, end, first, second }) =>
    cue(start, split, first) + cue(split, end, second),
  ).join('');
}
