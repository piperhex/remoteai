// The `ooxml-ui/vba` entry: the shared, product-neutral VBA elements (the Macros dialog, the VBA
// editor, the trust bar, MsgBox and InputBox) and the promise APIs a macro session awaits. A
// subpath of its own, loaded on demand, so nothing here reaches a product's first paint. The
// host injects every list, token and diagnostic: these elements know no parser or runtime.
import { defineVbaCodePane } from './editor/code-pane';
import { defineVbaEditor } from './editor/vba-editor';
import { defineVbaProjectTree } from './editor/project-tree';
import { defineVbaInputBox } from './inputbox';
import { defineVbaMacrosDialog } from './macros-dialog';
import { defineVbaMsgBox } from './msgbox';
import { defineVbaTrustBar } from './trust-bar';
import { defineVbaUserForm } from './user-form';
import { defineVbaBasicPicker } from './basic-picker';

export type * from './types';
export * from './strings/index';
export * from './msgbox-style';
export {
	filterMacros,
	isVbaMacroName,
	isVbaModuleName,
	isVbaShortcut,
	macrosCommands,
	matchMacro,
	type VbaCommandState,
	type VbaMacrosCommands,
} from './macros-model';
export {
	OfficeUiVbaMacrosDialog,
	VBA_MACROS_EVENTS,
	defineVbaMacrosDialog,
	type VbaMacrosEventDetail,
} from './macros-dialog';
export {
	OfficeUiVbaTrustBar,
	VBA_TRUST_EVENTS,
	defineVbaTrustBar,
	vbaTrustBarState,
} from './trust-bar';
export { OfficeUiVbaMsgBox, defineVbaMsgBox, type VbaMsgBoxResultDetail } from './msgbox';
export { OfficeUiVbaInputBox, defineVbaInputBox } from './inputbox';
export {
	askVbaInputBox,
	showVbaInputBox,
	showVbaMsgBox,
	type VbaInputBoxAnswer,
	type VbaInputBoxOptions,
	type VbaMsgBoxOptions,
} from './vba-dialogs';
export {
	OfficeUiVbaCodePane,
	VBA_CODE_CHANGE_EVENT,
	defineVbaCodePane,
	type VbaCodePaneMetrics,
} from './editor/code-pane';
export {
	OfficeUiVbaProjectTree,
	VBA_TREE_EVENTS,
	defineVbaProjectTree,
} from './editor/project-tree';
export {
	IMMEDIATE_LINES,
	OfficeUiVbaEditor,
	VBA_EDITOR_EVENTS,
	defineVbaEditor,
} from './editor/vba-editor';

/** Define every VBA element (idempotent; a no-op without a DOM). */
export function registerVbaElements(registry?: CustomElementRegistry): void {
	defineVbaMacrosDialog(registry);
	defineVbaTrustBar(registry);
	defineVbaUserForm(registry);
	defineVbaBasicPicker(registry);
	defineVbaMsgBox(registry);
	defineVbaInputBox(registry);
	defineVbaProjectTree(registry);
	defineVbaCodePane(registry);
	defineVbaEditor(registry);
}
