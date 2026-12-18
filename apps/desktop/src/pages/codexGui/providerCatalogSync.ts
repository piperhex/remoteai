import { guiApi } from '../../../../../shared/conversation/api';
import { withModelCatalogTimeout } from './modelCatalogTimeout';
import type { ListResponse, Model } from '../../../../../shared/conversation/types';

const PROVIDER_DISCOVERY_WAIT_MS = 3000;

/** Configuration is authoritative; refresh CLI capabilities without blocking the picker indefinitely. */
export class ProviderCatalogSync {
  private pending?: Promise<boolean>;

  // Retries may reuse a slow capability check, but a new account needs its own request.
  invalidate() { this.pending = undefined; }

  async refresh(signal: AbortSignal): Promise<boolean> {
    if (!this.pending) {
      const request = guiApi.request<ListResponse<Model>>({ operation: 'models' })
        .then(response => response.data.length > 0).catch(() => false);
      this.pending = request;
      void request.finally(() => { if (this.pending === request) this.pending = undefined; });
    }
    try {
      return await withModelCatalogTimeout(this.pending, signal, PROVIDER_DISCOVERY_WAIT_MS);
    } catch {
      // The caller retains configured models and schedules another single-flight capability refresh.
      return false;
    }
  }
}
