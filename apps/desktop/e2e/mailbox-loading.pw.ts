import { expect, test, type Locator, type Page } from '@playwright/test';
import { enterDiscovery, preferences, startWeb } from './mind-map-support';

const accounts = [
  { id: 'one', provider: 'qq', email: 'reader@example.test' },
  { id: 'two', provider: 'gmail', email: 'review@example.test' },
];
const senders = ['林海', '设计团队', '客户成功', '沈秋', '安娜', '产品运营'];
const subjects = ['本周会议安排', '移动端收件箱的第二版设计', '周五回访记录：三个值得跟进的问题',
  '请确认十二月预算', '回复：周三的工作坊', '十二月产品简报'];
const total = 150;
const rows = (second: boolean) => Array.from({ length: total }, (_, n) => ({
  id: '1.' + (total - n), from: senders[n % senders.length] + ' <reader@example.test>',
  date: new Date(Date.UTC(2026, 11, 9, 2, 5 - n * 45 + (second ? 15 : 0))).toISOString(),
  subject: second ? '评审记录 ' + (n + 1) : subjects[n] ?? '项目通知 ' + (n + 1), unread: n % 3 !== 1,
}));
function gate() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

function fixture() {
  const catalog = gate(), inbox = gate(), directory = gate(), counts = gate(), slow = gate();
  const cursors: string[] = [];
  const previews: string[] = [];
  const failed = new Set<string>();
  const merged: string[] = [];
  const firstInbox = rows(false), secondInbox = rows(true);
  const sent = firstInbox.slice(0, 18).map((item, index) => ({ ...item, subject: '发件记录 ' + (index + 1) }));
  const folders = [{ id: 'INBOX', name: 'INBOX' }, { id: 'Sent', name: 'Sent', role: 'sent' }];
  const load = async (path: string) => {
    const url = new URL(path, 'https://mail.example.test');
    const { pathname, searchParams } = url;
    if (pathname.endsWith('/notifications')) return { enabled: false };
    if (pathname.endsWith('/unread')) return { counts: {}, versions: { one: 'one', two: 'two' } };
    if (pathname.endsWith('/providers')) return { providers: ['qq', 'gmail'], features: {
      search: true, messagePreview: true, deferredFolderCounts: true,
    } };
    if (pathname.endsWith('/accounts')) { await catalog.ready; return { accounts }; }
    if (pathname.endsWith('/folders')) {
      if (searchParams.get('counts') === 'quick') { await directory.ready; return { folders, countsPending: true }; }
      await counts.ready;
      return { folders: folders.map((f, index) => ({ ...f, total: index ? 18 : total })) };
    }
    const second = pathname.includes('/two/');
    if (second) await slow.ready;
    const items = searchParams.get('folder') === 'Sent' ? sent : second ? secondInbox : firstInbox;
    if (pathname.endsWith('/messages')) {
      await inbox.ready;
      if (items === sent) return { messages: sent, total: sent.length, next: '' };
      if (searchParams.has('order')) {
        const id = second ? 'two' : 'one';
        merged.push(id);
        if (failed.has(id)) throw new Error('client.mail.unavailable');
      }
      const before = searchParams.get('before') || '';
      const start = before ? items.findIndex(item => item.id === before) + 1 : 0;
      if (!searchParams.has('order')) cursors.push(before);
      return { messages: items.slice(start, start + 30), total, next: start + 30 < total ? items[start + 29].id : '' };
    }
    const item = items.find(row => pathname.includes('/messages/' + row.id + '/') || pathname.endsWith('/' + row.id));
    if (!item) throw new Error('Unexpected mailbox fixture path ' + pathname);
    if (pathname.endsWith('/preview')) previews.push(pathname);
    else item.unread = false;
    if (pathname.endsWith('/read')) return { unread: false };
    return { ...item, body: '周五下午三点见。请带上讨论清单，方便我们逐项确认。', replyTo: 'reader@example.test' };
  };
  return { load, catalog, inbox, directory, counts, slow, cursors, previews, merged, failed, firstInbox };
}

async function installDesktop(page: Page, mail: ReturnType<typeof fixture>) {
  const identity = { userId: 'fixture', baseUrl: 'https://mail.example.test' };
  await page.routeWebSocket('wss://mail.example.test/**', () => {});
  await page.exposeFunction('mailFixtureInvoke', (command: string, args?: { request?: { path: string } }) => {
    if (command === 'get_cloud_auth_state') return { ...identity, enabled: true, authenticated: true };
    if (command === 'codex_gui_devices') return { currentDeviceId: 'this-computer', identity,
      devices: [{ deviceId: 'office', name: 'Office PC', platform: 'windows', online: true }] };
    if (command === 'cloud_mailbox') return mail.load(args!.request!.path);
    if (command === 'get_app_info') return { version: 'test', codexHome: 'C:/fixture' };
    if (command === 'get_app_settings') return { language: 'zh', privacyMode: true };
    if (command === 'cloud_lounge_ticket') return { ticket: 'fixture' };
    if (command === 'cloud_pull_totp') return { modifiedAt: null };
    if (command.startsWith('list_') || command.startsWith('fetch_cloud_')) return [];
    if (command.startsWith('plugin:event')) return 1;
    return null;
  });
  await page.addInitScript(() => {
    if (window.top !== window) return;
    const metadata = { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } };
    Object.assign(window, { isTauri: true, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: { invoke: (...args: unknown[]) => Reflect.get(window, 'mailFixtureInvoke')(...args),
        metadata, transformCallback: () => 1, unregisterCallback() {} } });
  });
}

type Mode = 'local' | 'remote' | 'web' | 'phone';
type Fixture = ReturnType<typeof fixture>;
type Inbox = { page: Page; phone: boolean; box: Locator; save: (state: string) => Promise<unknown> };

async function startMailbox(page: Page, mode: Mode, mail: Fixture) {
  if (mode === 'web' || mode === 'phone') {
    await startWeb(page);
    await page.route('**/api/mailbox/**', async route => {
      try {
        const json = await mail.load(route.request().url());
        await route.fulfill({ json });
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'client.mail.unavailable') throw error;
        await route.fulfill({ status: 503, json: { code: error.message } });
      }
    });
  } else await installDesktop(page, mail);
  await enterDiscovery(page, mode, 'http://127.0.0.1:17493/web/');
  await page.getByRole('button', { name: '邮箱', exact: true }).click();
}

async function checkLoading({ box, save, phone }: Inbox, mail: Fixture) {
  const placeholder = box.locator('.mail-list-skeleton');
  await expect(placeholder).toBeVisible();
  await save('initial');
  mail.catalog.release();
  await expect(box.locator('.mail-account-switch')).toBeVisible();
  await expect(placeholder).toBeVisible();
  await save('loading');
  mail.inbox.release();
  await expect(box.locator('.mail-row').first()).toContainText(subjects[0]);
  await expect(placeholder).toHaveCount(0);
  mail.directory.release();
  if (!phone) await expect(box.locator('.mail-folders button')).toHaveCount(2);
  await expect.poll(() => mail.previews.length).toBe(6);
  expect(mail.cursors).toEqual(['']);
  mail.counts.release();
  if (!phone) await expect(box.locator('.mail-folder-count').last()).toHaveText('18');
  await save('inbox');
}

async function swipePages(page: Page, list: Locator) {
  const area = (await list.boundingBox())!;
  const point = (fraction: number) => [{ x: area.x + area.width / 2, y: area.y + area.height * fraction }];
  const session = await page.context().newCDPSession(page);
  try {
    for (let n = 0; n < 55; n++) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(0.87) });
      for (const y of [0.72, 0.58, 0.44, 0.30, 0.12]) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(y) });
      }
      // End at rest so a subsequent tap opens the message instead of stopping a fling.
      await page.waitForTimeout(160);
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      if (await list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop < 2 &&
        !!el.querySelector('[aria-posinset="150"]'))) break;
    }
  } finally { await session.detach(); }
}

async function checkPaging({ box, page, phone, save }: Inbox, mail: Fixture) {
  const list = box.locator('.mail-list');
  if (phone) await swipePages(page, list);
  else {
    await list.hover();
    for (let n = 2; n <= 5; n++) {
      await page.mouse.wheel(0, 10000);
      await expect.poll(() => mail.cursors.length).toBe(n);
      await expect(box.locator('[aria-posinset="' + ((n - 1) * 30 + 1) + '"]')).toHaveCount(1);
    }
    await page.mouse.wheel(0, 10000);
  }
  const items = box.locator('.mail-row');
  const last = items.filter({ hasText: '项目通知 150' });
  await expect(last).toBeInViewport();
  await expect(box.locator('.mail-list-footer')).toContainText('没有更多邮件了');
  expect(await items.count()).toBeLessThan(65);
  expect(mail.cursors).toEqual(['', '1.121', '1.91', '1.61', '1.31']);
  await expect(last.locator('.mail-dot')).toHaveCount(1);
  await save('last');
  const position = await list.evaluate(el => el.scrollTop);
  if (phone) await last.tap();
  else await last.click();
  await expect(box.locator('.mail-reader')).toContainText('周五下午三点见');
  if (await list.isVisible()) {
    await expect(last).toBeInViewport({ ratio: 0.97 });
    await expect(box.locator('.mail-reader h2')).toBeFocused();
  }
  await save('reader');
  await box.locator(phone ? '.mail-heading button' : '.mail-letter-heading button').first().click();
  await expect(last).toBeInViewport();
  expect(Math.abs(await list.evaluate(el => el.scrollTop) - position)).toBeLessThan(3);
  await expect(last.locator('.mail-dot')).toHaveCount(0);
  await save('return');
  const selectFolder = async (label: string) => {
    if (phone) {
      await box.locator('.mail-folder-choice').tap();
      await page.getByRole('radio', { name: new RegExp('^' + label) }).tap();
    } else await box.locator('.mail-folders button').filter({ hasText: label }).click();
  };
  for (let i = 0; i < 3; i++) {
    const start = mail.cursors.length;
    await selectFolder('已发送邮件');
    await expect(items.first()).toContainText('发件记录 1');
    await selectFolder('收件箱');
    await expect(last).toBeInViewport();
    await expect(list).toHaveAttribute('aria-busy', 'false');
    await expect(box.locator('.mail-list-footer')).toContainText('没有更多邮件了');
    await expect(last).toBeInViewport();
    await expect(last.locator('.mail-dot')).toHaveCount(0);
    const pages = mail.cursors.slice(start);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toBe('');
    expect(mail.firstInbox.slice(-30).map(row => row.id)).toContain(pages[1]);
  }
  await save('folder');
}

async function checkCombined({ box, save }: Inbox, mail: Fixture) {
  const items = box.locator('.mail-row');
  const total = box.locator('.mail-total');
  await box.locator('.mail-account-switch').click();
  await box.getByRole('radio').first().click();
  await expect(items.first().locator('.mail-row-source')).toHaveText(accounts[0].email);
  await expect(total).toHaveCount(0);
  await expect(box.locator('.mail-syncing')).toBeVisible();
  await save('partial');
  mail.slow.release();
  await expect(items.first()).toContainText('评审记录 1');
  await expect(total).toContainText('300');
  await expect(box.locator('.mail-syncing')).toHaveCount(0);
  await save('combined');
  mail.failed.add('two');
  await box.getByRole('button', { name: '刷新', exact: true }).click();
  const notice = box.locator('.mail-inbox-notice');
  await expect(notice).toContainText('部分邮箱暂时无法刷新');
  await expect(items.first()).toContainText('评审记录 1');
  await expect(total).toHaveCount(0);
  await save('cached');
  mail.failed.clear();
  const before = mail.merged.length;
  await notice.getByRole('button').click();
  await expect(notice).toHaveCount(0);
  await expect(total).toContainText('300');
  expect(mail.merged.slice(before)).toEqual(['two']);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test.describe(mode, () => {
    const phone = mode === 'phone';
    test.use({ hasTouch: phone });
    for (const dark of [false, true]) {
      const name = mode + (dark ? '-dark-18' : '-light-14');
      test(name + ' opens before counts, pages, restores the reader and retries one inbox', async ({ page }, info) => {
        const mail = fixture();
        const save = async (state: string) => {
          await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
          await page.screenshot({
            path: process.env.MAILBOX_EVIDENCE ? process.env.MAILBOX_EVIDENCE + '/' + name + '-' + state + '.png'
              : info.outputPath(state + '.png'), animations: 'disabled',
          });
        };
        await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: dark ? 1050 : 1366, height: 840 });
        await preferences(page, dark ? 18 : 14, dark);
        const view = { page, box: page.locator('.mailbox-page:visible'), phone, save };
        try {
          await startMailbox(page, mode, mail);
          await checkLoading(view, mail);
          await checkPaging(view, mail);
          await checkCombined(view, mail);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        } finally {
          for (const hold of [mail.catalog, mail.inbox, mail.directory, mail.counts, mail.slow]) hold.release();
        }
      });
    }
  });
}
