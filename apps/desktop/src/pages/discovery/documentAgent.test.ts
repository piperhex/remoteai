import { expect, it, vi } from 'vitest';
import type { AgentView } from '../../../../../shared/chat/discovery/agentContext';
import { sendDocumentTurn } from '../../../../../shared/chat/discovery/useAgentTurn';
import { changeFrame, windowBounds } from '../../../../../shared/chat/discovery/windowBounds';
import type { AttachmentReference } from '../../../../../shared/conversation/attachmentTypes';
import { DraftScopes } from '../../../../../shared/remote-chat/client/draftScopes';
import type { SendInput } from '../../../../../shared/remote-chat/client/types';

const file: AttachmentReference = { kind: 'file', name: 'list.csv', path: '/list.csv' };
const note: AttachmentReference = { kind: 'file', name: 'note.md', path: '', data: 'YSBi',
  discovery: { module: 'notes', id: 'note' } };

function fixture() {
  const request = new AbortController();
  const reference = {
    append: (other: AttachmentReference[]) => [...other, note], accepted: vi.fn(), remove: vi.fn(),
  };
  const attach = vi.fn<AgentView['target']['attach']>().mockResolvedValue(reference);
  const view: AgentView = { target: {
    module: 'notes', id: 'note', name: note.name, canCreate: true, select: '', createLabel: '', create() {}, attach,
  }, active: true, session: { key: 'session', drafts: new DraftScopes() }, report: vi.fn() };
  const input: SendInput = { access: 'read-only', text: 'Summarize', attachments: [file, { ...note, data: 'YQ==' }] };
  const send = vi.fn<(next: SendInput) => Promise<boolean>>().mockResolvedValue(true);
  const run = () => sendDocumentTurn(view, request.signal, { send, input, mode: 'relay' });
  return { request, reference, view, input, attach, send, run };
}

it('replaces old automatic references, retaining user files, message options and permissions', async () => {
  const { run, request, input, reference, attach, send } = fixture();
  expect(await run()).toBe(true);
  expect(attach).toHaveBeenCalledWith('note', request.signal, 'relay');
  expect(send).toHaveBeenCalledWith({ ...input, attachments: [file, note] });
  expect(reference.accepted).toHaveBeenCalledOnce();
  expect(reference.remove).not.toHaveBeenCalled();
  expect(input.attachments![1].data).toBe('YQ==');
  await run();
  expect(attach).toHaveBeenCalledTimes(2);
});

it('never sends an empty, hidden or switched selection even when the editor finishes flushing late', async () => {
  const { request, view, run, attach, send, reference } = fixture();
  view.active = false;
  expect(await run()).toBe(false);
  view.active = true;
  view.target.id = undefined;
  expect(await run()).toBe(false);
  expect(attach).not.toHaveBeenCalled();
  view.target.id = 'note';
  const reading = run();
  request.abort();
  expect(await reading).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect(reference.remove).toHaveBeenCalledOnce();
  expect(view.report).not.toHaveBeenCalled();
});

it('releases a rejected binding and never substitutes a turn without context on read failure', async () => {
  const { reference, send, run, attach, view } = fixture();
  send.mockResolvedValueOnce(false);
  expect(await run()).toBe(false);
  expect(reference.remove).toHaveBeenCalledOnce();
  expect(reference.accepted).not.toHaveBeenCalled();
  attach.mockRejectedValueOnce(new Error());
  expect(await run()).toBe(false);
  expect(send).toHaveBeenCalledOnce();
  expect(view.report).toHaveBeenCalledOnce();
});

it('leaves the center of the canvas accessible until the user chooses another layout', () => {
  const desktop = { width: 1360, height: 890 };
  const phone = { width: 393, height: 852 };
  for (const module of ['mind-map', 'boards'] as const) {
    const start = windowBounds(desktop, undefined, module);
    expect(start.left + start.width).toBeLessThan(desktop.width / 2);
    expect(windowBounds(phone, undefined, module).top).toBeGreaterThan(350);
    const custom = windowBounds(desktop, undefined, 'notes');
    expect(windowBounds(desktop, custom, module)).toEqual(custom);
  }
  expect(windowBounds(phone, undefined, 'workbooks').top).toBeGreaterThan(350);
  expect(windowBounds(phone, undefined, 'presentations').top).toBeGreaterThan(phone.height / 2);
});

it('keeps a large enough editor fully visible without overriding a moved or resized window', () => {
  const desktop = { width: 1360, height: 890 };
  const layout = { ...desktop, editorLeft: 428 };
  const custom = { width: 500, height: 502, left: 615, top: 133 };
  for (const module of ['workbooks', 'presentations'] as const) {
    const start = windowBounds(layout, undefined, module);
    expect(start.left + start.width).toBeLessThan(layout.editorLeft);
    expect(windowBounds(layout, custom, module)).toEqual(custom);
    expect(windowBounds({ ...desktop, editorLeft: 210 }, undefined, module).left).toBeGreaterThan(680);
    expect(windowBounds({ ...desktop, editorLeft: 0 }, undefined, module).left).toBeGreaterThan(680);
  }
});

it.each([[1280, 720], [393, 852], [320, 260], [220, 170], [0, 0]])(
  'keeps the window and both resize handles inside a %i × %i viewport', (width, height) => {
    const size = { width, height };
    const from = windowBounds(size);
    for (const handle of ['move', 'nw', 'se'] as const) for (const delta of [-2000, 2000]) {
      const frame = changeFrame(size, from, handle, { dx: delta, dy: delta });
      expect(frame.left).toBeGreaterThanOrEqual(0);
      expect(frame.top).toBeGreaterThanOrEqual(0);
      expect(frame.width).toBeGreaterThanOrEqual(0);
      expect(frame.height).toBeGreaterThanOrEqual(0);
      expect(frame.top + frame.height).toBeLessThanOrEqual(height);
      expect(frame.left + frame.width).toBeLessThanOrEqual(width);
      if (handle === 'move') expect(frame).toMatchObject({ width: from.width, height: from.height });
      if (handle === 'se') expect(frame).toMatchObject({ left: from.left, top: from.top });
      if (handle === 'nw') {
        expect(frame.left + frame.width).toBe(from.left + from.width);
        expect(frame.top + frame.height).toBe(from.top + from.height);
      }
    }
  });
