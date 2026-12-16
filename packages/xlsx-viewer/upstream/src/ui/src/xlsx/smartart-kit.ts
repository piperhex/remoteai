// Everything Excel's SmartArt needs that brings the SmartArt engine (`ooxml-core/diagram`): the
// grid painter, the text pane, the SmartArt Design gallery states, the built-in colour and style
// catalogue their picks resolve against, and the Insert SmartArt dialog.
// Loaded by `smartart-loader.ts` on first use (a sheet shows a diagram, or a SmartArt command
// runs), so a workbook without SmartArt never downloads it.
export { paintSmartArt } from './grid/smartart';
export { SmartArtTextPaneController } from '../smartart/text-pane-controller';
export { smartArtColorsGalleryState, smartArtStylesGalleryState } from '../smartart/galleries';
export { chooseSmartArt } from './dialogs/insert-smartart';
export {
	appliedDiagramNativeId,
	findDiagramNativeColor,
	findDiagramNativeStyle,
} from 'ooxml-core/diagram/ui';
