// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { translate, type Language } from '../i18n';
import { DefaultBrowserAction } from './DefaultBrowserAction';
import { desktopOpenHost } from './transport';

afterEach(() => { vi.unstubAllGlobals(); });

it('switches local copy offline and lets users open preferences even when detection fails', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const element = document.createElement('div');
  const root = createRoot(element);
  const host = { ...desktopOpenHost, isDefault: vi.fn(async () => { throw Error('no registration'); }),
    requestDefault: vi.fn(async () => { throw Error('unavailable'); }) };
  const dismiss = vi.fn();
  const render = async (language: Language) => act(async () => {
    root.render(<DefaultBrowserAction host={host} t={key => translate(language, key)} dismiss={dismiss} />);
  });
  try {
    await render('zh');
    const button = element.querySelector('button')!;
    expect(button.disabled).toBe(false);
    await act(async () => button.click());
    expect(dismiss).not.toHaveBeenCalled();
    expect(host.requestDefault).toHaveBeenCalledOnce();
    const translations = new Set<string>();
    const messages = ['browser.isDefault', 'desktopOpen.copy', 'desktopOpen.failed', 'desktopOpen.tooLarge'] as const;
    for (const language of ['zh', 'ja', 'ru', 'en'] as const) {
      await render(language);
      expect(button.textContent).toBe(translate(language, 'browser.setDefault'));
      expect(element.querySelector('[role=alert]')?.textContent).toBe(translate(language, 'browser.defaultFailed'));
      translations.add(button.textContent!);
      for (const key of messages) {
        expect(translate(language, key)).not.toBe(key);
      }
    }
    expect(translations.size).toBe(4);
    expect(host.isDefault).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); }
});
