// Excel Binary Workbook (.xlsb) reading for the shared xlsx workbook model, from the [MS-XLSB]
// open specification. A separate subpath (`ooxml-core/xlsx/xlsb`) that `xlsx/load` imports on
// first use, so the main entries carry none of it.
export { loadXlsb } from './read';
export { saveXlsb } from './source';
export { XlsbError, type XlsbErrorCode } from './records';
