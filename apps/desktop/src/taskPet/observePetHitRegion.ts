import { invoke } from '@tauri-apps/api/core';

function physicalBounds(element: Element) {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  const scale = window.devicePixelRatio;
  return [Math.floor(left * scale), Math.floor(top * scale), Math.ceil(right * scale), Math.ceil(bottom * scale)];
}

/** The fixed Windows canvas reserves room on both sides for panels and monitor changes. */
export function observePetHitRegion(pet: Element) {
  let active = true;
  let pending = false;
  let changed = false;
  let lastBounds = '';
  const sync = async () => {
    changed = true;
    if (pending) return;
    pending = true;
    try {
      while (active && changed) {
        changed = false;
        const panel = pet.querySelector('.companion-pet-panel');
        const bounds = { body: physicalBounds(pet), panel: panel && physicalBounds(panel) };
        const key = JSON.stringify(bounds);
        if (lastBounds === key) continue;
        await invoke('set_task_pet_hit_region', bounds);
        lastBounds = key;
      }
    } catch (error) { console.error(error); }
    finally { pending = false; }
  };
  const sizes = new ResizeObserver(sync);
  const observePanel = () => {
    sizes.disconnect();
    sizes.observe(pet);
    const panel = pet.querySelector('.companion-pet-panel');
    if (panel) sizes.observe(panel);
    void sync();
  };
  const children = new MutationObserver(observePanel);
  children.observe(pet, { childList: true });
  // Flipping above/below or left/right can move the panel without resizing it.
  const placement = new MutationObserver(sync);
  placement.observe(document.documentElement, { attributes: true });
  window.addEventListener('resize', sync);
  observePanel();
  return () => {
    active = false;
    sizes.disconnect();
    children.disconnect();
    placement.disconnect();
    window.removeEventListener('resize', sync);
  };
}
