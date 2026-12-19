import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { adb, apiUrl, openFixtureChat, output, prepare, serverState, waitFor, waitText, tap, screenshot, hasText }
  from './android-chat-driver.mjs';

async function swipe(from, to, y) {
  await adb('shell', 'input', 'swipe', String(from), String(y), String(to), String(y), '350');
}
const report = { startedAt: new Date().toISOString(), passed: false };
try {
  report.device = await prepare();
  await openFixtureChat();
  const size = (await adb('shell', 'wm', 'size')).match(/(\d+)x(\d+)/);
  const width = Number(size[1]);
  const y = Math.round(Number(size[2]) * 0.4);
  const edge = Math.round(width * 0.08);
  const right = Math.round(width * 0.75);
  const response = await fetch(`${apiUrl}/test/sidebar`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'history-pages' }) });
  assert.equal(response.ok, true);
  console.log('Checking edge swipe and opening a conversation from the drawer');
  await swipe(edge, right, y);
  await waitText('搜索聊天');
  await screenshot('drawer-edge-open');
  await tap('移动端聊天体验');
  await waitText('历史消息 35');
  const { operations, synchronization } = await serverState();
  assert.ok(operations.some(entry => entry.operation === 'syncHistory' && entry.threadId === 'demo-chat' && entry.window),
    'Opening the conversation requests a history window');
  assert.ok(synchronization.some(({ text }) => {
    const { threadId, page } = JSON.parse(text);
    return threadId === 'demo-chat' && page?.hasMore === true && page.start?.itemId;
  }), 'The host returned a cursor for older messages');
  await screenshot('drawer-history-loaded');
  await adb('shell', 'input', 'swipe', String(edge), String(y), String(edge), String(y + 300), '350');
  assert.equal(await hasText('搜索聊天'), false, 'vertical scroll does not open the drawer');
  await swipe(Math.round(width * 0.4), right, y);
  await waitText('搜索聊天');
  await swipe(right, edge, y);
  await waitFor(async () => !(await hasText('搜索聊天')), 'left swipe closes drawer');
  await tap('打开聊天列表');
  await waitText('搜索聊天');
  await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  await waitFor(async () => !(await hasText('搜索聊天')), 'Back closes only drawer');
  await waitText('移动端聊天体验');
  await tap('打开聊天列表');
  await waitText('搜索聊天');
  await adb('shell', 'input', 'tap', String(width - 20), String(y));
  await waitFor(async () => !(await hasText('搜索聊天')), 'backdrop closes drawer');
  await screenshot('drawer-closed-history-preserved');
  report.passed = true;
  console.log('PASS: paged history, edge and conversation swipes, vertical scroll, left swipe, Back, backdrop');
} catch (error) {
  report.error = String(error);
  await screenshot('drawer-regression-failed');
  throw error;
} finally {
  await writeFile(path.join(output, 'drawer-report.json'), JSON.stringify(report, null, 2));
}
