// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { sanitizeMailHtml } from '../../../../shared/mailbox/richText';
import { displayPlainMailBody } from '../../../../shared/mailbox/plainText';

const layoutGap = '\n        \n\n    \n\n\n\n    \n\n';

it('reflows indented template prose across padded blank lines in cached plain mail', () => {
  const lines = ['You are receiving this email because you are part of the new payment',
    'method verification experience through Payment Threshold starting', 'December 2026.'];
  const message = 'Hello AWS customer,' + layoutGap + lines.map(line => '            ' + line).join('\n');
  expect(displayPlainMailBody(message.replaceAll('\n', '\r\n'))).toBe('Hello AWS customer,\n\n' + lines.join(' '));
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
