import { expect, it } from 'vitest';
import { computerCandidates, computerReference } from '../../../../../shared/conversation/computerReferences';
import { remoteAttachments } from '../../../../../shared/remote-chat/composerAttachments';
import { composerMenuTrigger } from '../../../../../shared/chat/composerTrigger';
import { visibleUserContent } from '../../../../../shared/chat/conversationContext';
import { referenceKind } from '../../../../../shared/conversation/conversationReferences';
import { remoteComputerFixtures as computers } from '../../../../../shared/testing/remoteComputers';

it('distinguishes computer, SSH and conversation triggers and preserves the replacement range', () => {
  for (const [text, kind] of [['use #@dev', 'computers'], ['use ＃＠dev', 'computers'],
    ['use #＠dev', 'computers'], ['use ＃@dev', 'computers'], ['use #dev', 'ssh'], ['use @dev', 'conversations']]) {
    const trigger = composerMenuTrigger(text, { start: text.length, end: text.length });
    expect(trigger).toMatchObject({ start: 4, end: text.length, query: 'dev', [kind]: true });
  }
  expect(composerMenuTrigger('inline#@dev', { start: 11, end: 11 })).toBeNull();
  expect(composerMenuTrigger('#@dev', { start: 0, end: 5 })).toBeNull();
});

it('searches by name, ID or platform and keeps same-named computers bound to different IDs', () => {
  expect(computerCandidates(computers, 'Windows')[0].deviceId).toBe('dev-pc-01');
  expect(computerCandidates(computers, 'office-linux')[0].online).toBe(false);
  const duplicate = { ...computers[0], deviceId: 'other-pc' };
  expect(computerReference(duplicate).path).not.toBe(computerReference(computers[0]).path);
  expect(computerCandidates([...computers, duplicate], '开发')).toHaveLength(2);
});

it('validates the remote transport and restores references from historical envelopes', () => {
  const reference = computerReference(computers[0]);
  expect(remoteAttachments([reference])).toEqual([reference]);
  expect(referenceKind(reference.path)).toBe('computer');
  for (const path of ['remote-computer://../secret', 'remote-computer://', 'remote-computer://one?x=1']) {
    expect(() => remoteAttachments([{ ...reference, path }])).toThrow();
  }
  expect(() => remoteAttachments([{ ...reference, data: 'YQ==' }])).toThrow();
  const text = '<codex_gui_conversation_context>' + JSON.stringify({ kind: 'computer',
    id: computers[0].deviceId, name: computers[0].name, note: 'private instructions' })
    + '</codex_gui_conversation_context>';
  expect(visibleUserContent([{ type: 'text', text }])).toEqual([
    { type: 'mention', name: reference.name, path: reference.path },
  ]);
});
