import { defineDialogFooter } from './dialog/dialog-footer';
import { defineToasts } from './notices/toasts';
import { definePasteOptions } from './notices/paste-options';
import { defineReadOnlyBanner } from './notices/read-only-banner';
import { defineSignatureStatus } from './notices/signature-status';
import { defineMessageBar } from './notices/message-bar';
import { defineRadio } from './form/radio';
export {
	OFFICE_COLOR_SWATCHES,
	OFFICE_COLOR_SWATCH_HEXES,
	type OfficeColorSwatch,
} from './form/color-swatches';
import { defineRibbonToggle } from './ribbon/ribbon-toggle';
import { defineSearchField } from './form/search-field';
import { defineBackstage } from './chrome/backstage';
import { defineCloudFiles } from './files/cloud-files';
import { defineOpenPlaces } from './files/open-places';
import { defineConnectedServices } from './files/connected-services';
export {
	saveProgressLabel,
	saveProgressStepChanged,
	SAVE_PROGRESS_TEXT,
} from './files/save-progress-label';
import { defineFindBar } from './chrome/find-bar';
import { defineCommentsPane } from './comments/comments-pane';
import { defineChartFormatPane } from './chart/format-pane';
import { definePrintPreview } from './chrome/print-preview';
import { defineRibbon } from './ribbon/ribbon-tabs';
import { defineRibbonActions } from './ribbon/ribbon-actions';
import { defineRibbonSection } from './ribbon/ribbon-section';
import { defineGallery } from './ribbon/gallery';
import { defineRuler } from './chrome/ruler';
import { defineAccount } from './chrome/account';
import { defineButton } from './ribbon/button';
import { defineCheckbox } from './form/checkbox';
import { defineSwitch } from './form/switch';
import { defineDialog } from './dialog/dialog';
import { defineIcon } from './icon';
import { defineCommandSearch } from './menu/command-search';
import { defineContextMenu } from './menu/context-menu';
import { defineMenuSeparator } from './menu/menu-separator';
import { defineMenuButton } from './menu/menu-button';
import { defineMenuItem } from './menu/menu-item';
import { defineOptionsDialog } from './dialog/options-dialog';
import { defineRibbonGroup } from './ribbon/ribbon-group';
import { defineRibbonStack } from './ribbon/ribbon-stack';
import { defineToolbar } from './ribbon/ribbon-toolbar';
import { defineSelect } from './form/select';
import { defineStatusBar } from './chrome/status-bar';
import { defineStatusItem } from './chrome/status-item';
import { defineTabStrip } from './chrome/tab-strip';
import { defineTaskPane } from './chrome/task-pane';
import { defineFormatSection } from './chrome/format-section';
import { defineTitleBar } from './chrome/title-bar';
import { defineZoomSlider } from './form/zoom-slider';
import { defineSymbolPicker } from './form/symbol-picker';
import { defineColorGrid } from './form/color-grid';
export type {
	OfficeColorChange,
	OfficeColorChangeEvent,
	OfficeUiColorCustom,
} from './form/color-custom';
import { defineColorCustom } from './form/color-custom';
import { defineChartPicker } from './dialog/chart-picker';
import { defineChartDataSheet } from './chart/data-sheet';
import { defineProgressDialog } from './dialog/progress-dialog';
import { defineMessageDialog } from './dialog/message-dialog';
import { defineShareDialog } from './dialog/share-dialog';

export {
	defineAccount,
	defineDialogFooter,
	definePasteOptions,
	defineRadio,
	defineReadOnlyBanner,
	defineSignatureStatus,
	defineMessageBar,
	defineRibbonToggle,
	defineSearchField,
	defineToasts,
	defineBackstage,
	defineCommentsPane,
	defineChartFormatPane,
	defineFindBar,
	defineGallery,
	definePrintPreview,
	defineRibbon,
	defineRibbonActions,
	defineRuler,
	defineButton,
	defineCheckbox,
	defineCommandSearch,
	defineContextMenu,
	defineDialog,
	defineIcon,
	defineMenuButton,
	defineMenuItem,
	defineMenuSeparator,
	defineOptionsDialog,
	defineRibbonGroup,
	defineRibbonSection,
	defineRibbonStack,
	defineSelect,
	defineStatusBar,
	defineStatusItem,
	defineSwitch,
	defineTabStrip,
	defineTaskPane,
	defineFormatSection,
	defineTitleBar,
	defineToolbar,
	defineZoomSlider,
	defineSymbolPicker,
	defineColorGrid,
	defineColorCustom,
	defineChartPicker,
	defineChartDataSheet,
	defineProgressDialog,
	defineMessageDialog,
	defineShareDialog,
	defineCloudFiles,
	defineOpenPlaces,
	defineConnectedServices,
};
export { OFFICE_SYMBOLS, parseOfficeSymbolCode } from './form/symbol-picker';
export type {
	OfficeColorPick,
	OfficeColorPickEvent,
	OfficeColorSource,
	OfficeThemeSwatchPosition,
	OfficeUiColorGrid,
} from './form/color-grid';
export type { OfficeCommandEvent } from './ribbon/button';
export type { OfficeDialogCloseEvent, OfficeDialogCloseReason } from './dialog/dialog';
export type { OfficeProgressDialogState } from './dialog/progress-dialog';
export { OfficeUiFormatSection } from './chrome/format-section';
export { OfficeUiMessageDialog } from './dialog/message-dialog';
export type {
	OfficeMessageDialogKind,
	OfficeMessageDialogResult,
	OfficeMessageDialogTone,
} from './dialog/message-dialog';
export {
	alertDialog,
	confirmDialog,
	promptDialog,
	queueMessageDialog,
	type QueuedMessageDialog,
} from './dialog/message-dialogs';
// The element base and the helpers an entry built on the controls needs. `ooxml-ui/vba` imports
// these from here (and only here), so its build shares this entry's modules instead of copying them.
export { OfficeElement, controlStyles, flag } from './base';
export { definer } from './registry';
export { containsComposed, modalActiveElement, modalFocusableElements } from './dialog/focus';
export { OfficeUiShareDialog, type OfficeShareStartEvent } from './dialog/share-dialog';
export {
	SHARE_DIALOG_LABELS,
	SHARE_DIALOG_LOCALES,
	shareDialogLabels,
	type OfficeShareDialogLabels,
	type ShareDialogLocale,
} from './dialog/share-dialog-locales';
export type {
	MessageDialogHost,
	MessageDialogOptions,
	PromptDialogOptions,
} from './dialog/message-dialogs';
export type { OfficeSelectOption } from './form/select';
export type {
	OfficeStatusActivateEvent,
	OfficeStatusBarState,
	OfficeStatusButton,
	OfficeStatusText,
} from './chrome/status-bar';
export { zoomFitName } from './chrome/status-bar';
export type { OfficeTab, OfficeTabReorderEvent, OfficeTabSelectEvent } from './chrome/tab-strip';
export type { OfficeSearchCommand } from './menu/command-search';
export {
	OFFICE_TITLE_BAR_SEARCH_LIMIT,
	type OfficeQuickAccessItem,
	type OfficeTitleBarAutosave,
	type OfficeTitleBarCommand,
	type OfficeTitleBarPlacement,
	type OfficeTitleBarSearch,
	type OfficeTitleBarSearchDetail,
	type OfficeTitleBarState,
	type OfficeTitleBarTone,
} from './chrome/title-bar';
export { attachKeyTips, type KeyTipsHandle } from './keytips';
export {
	OfficeUiCloudFiles,
	DEFAULT_CLOUD_FILES_LABELS,
	type OfficeCloudFileOpenDetail,
	type OfficeCloudFileOpenEvent,
	type OfficeCloudFilesLabels,
} from './files/cloud-files';
export {
	OfficeUiOpenPlaces,
	DEFAULT_OPEN_PLACES_LABELS,
	DEVICE_PLACE,
	type OfficeOpenPlacesLabels,
	type OfficeOpenPlaceChangeEvent,
} from './files/open-places';
export {
	OfficeUiConnectedServices,
	DEFAULT_CONNECTED_SERVICES_LABELS,
	type OfficeConnectedServicesLabels,
	type OfficeConnectedServiceChangeEvent,
} from './files/connected-services';
export type {
	OfficeBackstageCloseEvent,
	OfficeBackstageItem,
	OfficeBackstageSelectEvent,
} from './chrome/backstage';
export type {
	OfficeFindInputEvent,
	OfficeFindStepEvent,
	OfficeFindOptionsEvent,
	OfficeFindReplaceEvent,
} from './chrome/find-bar';
export type { OfficePrintPreviewPageEvent } from './chrome/print-preview';
export {
	commentInitials,
	DEFAULT_COMMENTS_LABELS,
	formatCommentTime,
	type OfficeComment,
	type OfficeCommentAddDetail,
	type OfficeCommentDeleteDetail,
	type OfficeCommentEditDetail,
	type OfficeCommentReplyDetail,
	type OfficeCommentsClassNames,
	type OfficeCommentsLabels,
	type OfficeCommentThread,
	type OfficeThreadDetail,
} from './comments/types';
export { assignKeyTips, runKeyTips } from './ribbon/keytip-run';
export type { KeyTipTarget } from './ribbon/keytip-run';
export { createRibbonOverflow } from './ribbon/overflow';
export type { RibbonOverflow, RibbonOverflowOptions } from './ribbon/overflow';
export { attachRibbonGroupOverflow, fitRibbonGroups } from './ribbon/group-overflow';
export type { RibbonGroupOverflow, RibbonGroupOverflowOptions } from './ribbon/group-overflow';
export type { OfficeRibbonSelectEvent } from './ribbon/ribbon-tabs';
export type { OfficeRibbonActionsMode, OfficeRibbonModeEvent } from './ribbon/ribbon-actions';
export type { OfficeRibbonCommandView, OfficeRibbonGroupView } from './ribbon/ribbon-section';
export {
	parseSvgPreview,
	type OfficeGalleryAction,
	type OfficeGalleryItem,
	type OfficeGalleryPickEvent,
	type OfficeGalleryPreviewEndEvent,
	type OfficeGalleryPreviewEvent,
	type OfficeGallerySection,
	type OfficeGalleryState,
} from './ribbon/gallery';
export { rulerDivisions } from './chrome/ruler';
export {
	clampFlyoutPosition,
	EMPTY_MENU_STATE,
	nextEnabledIndex,
	typeAheadIndex,
	type FlyoutPositionInput,
	type OfficeMenuCloseReason,
	type OfficeMenuItem,
	type OfficeMenuState,
} from './menu/menu-model';
export type {
	OfficeDialogFooterAction,
	OfficeDialogFooterState,
	OfficeDialogFooterVariant,
} from './dialog/dialog-footer';
export {
	OFFICE_TOAST_VISIBLE_LIMIT,
	type OfficeToast,
	type OfficeToastsState,
} from './notices/toasts';
export type { OfficePasteOption, OfficePasteOptionsState } from './notices/paste-options';
export type {
	OfficeReadOnlyBannerIntent,
	OfficeReadOnlyBannerState,
} from './notices/read-only-banner';
export type { OfficeMessageBarIntent, OfficeMessageBarState } from './notices/message-bar';
export {
	OfficeUiSignatureStatus,
	type OfficeSignatureStatusVariant,
} from './notices/signature-status';
export {
	clearOfficeProfile,
	DEFAULT_OFFICE_PROFILE,
	OFFICE_AVATAR_SWATCHES,
	OFFICE_PROFILE_STORAGE_KEY,
	profileInitials,
	readOfficeProfile,
	sanitizeOfficeProfile,
	writeOfficeProfile,
	type OfficeProfile,
	type OfficeProfileChangeEvent,
} from './chrome/account-profile';
export {
	clampOptionNumber,
	type OfficeOptionCategory,
	type OfficeOptionChoice,
	type OfficeOptionControl,
	type OfficeOptionSection,
	type OfficeOptionsChangeEvent,
	type OfficeOptionsLabels,
	type OfficeOptionValue,
	type OfficeOptionValues,
} from './dialog/options-dialog';
export {
	type OfficeChartPickerLabels,
	type OfficeChartPreview,
	type OfficeChartType,
	type OfficeChartValue,
} from './dialog/chart-picker';
export {
	type OfficeChartDataChange,
	type OfficeChartDataChangeEvent,
	type OfficeChartDataSheetHighlight,
	type OfficeChartDataSheetLabels,
	type OfficeUiChartDataSheet,
} from './chart/data-sheet';
export {
	optionsLabels,
	optionText,
	personalizeSection,
	unavailableCategory,
	unavailableControl,
	userInterfaceSection,
	type OptionsContext,
	type UnavailableKind,
} from './dialog/options-categories';

/**
 * The controls `registerControls` defines: every control of this entry except the chart editing
 * ones (the Format pane and the Edit Data sheet), which bring the chart engine and its captions.
 * Each product defines those where it mounts them, when a chart is first edited.
 */
const CHROME_DEFINERS = [
	defineIcon,
	defineButton,
	defineCheckbox,
	defineSwitch,
	defineSelect,
	defineRibbonGroup,
	defineRibbonStack,
	defineMenuItem,
	defineMenuSeparator,
	defineMenuButton,
	defineContextMenu,
	defineCommandSearch,
	defineToolbar,
	defineDialog,
	defineStatusBar,
	defineStatusItem,
	defineZoomSlider,
	defineTabStrip,
	defineTaskPane,
	defineFormatSection,
	defineOptionsDialog,
	defineAccount,
	defineRibbon,
	defineRibbonActions,
	defineFindBar,
	defineRuler,
	defineBackstage,
	definePrintPreview,
	defineRadio,
	defineSearchField,
	defineRibbonToggle,
	defineDialogFooter,
	defineToasts,
	defineReadOnlyBanner,
	defineSignatureStatus,
	defineMessageBar,
	definePasteOptions,
	defineTitleBar,
	defineRibbonSection,
	defineGallery,
	defineCommentsPane,
	defineSymbolPicker,
	defineColorGrid,
	defineColorCustom,
	defineChartPicker,
	defineProgressDialog,
	defineMessageDialog,
	defineShareDialog,
	defineCloudFiles,
	defineOpenPlaces,
	defineConnectedServices,
] as const;

/** `chrome` and the chart editing controls (a call, so a bundle that never reads it drops both). */
function withChartEditing<T extends readonly unknown[]>(chrome: T) {
	return [...chrome, defineChartFormatPane, defineChartDataSheet] as const;
}

/** Every control of this entry. */
export const CONTROL_DEFINERS = /* @__PURE__ */ withChartEditing(CHROME_DEFINERS);

/**
 * Defines every control of this entry except `office-ui-chart-format-pane` and
 * `office-ui-chart-data-sheet`: call `defineChartFormatPane` and `defineChartDataSheet` before
 * mounting those (`registerOfficeUi` defines them too). Idempotent, SSR-safe (no-op without a DOM).
 */
export function registerControls(registry?: CustomElementRegistry): void {
	for (const define of CHROME_DEFINERS) define(registry);
}
export {
	OfficeUiChartFormatPane,
	type ChartFormatEditDetail,
	type ChartFormatEditEvent,
	type ChartFormatTargetEvent,
} from './chart/format-pane';
export * from './chart/format-pane-api';
export * from './form/color-input/live-color-input';
export * from './fonts/catalog';
export * from './fonts/availability';
export * from './fonts/custom-fonts';
export * from './dialog/dialog-session';
export * from './form/color-input/live-color-leaves';
