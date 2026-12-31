import { dataUrlToBlob, mediaElementSrc } from 'ooxml-ui/pptx';
import { createLazyChartRegistry } from 'ooxml-ui/pptx/dom';
import { dockMediaControls } from './compact/media';

// The OOXML writer supplies a single transparent pixel when no video poster was chosen.
// Let the player display its first frame on reopen without changing a real cover or the file.
function revealFirstFrame(video: HTMLVideoElement) {
  if (!video.src.startsWith('blob:')) return;
  const show = () => {
    video.removeAttribute('poster');
    video.preload = 'auto';
    // Android WebView can stop at metadata until the first seek, leaving a blank slide.
    const firstFrame = () => {
      if (video.paused && !video.currentTime && video.duration > .001) video.currentTime = .001;
    };
    if (video.readyState) firstFrame();
    else video.addEventListener('loadedmetadata', firstFrame, { once: true });
  };
  if (!video.poster) return show();
  if (!/^(blob:|data:image\/)/i.test(video.poster)) return;
  const poster = new Image();
  poster.onload = () => {
    if (poster.naturalWidth !== 1 || poster.naturalHeight !== 1) return;
    const pixel = document.createElement('canvas').getContext('2d');
    pixel?.drawImage(poster, 0, 0);
    if (pixel?.getImageData(0, 0, 1, 1).data[3] === 0) show();
  };
  poster.src = video.poster;
}

/** Newly inserted clips use data URLs. Opened files already supply local blob URLs.
 * Change only the render copy so saving and undo always use the original media bytes.
 */
export function presentationRenderers() {
  const registry = createLazyChartRegistry();
  const render = registry.resolve('media');
  const urls = new Map<string, string>();
  const localUrl = (source: string) => {
    let url = urls.get(source);
    if (!url) {
      const blob = dataUrlToBlob(source);
      if (!blob) return source;
      url = URL.createObjectURL(blob);
      urls.set(source, url);
    }
    return url;
  };
  registry.register('media', (element, zIndex, context) => {
    if (element.type !== 'media') return null;
    const source = mediaElementSrc(element, context.mediaDataUrls);
    const local = source && /^data:(audio|video)\//i.test(source)
      ? { ...element, mediaData: localUrl(source) } : element;
    const host = render(local, zIndex, context);
    const video = host?.querySelector('video');
    if (video && context.interactive && !context.presenting) revealFirstFrame(video);
    const selection = context.selectedElementIds;
    if (host && selection?.size === 1 && selection.has(element.id)) {
      dockMediaControls(host, context.t('pptx.presenter.currentTime'), context.t('pptx.mediaRibbon.sourceUnavailable'));
    }
    return host;
  });
  // Thumbnails, the stage and the presentation view can share a clip for the life of the frame.
  window.addEventListener('pagehide', () => {
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();
  }, { once: true });
  return registry;
}
