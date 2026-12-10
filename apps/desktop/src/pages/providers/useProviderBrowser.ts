import { nearestRegularTab } from '../../../../../shared/browser/incognitoTabs';
import { useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import type { Provider } from '../../types';
import { hasMarketPage, validPageLink } from '../../../../../shared/provider-market/pageLink';
import type { MarketItem } from '../../../../../shared/provider-market/types';
import { createBrowserTab, moveTab, navigateTab, openFileInTab, openBrowserDataTab, openExtensionOptionsTab,
  type BrowserAction, type BrowserDataPageKind, type BrowserTab }
  from '../../../../../shared/provider-market/browserState';
import type { BrowserSurfaceProps } from '../../../../../shared/provider-market/ProviderBrowser';
import { remainingBrowserTabs, reorderBrowserTabs } from '../../../../../shared/provider-market/browserTabCommands';
import type { BrowserFileAddress } from '../../../../../shared/file-preview/resourceAddress';
import type { ExtensionOptionsPage } from '../../../../../shared/browser/extensions/optionsPage';
import type { BrowserClient } from '../../../../../shared/browser/automation';

export function useProviderBrowser() {
  const [open, setOpen] = useState(false);
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  const [activeId, setActiveId] = useState('');
  const [commands, setCommands] = useState<Record<string, BrowserSurfaceProps['command']>>({});
  const sequence = useRef(0);
  const addTab = (tab: BrowserTab) => {
    setTabs((current) => [...current, tab]); setActiveId(tab.id); setOpen(true);
  };
  const openDataPage = (kind: BrowserDataPageKind, opener: string, client?: BrowserClient) => {
    const next = openBrowserDataTab(tabs, kind, opener, client);
    setTabs(next.tabs); setActiveId(next.activeId);
  };
  const openProvider = (provider: Provider) => {
    if (!hasMarketPage(provider) || !provider.marketSource) return;
    addTab(createBrowserTab({ name: provider.name, marketSource: provider.marketSource }));
  };
  const openMarketItem = (item: MarketItem) => {
    if (!validPageLink(item.pageLink)) return;
    addTab(createBrowserTab({ name: item.name, marketSource: { id: item.id, page: item.pageLink } }));
  };
  const closeTabs = (ids: string[]) => {
    const remaining = remainingBrowserTabs(tabs, activeId, ids);
    setTabs(remaining.tabs); setActiveId(remaining.activeId);
    setCommands(current => { const next = { ...current }; ids.forEach(id => { delete next[id]; }); return next; });
    if (!remaining.tabs.length) setOpen(false);
  };
  const navigate = (id: string, url: string) => setTabs((current) => current.map((tab) =>
    tab.id === id ? navigateTab(tab, url) : tab));
  const popup = (id: string, url: string, popupId?: string) => {
    const parent = tabs.find((tab) => tab.id === id);
    if (!parent) return;
    const next = navigateTab(createBrowserTab(), url);
    addTab({ ...next, id: popupId ?? next.id, url, incognito: parent.incognito, title: new URL(url).hostname,
      headers: { ...parent.headers }, headerOrigin: parent.headerOrigin });
  };
  const action = (id: string, action: BrowserAction) => {
    const tab = tabs.find(tab => tab.id === id);
    if ((!isTauri() || tab?.localFiles?.size || tab?.extensionOptions) && (action === 'back' || action === 'forward')) {
      setTabs((current) => current.map((tab) => tab.id === id ? moveTab(tab, action === 'back' ? -1 : 1) : tab));
      return;
    }
    sequence.current += 1;
    setCommands((current) => ({ ...current, [id]: { action, sequence: sequence.current } }));
  };
  return { openProvider, openMarketItem, window: { open, tabs, activeId, commands, onSelect: setActiveId,
    onExitIncognito: (id: string) => {
      if (activeId !== id || !tabs.find(tab => tab.id === id)?.incognito) return;
      const regular = nearestRegularTab(tabs, id);
      closeTabs([id]);
      if (regular) setActiveId(regular.id); else addTab(createBrowserTab());
    },
    onCloseTab: (id: string) => closeTabs([id]), onCloseTabs: closeTabs,
    onReorderTab: (id: string, targetId: string, after: boolean) =>
      setTabs(current => reorderBrowserTabs(current, id, targetId, after)),
    onNewTab: (incognito = false) => addTab({ ...createBrowserTab(), incognito }),
    onOpenDataPage: openDataPage, onClose: () => setOpen(false),
    onOpenExtensionOptions: (page: ExtensionOptionsPage, url: string) => {
      const next = openExtensionOptionsTab(tabs, page, url);
      setTabs(next.tabs); setActiveId(next.activeId);
    },
    onOpenFile: (id: string, address: BrowserFileAddress) =>
      setTabs(current => current.map(tab => tab.id === id ? openFileInTab(tab, address) : tab)),
    onNavigate: navigate, onAction: action, onPopup: popup } };
}
