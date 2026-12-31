import { expect, it } from 'vitest';
import { browserInput } from '../../../../shared/browser/addressInput';
import { browserFileAddress } from '../../../../shared/file-preview/resourceAddress';
import { SearchPreference, SEARCH_ENGINE_KEY } from '../../../../shared/browser/searchPreference';

it('searches words, spaces, Chinese and search operators with an encoded query', () => {
  for (const input of ['cats', 'how to use ports', '中文搜索', 'site:example.com a&b #c', 'error: connection lost']) {
    const url = browserInput(input)!;
    expect(url.origin).toBe('https://www.google.com');
    expect(url.searchParams.get('q')).toBe(input);
    expect(url.hash).toBe('');
  }
  expect(browserInput('测试 & 中文', 'baidu')?.searchParams.get('wd')).toBe('测试 & 中文');
  expect(browserInput('test', 'bing')?.hostname).toBe('www.bing.com');
  expect(browserInput('test', 'duckduckgo')?.hostname).toBe('duckduckgo.com');
});

it('keeps URLs, local ports and IPv6 separate from searches', () => {
  expect(browserInput('example.com/a?q=1')?.href).toBe('https://example.com/a?q=1');
  expect(browserInput('例子.测试')?.hostname).toBe('xn--fsqu00a.xn--0zwm56d');
  expect(browserInput('127.0.0.1:18306', 'google', 'http:')?.href).toBe('http://127.0.0.1:18306/');
  expect(browserInput('[::1]:3000', 'google', 'http:')?.href).toBe('http://[::1]:3000/');
  expect(browserInput('https://example.com', 'google', 'http:')?.protocol).toBe('https:');
  for (const input of ['', 'javascript:alert(1)', 'javascript:123', 'data:text/html,hello',
    'file:///secret', 'https://', 'http://user:secret@localhost', 'example.com:99999']) {
    expect(browserInput(input)).toBeNull();
  }
});

it('opens Chrome file addresses without losing encoded filenames, queries or fragments', () => {
  const url = 'file:///C:/Downloads/%E5%85%A5%E5%BA%93%20%2523%23.html?view=1#details';
  expect(browserFileAddress('  ' + url + '  ')?.url.href).toBe(url);
  expect(browserFileAddress(url)).toMatchObject({ path: 'C:/Downloads/入库 %23#.html', name: '入库 %23#.html' });
  expect(browserFileAddress('file:///tmp/工作 报告.html')?.url.href).toBe(new URL('file:///tmp/工作 报告.html').href);
  for (const invalid of ['file:relative', 'file://server/share/a.html', 'file:////server/share/a.html',
    'file:///C:/bad%2fpath.html', 'file:///C:/bad%5cpath.html', 'file:///tmp/bad%00.html', 'file:///bad%']) {
    expect(browserFileAddress(invalid)).toBeUndefined();
  }
});

it.each([
  ['C:\\Users\\ZH\\Downloads\\滴滴电子发票.pdf', 'C:/Users/ZH/Downloads/滴滴电子发票.pdf'],
  ['  "D:\\My Docs\\账单 #1 100%20.pdf"  ', 'D:/My Docs/账单 #1 100%20.pdf'],
  ["'e:/a b/it's 50% off.txt'", "e:/a b/it's 50% off.txt"],
  ['C:/Downloads/100%2F%5C.pdf', 'C:/Downloads/100%2F%5C.pdf'],
  ['/Users/alex/Downloads/开票 #1?.pdf', '/Users/alex/Downloads/开票 #1?.pdf'],
  ['"/tmp/a b/文档.md"', '/tmp/a b/文档.md'],
])('opens a pasted absolute path as a literal filename before searching: %s', (input, path) => {
  const address = browserFileAddress(input)!;
  expect(address.path).toBe(path);
  expect(address.name).toBe(path.split('/').at(-1));
  expect(address.url.protocol).toBe('file:');
  expect(address.url.host + address.url.search + address.url.hash).toBe('');
  expect(browserFileAddress(address.url.href)?.path).toBe(path);
  expect(browserInput(input)).toBeNull();
});

it('does not submit invalid local paths or network shares as searches', () => {
  for (const input of ['C:\\', 'D:/My Files/', 'C:\\bad\x00name.pdf', 'C:\\bad\tname.pdf',
    '"C:\\My Files\\bad.pdf', 'C:My Files\\a.pdf', 'C:\\a b.pdf:stream', 'C://server/share/a b.pdf',
    '\\\\host\\My Files\\a.pdf',
    '\\\\?\\C:\\My Files\\a.pdf', '\\\\.\\Device\\test', 'file://server/share/a b.pdf', '/tmp/bad\nname']) {
    expect(browserFileAddress(input)).toBeUndefined();
    expect(browserInput(input)).toBeNull();
  }
  for (const input of ['report.pdf', './report.pdf', '..\\report.pdf', 'C:report.pdf', '//host.test/page',
    'https://host.test/path', 'javascript:alert(1)']) expect(browserFileAddress(input)).toBeUndefined();
  expect(browserInput('//host.test/page')?.href).toBe('https://host.test/page');
});

it('searches numeric input before URL normalization can turn it into an IPv4 address', () => {
  for (const engine of ['google', 'baidu', 'bing', 'duckduckgo'] as const) {
    for (const protocol of ['http:', 'https:'] as const) {
      for (const input of ['666', ' 666 ', '664656', '00123', '0', '4294967295', '0x29a']) {
        const url = browserInput(input, engine, protocol)!;
        expect(url.searchParams.get(engine === 'baidu' ? 'wd' : 'q')).toBe(input.trim());
        expect(url.protocol).toBe('https:');
      }
    }
  }
  expect(browserInput('http://666')?.href).toBe('http://0.0.2.154/');
  expect(browserInput('0.0.2.154')?.href).toBe('https://0.0.2.154/');
  expect(browserInput('666/path.with.dots')?.searchParams.get('q')).toBe('666/path.with.dots');
});

it('persists the engine, falls back to Google and reports failed storage without losing the current setting', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); } };
  const preference = new SearchPreference(storage);
  expect(preference.snapshot().engine).toBe('google');
  preference.select('baidu');
  expect(new SearchPreference(storage).snapshot().engine).toBe('baidu');
  storage.setItem = () => { throw new Error('disk full'); };
  preference.select('bing');
  expect(preference.snapshot()).toMatchObject({ engine: 'baidu', saveError: true });
  values.set(SEARCH_ENGINE_KEY, 'unknown');
  expect(new SearchPreference(storage).snapshot().engine).toBe('google');
});

it('persists and removes only custom engines, keeping the selection and encoded search URL consistent', () => {
  let raw: string | null = 'bing';
  const storage = { getItem: () => raw, setItem: (_key: string, value: string) => { raw = value; } };
  const preference = new SearchPreference(storage);
  for (const template of ['javascript:%s', 'https://%s.example/', 'https://user:pass@example.com/?q=%s',
    'https://example.com/no-placeholder', 'https:///%s', '/search?q=%s']) {
    expect(preference.add('Example', template)).toBe(false);
  }
  expect(preference.add(' ', 'https://example.com/?q=%s')).toBe(false);
  expect(preference.add(' Docs ', ' https://example.com/find/%s?a=%s ')).toBe(true);
  const [docs] = preference.snapshot().custom;
  expect(docs.name).toBe('Docs');
  preference.select(docs.id);
  const restored = new SearchPreference(storage);
  expect(restored.snapshot().engine).toEqual(docs);
  const url = browserInput('中文 /?#&', restored.snapshot().engine)!;
  expect(decodeURIComponent(url.pathname)).toBe('/find/中文 /?#&');
  expect(url.searchParams.get('a')).toBe('中文 /?#&');
  expect(url.hash).toBe('');
  restored.remove('google');
  expect(restored.snapshot().engine).toEqual(docs);
  expect(preference.add('Other', 'https://example.com/?q=%s')).toBe(true);
  restored.remove(docs.id);
  expect(new SearchPreference(storage).snapshot()).toMatchObject({ engine: 'google', custom: [{ name: 'Other' }] });
});
