import { useState } from 'react';
import { browserDocument } from '@remoteai/mind-elixir/browser.js';
import mapScriptUrl from '@remoteai/mind-elixir/runtime.js?url';
import { LoungeAttachmentManager } from '../../../shared/lounge/attachmentManager';
import { MindMapPage } from '../../../shared/mind-map/MindMapPage';
import { DiscoveryPage } from '../src/pages/discovery/DiscoveryPage';
import { useDiscoveryPins } from '../src/pages/discovery/useDiscoveryPins';
import { useDesktopMap } from '../src/pages/discovery/useDesktopMap';
import { desktopDownloadOwner } from '../src/downloads/useDesktopDownloads';
import { translate } from '../src/i18n';

const peers = new LoungeAttachmentManager({ randomId: () => crypto.randomUUID() });

export default function RemoteMindMap() {
  const [open, setOpen] = useState(false);
  const pins = useDiscoveryPins();
  const library = useDesktopMap({ baseUrl: 'https://fixture.test', userId: 'owner', enabled: true,
    authenticated: true, sessionExpired: false }, peers);
  return <main className="lounge-desktop-main" style={{ height: 'calc(100vh - 48px)' }}>
    {open ? <MindMapPage html={browserDocument(mapScriptUrl)} library={library} onBack={() => setOpen(false)}
      downloadOwner={desktopDownloadOwner({ baseUrl: 'https://fixture.test', userId: 'owner' })} />
      : <DiscoveryPage pins={pins} onOpen={key => setOpen(key === 'mind-map')}
        t={(key, values) => translate('zh', key, values)} />}
  </main>;
}
