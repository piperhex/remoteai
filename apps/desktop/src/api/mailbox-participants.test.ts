import { afterEach, expect, it } from 'vitest';
import { getInterfaceLanguage, setInterfaceLanguage } from '../../../../shared/localization/interfaceLanguage';
import { mailFolderRole } from '../../../../shared/mailbox/folderLabel';
import { mailReaderParticipants, mailRowParticipants } from '../../../../shared/mailbox/participants';
import { locateMail } from '../../../../shared/mailbox/client';
import { needsDetailRefresh } from '../../../../shared/mailbox/storeState';

const originalLanguage = getInterfaceLanguage();
afterEach(() => setInterfaceLanguage(originalLanguage));

const from = '"Doe, Jane" <jane@example.test>';
const to = [{ name: 'Li, Ming', email: 'ming@example.test' }, { name: '', email: 'team@example.test' },
  { name: '<Design>', email: 'design@example.test' }];
const cc = [{ name: '', email: 'office@example.test' }];

it('prioritizes the other person and keeps both identities and the address count', () => {
  const inbox = mailRowParticipants({ from, to }, false);
  expect(inbox.primary).toMatchObject({ field: 'from', name: 'Doe, Jane', initial: 'D', address: 'jane@example.test' });
  expect(inbox.secondary).toMatchObject({ field: 'to', name: 'Li, Ming', initial: 'L', extra: 2,
    title: 'Li, Ming <ming@example.test>' });
  expect(mailRowParticipants({ from, to }, true)).toEqual({ primary: inbox.secondary, secondary: inbox.primary });
});

it('shows a complete address for a missing name or a numeric handle repeating the email', () => {
  const email = '12345678@qq.com';
  const row = mailRowParticipants({ from: email, to: [{ name: '12345678', email }] }, true);
  expect(row.primary).toMatchObject({ name: email, title: email });
  expect(row.secondary).toMatchObject({ name: email, title: email });
  expect(mailReaderParticipants({ from: email }).fields[0].people).toEqual([{ name: email, email: '' }]);
});

it('labels a copy accurately and never infers a hidden recipient from the mailbox account', () => {
  setInterfaceLanguage('zh');
  const item = { from: '', to: [], cc };
  expect(mailRowParticipants(item, false).secondary).toMatchObject({ field: 'cc', name: cc[0].email });
  const { fields } = mailReaderParticipants(item);
  expect(fields.map(group => group.people[0].name)).toEqual(['未提供', '未提供', cc[0].email]);
  expect(mailRowParticipants({ from }, true).primary.name).toBe('未提供');
});

it.each([
  ['zh', '发件人', '收件人', '抄送'], ['en', 'From', 'To', 'Cc'],
  ['ja', '差出人', '宛先', 'Cc'], ['ru', 'От кого', 'Кому', 'Копия'],
] as const)('renders offline participant labels in %s without altering the original names', (language, sender, recipient, copy) => {
  setInterfaceLanguage(language);
  const { fields } = mailReaderParticipants({ from, to, cc });
  expect(fields.map(field => field.label)).toEqual([sender, recipient, copy]);
  expect(fields[1].people.map(person => person.name)).toEqual(['Li, Ming', to[1].email, '<Design>']);
  expect(fields[1].more).toContain('1');
  expect(fields[1].visible).toBe(2);
  expect(fields[2].more).toBe('');
});

it('uses server roles first and recognizes the QQ sent folder when the special-use flag is missing', () => {
  const folder = { id: 'Sent Messages', name: 'Sent Messages' };
  expect(mailFolderRole(folder, 'qq')).toBe('sent');
  expect(mailFolderRole({ ...folder, role: 'archive' }, 'qq')).toBe('archive');
  expect(mailFolderRole({ id: 'custom', name: 'Sent Messages' }, 'qq')).toBeUndefined();
  expect(mailFolderRole({ id: 'custom', name: 'custom', role: 'sent' }, 'gmail')).toBe('sent');
});

it('upgrades old cached envelopes only on capable servers and accepts a known empty To field', () => {
  const message = locateMail({ id: '1.7', from, subject: '', date: '', unread: false, body: '', replyTo: '' },
    'one', 'INBOX');
  const features = { search: false, richText: false };
  expect(needsDetailRefresh(message, features)).toBe(false);
  expect(needsDetailRefresh(message, { ...features, messageRecipients: true })).toBe(true);
  expect(needsDetailRefresh({ ...message, to: [] }, { ...features, messageRecipients: true })).toBe(false);
});
