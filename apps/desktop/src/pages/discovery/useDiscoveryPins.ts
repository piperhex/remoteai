import { useEffect, useState } from 'react';
import { isDiscoveryTool, type DiscoveryTool } from './tools';

const STORAGE_KEY = 'codex-switch:discovery-sidebar-tools';

function readPins(): DiscoveryTool[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(saved) ? [...new Set(saved.filter(isDiscoveryTool))] : [];
  } catch {
    return [];
  }
}

export function useDiscoveryPins() {
  const [pinned, setPinned] = useState(readPins);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) setPinned(readPins());
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  const toggle = (tool: DiscoveryTool) => {
    const next = pinned.includes(tool) ? pinned.filter(item => item !== tool) : [...pinned, tool];
    setPinned(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch { /* Keep the current window usable when browser storage is unavailable. */ }
  };
  return { pinned, toggle };
}

export type DiscoveryPins = ReturnType<typeof useDiscoveryPins>;
