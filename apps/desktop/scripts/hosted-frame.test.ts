// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { browserDocument } from '@remoteai/mind-elixir/browser.js';
import { hostedFrame, hostedFrameNonce } from '../../../shared/file-preview/hostedFrame';
import { frameDocument } from '../../../shared/file-preview/office/frameDocument';

const nonce = 'ogf2pFiAJHSRpQ-k4QE_8w';
const marker = document.createElement('meta');
marker.name = 'remoteai-frame-script';
afterEach(() => marker.remove());

it('adds the response nonce to bundled frame scripts while keeping the child policies intact', () => {
  const map = browserDocument('/assets/mind-map/runtime-0_a-b.js');
  const office = ['docx', 'pptx', 'presentation'].map(type => frameDocument({
    url: location.origin + '/assets/office/office-' + type + '-a_bc-D.js',
  }));
  for (const html of [map, ...office]) expect(hostedFrame(html)).toBe(html);
  marker.nonce = nonce;
  document.head.append(marker);
  for (const html of [map, ...office]) {
    const result = hostedFrame(html);
    expect(result).toContain('<script nonce="' + nonce + '" src="' + location.origin + '/assets/');
    expect(result.replace(' nonce="' + nonce + '"', '')).toBe(html);
  }
});

it('does not grant the nonce to other URLs or accept an invalid marker', () => {
  marker.nonce = nonce;
  document.head.append(marker);
  for (const path of ['https://other.invalid/assets/mind-map/runtime-x.js', '/assets/office/other.js',
    '/assets/office/office-pptx-x.js?next=1', '/assets/mind-map/../other/runtime-x.js', '/assets/app.js']) {
    const html = browserDocument(path);
    expect(hostedFrame(html)).toBe(html);
  }
  marker.nonce = '" invalid';
  const html = browserDocument('/assets/mind-map/runtime-a.js');
  expect(hostedFrame(html)).toBe(html);
});

it('only grants the hosted nonce to the local content-hashed workbook editor', () => {
  const path = '/assets/workbooks/editor-0123456789abcdef.js';
  const url = location.origin + path;
  expect(hostedFrameNonce(url)).toBeUndefined();
  marker.nonce = nonce;
  document.head.append(marker);
  expect(hostedFrameNonce(url)).toBe(nonce);
  for (const src of ['https://other.invalid' + path, url + '?next=1', url + '#script',
    location.origin + '/assets/workbooks/editor.js', url.replace('0123', '../'), url.replace('0123', 'zzzz')]) {
    expect(hostedFrameNonce(src)).toBeUndefined();
  }
  marker.nonce = '" invalid';
  expect(hostedFrameNonce(url)).toBeUndefined();
});
