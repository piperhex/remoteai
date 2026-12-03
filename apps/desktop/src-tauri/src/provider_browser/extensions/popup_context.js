function bindActionTab(extension, windowId) {
  if (window !== window.top || location.protocol !== 'chrome-extension:'
    || location.hostname !== extension || !globalThis.chrome?.tabs?.query) return;
  const query = chrome.tabs.query.bind(chrome.tabs);
  chrome.tabs.query = function (filter, callback) {
    if (!filter) return query(...arguments);
    const hasWindow = Number.isInteger(filter.windowId);
    const current = filter.currentWindow || filter.lastFocusedWindow || filter.windowId === -2
      || (!hasWindow && filter.active === true && filter.currentWindow !== false && filter.lastFocusedWindow !== false);
    if (!current) return query(...arguments);
    if (windowId === null) {
      if (typeof callback === 'function') { queueMicrotask(() => callback([])); return; }
      return Promise.resolve([]);
    }
    const target = { ...filter, windowId };
    delete target.currentWindow;
    delete target.lastFocusedWindow;
    return typeof callback === 'function' ? query(target, callback) : query(target);
  };
}
