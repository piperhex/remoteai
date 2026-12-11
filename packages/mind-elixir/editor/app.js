import MindElixir from '../src/index';
import './editor.css';

const el = id => document.getElementById(id);
const post = data => window.ReactNativeWebView
  ? window.ReactNativeWebView.postMessage(JSON.stringify(data)) : parent.postMessage(data, '*');
let map, labels, state;
function decorate(node) {
  return { ...node, ...(node.files?.length && { icons: ['📎'] }), children: node.children?.map(decorate) };
}
const selectedTopic = () => map.currentNode || map.findEle(map.nodeData.id);
function serialize(node) {
  const { id, topic, files, expanded, direction, children } = node;
  return { id, topic, ...(files?.length && { files }), ...(expanded === false && { expanded }),
    ...([0, 1].includes(direction) && { direction }), ...(children?.length && { children: children.map(serialize) }) };
}
function showFiles() {
  if (!map?.nodeData || !state) return;
  const topic = selectedTopic().nodeObj;
  const footer = document.querySelector('footer');
  const images = new Map([...footer.querySelectorAll('img')].map(img => [img.dataset.key, img]));
  footer.replaceChildren();
  for (const file of topic.files || []) {
    const button = document.createElement('button');
    const description = document.createElement('span');
    description.textContent = file.name;
    if (state.have.includes(file.hash) && /^image\/(png|jpeg|gif|webp)$/.test(file.mime) && file.size <= 2 * 1024 * 1024) {
      const key = file.hash + ':' + file.name;
      const image = images.get(key) || document.createElement('img');
      image.alt = ''; image.dataset.hash = file.hash; image.dataset.key = key; button.prepend(image);
      if (!image.hasAttribute('src')) post({ type:'preview', hash:file.hash, id:topic.id, name:file.name });
    }
    const detail = document.createElement('small');
    const devices = state.replicas[file.hash] || [];
    const have = state.have.includes(file.hash);
    detail.textContent = [have ? labels.available : labels.missing,
      devices.length ? labels.holders + ' · ' + devices.join(', ') : ''].filter(Boolean).join(' · ');
    button.disabled = !have;
    button.onclick = () => post({ type: 'open', hash: file.hash, id:topic.id, name:file.name });
    description.append(detail);
    button.append(description);
    footer.append(button);
  }
  footer.hidden = !footer.childElementCount;
  el('remove').disabled = topic.id === map.nodeData.id;
}
function updateChrome(data) {
  document.documentElement.classList.toggle('dark', !!data.dark);
  document.documentElement.style.fontSize = data.size + 'px';
  document.querySelector('h1').textContent = labels.title;
  const status = el('status');
  status.textContent = state.conflict ? '' : labels[state.status];
  if (['invalid', 'storage', 'limit'].includes(state.status)) status.dataset.tone = 'error';
  else if (['missing', 'pending'].includes(state.status)) status.dataset.tone = 'warning';
  else delete status.dataset.tone;
  document.querySelector('aside').hidden = !state.conflict;
  document.querySelector('aside span').textContent = labels.conflict;
  for (const id of ['add', 'edit', 'attach', 'remove', 'sync']) el(id).querySelector('span').textContent = labels[id];
  for (const id of ['keep', 'accept']) el(id).textContent = labels[id];
  el('back').setAttribute('aria-label', labels.back);
  el('back').title = labels.back;
  el('fit').querySelector('.fit-label').textContent = labels.fit;
  el('fit').setAttribute('aria-label', labels.fit);
  el('sync').hidden = !data.cloud;
  el('sync').setAttribute('aria-label', labels.sync);
  el('sync').title = labels.sync;
  el('sync').disabled = state.status === 'syncing' || state.conflict;
}
function initializeMap(data) {
  map = new MindElixir({ el: el('canvas'), direction: MindElixir.SIDE, contextMenu: false, toolBar: false,
    keypress: false, alignment: 'nodes', newTopicName: labels.topic, theme: makeTheme(data.dark) });
  map.bus.addListener('scale', scale => {
    el('zoom').textContent = Math.round(scale * 100) + '%';
  });
  map.init({ nodeData: decorate(data.tree) }).then(() => {
    map.scaleFit();
    for (const id of ['add', 'edit', 'attach', 'fit']) el(id).disabled = false;
  });
  el('canvas').addEventListener('click', event => {
    const topic = event.target.closest?.('.me-tpc');
    if (topic && !event.target.closest('#input-box') && topic !== map.currentNode) map.selectNode(topic);
  });
  map.bus.addListener('operation', op => {
    if (op.name !== 'beginEdit') post({ type: 'edit', tree: serialize(map.nodeData) });
    showFiles();
  });
  for (const event of ['selectNodes', 'selectNewNode', 'unselectNodes']) {
    map.bus.addListener(event, () => queueMicrotask(showFiles));
  }
}
function apply(data) {
  if (data?.type === 'preview') {
    for (const img of document.querySelectorAll('footer img')) if (img.dataset.hash === data.hash) img.src = data.url;
    return;
  }
  if (data?.type !== 'render') return;
  labels = data.labels; state = data.state;
  updateChrome(data);
  if (!map && !data.tree) return;
  if (!map) {
    initializeMap(data);
  } else {
    map.newTopicName = labels.topic;
    if (map.theme.type !== (data.dark ? 'dark' : 'light')) map.changeTheme(makeTheme(data.dark));
    if (data.tree) {
      const selected = map.currentNode?.nodeObj.id;
      map.refresh({ nodeData: decorate(data.tree) });
      if (selected && map.getObjById(selected, map.nodeData)) map.selectNode(map.findEle(selected));
      else map.scaleFit();
    }
  }
  showFiles();
}
function makeTheme(dark) {
  const base = dark ? MindElixir.DARK_THEME : MindElixir.THEME;
  return { ...base, palette: dark ? ['#69bcae', '#80a6d3', '#bd9ad1', '#c6a471']
    : ['#599f91', '#7196bd', '#a184b7', '#b08d59'],
    cssVar: { ...base.cssVar, '--bgcolor': 'var(--canvas)', '--root-bgcolor': 'var(--root-fill)',
      '--root-radius': '.9rem', '--main-radius': '.7rem', '--selected': 'var(--accent)', '--map-padding': '1rem',
      '--main-gap-x': '1.5rem', '--main-gap-y': '1.5rem', '--color': 'var(--ink)', '--main-color': 'var(--ink)',
      '--main-border': '1px solid var(--line)', '--main-bgcolor': 'var(--surface)' } };
}
el('add').onclick = () => map.addChild(selectedTopic());
el('edit').onclick = () => map.beginEdit(selectedTopic());
el('remove').onclick = () => map.removeNodes([selectedTopic()]);
el('fit').onclick = () => map.scaleFit();
el('attach').onclick = () => post({ type: 'attach', id: selectedTopic().nodeObj.id });
for (const type of ['sync','back','keep','accept']) el(type).onclick = () => post({ type });
window.renderMindMap = apply;
window.addEventListener('message', event => { if (event.source === parent) apply(event.data); });
post({ type: 'ready' });
