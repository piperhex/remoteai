import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { CompanionPetSize } from '../../../../shared/companionPet/preferences';
import { observePetHitRegion } from './observePetHitRegion';

interface PanelLayout { below: boolean; alignLeft: boolean; available: number }

const root = document.documentElement;
const params = new URLSearchParams(location.search);
const hasInsets = params.has('insetX') && params.has('insetY');
if (hasInsets) {
  root.dataset.petCanvas = 'true';
  root.style.setProperty('--pet-inset-x', `${Number(params.get('insetX'))}px`);
  root.style.setProperty('--pet-inset-y', `${Number(params.get('insetY'))}px`);
}

export function usePetWindowLayout(size: CompanionPetSize, usage: boolean, ready: boolean) {
  const expanded = useRef(false);
  const revision = useRef(0);
  const pending = useRef(Promise.resolve());
  useLayoutEffect(() => {
    if (!hasInsets || !ready) return;
    const pet = document.querySelector('.companion-pet');
    if (pet) return observePetHitRegion(pet);
  }, [ready]);
  const resize = useCallback((open: boolean) => {
    expanded.current = open;
    const request = ++revision.current;
    pending.current = pending.current.then(async () => {
      if (request !== revision.current) return;
      const layout = await invoke<PanelLayout | null>('resize_task_pet_window', { expanded: open, size, usage });
      if (!layout || request !== revision.current) return;
      root.dataset.petPanelBelow = String(layout.below);
      root.dataset.petPanelLeft = String(layout.alignLeft);
      root.style.setProperty('--pet-panel-space', `${layout.available}px`);
    }).catch(console.error);
  }, [size, usage]);

  useEffect(() => {
    if (!hasInsets) return;
    let active = true;
    let timer: number | undefined;
    const moved = () => {
      window.clearTimeout(timer);
      if (active) timer = window.setTimeout(() => resize(expanded.current), 100);
    };
    const off = getCurrentWindow().onMoved(moved);
    const offScale = getCurrentWindow().onScaleChanged(moved);
    return () => {
      active = false;
      window.clearTimeout(timer);
      for (const stop of [off, offScale]) void stop.then(remove => remove()).catch(console.error);
    };
  }, [resize]);
  return resize;
}
