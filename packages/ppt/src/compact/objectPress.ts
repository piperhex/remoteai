// Selection replaces the touched node. Keep touch-up in the stable viewport so a
// tap cancels the viewer's long-press timer even after the target is detached.
export function bindObjectPress(surface: HTMLElement) {
  let target: string | undefined;
  surface.addEventListener('pointerdown', event => {
    target = undefined;
    if (event.pointerType !== 'touch' || !event.isPrimary || !(event.target instanceof Element)) return;
    if (event.target.closest('[data-pptx-media-bar], [contenteditable], button, input')) return;
    const object = event.target.closest<HTMLElement>('.pptxv-stage [data-pptx-element]');
    const viewport = object?.closest('.pptxv-editable:not(.pptxv-presenting) .pptxv-viewport');
    if (!viewport || !object?.dataset.elementId) return;
    target = object.dataset.elementId;
    viewport.setPointerCapture(event.pointerId);
  }, true);

  // The viewer targets the viewport for a long press when the original node is
  // gone. Route it to the same object as a right-click, not the slide background.
  surface.addEventListener('contextmenu', event => {
    if (!target || event.isTrusted || !(event.target instanceof Element) || !event.target.matches('.pptxv-viewport')) return;
    const object = event.target.querySelector('.pptxv-stage [data-element-id="' + CSS.escape(target) + '"]');
    if (!object) return;
    event.preventDefault();
    event.stopPropagation();
    object.dispatchEvent(new MouseEvent('contextmenu', event));
  }, true);
}
