import { describe, expect, it } from 'vitest';
import { daemonStatusItems } from './trading-probe.mjs';

const run = (d, today = '2026-12-08') => daemonStatusItems([{ label: 'ISA (국내)', ...d }], [], today, 'http://x');

describe('daemonStatusItems (mirror)', () => {
  it('pending -> none', () => {
    expect(run({ status: 'pending', last_run: '2026-11-01', next_due: '2026-11-05' })).toEqual([]);
  });
  it('warning -> warn item', () => {
    const items = run({ status: 'warning', last_run: '2026-12-04', next_due: '2026-12-07' });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 'trading:daemon:ISA (국내)',
      severity: 'warn',
      title: 'ISA (국내) 데몬이 4일째 안 돌았어요',
      detail: '마지막 12월 4일 · 예정 12월 7일',
    });
  });
  it('ok on holiday Monday -> none', () => {
    expect(run({ status: 'ok', last_run: '2026-12-04', next_due: '2026-12-07' })).toEqual([]);
  });
  it('missing status + overdue -> warn; not overdue -> none', () => {
    expect(run({ last_run: '2026-12-04', next_due: '2026-12-07' })).toHaveLength(1);
    expect(run({ last_run: '2026-12-03', next_due: '2026-12-08' })).toEqual([]);
  });
});
