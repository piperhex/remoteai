import { expect, test } from '@playwright/test';
import { mindMapHTML } from '@remoteai/mind-elixir/document.js';

test('unselected image nodes share a preview and update when the local inventory changes', async ({ page }) => {
  const hash = '1'.repeat(64);
  const file = { hash, mime: 'image/png', name: 'sketch.png', size: 3 * 1024 * 1024 };
  const otherPhoto = { ...file, hash: '2'.repeat(64), name: 'detail.png' };
  const documentFile = { ...file, hash: '3'.repeat(64), mime: 'application/pdf', name: 'brief.pdf' };
  const data = {
    type: 'render', dark: false, size: 14, cloud: false, labels: { title: 'Map' },
    state: { status: 'local', have: [] as string[], replicas: {} },
    tree: { id: 'root', topic: 'Plan', children: [
      { id: 'first', topic: 'Photos', files: [otherPhoto, file] },
      { id: 'second', topic: 'Sketch', files: [file] },
      { id: 'brief', topic: 'Brief', files: [documentFile] },
    ] },
  };
  await page.setContent('<iframe title="map" width="850" height="540"></iframe><output>0</output>');
  await page.evaluate(({ data, html }) => {
    const iframe = document.querySelector('iframe')!;
    const count = document.querySelector('output')!;
    window.addEventListener('message', event => {
      if (event.source !== iframe.contentWindow) return;
      if (event.data.type === 'ready') iframe.contentWindow!.postMessage(data, '*');
      if (event.data.type === 'preview') count.value = String(Number(count.value) + 1);
    });
    iframe.srcdoc = html;
  }, { data, html: mindMapHTML });

  const editor = page.frameLocator('iframe');
  const images = editor.locator('.me-tpc > img');
  await expect(images).toHaveCount(2);
  await expect(editor.locator('[data-nodeid="mefirst"] .icons')).toHaveText('+1');
  await expect(editor.locator('[data-nodeid="mebrief"] img')).toHaveCount(0);
  await expect(page.locator('output')).toHaveText('0');
  const update = { ...data, tree: null, state: { ...data.state, have: [hash] } };
  await page.evaluate(state => document.querySelector('iframe')!.contentWindow!.postMessage(state, '*'), update);
  await expect(page.locator('output')).toHaveText('1');
  await editor.locator('[data-nodeid="mesecond"]').click();
  const source = await page.evaluate(hash => {
    const url = document.createElement('canvas').toDataURL('image/png');
    document.querySelector('iframe')!.contentWindow!.postMessage({ type: 'preview', hash, url }, '*');
    return url;
  }, hash);
  await expect(editor.locator('footer')).toBeHidden();
  for (const image of [images.first(), images.last()]) {
    await expect(image).toHaveAttribute('src', source);
  }
  await expect(page.locator('output')).toHaveText('1');
});
