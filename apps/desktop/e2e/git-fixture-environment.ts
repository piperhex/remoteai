/** The same in-memory host serves Playwright pages and the isolated React Native WebView app. */
export const FETCHED_TIP = 'b8a4c118'.padEnd(40, 'b');
export interface GitFixtureFlags { has: (name: string) => boolean }
export function gitFixtureFlags(): GitFixtureFlags {
  return typeof location === 'undefined' ? new Set<string>() : new URLSearchParams(location.search);
}
export function recordGitFixture(key: string, value: unknown) {
  if (typeof document !== 'undefined' && document.body?.dataset) document.body.dataset[key] = JSON.stringify(value);
}
