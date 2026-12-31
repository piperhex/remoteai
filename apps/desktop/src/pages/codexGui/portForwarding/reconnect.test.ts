import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PortForwardingService } from '../../../../../../shared/port-mapping/service';
import { mappingConfig } from '../../../../../../shared/port-mapping/settings';
import type { MappingTunnelOptions } from '../../../../../../shared/port-mapping/types';

const target = { remotePort: 3000, localPort: 13000 };
const flush = () => vi.advanceTimersByTimeAsync(0);
const cleanup: Array<() => void> = [];
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  cleanup.splice(0).forEach(stop => stop());
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function fixture() {
  const options: MappingTunnelOptions[] = [];
  const close = vi.fn(async () => {});
  const bind = vi.fn(async (_id: string, url: string) => url);
  const closeResource = vi.fn(async (_id: string) => {});
  let sequence = 0;
  const openResource = vi.fn(async (_url: string) => 'resource-' + ++sequence);
  const service = new PortForwardingService({ openResource, closeResource, link: vi.fn() }, [],
    { resumeOnDisconnect: true, createId: () => 'mapping', createTunnel: (_, value) => {
      options.push(value);
      return { resolve: bind, close };
    } });
  cleanup.push(service.dispose);
  const id = service.save(target);
  service.setConnected(true);
  return { service, id, options, openResource, closeResource, bind, close };
}

it('waits for the old listener to close and coalesces fast reconnects without accepting old failures', async () => {
  const { service, id, close, openResource, options } = fixture();
  await service.start(id);
  let finish!: () => void;
  close.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  for (let n = 0; n < 3; n++) { service.setConnected(false); service.setConnected(true); }
  await flush();
  expect(openResource).toHaveBeenCalledOnce();
  finish(); await flush();
  expect(openResource).toHaveBeenCalledTimes(2);
  options[0].onClosed(); await vi.advanceTimersByTimeAsync(30_000);
  expect(close).toHaveBeenCalledOnce();
  expect(openResource).toHaveBeenCalledTimes(2);
  expect(service.snapshot()[0].status).toBe('running');
});

it.each(['stop', 'remove', 'remote deletion', 'dispose'])('cancels a pending retry on %s', async action => {
  const { service, id, options, openResource } = fixture();
  await service.start(id);
  options[0].onClosed(); await flush();
  expect(vi.getTimerCount()).toBe(1);
  if (action === 'stop') await service.stop(id);
  if (action === 'remove') await service.remove(id);
  if (action === 'remote deletion') service.applySaved([]);
  if (action === 'dispose') { service.dispose(); service.activate(); }
  expect(vi.getTimerCount()).toBe(0);
  service.setConnected(false); service.setConnected(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(openResource).toHaveBeenCalledOnce();
});

it('does not repeatedly start a mapping whose first activation failed', async () => {
  const { service, id, openResource } = fixture();
  openResource.mockRejectedValueOnce(new Error('unreachable'));
  await service.start(id);
  expect(service.snapshot()[0]).toMatchObject({ status: 'error', enabled: false });
  service.setConnected(false); service.setConnected(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(openResource).toHaveBeenCalledOnce();
});

it('reports a busy port during recovery, then clears the warning when the port is free', async () => {
  const { service, id, bind, openResource, closeResource } = fixture();
  await service.start(id);
  service.setConnected(false);
  const reason = '本地端口已被占用，请换一个端口。';
  bind.mockRejectedValueOnce(new Error(reason));
  service.setConnected(true);
  await flush();
  expect(service.snapshot()[0]).toMatchObject({ enabled: true, error: reason });
  expect(closeResource).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(openResource).toHaveBeenCalledTimes(3);
  expect(service.snapshot()[0]).toMatchObject({ enabled: true, status: 'running', error: undefined });
});

it('honours a stop during delayed listener shutdown even if the connection has already returned', async () => {
  const { service, id, close, openResource } = fixture();
  await service.start(id);
  let finish!: () => void;
  close.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  service.setConnected(false);
  service.setConnected(true);
  const stopped = service.stop(id);
  finish(); await stopped;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(service.snapshot()[0]).toMatchObject({ enabled: false, status: 'stopped' });
  expect(openResource).toHaveBeenCalledOnce();
});

it('keeps viewers of the same saved mapping independent across reconnects and stops', async () => {
  const first = fixture();
  const second = fixture();
  await Promise.all([first.service.start(first.id), second.service.start(second.id)]);
  first.service.setConnected(false);
  await flush();
  expect(second.service.snapshot()[0]).toMatchObject({ status: 'running', enabled: true });
  expect(second.close).not.toHaveBeenCalled();
  await second.service.stop(second.id);
  first.service.setConnected(true);
  await flush();
  second.service.applySaved(first.service.snapshot().map(mappingConfig));
  second.service.setConnected(false); second.service.setConnected(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(first.service.snapshot()[0]).toMatchObject({ status: 'running', enabled: true });
  expect(first.openResource).toHaveBeenCalledTimes(2);
  expect(second.service.snapshot()[0]).toMatchObject({ status: 'stopped', enabled: false });
  expect(second.openResource).toHaveBeenCalledOnce();
});

it('recovers with the latest synced target without enabling a new or previously stopped mapping', async () => {
  const { service, id, openResource, options } = fixture();
  await service.start(id);
  expect(mappingConfig(service.snapshot()[0])).not.toHaveProperty('enabled');
  service.setConnected(false); await flush();
  const replacement = { id, remoteHost: '::1', localPort: 18080, remotePort: 8080, protocol: 'udp' as const };
  service.applySaved([replacement, { id: 'new', ...target }]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(openResource).toHaveBeenCalledOnce();
  service.setConnected(true); await flush();
  expect(openResource).toHaveBeenLastCalledWith('http://[::1]:8080');
  expect(options[1]).toMatchObject({ localPort: 18080, protocol: 'udp' });
  expect(service.snapshot().map(entry => entry.status)).toEqual(['running', 'stopped']);
});

it('recovers after a revoked listener and never overlaps slow opens or leaks a late resource', async () => {
  const { service, id, close, openResource, closeResource, options } = fixture();
  await service.start(id);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  close.mockRejectedValueOnce(new Error('lease expired'));
  options[0].onClosed(); await flush();
  expect(warn).toHaveBeenCalledOnce();
  expect(closeResource).toHaveBeenCalledWith('resource-1');
  let finish!: (id: string) => void;
  openResource.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(openResource).toHaveBeenCalledTimes(2);
  await service.stop(id);
  finish('late'); await vi.advanceTimersByTimeAsync(60_000);
  expect(closeResource).toHaveBeenCalledWith('late');
  expect(close).toHaveBeenCalledTimes(2);
  expect(openResource).toHaveBeenCalledTimes(2);
  expect(service.snapshot()[0]).toMatchObject({ status: 'stopped', enabled: false });
});
