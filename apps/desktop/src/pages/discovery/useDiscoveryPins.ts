import { useDiscoveryPins as useSidebarPins } from '../../../../../shared/navigation/useDiscoveryPins';
import { isDiscoveryTool } from './tools';

const preferences = { key: 'codex-switch:discovery-sidebar-tools', defaults: [], accepts: isDiscoveryTool };

export function useDiscoveryPins() {
  return useSidebarPins(preferences);
}

export type DiscoveryPins = ReturnType<typeof useDiscoveryPins>;
