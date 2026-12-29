// The same 62 functions used to compare successive fold openings with WebStorm.
const path = 'src/pricing.ts';
const before = Array.from({ length: 62 }, (_, index) => [
  'export function price' + (index + 1) + '(quantity: number) {',
  '  return quantity * ' + (index + 12), '}', '',
]).flat();
const after = [...before];
const patch = ['diff --git a/' + path + ' b/' + path, '--- a/' + path, '+++ b/' + path];
for (const index of [6, 19, 32, 45, 56]) {
  const pos = index * 4 + 1;
  const delta = after.length - before.length;
  const added = [before[pos].replace('quantity *', 'quantity * 2 *')];
  if (index === 6) added.unshift('  const limit = 42');
  if (index === 45) added.unshift('  const limit = 16', '  const rate = 15');
  after.splice(pos + delta, 1, ...added);
  patch.push('@@ -' + (pos - 2) + ',7 +' + (pos + delta - 2) + ',' + (6 + added.length) + ' @@',
    ...before.slice(pos - 3, pos).map(line => ' ' + line), '-' + before[pos],
    ...added.map(line => '+' + line), ...before.slice(pos + 1, pos + 4).map(line => ' ' + line));
}

export const pricing = { path, patch: patch.join('\n') + '\n', source: after.join('\n'), lines: after.length - 1 };
