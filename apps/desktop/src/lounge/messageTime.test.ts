import { describe, expect, it } from 'vitest';
import { createLoungeTimeFormatter } from '../../../../shared/lounge/messageTime';

describe('lounge time markers', () => {
  const format = createLoungeTimeFormatter('zh-CN', new Date(2026, 0, 2, 18));

  it('uses local calendar dates across the new year and a padded 12-hour clock', () => {
    expect(format('2026-01-02T00:04:00')).toBe('12:04 AM');
    expect(format('2026-01-02T12:00:00')).toBe('12:00 PM');
    expect(format('2026-01-02T17:22:00')).toBe('05:22 PM');
    expect(format('2026-01-01T01:02:00')).toBe('昨天 01:02 AM');
    expect(format('2025-12-29T23:59:00')).toBe('星期一 11:59 PM');
    expect(format('2025-12-28T03:09:00')).toBe('2025/12/28 03:09 AM');
    expect(format('2025-02-03T17:22:00')).toBe('2025/02/03 05:22 PM');
  });

  it('prioritizes yesterday on Monday and includes Monday through Sunday in the same week', () => {
    const monday = createLoungeTimeFormatter('zh-CN', new Date(2026, 0, 5, 0, 1));
    expect(monday('2026-01-04T23:59:00')).toBe('昨天 11:59 PM');
    expect(monday('2026-01-03T23:59:00')).toBe('2026/01/03 11:59 PM');
    const sunday = createLoungeTimeFormatter('zh-CN', new Date(2026, 0, 4));
    expect(sunday('2025-12-29T05:08:00')).toBe('星期一 05:08 AM');
    expect(sunday('2026-01-05T00:00:00')).toBe('2026/01/05 12:00 AM');
  });

  it('keeps the five-minute grouping within a day but starts a new group at local midnight', () => {
    const midnight = new Date(2026, 0, 2).getTime();
    const iso = (offset: number) => new Date(midnight + offset).toISOString();
    expect(format(iso(0), iso(-1))).toBe('12:00 AM');
    expect(format(iso(300_000), iso(0))).toBeUndefined();
    expect(format(iso(300_001), iso(0))).toBe('12:05 AM');
    expect(format('invalid')).toBeUndefined();
  });

  it.each(['2026-03-08', '2026-11-01'])('uses the full local day on the US clock change date %s', sunday => {
    const nextMorning = new Date(`${sunday}T00:01:00`);
    nextMorning.setDate(nextMorning.getDate() + 1);
    const nextDay = createLoungeTimeFormatter('zh-CN', nextMorning);
    expect(nextDay(`${sunday}T00:00:00`)).toBe('昨天 12:00 AM');
    expect(nextDay(`${sunday}T23:59:00`)).toBe('昨天 11:59 PM');
  });

  it.each([
    ['en-US', 'yesterday', 'Monday'],
    ['ja-JP', '昨日', '月曜日'],
    ['ru-RU', 'вчера', 'понедельник'],
  ])('uses %s for calendar labels while keeping the clock and date format consistent', (locale, yesterday, monday) => {
    const localized = createLoungeTimeFormatter(locale, new Date(2026, 0, 2, 18));
    expect(localized('2026-01-01T17:22:00')).toBe(`${yesterday} 05:22 PM`);
    expect(localized('2025-12-29T01:02:00')).toBe(`${monday} 01:02 AM`);
    expect(localized('2025-12-28T13:00:00')).toBe('2025/12/28 01:00 PM');
  });
});
