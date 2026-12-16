import { expect, it, vi } from 'vitest';
import { markdownFilename, readMarkdown } from '../../../../../shared/notes/markdownFiles';
import { maxNoteBytes, titleLimit } from '../../../../../shared/notes/model';

const signal = new AbortController().signal;

function file(name: string, content: string | Uint8Array) {
  const data = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  return { name, size: data.length, read: vi.fn(async () => data) };
}

it('imports UTF-8, allows empty documents and preserves line endings, trailing spaces and front matter', async () => {
  const markdown = '---\r\ntags: [摄影]\r\n---\r\n# 日出 🌅  \r\n## Checklist\r\n';
  const files = [file('行程.初稿.MD', '\ufeff' + markdown), file('empty.Markdown', '')];
  expect(await readMarkdown(files, signal)).toEqual([
    { title: '行程.初稿', markdown }, { title: 'empty', markdown: '' },
  ]);
  const [long] = await readMarkdown([file('C:\\folder\\' + '字'.repeat(180) + '.md', '')], signal);
  expect(long.title).toEqual('字'.repeat(titleLimit));
});

it('refuses unsupported and oversized batches before reading a single file', async () => {
  const valid = file('valid.md', 'ok');
  const other = file('ignored.md.zip', 'no');
  await expect(readMarkdown([valid, other], signal)).rejects.toMatchObject({ issue: 'fileType' });
  await expect(readMarkdown([valid, { ...valid, size: maxNoteBytes }], signal))
    .rejects.toMatchObject({ issue: 'importLimit' });
  const cancelled = new AbortController();
  cancelled.abort();
  expect(await readMarkdown([valid], cancelled.signal)).toEqual([]);
  expect(valid.read).not.toHaveBeenCalled();
  expect(other.read).not.toHaveBeenCalled();
});

it('rejects undecodable bytes, binary data and truncated reads without silently replacing text', async () => {
  const partial = { ...file('partial.md', 'incomplete'), size: 32 };
  for (const invalid of [file('bad.md', Uint8Array.of(255)), file('zero.md', 'a\0b'), partial]) {
    await expect(readMarkdown([file('first.md', 'ok'), invalid], signal))
      .rejects.toMatchObject({ issue: 'importFailed' });
  }
});

it('exports one portable Markdown filename and never leaks a path or cuts a code point', () => {
  expect(markdownFilename(' 行程.MD ')).toBe('行程.md');
  expect(markdownFilename('COM1')).toBe('_COM1.md');
  expect(markdownFilename('a/b\\c:d*')).toBe('a_b_c_d_.md');
  expect(markdownFilename('  ')).toMatch(/^.+\.md$/);
  const long = markdownFilename('🚶'.repeat(128));
  expect(Buffer.byteLength(long, 'utf8')).toBeLessThanOrEqual(255);
  expect(long).toMatch(/^🚶+\.md$/u);
});
