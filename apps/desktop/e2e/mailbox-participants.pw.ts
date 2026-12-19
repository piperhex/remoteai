import { expect, test, type Locator, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { cloudStorage, enterDiscovery, preferences, startDesktop, startWeb } from './mind-map-support';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

const account = { id: 'one', provider: 'qq', email: 'mira@example.test' };
const me = { name: '江宁', email: account.email };
const team = [
  { name: '林海', email: 'lin@example.test' }, { name: '周雨晴', email: 'yuqing@example.test' },
  { name: '陈默', email: 'chen@example.test' }, { name: '设计团队', email: 'design@example.test' },
  { name: '许安', email: 'an@example.test' }, { name: '24860351', email: '24860351@example.test' },
];
const contact = { name: '', email: 'interaction.design-and-research@example.test' };
const subjects = ['周五设计评审安排', '新版首页的交互细节和移动端适配建议', '十二月用户访谈记录', '摄影展海报定稿',
  '下周的北京行程', '本月产品简报'];
const folders = [{ id: 'INBOX', name: 'INBOX' }, { id: 'Drafts', name: 'Drafts' },
  { id: 'Sent Messages', name: 'Sent Messages' }, { id: 'Deleted Messages', name: 'Deleted Messages' }];
const body = '大家好，\n\n本周的设计评审定在周五下午三点，地点是三楼会议室。' +
  '我们会一起看新版首页和移动端的交互细节。\n\n请在周四下班前补充讨论要点，方便大家提前阅读。\n\n谢谢！';

function messages(sent: boolean) {
  return team.map((person, index) => {
    const peer = index === 1 ? contact : person;
    const sender = sent ? me : peer;
    const to = sent ? [peer] : [me];
    if (!index) to.push(team[1], team[2], team[3]);
    return {
      id: '1.' + (team.length - index), subject: subjects[index],
      from: sender.name ? sender.name + ' <' + sender.email + '>' : sender.email, to, cc: index ? [] : [team[4]],
      date: new Date(Date.UTC(2026, 11, 15 - index, 7, 30)).toISOString(), unread: !sent && index % 3 === 0,
    };
  });
}

function load(path: string) {
  const { pathname, searchParams } = new URL(path, 'https://map.test');
  if (pathname.endsWith('/providers')) return { providers: ['qq'], features: { search: true, messageRecipients: true } };
  if (pathname.endsWith('/accounts')) return { accounts: [account] };
  if (pathname.endsWith('/folders')) return { folders };
  if (pathname.endsWith('/unread')) return { counts: {} };
  if (pathname.endsWith('/notifications')) return { enabled: false };
  const rows = messages(searchParams.get('folder') === 'Sent Messages');
  if (pathname.endsWith('/messages')) return { messages: rows, total: rows.length, next: '' };
  const row = rows.find(item => pathname.endsWith('/messages/' + item.id));
  if (!row) throw new Error('Unexpected mailbox fixture request ' + pathname);
  return { ...row, body, replyTo: 'reply@example.test', unread: false };
}

type Mode = 'local' | 'remote' | 'web' | 'phone';
async function openMailbox(page: Page, mode: Mode) {
  if (mode === 'web' || mode === 'phone') {
    await startWeb(page);
    await page.route('**/api/mailbox/**', route => route.fulfill({ json: load(route.request().url()) }));
  } else {
    const storage = cloudStorage();
    storage.accountHost = (command, data) => {
      if (command === 'cloud_mailbox') return load((data as { request: { path: string } }).request.path);
    };
    await startDesktop(page, storage, () => ({}));
  }
  await enterDiscovery(page, mode, 'http://127.0.0.1:17493/web/');
  await page.getByRole('button', { name: '邮箱', exact: true }).click();
  return page.locator('.mailbox-page:visible');
}

async function verifyReading(box: Locator, sent: boolean, phone: boolean, save: (state: string) => Promise<void>) {
  const first = box.locator('.mail-row').first();
  const sender = sent ? me : team[0];
  const recipient = sent ? team[0] : me;
  const field = sent ? 'to' : 'from';
  const prefix = sent ? 'sent' : 'inbox';
  await expect(first.locator('.mail-summary-meta .mail-row-contact')).toHaveAttribute('data-field', field);
  await expect(first.locator('.mail-avatar')).toHaveText('林');
  await expect(first.locator('[data-field="from"]')).toContainText('发件人' + sender.name);
  await expect(first.locator('[data-field="to"]')).toContainText('收件人' + recipient.name + '+3');
  await save(prefix + '-list');
  await first.click();
  const reader = box.locator('.mail-reader');
  await expect(reader.locator('.mail-body')).toContainText('三楼会议室');
  await expect(reader.locator('[data-field="from"]')).toContainText(sender.email);
  await expect(reader.locator('[data-field="to"]')).toContainText(recipient.email);
  await expect(reader.locator('[data-field="cc"]')).toContainText(team[4].email);
  await expect(reader.locator('.mail-contacts')).not.toContainText('reply@example.test');
  await expect(reader.locator('.mail-person').first()).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await save(prefix + '-reader');
  const more = reader.locator('.mail-address-toggle');
  if (phone) await more.tap();
  else await more.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(reader.locator('[data-field="to"]')).toContainText(team[3].email);
  await save(prefix + '-expanded');
  await more.click();
  await expect(reader.locator('[data-field="to"]')).not.toContainText(team[3].email);
  await box.getByRole('button', { name: '返回', exact: true }).click();
  await expect(first).toBeFocused();
  if (sent) {
    const second = box.locator('.mail-row').nth(1);
    await expect(second.locator('[data-field="to"] strong')).toHaveText(contact.email);
    await second.click();
    await expect(reader.locator('[data-field="to"]')).toContainText(contact.email);
    await expect(reader.locator('.mail-person')).toHaveCount(2);
    await expect(reader.locator('.mail-address-toggle')).toHaveCount(0);
    await save('sent-single');
    await box.getByRole('button', { name: '返回', exact: true }).click();
    await expect(second).toBeFocused();
  }
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test.describe(mode, () => {
    const phone = mode === 'phone';
    test.use({ hasTouch: phone });
    for (const dark of [false, true]) {
      const name = mode + (dark ? '-dark-18' : '-light-14');
      test(name + ' identifies sender and recipients in the inbox and sent folder', async ({ page }, info) => {
        await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: dark ? 1050 : 1440, height: 860 });
        await preferences(page, dark ? 18 : 14, dark);
        const box = await openMailbox(page, mode);
        const save = async (state: string) => {
          await expect(box).toBeVisible();
          await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
          await page.mouse.move(1, 1);
          const clipped = await box.locator('.mail-reader:visible, .mail-from:visible, .mail-list:visible')
            .evaluateAll(nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
          expect(clipped).toEqual([]);
          const file = name + '-' + state + '.png';
          const path = process.env.MAILBOX_EVIDENCE ? process.env.MAILBOX_EVIDENCE + '/' + file : info.outputPath(file);
          await page.screenshot({ path, animations: 'disabled', caret: 'initial' });
        };
        await verifyReading(box, false, phone, save);
        if (phone) {
          await box.locator('.mail-folder-choice').tap();
          await page.getByRole('radio', { name: '已发送邮件' }).tap();
        } else await box.locator('.mail-folders').getByText('已发送邮件').click();
        await verifyReading(box, true, phone, save);
        const search = box.locator('.mail-search input');
        await search.fill('评审');
        await expect(search).toBeFocused();
        await expect(search).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
        await save('search');
      });
    }
  });
}
