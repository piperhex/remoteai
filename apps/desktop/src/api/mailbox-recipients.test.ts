import { describe, expect, it } from 'vitest';
import { recipientInput } from '../../../../shared/mailbox/recipientInput';

describe('recipient completion', () => {
  it('replaces the active address and keeps quoted names, comments and adjacent recipients', () => {
    const draft = '"Lin, Hai" <lin@example.test>, de, final@example.test (Project, Design)';
    const cursor = draft.indexOf('de,') + 2;
    const input = recipientInput(draft, cursor);
    expect(input.query).toBe('de');
    expect(input.selected.has('lin@example.test')).toBe(true);
    expect(input.selected.has('final@example.test')).toBe(true);
    const next = input.replace('design@example.test');
    expect(next.value).toBe(draft.replace(', de,', ', design@example.test,'));
    expect(next.value[next.cursor]).toBe(',');
  });

  it('opens recent results for a new recipient after a comma', () => {
    const draft = 'Lin <LIN@example.test>, ';
    const input = recipientInput(draft, draft.length);
    expect(input.query).toBe('');
    expect(input.selected).toEqual(new Set(['lin@example.test']));
    expect(input.replace('two@example.test').value).toBe(draft + 'two@example.test');
  });
});
