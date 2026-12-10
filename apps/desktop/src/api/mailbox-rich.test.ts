// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { sanitizeMailHtml } from '../../../../shared/mailbox/richText';
import { displayPlainMailBody } from '../../../../shared/mailbox/plainText';
import { renderMailBody } from '../../../../shared/mailbox/messageBody';
import { mailtoDraft } from '../../../../shared/mailbox/mailtoDraft';

const layoutGap = '\n        \n\n    \n\n\n\n    \n\n';

it('prefills an internal mailto draft without losing plus signs or treating its body as markup', () => {
  expect(mailtoDraft('mailto:crew+east%40example.test?to=crew+west%40example.test&subject=A+B&body=%3Cb%3ENotes')).toEqual({
    to: 'crew+east@example.test, crew+west@example.test', subject: 'A+B', body: '<b>Notes',
  });
});

it('renders Markdown mail, including quoted replies, autolinks, and literal text inside code', () => {
  const url = 'https://example.test/sky?night=4&zone=east';
  const source = ['## Field notes', '', '> **Bright**', '', '- [Map](' + url + ')', '',
    'First line', 'Second line', '<' + url + '>', '', '```', '<b>sample</b>', '```'].join('\r\n');
  const article = document.createElement('article');
  article.innerHTML = renderMailBody(source, ' <p></p> ');
  expect(article.querySelector('h2')?.textContent).toBe('Field notes');
  expect(article.querySelector('blockquote strong')?.textContent).toBe('Bright');
  expect(article.querySelector('li a')?.textContent).toBe('Map');
  expect(Array.from(article.querySelectorAll('a'), a => a.href)).toEqual([url, url]);
  expect(article.querySelectorAll('p br')).toHaveLength(2);
  expect(article.querySelector('pre code')?.textContent?.trim()).toBe('<b>sample</b>');
  expect(renderMailBody(source, '<p>HTML **edition**</p>')).toBe('<p>HTML **edition**</p>');
});

it('keeps raw tags literal, remote images inert, and relative Markdown destinations inactive', () => {
  const article = document.createElement('article');
  article.innerHTML = renderMailBody('<b>Label</b> ![Sky map](https://example.test/map.png) [Open](/sky)');
  expect(article.textContent).toContain('<b>Label</b> Sky map Open');
  expect(article.querySelector('b, img, a[href]')).toBeNull();
});

it('reflows indented template prose across padded blank lines in cached plain mail', () => {
  const lines = ['The observatory will open its east dome for the evening workshop',
    'and the visitor guide will be available at the welcome desk', 'after sunset.'];
  const message = 'Evening programme' + layoutGap + lines.map(line => '            ' + line).join('\n');
  expect(displayPlainMailBody(message.replaceAll('\n', '\r\n'))).toBe('Evening programme\n\n' + lines.join(' '));
});

it('preserves intentional line breaks, code indentation, tables and ordinary plain mail', () => {
  const plain = 'Hello\r\n\r\n    list:\r\n        - first\r\n\r\n\r\n\r\n    end';
  expect(displayPlainMailBody(plain)).toBe(plain);
  const body = 'Hello' + layoutGap + '    A  B\n    1  2' + layoutGap + '    if (ok) {\n      run();\n    }';
  expect(displayPlainMailBody(body)).toBe('Hello\n\nA  B\n1  2\n\n    if (ok) {\n      run();\n    }');
  expect(displayPlainMailBody('Mail' + layoutGap + '    - one\n    - two')).toBe('Mail\n\n- one\n- two');
});

it('preserves semantic formatting, safe links and readable table content', () => {
  const html = sanitizeMailHtml('<h2>A</h2><ul><li><span style="font-weight:bold">B</span></li></ul>' +
    '<table><tr><td colspan="2">C</td></tr></table><a href="https://example.org">D</a>');
  const template = document.createElement('template');
  template.innerHTML = html;
  expect(template.content.querySelector('h2')?.textContent).toBe('A');
  expect(template.content.querySelector('li strong')?.textContent).toBe('B');
  expect(template.content.querySelector('td')?.colSpan).toBe(2);
  expect(template.content.querySelector('a')?.href).toBe('https://example.org/');
  expect(sanitizeMailHtml(html)).toBe(html);
});

it('removes active and remotely loaded content, arbitrary styling and untrusted link targets', () => {
  const clean = sanitizeMailHtml('<p id="tracking" style="position:fixed">Text</p>' +
    '<img src="https://example.org/private" alt="Logo"><a href="/relative">Read</a>' +
    '<form><input name="user"></form><style>p {color:red}</style>');
  expect(clean).toBe('<p>Text</p>Logo<a>Read</a>');
});

it('renders an image-only notification and preserves its link without enabling images in the editor', () => {
  const source = '<table width="580" cellspacing="0"><tr><td width="290" align="center" style="background:#274052">' +
    '<a href="https://example.test/open"><img width="160" src="//assets.example.test/banner.png"></a></td></tr></table>';
  const article = document.createElement('article');
  article.innerHTML = renderMailBody('Plain alternative', source);
  const img = article.querySelector('img')!;
  expect(img.src).toBe('https://assets.example.test/banner.png');
  expect(img.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(img.closest('a')?.href).toBe('https://example.test/open');
  expect(img.closest('td')?.style.backgroundColor).toBe('rgb(39, 64, 82)');
  expect(img.closest('td')?.style.width).toBe('50%');
  expect(img.closest('table')?.style.width).toBe('100%');
  expect(sanitizeMailHtml(source)).not.toContain('<img');
});
