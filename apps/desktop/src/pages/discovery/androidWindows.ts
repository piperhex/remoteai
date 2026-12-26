import { listen } from '@tauri-apps/api/event';
import { invoke, isDesktopApp } from '../../../../../shared/platform/localBackend';
import { BrowserDriver } from '../../../../../shared/android-display/windows/browser';
import type { Reader } from '../../../../../shared/android-display/protocol';
import type { Driver, Layout } from '../../../../../shared/android-display/windows/types';

interface NativeNotice { scope: string; id: string; prompt?: string }

function nativeDriver(scope: string, openMain: () => void): Driver {
  const driver: Driver = {
    native: true, local: scope === 'local', openMain,
    focusMain: () => { void invoke('show_dashboard_from_bubble').catch(() => window.focus()); },
    run: async (actor, action, areas) => {
      const docks = action.kind === 'drag' ? areas.map(({ screenX, screenY, ...area }) => area) : [];
      return invoke<Layout>('android_workspace', { request: { actor, scope, action, docks } });
    },
    listen: events => {
      const bind = (name: string, callback: (id: string, prompt?: string) => void) =>
        listen<NativeNotice>('android-workspace-' + name, event => {
          if (event.payload.scope === scope) callback(event.payload.id, event.payload.prompt);
        });
      const handlers = [bind('close', events.close), bind('changed', events.change)];
      return () => handlers.forEach(handler => void handler.then(stop => stop()));
    },
  };
  return driver;
}

/** Hosted dashboards and browser previews load the same player entry as Tauri. */
export function browserAndroidDriver(openMain: () => void) {
  return new BrowserDriver('/android-display.html', openMain);
}

function desktopDriver(group: string, openMain: () => void): Driver {
  if (!isDesktopApp) return browserAndroidDriver(openMain);
  return nativeDriver(group, openMain);
}

export const androidWindows = { driver: desktopDriver };

export const nativeReader = async (reader: Reader) =>
  new Uint8Array(await invoke<ArrayBuffer>('android_display_read', { reader }));
