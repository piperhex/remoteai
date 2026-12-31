import { buildImageBiLevelTable } from 'ooxml-core/drawingml';
import type { PptxElement } from 'ooxml-core/pptx';
import {
  getImageAlphaFilterId, getImageEffectsOpacity, getImageFillCounterTransform, getImageFilterCss,
  getImageFitStyle, hasAdvancedImageAlphaEffects,
  PICTURE_ADJUSTMENT_SECTIONS, PICTURE_CROP_SECTIONS,
} from 'ooxml-ui/pptx';
import { createSvgEl } from 'ooxml-ui/pptx/dom';
import type { PptxViewerInstance } from 'pptx-vanilla-viewer';

const fields = [...PICTURE_ADJUSTMENT_SECTIONS, ...PICTURE_CROP_SECTIONS].flatMap(section => section.fields);

function thresholdFilter(image: HTMLImageElement, value: number) {
  const svg = createSvgEl(document, 'svg', { width: 0, height: 0, 'aria-hidden': 'true' });
  svg.style.position = 'absolute';
  const filter = createSvgEl(document, 'filter', { id: 'picture-preview', 'color-interpolation-filters': 'sRGB' });
  filter.append(createSvgEl(document, 'feColorMatrix', { type: 'saturate', values: 0 }));
  const transfer = createSvgEl(document, 'feComponentTransfer');
  const tableValues = buildImageBiLevelTable(value);
  for (const channel of ['feFuncR', 'feFuncG', 'feFuncB'] as const) {
    transfer.append(createSvgEl(document, channel, { type: 'discrete', tableValues }));
  }
  filter.append(transfer);
  svg.append(filter);
  image.before(svg);
  return svg;
}

function previewEffects(image: HTMLImageElement, draft: PptxElement, field: string) {
  if (draft.type !== 'image' && draft.type !== 'picture') return;
  image.style.opacity = String(getImageEffectsOpacity(draft) ?? '');
  let filter = getImageFilterCss(draft) ?? '';
  let preview: SVGSVGElement | undefined;
  if (field === 'biLevel') {
    // A compound alpha filter needs the renderer's full pipeline on release.
    if (hasAdvancedImageAlphaEffects({ ...draft, imageEffects: { ...draft.imageEffects, biLevel: undefined } })) return;
    if (draft.imageEffects?.biLevel) {
      preview = thresholdFilter(image, draft.imageEffects.biLevel);
      filter = filter.replace('url(#' + getImageAlphaFilterId(draft.id) + ')', 'url(#picture-preview)');
    }
  }
  // The viewer scopes SVG references per rendered slide. Keep existing filters when adjusting another property.
  for (const node of image.parentElement!.querySelectorAll('filter[id]')) {
    const id = node.id.split('~')[0];
    filter = filter.replace('url(#' + id + ')', 'url(#' + node.id + ')');
  }
  image.style.filter = filter;
  return preview;
}

function previewPicture(surface: HTMLElement, viewer: PptxViewerInstance, range: HTMLInputElement) {
  const field = fields.find(item => item.testId === range.dataset.testid);
  if (!field) return;
  const ids = viewer.getSelectedElementIds();
  if (ids.length !== 1) return;
  const picture = viewer.getElementById(ids[0]);
  if (!picture || (picture.type !== 'image' && picture.type !== 'picture')) return;
  const frame = surface.querySelector('.pptxv-viewport .pptxv-stage .pptxv-image[data-element-id="'
    + CSS.escape(picture.id) + '"]');
  const image = frame?.querySelector<HTMLImageElement>(':scope > img, :scope > .pptxv-image-surface > img');
  if (!image) return;
  const draft = { ...picture };
  Object.assign(draft, field.write(picture, range.valueAsNumber));
  const original = image.style.cssText;
  let preview: SVGSVGElement | undefined;
  if (field.id.startsWith('crop')) {
    const fit = getImageFitStyle(draft);
    const counter = getImageFillCounterTransform(draft, !!fit.transform);
    Object.assign(image.style, {
      position: '', maxWidth: '', maxHeight: '', transform: '', transformOrigin: '', ...fit,
      ...(counter && { transform: counter, transformOrigin: 'center' }),
    });
  } else {
    preview = previewEffects(image, draft, field.id);
  }
  return () => { preview?.remove(); image.style.cssText = original; };
}

// Preview only on the canvas. The viewer still owns the single change and undo step on release.
export function bindPicturePreview(surface: HTMLElement, viewer: PptxViewerInstance) {
  let restore: (() => void) | undefined;
  const clear = () => {
    restore?.();
    restore = undefined;
  };
  surface.addEventListener('input', ({ target }) => {
    if (!(target instanceof HTMLInputElement) || target.type !== 'range') return;
    if (!target.closest('.pptxv-mobile-sheet-body')) return;
    clear();
    restore = previewPicture(surface, viewer, target);
  });
  for (const type of ['change', 'focusout', 'pointercancel', 'pointerup']) surface.addEventListener(type, clear, true);
}
