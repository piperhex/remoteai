import { expect, test } from '@playwright/test';
import { AttachmentBroker } from './lounge-attachments-support';
import { androidReplica } from './replica-android';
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
