import { expect, it } from 'vitest';
import { loungeTextParts } from '../../../../shared/lounge/messageLinks';

const github = 'https://github.com/ChristopherVR/ooxml?utm_source=chatgpt.com';

it('keeps query parameters, repeated keys, fragments and non-link text intact', () => {
  const other = 'https://example.org/a_(b)?a=1&a=2&b=%2F#part';
  const input = '看这里：' + github + '，还有（' + other + '）。\n' + github + '.';
  const parts = loungeTextParts(input);
  expect(parts.map(part => part.text).join('')).toBe(input);
  expect(parts.filter(part => part.url)).toEqual([github, other, github].map(url => ({ url, text: url })));
});

it('recognizes labeled web links, adjacent URLs and www addresses without parsing markup', () => {
  expect(loungeTextParts('请看[项目主页](' + github + ')和 <b>www.example.org</b>')).toEqual([
    { text: '请看' }, { text: '项目主页', url: github }, { text: '和 <b>' },
    { text: 'www.example.org', url: 'https://www.example.org' }, { text: '</b>' },
  ]);
  const local = 'http://127.0.0.1:1497/view?x=1';
  expect(loungeTextParts(local + ',' + github)).toEqual([
    { text: local, url: local }, { text: ',' }, { text: github, url: github },
  ]);
});

it('keeps adjacent labels independent and nested URL parameters in the outer link', () => {
  const redirect = 'https://example.com/redirect?next=' + github;
  expect(loungeTextParts('[原文](' + github + ')[跳转](' + redirect + ')')).toEqual([
    { text: '原文', url: github }, { text: '跳转', url: redirect },
  ]);
});

it('keeps unsupported schemes, credentials, partial matches and invalid addresses as plain text', () => {
  for (const text of ['普通消息', 'javascript:alert(1)', '[文件](file:///tmp/f)', 'ftp://www.example.com',
    'user@www.example.com', 'https://user:secret@example.org', 'abchttps://example.org', 'http://',
    'https://example.org/' + 'a'.repeat(4096)]) {
    expect(loungeTextParts(text)).toEqual([{ text }]);
  }
});
