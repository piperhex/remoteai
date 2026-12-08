function useChromeWorkerAgent([desktop, mobile]) {
  const worker = self.navigator;
  if (Object.hasOwn(worker, 'userAgent')) return;
  const prototype = Object.getPrototypeOf(worker);
  // WebView2 updates worker Client Hints and requests, but retains the startup UA in WorkerNavigator.
  // Follow the engine's current hints even if the worker outlives the tab that selected Chrome.
  function readAgent() {
    const hints = worker.userAgentData;
    if (hints?.brands.some(({ brand }) => brand === 'Google Chrome')) {
      return hints.mobile ? mobile : desktop;
    }
    if (Object.getOwnPropertyDescriptor(worker, 'userAgent')?.get === readAgent) {
      Reflect.deleteProperty(worker, 'userAgent');
    }
    return Reflect.get(prototype, 'userAgent', worker);
  }
  Object.defineProperty(worker, 'userAgent', { configurable: true, get: readAgent });
}
