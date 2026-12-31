import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { adb, apiUrl, output, prepare, serverState, waitFor, waitText, tap, tapNode, openFixtureChat, send,
  screenshot, hasText, nodes } from './android-chat-driver.mjs';

const report = { passed: false, cases: [] };
const speedLabels = { normal: '普通模式', fast: '快速模式', ultrafast: '超快模式' };
const composer = async () => (await nodes()).find(node => node['content-desc']?.endsWith('，聊天设置'));

async function fixture(route, data) {
  const response = await fetch(`${apiUrl}/test/${route}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  assert.equal(response.ok, true);
}

async function checkNoSpeedButton() {
  await waitText('聊天消息');
  assert.equal((await nodes()).some(node => node['content-desc']?.includes(' · 点击切换为')), false,
    'The mobile composer must not show a lightning speed button');
}

async function openSettings() {
  await waitFor(composer, 'chat settings button');
  await tapNode(await composer());
  // At larger system font scales the speed row sits below the fold. Scroll outside the draggable options.
  await waitText('选择 CLI');
  const sheet = await nodes();
  const scroll = sheet.find(node => node.scrollable === 'true' && node.class === 'android.widget.ScrollView');
  const option = sheet.find(node => node['content-desc'] === speedLabels.normal);
  if (scroll && (!option || option.rect[3] >= scroll.rect[3])) {
    const [left, top, , bottom] = scroll.rect;
    const x = String(left + 20);
    await adb('shell', 'input', 'swipe', x, String(bottom - 80), x, String(top + 80), '320');
  }
  await waitText('普通模式');
}

async function closeSettings() {
  await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  await waitFor(async () => !(await hasText('普通模式')), 'speed segments closed');
  await checkNoSpeedButton();
}

async function checked(speed, label) {
  await waitFor(async () => (await nodes()).some(node => node['content-desc'] === speedLabels[speed]
    && node.checked === 'true'), `${speed} selected`);
  await waitFor(async () => (await serverState()).composer.settings.speed === speed, `${speed} saved on PC`);
  if (label) await screenshot(label);
}

async function phoneSelect(speed) {
  await openSettings();
  await tap(speedLabels[speed], { scroll: true });
  await checked(speed, `speed-options-${speed}`);
  await closeSettings();
  await screenshot(`speed-composer-${speed}`);
  report.cases.push(`phone-${speed}`);
}

async function openChat(name, { afterReply = false } = {}) {
  if (afterReply) {
    // The reply notification can cover the header button. Open the drawer from the left edge.
    const [, width, height] = (await adb('shell', 'wm', 'size')).match(/(\d+)x(\d+)/);
    const y = String(Math.round(Number(height) * 0.4));
    await adb('shell', 'input', 'swipe', String(Math.round(Number(width) * 0.08)), y,
      String(Math.round(Number(width) * 0.75)), y, '350');
  } else await tap('打开聊天列表');
  await waitText('搜索聊天');
  await waitText(name);
  await tap(name);
  await waitFor(async () => !(await hasText('搜索聊天')), 'chat drawer closed');
  await waitText('聊天消息');
}

async function independentConversations() {
  await phoneSelect('fast');
  await openChat('新聊天');
  await openSettings();
  await checked('normal');
  await tap('超快模式');
  await checked('ultrafast');
  await closeSettings();
  await send('next week');
  await waitText('手机新聊天');
  await waitFor(async () => !(await hasText('暂停生成')), 'reply finished');
  await openChat('移动端聊天体验', { afterReply: true });
  await openSettings();
  await checked('fast', 'speed-a-fast');
  await closeSettings();
  await openChat('手机新聊天');
  await openSettings();
  await checked('ultrafast', 'speed-b-ultrafast');
  await tap('普通模式');
  await checked('normal');
  await closeSettings();
  await openChat('新聊天');
  await openSettings();
  await checked('ultrafast', 'speed-draft-ultrafast');
  await closeSettings();
  await openChat('移动端聊天体验');
  await openSettings();
  await checked('fast');
  await closeSettings();
  report.cases.push('speed-isolated-across-chats-and-draft');
}

try {
  report.device = await prepare();
  await fixture('composer', { scopedSpeed: true });
  await waitFor(async () => await hasText('云端服务器地址') || await hasText('Cloud server URL'), 'login screen');
  if (await hasText('Cloud server URL')) {
    await tap('Language, English');
    await waitText('简体中文');
    await tap('简体中文');
  }
  await openFixtureChat();
  await openChat('移动端聊天体验');
  await waitText('你可以直接从手机继续这个任务。');
  await checkNoSpeedButton();
  await independentConversations();
  await phoneSelect('ultrafast');
  await phoneSelect('normal');

  await openSettings();
  await fixture('composer', { speed: 'fast' });
  await checked('fast', 'speed-pc-updated-open-menu');
  await closeSettings();
  await fixture('composer', { speed: 'normal' });
  await openSettings();
  await checked('normal');
  await closeSettings();
  report.cases.push('pc-changes');

  await fixture('sidebar', { action: 'start' });
  await waitText('暂停生成');
  await phoneSelect('fast');
  await phoneSelect('ultrafast');
  await waitText('暂停生成');
  await phoneSelect('normal');
  await waitText('暂停生成');
  await tap('暂停生成');
  await waitFor(async () => !(await hasText('暂停生成')), 'reply pauses after speed changes');
  assert.deepEqual((await serverState()).streamErrors, []);
  report.cases.push('settings-remain-responsive-during-reply');
  report.passed = true;
  console.log(`PASS: ${report.cases.length} speed synchronization cases`);
} catch (error) {
  report.error = String(error);
  await screenshot('speed-failed');
  throw error;
} finally {
  await writeFile(path.join(output, 'speed-report.json'), JSON.stringify(report, null, 2));
}
