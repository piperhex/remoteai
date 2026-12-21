import type { FileSidebarState } from '../../../shared/library/FileSidebarButton';
import type { EditorCommand, EditorEvent } from '../../../shared/workbooks/protocol';

export type FrameCommand = EditorCommand | { type: 'fileSidebar'; sidebar?: FileSidebarState };
type Transport = { postMessage(message: string): void };
type HostWindow = Window & { ReactNativeWebView?: Transport; receiveWorkbook?: (message: EditorCommand) => void };
const host = window as HostWindow;

function encode(bytes: Uint8Array) {
  const step = 0x8000;
  let raw = '';
  for (let i = 0; i < bytes.length; i += step) raw += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(raw);
}

export function send(event: EditorEvent | { type: 'toggleFileSidebar' }) {
  // Some native WebViews inject their bridge into subframes as well. The project tab owns its frame.
  if (parent !== window || !host.ReactNativeWebView) return parent.postMessage(event, '*');
  const bytes = event.type === 'snapshot' && event.bytes;
  host.ReactNativeWebView.postMessage(JSON.stringify(bytes ? { ...event, bytes: encode(bytes) } : event));
}

export function connect(receive: (message: FrameCommand) => void) {
  const browser = (event: MessageEvent<FrameCommand>) => {
    if (event.source === parent && parent !== window) receive(event.data);
  };
  host.receiveWorkbook = message => {
    if (message.type === 'open' && typeof message.bytes === 'string') {
      message.bytes = Uint8Array.from(atob(message.bytes), value => value.charCodeAt(0));
    }
    receive(message);
  };
  window.addEventListener('message', browser);
  send({ type: 'ready' });
  return () => {
    window.removeEventListener('message', browser);
    delete host.receiveWorkbook;
  };
}
