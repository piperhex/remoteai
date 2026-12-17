import { createRoot } from 'react-dom/client';
import { initializeInterfaceLanguage } from '../../shared/localization/interfaceLanguage';
import { createMailboxClient, type MailboxClient } from '../../shared/mailbox/client';
import { MailboxPage } from '../../shared/mailbox/MailboxPage';
import { MailboxSession } from '../../shared/mailbox/useMailboxSession';
export { setInterfaceLanguage as language } from '../../shared/localization/interfaceLanguage';

initializeInterfaceLanguage('zh');

function row(index: number) {
  const title = index % 3 ? 'Test' : 'A longer message title with enough text for two lines on a phone';
  return {
    id: `1.${10000 - index}`, from: 'Tester <tester@example.test>', unread: index % 2 === 0,
    subject: `#${index} ${title}`, date: '2026-01-01T00:00:00Z',
  };
}

function hold() {
  let release!: () => void;
  const pending = new Promise<void>(done => { release = done; });
  return { release, pending };
}

export function mount(count: number, { paged = false, cold = false } = {}) {
  const root = createRoot(document.getElementById('root')!);
  const rows = Array.from({ length: count }, (_, index) => row(index));
  const directory = hold(), first = hold(), later = hold();
  const pages: string[] = [];
  const client: MailboxClient = {
    ...createMailboxClient(async path => { throw Error(path); }),
    providers: async () => ({
      providers: ['qq'], providerMethods: {}, features: { search: true, richText: false, incrementalList: true },
    }),
    accounts: async () => {
      if (cold) await directory.pending;
      return [{ id: 'a', email: 'a@example.test', provider: 'qq' }];
    },
    folders: async () => [{ id: 'INBOX', name: 'INBOX' }, { id: 'Sent', name: 'Sent' }],
    messages: async (_account, folder, before) => {
      if (folder === 'Sent') return { messages: [row(-2)], total: 1, next: '' };
      pages.push(before);
      if (before || cold && pages.length > 1) await later.pending;
      else if (cold) await first.pending;
      const start = before ? rows.findIndex(item => item.id === before) + 1 : 0;
      const messages = rows.slice(start, paged ? start + 30 : undefined);
      const next = start + messages.length < rows.length ? messages.at(-1)!.id : '';
      return { messages, total: rows.length, next };
    },
    message: async (_account, _folder, id) => ({
      ...rows.find(item => item.id === id)!, replyTo: '', body: 'message body', unread: false,
    }),
  };
  const session = new MailboxSession(client);
  const store = session.store;
  let range = [0, 0];
  const visible = store.setVisibleRange;
  store.setVisibleRange = (first, end) => { range = [first, end]; visible(first, end); };
  root.render(<MailboxPage client={session} openUrl={async () => {}} onBack={() => {}} />);
  return {
    pages, resolve: later.release, range: () => range, select: store.selectFolder,
    directory: directory.release, first: first.release, refresh: store.refreshMessages,
    prepend() { rows.unshift(row(-1)); return store.refreshMessages(); },
    reloadWithout(index: number) {
      rows.splice(index, 1);
      paged = true;
      return store.refreshMessages();
    },
    dispose() { root.unmount(); store.dispose(); },
  };
}
