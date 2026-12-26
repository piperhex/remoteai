import { PptxViewer, RECOMMENDED_ZIP_LIMITS } from '@aiden0z/pptx-renderer/browser';
import { receiveOfficeFile } from '../../../shared/file-preview/office/frame';

receiveOfficeFile(async (bytes, paper) => {
  const viewer = await PptxViewer.open(bytes, paper, {
    fitMode: 'none', renderMode: 'slide', externalMedia: 'block', pdfjs: false,
    lazySlides: true, lazyMedia: true, zipLimits: RECOMMENDED_ZIP_LIMITS,
  });
  if (!viewer.slideCount) throw new Error('Empty presentation');
  paper.style.width = `${viewer.slideWidth}px`;
  paper.style.height = `${viewer.slideHeight}px`;
  window.addEventListener('pagehide', () => viewer.destroy(), { once: true });
  return { width: viewer.slideWidth, count: viewer.slideCount, show: page => viewer.renderSlide(page - 1) };
});
