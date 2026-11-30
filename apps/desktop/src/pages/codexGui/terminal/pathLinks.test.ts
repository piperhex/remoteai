import { describe, expect, it, vi } from 'vitest';
import { terminalPaths, terminalPathLinks, isTerminalPath } from '../../../../../../shared/terminal/pathLinks';
import { terminalPathDirectory } from '../../../../../../shared/terminal/pathFiles';
import { createGuiToolsClient } from '../../../../../../shared/remote-chat/guiTools';
import type { Terminal } from '@xterm/xterm';

describe('terminal output paths', () => {
  it.each([
    ['Info Patching F:\\projects\\remoteai\\apps\\csw.exe with bundle type', 'F:\\projects\\remoteai\\apps\\csw.exe'],
    ['Running candle for "F:\\\\projects\\\\remoteai\\\\installer.wxs"', 'F:\\projects\\remoteai\\installer.wxs'],
    ['produce F:\\release\\Remote AI_2.4.5_x64_en-US.msi', 'F:\\release\\Remote AI_2.4.5_x64_en-US.msi'],
    ['"C:\\Program Files\\Remote AI"', 'C:\\Program Files\\Remote AI'],
    ['error (/home/user/src/main.rs:42:8)', '/home/user/src/main.rs'],
    ['PS C:\\> ', 'C:\\'],
    ['ls /', '/'],
    ['file: /home/user/LICENSE', '/home/user/LICENSE'],
    ['output \\notes relative', undefined],
    ['share \\\\server\\share\\build\\app.exe', '\\\\server\\share\\build\\app.exe'],
    ['at /tmp/a(b)/file.txt.', '/tmp/a(b)/file.txt'],
    ['https://example.com/path/file.txt', undefined],
  ])('recognizes %s', (line, path) => {
    expect(terminalPaths(line).map(value => value.path)).toEqual(path ? [path] : []);
  });

  it('keeps multiple paths separate and excludes relative paths and URLs', () => {
    const text = '"C:\\a b\\file.txt" /tmp/readme.md https://example.com/x.ts ./relative.ts';
    expect(terminalPaths(text).map(value => value.path)).toEqual(['C:\\a b\\file.txt', '/tmp/readme.md']);
    for (const path of ['./relative', 'https://example.com/a', 'C:relative', '/a\0b', '/' + 'x'.repeat(4096)]) {
      expect(isTerminalPath(path)).toBe(false);
    }
  });

  it('maps wrapped paths across wide and surrogate-pair cells without joining hard line breaks', () => {
    const rows = [
      { text: ['中', '', '😀', '', ' ', 'C', ':', '\\', 'f', 'o', 'l', 'd'], wrapped: false },
      { text: ['e', 'r', '\\', 'a', '.', 't', 'x', 't'], wrapped: true },
      { text: ['n', 'e', 'x', 't'], wrapped: false },
    ];
    const terminal = { cols: 12, buffer: { active: { length: rows.length,
      getLine: (index: number) => rows[index] && ({ isWrapped: rows[index].wrapped,
        translateToString: () => rows[index].text.join(''), getCell: (x: number) => ({
          getWidth: () => rows[index].text[x] === '' ? 0 : 1,
          getChars: () => rows[index].text[x] ?? '',
        }) }),
    } } } as unknown as Terminal;
    const open = vi.fn();
    const [link] = terminalPathLinks(terminal, 2, open);
    expect(link.text).toBe('C:\\folder\\a.txt');
    expect(link.range).toEqual({ start: { x: 6, y: 1 }, end: { x: 8, y: 2 } });
    link.activate({ preventDefault: vi.fn() } as unknown as MouseEvent, link.text);
    expect(open).toHaveBeenCalledWith('C:\\folder\\a.txt');
    expect(terminalPathLinks(terminal, 3, open)).toEqual([]);
  });
});

it('resolves actual host metadata for files, folders and extensionless files through authenticated requests', async () => {
  const request = vi.fn(async () => ({ metadata: { name: 'LICENSE', path: 'C:\\LICENSE', directory: false } }));
  const client = createGuiToolsClient(request as Parameters<typeof createGuiToolsClient>[0]);
  expect(await terminalPathDirectory(client.terminal.files!, 'C:\\LICENSE')).toBe('C:\\');
  expect(request).toHaveBeenLastCalledWith({ operation: 'guiFileAction', target: {
    path: 'C:\\LICENSE', threadId: null }, action: { type: 'metadata' } });
  request.mockResolvedValue({ metadata: { name: 'folder.ext', path: '/tmp/folder.ext', directory: true } });
  expect(await terminalPathDirectory(client.terminal.files!, '/tmp/folder.ext')).toBe('/tmp/folder.ext');
  request.mockRejectedValue(new Error('Disconnected'));
  await expect(terminalPathDirectory(client.terminal.files!, '/missing')).rejects.toThrow('Disconnected');
});
