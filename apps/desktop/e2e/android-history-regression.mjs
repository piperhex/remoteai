import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { adb, apiUrl, openFixtureChat, output, prepare, serverState, waitFor, waitText, tap, screenshot, hasText, nodes }
  from './android-chat-driver.mjs';

async function action(route, data) {
  const result = await fetch(`${apiUrl}/test/${route}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  assert.equal(result.ok, true);
}

async function swipeToOlderMessages() {
  const scroll = (await nodes()).find((node) => node.scrollable === 'true');
  assert.ok(scroll, 'Chat list is scrollable');
  const [left, top, right, bottom] = scroll.rect;
  const x = String(Math.round((left + right) / 2));
  await adb('shell', 'input', 'swipe', x, String(top + 80), x, String(bottom - 80), '350');
}

async function jumpToLiveReply() {
  // Android can show the jump button before the fling stops. Wait for the visible rows to settle.
  let previous;
  await waitFor(async () => {
    const screen = await nodes();
    const anchor = screen.find(node => node.text?.startsWith('历史消息') && node.rect[3] > node.rect[1]);
    const stable = anchor && anchor.text === previous?.text && anchor.bounds === previous.bounds;
    previous = anchor;
    return stable && screen.some(node => node['content-desc'] === '回到底部' && node.enabled === 'true');
  }, 'reading position settled above the live reply');
  await tap('回到底部');
  await waitFor(async () => !(await hasText('回到底部')), 'jump restored automatic scrolling');
  await waitText('正在生成回复 ·');
}

async function olderPage(expected, first) {
  console.log(`Checking the next ${expected} older messages`);
  const before = (await serverState()).synchronization.length;
  const loaded = async () => (await serverState()).synchronization.slice(before).some((entry) => entry.changedItems > 0);
  for (let index = 0; index < 6 && !(await loaded()); index++) await swipeToOlderMessages();
  await waitText('加载中…');
  assert.equal(await hasText('正在加载聊天记录'), false, 'Loading older messages keeps the conversation visible');
  await screenshot(`history-loading-${first}`);
  const anchor = (await nodes()).find(node => node.text?.startsWith('历史消息') && node.rect[3] > node.rect[1]);
  assert.ok(anchor, 'There is a visible message to anchor');
  await waitFor(async () => !(await hasText('加载中…')), 'older page finished');
  const updates = (await serverState()).synchronization.slice(before).filter((entry) => entry.changedItems > 0);
  assert.deepEqual(updates.map((entry) => entry.changedItems), [expected]);
  const { page } = JSON.parse(updates[0].text);
  assert.equal(page.hasMore, first > 1);
  assert.equal(page.start.itemId, `history-${first}`);
  const after = (await nodes()).find(node => node.text === anchor.text);
  assert.ok(after, 'The message being read stays visible after loading');
  assert.ok(Math.abs(after.rect[1] - anchor.rect[1]) < 12, 'The reading position stays stable');
}

const report = { startedAt: new Date().toISOString(), passed: false };
try {
  report.device = await prepare();
  await openFixtureChat();
  await action('sidebar', { action: 'history-pages' });
  await action('history-delay', { milliseconds: 5000 });
  await tap('打开聊天列表');
  await waitText('演示项目');
  await tap('移动端聊天体验');
  await waitText('正在加载聊天记录');
  await waitText('历史消息 35');
  console.log('Newest message is visible after opening the conversation');
  assert.equal((await serverState()).synchronization[0].changedItems, 10);
  await screenshot('history-latest-ten');
  for (const [count, first] of [[10, 16], [10, 6], [5, 1]]) await olderPage(count, first);
  await action('history-delay', { milliseconds: 0 });
  await tap('回到底部');
  await waitText('历史消息 35');
  await action('sidebar', { action: 'start' });
  console.log('Checking streamed output and the processing timer');
  await waitText('暂停生成');
  await waitFor(async () => (await nodes()).some((node) =>
    Number(node.text?.match(/正在生成回复 · (\d+)秒/)?.[1]) >= 2), 'processing timer');
  await waitText('处理中…');
  const currentText = (await nodes()).filter((node) => node.text?.includes('处理中…')).map((node) => node.text).join('');
  await waitFor(async () => (await nodes()).filter((node) => node.text?.includes('处理中…'))
    .map((node) => node.text).join('') !== currentText, 'stream grows before completion');
  assert.equal((await serverState()).threads[0].turns.at(-1).status, 'inProgress');
  await screenshot('history-stream-and-seconds');
  const visible = await nodes();
  const timer = visible.find((node) => /正在生成回复 · \d+秒/.test(node.text));
  const composer = visible.find((node) => node['content-desc'] === '聊天消息');
  assert.ok(timer && composer && timer.rect[3] > timer.rect[1] && timer.rect[3] <= composer.rect[1],
    'Processing seconds are visible above the composer at the latest reply');
  await swipeToOlderMessages();
  await jumpToLiveReply();
  await tap('暂停生成');
  await waitFor(async () => !(await hasText('正在生成回复 ·')), 'processing timer removed');
  assert.deepEqual((await serverState()).streamErrors, []);
  report.passed = true;
  console.log('PASS: latest ten, older pages, loading indicator, scroll position, live output, processing seconds');
} catch (error) {
  report.error = String(error);
  await screenshot('history-regression-failed');
  throw error;
} finally {
  await writeFile(path.join(output, 'history-report.json'), JSON.stringify(report, null, 2));
}
