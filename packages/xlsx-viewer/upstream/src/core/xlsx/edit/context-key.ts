// The key under which a session exposes its edit context to entries built apart from the main
// one (for example `ooxml-core/xlsx/links`). A registered symbol, so every bundle agrees on it.
export const EDIT_CONTEXT = Symbol.for('ooxml-core.xlsx.editContext');
