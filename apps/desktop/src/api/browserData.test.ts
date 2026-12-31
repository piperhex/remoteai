import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserDataChannel } from '../../../../shared/browser/data/channel';
import { BrowserDataStore } from '../../../../shared/browser/data/store';
import { PasswordVault } from '../../../../shared/browser/data/vault';
import { browserRandom } from '../../../../shared/browser/data/crypto';
import {
  historyGroups, rangeStart, readBrowserDocument, type BrowserDocument, type BrowserRecord, type Visit,
} from '../../../../shared/browser/data/model';
import { addressSuggestions } from '../../../../shared/browser/addressSuggestions';
import { clearBrowserData } from '../../../../shared/browser/data/clear';
import { matchingPasswords, type PasswordFocus } from '../../../../shared/browser/data/passwordFocus';
import type { RememberedVaultKey } from '../../../../shared/browser/data/vaultKeyStorage';

const stops: (() => void)[] = [];
afterEach(() => { stops.splice(0).forEach(stop => stop()); vi.useRealTimers(); });
const memory = () => {
  const values = new Map<string, string>();
  return { values, getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); } };
};
const visit = (id: string, at = Date.now()): Visit => ({ id, at, kind: 'visit', title: id, url: `https://example.test/${id}` });
function server(retain: (entry: BrowserRecord) => boolean = () => true) {
  let document: BrowserDocument = { revision: 0, entries: [] };
  const channels: BrowserDataChannel[] = [];
  const connect = () => {
    const channel = new BrowserDataChannel(frame => {
      queueMicrotask(() => {
        const edit = frame.browserData as BrowserDocument | undefined;
        const accepted = !!edit && edit.revision === document.revision;
        if (accepted) document = { revision: document.revision + 1, entries: edit.entries.filter(retain) };
        const reply = { type: 'browser-data', id: frame.id, document, accepted };
        channel.receive(reply);
        if (accepted) channels.filter(other => other !== channel).forEach(other => other.receive(reply));
      }); return true;
    }, () => crypto.randomUUID());
    channels.push(channel); channel.ready(true); return channel;
  };
  return { connect, document: () => document };
}

describe('browser account data', () => {
  it('waits for a pushed document or reconnected session after a failed read', async () => {
    vi.useFakeTimers();
    const cloud = server(), channel = cloud.connect();
    const exchange = vi.spyOn(channel, 'exchange').mockRejectedValueOnce(new Error('unavailable'));
    const store = new BrowserDataStore('alice', memory(), channel);
    stops.push(store.start());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.snapshot().status).toBe('offline');
    expect(exchange).toHaveBeenCalledTimes(1);
    channel.receive({ type: 'browser-data', document: cloud.document() });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.snapshot()).toMatchObject({ hydrated: true, status: 'synced' });
    expect(exchange).toHaveBeenCalledTimes(1);
    channel.disconnect();
    channel.ready(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(exchange).toHaveBeenCalledTimes(2);
  });

  it('keeps a visit omitted by a slow server clock searchable through restart and retry', async () => {
    vi.useFakeTimers();
    const cloud = server(entry => entry.kind !== 'visit' || entry.at <= Date.now() - 100);
    const storage = memory(), channel = cloud.connect();
    const store = new BrowserDataStore('alice', storage, channel);
    const stop = store.start();
    stops.push(stop);
    await vi.advanceTimersByTimeAsync(0);
    const plain = visit('guide', Date.now() - 200);
    const url = plain.url + '?utm_source=chatgpt.com';
    const linked = { ...visit('linked'), title: plain.title, url };
    store.edit({ guide: plain, linked });
    await vi.advanceTimersByTimeAsync(0);
    expect(cloud.document()).toEqual({ revision: 1, entries: [plain] });
    expect(store.snapshot().entries).toEqual([linked, plain]);
    expect(store.snapshot().status).toBe('syncing');
    stop();

    const restored = new BrowserDataStore('alice', storage, cloud.connect());
    stops.push(restored.start());
    await vi.advanceTimersByTimeAsync(0);
    expect(addressSuggestions(restored.snapshot().entries, url)).toEqual([linked]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(restored.snapshot().status).toBe('synced');
    expect(cloud.document().entries).toEqual([linked, plain]);
    const other = new BrowserDataStore('alice', memory(), cloud.connect());
    stops.push(other.start());
    await vi.advanceTimersByTimeAsync(0);
    const visits = other.snapshot().entries.filter((entry): entry is Visit => entry.kind === 'visit');
    expect(historyGroups(visits, url).flatMap(([, entries]) => entries)).toEqual([linked]);
    other.remove([linked.id]);
    await vi.advanceTimersByTimeAsync(10000);
    expect(restored.snapshot().entries).toEqual([plain]);
    expect(cloud.document().entries).toEqual([plain]);
  });

  it('honors deletion during a filtered save without retrying a removed visit', async () => {
    vi.useFakeTimers();
    const cloud = server(entry => entry.kind !== 'visit' || entry.at < Date.now());
    const store = new BrowserDataStore('alice', memory(), cloud.connect());
    stops.push(store.start());
    await vi.advanceTimersByTimeAsync(0);
    store.visit(visit('removed'));
    store.remove(['removed']);
    await vi.advanceTimersByTimeAsync(10000);
    expect(store.snapshot()).toMatchObject({ entries: [], status: 'synced' });
    expect(cloud.document()).toEqual({ revision: 1, entries: [] });
  });

  it('backs off repeated omissions, retaining only the unconfirmed visit as pending', async () => {
    vi.useFakeTimers();
    const cloud = server(entry => entry.kind !== 'visit' || entry.at <= Date.now() - 6000);
    const storage = memory(), store = new BrowserDataStore('alice', storage, cloud.connect());
    stops.push(store.start());
    await vi.advanceTimersByTimeAsync(0);
    const now = Date.now(), local = visit('local', now - 73 * 3600000);
    const saved = { ...visit('saved', now - 7000), url: 'https://example.test/docs?q=a%2Bb&q=c#intro' };
    const plain = visit('plain', now);
    store.edit({ local, saved, plain });
    await vi.advanceTimersByTimeAsync(14999);
    expect(cloud.document()).toEqual({ revision: 2, entries: [saved] });
    expect(store.snapshot().entries).toEqual([plain, saved, local]);
    expect(JSON.parse(storage.getItem('remoteai:browser-data:alice')!).pending).toEqual({ plain });
    await vi.advanceTimersByTimeAsync(1);
    expect(cloud.document()).toEqual({ revision: 3, entries: [plain, saved] });
    expect(store.snapshot().status).toBe('synced');
    expect(new BrowserDataStore('alice', storage).snapshot().entries).toEqual([plain, saved, local]);
  });

  it('merges a peer update without making it trigger an early retry of a filtered visit', async () => {
    vi.useFakeTimers();
    const cloud = server(entry => entry.kind !== 'visit' || entry.at <= Date.now() - 100);
    const first = new BrowserDataStore('alice', memory(), cloud.connect());
    const second = new BrowserDataStore('alice', memory(), cloud.connect());
    stops.push(first.start(), second.start());
    await vi.advanceTimersByTimeAsync(0);
    const fresh = visit('fresh'), peer = visit('peer', Date.now() - 200);
    first.visit(fresh);
    await vi.advanceTimersByTimeAsync(0);
    second.visit(peer);
    await vi.advanceTimersByTimeAsync(0);
    expect(cloud.document()).toEqual({ revision: 2, entries: [peer] });
    expect(first.snapshot().entries).toEqual([fresh, peer]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(cloud.document()).toEqual({ revision: 3, entries: [fresh, peer] });
    expect(second.snapshot().entries).toEqual([fresh, peer]);
  });

  it('caps retries at five minutes and keeps unconfirmed visits locally once they age out', async () => {
    vi.useFakeTimers();
    const cloud = server(() => false), storage = memory();
    const store = new BrowserDataStore('alice', storage, cloud.connect());
    stops.push(store.start());
    await vi.advanceTimersByTimeAsync(0);
    const entry = visit('pending');
    store.visit(entry);
    await vi.advanceTimersByTimeAsync(0);
    const retrySeconds = [5, 10, 20, 40, 80, 160, 300, 300];
    for (const [index, seconds] of retrySeconds.entries()) {
      await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
      expect(cloud.document().revision).toBe(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(cloud.document().revision).toBe(index + 2);
    }
    vi.setSystemTime(entry.at + 72 * 3600000 + 1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(cloud.document()).toEqual({ revision: retrySeconds.length + 1, entries: [] });
    expect(store.snapshot()).toMatchObject({ status: 'synced', entries: [entry] });
    expect(new BrowserDataStore('alice', storage).snapshot().entries).toEqual([entry]);
  });

  it('syncs the rolling 72-hour window and keeps older visits on the device that already has them', async () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 8, 10);
    vi.setSystemTime(now);
    const cutoff = now - 72 * 60 * 60 * 1000;
    const cloud = server(), channel = cloud.connect(), storage = memory();
    const future = visit('future', now + 60_000);
    const expired = visit('expired', cutoff - 1), boundary = visit('boundary', cutoff), recent = visit('recent', now);
    // A legacy server may return history that was uploaded before the retention policy.
    await channel.exchange({ revision: 0, entries: [expired, future] });
    const first = new BrowserDataStore('alice', storage, channel);
    stops.push(first.start());
    await vi.advanceTimersByTimeAsync(0);
    expect(first.snapshot().entries).toEqual([]);
    channel.disconnect();
    first.edit({ expired, boundary, recent });
    channel.ready(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(cloud.document().entries).toEqual([recent, boundary]);
    expect(first.snapshot().entries).toEqual([recent, boundary, expired]);

    vi.setSystemTime(now + 1);
    const second = new BrowserDataStore('alice', memory(), cloud.connect());
    stops.push(second.start());
    await vi.advanceTimersByTimeAsync(0);
    expect(second.snapshot().entries).toEqual([recent]);
    second.remove([recent.id]);
    await vi.advanceTimersByTimeAsync(0);
    expect(cloud.document().entries).toEqual([]);
    expect(first.snapshot().entries).toEqual([boundary, expired]);

    const revision = cloud.document().revision;
    first.remove([expired.id]);
    await vi.advanceTimersByTimeAsync(0);
    expect(cloud.document().revision).toBe(revision);
    expect(new BrowserDataStore('alice', storage).snapshot().entries).toEqual([boundary]);
  });

  it('refreshes suggestions from another computer after restoring a remembered vault', async () => {
    const cloud = server();
    const first = new BrowserDataStore('alice', memory(), cloud.connect());
    const second = new BrowserDataStore('alice', memory(), cloud.connect());
    let remembered: RememberedVaultKey | undefined;
    const adapter = { read: async () => remembered, write: async (value: RememberedVaultKey) => { remembered = value; },
      remove: async () => { remembered = undefined; } };
    const source = new PasswordVault(first, browserRandom), initial = new PasswordVault(second, browserRandom, undefined, adapter);
    stops.push(first.start(), second.start(), source.start());
    const stop = initial.start();
    await vi.waitFor(() => expect(first.snapshot().hydrated).toBe(true));
    await source.unlock('shared fixture phrase');
    await vi.waitFor(() => expect(initial.header()).toBeDefined());
    await initial.unlock('shared fixture phrase'); stop();
    const restored = new PasswordVault(second, browserRandom, undefined, adapter); stops.push(restored.start());
    await vi.waitFor(() => expect(restored.snapshot().unlocked).toBe(true));
    const login = { origin: 'https://example.test', username: 'synced-user', password: 'first-secret' };
    const focus: PasswordFocus = { origin: login.origin, id: 'focus', username: '',
      bounds: { x: 0, y: 0, width: 100, height: 30 }, viewport: { width: 400, height: 800 } };
    const suggestions = () => matchingPasswords(restored.snapshot().entries, focus);
    source.save(login);
    await vi.waitFor(() => expect(suggestions()[0]?.password).toBe('first-secret'));
    source.save({ ...login, password: 'updated-secret' });
    await vi.waitFor(() => expect(suggestions()[0]?.password).toBe('updated-secret'));
    source.remove([suggestions()[0].id]);
    await vi.waitFor(() => expect(suggestions()).toEqual([]));
    expect(restored.snapshot().unlocked).toBe(true);
  }, 20000);

  it('synchronizes concurrent visits, offline edits, deletion and account isolation', async () => {
    const cloud = server(), storage = memory(), firstChannel = cloud.connect();
    const first = new BrowserDataStore('alice', storage, firstChannel);
    const second = new BrowserDataStore('alice', memory(), cloud.connect());
    stops.push(first.start(), second.start());
    await vi.waitFor(() => expect(first.snapshot().status).toBe('synced'));
    first.visit(visit('first')); second.visit(visit('second'));
    await vi.waitFor(() => expect(cloud.document().entries).toHaveLength(2));
    firstChannel.disconnect(); first.visit(visit('offline'));
    second.remove(['first']);
    await vi.waitFor(() => expect(cloud.document().entries).toHaveLength(1));
    firstChannel.ready(true);
    await vi.waitFor(() => expect(second.snapshot().entries.map(entry => entry.id).sort()).toEqual(['offline', 'second']));
    expect(new BrowserDataStore('bob', storage).snapshot().entries).toEqual([]);
    expect(new BrowserDataStore('alice', storage).snapshot().entries).toHaveLength(2);
  });

  it('keeps login values encrypted at rest and in transit, unlocks on a second device, and synchronizes edits', async () => {
    const cloud = server(), storage = memory();
    const first = new BrowserDataStore('a', storage, cloud.connect()), second = new BrowserDataStore('a', memory(), cloud.connect());
    const vault = new PasswordVault(first, browserRandom), other = new PasswordVault(second, browserRandom);
    stops.push(first.start(), second.start(), vault.start(), other.start());
    await vi.waitFor(() => expect(first.snapshot().hydrated).toBe(true));
    await vault.unlock('long test vault phrase');
    vault.save({ origin: 'https://example.test', username: 'private-user', password: 'private-secret' });
    await vi.waitFor(() => expect(second.snapshot().entries).toHaveLength(2));
    const persisted = JSON.stringify([...storage.values.values()]) + JSON.stringify(cloud.document());
    for (const secret of ['private-user', 'private-secret', 'https://example.test']) expect(persisted).not.toContain(secret);
    await expect(other.unlock('the wrong phrase')).rejects.toThrow();
    await other.unlock('long test vault phrase');
    expect(other.snapshot().entries[0].password).toBe('private-secret');
    const id = other.snapshot().entries[0].id;
    other.save({ origin: 'https://example.test', username: 'private-user', password: 'updated-secret' }, id);
    await vi.waitFor(() => expect(vault.snapshot().entries[0].password).toBe('updated-secret'));
    other.remove([id]);
    await vi.waitFor(() => expect(vault.snapshot().entries).toEqual([]));
    vault.lock(); expect(vault.snapshot()).toEqual({ unlocked: false, entries: [], error: false });
  }, 20000);

  it('clears only selected records and requires an unlocked vault before deleting passwords', async () => {
    const now = Date.now(), store = new BrowserDataStore('guest', memory()), vault = new PasswordVault(store, browserRandom);
    store.visit(visit('old', now - 86400000)); store.visit(visit('recent', now));
    const closeTabs = vi.fn(), clearSiteData = vi.fn().mockResolvedValue(undefined);
    const controls = { closeTabs, clearSiteData, tabs: [{ id: 'old', at: now - 86400000 }, { id: 'new', at: now }] };
    await clearBrowserData({ store, vault, controls, categories: ['history', 'tabs'], range: 'hour', now });
    expect(store.snapshot().entries.map(entry => entry.id)).toEqual(['old']);
    expect(closeTabs).toHaveBeenCalledWith(['new']); expect(clearSiteData).not.toHaveBeenCalled();
    await expect(clearBrowserData({ store, vault, controls, categories: ['passwords'], range: 'all' })).rejects.toThrow();
    expect(rangeStart('month', now)).toBe(now - 28 * 86400000);
  });

  it('rejects unsafe URLs, duplicate IDs and orphaned encrypted password records', () => {
    for (const url of ['javascript:alert(1)', 'file:///secret', 'https://user:pass@example.test']) {
      expect(readBrowserDocument({ revision: 0, entries: [{ ...visit('a'), url }] })).toBeUndefined();
    }
    expect(readBrowserDocument({ revision: 0, entries: [visit('a'), visit('a')] })).toBeUndefined();
    expect(readBrowserDocument({ revision: 0, entries: [{ id: 'p', kind: 'password', salt: 'ab'.repeat(16), at: 1,
      secret: { nonce: 'ab'.repeat(12), ciphertext: 'ab'.repeat(16) } }] })).toBeUndefined();
  });

  it('merges independently created offline vaults without losing either device password', async () => {
    const cloud = server(), firstChannel = cloud.connect(), otherChannel = cloud.connect();
    const first = new BrowserDataStore('a', memory(), firstChannel), second = new BrowserDataStore('a', memory(), otherChannel);
    const vault = new PasswordVault(first, browserRandom), other = new PasswordVault(second, browserRandom);
    stops.push(first.start(), second.start(), vault.start(), other.start());
    await vi.waitFor(() => expect(first.snapshot().hydrated && second.snapshot().hydrated).toBe(true));
    const creations = Promise.all([vault.unlock('first vault passphrase'), other.unlock('second vault passphrase')]);
    // Both devices confirmed an empty account before starting derivation, then lost connectivity.
    firstChannel.disconnect(); otherChannel.disconnect(); await creations;
    vault.save({ origin: 'https://first.test', username: 'first', password: 'first-secret' });
    other.save({ origin: 'https://second.test', username: 'second', password: 'second-secret' });
    firstChannel.ready(true);
    await vi.waitFor(() => expect(cloud.document().entries).toHaveLength(2));
    otherChannel.ready(true);
    await vi.waitFor(() => expect(second.snapshot().status).toBe('conflict'));
    expect(other.snapshot().entries[0].password).toBe('second-secret');
    await expect(other.mergeConflict('incorrect passphrase')).rejects.toThrow();
    await other.mergeConflict('first vault passphrase');
    await vi.waitFor(() => expect(vault.snapshot().entries).toHaveLength(2));
    expect(other.snapshot().entries.map(entry => entry.password).sort()).toEqual(['first-secret', 'second-secret']);
    expect(second.snapshot().status).toBe('synced');
  }, 20000);
});
