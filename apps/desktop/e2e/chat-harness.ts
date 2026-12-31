import { keyPair } from '../../../shared/remote-chat/cipher';
import { ChatLink } from '../../../shared/remote-chat/link';
import { RtcPeer } from '../../../shared/remote-chat/rtcPeer';
import { ChatRpc } from '../../../shared/remote-chat/rpc';
import { parseMessage, type IceServer, type RpcMessage, type RpcRequest, type Signal }
  from '../../../shared/remote-chat/protocol';
import { demoResponse, demoState, changeDemoSidebar, emitDemoEvent } from './demo-conversation';
import type { GuiEvent } from '../../../shared/conversation/types';
import { setDemoReview } from './demo-task-review';
import { changeDemoComposer } from './demo-composer';
import { demoSkillsDelay, setDemoSkills } from './demo-skills';
import { downloadFixture, fileDownloadResponse } from './file-download-fixture';
import { setChatConnectionMode } from '../../../shared/remote-chat/policy';
import { UNSUPPORTED_OPERATION } from '../../../shared/remote-chat/connectionErrors';

const query = new URLSearchParams(location.search);
if (query.has('webProject')) (await import('./project-computer-fixture')).installWebProjectFixture();
const gitFeed = query.has('gitHost')
  ? (await import('./git-staging-host')).installGitHost(query.get('gitHost') === 'staging') : undefined;
const desktopFixture = query.has('remote-desktop') ? import('../../web/e2e/remote-desktop-fixture') : undefined;
const desktopRequests = new Map<string, Promise<RpcMessage>>();
const desktop = query.get('role') === 'desktop';
const blocked = query.get('blocked') === 'true';
const keys = keyPair((size) => crypto.getRandomValues(new Uint8Array(size)));
let socket: WebSocket;
let link: ChatLink;
const links = new Map<string, ChatLink>();
const android = typeof window.observeAndroidState === 'function' ? await import('../src/remoteChat/toolUpdates') : null;
const displayFeeds = new Map<string, import('../src/remoteChat/toolUpdates').ToolUpdateHost>();
// The real host broadcasts events to every phone; a reconnect must not redirect another phone's stream.
const broadcastLink: Pick<ChatLink, 'send'> = { send: async (message) => {
  await Promise.all([...links.values()].filter(activeLink => activeLink.connectionMode !== 'offline')
    .map(activeLink => activeLink.send(message)));
} };
const events: unknown[] = [];
const modes: string[] = [];
const errors: string[] = [];
let executions = 0;
let settingsDelay = 0;
let submissionDelay = 0;
let historyDelay = 0;
let tokenSummaryDelay = 0;
let heartbeats = 0;
setInterval(() => { heartbeats += 1; }, 20);
const requests = new Map<string, RpcMessage>();
const rpc = new ChatRpc({ prefix: `browser:${keys.publicKey}`,
  send: (request) => link.send(request), event: (event) => events.push(event) });
function connectSocket() {
  socket = new WebSocket(query.get('socket')!);
  socket.onopen = () => socket.send(JSON.stringify({ type: 'authenticate', role: desktop ? 'desktop' : 'mobile',
  deviceId: query.get('device') || 'computer', publicKey: keys.publicKey,
  transportVersion: Number(query.get('transportVersion') ?? 1) }));
  socket.onmessage = receive;
  socket.onclose = () => {
    for (const feed of displayFeeds.values()) feed.close();
    displayFeeds.clear();
    for (const activeLink of links.values()) activeLink.close();
    links.clear();
    // The PC stays running when a phone leaves; preserve demo history across coordinator reconnections.
    if (desktop && query.has('demo')) setTimeout(connectSocket, 200);
  };
}
connectSocket();

function demoError(error: unknown) {
  return error instanceof Error && error.message === UNSUPPORTED_OPERATION
    ? UNSUPPORTED_OPERATION : '暂时无法完成此操作，请重试。';
}

async function receive({ data }: MessageEvent<string>) {
  const frame = parseMessage(data);
  if (frame.type === 'registered') { document.querySelector('#status')!.textContent = 'registered'; return; }
  if (frame.type === 'paired' || frame.type === 'peer-open') {
    const fixtureDeviceId = (frame.clientInfo as { fixtureDeviceId?: string } | undefined)?.fixtureDeviceId;
    const sessionLink: ChatLink = new ChatLink({ sessionId: String(frame.sessionId), desktop, secret: keys.secret,
      transportVersion: Number(frame.transportVersion),
      publicKey: desktop ? String(frame.publicKey) : undefined, iceServers: frame.iceServers as IceServer[],
      createPeer: (options) => blocked ? { offer: async () => undefined, accept: async () => undefined, close() {} }
        : new RtcPeer(options, () => new RTCPeerConnection({ iceServers: options.iceServers })),
      signal: (signal) => socket.send(JSON.stringify(signal)), relayBuffered: () => socket.bufferedAmount,
      mode: (mode) => {
        setChatConnectionMode(mode); modes.push(mode); document.querySelector('#status')!.textContent = mode; rpc.retry();
      },
      error: (message) => errors.push(message), message: (message) => {
        if (!desktop) { rpc.receive(message); return; }
        if (message.kind !== 'request') return;
        if (window.demoHostRequest) {
          const owner = String(frame.sessionId);
          const response = displayFeeds.get(owner)?.handle(message);
          if (response) {
            void sessionLink.send(response).catch(error => errors.push(String(error)));
            return;
          }
          void window.demoHostRequest(message, owner, original => demoResponse(original, broadcastLink, fixtureDeviceId))
            .then(data => sessionLink.send({ kind: 'response', id: message.id, data }),
              error => sessionLink.send({ kind: 'response', id: message.id,
                error: gitFeed ? demoError(error) : String(error) }))
            .catch(error => errors.push(String(error)));
          return;
        }
        if (desktopFixture && (message.body as { operation?: string })?.operation === 'remoteDesktop') {
          const target = sessionLink;
          let task = desktopRequests.get(message.id);
          if (!task) {
            task = desktopFixture.then(fixture => fixture.desktopRequest(message.body as object))
              .then(data => ({ kind: 'response' as const, id: message.id, data }))
              .catch(error => ({ kind: 'response' as const, id: message.id, error: String(error) }));
            desktopRequests.set(message.id, task);
          }
          void task.then(response => target.send(response)).catch(error => errors.push(String(error)));
          return;
        }
        let response = requests.get(message.id);
        if (!response) {
          executions += 1;
          try {
            response = { kind: 'response', id: message.id,
              data: query.has('download') ? fileDownloadResponse(message.body)
                : query.has('demo') ? structuredClone(demoResponse(message, broadcastLink, fixtureDeviceId))
                  : message.body };
          } catch (error) {
            // Match the desktop boundary: a failed operation must not tear down the encrypted connection.
            response = { kind: 'response', id: message.id,
              error: demoError(error) };
          }
          if ((message.body as { operation?: string })?.operation !== 'fileRead') requests.set(message.id, response);
        }
        const target = sessionLink;
        const isSettings = ['composerSet', 'modelsRefresh'].includes(
          String((message.body as { operation?: string })?.operation));
        const isSubmission = ['queueEnqueue', 'send', 'steer'].includes(
          String((message.body as { operation?: string })?.operation));
        const isHistory = (message.body as { operation?: string } | undefined)?.operation === 'syncHistory';
        const isSkills = (message.body as { operation?: string } | undefined)?.operation === 'skills';
        const isTokenSummary = (message.body as { operation?: string } | undefined)?.operation === 'tokenSummary';
        const send = () => { void target.send(response).catch((error: unknown) => errors.push(String(error))); };
        if (isSubmission && submissionDelay) setTimeout(send, submissionDelay);
        else if (isSettings && settingsDelay) setTimeout(send, settingsDelay);
        else if (isHistory && historyDelay) setTimeout(send, historyDelay);
        else if (isSkills && demoSkillsDelay()) setTimeout(send, demoSkillsDelay());
        else if (isTokenSummary && tokenSummaryDelay) setTimeout(send, tokenSummaryDelay);
        else if (query.has('demo') && (message.body as { operation?: string })?.operation === 'fileRead') {
          setTimeout(send, 300);
        }
        else send();
      },
    });
    link = sessionLink;
    if (gitFeed) {
      const owner = String(frame.sessionId);
      displayFeeds.get(owner)?.close();
      displayFeeds.set(owner, gitFeed(sessionLink, original => demoResponse(original, broadcastLink, fixtureDeviceId)));
    } else if (android) {
      const owner = String(frame.sessionId);
      displayFeeds.get(owner)?.close();
      displayFeeds.set(owner, new android.ToolUpdateHost(async input => {
        if (input.operation !== 'guiAndroidDisplayV1') throw new Error('Unsupported test subscription');
        return window.observeAndroidState(owner);
      }, event => sessionLink.send({ kind: 'event', event })));
    }
    links.set(String(frame.sessionId), sessionLink);
    if (typeof frame.expiresAt === 'number') sessionLink.renew(frame.expiresAt);
    if (desktop) socket.send(JSON.stringify({ type: 'signal', sessionId: frame.sessionId,
      payload: { kind: 'key', key: keys.publicKey } }));
    else await link.offer();
    return;
  }
  // Reconnecting clients can overlap with an old socket that is still closing.
  const target = links.get(String(frame.sessionId));
  if (!target) return;
  if (frame.type === 'peer-offline') target.setRelayAvailable(false);
  if (frame.type === 'resumed') {
    target.renew(Number(frame.expiresAt));
    target.setRelayAvailable(true);
  }
  if (frame.type === 'signal') await target.acceptSignal(frame.payload as Signal);
  if (frame.type === 'relay-ready') target.enableRelay();
  if (frame.type === 'relay') target.receive(String(frame.payload));
  if (frame.type === 'peer-close') {
    displayFeeds.get(String(frame.sessionId))?.close();
    displayFeeds.delete(String(frame.sessionId));
    links.delete(String(frame.sessionId)); target.close();
  }
}

declare global {
  interface Window {
    demoHostRequest?: (message: RpcRequest, owner: string,
      dispatch: (original: RpcRequest) => unknown) => Promise<unknown>;
    chatTest: { modes: string[]; errors: string[]; events: unknown[]; request: (text: string) => Promise<unknown>;
      fallback: () => void; stream: (text: string) => Promise<void>; executions: () => number; beats: () => number;
      demoState: typeof demoState; setReview: typeof setDemoReview;
      emitEvent: (event: GuiEvent) => Promise<void>;
      setComposer: (input: unknown) => void; setSidebar: (action: string) => void;
      setSettingsDelay: (milliseconds: number) => void; setHistoryDelay: (milliseconds: number) => void;
      setSkills: typeof setDemoSkills;
      setTokenSummaryDelay: (milliseconds: number) => void;
      setSubmissionDelay: (milliseconds: number) => void };
    downloadFixture: (path: string) => ReturnType<typeof downloadFixture>;
  }
}
window.chatTest = { modes, errors, events, request: (text) => rpc.request('request', { text }),
  fallback: () => link.fallback(), stream: (text) => broadcastLink.send({ kind: 'event', event: { text } }),
  executions: () => executions, beats: () => heartbeats, demoState, setReview: setDemoReview,
  emitEvent: event => emitDemoEvent(event, broadcastLink),
  setComposer: (input) => { changeDemoComposer(input, broadcastLink); },
  setSkills: setDemoSkills,
  setSubmissionDelay: (milliseconds) => { submissionDelay = Math.max(0, Math.min(20000, milliseconds)); },
  setTokenSummaryDelay: (milliseconds) => { tokenSummaryDelay = Math.max(0, Math.min(20000, milliseconds)); },
  setSettingsDelay: (milliseconds) => { settingsDelay = Math.max(0, Math.min(5000, milliseconds)); },
  setHistoryDelay: (milliseconds) => { historyDelay = Math.max(0, Math.min(5000, milliseconds)); },
  setSidebar: (action) => { changeDemoSidebar(action, broadcastLink); } };
window.downloadFixture = (path) => downloadFixture(rpc, path);
