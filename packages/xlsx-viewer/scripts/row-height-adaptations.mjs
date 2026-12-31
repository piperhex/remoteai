// Keep the upstream model, undo scopes and zoom conversion. Only adapt the places where
// the grid and the two AutoFit paths disagree about what is actually painted.
export function adaptRowHeight(patch) {
  // The inline font shorthand resets line-height to "normal". Use the same line box
  // as the draft's height calculation, so tall drafts don't scroll their first line away.
  patch(/[\\/]xlsx[\\/]grid[\\/]cell-editor\.ts$/,
    ['const hgt = Math.max(box.h + 1, lines.length * lineH + 4);',
      "this.host.style.lineHeight = lineH + 'px';\nconst hgt = Math.max(box.h + 1, lines.length * lineH + 4);"]);

  // The grid preserves hard breaks even with Wrap Text off. Keep the printer's separate policy.
  patch(/[\\/]xlsx[\\/]layout[\\/]row-autofit\.ts$/,
    ['print?.literalLineBreaks &&\n\t\t\t\t\tcell.formula === undefined &&\n\t\t\t\t\t!cell.richText?.length &&',
      '(print ? print.literalLineBreaks && cell.formula === undefined && !cell.richText?.length : !info.wrap) &&'],
    ["typeof value === 'string'\n\t\t\t\t\t\t? value.split",
      "typeof value === 'string' && /[\\r\\n]/.test(value) ? value.split"],
    [String.raw`text.split(/\r?\n/)`, String.raw`text.split(/\r\n|\r|\n/)`]);

  // Ribbon AutoFit and double-click must use the same width, font and line measurements
  // as an edit. An explicit fit also releases a fixed height, even if the size already fits.
  patch(/[\\/]xlsx[\\/]edit[\\/]session\.ts$/,
    // The result of a newly entered formula may itself contain breaks. Calculate once,
    // while the row changes can still join the original edit's undo step.
    ['history.push(current.step);\n\t\trecalc(current.step);', 'history.push(current.step);'],
    ['const refitRows = (current: OpenStep): void => {',
      'const refitRows = (current: OpenStep): void => {\nif (current.step.entries.length) recalc(current.step);'],
    ['dimensions.setRowHeight(ctx, s, rows, height)',
      "height === 'auto' ? rowFit.autoGrowRows({ ...ctx, resetCustomHeight: true }, s, rows, options.measureText)"
      + ' : dimensions.setRowHeight(ctx, s, rows, height)']);
  patch(/[\\/]xlsx[\\/]edit[\\/]row-autofit\.ts$/,
    ['ctx: EditContext,', 'ctx: EditContext & { resetCustomHeight?: boolean },'],
    ['!info?.customHeight && !info?.hidden', '(ctx.resetCustomHeight || !info?.customHeight) && !info?.hidden'],
    ['const current = sheet.rowInfo.get(row)?.height;',
      'const info = sheet.rowInfo.get(row);\n'
      + 'if (info?.customHeight) { updates.push([row, next]); continue; }\n'
      + 'const current = info?.height;'],
    ['if (height === undefined) delete info.height;',
      'delete info.customHeight;\nif (height === undefined) delete info.height;']);

  patch(/[\\/]xlsx[\\/]ui[\\/]commands[\\/]cells\.ts$/,
    ["import { icon } from './icons';",
      "import { icon } from './icons';\nimport { commitRowDraft } from '#workbook-row-resize';"],
    ["run: (ctx) => void ctx.dialogs.open('row-height'),",
      "run: (ctx) => { if (commitRowDraft(ctx)) void ctx.dialogs.open('row-height'); },"],
    ["if (t) t.session.setRowHeight(t.sheet, rowsOf(t.ranges), 'auto');",
      "if (t && commitRowDraft(ctx)) t.session.setRowHeight(t.sheet, rowsOf(t.ranges), 'auto');"]);

  adaptRowDrag(patch);
}

function adaptRowDrag(patch) {
  // Limit touch capture to the divider so the rest of the sheet still pans normally.
  const border = "g.rowBorderAt(y, target.closest('.xg-row-divider') ? 5 : undefined)";
  patch(/[\\/]xlsx[\\/]grid[\\/]headers\.ts$/,
    ['node.textContent = label;',
      "node.textContent = label;\nif (row) node.append(h(this.#doc, 'span', 'xg-row-divider'));\n"
      + "if (row && index > 0) node.append(h(this.#doc, 'span', 'xg-row-divider xg-top'));"]);

  patch(/[\\/]xlsx[\\/]grid[\\/]grid-pointer\.ts$/,
    ["import { startHeaderResize, autoFit } from './header-resize';",
      "import { startHeaderResize, autoFit } from './header-resize';\n"
      + "import { resizeRow } from '#workbook-row-resize';"],
    ["if (event.pointerType === 'touch') {",
      "if (event.pointerType === 'touch' && !target.closest('.xg-row-divider')) {"],
    ['g.colBorderAt(x) : g.rowBorderAt(y);', 'g.colBorderAt(x) : ' + border + ';'],
    ['const row = g.rowBorderAt(y);', 'const row = ' + border + ';'],
    ['if (border !== undefined && editable && !editor.editing) {',
      "if (border !== undefined && editable && hit.area === 'row-header') return resizeRow(view, border, event);\n"
      + 'if (border !== undefined && editable && !editor.editing) {']);
}
