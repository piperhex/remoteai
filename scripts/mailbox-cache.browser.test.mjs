import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { chromium } from '@playwright/test';
import { testBrowserLaunchOptions } from './test-browser.mjs';

async function bundle(module, name) {
  const entry = fileURLToPath(new URL('../shared/mailbox/' + module + '.ts', import.meta.url));
  const buildResult = await build({ configFile: false, logLevel: 'silent', build: {
    lib: { entry, name, formats: ['iife'] }, write: false,
  } });
  return buildResult[0].output[0].code;
}

async function withMailTabs(run) {
  const source = await bundle('browserCache', 'mail');
  const browser = await chromium.launch(testBrowserLaunchOptions());
  try {
    const context = await browser.newContext();
    await context.route('http://localhost/mail-cache-test', route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><title>Mailbox cache</title>',
    }));
    const tabs = await Promise.all([context.newPage(), context.newPage()]);
    const install = async page => {
      await page.addScriptTag({ content: source });
      await page.evaluate(() => {
        window.scope = mail.mailboxCacheScope('https://one.test', 'account');
        window.cache = mail.browserMailboxCache(scope);
      });
    };
    for (const page of tabs) {
      await page.goto('http://localhost/mail-cache-test');
      await install(page);
    }
    await run(tabs, install);
  } finally { await browser.close(); }
}

test('mail cache persists by identity, merges tab writes and retires old sessions', async () => {
  await withMailTabs(async (tabs, install) => {
    const [a, b] = tabs;
    await Promise.all(tabs.map((page, i) => page.evaluate(index => cache.update(raw =>
      JSON.stringify([...(JSON.parse(raw || '[]')), index])), i)));
    assert.deepEqual(await a.evaluate(async () => JSON.parse(await cache.read()).sort()), [0, 1]);
    await a.evaluate(async () => {
      await cache.writeDetail('["qq","INBOX","1.1"]', 'first message');
      await cache.writeDetail('["outlook","INBOX","1.1"]', 'second message');
    });
    await a.reload();
    await install(a);
    assert.equal(await a.evaluate(() => cache.readDetail('["qq","INBOX","1.1"]')), 'first message');
    const isolated = await a.evaluate(async () => Promise.all([['https://two.test', 'account'],
      ['https://one.test', 'another']].map(([url, user]) =>
      mail.browserMailboxCache(mail.mailboxCacheScope(url, user)).readDetail('["qq","INBOX","1.1"]'))));
    assert.deepEqual(isolated, [null, null]);
    await b.evaluate(() => cache.clearDetails('["qq",'));
    assert.deepEqual(await a.evaluate(() => Promise.all([
      cache.readDetail('["qq","INBOX","1.1"]'), cache.readDetail('["outlook","INBOX","1.1"]'),
    ])), [null, 'second message']);
    await a.evaluate(() => mail.clearBrowserMailboxCache(scope));
    await b.evaluate(() => cache.write('late response'));
    assert.equal(await a.evaluate(() => mail.browserMailboxCache(scope).read()), null);
    assert.equal(await b.evaluate(() => cache.readDetail('["outlook","INBOX","1.1"]')), null);
  });
});

async function installList(tabs) {
  const source = await bundle('cache', 'mailModel');
  for (const page of tabs) {
    await page.addScriptTag({ content: source });
    await page.evaluate(() => {
      window.message = (uid, body = 'Body ' + uid) => ({
        accountId: 'qq', folderId: 'INBOX', key: JSON.stringify(['qq', 'INBOX', '1.' + uid]), id: '1.' + uid,
        from: 'a@example.test', subject: 'Letter ' + uid, date: '', unread: true, body, replyTo: '',
      });
      window.restore = async () => {
        window.inbox = new mailModel.MailboxCache(cache);
        return inbox.restore();
      };
    });
  }
  await tabs[0].evaluate(async () => {
    const old = message(1);
    await cache.write(JSON.stringify({
      version: 1, accounts: [{ id: 'qq', provider: 'qq', email: 'a@example.test' }], folders: [], catalog: null,
      accountRevision: 1, views: [], details: [old.key], recentReads: [], bindings: {},
      versions: [{ prefix: '["qq","INBOX",', validity: '1', requested: 0 }],
    }));
    await cache.writeDetail(old.key, JSON.stringify({ binding: 0, message: old }));
  });
  for (const page of tabs) await page.evaluate(() => restore());
}

test('migrates v1 bodies and batches encrypted previews without rewriting or rereading the list', async () => {
  await withMailTabs(async tabs => {
    await installList(tabs);
    const [a] = tabs;
    const upgraded = await a.evaluate(async () => {
      const before = await cache.read();
      inbox.saveDetail(message(2), 'preview');
      const state = await restore();
      return { count: state.details.length, same: before === await cache.read(),
        old: (await inbox.detail(message(1).key)).body, next: (await inbox.detail(message(2).key)).body };
    });
    assert.deepEqual(upgraded, { count: 2, same: true, old: 'Body 1', next: 'Body 2' });
    const stats = await a.evaluate(async () => {
      const counts = { listReads: 0, listWrites: 0, indexWrites: 0, bodies: 0 };
      const proto = IDBObjectStore.prototype;
      const { get, put } = proto;
      proto.get = function (key) {
        if (key[1] === 'lists') counts.listReads++;
        return get.call(this, key);
      };
      proto.put = function (value, key) {
        if (key[1] === 'lists') counts.listWrites++;
        if (key[1] === 'preview-index') counts.indexWrites++;
        if (key[1] === 'detail') counts.bodies++;
        return put.call(this, value, key);
      };
      try {
        for (let i = 3; i <= 32; i++) inbox.saveDetail(message(i), 'preview');
        const saved = await restore();
        return { ...counts, keys: saved.details.length, last: (await inbox.detail(message(32).key)).body };
      } finally { proto.get = get; proto.put = put; }
    });
    // Only the final restore reads the list.
    assert.deepEqual(stats, { listReads: 1, listWrites: 0, indexWrites: 4, bodies: 30, keys: 32, last: 'Body 32' });
  });
});

test('merges concurrent previews and list edits, preserving the latest read and rejecting stale bindings', async () => {
  await withMailTabs(async tabs => {
    await installList(tabs);
    const [a, b] = tabs;
    await Promise.all([
      a.evaluate(async () => { inbox.saveDetail(message(2), 'preview'); await restore(); }),
      b.evaluate(async () => {
        inbox.saveDetail(message(3), 'preview');
        inbox.rememberSelection({ allInboxes: false, accountId: 'qq', folderId: 'INBOX', query: 'project' });
        await restore();
      }),
    ]);
    const merged = await a.evaluate(async () => {
      const saved = await restore();
      inbox.saveDetail({ ...message(2, 'Reader copy'), unread: false });
      await restore();
      return { count: saved.details.length, query: saved.selection.query };
    });
    assert.deepEqual(merged, { count: 3, query: 'project' });
    const current = await b.evaluate(async () => {
      inbox.saveDetail(message(2, 'Late preview'), 'preview');
      const state = await restore();
      return { body: (await inbox.detail(message(2).key)).body, read: state.recentReads.length };
    });
    assert.deepEqual(current, { body: 'Reader copy', read: 1 });
    await a.evaluate(async () => { inbox.rebind('qq'); await restore(); });
    assert.equal(await b.evaluate(async () => {
      inbox.saveDetail(message(4), 'preview');
      await restore();
      return cache.readDetail(message(4).key);
    }), null);
    await a.evaluate(async () => { inbox.remove('qq', Date.now()); await restore(); });
    assert.equal(await b.evaluate(async () => {
      inbox.saveDetail(message(5), 'preview');
      await restore();
      return cache.readDetail(message(5).key);
    }), null);
  });
});

test('removes indexed previews after a complete refresh or UIDVALIDITY change in another window', async () => {
  await withMailTabs(async tabs => {
    await installList(tabs);
    const [a, b] = tabs;
    await b.evaluate(async () => {
      inbox.saveDetail(message(2), 'preview');
      await restore();
    });
    const removed = await a.evaluate(async () => {
      window.show = (row, requested, total) => inbox.saveView({
        accountId: 'qq', folderId: 'INBOX', allInboxes: false, query: '', total, messages: [row],
      }, [{ id: 'qq', provider: 'qq', email: 'a@example.test' }], requested);
      show(message(1), 1, 1);
      const state = await restore();
      return { keys: state.details, old: await cache.readDetail(message(2).key) };
    });
    assert.deepEqual(removed, { keys: ['["qq","INBOX","1.1"]'], old: null });
    await a.evaluate(async () => {
      show({ ...message(1), key: '["qq","INBOX","2.1"]', id: '2.1' }, 2, 200);
      await restore();
    });
    const stale = await b.evaluate(async () => {
      inbox.saveDetail(message(3), 'preview');
      const state = await restore();
      return { keys: state.details, old: await cache.readDetail(message(1).key),
        late: await cache.readDetail(message(3).key) };
    });
    assert.deepEqual(stale, { keys: [], old: null, late: null });
  });
});

test('rechecks stale previews and keeps surviving messages after another tab confirms a deletion', async () => {
  await withMailTabs(async tabs => {
    await installList(tabs);
    const [a, b] = tabs;
    await a.evaluate(async () => {
      window.show = (uids, requested) => inbox.saveView({
        accountId: 'qq', folderId: 'INBOX', allInboxes: false, query: '', total: uids.length,
        messages: uids.map(uid => message(uid)),
      }, [{ id: 'qq', provider: 'qq', email: 'a@example.test' }], requested);
      show([4, 3, 2, 1], 1);
      await restore();
    });
    await b.evaluate(() => restore());
    await a.evaluate(async () => { show([3, 1], 2); await restore(); });
    const result = await b.evaluate(async () => {
      const stale = inbox;
      const before = await cache.read();
      stale.saveDetail(message(2, 'Deleted'), 'preview');
      stale.saveDetail(message(3, 'Survives'), 'preview');
      await restore();
      const unchanged = before === await cache.read();
      stale.saveDetail({ ...message(4), unread: false });
      const snapshot = await restore();
      return {
        unchanged, keys: snapshot.details, body: (await inbox.detail(message(3).key))?.body,
        deleted: await cache.readDetail(message(2).key), opened: await cache.readDetail(message(4).key),
        recent: snapshot.recentReads.length,
      };
    });
    assert.deepEqual(result, {
      unchanged: true, keys: ['["qq","INBOX","1.1"]', '["qq","INBOX","1.3"]'],
      body: 'Survives', deleted: null, opened: null, recent: 0,
    });
  });
});

test('preserves cross-tab reads on pagination and ignores folder counts from a retired binding', async () => {
  await withMailTabs(async tabs => {
    await installList(tabs);
    const [a, b] = tabs;
    for (const tab of tabs) await tab.evaluate(() => {
      window.account = { id: 'qq', provider: 'qq', email: 'a@example.test' };
      window.show = (uids, requested, from) => inbox.saveView({
        accountId: 'qq', folderId: 'INBOX', allInboxes: false, query: '', total: 3,
        messages: uids.map(uid => message(uid)), next: uids.length === 3 ? '' : '1.2',
      }, [account], requested, { from, to: uids.length });
    });
    await a.evaluate(async () => { show([3, 2], 1, 0); await restore(); });
    await b.evaluate(() => restore());
    await a.evaluate(async () => { inbox.saveDetail({ ...message(3), unread: false }); await restore(); });
    assert.equal(await b.evaluate(async () => {
      show([3, 2, 1], mailModel.cacheRequestTime(), 2);
      return (await restore()).views[0].messages[0].unread;
    }), false);
    await a.evaluate(async () => {
      inbox.rebind('qq');
      inbox.saveFolders('qq', [{ id: 'INBOX', name: 'Inbox' }, { id: 'Work', name: 'Work' }]);
      const item = { ...message(1, 'Current'), folderId: 'Work', key: '["qq","Work","1.1"]' };
      inbox.saveView({
        accountId: 'qq', folderId: 'Work', allInboxes: false, query: '', total: 1, messages: [item],
      }, [account], mailModel.cacheRequestTime());
      inbox.saveDetail(item);
      await restore();
    });
    const restored = await b.evaluate(async () => {
      inbox.saveFolders('qq', [{ id: 'INBOX', name: 'Old' }], inbox.folderRequest('qq'));
      const snapshot = await restore();
      return { folders: inbox.folders('qq').map(folder => folder.name), view: snapshot.views[0]?.folderId,
        body: (await inbox.detail('["qq","Work","1.1"]'))?.body };
    });
    assert.deepEqual(restored, { folders: ['Inbox', 'Work'], view: 'Work', body: 'Current' });
  });
});
