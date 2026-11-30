// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ hosted: true, invoke: vi.fn() }));
vi.mock('../../../../shared/platform/localBackend', () => ({
  get isHostedWebApp() { return fixture.hosted; }, invoke: fixture.invoke,
}));
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=';
let helper: typeof import('../../../../shared/platform/hostedImages');
let root: Root | undefined;
let container: HTMLDivElement;
beforeEach(async () => {
  vi.resetModules(); vi.clearAllMocks(); fixture.hosted = true;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fixture.invoke.mockResolvedValue(png);
  helper = await import('../../../../shared/platform/hostedImages');
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined; container?.remove(); vi.unstubAllGlobals();
});

it('withholds external URLs and deduplicates current-client requests including cache hits', async () => {
  expect(helper.immediateImageSource('https://images.example/test.png')).toBeUndefined();
  const first = helper.loadHostedImage('https://images.example/test.png');
  const second = helper.loadHostedImage('https://images.example/test.png');
  expect(await first).toBe(png); expect(await second).toBe(png);
  expect(await helper.loadHostedImage('https://images.example/test.png')).toBe(png);
  expect(fixture.invoke).toHaveBeenCalledExactlyOnceWith('hosted_image_load', { url: 'https://images.example/test.png' });
});

it('preserves native and standalone Web behavior without issuing hosted requests', async () => {
  fixture.hosted = false;
  const url = 'https://images.example/test.svg';
  expect(helper.immediateImageSource(url)).toBe(url);
  expect(await helper.loadHostedImage(url)).toBe(url);
  expect(fixture.invoke).not.toHaveBeenCalled();
});

it('rejects URL credentials, active input and active or oversized backend replies', async () => {
  for (const source of ['https://user:password@example.com/image', 'data:image/svg+xml;base64,PHN2Zz4=',
    'javascript:alert(1)', 'file:///C:/private.png']) {
    expect(helper.immediateImageSource(source)).toBeUndefined();
    await expect(helper.loadHostedImage(source)).rejects.toThrow();
  }
  expect(fixture.invoke).not.toHaveBeenCalled();
  for (const reply of ['https://external.example/image.png', 'data:image/svg+xml;base64,PHN2Zz4=',
    `data:image/png;base64,iVBORw0KGgo${'A'.repeat(15 * 1024 * 1024)}`]) {
    fixture.invoke.mockResolvedValueOnce(reply);
    await expect(helper.loadHostedImage(`https://images.example/${fixture.invoke.mock.calls.length}`)).rejects.toThrow();
  }
});

it('bounds concurrent fetches and queued requests, and releases slots after failure', async () => {
  const complete: Array<(image: string) => void> = [];
  fixture.invoke.mockImplementation(() => new Promise(resolve => { complete.push(resolve); }));
  const loads = Array.from({ length: 64 }, (_, index) => helper.loadHostedImage(`https://images.example/${index}`));
  expect(fixture.invoke).toHaveBeenCalledTimes(4);
  await expect(helper.loadHostedImage('https://images.example/overflow')).rejects.toThrow();
  for (let index = 0; index < loads.length; index++) {
    complete[index](png); await loads[index]; await Promise.resolve();
  }
  expect(fixture.invoke).toHaveBeenCalledTimes(64);
});

it('never inserts an external src while loading, ignores stale responses, and shows failure fallbacks', async () => {
  const { HostedImage } = await import('../../../../shared/platform/useHostedImage');
  let finish!: (value: string) => void;
  fixture.invoke.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(<HostedImage src="https://images.example/first" fallback={<span>Fallback</span>} />));
  expect(container.querySelector('img')).toBeNull();
  await act(async () => root!.render(<HostedImage src={png} />));
  await act(async () => finish(png));
  expect(container.querySelector('img')!.src).toBe(png);
  fixture.invoke.mockRejectedValueOnce(new Error('Offline'));
  const failed = vi.fn();
  await act(async () => root!.render(<HostedImage src="https://images.example/failure"
    onError={failed} fallback={<span>Fallback</span>} />));
  expect(container.querySelector('img')).toBeNull(); expect(failed).toHaveBeenCalledOnce();
  expect(container.textContent).toBe('Fallback');
});

it('routes provided conversation thumbnails through the same client loader', async () => {
  const { useImageSource } = await import('../../../../shared/conversation/useImageSource');
  let finish!: (value: string) => void;
  fixture.invoke.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  function Preview() {
    const image = useImageSource('./local.png', 'https://images.example/thumbnail.png');
    return image.url ? <img src={image.url} /> : null;
  }
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(<Preview />));
  expect(container.querySelector('img')).toBeNull();
  expect(fixture.invoke).toHaveBeenCalledExactlyOnceWith('hosted_image_load', {
    url: 'https://images.example/thumbnail.png',
  });
  await act(async () => finish(png));
  expect(container.querySelector('img')!.src).toBe(png);
});
