import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../src-tauri/src/provider_browser/extensions/popup_context.js',
  import.meta.url), 'utf8');

function popup(windowId, hostname = 'owner') {
  const calls = [];
  const query = (filter, callback) => {
    calls.push({ ...filter });
    if (callback) { callback([]); return; }
    return Promise.resolve([]);
  };
  const window = { location: { hostname, protocol: 'chrome-extension:' }, chrome: { tabs: { query } } };
  window.top = window;
  runInNewContext(`(${source})('owner',${JSON.stringify(windowId)})`,
    { window, ...window, queueMicrotask });
  return { calls, tabs: window.chrome.tabs };
}

test('popup current-tab queries keep filters and callbacks on the originating Chromium window', async () => {
  const { calls, tabs } = popup(45);
  await tabs.query({ active: true, currentWindow: true, highlighted: true });
  await new Promise(resolve => tabs.query({ lastFocusedWindow: true }, resolve));
  await tabs.query({ active: true });
  await tabs.query({ windowId: -2 });
  await tabs.query({ active: true, windowId: 89 });
  await tabs.query({});
  assert.deepEqual(calls, [
    { active: true, highlighted: true, windowId: 45 }, { windowId: 45 },
    { active: true, windowId: 45 }, { windowId: 45 }, { active: true, windowId: 89 }, {},
  ]);
});

test('internal pages have no website tab and unrelated origins keep the engine API', async () => {
  const { calls, tabs } = popup(null);
  assert.equal((await tabs.query({ active: true, currentWindow: true })).length, 0);
  const result = await new Promise(resolve => tabs.query({ lastFocusedWindow: true }, resolve));
  assert.equal(result.length, 0);
  assert.equal(calls.length, 0);
  const other = popup(45, 'other');
  await other.tabs.query({ active: true, currentWindow: true });
  assert.deepEqual(other.calls, [{ active: true, currentWindow: true }]);
});
