// The Android fixture runs offline, without Node or Git. The host regression compares
// these hunks byte for byte with Git's output, including the suppressed blank lines.
export function mobileDiffFiles() {
  const old = Array.from({ length: 99_998 }, (_, i) => String.fromCharCode(97 + i % 26));
  old[9] = 'const first = 1;';
  old[99_974] = 'const last = 2;';
  const next = old.slice();
  next[9] = 'const first = 10;';
  next[99_974] = 'const last = 22;';
  old.splice(4_000, 0, '');
  next.splice(1, 0, '');
  next.splice(99_994, 0, '');
  return { old, next };
}

export function mobileDiffSample() {
  const header = [
    'diff --git a/sample.js b/sample.js',
    'index 9cd6aa9157f41268ec0a6168557001b88f536891..dff73253279f40cad24c61e6690a307fe94d4c6e 100644',
    '--- a/sample.js', '+++ b/sample.js',
  ];
  const first = ['@@ -7,7 +8,7 @@ f', ' g', ' h', ' i', '-const first = 1;', '+const first = 10;', ' k', ' l', ' m'];
  const last = ['@@ -99973,7 +99973,7 @@ a', ' b', ' c', ' d',
    '-const last = 2;', '+const last = 22;', ' f', ' g', ' h'];
  const patch = [...header, '@@ -1,4 +1,5 @@', ' a', '+', ' b', ' c', ' d', ...first,
    '@@ -3998,7 +3999,6 @@ s', ' t', ' u', ' v', '-', ' w', ' x', ' y', ...last,
    '@@ -99992,6 +99992,7 @@ t', ' u', ' v', ' w', '+', ' x', ' y', ' z', ''].join('\n');
  const ignored = [...header, ...first, ...last, ''].join('\n');
  return { text: mobileDiffFiles().next.join('\n') + '\n', patch, ignored };
}
