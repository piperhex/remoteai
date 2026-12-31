import { expect, it, vi } from 'vitest';
import { maxPresentationBytes, presentationMime } from '../../../../../shared/file-preview/office/format';
import { translateMessage } from '../../../../../shared/localization/messages';
import { copyFilename, presentationIssue, presentationMiB } from '../../../../../shared/presentation/files';
import { savePresentationCopy } from '../../../../../shared/presentation/browserFiles';

const downloadBlob = vi.hoisted(() => vi.fn());
vi.mock('../../../../../shared/remote-chat/views/fileDownloadTarget', () => ({ downloadBlob }));

it('accepts legacy and modern slide decks up to the same editor limit, checking before any file read', () => {
  for (const name of ['deck.ppt', '计划.PpTx', '発表.PPT']) {
    expect(presentationIssue({ name, size: maxPresentationBytes })).toBeUndefined();
    expect(presentationIssue({ name, size: maxPresentationBytes + 1 })).toBe('client.presentations.tooLarge');
    for (const size of [-1, 0, NaN, 1.5]) {
      expect(presentationIssue({ name, size })).toBe('client.presentations.invalid');
    }
  }
  for (const name of ['draft', 'image.svg', 'file.ppt.exe', 'test.pptx.html']) {
    expect(presentationIssue({ name, size: 1 })).toBe('client.presentations.invalid');
  }
});

it('saves a bounded .pptx basename with exactly the selected bytes and no authority to write to a path', async () => {
  expect(copyFilename('../exports/汇报.ppt')).toBe('汇报.pptx');
  expect(copyFilename('C:\\old\\NUL.PpTx')).toBe('_NUL.pptx');
  expect(copyFilename('  Next steps  ')).toBe('Next steps.pptx');
  expect(copyFilename('議'.repeat(180) + '.ppt')).toMatch(/^議+\.pptx$/);
  expect(Buffer.byteLength(copyFilename('議'.repeat(180) + '.ppt'))).toBeLessThanOrEqual(255);
  const backing = new Uint8Array([0xff, 0x50, 0x4b, 3, 4, 1, 0xaa]);
  await expect(savePresentationCopy('unsafe.pptx', backing)).rejects.toThrow();
  expect(downloadBlob).not.toHaveBeenCalled();
  const document = backing.subarray(1, 6);
  expect(await savePresentationCopy('/tmp/版本.PPT', document)).toBe(true);
  expect(downloadBlob).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), '版本.pptx');
  const [file] = downloadBlob.mock.calls[0] as [Blob];
  expect(file.type).toBe(presentationMime);
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(document);
});

it('ships presentation actions and formatted feedback for every released client language', () => {
  for (const locale of ['en', 'zh', 'ru', 'ja'] as const) {
    for (const action of ['title', 'name', 'open', 'new', 'untitled', 'hint', 'invalid', 'tooLarge',
      'discard', 'discardHint', 'discardAction', 'saveCopy', 'import', 'search', 'empty', 'select',
      'noResults', 'localOnly', 'confirmDelete', 'loadFailed', 'changed', 'saveChanges', 'saveChangesHint',
      'export', 'exportFailed'] as const) {
      const label = translateMessage(locale, `client.presentations.${action}`,
        { size: presentationMiB, name: 'Plan.pptx' });
      expect(label).not.toMatch(/client\.presentations\.|\{size\}|\{name\}/);
      if (action === 'tooLarge') expect(label).toContain(String(presentationMiB));
      if (action === 'confirmDelete') expect(label).toContain('Plan.pptx');
    }
  }
});
