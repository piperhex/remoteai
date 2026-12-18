/** Only the display whitespace changes. Re-serializing parsed objects would
 * round large IDs, change exponents, reorder keys and discard duplicate keys. */
export function formatRequestJson(raw: string): string | null {
  const text = raw.trim();
  if (!text || !/^[{["\dtfn-]/.test(text)) return null;
  try {
    JSON.parse(text);
  } catch {
    // Incomplete streams and earlier truncated captures remain searchable as text.
    return null;
  }
  if (!text.startsWith("[") && !text.startsWith("{")) return text;
  return indentJson(text);
}

function indentJson(text: string) {
  const lines: string[] = [];
  let line = "";
  let depth = 0;
  const flush = () => {
    // Limit visual indentation on pathological input without dropping values.
    lines.push("  ".repeat(Math.min(depth, 32)) + line);
    line = "";
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      const start = i;
      while (++i < text.length && text[i] !== '"') {
        if (text[i] === "\\") i++;
      }
      line += text.slice(start, i + 1);
    } else if (char === "{" || char === "[") {
      line += char;
      while (/\s/.test(text[i + 1])) i++;
      if (text[i + 1] === "}" || text[i + 1] === "]") line += text[++i];
      else { flush(); depth++; }
    } else if (char === "}" || char === "]") {
      flush();
      depth--;
      line = char;
    } else if (char === ",") {
      line += char;
      flush();
    } else if (char === ":") {
      line += ": ";
    } else if (!/\s/.test(char)) {
      line += char;
    }
  }
  flush();
  return lines.join("\n");
}

function lowerWithStableOffsets(value: string) {
  const lower = value.toLowerCase();
  if (lower.length === value.length) return lower;
  // Some letters (such as dotted capital I) expand when lowercased.
  return value.replace(/\p{Uppercase}/gu, char => {
    const folded = char.toLowerCase();
    return folded.length === char.length ? folded : char;
  });
}

// Pasted payloads can exceed the browser's regular expression compiler limits.
// Long, non-overlapping matches are sparse enough to index directly.
function longQueryMatches(text: string, query: string) {
  const hits: number[] = [];
  const target = lowerWithStableOffsets(text);
  const term = lowerWithStableOffsets(query);
  for (let at = target.indexOf(term); at >= 0; at = target.indexOf(term, at + term.length)) {
    hits.push(at);
  }
  function* positions(index: number, limit: number): Generator<number, undefined> {
    if (index < 0) return;
    for (let i = index; i < Math.min(index + limit, hits.length); i++) yield hits[i];
  }
  return { count: hits.length, query, pattern: null, positions, offset: (index: number) => hits[index] };
}

// Store sparse offsets so a one-character query on a large response doesn't
// allocate one object per hit. Jumping to a hit scans at most one block.
const BLOCK = 256;
export function searchRequestText(text: string, query: string) {
  if (query.length > 2_048) return longQueryMatches(text, query);
  const offsets: number[] = [];
  const pattern = new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&"), "giu");
  let count = 0;
  if (query) {
    while (pattern.test(text)) {
      if (count++ % BLOCK === 0) offsets.push(pattern.lastIndex - query.length);
    }
  }

  function* positions(index: number, limit: number): Generator<number, undefined> {
    if (index < 0 || index >= count) return;
    const block = Math.floor(index / BLOCK);
    const cursor = new RegExp(pattern);
    cursor.lastIndex = offsets[block];
    const end = Math.min(index + limit, count);
    for (let i = block * BLOCK; i < end && cursor.test(text); i++) {
      if (i >= index) yield cursor.lastIndex - query.length;
    }
  }

  return { count, query, pattern, positions, offset: (index: number) => positions(index, 1).next().value };
}

export type RequestMatches = ReturnType<typeof searchRequestText>;
