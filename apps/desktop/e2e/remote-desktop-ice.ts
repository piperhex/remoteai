import { DesktopUpdateHost } from '../src/remoteDesktop/hostUpdates';
import { GuiToolUpdates, TOOL_EVENT } from '../../../shared/remote-chat/toolUpdates';
import { DesktopIceExchange } from '../../../shared/remote-desktop/iceExchange';
import { desktopClient, type DesktopSignal } from '../../../shared/remote-desktop/protocol';

/** Hold back viewer ICE until the host delivers candidates, so peer-reflexive discovery cannot mask a lost update. */
function peers() {
  const host = new RTCPeerConnection(), viewer = new RTCPeerConnection();
  const toHost: RTCIceCandidateInit[] = [], toViewer: RTCIceCandidateInit[] = [];
  const channel = host.createDataChannel('desktop-ice-check');
  let pushed = false;
  const requests: DesktopSignal[] = [];
  const connected = new Promise<void>((resolve, reject) => {
    channel.onopen = () => channel.send('ready');
    channel.onerror = () => reject(new Error('Data channel failed'));
    viewer.ondatachannel = event => {
      event.channel.onmessage = message => { if (message.data === 'ready') resolve(); };
    };
  });
  host.onicecandidate = event => { if (event.candidate) toViewer.push(event.candidate.toJSON()); };
  async function drain() {
    if (!pushed) return;
    for (const value of toHost.splice(0)) await host.addIceCandidate(value);
  }
  return {
    host, viewer, connected, requests,
    collect: async () => ({ candidates: toViewer.splice(0) }),
    release: () => { pushed = true; return drain(); },
    async signal(body: DesktopSignal) {
      requests.push(body);
      if (body.answer) await host.setRemoteDescription({ type: 'answer', sdp: body.answer });
      toHost.push(...body.candidates);
      await drain();
      return { candidates: [] };
    },
  };
}

async function negotiate(pair: ReturnType<typeof peers>, ice: DesktopIceExchange, diagnostics: () => object) {
  const offer = await pair.host.createOffer();
  await pair.host.setLocalDescription(offer);
  await pair.viewer.setRemoteDescription(offer);
  const answer = await pair.viewer.createAnswer();
  await pair.viewer.setLocalDescription(answer);
  if (!await ice.answer(answer.sdp)) throw new Error('ICE answer failed');
  let deadline: number | undefined;
  try {
    await Promise.race([pair.connected, new Promise<never>((_, reject) => {
      deadline = window.setTimeout(() => reject(new Error(JSON.stringify({
        ...diagnostics(), signals: pair.requests.length,
        host: pair.host.connectionState, viewer: pair.viewer.connectionState,
      }))), 20_000);
    })]);
  } finally {
    window.clearTimeout(deadline);
  }
}

export async function connectLegacyDesktopIce() {
  const pair = peers();
  let reads = 0, delivered = 0, failures = 0;
  const ice = new DesktopIceExchange({
    pc: pair.viewer,
    async signal(body) {
      const reply = await pair.signal(body);
      if (body.answer || body.candidates.length || pair.viewer.iceGatheringState !== 'complete') return reply;
      // The first read after local gathering completes still has no host candidates.
      reads++;
      return reads === 1 ? reply : pair.collect();
    },
    candidate: () => { delivered++; void pair.release().catch(() => failures++); },
    failed: () => { failures++; },
  });
  try {
    await negotiate(pair, ice, () => ({ reads, delivered, failures }));
    return { reads, delivered, failures, answers: pair.requests.filter(value => value.answer).length };
  } finally {
    ice.close(); pair.host.close(); pair.viewer.close();
  }
}

export async function connectDesktopIce(endpoint: string) {
  const socket = new WebSocket(endpoint);
  const pair = peers();
  const host = new DesktopUpdateHost(pair.collect, async event => { socket.send(JSON.stringify(event)); });
  const updates = new GuiToolUpdates(async body =>
    host.handle({ method: 'request', id: 'test', kind: 'request', body })?.data);
  updates.setConnected(true);
  const client = desktopClient(async () => { throw new Error('Unexpected request'); }, undefined, undefined, updates.watch);
  let pushes = 0, failures = 0;
  socket.onmessage = event => {
    const update = JSON.parse(event.data);
    if (update.method !== TOOL_EVENT) return;
    pushes++;
    updates.receive(update.params);
    void pair.release().catch(() => failures++);
  };
  const ice = new DesktopIceExchange({ pc: pair.viewer, signal: pair.signal, failed: () => { failures++; },
    watch: (...args) => client.watchIce!('display', ...args) });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error('WebSocket failed'));
    });
    await negotiate(pair, ice, () => ({ pushes, failures, watching: host.size }));
    ice.close();
    return { pushes, failures, remaining: host.size,
      answers: pair.requests.filter(value => value.answer).length,
      empty: pair.requests.filter(value => !value.answer && !value.candidates.length).length };
  } finally {
    ice.close(); host.close(); socket.close(); pair.host.close(); pair.viewer.close();
  }
}
