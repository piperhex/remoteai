import { describe, expect, it } from "vitest";
import { formatRequestJson, searchRequestText } from "./requestDocument";

describe("request and response document", () => {
  it("preserves long numbers, exponents, duplicate keys, escapes and the order of numeric keys", () => {
    const raw = String.raw`{"9":90071992547409935,"1":-0,"9":1.000e+09,"text":"x\\\"{}[]\n, :","list":[true,null]}`;
    const formatted = formatRequestJson(raw)!;
    expect(formatted).toEqual([
      "{",
      '  "9": 90071992547409935,',
      '  "1": -0,',
      '  "9": 1.000e+09,',
      String.raw`  "text": "x\\\"{}[]\n, :",`,
      '  "list": [',
      "    true,",
      "    null",
      "  ]",
      "}",
    ].join("\n"));
    expect(JSON.parse(formatted)).toEqual(JSON.parse(raw));
    expect(formatRequestJson(formatted)).toBe(formatted);
  });

  it("supports empty containers, compact arrays, scalars and deep nesting", () => {
    expect(formatRequestJson("\uFEFF[ {  }, [\n], null ]")).toBe("[\n  {},\n  [],\n  null\n]");
    for (const scalar of ["false", "null", "-3.10", '"hello 🌙"']) {
      expect(formatRequestJson(scalar)).toBe(scalar);
    }
    const deep = "[".repeat(300) + "1" + "]".repeat(300);
    expect(formatRequestJson(deep)?.replace(/\s/g, "")).toBe(deep);
  });

  it("leaves truncated JSON and unstructured data in text mode", () => {
    for (const raw of ["", "line 1\nline 2", '[{"partial":1}', "{invalid}", "data: {}\n\n", "{}\n[]"]) {
      expect(formatRequestJson(raw)).toBeNull();
    }
  });

  it("finds literal keys and values without regex syntax or locale-dependent offsets", () => {
    const raw = 'İ🌞.[$] (a)\\b | .[$] (A)\\B <img>';
    const result = searchRequestText(raw, ".[$] (a)\\b");
    expect(result.count).toBe(2);
    expect([...result.positions(0, 2)]).toEqual([raw.indexOf("."), raw.lastIndexOf(".")]);
    expect(result.offset(-1)).toBeUndefined();
    expect(result.offset(2)).toBeUndefined();
    expect(searchRequestText(raw, "").count).toBe(0);
    expect(searchRequestText(raw, "🌞").offset(0)).toBe(1);
    expect(searchRequestText("a a", " ").offset(0)).toBe(1);
  });

  it("can jump past the highlight window and back across index blocks", () => {
    const result = searchRequestText("abc".repeat(120_000), "B");
    expect(result.count).toEqual(120_000);
    expect(result.offset(119_999)).toBe(359_998);
    expect([...result.positions(255, 3)]).toEqual([766, 769, 772]);
    expect(result.offset(0)).toBe(1);
  });

  it("matches JSON delimiters and quantifiers literally while a query is being typed", () => {
    const text = '{"data":[{},{"name":"a{2}"}]}';
    for (const query of ["{", "}", "{}", '{"', '{"data":[', "[{},", "a{", "a{2}", "a{0}"]) {
      const result = searchRequestText(text, query);
      expect(result.count).toBe(text.split(query).length - 1);
      expect(result.offset(0)).toBe(text.includes(query) ? text.indexOf(query) : undefined);
    }
  });

  it("finds long pasted fragments without compiling them as regular expressions", () => {
    const fragment = '{"Long":["🌙",123]}'.repeat(2_000);
    const text = "İ" + fragment + "\n" + fragment;
    const result = searchRequestText(text, fragment.toUpperCase());
    expect(result.count).toBe(2);
    expect([...result.positions(0, 4)]).toEqual([1, fragment.length + 2]);
    expect(result.offset(1)).toBe(text.lastIndexOf(fragment));
    expect(result.offset(2)).toBeUndefined();
  });
});
