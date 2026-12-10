import type { Page } from '@playwright/test';

export function mockDesktopFileActions(page: Page) {
  return page.addInitScript(() => {
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: {
      transformCallback: () => 1,
      invoke: async (command: string, payload: { request?: { target: { path: string }; action: { type: string } } }) => {
        if (command === 'codex_gui_file_applications') return [{ id: 'vscode', name: 'VS Code', kind: 'editor' }];
        if (command === 'codex_gui_file_action' && payload.request) {
          document.body.dataset.fileAction = JSON.stringify(payload.request);
          return { path: payload.request.target.path, saved: false };
        }
      },
    } });
  });
}
