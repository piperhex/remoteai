(() => {
  const root = document.documentElement;
  const body = document.body;
  if (location.protocol !== "chrome-extension:" || document.readyState === "loading" || !root || !body) return null;
  // An extension can mount asynchronously into an empty document after DOMContentLoaded.
  // Pure CSS backgrounds and deliberately empty popups may never produce a contentful paint.
  const maxPaintWaitMs = 1500;
  if (!performance.getEntriesByName("first-contentful-paint").length && performance.now() < maxPaintWaitMs) return null;
  // Measure the extension's intrinsic width independently of the last host allocation. Restore
  // authored declarations synchronously so subsequent extension handlers see their original styles.
  const previous = [];
  const intrinsic = (element, property, value) => {
    const declared = element.computedStyleMap().get(property)?.toString();
    if (declared !== "auto") return;
    const style = element.style;
    previous.push([style, property, style.getPropertyValue(property), style.getPropertyPriority(property)]);
    style.setProperty(property, value, "important");
  };
  try {
    intrinsic(root, "width", "min-content");
    intrinsic(root, "height", "min-content");
    // Quirks-mode extension documents stretch an auto-height body to the previous viewport.
    intrinsic(body, "height", "min-content");
    const width = Math.max(25, Math.min(800, Math.ceil(root.getBoundingClientRect().width)));
    if (previous.some(([style, key]) => style === root.style && key === "width")) {
      root.style.setProperty("width", width + "px", "important");
    }
    const bounds = body.getBoundingClientRect();
    const marginBottom = parseFloat(getComputedStyle(body).marginBottom) || 0;
    const bottom = Math.max(root.getBoundingClientRect().height, bounds.bottom + marginBottom);
    return { width, height: Math.max(25, Math.min(600, Math.ceil(bottom))) };
  } finally {
    for (const [style, key, value, priority] of previous) {
      if (value) style.setProperty(key, value, priority);
      else style.removeProperty(key);
    }
  }
})()
