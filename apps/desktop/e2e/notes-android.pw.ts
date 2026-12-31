import { expect, test } from '@playwright/test';
import { AttachmentBroker } from './lounge-attachments-support';
import { androidReplica } from './replica-android';
import { chapters, importReadingSample, walk } from './notes-reading-support';
import { create, Directory, name, plan, startNotes, visit } from './notes-support';

const serial = process.env.NOTES_ANDROID_SERIAL;

// Opt in with a physical device and the isolated -PnotesTest application.
if (serial) test('Android reads a browser replica, edits offline and restores it after restart', async ({ page }) => {
  test.setTimeout(660_000);
  const cloud = new Directory();
  const peers = new AttachmentBroker();
  await startNotes(page, { mode: 'web', cloud, peers });
  await visit(page, 'web');
  await create(page, name, plan);
  await androidReplica({
    kind: 'notes', page, cloud, peers, serial, fields: { NOTES_MARKER: plan, NOTES_TITLE: name },
  });
  expect(peers.recoveryRequests).toBe(1);
  expect(peers.relayFrames).toBeGreaterThan(0);
  expect(JSON.stringify(cloud.puts)).not.toMatch(/南门|Weekend/);
});

const readingSerial = process.env.NOTES_READING_ANDROID_SERIAL;
if (readingSerial) test('Android reads short and long outlines, counts words and switches writing modes',
  async ({ page }) => {
    test.setTimeout(720_000);
    const cloud = new Directory();
    const peers = new AttachmentBroker();
    await startNotes(page, { mode: 'web', cloud, peers });
    await visit(page, 'web');
    const short = '散步', long = '沿河日记';
    await importReadingSample(page, short, walk);
    await importReadingSample(page, long, chapters(36));
    const writes = cloud.puts.length;
    await androidReplica({
      kind: 'notes', page, cloud, peers, serial: readingSerial,
      fields: { NOTES_TITLE: short, NOTES_READING: long },
    });
    expect(cloud.puts).toHaveLength(writes);
    expect(peers.recoveryRequests).toBeGreaterThanOrEqual(2);
  });
