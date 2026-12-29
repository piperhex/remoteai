import { invoke } from '@tauri-apps/api/core';
import type { WatchGuiTool } from '../../../../shared/remote-chat/toolUpdates';
import type { IceServer } from '../../../../shared/remote-chat/protocol';
import type {
  DesktopDisplays, DesktopInputFocus, DesktopResolution, DesktopSettings, DesktopSignal, DesktopSignalReply, DesktopStats,
} from '../../../../shared/remote-desktop/protocol';
import { openDesktopCapture, type DesktopCaptureSettings } from './displays';
import { desktopFailure } from '../../../../shared/remote-desktop/diagnostics';
import type { ConnectionDiagnostic, DiagnosticFields } from '../../../../shared/remote-chat/diagnostics';
import { desktopProfile } from '../../../../shared/remote-desktop/profiles';
import { reportVideoSender } from '../../../../shared/remote-desktop/videoDiagnostics';
import type { DesktopSecurity, DesktopSecurityChange } from '../../../../shared/remote-desktop/security';

const PRIVACY_TIMEOUT = 50_000;
type Status = Partial<DesktopStats> & { closed: boolean; ice?: DiagnosticFields };
interface PrivacyProgress { ticket: string; pending: boolean; snapshot?: DesktopDisplays }

function profile(settings: DesktopSettings, displays: DesktopDisplays) {
  return { ...desktopProfile(settings, displays),
    codec: settings.videoCodecs?.includes('h265') ? 'h265' : 'h264',
    adaptiveFps: settings.fps === 'auto',
    adaptiveResolution: settings.quality === 'auto' || settings.adaptiveResolution === true };
}

/** The WebView holds signaling handles; native capture/encoding never returns pixels through IPC. */
export class NativeDesktopSession {
  private id?: string;
  private stopped = false;
  private closing?: Promise<void>;
  private displays: DesktopDisplays = {};
  private stopStatus?: () => void;
  private cancelChange?: () => void;
  private lastDiagnostic = '';
  private lastVideoSample?: number;
  private nativeOnly = false;
  private changingPrivacy = false;
  get allowsCaptureFallback() { return !this.nativeOnly; }
  constructor(private readonly watch: WatchGuiTool, private settings: DesktopCaptureSettings,
    private readonly iceServers: IceServer[], private expiresAt?: number,
    private readonly diagnostic?: ConnectionDiagnostic) {}

  async open() {
    const started = performance.now();
    let stage: DiagnosticFields['stage'] = 'runtime-check';
    this.diagnostic?.('desktop-start', { transport: 'rtc' });
    try {
      this.diagnostic?.('desktop-stage', { stage, state: 'checking' });
      if (!await invoke<boolean>('remote_desktop_stream_available')) {
        throw new Error('远程桌面暂不可用，请更新电脑端应用后重试。');
      }
      if (this.stopped) throw new Error('桌面连接已结束。');
      stage = 'capture-open';
      this.diagnostic?.('desktop-stage', { stage, state: 'checking' });
      const { id, nativeOnly, ...displays } = await openDesktopCapture(
        this.settings.displayId, this.expiresAt, this.settings.captureGroup);
      this.nativeOnly = nativeOnly === true;
      this.id = id; this.displays = displays;
      if (this.stopped) throw new Error('桌面连接已结束。');
      stage = 'stream-open';
      this.diagnostic?.('desktop-stage', { stage, state: 'connecting', ...this.captureDiagnostic() });
      const offer = await this.openStream();
      if (offer.displayState) this.displays = { ...this.displays, ...offer.displayState };
      if (this.stopped) throw new Error('桌面连接已结束。');
      this.diagnostic?.('desktop-stage', { stage: 'ready', durationMs: performance.now() - started,
        ...this.captureDiagnostic() });
      this.observeStatus();
      return { ...offer, ...this.displays, iceServers: this.iceServers };
    } catch (error) {
      const fields = { durationMs: performance.now() - started, ...this.captureDiagnostic() };
      if (this.stopped) this.diagnostic?.('desktop-stage', { ...fields, stage: 'cancelled', reason: 'cancelled' });
      else this.diagnostic?.('desktop-failed', { ...desktopFailure(error), stage, ...fields });
      await this.closeNative();
      throw error;
    }
  }

  private captureDiagnostic(): DiagnosticFields {
    return { hostPlatform: this.displays.platform, displayCount: this.displays.displays?.length,
      desktopEnabled: this.displays.permissions?.enabled,
      ...(this.id ? { nativeOnly: this.nativeOnly } : {}) };
  }

  private openStream() {
    return invoke<{ sdp: string; directUpgrade?: boolean; relayStandby?: boolean; displayState?: DesktopDisplays }>(
      'remote_desktop_stream_open', { request: {
        id: this.id, profile: profile(this.settings, this.displays), clipboardChannel: this.settings.clipboardChannel === true,
        relayStandby: this.settings.relayStandby === true,
        iceServers: this.iceServers.map(server => ({ ...server,
          urls: Array.isArray(server.urls) ? server.urls : [server.urls] })),
      } });
  }

  signal(signal: DesktopSignal) {
    return invoke<DesktopSignalReply>('remote_desktop_stream_signal', {
      request: { ...signal, id: this.id },
    });
  }

  async inputFocus() {
    if (!this.id || this.stopped || this.changingPrivacy) return null;
    return invoke<DesktopInputFocus | null>('remote_desktop_input_focus', { id: this.id });
  }
  async security(change: DesktopSecurityChange) {
    if (!this.id || this.stopped) throw new Error('桌面连接已结束。');
    const state = await invoke<DesktopSecurity>('remote_desktop_security', { id: this.id, change });
    this.displays.security = state;
    return state;
  }
  async update(settings: DesktopSettings) {
    await invoke('remote_desktop_stream_update', { id: this.id, profile: profile(settings, this.displays) });
    this.settings = settings;
  }
  async privacy(enabled: boolean): Promise<DesktopDisplays> {
    return this.changeDisplay({ enabled });
  }
  async resolution(resolution: DesktopResolution): Promise<DesktopDisplays> {
    return this.changeDisplay({ resolution });
  }
  private async changeDisplay(change: { enabled?: boolean; resolution?: DesktopResolution }): Promise<DesktopDisplays> {
    if (!this.id || this.stopped) throw new Error('桌面连接已结束。');
    if (this.changingPrivacy) throw new Error('正在调整显示，请稍候。');
    const failure = change.resolution ? '分辨率未能切换，请选择其他分辨率后重试。'
      : 'client.remoteDesktop.privacyFailed';
    this.changingPrivacy = true;
    this.stopStatus?.();
    let accepted = false;
    try {
      let progress = await invoke<PrivacyProgress>('remote_desktop_privacy', { id: this.id, ...change });
      accepted = true;
      if (progress.pending) progress = await this.waitForChange(progress.ticket, failure);
      if (this.stopped) throw new Error('桌面连接已结束。');
      const snapshot = progress.snapshot;
      if (!snapshot || (change.enabled !== undefined && snapshot.privacyScreen !== change.enabled)) {
        throw new Error(failure);
      }
      const display = snapshot.displays?.find(item => item.id === snapshot.displayId);
      if (change.resolution && (display?.width !== change.resolution.width
        || display?.height !== change.resolution.height)) throw new Error(failure);
      this.displays = { ...this.displays, ...snapshot };
      this.settings = { ...this.settings, displayId: snapshot.displayId };
      await this.update(this.settings);
      return snapshot;
    } catch (error) {
      // Once accepted, an ambiguous result cannot leave a hidden privacy session running.
      if (accepted) await this.close();
      if (desktopFailure(error).desktopError === 'unknown') {
        throw new Error(failure);
      }
      throw typeof error === 'string' ? new Error(error) : error;
    } finally { this.changingPrivacy = false; this.observeStatus(); }
  }
  private waitForChange(ticket: string, failure: string): Promise<PrivacyProgress> {
    if (this.stopped || !this.id) return Promise.reject(new Error(failure));
    return new Promise((resolve, reject) => {
      let completed = false;
      let stop: (() => void) | undefined;
      const finish = (progress?: PrivacyProgress) => {
        if (completed) return;
        completed = true;
        clearTimeout(deadline);
        this.cancelChange = undefined;
        stop?.();
        if (progress) resolve(progress);
        else reject(new Error(failure));
      };
      const cancelled = () => finish();
      const deadline = setTimeout(cancelled, PRIVACY_TIMEOUT);
      this.cancelChange = cancelled;
      stop = this.watch<PrivacyProgress>({ operation: 'remoteDesktopPrivacy', id: this.id, ticket }, progress => {
        if (progress?.ticket === ticket && !progress.pending) finish(progress);
      }, cancelled);
      if (completed) stop();
    });
  }

  async renew(expiresAt: number) {
    if (this.expiresAt === expiresAt) return;
    this.expiresAt = expiresAt;
    if (!this.id || this.stopped) return;
    this.stopStatus?.();
    await invoke('remote_desktop_renew', { id: this.id, expiresAt });
    if (!this.changingPrivacy) this.observeStatus();
  }

  private observeStatus() {
    if (this.stopped || !this.id || this.changingPrivacy) return;
    this.stopStatus?.();
    let active = true;
    const stop = this.watch<Status>({ operation: 'remoteDesktopStatus', id: this.id, expiresAt: this.expiresAt },
      status => {
        if (!active || this.stopped || this.changingPrivacy) return;
        const key = JSON.stringify(status.ice);
        if (status.ice && key !== this.lastDiagnostic) {
          this.lastDiagnostic = key;
          this.diagnostic?.('ice-summary', { ...status.ice, transport: 'rtc' });
        }
        if (status.closed) void this.close();
        else if (this.diagnostic) {
          this.lastVideoSample = reportVideoSender(this.diagnostic, status, this.lastVideoSample, this.displays);
        }
      }, () => {
        if (!active || this.stopped || this.changingPrivacy) return;
        this.diagnostic?.('desktop-failed', { ...desktopFailure(''), stage: 'status' });
        void this.close();
      });
    this.stopStatus = () => { active = false; stop(); this.stopStatus = undefined; };
    if (this.stopped) this.stopStatus();
  }

  get closed() { return this.stopped; }
  close() {
    this.stopped = true;
    this.stopStatus?.();
    this.cancelChange?.();
    return this.closeNative();
  }
  private async closeNative() {
    const id = this.id;
    if (!id) return this.closing;
    this.id = undefined;
    this.closing = invoke<void>('remote_desktop_stream_close', { id }).catch(async () => {
      // Old hosts lack the stream command. The native input lease still needs explicit release.
      await invoke('remote_desktop_close', { id }).catch(() => { /* The native lease also expires. */ });
    });
    return this.closing;
  }
}
