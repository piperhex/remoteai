import { readFile } from 'node:fs/promises';
import { adaptRowHeight } from './row-height-adaptations.mjs';

// Remote AI changes to the pinned UI are applied in memory. The source import and its license
// remain byte-for-byte comparable with upstream. Fail the build if an update moves a hook.
function replaceOnce(source, before, after) {
  const parts = source.split(before);
  if (parts.length !== 2) throw new Error('Recheck the spreadsheet UI integration against the upstream revision.');
  return parts[0] + after + parts[1];
}

async function readSource(path) {
  return (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
}

export const editorAdaptations = {
  name: 'workbook-commands',
  setup(builder) {
    adaptRowHeight((filter, ...edits) => {
      builder.onLoad({ filter }, async ({ path }) => {
        let contents = await readSource(path);
        for (const [before, after] of edits) contents = replaceOnce(contents, before, after);
        return { loader: 'ts', contents };
      });
    });
    builder.onLoad({ filter: /[\\/]ribbon[\\/]top-layer\.ts$/ }, async ({ path }) => {
      // Older WKWebViews use the fixed-position fallback. Even querying :popover-open throws there,
      // interrupting the formula bar before it commits the cell.
      const contents = replaceOnce(await readSource(path), "if (pop.matches?.(':popover-open'))",
        "if (typeof pop.hidePopover === 'function' && pop.matches?.(':popover-open'))");
      return { loader: 'ts', contents };
    });
    builder.onLoad({ filter: /[\\/]xlsx[\\/]formula-bar[\\/]formula-input\.ts$/ }, async ({ path }) => {
      // The dialog already inserts the chosen call. Its original caller started a second draft,
      // losing arguments on the next save, and even opened an "=" draft on cancellation.
      const source = await readSource(path);
      const handler = /const name = await ctx\.dialogs\.open<unknown>\('insert-function',[\s\S]*?\t\tinput\.focus\(\);/;
      const before = source.match(handler)?.[0];
      if (!before) throw new Error('The formula bar insertion handler changed upstream.');
      return { loader: 'ts', contents: replaceOnce(source, before,
        "await ctx.dialogs.open('insert-function', { sheet, address: active });") };
    });
    builder.onLoad({ filter: /[\\/]xlsx[\\/]dialogs[\\/]insert-function\.ts$/ }, async ({ path }) => {
      // Prefer the exact function the user requested, ahead of substring matches such as DSUM.
      let source = replaceOnce(await readSource(path), 'return [...byName, ...byText];',
        'return [...byName.sort((a, b) => Number(b.name.toLowerCase() === q) '
        + '- Number(a.name.toLowerCase() === q)), ...byText];');
      source = replaceOnce(source, 'insertFunctionCall(ctx, name, typed ? typed : undefined);',
        'if (!applyFunction(ctx, name, typed)) return undefined;');
      return { loader: 'ts', contents: "import { applyFunction } from '#workbook-function';\n" + source };
    });
    builder.onLoad({ filter: /[\\/]xlsx[\\/]grid[\\/]function-assist\.ts$/ }, async ({ path }) => {
      // Use the same upstream translation lookup as the Insert Function dialog.
      const contents = replaceOnce(await readSource(path), "desc.textContent = matches[selected]?.description ?? '';",
        "desc.textContent = t(matches[selected]?.description ?? '');");
      return { loader: 'ts', contents };
    });
  },
};
