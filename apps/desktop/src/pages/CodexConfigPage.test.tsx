// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TestUi } from '../../scripts/testing/TestUi';
import { CodexConfigEditor } from '../../../../shared/codex-config/CodexConfigEditor';
import { agentHubCodexConfig } from '../api/codexConfig';
import { CODEX_CONFIG_TOPBAR_ID, CodexConfigPage } from './CodexConfigPage';

const backend = vi.hoisted(() => ({ invoke: vi.fn(), loadAppSettings: vi.fn() }));
vi.mock('../api/backend', () => ({ ...backend, hasLocalBackend: true }));

let container: HTMLDivElement;
let root: Root;
let guiModel = 'hub-model';
const homes = [
  { id: 'default', path: 'C:/Users/demo/.codex', enabled: true },
  { id: 'codex-gui', path: 'D:/AgentHub/.codex', enabled: false },
];

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }));
  const original = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => original(element));
  guiModel = 'hub-model';
  backend.loadAppSettings.mockResolvedValue({ codexHomes: homes });
  backend.invoke.mockImplementation(async (command: string, args?: { homeId: string }) => {
    if (command === 'read_admin_model_names') return [];
    if (command !== 'read_codex_config_document') throw new Error(command);
    const model = args?.homeId === 'codex-gui' ? guiModel : 'external-model';
    return { content: `model = "${model}"`, revision: model, values: { model }, error: null };
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const render = (hub: boolean) => act(async () => root.render(<TestUi>
  <section hidden={hub}>
    <div id={CODEX_CONFIG_TOPBAR_ID} />
    <CodexConfigPage active={!hub} />
  </section>
  {hub && <article><CodexConfigEditor client={agentHubCodexConfig} /></article>}
</TestUi>));

it('keeps the tools page selection separate and reloads the built-in document on returning', {
  timeout: 15_000,
}, async () => {
  const selector = () => container.querySelector<HTMLInputElement>(`#${CODEX_CONFIG_TOPBAR_ID} input`)!;
  const model = (scope: string) => container.querySelector<HTMLInputElement>(
    `${scope} input[aria-label="默认模型"]`)!.value;
  await render(false);
  expect(selector().getAttribute('role')).toBe('combobox');
  expect(model('section')).toBe('external-model');
  await render(true);
  expect(container.querySelector('article input[aria-label="配置目录"]')).toHaveProperty('readOnly', true);
  expect(model('article')).toBe('hub-model');
  expect(backend.loadAppSettings).toHaveBeenCalledTimes(1);
  await render(false);
  expect(model('section')).toBe('external-model');
  await act(async () => selector().dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
  const builtIn = document.querySelector<HTMLElement>('.ant-select-item-option[title="内置 Codex GUI"]')!;
  await act(async () => builtIn.click());
  expect(model('section')).toBe('hub-model');
  await render(true);
  guiModel = 'updated-hub-model';
  await render(false);
  expect(model('section')).toBe('updated-hub-model');
});
