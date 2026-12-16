<script lang="ts">
  import type { CloudOpenedFile } from 'ooxml-core/embedding';
  import { deferredHandle, mountEditor, svelteEditorOptions, type EditorBinding, type EditorEventHandlers, type EditorOptions, type EditorProps, type EditorHandle } from './index';
  type Props = EditorProps & {
    onworkbookchange?: EditorEventHandlers['workbook-change'];
    onworkbookerror?: EditorEventHandlers['workbook-error'];
    onselectionchange?: EditorEventHandlers['selection-change'];
    ondirtychange?: EditorEventHandlers['dirty-change'];
    onreadonlychange?: EditorEventHandlers['readonly-change'];
    onfilecommand?: EditorEventHandlers['file-command'];
    onworkbookwarning?: EditorEventHandlers['workbook-warning'];
    onribbonaction?: EditorEventHandlers['ribbon-action'];
    onribboncustomize?: EditorEventHandlers['ribbon-customize'];
    onsheetchange?: EditorEventHandlers['sheet-change'];
    onribbonaddin?: EditorEventHandlers['office-ribbon-add-in'];
    oncollaborationchange?: EditorEventHandlers['collaboration-change'];
    onready?: EditorEventHandlers['ready'];
    /** Class and inline style of the host `<div>`, as `className`/`class` on the other bindings. */
    class?: string;
    style?: string;
  };
  let { workbook, bytes, src, fileName, readOnly = false, locale = 'en', theme = 'auto', authorName = 'Author', validateReplace = false, showToolbar = true, showFormulaBar = true, hiddenActions = [], ribbonAddIns, themeColors, collaboration, customization, storage, fileProviders, imageProvider, googleFonts, fonts, limits, onworkbookchange, onworkbookerror, onselectionchange, ondirtychange, onreadonlychange, onfilecommand, onworkbookwarning, onribbonaction, onribboncustomize, onsheetchange, onribbonaddin, oncollaborationchange, onready, class: className, style }: Props = $props();
  let binding: EditorBinding | undefined;
  const handle = deferredHandle(() => binding);
  // Live `element` and `dirty`, the same handle vocabulary as the other frameworks (`EDITOR_HANDLE_KEYS`).
  let mountedElement = $state.raw<EditorHandle['element'] | undefined>();
  let dirtyState = $state(false);
  const element = $derived(mountedElement);
  const dirty = $derived(dirtyState);
  function attach(host: HTMLElement, options: Props) {
    // Callback props are the lower-case options (`onworkbookchange`); `dirty` is tracked on the way.
    const tracked = (value: Props): EditorOptions => ({ ...svelteEditorOptions(value), onDirtyChange: (next: boolean) => { dirtyState = next; value.ondirtychange?.(next); } });
    binding = mountEditor(host, tracked(options));
    mountedElement = binding.element;
    dirtyState = binding.dirty;
    return { update(next: Props) { binding?.update(tracked(next)); }, destroy() { binding?.destroy(); binding = undefined; mountedElement = undefined; dirtyState = false; } };
  }
  export function load(input: Uint8Array | ArrayBuffer, name?: string) { return handle.load(input, name); }
  export function newWorkbook() { handle.newWorkbook(); }
  export function save() { return handle.save(); }
  export function saveBytes(format?: 'xlsx' | 'csv' | 'ods') { return handle.saveBytes(format); }
  export function download(name?: string) { return handle.download(name); }
  export function openCloudFile(file: CloudOpenedFile) { return handle.openCloudFile(file); }
  export function markClean() { handle.markClean(); dirtyState = handle.dirty; }
  export function select(ref: string) { handle.select(ref); }
  export function getSelection() { return handle.getSelection(); }
  export function setActiveSheet(index: number) { handle.setActiveSheet(index); }
  export function share() { handle.share(); }
  /** @deprecated Read the dirty property instead. */
  export function isDirty() { return handle.dirty; }
  /** @deprecated Read the element property instead. */
  export function getElement() { return binding?.element; }
  export { element, dirty };
</script>
<div class={className} {style} use:attach={{ workbook, bytes, src, fileName, readOnly, locale, theme, authorName, validateReplace, showToolbar, showFormulaBar, hiddenActions, ribbonAddIns, themeColors, collaboration, customization, storage, fileProviders, imageProvider, googleFonts, fonts, limits, onworkbookchange, onworkbookerror, onselectionchange, ondirtychange, onreadonlychange, onfilecommand, onworkbookwarning, onribbonaction, onribboncustomize, onsheetchange, onribbonaddin, oncollaborationchange, onready }}></div>
