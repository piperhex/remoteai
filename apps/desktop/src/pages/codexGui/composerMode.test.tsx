// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import {
  modeCommand, modeOnLineBreak, useComposerMode,
} from '../../../../../shared/remote-chat/client/useComposerMode';
import { composerTrigger } from '../../../../../shared/remote-chat/client/skillDraft';

it('recognizes a leading mode token and preserves the task including its line breaks', () => {
  expect(modeCommand('/plan')).toEqual({ mode: 'plan', text: '' });
  expect(modeCommand('／Goal  写测试\n再运行')).toEqual({ mode: 'goal', text: '写测试\n再运行' });
  expect(composerTrigger('／plan', { start: 5, end: 5 })).toMatchObject({ query: 'plan', skillsOnly: false });
  for (const text of ['/planning', '/plan/src', 'https://test/goal', 'try /plan', '$plan', '／goal／foo']) {
    expect(modeCommand(text)).toBeUndefined();
  }
});

it('consumes only a mobile line break immediately following a bare command', () => {
  expect(modeOnLineBreak('/plan', '/plan\n')).toBe('plan');
  expect(modeOnLineBreak('／goal', '／goal\n')).toBe('goal');
  expect(modeOnLineBreak('/plan task', '/plan task\n')).toBeUndefined();
  expect(modeOnLineBreak('', '/plan\n')).toBeUndefined();
  expect(modeOnLineBreak('task', 'task\n')).toBeUndefined();
});

it('keeps plan for follow-ups on the created thread and clears it on navigation or exit', () => {
  const root = createRoot(document.createElement('div'));
  let mode!: ReturnType<typeof useComposerMode>;
  function Composer({ id, sending }: { id: string | null; sending: boolean }) {
    mode = useComposerMode({ threadId: id, sending, running: false, enabled: true, planSupported: true,
      report: key => { throw new Error(key); }, consume: () => {} });
    return null;
  }
  const render = (id: string | null, sending = false) => act(() => {
    root.render(<Composer id={id} sending={sending} />);
  });
  try {
    render(null);
    act(() => mode.enter('plan'));
    render('created', true);
    act(() => mode.accepted());
    render('created');
    expect(mode.current).toBe('plan');
    render('other');
    expect(mode.current).toBeUndefined();
    act(() => mode.enter('goal'));
    expect(mode.current).toBe('goal');
    act(() => mode.accepted());
    expect(mode.current).toBeUndefined();
    act(() => mode.enter('plan'));
    act(() => mode.exit());
    expect(mode.current).toBeUndefined();
  } finally { act(() => root.unmount()); }
});

it('consumes commands without sending and drops the draft mode when switching away from Codex', () => {
  const root = createRoot(document.createElement('div'));
  const consume = vi.fn();
  const report = vi.fn();
  let mode!: ReturnType<typeof useComposerMode>;
  function Composer({ enabled, supported }: { enabled: boolean; supported: boolean }) {
    mode = useComposerMode({ threadId: 'current', sending: false, running: false, enabled,
      planSupported: supported, report, consume });
    return null;
  }
  const render = (enabled: boolean, supported = true) => act(() => {
    root.render(<Composer enabled={enabled} supported={supported} />);
  });
  try {
    render(true, false);
    expect(mode.prepare('/plan task')).toBeUndefined();
    expect(report).toHaveBeenCalledWith('client.composer.planUnavailable');
    expect(consume).not.toHaveBeenCalled();
    render(true);
    act(() => { expect(mode.handleLineBreak('／plan', '／plan\n')).toBe(true); });
    expect(consume).toHaveBeenCalledOnce();
    expect(mode.prepare('task')).toEqual({ text: 'task', mode: 'plan', planMode: true });
    act(() => { expect(mode.prepare('/goal')).toBeUndefined(); });
    expect(mode.current).toBe('goal');
    render(false);
    expect(mode.current).toBeUndefined();
    expect(mode.prepare('/plan task')).toEqual({ text: '/plan task', mode: undefined, planMode: undefined });
    render(true);
    expect(mode.prepare('task')).toEqual({ text: 'task', mode: undefined, planMode: false });
  } finally { act(() => root.unmount()); }
});
