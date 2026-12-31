import type { Workbook, Worksheet } from 'ooxml-core/xlsx';
import { fitRowHeights } from 'ooxml-core/xlsx/layout/row-autofit';
import { createTextMeasurer } from 'ooxml-ui/xlsx/grid/measure';

const MAX_ROW_POINTS = 409;

function* multilineRows(sheet: Worksheet) {
  for (const [row, cells] of sheet.rows) {
    const info = sheet.rowInfo.get(row);
    if (info?.hidden || info?.customHeight || info?.height !== undefined) continue;
    for (const { value } of cells.values()) {
      if (typeof value !== 'string' || !/[\r\n]/.test(value)) continue;
      yield row;
      break;
    }
  }
}

/** Older files can contain hard line breaks with no stored height. Lay these out before
 * mounting the model, without creating an undo entry or saving a file just by opening it. */
export function restoreMultilineHeights(book: Workbook) {
  const { measureFont } = createTextMeasurer(document);
  book.sheets.forEach((sheet, index) => {
    const rows = [...multilineRows(sheet)];
    if (!rows.length) return;
    const heights = fitRowHeights(book, index, rows, measureFont);
    for (const [row, points] of heights) {
      const height = Math.min(points, MAX_ROW_POINTS);
      if (height > sheet.defaultRowHeight) sheet.rowInfo.set(row, { ...sheet.rowInfo.get(row), height });
    }
  });
}
