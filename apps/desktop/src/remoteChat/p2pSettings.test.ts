import { expect, it } from 'vitest';
import {
  allowsFamily, candidateAddresses, candidateIp, effectiveProtocols,
} from '../../../../shared/remote-chat/p2pSettings';
import { p2pFixture } from '../../../../shared/remote-chat/testing/p2pFixture';
import { TcpCandidates } from '../../../../shared/remote-chat/tcp/candidates';

it('normalizes only unicast IP literals, with no octal, scoped, or IPv4-mapped aliases', () => {
  expect(candidateIp(' 10.8.0.2 ')).toBe('10.8.0.2');
  expect(candidateIp('2001:0DB8:0000:0000:0000:0000:0000:0007')).toBe('2001:db8::7');
  expect(candidateIp('FD00::1')).toBe('fd00::1');
  expect(candidateIp('fe80::1')).toBe('fe80::1');
  for (const ip of ['192.168.0.3:1234', '10.0.1', '1.1.1.256', '192.168.01.1', '0.0.0.0', '127.8.0.1',
    '0x7f.0.0.1', '224.0.0.1', '255.255.255.255', 'localhost', 'ftp://10.0.0.1', 'fd00::1%eth0',
    '::', '::1', 'ff02::1', '::ffff:192.168.0.1', '::FFFF:c0a8:1', 'fd00::12345', 'fd00::2::4', '[fd00::1]']) {
    expect(candidateIp(ip), ip).toBeUndefined();
  }
});

it('intersects family, protocol, method and address preferences without discarding saved rules', () => {
  const store = p2pFixture(false, 4);
  const { settings, candidates: [v4, other, v6] } = store.read();
  const linkLocal = store.read().candidates[3];
  expect(effectiveProtocols(settings, v4)).toBe('all');
  expect(effectiveProtocols(settings, v6)).toBe('all');
  expect(effectiveProtocols(settings, linkLocal)).toBe('udp');
  expect(effectiveProtocols({ ...settings, webRtc: false }, linkLocal)).toBeUndefined();
  expect(effectiveProtocols({ ...settings, nativeTcp: false, easyTier: false }, v4)).toBe('udp');
  expect(effectiveProtocols({ ...settings, webRtc: false, easyTier: false }, v4)).toBe('tcp');
  store.edit({ kind: 'address', ip: v4.ip, protocol: 'udp' });
  store.edit({ kind: 'exclude', ip: other.ip, excluded: true });
  const tcp = store.edit({ kind: 'protocol', protocol: 'tcp' });
  expect(effectiveProtocols(tcp, other)).toBeUndefined();
  expect(effectiveProtocols(tcp, v4)).toBeUndefined();
  expect(effectiveProtocols(tcp, v6)).toBe('tcp');
  const v4Only = store.edit({ kind: 'family', family: 'ipv4' });
  expect(effectiveProtocols(v4Only, v6)).toBeUndefined();
  const both = store.edit({ kind: 'protocol', protocol: 'all' });
  expect(effectiveProtocols(both, v4)).toBe('udp');
  expect(effectiveProtocols(store.edit({ kind: 'family', family: 'ipv6' }), v4)).toBeUndefined();
  expect(effectiveProtocols(store.edit({ kind: 'reset' }), v4)).toBe('all');
  expect(allowsFamily(undefined, true)).toBe(true);
});

it('filters TCP candidates before the address budget, including discovery and IPv6 aliases', () => {
  for (const family of ['all', 'ipv4', 'ipv6'] as const) {
    const candidates = new TcpCandidates(['2001:db8::7', '10.0.0.8'], family);
    for (const kind of ['local', 'mapped'] as const) {
      for (const host of ['10.0.0.8', '2001:0DB8:0:0:0:0:0:7', '::ffff:10.0.0.8', '::ffff:0a00:0008',
        '10.0.0.9', '2001:db8::9']) {
        candidates.add({ host, port: 57000 }, kind);
      }
    }
    const result = candidates.values().map(({ host }) => host);
    expect(result).toEqual(family === 'all' ? ['10.0.0.9', '2001:db8::9']
      : family === 'ipv4' ? ['10.0.0.9'] : ['2001:db8::9']);
  }
});

it('deduplicates observed IPs while retaining routes and applying the exit rule independently of its sources', () => {
  const store = p2pFixture(false);
  const { candidates } = store.read();
  const [lan, vpn, v6] = candidates;
  const ip = '203.0.113.7';
  const addresses = candidateAddresses(candidates, [
    { ip, source: lan.ip, protocol: 'udp' }, { ip, source: lan.ip, protocol: 'udp' },
    { ip, source: vpn.ip, protocol: 'udp' },
    { ip: '2001:0DB8:aa:1234:0:0:0:7', source: v6.ip, protocol: 'udp' },
    { ip: 'host.invalid', source: lan.ip, protocol: 'udp' },
  ]);
  expect(addresses.size).toBe(4);
  expect(addresses.get(v6.ip)?.local).toBe(v6);
  expect(addresses.get(v6.ip)?.routes.size).toBe(1);
  const exit = addresses.get(ip)!;
  expect(exit.routes).toEqual(new Map([[lan.ip, new Set(['udp'])], [vpn.ip, new Set(['udp'])]]));
  for (const item of candidates) store.edit({ kind: 'exclude', ip: item.ip, excluded: true });
  const settings = store.read().settings;
  expect(candidates.every(item => !effectiveProtocols(settings, item))).toBe(true);
  expect(effectiveProtocols(settings, exit)).toBe('udp');
  expect(effectiveProtocols(store.edit({ kind: 'address', ip, protocol: 'tcp' }), exit)).toBeUndefined();
  expect(effectiveProtocols(store.edit({ kind: 'address', ip, protocol: 'all' }), exit)).toBe('udp');
  expect(effectiveProtocols(store.edit({ kind: 'exclude', ip, excluded: true }), exit)).toBeUndefined();
  expect(effectiveProtocols(store.edit({ kind: 'exclude', ip, excluded: false }), exit)).toBe('udp');
});
