import { previewMime } from '../../../shared/mind-map/thumbnail';

const placeholder = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 88" fill="none" stroke="#78908f" stroke-width="2">'
  + '<rect x="59" y="34" width="26" height="20" rx="4"/><circle cx="67" cy="41" r="2"/>'
  + '<path d="m60 51 7-6 5 4 5-7 7 8"/></svg>');

export function decorateTopic(node) {
  const files = node.files || [];
  const photos = files.filter(previewMime);
  const icons = [];
  if (photos.length > 1) icons.push('+' + (photos.length - 1));
  if (files.length > photos.length) icons.push('📎');
  return {
    ...node, ...(icons.length && { icons }),
    ...(photos.length && { image: { url: placeholder, width: 144, height: 88, fit: 'contain' } }),
    children: node.children?.map(decorateTopic),
  };
}

export function createThumbnails(post) {
  const cache = new Map();
  const targets = new Map();
  let available = new Set();
  let loading;

  function requestNext() {
    if (loading) return;
    for (const [hash, target] of targets) {
      if (!available.has(hash) || cache.has(hash)) continue;
      loading = hash;
      post({ type: 'preview', hash, id: target.id, name: target.name });
      break;
    }
  }

  function bind(image, id, file) {
    const url = cache.get(file.hash) || placeholder;
    if (image.getAttribute('src') !== url) image.src = url;
    let target = targets.get(file.hash);
    if (!target) {
      target = { id, name: file.name, images: [] };
      targets.set(file.hash, target);
    }
    target.images.push(image);
  }

  return {
    reset(have) {
      available = new Set(have);
      targets.clear();
      for (const hash of cache.keys()) if (!available.has(hash)) cache.delete(hash);
    },
    bind,
    bindTopics(nodes) {
      for (const image of nodes.querySelectorAll('.me-tpc > img')) {
        const node = image.parentElement.nodeObj;
        const photos = node.files.filter(previewMime);
        const cover = photos.find(file => available.has(file.hash) && cache.get(file.hash) !== null) || photos[0];
        image.alt = cover.name;
        image.draggable = false;
        bind(image, node.id, cover);
      }
      requestNext();
    },
    receive({ hash, url }) {
      if (hash !== loading) return;
      loading = undefined;
      if (available.has(hash)) {
        cache.set(hash, url);
        if (url) for (const image of targets.get(hash)?.images || []) image.src = url;
      }
      requestNext();
    },
  };
}
