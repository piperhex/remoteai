// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useComputerCandidates } from '../../../../../shared/chat/useComputerCandidates';
import { remoteComputerFixtures } from '../../../../../shared/testing/remoteComputers';
import type { LoadRemoteComputers } from '../../../../../shared/conversation/computerReferences';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const root = createRoot(document.createElement('div'));
let result: ReturnType<typeof useComputerCandidates>;
function Fixture({ load, connected = true }: { load: LoadRemoteComputers; connected?: boolean }) {
  result = useComputerCandidates({ active: true, connected, load });
  return null;
}
afterEach(() => { act(() => root.render(null)); });

it('drops another host’s pending results and never offers its targets after switching hosts', async () => {
  let finish!: (items: typeof remoteComputerFixtures) => void;
  const first = vi.fn(() => new Promise<typeof remoteComputerFixtures>(resolve => { finish = resolve; }));
  const second = vi.fn(async () => [remoteComputerFixtures[1]]);
  await act(async () => root.render(<Fixture load={first} />));
  expect(result.loading).toBe(true);
  await act(async () => root.render(<Fixture load={second} />));
  await act(async () => finish([remoteComputerFixtures[0]]));
  expect(result.items).toEqual([remoteComputerFixtures[1]]);
  await act(async () => root.render(<Fixture load={second} connected={false} />));
  expect(result.items).toEqual([]);
});
