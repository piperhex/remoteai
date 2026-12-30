import { expect, type Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import type { DocumentModule } from '../../../shared/conversation/discoveryDocument';

export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

export async function operation(host: Page, module: DocumentModule | 'lounge' | 'webhooks',
  command: Record<string, unknown>) {
  const file = await host.evaluate(kind =>
    window.discoveryAgent?.attachments?.find(item => item.discovery?.module === kind), module);
  expect(file?.discovery?.binding, module).toBeTruthy();
  const requestId = randomUUID();
  const challenge = digest(requestId + ':' + file!.discovery!.binding);
  const input = { ...command, module, id: file!.discovery!.id, limit: 2 * 1024 * 1024 };
  await host.evaluate(async ({ requestId, input, challenge }) => {
    Object.assign(window.discoveryAgent!, { requestId, command: input, result: undefined });
    const event = { method: 'discovery/document', params: { requestId, challenge } };
    if (window.remoteGuiFixture) window.remoteGuiFixture.emitGuiEvent(event);
    else await window.chatTest.emitEvent(event);
  }, { requestId, input, challenge });
  await host.waitForFunction(() => !!window.discoveryAgent?.result, undefined, { timeout: 12_000 });
  return host.evaluate(() => window.discoveryAgent!.result!);
}

export async function readOriginal(host: Page, module: DocumentModule) {
  const read = await operation(host, module, { action: 'read' });
  expect(read.status, module).toBe('read');
  return Buffer.from(read.data!, 'base64');
}
