import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';

export const hostedEventsPath = '/api/v1/hosted-events';

// The same protocol backs the Node smoke servers and Playwright's in-process routes.
// HTTP remains available for mutations. Idle subscribers never receive empty stream batches.
export function hostedEventsFixture({ key, streams = new Map(), onError = error => { throw error; } } = {}) {
  const peers = new Map();
  const history = [];
  const watches = new Map();
  const streamId = randomUUID();
  const stats = { gui: 0, streams: 0, acknowledgements: 0, batches: 0, events: 0, rejected: 0 };
  function send(peer, frame) {
    peer.send(JSON.stringify(frame));
    if (frame.type === 'batch') stats.batches++;
    if (frame.type === 'event') stats.events++;
  }
  function flush(peer) {
    if (!peer.readers || peer.waiting) return;
    const replies = [];
    for (const reader of peer.readers) {
      const stream = streams.get(reader.id);
      assert.ok(stream && stream.token === reader.token, 'wrong stream capability');
      assert.ok(Number.isSafeInteger(reader.cursor) && reader.cursor >= 0 && reader.cursor <= stream.events.length);
      const events = stream.events.slice(reader.cursor);
      if (events.length) replies.push({ id: reader.id, poll: { events, closed: false } });
    }
    if (replies.length) {
      peer.waiting = true;
      send(peer, { type: 'batch', data: replies });
    }
  }
  function connect(sendText, close) {
    const connectionId = randomUUID();
    const peer = { send: sendText, connectionId };
    function receive(raw) {
      try {
        const message = JSON.parse(String(raw));
        assert.equal(message.type, 'subscribe');
        const first = !peer.channel;
        if (first && key && message.accessKey !== key) {
          stats.rejected++;
          close(4001);
          return;
        }
        if (first) {
          assert.ok(message.channel === 'gui' || message.channel === 'streams');
          peer.channel = message.channel;
          peers.set(connectionId, peer);
          stats[message.channel]++;
          send(peer, { type: 'ready', connectionId });
        } else {
          assert.equal(message.channel, peer.channel);
          assert.equal(message.accessKey, undefined, 'the key belongs only to the first frame');
        }
        if (peer.channel === 'gui') {
          assert.ok(Array.isArray(message.viewedThreads));
          if (!first) return;
          const reset = Boolean(message.cursor && message.cursor.streamId !== streamId);
          const index = !message.cursor || reset ? history.length : message.cursor.sequence;
          assert.ok(Number.isSafeInteger(index) && index >= 0 && index <= history.length);
          send(peer, { type: 'batch', data: { cursor: { streamId, sequence: history.length },
            events: history.slice(index), reset } });
        } else {
          assert.ok(Array.isArray(message.streams) && message.streams.length <= 64);
          if (peer.waiting) stats.acknowledgements++;
          peer.readers = message.streams;
          peer.waiting = false;
          flush(peer);
        }
      } catch (error) {
        close(4002);
        onError(error);
      }
    }
    return { receive, disconnect() {
      peers.delete(connectionId);
      for (const [watchId, owner] of watches) if (owner.connectionId === connectionId) watches.delete(watchId);
    } };
  }

  return {
    stats,
    push(...events) {
      history.push(...events);
      for (const peer of peers.values()) if (peer.channel === 'gui') {
        send(peer, { type: 'batch', data: { cursor: { streamId, sequence: history.length }, events, reset: false } });
      }
      return history.length;
    },
    event(connectionId, name, payload) {
      const peer = peers.get(connectionId);
      assert.ok(peer?.channel === 'gui', 'scoped event requires a live authenticated GUI subscription');
      send(peer, { type: 'event', name, payload });
    },
    watch({ connectionId, input, watchId }, resolve) {
      if (!input) {
        if (watches.get(watchId)?.connectionId === connectionId) watches.delete(watchId);
        return;
      }
      assert.ok(typeof watchId === 'string' && watchId.length > 0);
      watches.set(watchId, { connectionId, input });
      const data = resolve?.(input);
      this.event(connectionId, 'gui-tool-updated', data === undefined ? { watchId, unavailable: true } : { watchId, data });
    },
    pushWatch(operation, data) {
      for (const [watchId, owner] of watches) {
        if (owner.input.operation !== operation) continue;
        this.event(owner.connectionId, 'gui-tool-updated', { watchId, data });
      }
    },
    watchDownloads({ enabled, connectionId, watchId }) {
      if (enabled) this.event(connectionId, 'download-snapshot', {
        watchId, snapshot: { tasks: [], activeIds: [], pauseIds: [] }, browsers: [],
      });
    },
    flush() { for (const peer of peers.values()) flush(peer); },
    attach(server) {
      const sockets = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });
      const upgrade = (request, socket, head) => {
        if (!request.url?.startsWith(hostedEventsPath)) return;
        if (request.url !== hostedEventsPath || request.headers.origin !== 'http://' + request.headers.host ||
            request.headers['sec-websocket-protocol']) {
          socket.destroy();
          onError(new Error('invalid hosted event origin, URL or protocol'));
          return;
        }
        sockets.handleUpgrade(request, socket, head, client => {
          const { receive, disconnect } = connect(data => client.send(data), code => client.close(code));
          client.on('message', receive);
          client.on('close', disconnect);
          client.on('error', onError);
        });
      };
      server.on('upgrade', upgrade);
      return () => {
        server.off('upgrade', upgrade);
        for (const socket of sockets.clients) socket.terminate();
        sockets.close();
      };
    },
    async route(pageOrContext) {
      await pageOrContext.routeWebSocket('**' + hostedEventsPath, socket => {
        const { receive, disconnect } = connect(raw => socket.send(raw), code => socket.close({ code }));
        socket.onMessage(receive);
        socket.onClose(disconnect);
      });
    },
  };
}
