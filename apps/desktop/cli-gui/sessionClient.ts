import { randomUUID } from 'node:crypto';
import { createPaseoApi, type PaseoClient } from '@getpaseo/client';
import { createHostClient } from '@getpaseo/client/node';

export interface SessionClient extends PaseoClient {
  controls?: {
    changeMode: (id: string, mode: string) => Promise<void>;
    rewindConversation: (id: string, messageId: string) => Promise<void>;
  };
}

/** Use one authenticated SDK connection for the regular handles and the two session operations. */
export function createSessionClient(port: number, password: string): SessionClient {
  const daemon = createHostClient(`ws://127.0.0.1:${port}/ws`, { clientId: randomUUID(), clientType: 'cli', password });
  const api = createPaseoApi(daemon);
  return {
    ...api,
    connect: () => daemon.connect(),
    ensureConnected: () => daemon.ensureConnected(),
    getConnectionState: () => daemon.getConnectionState(),
    close: async () => {
      try { await api.dispose(); }
      finally { await daemon.close(); }
    },
    controls: {
      changeMode: async (id, mode) => { await daemon.setAgentMode(id, mode); },
      // Editing a prompt must never revert files in the user's checkout.
      rewindConversation: async (id, messageId) => { await daemon.rewindAgent(id, messageId, 'conversation'); },
    },
  };
}
