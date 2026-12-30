import type { Channel } from '@tauri-apps/api/core';
import previewImage from '../src-tauri/icons/32x32.png?inline';
import { saveGuiFontSize } from '../../../shared/conversation/guiAppearance';
import { applyThemeMode } from '../src/utils/themeMode';
import { saveGlobalFontSize } from '../../../shared/appearance/fontSize';
import { demoProjectDirectories } from './demo-project-directories';
import { localGuiConfig } from './gui-config-fixture';
import { demoGuiSettings } from './gui-settings-fixture';
import { MapCatalog } from './mind-map-catalog';
import type { MapUpdate } from '../../../shared/mind-map/model';
import { conversationSyncFixture } from '../../../shared/testing/conversationSyncFixture';
import { portFixture } from '../../../shared/testing/portFixture';
import { documentResponse } from './library-document-fixture';
import type { SyncRequest } from '../../../shared/conversation/sync/types';
import { setNativeDesktopRuntime } from '../../../shared/remote-desktop/runtime';
import { androidDeviceFixtures } from '../../../shared/testing/remoteComputers';
import '../src/styles.css';

// This fixture renders in Chromium and has no native video receiver.
setNativeDesktopRuntime({ createPeer: configuration => new RTCPeerConnection(configuration),
  videoCodecs: async () => ['h264'] });

const endpoint = new URLSearchParams(location.search).get('socket')!;
const parameters = new URLSearchParams(location.search);
let displayFeed: import('../src/remoteChat/toolUpdates').ToolUpdateHost | undefined;
if (parameters.has('font')) saveGlobalFontSize(Number(parameters.get('font')));
if (parameters.has('dark')) applyThemeMode('dark');
const syncFixture = conversationSyncFixture(new URLSearchParams());
const maps = new MapCatalog();
const ports = portFixture();
const localSettingsOperations: Record<string, string> = {
  proxy_image_reuse: 'proxyImageReuseRead', set_proxy_image_reuse: 'proxyImageReuseWrite',
  proxy_websockets: 'proxyWebSocketsRead', set_proxy_websockets: 'proxyWebSocketsWrite',
  agent_hub_websocket_idle_minutes: 'agentHubWebSocketIdleRead',
  set_agent_hub_websocket_idle_minutes: 'agentHubWebSocketIdleWrite',
  agent_hub_home: 'guiHomeRead', change_agent_hub_home: 'guiHomeChange',
  codex_gui_image_settings: 'guiImageSettingsRead', codex_gui_set_image_account: 'guiImageAccountWrite',
  codex_gui_set_image_input_account: 'guiImageInputAccountWrite',
  codex_gui_image_input_models: 'guiImageInputModelsRead',
  codex_gui_auto_switch_settings: 'guiAutoSwitchRead', codex_gui_set_auto_switch_settings: 'guiAutoSwitchWrite',
  codex_gui_model_context_settings: 'guiModelContextRead', codex_gui_set_model_context: 'guiModelContextWrite',
  codex_gui_system_prompt_settings: 'guiSystemPromptsRead',
  codex_gui_set_system_prompt_settings: 'guiSystemPromptsWrite',
};
const sockets = new Map<string, WebSocket>();
const commands: string[] = [];
const devices = [
  { deviceId: 'computer-one', name: 'Office PC', platform: 'windows', online: true },
  { deviceId: 'computer-two', name: 'Home PC', platform: 'macos', online: true },
  { deviceId: 'offline', name: 'Offline PC', platform: 'linux', online: false },
];
let callbackId = 0;
const callbacks = new Map<number, (value: unknown) => void>();
const listeners = new Map<number, string>();
let beats = 0;
let holdDirectory = false;
let clipboardImages: { mimeType: string; data: string }[] = [];
let holdClipboard = false;
const pendingClipboard: (() => void)[] = [];
const pendingDirectories: (() => void)[] = [];
setInterval(() => { beats++; }, 20);

type Batch = { sequence: number; events: ({ type: 'message'; data: string } | { type: 'closed'; code: number })[] };
type NativeArgs = { themeId?: string; tree?: unknown; input?: { operation?: string } | null;
  request: { clientId: string; deviceId: string; publicKey: string; message: object };
  events: Channel<Batch>; enabled?: boolean };

async function invoke(command: string, args: NativeArgs) {
  commands.push(command);
  if (parameters.has('ports') || parameters.has('androidDisplay')) {
    if (command === 'cloud_lounge_ticket') return { ticket: 'fixture' };
    if (command === 'codex_gui_cli_status' && !parameters.has('references')) {
      return { version: null, release: null, policy: { mode: 'paused' } };
    }
    if (command === 'codex_gui_model_settings') return { threadId: null, selection: null, revision: 0 };
  }
  if (parameters.has('androidDisplay')) {
    if (command === 'set_gui_tool_watch' && displayFeed) {
      const { watchId, input } = args as unknown as { watchId: string; input: object | null };
      displayFeed.handle({ kind: 'request', id: watchId, method: 'request',
        body: { operation: input ? 'guiToolWatch' : 'guiToolUnwatch', watchId, input } });
      return null;
    }
    if (command === 'android_display') return window.androidHost(args.request);
    if (command === 'android_display_read') {
      const reader: unknown = Reflect.get(args, 'reader');
      const { data } = await window.androidHost({ action: 'read', reader }) as { data: string };
      return Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer;
    }
    if (command === 'codex_gui_image_action') {
      window.androidCapture = Reflect.get(args.request, 'source');
      return { completed: true };
    }
  }
  if (command === 'agent_hub_local_agents') {
    if (typeof args.enabled === 'boolean') localStorage.setItem('test-local-agents', String(args.enabled));
    return (localStorage.getItem('test-local-agents') ?? 'true') === 'true';
  }
  if (command === 'agent_hub_run_command' && parameters.has('localAgent')) {
    return window.runAgentCommand(args.request);
  }
  if (command === 'agent_hub_p2p_paths') return { webRtc: true, easyTier: false };
  const config = localGuiConfig(command, args ?? {});
  if (config) return config.value;
  if (parameters.has('ports') && command === 'cloud_pull_totp') return { modifiedAt: null };
  if (parameters.has('references') && /^(cloud_|codex_gui_)/.test(command) && command !== 'codex_gui_devices') {
    if (command === 'codex_gui_request') {
      if (Reflect.get(args.request, 'operation') === 'imagePreview') return { data: { url: previewImage } };
      const reply = documentResponse(args.request);
      if (reply) return { data: reply };
    }
    return window.referenceCommand(command, args ?? {});
  }
  if (command === 'get_dream_skin_resources_status') return { installed: true, phase: 'ready', downloadedBytes: 0 };
  if (command === 'get_dream_skin_status') return { installed: true, session: 'running', activeThemeId: 'fixture',
    activeThemeAppearance: 'light', activeThemeOverlayOpacity: 0.85, savedThemes: [] };
  if (command === 'get_dream_skin_theme_preview') {
    return args.themeId?.startsWith('preset-')
      ? `/src-tauri/resources/dream-skin/presets/${args.themeId}/background.jpg` : previewImage;
  }
  if (localSettingsOperations[command]) return demoGuiSettings({ ...args,
    operation: localSettingsOperations[command] })?.value;
  if (parameters.has('ports')) {
    if (command === 'remote_chat_identity') return '0123456789abcdef'.repeat(4);
    if (command === 'remote_desktop_permissions') return {
      enabled: true, control: true, clipboardRead: true, clipboardWrite: true, files: true, audio: true,
    };
    if (command === 'remote_desktop_service_status') return { supported: true, installed: true, running: true };
    if (command === 'gui_remote_conversation_attach') return;
    if (command === 'set_gui_tool_watch' && args.input?.operation === 'dreamSkinResources') {
      throw new Error('Use the local resource status read in this fixture');
    }
    if (command === 'browser_inspector') return { open: false, mobile: false };
    if (command === 'browser_downloads') return [];
    if (command === 'list_port_owners') return ports({ operation: 'guiPortList' });
    if (command === 'end_port_process') return ports({ ...args, operation: 'guiPortProcessEnd' });
    if (command === 'get_cloud_auth_state') {
      return { enabled: true, authenticated: true, userId: 'owner',
        userEmail: 'review@example.test', baseUrl: 'https://fixture.test' };
    }
    if (command === 'get_keyboard_shortcuts') return [
      { action: 'screenshot', shortcut: 'Alt+Shift+KeyS', active: true, supported: true, error: null },
    ];
    if (command === 'get_chatgpt_launch_path') return { manualPath: null, detectedPath: 'C:/Apps/ChatGPT.exe' };
    if (command === 'get_app_info') return { version: 'test', codexHome: 'C:/fixture' };
    if (command === 'get_app_settings') return { language: 'zh', privacyMode: true };
    if (command.startsWith('list_') || command.startsWith('fetch_cloud_')) return [];
    if (!command.startsWith('gui_remote_') && !command.startsWith('plugin:event|')
      && command !== 'codex_gui_devices') return null;
  }
  if (command === 'cloud_mind_map_limits' && parameters.has('mindMap')) {
    return { mindMapRequestMaxKiB: 1024, mindMapNodeLimit: 6000,
      mindMapAttachmentLimit: 512, mindMapAttachmentMaxMiB: 32 };
  }
  if (command === 'cloud_mind_map_tree' && parameters.has('mindMap')) return maps.putTree(args.tree);
  if (command === 'cloud_mind_map_files' && parameters.has('mindMap')) return maps.list();
  if (command === 'cloud_mind_map' && parameters.has('mindMap')) {
    return maps.exchange(args.request as unknown as MapUpdate);
  }
  if (command === 'codex_gui_request') {
    const input = args.request as unknown as Record<string, unknown>;
    if (input.operation === 'projectDirectories') return { data: demoProjectDirectories(input) };
  }
  if (command === 'codex_conversation_sync') {
    return syncFixture.destination.request(args.request as unknown as SyncRequest);
  }
  if (command.startsWith('plugin:event|')) {
    const event = args as unknown as { event: string; handler: number; eventId: number };
    if (command === 'plugin:event|unlisten') { listeners.delete(event.eventId); return; }
    listeners.set(event.handler, event.event);
    return event.handler;
  }
  if (command === 'codex_gui_dropped_files') {
    if (holdClipboard) await new Promise<void>(resolve => pendingClipboard.push(resolve));
    return { references: [], files: [
      { name: 'dropped.png', mimeType: 'image/png', data: previewImage.split(',')[1] },
      { name: 'notes.txt', mimeType: 'application/octet-stream', data: btoa('dropped notes') },
    ] };
  }
  if (command === 'codex_gui_remote_clipboard_images') {
    if (holdClipboard) await new Promise<void>(resolve => pendingClipboard.push(resolve));
    return clipboardImages;
  }
  if (command === 'codex_gui_devices') {
    if (parameters.has('webhooks')) return window.referenceCommand(command, {});
    if (holdDirectory) await new Promise<void>(resolve => pendingDirectories.push(resolve));
    return { currentDeviceId: 'this-computer', ...(parameters.has('projectViewer') && {
      currentDeviceId: '00000000-0000-4000-8000-000000000001', currentDeviceName: 'Windows 工作站',
    }), identity: { baseUrl: 'https://fixture.test', userId: 'owner' },
      devices, ...(parameters.has('localAgent') && {
        currentDevicePlatform: 'windows', currentDeviceIpAddress: '192.168.0.15',
        devices: [...devices.map((device, index) => ({ ...device, ipAddress: '192.168.0.' + (20 + index),
          capabilities: index === 1 ? [] : ['remote-command'] })),
        ...(parameters.has('projectRemote') ? [{ deviceId: '00000000-0000-4000-8000-000000000001',
          name: 'Windows 工作站', platform: 'windows', online: true, capabilities: ['remote-command'] }] : []),
        ...Array.from({ length: parameters.has('moreHosts') ? 22 : 0 }, (_, index) => ({
          deviceId: 'host-' + index, name: 'Studio ' + (index + 1), platform: 'linux', online: true,
          capabilities: ['remote-command'],
        }))],
      }), ...(parameters.has('phoneChats') && { phones: androidDeviceFixtures }) };
  }
  if (command === 'gui_remote_open') {
    const socket = new WebSocket(endpoint);
    sockets.set(args.request.clientId, socket);
    let sequence = 0;
    socket.onopen = () => socket.send(JSON.stringify({ type: 'authenticate', role: 'mobile',
      transportVersion: Number(parameters.get('transportVersion') ?? 1),
      deviceId: args.request.deviceId, publicKey: args.request.publicKey }));
    socket.onmessage = event => args.events.onmessage({ sequence: ++sequence,
      events: [{ type: 'message', data: String(event.data) }] });
    socket.onclose = event => args.events.onmessage({ sequence: 0, events: [{ type: 'closed', code: event.code }] });
    return;
  }
  if (command === 'gui_remote_send') return sockets.get(args.request.clientId)!.send(JSON.stringify(args.request.message));
  if (command === 'gui_remote_close') { sockets.get(args.request.clientId)?.close(); sockets.delete(args.request.clientId); return; }
  if (command === 'gui_remote_ack') return;
  throw new Error(`Unexpected native command: ${command}`);
}

const nativeDashboard = parameters.has('androidDisplay') || parameters.has('references');
Object.assign(window, { ...(nativeDashboard && { isTauri: true }), __TAURI_INTERNALS__: { invoke,
  metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
  transformCallback: (callback: (value: unknown) => void) => { callbacks.set(++callbackId, callback); return callbackId; },
  unregisterCallback: (id: number) => { callbacks.delete(id); } },
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: (_event: string, id: number) => { listeners.delete(id); } },
  remoteGuiFixture: { commands, beats: () => beats, setFontSize: saveGuiFontSize, setThemeMode: applyThemeMode,
    emitLanguage(payload: string) {
      for (const [id, event] of listeners) {
        if (event === 'codex-switch:language-changed') callbacks.get(id)?.({ event, id, payload });
      }
    },
    emitGuiEvent(payload: unknown) {
      for (const [id, event] of listeners) {
        if (event === 'codex-gui-event' || (parameters.has('references') && event === 'codex-gui-transport-event')) {
          callbacks.get(id)?.({ event, id, payload });
        }
      }
    },
    pauseDirectory: () => { holdDirectory = true; },
    copyImage: () => { clipboardImages = [{ mimeType: 'image/png', data: previewImage.split(',')[1] }]; },
    dropFiles: (position: { x: number; y: number }) => {
      for (const [id, event] of listeners) {
        if (event === 'tauri://drag-drop') callbacks.get(id)?.({ event, id,
          payload: { paths: ['C:\\private\\dropped.png', 'C:\\private\\notes.txt'], position } });
      }
    },
    pauseClipboard: () => { holdClipboard = true; },
    releaseClipboard: () => { holdClipboard = false; pendingClipboard.splice(0).forEach(resolve => resolve()); },
    releaseDirectory: () => { holdDirectory = false; pendingDirectories.splice(0).forEach(resolve => resolve()); } } });
if (parameters.has('androidDisplay')) {
  // The transport determines whether Tauri is present at import time. Install the bridge first.
  const { ToolUpdateHost } = await import('../src/remoteChat/toolUpdates');
  displayFeed = new ToolUpdateHost(async input => {
    if (input.operation !== 'guiAndroidDisplayV1') throw new Error('Unsupported test subscription');
    return window.observeAndroidState();
  }, async ({ params }) => {
    for (const [id, event] of listeners) {
      if (event === 'gui-tool-updated') callbacks.get(id)?.({ event, id, payload: params });
    }
  });
  // A Chromium page has no native window manager. Keep the same independent-window browser driver as Web.
  const { androidWindows, browserAndroidDriver } = await import('../src/pages/discovery/androidWindows');
  androidWindows.driver = (_group, openMain) => browserAndroidDriver(openMain);
}
if (parameters.has('ports')) await import('../src/main');
else if (!parameters.has('projectAgent')) await import('./remote-gui-harness');

declare global {
  interface Window {
    referenceCommand: (command: string, args: unknown) => Promise<unknown>;
    runAgentCommand: (request: object) => Promise<void>;
    remoteGuiFixture: {
    emitLanguage(payload: string): void;
    emitGuiEvent(payload: unknown): void;
    commands: string[]; beats: () => number; pauseDirectory: () => void; releaseDirectory: () => void;
    setFontSize: (size: number) => boolean;
    setThemeMode: (mode: 'light' | 'dark') => void;
    copyImage: () => void; pauseClipboard: () => void; releaseClipboard: () => void;
    dropFiles: (position: { x: number; y: number }) => void;
  } }
}
