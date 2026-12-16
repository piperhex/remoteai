// `ooxml-core/diagram/ui`: what a product's SmartArt UI needs before any diagram is drawn (the UI
// strings in every locale, the Insert SmartArt catalogue, the SmartArt Design command list and the
// node edits the text pane applies), as a small entry of its own. The `diagram` entry (layout
// engine, renderer inputs, part writers) re-exports the same names; a product imports it on first
// use, when a document holds a diagram or the user inserts one, so a blank document does not
// download the SmartArt engine.
export * from '../strings/index';
export * from '../catalogue';
export * from '../edit/design-commands';
export * from '../edit/node-edit';
export { DEFAULT_GENERATED_DIAGRAM_SCHEME } from '../cache-metadata';
