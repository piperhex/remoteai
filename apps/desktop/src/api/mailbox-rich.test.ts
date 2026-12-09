// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { sanitizeMailHtml } from '../../../../shared/mailbox/richText';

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
