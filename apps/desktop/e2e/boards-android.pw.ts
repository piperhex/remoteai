import { expect, test } from '@playwright/test';
import { AttachmentBroker } from './lounge-attachments-support';
import { androidReplica } from './replica-android';
import { Directory } from './replica-support';
import { canvasName, capture, create, draw, elements, ready, rows, start, visit } from './boards-support';

const serial = process.env.BOARDS_ANDROID_SERIAL;
if (serial) test('Android fetches a board once and retains offline edits after restart', async ({ page, browser }) => {
  test.setTimeout(600_000);
  const cloud = new Directory();
  const peers = new AttachmentBroker();
  await start(page, { mode: 'web', cloud, peers });
  await visit(page, 'web');
  await create(page);
  await draw(page);
  await expect.poll(() => elements(page)).toEqual(['rectangle']);
  await expect(page.locator('.boards-status')).toContainText('本机副本');
  const initial = cloud.list().entries[0];
  await androidReplica({
    kind: 'boards', page, cloud, peers, serial, fields: { BOARDS_TITLE: canvasName },
  }, async () => {
    expect(page.isClosed()).toBe(true);
    expect(peers.recoveryRequests).toBe(1);
    await expect.poll(() => cloud.entries.get(initial.id)?.revision).toBe(initial.revision + 1);
    // A fresh account device must be able to read the new version from Android alone.
    const second = await browser.newPage();
    try {
      await start(second, { mode: 'remote', cloud, peers, dark: true });
      await visit(second, 'remote');
      await rows(second).filter({ hasText: canvasName }).click();
      await ready(second);
      await expect.poll(() => elements(second)).toEqual(['rectangle', 'ellipse']);
      await capture(second, 'remote-dark-from-android');
    } finally { await second.close(); }
  });
  expect(peers.recoveryRequests).toBe(2);
  expect(peers.relayFrames).toBeGreaterThan(0);
  expect(JSON.stringify(cloud.puts)).not.toMatch(/rectangle|ellipse|excalidraw|elements/);
});
