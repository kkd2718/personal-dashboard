import { describe, expect, it } from 'vitest';
import { deadline, project, task } from './ax-fixtures';
import {
  buildWeeklyReview,
  deadlineClusters,
  buildNextWeek,
  formatWeekly,
  isSunday,
  weeklyKeyboard,
  type WeeklyItem,
} from './weekly-review';

const TODAY = '2026-10-18'; // Sunday
const NO_PROJECT_DUE = { overdue: [], today: [], tomorrow: [] };
const review = (o: Partial<Parameters<typeof buildWeeklyReview>[0]> = {}) =>
  buildWeeklyReview({ today: TODAY, tasks: [], deadlines: [], projectDue: NO_PROJECT_DUE, projects: [], ...o });

describe('isSunday', () => {
  it('detects Sunday', () => {
    expect(isSunday('2026-10-18')).toBe(true);
    expect(isSunday('2026-10-15')).toBe(false);
  });
});

describe('buildWeeklyReview', () => {
  it('overdue open task in; done and agent tasks out', () => {
    const r = review({
      tasks: [
        task({ id: 'a', title: 'late', dueDate: '2026-10-10' }),
        task({ id: 'b', title: 'done', dueDate: '2026-10-10', status: 'done' }),
        task({ id: 'c', title: 'agent', dueDate: '2026-10-10', assignee: 'agent' }),
      ],
    });
    expect(r.items.map((i) => i.title)).toEqual(['late']);
    expect(r.items[0]).toMatchObject({ section: 'overdue', state: 'open' });
  });

  it('stale at 14 days, not at 13; an overdue task is never also stale', () => {
    const r = review({
      tasks: [
        task({ id: 'old', title: 'old', updatedAt: '2026-10-03T00:00:00Z' }),
        task({ id: 'new', title: 'new', updatedAt: '2026-10-05T00:00:00Z' }),
        task({ id: 'late', title: 'late', dueDate: '2026-10-01', updatedAt: '2026-09-01T00:00:00Z' }),
      ],
    });
    expect(r.items.map((i) => [i.title, i.section])).toEqual([
      ['late', 'overdue'],
      ['old', 'stale'],
    ]);
  });

  it('project items count; deadlines come before tasks', () => {
    const r = review({
      tasks: [task({ id: 't', title: 'task', dueDate: '2026-10-10' })],
      deadlines: [deadline({ id: 'd', title: 'deadline', dueDate: '2026-10-12', projectId: 'p' })],
      projects: [project({ id: 'p', slug: 'p', name: 'Proj' })],
      projectDue: { ...NO_PROJECT_DUE, overdue: [{ projectId: 'p', project: 'Proj', text: 'pi', due: '2026-10-11', blocked: false }] },
    });
    expect(r.items.map((i) => i.ref.kind)).toEqual(['deadline', 'task', 'project']);
    expect(r.items[0].project).toBe('Proj');
  });

  it('caps at 10 and reports the rest', () => {
    const tasks = Array.from({ length: 12 }, (_, i) => task({ id: String(i), title: `t${i}`, dueDate: '2026-10-10' }));
    const r = review({ tasks });
    expect(r.items).toHaveLength(10);
    expect(r.more).toBe(2);
  });
});

describe('deadlineClusters', () => {
  const dl = (id: string, due: string, done = false) => deadline({ id, title: id, dueDate: due, done });
  it('chains same/consecutive days, needs >= 2', () => {
    expect(deadlineClusters([dl('a', '2026-10-20'), dl('b', '2026-10-21'), dl('c', '2026-10-24')], TODAY)).toEqual([
      { from: '2026-10-20', to: '2026-10-21', titles: ['a', 'b'] },
    ]);
    expect(deadlineClusters([dl('a', '2026-10-20'), dl('b', '2026-10-20')], TODAY)).toHaveLength(1);
    expect(deadlineClusters([dl('a', '2026-10-20'), dl('b', '2026-10-22')], TODAY)).toEqual([]);
  });
  it('ignores beyond a week and done', () => {
    expect(deadlineClusters([dl('a', '2026-10-26'), dl('b', '2026-10-26')], TODAY)).toEqual([]);
    expect(deadlineClusters([dl('a', '2026-10-20', true), dl('b', '2026-10-20')], TODAY)).toEqual([]);
  });
});

describe('format and keyboard', () => {
  const item = (state: WeeklyItem['state'], hint?: WeeklyItem['hint']): WeeklyItem => ({
    ref: { kind: 'task', id: 'x' }, section: 'overdue', title: 'a<b', project: null, due: '2026-10-10', state, hint,
  });
  it('marks state and hints, escapes', () => {
    const text = formatWeekly({ items: [item('open', 'drop'), item('done')], more: 3, clusters: [] }, TODAY);
    expect(text).toContain('1. a&lt;b · 마감 10/10 (8일 지남) 🗑?');
    expect(text).toContain('2. ✅ a&lt;b');
    expect(text).toContain('…외 3건');
  });
  it('clips long titles before escaping, never cutting an entity', () => {
    const long = { ...item('open'), title: `${'&'.repeat(200)}` };
    const line = formatWeekly({ items: [long], more: 0, clusters: [] }, TODAY).split('\n')[1];
    expect(line).not.toMatch(/&(?!amp;)/);
    expect(line.length).toBeLessThan(500);
  });
  it('keyboard rows only for open items, callback data fits Telegram', () => {
    const kb = weeklyKeyboard('abc1234567', [item('open'), item('done'), item('open')]);
    expect(kb.inline_keyboard).toHaveLength(2);
    expect(kb.inline_keyboard[1][0].callback_data).toBe('w:abc1234567:2:d');
    for (const b of kb.inline_keyboard.flat()) expect(Buffer.byteLength(b.callback_data)).toBeLessThanOrEqual(64);
    expect(weeklyKeyboard('x', [item('done')]).inline_keyboard).toEqual([]);
  });
});

describe('buildNextWeek', () => {
  const SUN = '2026-10-18'; // next week = 10/19..10/25
  const ev = (o: Partial<import('@/lib/types').CalendarEvent>): import('@/lib/types').CalendarEvent => ({
    id: 'g:primary:e', account: 'g', calendarName: 'Main', title: 'x', startDate: '2026-10-20', endDate: '2026-10-20',
    startTime: '14:00', endTime: null, location: null, updatedAt: '', ...o,
  });

  it('shift label, events sorted all-day first, empty days omitted', () => {
    const nw = buildNextWeek(SUN, [{ date: '2026-10-19', code: 'A1' }, { date: '2026-10-21', code: 'off' }], [
      ev({ title: '랩미팅' }),
      ev({ title: '학회', startTime: null }),
    ], null)!;
    expect(nw.from).toBe('2026-10-19');
    expect(nw.to).toBe('2026-10-25');
    expect(nw.days.map((d) => d.date)).toEqual(['2026-10-19', '2026-10-20', '2026-10-21']);
    expect(nw.days[0].shift).toBe('13층 1조 10:00–20:00');
    expect(nw.days[1].events.map((e) => e.title)).toEqual(['학회', '랩미팅']);
    expect(nw.days[2].shift).toBe('휴무');
  });

  it('drops 알바, off events on off days, hidden calendars and deadline mirrors', () => {
    const nw = buildNextWeek(
      SUN,
      [{ date: '2026-10-21', code: 'off' }],
      [
        ev({ title: '알바 근무' }),
        ev({ title: 'off', startDate: '2026-10-21', endDate: '2026-10-21' }),
        ev({ title: 'secret', calendarName: 'Hidden' }),
        ev({ title: '📝 논문 마감', startTime: null }),
        ev({ title: 'keep' }),
      ],
      ['Main'],
      ['📝 논문 마감']
    )!;
    expect(nw.days.flatMap((d) => d.events.map((e) => e.title))).toEqual(['keep']);
  });

  it('multi-day: listed on its start day with a (~M/D) suffix; undefined when empty', () => {
    const nw = buildNextWeek(SUN, [], [ev({ title: '출장', startDate: '2026-10-21', endDate: '2026-10-23', startTime: null })], null)!;
    expect(nw.days).toHaveLength(1);
    expect(nw.days[0].events[0].title).toBe('출장 (~10/23)');
    expect(buildNextWeek(SUN, [], [], null)).toBeUndefined();
  });

  it('on a weekday the window is the next Mon-Sun', () => {
    expect(buildNextWeek('2026-10-15', [{ date: '2026-10-19', code: 'A1' }], [], null)?.from).toBe('2026-10-19');
  });
});

describe('formatWeekly preview', () => {
  const base = { items: [], more: 0, clusters: [] };
  it('renders lines, caps events at 4 with 외 N, escapes titles', () => {
    const events = Array.from({ length: 6 }, (_, i) => ({ time: null, title: i === 0 ? 'A<b>' : `e${i}` }));
    const text = formatWeekly({ ...base, nextWeek: { from: '2026-10-19', to: '2026-10-25', days: [{ date: '2026-10-19', shift: '휴무', events }] } }, '2026-10-18');
    expect(text).toContain('<b>📅 다음 주</b>');
    expect(text).toContain('월 10/19 · 휴무 · 종일 A&lt;b&gt;');
    expect(text).toContain('외 2건');
  });
  it('a legacy review without nextWeek renders unchanged', () => {
    expect(formatWeekly(base, '2026-10-18')).not.toContain('다음 주');
  });
});
