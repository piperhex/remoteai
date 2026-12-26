// A binary PPT can carry a second zero-area shape for an image's original filename.
// Rendering it as a text box wraps the name one character per line over the actual image.
function pictureLabel(picture, next) {
  if (picture.kind !== 'picture' || !picture.name || !picture.anchor || next?.kind !== 'shape') return;
  if (picture.name !== next.name || next.actionClick || next.placeholderType || next.isConnector) return;
  const box = next.anchor;
  if (box?.w !== 0 || box.h !== 0 || box.x !== picture.anchor.x || box.y !== picture.anchor.y) return;
  const paragraphs = next.text?.paragraphs;
  if (paragraphs?.length !== 1 || paragraphs[0].runs.length !== 1) return;
  const run = paragraphs[0].runs[0];
  if (!run.hyperlink && /^[^\r\n\\/]+\.(?:png|jpe?g|gif|bmp|tiff?|emf|wmf|svg|webp)$/i.test(run.text)) {
    return run.text;
  }
}

/** Preserve the label as picture metadata. Leave visible captions and unrelated shapes alone. */
export function legacySlideXml(shapes, render, escape) {
  const output = [];
  for (let i = 0; i < shapes.length; i++) {
    const xml = render(shapes[i]);
    const label = pictureLabel(shapes[i], shapes[i + 1]);
    if (label && xml.startsWith('<p:pic>') && xml.includes('<p:cNvPr ') && !xml.includes(' descr=')) {
      output.push(xml.replace('<p:cNvPr ', () => '<p:cNvPr descr="' + escape(label) + '" '));
      i++;
    } else {
      output.push(xml);
    }
  }
  return output.join('');
}
