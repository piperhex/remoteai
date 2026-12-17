import { expect, it } from 'vitest';
import { locateMail } from '../../../../shared/mailbox/client';
import { MailListLayout } from '../../../../shared/mailbox/mailListLayout';
import { MailPagingPace } from '../../../../shared/mailbox/pagingDistance';

function row(index: number) {
  const summary = { id: '1.' + index, date: '', from: '', subject: String(index), unread: false };
  return locateMail(summary, 'a', 'INBOX');
}

const rows = Array.from({ length: 3000 }, (_, index) => row(index));

it('bounds mounted rows independently of loaded depth and reports intersecting rows without overscan', () => {
  for (const count of [300, 3000]) {
    const items = rows.slice(0, count);
    const layout = new MailListLayout([]);
    layout.measure(items, 'wide', []);
    layout.measure(items, 'wide', [{ index: 0, height: 60 }]);
    expect(layout.visible(6000, 600)).toEqual({ first: 100, end: 110 });
    expect(layout.visible(5999, 600)).toEqual({ first: 99, end: 110 });
    expect(layout.window(6000, 600)).toEqual({ start: 90, end: 120, before: 5400, after: (count - 120) * 60 });
  }
});

it('anchors the visible message during row measurement, new arrivals and font or viewport changes', () => {
  const layout = new MailListLayout(rows);
  layout.measure(rows, 'wide', [{ index: 0, height: 65.5 }]);
  const position = layout.position(100 * 65.5 + 11);
  expect(position).toMatchObject({ key: rows[100].key, inset: 11 });
  layout.measure(rows, 'wide', [{ index: 55, height: 84.5 }]);
  expect(layout.offset(position)).toBe(100 * 65.5 + 30);
  const updated = [row(-1), ...rows];
  layout.measure(updated, 'wide', []);
  expect(layout.offset(position)).toBe(101 * 65.5 + 30);
  layout.measure(updated, 'narrow', [{ index: 101, height: 110 }]);
  expect(layout.offset(position)).toBe(101 * 110 + 11);
  expect(layout.offset(layout.position(0))).toBe(0);
  layout.measure([], 'narrow', []);
  expect(layout.offset(position)).toBe(0);
});

it('follows adjacent keys after deletion and discards stale positions for an unrelated mailbox', () => {
  const layout = new MailListLayout(rows);
  const position = layout.position(400 * 72 + 11);
  layout.measure(rows.filter((_, index) => index !== 400), 'wide', []);
  expect(layout.position(layout.offset(position))?.key).toBe(rows[401].key);
  layout.measure(rows.slice(0, 400), 'wide', []);
  expect(layout.position(layout.offset(position))?.key).toBe(rows[399].key);
  layout.measure(rows.slice(500), 'wide', []);
  expect(layout.offset(position)).toBe(0);
});

it('scales paging lead with velocity and latency, dropping stale momentum after reversal or a pause', () => {
  const pace = new MailPagingPace();
  expect(pace.distance(600)).toBe(600);
  pace.scroll(0, 0);
  pace.scroll(40, 20);
  expect(pace.distance(600)).toBe(1000);
  pace.loaded(100);
  expect(pace.distance(600)).toBe(600);
  pace.loaded(1500);
  expect(pace.distance(600)).toBe(1200);
  pace.scroll(10, 40);
  expect(pace.distance(600)).toBe(600);
  pace.scroll(50, 60);
  expect(pace.distance(600)).toBe(1200);
  pace.scroll(90, 1000);
  expect(pace.distance(600)).toBe(600);
});
