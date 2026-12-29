// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { MessageBody } from '../../../../../shared/webhooks/MessageBody';

function render(text: string) {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<MessageBody text={text} />);
  return host;
}

it('keeps plain lines and HTML examples readable without activating markup or rewriting code', () => {
  const example = '<img src="https://example.test/pixel" onerror="alert(1)">';
  const body = render(['任务完成', '请核对结果', '', example, '', '`https://example.test/a`'].join('\n'));
  expect(body.querySelector('br')).not.toBeNull();
  expect(body.textContent).toContain(example);
  expect(body.querySelector('code')?.textContent).toBe('https://example.test/a');
  expect(body.querySelector('a, img, [onerror]')).toBeNull();
});

it('preserves review links, fragments and Chinese punctuation without creating nested links or image requests', () => {
  const body = render([
    '查看 [**提交记录**](https://example.test/path?a=1&b=2#L45) 和日志：https://ci.example.test/run/42。',
    '![构建截图](https://example.test/build.png)',
    '[![报告](https://example.test/pixel)](https://example.test/report)',
  ].join('\n'));
  expect(Array.from(body.querySelectorAll('a'), a => [a.textContent?.trim(), a.href])).toEqual([
    ['提交记录', 'https://example.test/path?a=1&b=2#L45'],
    ['https://ci.example.test/run/42', 'https://ci.example.test/run/42'],
    ['构建截图', 'https://example.test/build.png'],
    ['报告', 'https://example.test/report'],
  ]);
  expect(body.querySelector('img, a a')).toBeNull();
});

it('renders non-web destinations as labels without file, command or embedding actions', () => {
  const body = render([
    '[本地文件](file:///C:/work/notes.md) [相对路径](../README.md) [站内路径](/settings)',
    '[脚本](javascript:alert%281%29) [命令](command:run) [带凭据](https://user:pass@example.test)',
    '![内嵌图](data:image/png;base64,AAAA) [网络路径](//example.test/report)',
    '',
    '<script>alert(1)</script>',
  ].join('\n'));
  expect(body.textContent).toContain('本地文件');
  expect(body.textContent).toContain('内嵌图');
  expect(body.querySelector('a, button, img, script, iframe, [src], [href]')).toBeNull();
});

it('only advertises links within the built-in browser address limit', () => {
  const address = 'https://example.test/'.padEnd(4096, 'a');
  const body = render('[报告](' + address + ') [超长链接](' + address + 'b)');
  expect(body.textContent).toContain('超长链接');
  expect(Array.from(body.querySelectorAll('a'), link => link.href)).toEqual([address]);
});
