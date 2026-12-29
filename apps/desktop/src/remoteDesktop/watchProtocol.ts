import { object, type RpcRequest } from '../../../../shared/remote-chat/protocol';
import { TOOL_UNWATCH, TOOL_WATCH } from '../../../../shared/remote-chat/toolUpdates';
import { DESKTOP_OPERATION } from '../../../../shared/remote-desktop/protocol';

type Body = Record<string, unknown>;
export interface DesktopRead { body: Body; delay: number }
const validKeys = (value: Body, names: string[]) => Object.keys(value).every(key => names.includes(key));
const invalid = () => new Error('Invalid desktop subscription');

/** Reconstruct the local request. Only explicit viewer actions may provide SDP, ICE or security changes. */
export function desktopRead(input: unknown): DesktopRead {
  const value = object(input);
  const { operation, action, id } = value;
  if (operation !== DESKTOP_OPERATION) throw invalid();
  if (action === 'permissions' && validKeys(value, ['operation', 'action'])) {
    return { body: { operation, action }, delay: 3000 };
  }
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(id)) throw invalid();
  const basic = ['operation', 'action', 'id'];
  if (action === 'inputFocus' && validKeys(value, basic)) {
    return { body: { operation, action, id }, delay: 250 };
  }
  if (action === 'security' && validKeys(value, [...basic, 'change'])
    && (value.change === undefined || !Object.keys(object(value.change)).length)) {
    return { body: { operation, action, id, change: {} }, delay: 1500 };
  }
  if (action !== 'iceCandidates' || !validKeys(value, [...basic, 'directUpgrade', 'relayStandby'])
    || (value.directUpgrade !== undefined && value.relayStandby !== undefined)) throw invalid();
  const body: Body = { operation, action: 'signal', id, candidates: [] };
  for (const key of ['directUpgrade', 'relayStandby']) {
    if (value[key] === undefined) continue;
    const probe = object(value[key]);
    const { generation } = probe;
    if (!validKeys(probe, ['generation']) || typeof generation !== 'number'
      || !Number.isInteger(generation) || generation < 1 || generation > 1_000_000) throw invalid();
    body[key] = { generation, action: 'signal' };
  }
  return { body, delay: 250 };
}

export function desktopControl(request: RpcRequest, owns: (id: string) => boolean) {
  if (request.kind !== 'request' || request.method !== 'request') return;
  try {
    const body = object(request.body);
    const { operation, watchId, input } = body;
    if (typeof watchId !== 'string' || !/^[\w-]{1,80}$/.test(watchId)) return;
    if (operation === TOOL_UNWATCH && validKeys(body, ['operation', 'watchId']) && owns(watchId)) {
      return { watchId };
    }
    if (operation === TOOL_WATCH && validKeys(body, ['operation', 'watchId', 'input'])) {
      return { watchId, read: desktopRead(input) };
    }
  } catch { /* Malformed inputs have no subscription privileges. */ }
}

const MAX_CANDIDATES = 128;

/** Native signal replies drain a queue. Project only candidates and suppress duplicates in this generation. */
export function newCandidates(reply: unknown, seen: Set<string>) {
  const { candidates } = object(reply);
  if (!Array.isArray(candidates) || candidates.length > MAX_CANDIDATES) throw invalid();
  const next: RTCIceCandidateInit[] = [];
  for (const entry of candidates) {
    const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = object(entry);
    if (typeof candidate !== 'string' || !candidate || candidate.length > 4096
      || (sdpMid != null && (typeof sdpMid !== 'string' || sdpMid.length > 256))
      || (sdpMLineIndex != null && (typeof sdpMLineIndex !== 'number' || !Number.isInteger(sdpMLineIndex)
        || sdpMLineIndex < 0 || sdpMLineIndex > 65535))
      || (usernameFragment != null && (typeof usernameFragment !== 'string' || usernameFragment.length > 256))) {
      throw invalid();
    }
    const item: RTCIceCandidateInit = { candidate, ...(sdpMid !== undefined && { sdpMid }),
      ...(sdpMLineIndex !== undefined && { sdpMLineIndex }),
      ...(usernameFragment !== undefined && { usernameFragment }) };
    const identity = JSON.stringify(item);
    if (seen.has(identity)) continue;
    if (seen.size >= MAX_CANDIDATES) throw invalid();
    seen.add(identity);
    next.push(item);
  }
  return next;
}
