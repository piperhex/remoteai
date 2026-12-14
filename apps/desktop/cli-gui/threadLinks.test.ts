import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { activeSession, appendSwitch, rootSession } from '../../../shared/cli-gui/threadLinks';
import { ThreadLinks } from './threadLinks';

const codex = { engine: 'codex', id: 'codex-1' } as const;
const claude = { engine: 'claude', id: 'claude-1' } as const;
const gemini = { engine: 'gemini', id: 'gemini-1' } as const;
const first = { source: codex, target: claude, revision: 0, codexTurnId: 'first' };
const folders: string[] = [];
const index = 'thread-links-v1.json';

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'agenthub-link-'));
  folders.push(root);
  return { root, links: new ThreadLinks(root) };
}
afterEach(async () => {
  for (const directory of folders.splice(0)) {
    expect(relative(tmpdir(), directory)).toMatch(/^agenthub-link-[^\\/]+$/);
    await rm(directory, { recursive: true, force: true });
  }
});

it('serializes competing switches and reuses the same sessions after restart', async () => {
  const { root, links } = await setup();
  const [accepted, stale] = await Promise.allSettled([
    links.change(first, async () => undefined),
    links.change({ ...first, target: gemini }, async () => undefined),
  ]);
  expect(accepted.status).toBe('fulfilled');
  expect(stale.status).toBe('rejected');
  await links.change({ source: claude, target: gemini, revision: 2 }, async () => 2);
  const final = await links.change({ source: gemini, target: codex, revision: 3 }, async () => 1);
  expect(rootSession(final)).toEqual(codex);
  expect(activeSession(final)).toEqual(codex);
  expect(final.segments).toEqual([{ engine: 'codex', through: 'first' },
    { engine: 'claude', through: 2 }, { engine: 'gemini', through: 1 }, { engine: 'codex' }]);
  const restored = new ThreadLinks(root);
  expect(await restored.read()).toEqual([final]);
  await expect(restored.assertActive(claude, 4)).rejects.toThrow('busy');
  await expect(restored.assertActive(codex, 2)).rejects.toThrow('busy');
  await expect(restored.assertActive(codex, 4)).resolves.toBeUndefined();
  await expect(restored.assertActive({ engine: 'claude', id: 'other' }, 4)).rejects.toThrow('busy');
  expect(await readdir(root)).toEqual([index]);
  expect(JSON.parse(await readFile(join(root, index), 'utf8'))).toEqual([{
    sessions: { codex: 'codex-1', claude: 'claude-1', gemini: 'gemini-1' }, segments: final.segments,
  }]);
});

it('refuses existing chains, a replacement for a bound provider, stale sources and missing boundaries', () => {
  const link = appendSwitch([], first);
  expect(() => appendSwitch([link], { source: gemini, target: codex, revision: 0 }, 1)).toThrow('invalidRequest');
  expect(() => appendSwitch([link], { source: claude, target: { ...codex, id: 'new' }, revision: 2 }, 1))
    .toThrow('invalidRequest');
  expect(() => appendSwitch([link], { source: codex, target: gemini, revision: 2 })).toThrow('busy');
  expect(() => appendSwitch([link], { source: claude, target: gemini, revision: 2 })).toThrow('historyFailed');
  expect(() => appendSwitch([], { source: codex, target: codex, revision: 0 })).toThrow('invalidRequest');
});

it('never overwrites invalid data or moves a provider boundary backwards after an incomplete replay', async () => {
  const { root, links } = await setup();
  await links.change(first, async () => undefined);
  await links.change({ source: claude, target: gemini, revision: 2 }, async () => 7);
  const before = await links.change({ source: gemini, target: claude, revision: 3 }, async () => 4);
  await expect(links.change({ source: claude, target: codex, revision: 4 }, async () => 2))
    .rejects.toThrow('historyFailed');
  expect(await new ThreadLinks(root).read()).toEqual([before]);
  for (const invalid of ['[', JSON.stringify([before, before]), JSON.stringify([{ sessions: {},
    segments: [{ engine: 'other' }, { engine: 'codex' }] }])]) {
    await writeFile(join(root, index), invalid);
    await expect(new ThreadLinks(root).change(first, async () => undefined)).rejects.toThrow('historyFailed');
    expect(await readFile(join(root, index), 'utf8')).toBe(invalid);
  }
});
