import { randomBytes, randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';

type Claim = { sessionId: string; resumeToken: string };
type Registration = {
  type: string; role: string; deviceId: string; transportVersion: number;
  publicKey?: string; sessions?: Claim[]; resume?: Claim;
};
function send(socket: WebSocket | undefined, frame: object) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
}

/** Single test account and device. Only the desktop can restore a claim after a coordinator restart. */
export class HotChatSessions {
  private desktop?: WebSocket;
  private mobile?: WebSocket;
  private claim?: Claim;

  join(socket: WebSocket, frame: Registration) {
    if (frame.type !== 'authenticate' || frame.transportVersion !== 2 || frame.deviceId !== 'computer') {
      throw new Error('Unexpected test registration');
    }
    if (frame.role === 'desktop') {
      const claim = frame.sessions?.[0];
      if (claim && this.claim && !this.matches(claim)) throw new Error('Unexpected desktop proof');
      this.desktop = socket;
      this.claim = claim;
      send(socket, { type: 'registered' });
      if (claim && this.mobile) this.resume(claim);
      return;
    }
    if (frame.role !== 'mobile' || !frame.publicKey) throw new Error('Unexpected test client');
    if (!this.desktop || (frame.resume && !this.claim)) { socket.close(4004); return; }
    if (frame.resume) {
      if (!this.matches(frame.resume)) throw new Error('Unexpected mobile proof');
      this.mobile = socket;
      this.resume(frame.resume);
      return;
    }
    if (this.mobile) throw new Error('Unexpected second test session');
    this.mobile = socket;
    this.claim = { sessionId: randomUUID(), resumeToken: randomBytes(32).toString('hex') };
    const pairing = { ...this.claim, transportVersion: 2, iceServers: [], expiresAt: Date.now() + 300_000 };
    send(this.desktop, { ...pairing, type: 'peer-open', publicKey: frame.publicKey });
    send(socket, { ...pairing, type: 'paired' });
  }

  private matches(claim: Claim) {
    return this.claim?.sessionId === claim.sessionId && this.claim.resumeToken === claim.resumeToken;
  }

  private resume({ sessionId }: Claim) {
    const frame = { type: 'resumed', sessionId, expiresAt: Date.now() + 300_000 };
    send(this.desktop, frame);
    send(this.mobile, frame);
  }

  route(socket: WebSocket, frame: { type: string; sessionId: string }) {
    if (!this.claim || frame.sessionId !== this.claim.sessionId
      || (socket !== this.desktop && socket !== this.mobile)
      || !['signal', 'relay', 'peer-close'].includes(frame.type)) throw new Error('Unexpected test frame');
    send(socket === this.desktop ? this.mobile : this.desktop, frame);
    if (frame.type === 'peer-close') { this.claim = undefined; this.mobile = undefined; }
  }

  disconnect(socket: WebSocket) {
    if (socket !== this.mobile && socket !== this.desktop) return;
    const other = socket === this.mobile ? this.desktop : this.mobile;
    if (socket === this.mobile) this.mobile = undefined;
    else this.desktop = undefined;
    if (this.claim) send(other, { type: 'peer-offline', sessionId: this.claim.sessionId });
  }
}
