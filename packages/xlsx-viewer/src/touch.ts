/** Keep ordinary one-finger scrolling. During formula pointing or filling, feed the same
 * pointer id to the grid's range gesture so it can capture the pointer and autoscroll. */
export function installTouch(root: ShadowRoot) {
  let press: { x: number; y: number; id: number; timer: number } | undefined;
  let consume = -1;
  let suppressClick = false;
  const cancel = () => {
    window.clearTimeout(press?.timer);
    press = undefined;
  };
  const down = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') return;
    suppressClick = false;
    cancel();
    const origin = event.target;
    if (!(origin instanceof Element) || !event.isPrimary) return;
    if (origin.closest('.xg-field,.xg-obj,.xg-popup,.xg-row-divider,button:not(.xst-tab)')) return;
    const grid = origin.closest('.xg-view');
    if (!grid && !origin.closest('.xst-tab')) return;
    if (grid && (origin.closest('[data-handle="fill"]') || pointing(root))) {
      event.stopPropagation();
      event.preventDefault();
      origin.dispatchEvent(pointer(event, 0));
      return;
    }
    const { clientX: x, clientY: y, pointerId: id } = event;
    const timer = window.setTimeout(() => {
      consume = id;
      if (grid) origin.dispatchEvent(pointer(event, 2));
      origin.dispatchEvent(new MouseEvent('contextmenu', {
        clientX: x, clientY: y, button: 2, bubbles: true, composed: true, cancelable: true,
      }));
      cancel();
    }, 540);
    press = { x, y, id, timer };
  };
  const move = (event: PointerEvent) => {
    if (press && Math.hypot(press.x - event.clientX, press.y - event.clientY) > 8) cancel();
  };
  const end = (event: PointerEvent) => {
    cancel();
    if (consume !== event.pointerId) return;
    consume = -1;
    suppressClick = event.type === 'pointerup';
    event.preventDefault();
    event.stopPropagation();
  };
  const release = (event: TouchEvent) => {
    // A compatibility click would land on the first menu item under the finger.
    if (suppressClick && event.cancelable) event.preventDefault();
    suppressClick = false;
  };
  const context = (event: MouseEvent) => {
    if (event.isTrusted && consume !== -1) {
      event.preventDefault();
      event.stopPropagation();
    } else if (event.isTrusted && press) {
      consume = press.id;
      cancel();
    }
  };
  const target = root.host as HTMLElement;
  // Listen inside the shadow tree to keep the hit element and the grid's pointer capture intact.
  const frame = root.querySelector<HTMLElement>('.xve-frame') ?? target;
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  frame.addEventListener('pointerdown', down, options);
  frame.addEventListener('pointermove', move, options);
  frame.addEventListener('pointerup', end, options);
  frame.addEventListener('pointercancel', end, options);
  frame.addEventListener('touchend', release, { ...options, passive: false });
  frame.addEventListener('contextmenu', context, options);
  return () => { cancel(); controller.abort(); };
}

function pointing(root: ShadowRoot) {
  const field = root.querySelector<HTMLTextAreaElement>('.xfb-editing .xg-field-input');
  return field?.value.startsWith('=');
}

function pointer(event: PointerEvent, button: number) {
  return new PointerEvent('pointerdown', {
    bubbles: true, composed: true, cancelable: true, button, buttons: button === 2 ? 2 : 1,
    clientX: event.clientX, clientY: event.clientY, pointerId: event.pointerId, pointerType: 'mouse', isPrimary: true,
  });
}
