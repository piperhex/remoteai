import { afterEach, expect, it, vi } from 'vitest';
import type { DesktopStats } from '../../../../shared/remote-desktop/protocol';
import {
  reportVideoSender, trackVideoOutput, VideoReceiverDiagnostics,
} from '../../../../shared/remote-desktop/videoDiagnostics';

const status: DesktopStats = {
  width: 2560, height: 1440, fps: 32, bitrate: 12_000_000, connection: 'relay',
  videoSender: {
    sample: 7, durationMs: 2025, packets: 880, repairRequests: 12, repairs: 6, peakWriteMs: 12, peakFrameMs: 34,
    minTargetBps: 1_800_000, sentBps: 3_000_000, ackLagMs: 103, pendingBytes: 23456,
    rttMs: null, lossBasisPoints: 117, capacityBps: null,
  },
};
const viewer: Partial<DesktopStats> = {
  connection: 'relay', transport: 'TLS', receivedBitrate: 2_910_000.4, receivedFps: 31.6, lossPercent: 1.17,
  decodeMs: 1.6, rttMs: 87.1,
};

afterEach(() => { vi.useRealTimers(); });

it('compares the selected source, encoder, decoder and scaled content without identifying a screen', () => {
  vi.useFakeTimers();
  const report = vi.fn(), receiver = new VideoReceiverDiagnostics();
  const displays = [
    { id: 'private-a', name: 'private-monitor', width: 1920, height: 1080, primary: true },
    { id: 'private-b', name: 'private-screen', width: 3840, height: 2160, primary: false },
  ];
  reportVideoSender(report, status, undefined, { displays, displayId: 'private-b' });
  expect(report).toHaveBeenCalledWith('desktop-video', expect.objectContaining({
    sourceWidth: 3840, sourceHeight: 2160, videoWidth: 2560, videoHeight: 1440,
  }));
  const stream = {} as MediaStream;
  const earlier = trackVideoOutput(stream, 1280, 720, 1);
  const current = trackVideoOutput(stream, 1440.1, 810, 2);
  earlier?.();
  receiver.note(status);
  receiver.report(report, { ...viewer, width: 2560, height: 1440 }, stream);
  expect(report).toHaveBeenLastCalledWith('desktop-video', expect.objectContaining({
    videoSample: 7, videoWidth: 2560, videoHeight: 1440, renderWidth: 2880, renderHeight: 1620,
  }));
  expect(JSON.stringify(report.mock.calls)).not.toContain('private-');
  current?.();
  expect(trackVideoOutput(stream, 0, 720, 2)).toBeUndefined();
  vi.advanceTimersByTime(2000);
  receiver.report(report, viewer, stream);
  expect(report.mock.lastCall?.[1]).not.toHaveProperty('renderWidth');
});

it('pairs the authenticated sender sample with one current receiver estimate', () => {
  vi.useFakeTimers();
  const report = vi.fn(), receiver = new VideoReceiverDiagnostics();
  const seq = reportVideoSender(report, status);
  expect(seq).toBe(7);
  expect(report).toHaveBeenCalledWith('desktop-video', {
    scope: 'desktop', videoSide: 'sender', videoSample: 7, mode: 'relay', durationMs: 2025,
    videoWidth: 2560, videoHeight: 1440, sentFps: 32, targetBps: 12_000_000, minTargetBps: 1_800_000,
    sentBps: 3_000_000, videoPackets: 880, repairRequests: 12, repairs: 6, peakWriteMs: 12,
    peakFrameMs: 34, ackLagMs: 103, pendingBytes: 23456, lossBasisPoints: 117,
  });
  reportVideoSender(report, status, seq);
  receiver.note(status);
  receiver.report(report, viewer);
  expect(report).toHaveBeenLastCalledWith('desktop-video', {
    scope: 'desktop', videoSide: 'receiver', videoSample: 7, mode: 'relay', transport: 'rtc', videoProtocol: 'tls',
    receivedBps: 2_910_000, receivedFps: 32, lossBasisPoints: 117, decodeMs: 2, rttMs: 87,
  });
  vi.advanceTimersByTime(1000);
  receiver.note(status);
  receiver.report(report, viewer);
  expect(report).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1000);
  receiver.report(report, { receivedBitrate: 0 });
  expect(report).toHaveBeenLastCalledWith('desktop-video', {
    scope: 'desktop', videoSide: 'receiver', transport: 'rtc', receivedBps: 0,
  });
});

it('ignores stale, missing, private and invalid measurements even with old peers', () => {
  vi.useFakeTimers();
  const report = vi.fn(), receiver = new VideoReceiverDiagnostics();
  reportVideoSender(report, {});
  reportVideoSender(report, { ...status, videoSender: { ...status.videoSender!, sample: undefined } });
  receiver.note(status);
  vi.advanceTimersByTime(3100);
  receiver.report(report, { receivedBitrate: 0, lossPercent: -1, rttMs: Infinity,
    receivedFps: NaN, transport: 'private-path', address: 'private-ip', sdp: 'private-offer' } as never);
  expect(report).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith('desktop-video', {
    scope: 'desktop', videoSide: 'receiver', transport: 'rtc', receivedBps: 0,
  });
  const failed = () => { throw new Error('diagnostics unavailable'); };
  expect(() => reportVideoSender(failed, status)).not.toThrow();
  expect(() => new VideoReceiverDiagnostics().report(failed, viewer)).not.toThrow();
});
