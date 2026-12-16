import type { PropType } from 'vue';
import type { ImageProvider, Workbook, XlsxLoadLimits } from '@christophervr/xlsx-core';
import type { CloudFileProvider, DocumentStorage } from 'ooxml-core/embedding';
import type { GoogleFontsOption } from 'ooxml-core/text';
import type {
	EditorThemeMode,
	RibbonAddInTab,
	XlsxCollaborationOptions,
	XlsxThemeColors,
	ExcelCustomization,
	HostFontsOption,
} from 'xlsx-web-component';
import { defineVueBinding } from 'ooxml-ui/bindings/vue';
import { EDITOR_CONTRACT, mountEditor, type EditorPropKey } from './index';
/**
 * Kebab-case emits for every editor event plus `ready`, `v-model:readOnly` (the host's switch,
 * never a role lock) and the handle on the template ref, all generated from `EDITOR_CONTRACT`.
 */
export const SpreadsheetEditor = defineVueBinding({
	name: 'SpreadsheetEditor',
	props: {
		workbook: Object as PropType<Workbook>,
		bytes: Object as PropType<Uint8Array | ArrayBuffer>,
		src: String,
		fileName: String,
		readOnly: Boolean,
		locale: String,
		theme: String as PropType<EditorThemeMode>,
		authorName: String,
		validateReplace: Boolean,
		showToolbar: { type: Boolean, default: true },
		showFormulaBar: { type: Boolean, default: true },
		hiddenActions: Array as PropType<readonly string[]>,
		ribbonAddIns: Array as unknown as PropType<readonly RibbonAddInTab[]>,
		themeColors: Object as PropType<XlsxThemeColors>,
		collaboration: Object as PropType<XlsxCollaborationOptions | null>,
		storage: Object as PropType<DocumentStorage | null>,
		imageProvider: Object as PropType<ImageProvider>,
		fileProviders: Array as PropType<readonly CloudFileProvider[] | null>,
		// `false` or `{ baseUrl }`. No runtime type: Vue casts an absent Boolean prop to `false`,
		// which would turn font downloads off instead of leaving the choice to the reader.
		googleFonts: null as unknown as PropType<GoogleFontsOption | null>,
		fonts: Array as PropType<HostFontsOption>,
		limits: Object as PropType<XlsxLoadLimits>,
		customization: Object as PropType<ExcelCustomization | null>,
	} satisfies Record<EditorPropKey, unknown>,
	contract: EDITOR_CONTRACT,
	callbacks: { ready: 'onReady' },
	handle: EDITOR_CONTRACT.handle,
	mount: mountEditor,
});
