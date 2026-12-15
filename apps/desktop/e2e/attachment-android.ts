import type { WebSocket } from 'ws';
import type { AttachmentBroker } from './lounge-attachments-support';

export function pair(socket: WebSocket, path: string | undefined, broker: AttachmentBroker) {
  if (path === '/lounge/socket') {
    socket.on('message', data => {
      const { type } = JSON.parse(data.toString());
      if (type === 'authenticate') socket.send(JSON.stringify({
        type: 'ready', user: { id: 'discovery', account: 'discovery@example.test' }, attachments: true,
      }));
      if (type === 'ping') socket.send(JSON.stringify({ type: 'pong' }));
    });
  } else if (path === '/device-chat') {
    broker.connect({
      send: text => socket.send(text), onClose: fn => socket.on('close', fn),
      onMessage: fn => socket.on('message', (data, binary) => {
        if (binary && Buffer.isBuffer(data)) fn(data);
        else fn(data.toString());
      }),
    });
  } else socket.close();
}
