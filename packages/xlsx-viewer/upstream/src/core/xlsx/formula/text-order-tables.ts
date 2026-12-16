// Tables of Excel's linguistic text order, measured with
// scripts/office/xlsx/record-xlsx-text-order-tables.ps1 (lists of single characters ordered by Excel's
// `<`, which Data > Sort and SORT() agree with). Code points in hex, in Excel's ascending order.

/**
 * The symbols and punctuation Excel sorts before the digits (the space is the lowest), 627 of the
 * 721 characters recorded. The forms that sort as another character (full-width ASCII, superscript
 * and circled digits, the dashes and apostrophes of `IGNORABLE_HEX`) are not listed.
 */
export const SYMBOL_ORDER_HEX = [
	'20 ff5f ff60 2055 2056 2058 2059 205a 205b 21 203c 2049 22 204e 23 2054 24 2050 25 204c',
	'26 28 29 2a 2051 2c ff64 3001 2e ff61 3002 2f 3a 3b 3f 2047 2048 40 5b 2045 5c 5d 2046',
	'5e 5f 60 7b 7c 7d 7e a1 a6 a8 af b4 b8 bf 2016 2017 2018 2019 201a 201b 201c 201d 201e',
	'201f 2032 2033 2036 2034 2037 2035 2038 2039 203a 203d 203e 203f 3008 3009 a2 a3 a4 a5',
	'20b1 300c 20a0 300d 20a3 20a4 20a5 20a6 20a7 20a8 20a9 20af 20b0 20ae 20a2 20ac 20a1',
	'20b2 20b3 20b4 20b5 20aa 20ab 20b9 20ba 3003 3006 2b 2295 229e 2296 229f 229d 2297 22a0',
	'2044 2215 2298 2217 229b 2218 229a 2219 2299 22a1 2213 3c 226e 227a 2280 22b0 3d 2260',
	'229c 3e 226f 227b 2281 22b1 b1 ab 226a bb 226b d7 f7 2200 2201 2202 2203 2204 2205 2206',
	'2207 2208 22f9 22f8 22f6 22f5 22f3 22f2 2209 220a 22f7 22f4 220b 220c 220d 220e 220f',
	'2210 2211 2214 2216 221a 221b 221c 221d 221f 2220 2221 2222 2223 2224 2225 2226 2227',
	'2228 2229 222a 222b 222e 2231 2232 2233 2234 2235 2236 2237 2238 2239 223a 223b 223c',
	'2241 223d 223e 223f 2240 2242 2243 2244 2245 2247 2246 2248 2249 224a 224b 224c 224d',
	'226d 224e 224f 2250 2251 2252 2253 2254 2255 2256 2257 2258 2259 225a 225b 225c 225d',
	'225e 225f 2261 2262 2263 2264 2270 2265 2271 2266 2267 2268 2269 226c 22fd 22fe 22ff',
	'2272 2274 2273 2275 2276 2278 2277 2279 227c 22e0 227d 22e1 227e 227f 2282 2284 22d0',
	'2283 2285 22d1 2286 2288 2287 2289 228a 228b 228c 228d 228e 228f 2290 2291 22e2 2292',
	'22e3 2293 2294 22a2 22ac 22a3 22a4 22a5 22a6 22a7 22a8 22ad 22a9 22ae 22aa 22ab 22af',
	'22b2 22ea 22b3 22eb 22b4 22ec 22b5 22ed 22b6 22b7 22b8 22b9 22ba 22bb 22bc 22bd 22be',
	'22bf 22c0 22c1 22c2 22c3 22c4 22c5 22c6 22c7 22c8 22fa 22fb 22fc 22cb 22cc 22c9 22ca',
	'22cd 22ce 22cf 22d2 22d3 22d4 22d5 22d6 22d7 22d8 22d9 22da 22db 22dc 22dd 22de 22df',
	'22e4 22e5 22e6 22e7 22e8 22e9 22ee 22ef 22f0 22f1 25a0 25a1 25a2 25a3 25a4 25a5 25a6',
	'25a7 25a8 25a9 25aa 25ab 25e7 25e8 25e9 25ea 25eb 25ac 25ad 25ae 25af 25b0 25b1 25b2',
	'25b3 25b4 25b5 25ec 25ed 25ee 25ef 25b6 25b7 25b8 25b9 25bc 25bd 25be 25bf 25c0 25c1',
	'25c2 25c3 25ba 25bb 25c4 25c5 25c6 25c7 25c8 25c9 25ca 25cb 25cc 25cd 25ce 25cf 25d0',
	'25d1 25d2 25d3 25d4 25d5 25d9 25d6 25d7 25d8 25e6 25da 25db 25dc 25dd 25de 25df 25e0',
	'25e1 25e2 25e3 25e4 25e5 2191 219f 21a5 21be 21bf 21c8 21d1 21de 21e1 21e7 21ea 21eb',
	'21ec 21ed 21ee 21ef 2197 21d7 2192 219d 21a0 21a3 21a6 21aa 21ac 21b1 21b3 21c0 21c1',
	'21c9 21d2 21db 21dd 21e2 21e5 21e8 219b 21f0 21cf 21f4 21f6 21f8 21fb 21fe 21f9 2198',
	'21d8 21f2 2193 21a1 21a7 21af 21b4 21c2 21c3 21ca 21d3 21df 21e3 21e9 21f5 21fc 2199',
	'21d9 2190 219c 219e 21a2 21a4 21a9 21ab 21b0 21b2 21b5 21bc 21bd 21c7 21d0 21da 21dc',
	'21e0 21e4 21e6 219a 21cd 21f7 21fa 21fd 21ff 2196 21b8 21d6 21f1 2194 21ad 21b9 21c4',
	'21c6 21cb 21cc 21d4 21ae 21ce 2195 21a8 21d5 21c5 21f3 21b7 21bb 21b6 21ba a7 a9 ac ae',
	'b0 b5 b6 b7 ff65 2025 2026 222c 222d 222f 2230 3004 2600 2601 2602 2603 2604 2606 2605',
	'2607 2608 2609 260a 260b 260c 260d 260e 260f 2610 2117 25f0 25f1 25f2 25f3 25f4 25f5',
	'25f6 25f7 25f8 25f9 25fa 25ff 25fb 25fc 25fd 25fe 2020 2021 2022 2023 2030 2031 203b',
	'2040 2041 2042 205c 205d 205e',
].join(' ');

/**
 * The combining marks U+0300 to U+036F, in the order Excel breaks ties between letters that differ
 * only by accent (acute U+0301 before grave U+0300). Others sort after, by code point.
 */
export const MARK_ORDER_HEX = [
	'30d 301 300 307 302 308 30c 306 35d 304 303 30a 328 327 30b 335 337 338 359 35a 35b 362',
	'35c 305 309 30e 30f 310 311 312 313 314 315 316 317 318 319 31a 31b 31c 31d 31e 31f 320',
	'321 322 323 324 325 326 329 32a 32b 32c 32d 32e 32f 330 331 332 333 334 339 33a 33b 33c',
	'33d 33e 33f 346 347 348 342 345 363 368 369 364 36a 365 36b 366 36c 36d 367 36e 36f',
].join(' ');

/**
 * Hyphens, apostrophes and dashes, in Excel's tie-break order, the soft hyphen first: they have no
 * weight of their own and sort only after every other difference.
 */
export const IGNORABLE_HEX = 'ad 27 ff07 2d ff0d 2212 2010 2011 2027 2043 2012 2013 2014 2015';

/**
 * Letters that sort as the Latin letter they resemble followed by a character just below "a"
 * (measured: "o" < "ø" < "oe"); the number orders those among themselves.
 */
export const NEAR_LETTERS: readonly (readonly [string, string, number])[] = [
	['đ', 'd', 0.25],
	['ð', 'd', 0.5],
	['ł', 'l', 0.25],
	['ø', 'o', 0.25],
	['þ', 't', 0.25],
	['ŋ', 'n', 0.5],
	['ƒ', 'f', 0.25],
	['ĸ', 'k', 0.25],
	['ȷ', 'j', 0.25],
	['ǆ', 'd', 0.75],
	['ǉ', 'l', 0.5],
	['ŉ', 'n', 0.25],
	// Letterlike symbols sort among the letters (measured).
	[String.fromCodePoint(0x2103), 'c', 0.1],
	[String.fromCodePoint(0x2104), 'c', 0.2],
	[String.fromCodePoint(0x2108), 's', 0.1],
	[String.fromCodePoint(0x2109), 'f', 0.1],
	[String.fromCodePoint(0x2114), 'l', 0.1],
	[String.fromCodePoint(0x2118), 'p', 0.1],
	[String.fromCodePoint(0x211e), 'r', 0.1],
	[String.fromCodePoint(0x211f), 'r', 0.2],
];

/** Expansions a linguistic comparison makes, after case folding. */
export const EXPANSION_PAIRS: readonly (readonly [string, string])[] = [
	['ß', 'ss'],
	['æ', 'ae'],
	['œ', 'oe'],
	['ﬀ', 'ff'],
	['ﬁ', 'fi'],
	['ﬂ', 'fl'],
	['ﬃ', 'ffi'],
	['ﬄ', 'ffl'],
	['ﬅ', 'st'],
	['ﬆ', 'st'],
	['ĳ', 'ij'],
];
