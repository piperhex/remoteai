import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App, ConfigProvider, theme } from 'antd';
import { DashboardNavigation, type DashboardPage } from '../../../src/components/dashboard/DashboardNavigation';
import { translate } from '../../../src/i18n';
import { PortMappingsPage } from '../../../src/pages/portMappings/PortMappingsPage';
import { DesktopMappingSession } from '../../../src/pages/portMappings/DesktopMappingSession';
import { MappingSessionsContext } from '../../../src/pages/portMappings/MappingSessions';
import { RemoteDesktopPage } from '../../../../../shared/remote-desktop/views/RemoteDesktopPage';
import { desktopDeviceActions } from '../../../src/remoteDesktop/deviceActions';
import { GuiHostPicker } from '../../../../../shared/conversation/GuiHostPicker';
import { NativeRtcMedia } from '../../../src/nativeRtc/media';
import { nalUnits } from '../../../src/nativeRtc/h264';
import { ApplicationTypography } from '../../../../../shared/appearance/ApplicationTypography';
import { saveGlobalFontSize } from '../../../../../shared/appearance/fontSize';
import { setGuiLanguage } from '../../../../../shared/localization/uiText';
import type { GuiComputer } from '../../../../../shared/conversation/remote/types';
import { applyThemeMode } from '../../../src/utils/themeMode';
import { DEFAULT_THEME_COLOR } from '../../../../../shared/appearance/themeColor';
import '../../../src/styles.css';

const options = new URLSearchParams(location.search);
const language = options.get('lang') === 'zh' ? 'zh' : 'en';
saveGlobalFontSize(Number(options.get('font')) || 14);
setGuiLanguage(language);
applyThemeMode(options.get('theme') === 'dark' ? 'dark' : 'light');
const identity = { baseUrl: 'https://fixture.invalid', userId: 'fixture' };
const devices = [{ deviceId: 'qa-remote', name: 'Remote test computer', online: true, platform: 'windows' },
  { deviceId: 'qa-offline', name: 'Offline test computer', online: false, platform: 'linux' }];
const session = new DesktopMappingSession({ identity, deviceId: devices[0].deviceId, local: false,
  consumer: () => undefined, validate: () => {} });
session.service.save({ remoteHost: '127.0.0.1', remotePort: 3000, localPort: 13000 });
const sessions = new Map([[devices[0].deviceId, session]]);
const directory = { devices, mappingDevices: devices, current: null, authenticated: true,
  loading: false, error: '', choose: () => {}, refresh: () => {}, login: () => {} };

function Fixture() {
  const [page, select] = useState<DashboardPage>('remoteDesktop');
  const [current, choose] = useState<GuiComputer | null>(null);
  const navigation = { ...directory, current, choose };
  const color = options.get('theme') === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm;
  return <ApplicationTypography><ConfigProvider theme={{ algorithm: [color, theme.compactAlgorithm],
    token: { colorPrimary: DEFAULT_THEME_COLOR, borderRadius: 6,
      fontFamily: '"DM Sans", "Microsoft YaHei UI", sans-serif' } }}>
    <App><div className="dashboard-shell" style={{ display: 'flex', height: '100vh' }}>
      <aside className="app-sidebar" style={{ width: 208, padding: 12, flexShrink: 0 }}>
        <DashboardNavigation page={page} onPageChange={select} t={(key, params) => translate(language, key, params)}
          variant="sidebar" pinned={['remoteDesktop', 'portMappings']} />
      </aside>
      <main style={{ flex: 1, minWidth: 0, padding: 20 }}>
        <GuiHostPicker navigation={navigation} active />
        {page === 'portMappings' ? <MappingSessionsContext.Provider value={sessions}>
          <PortMappingsPage computers={directory} />
        </MappingSessionsContext.Provider> : <RemoteDesktopPage devices={devices} directory={directory}
          actions={desktopDeviceActions(identity)}
          connect={() => { throw new Error('Fixture does not connect to real computers'); }} />}
        <section id="media-evidence" style={{ marginTop: 16 }}>
          <h2>HTTP media renderer · deterministic H.264 + Opus fixture</h2>
          <video id="media" autoPlay muted playsInline style={{ width: 'min(640px, 100%)', borderRadius: 8 }} />
          <output id="media-state" style={{ display: 'block', overflowWrap: 'anywhere' }} />
        </section>
      </main>
    </div></App>
  </ConfigProvider></ApplicationTypography>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);

function accessUnits(bytes: Uint8Array) {
  const frames: number[][] = [];
  for (const nal of nalUnits(bytes)) {
    if ((nal[0] & 31) === 9 || !frames.length) frames.push([]);
    frames.at(-1)!.push(0, 0, 0, 1, ...nal);
  }
  return frames.map(frame => Uint8Array.from(frame));
}

function opusPackets(bytes: Uint8Array) {
  const packets: Uint8Array[] = []; let packet: number[] = [];
  for (let offset = 0; offset + 27 <= bytes.length;) {
    const count = bytes[offset + 26]; let data = offset + 27 + count;
    for (let index = 0; index < count; index++) {
      const size = bytes[offset + 27 + index]; packet.push(...bytes.subarray(data, data + size)); data += size;
      if (size < 255) { packets.push(Uint8Array.from(packet)); packet = []; }
    }
    offset = data;
  }
  return packets.slice(2);
}

async function startMedia() {
  const frames = accessUnits(new Uint8Array(await (await fetch('/fixture.h264')).arrayBuffer()));
  const audio = opusPackets(new Uint8Array(await (await fetch('/fixture.ogg')).arrayBuffer()));
  const video = document.getElementById('media') as HTMLVideoElement;
  const media = await NativeRtcMedia.create(() => { video.srcObject = media.stream; }, () => {});
  const context = new AudioContext(); await context.resume();
  const analyser = context.createAnalyser(); analyser.fftSize = 256;
  let connectedAudio = false, peak = 0;
  const timer = setInterval(() => {
    if (media.stream.getAudioTracks().length && !connectedAudio) {
      context.createMediaStreamSource(media.stream).connect(analyser); connectedAudio = true;
    }
    const samples = new Float32Array(256); analyser.getFloatTimeDomainData(samples);
    peak = Math.max(peak, ...samples.map(Math.abs));
  }, 20);
  for (let index = 0; index < 120; index++) {
    const bytes = frames[index % frames.length];
    media.receive({ kind: 'media', track: 'v', codec: 'video/H264', timestamp: index * 33333,
      keyframe: nalUnits(bytes).some(nal => (nal[0] & 31) === 5), sampleRate: 90000, channels: 0 }, bytes);
    const first = Math.floor(index * 5 / 3), end = Math.floor((index + 1) * 5 / 3);
    for (let item = first; item < end; item++) media.receive({ kind: 'media', track: 'a', codec: 'audio/opus',
      timestamp: item * 20000, keyframe: true, sampleRate: 48000, channels: 2 }, audio[item % audio.length]);
    await new Promise(resolve => setTimeout(resolve, 33));
  }
  clearInterval(timer);
  const stats = { ...media.stats(), audioTracks: media.stream.getAudioTracks().length, audioPeak: peak,
    secure: isSecureContext, webCodecs: typeof VideoDecoder !== 'undefined' };
  document.getElementById('media-state')!.textContent = JSON.stringify(stats);
  return { stats, close: async () => {
    const tracks = media.stream.getTracks();
    media.close(); await context.close(); video.srcObject = null;
    return tracks.map(track => track.readyState);
  } };
}
Object.assign(window, { startRemoteMediaCheck: startMedia });
