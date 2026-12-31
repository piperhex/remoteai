import { afterEach, expect, it, vi } from 'vitest';
import type { ChatConnection, ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import { TOOL_EVENT, TOOL_UNWATCH, TOOL_WATCH } from '../../../../shared/remote-chat/toolUpdates';
import { DesktopDirectUpgrade } from '../../../../shared/remote-desktop/directUpgrade';
import { DesktopRelayStandby } from '../../../../shared/remote-desktop/relayStandby';
import { createDesktopViewer } from '../../../../shared/remote-desktop/viewerConnection';
import type { DesktopSignal, WatchDesktopIce } from '../../../../shared/remote-desktop/protocol';
import { DesktopUpdateHost } from './hostUpdates';

afterEach(() => { vi.useRealTimers(); });

it.each(['directUpgrade', 'relayStandby'] as const)(
  'reconnects a live %s probe without replaying its answer or accepting stale events', async path => {
    vi.useFakeTimers();
    let events!: ConnectionEvents;
    const candidates = (candidate: string) => ({ candidates: [{ candidate, sdpMid: '0' }] });
    const read = vi.fn<(body: unknown) => Promise<unknown>>()
      .mockResolvedValueOnce(candidates('first')).mockResolvedValue({ candidates: [] });
    const host = new DesktopUpdateHost(read, async event => { events.event(event); });
    const request = vi.fn(async (_method: string, body: Record<string, unknown>) =>
      host.handle({ kind: 'request', method: 'request', id: 'rpc', body })?.data);
    const viewer = createDesktopViewer(callbacks => {
      events = callbacks;
      return { request, start: vi.fn(), stop: vi.fn() } as unknown as ChatConnection;
    }, { ready: vi.fn(), mode: vi.fn(), error: vi.fn() });
    viewer.start(); events.ready();
    const pc = Object.assign(new EventTarget(), {
      setRemoteDescription: vi.fn(), createAnswer: vi.fn(async () => ({ sdp: 'answer' })),
      setLocalDescription: vi.fn(), close: vi.fn(), connectionState: 'connecting', iceGatheringState: 'complete',
      addIceCandidate: vi.fn(async () => {}),
    });
    const signal = vi.fn(async (_body: DesktopSignal) => ({ candidates: [], generation: 1, sdp: 'offer' }));
    const watch: WatchDesktopIce = (...args) => viewer.client.watchIce!('display', ...args);
    const options = { createPeer: () => pc as unknown as RTCPeerConnection, signal, watch,
      iceServers: [{ urls: ['turn:relay', 'stun:direct'] }], activate: vi.fn(), failed: vi.fn() };
    const probe = path === 'directUpgrade' ? new DesktopDirectUpgrade(options) : new DesktopRelayStandby(options);
    if (probe instanceof DesktopDirectUpgrade) probe.update({ connection: 'relay' });
    else probe.update(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(signal.mock.calls.map(([body]) => body[path]?.action)).toEqual(['start', 'signal']);
    expect(signal.mock.calls[1][0].answer).toBe('answer');
    expect(request).toHaveBeenCalledOnce();
    const first = request.mock.calls[0][1];
    expect(first).toMatchObject({ operation: TOOL_WATCH, input: { operation: 'remoteDesktop', id: 'display',
      action: 'iceCandidates', [path]: { generation: 1 } } });
    expect(pc.addIceCandidate).toHaveBeenCalledExactlyOnceWith(candidates('first').candidates[0]);
    events.mode('offline');
    expect(host.size).toBe(0);
    expect(request).toHaveBeenLastCalledWith('request', { operation: TOOL_UNWATCH, watchId: first.watchId });
    await vi.advanceTimersByTimeAsync(1000);
    read.mockResolvedValueOnce(candidates('resumed'));
    events.ready(); events.ready();
    const next = request.mock.calls[2][1];
    expect(next.input).toEqual(first.input);
    expect(next.watchId).not.toBe(first.watchId);
    events.event({ method: TOOL_EVENT, params: { watchId: first.watchId, data: candidates('stale') } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(host.size).toBe(1);
    expect(request).toHaveBeenCalledTimes(3);
    expect(signal).toHaveBeenCalledTimes(2);
    expect(pc.addIceCandidate).toHaveBeenCalledTimes(2);
    expect(pc.addIceCandidate).toHaveBeenLastCalledWith(candidates('resumed').candidates[0]);
    expect(pc.close).not.toHaveBeenCalled();
    // Transport v2 preserves the logical session. A temporary loss of all paths does not emit ready again.
    events.mode('connecting');
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.size).toBe(1);
    expect(request).toHaveBeenCalledTimes(3);
    read.mockResolvedValueOnce(candidates('path-restored'));
    events.mode(path === 'directUpgrade' ? 'relay' : 'direct');
    await vi.advanceTimersByTimeAsync(500);
    expect(host.size).toBe(1);
    expect(pc.addIceCandidate).toHaveBeenCalledTimes(3);
    expect(pc.addIceCandidate).toHaveBeenLastCalledWith(candidates('path-restored').candidates[0]);
    expect(signal).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledTimes(3);
    probe.close();
    expect(request).toHaveBeenLastCalledWith('request', { operation: TOOL_UNWATCH, watchId: next.watchId });
    expect(host.size).toBe(0);
    events.mode('offline'); events.ready();
    expect(request).toHaveBeenCalledTimes(4);
    viewer.stop(); host.close();
    expect(vi.getTimerCount()).toBe(0);
  });
