/** Other dashboard pages can keep inactive dialogs mounted. Only a visible
 * overlay should take precedence over the inspector's keyboard shortcuts. */
export function canUseRequestShortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return false;
  const overlays = document.querySelectorAll('[role="dialog"], .ant-image-preview-wrap, .ant-dropdown');
  return !Array.from(overlays).some(node =>
    node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden");
}
