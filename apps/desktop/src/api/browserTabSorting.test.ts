import { expect, it } from 'vitest';
import { createBrowserTab } from '../../../../shared/provider-market/browserState';
import { browserTabsToClose, remainingBrowserTabs, reorderBrowserTabs }
  from '../../../../shared/provider-market/browserTabCommands';

it('moves tabs by identity and preserves their page state and close-neighbor semantics', () => {
  const tabs = [createBrowserTab(), createBrowserTab(), createBrowserTab()];
  const [a, b, c] = tabs;
  const reordered = reorderBrowserTabs(tabs, a.id, c.id, true);
  expect(reordered).toEqual([b, c, a]);
  expect(reordered[2]).toBe(a);
  expect(tabs).toEqual([a, b, c]);
  expect(browserTabsToClose(reordered, c.id, 'closeRight')).toEqual([a.id]);
  expect(remainingBrowserTabs(reordered, a.id, [a.id]).activeId).toBe(c.id);
  expect(reorderBrowserTabs(reordered, a.id, b.id, false)).toEqual(tabs);
});

it('ignores missing drag endpoints, self drops and unchanged positions', () => {
  const tabs = [createBrowserTab(), createBrowserTab()];
  const [a, b] = tabs;
  expect(reorderBrowserTabs(tabs, 'closed', b.id, false)).toBe(tabs);
  expect(reorderBrowserTabs(tabs, a.id, 'closed', false)).toBe(tabs);
  expect(reorderBrowserTabs(tabs, a.id, a.id, true)).toBe(tabs);
  expect(reorderBrowserTabs(tabs, a.id, b.id, false)).toBe(tabs);
  expect(reorderBrowserTabs(tabs, b.id, a.id, true)).toBe(tabs);
});
