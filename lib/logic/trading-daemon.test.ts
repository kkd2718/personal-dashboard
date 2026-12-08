import { describe, expect, it } from 'vitest';
import { daemonStatusItems, type HealthDaemon } from './trading-daemon';
import * as probe from '../../scripts/lib/trading-probe.mjs';

const HREF = 'http://x';
const run = (d: Partial<HealthDaemon>, today = '2026-12-08', alerts: { severity: 'warn'; message: string }[] = []) =>
  daemonStatusItems([{ label: 'ISA (국내)', ...d }], alerts, today, HREF);

describe('daemonStatusItems', () => {
  it('pending -> none even when long past', () => {
    expect(run({ status: 'pending', last_run: '2026-11-01', next_due: '2026-11-05' })).toEqual([]);
  });

  it('warning -> one warn item', () => {
    const items = run({ status: 'warning', last_run: '2026-12-04', next_due: '2026-12-07' });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: 'trading:daemon:ISA (국내)',
      severity: 'warn',
      title: 'ISA (국내) 데몬이 4일째 안 돌았어요',
      detail: '마지막 12월 4일 · 예정 12월 7일',
      href: HREF,
    });
  });

  it('warning but label already alerted -> none', () => {
    expect(run({ status: 'warning', next_due: '2026-12-07' }, '2026-12-08', [{ severity: 'warn', message: 'ISA (국내) 지연' }])).toEqual([]);
  });

  it('ok with holiday Monday -> none', () => {
    expect(run({ status: 'ok', last_run: '2026-12-04', next_due: '2026-12-07' })).toEqual([]);
  });

  it('pending with holiday Monday -> none', () => {
    expect(run({ status: 'pending', last_run: '2026-12-04', next_due: '2026-12-07' })).toEqual([]);
  });

  it('missing status + overdue -> warn', () => {
    expect(run({ last_run: '2026-12-04', next_due: '2026-12-07' })).toHaveLength(1);
  });

  it('missing status + not overdue, old last_run -> none (stale rule gone)', () => {
    expect(run({ last_run: '2026-12-03', next_due: '2026-12-08' })).toEqual([]);
  });

  it('dormant -> info', () => {
    const items = run({ dormant: true, dormant_until: '2027-01-05', status: 'warning' });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: 'trading:dormant:ISA (국내)', severity: 'info', title: 'ISA (국내) 1월 5일 시작 예정' });
  });
});

// The TS function and the collector's .mjs mirror must agree on every case.
const CASES: [string, Partial<HealthDaemon>, { message: string }[]][] = [
  ['pending', { status: 'pending', last_run: '2026-11-01', next_due: '2026-11-05' }, []],
  ['ok holiday', { status: 'ok', last_run: '2026-12-04', next_due: '2026-12-07' }, []],
  ['warning', { status: 'warning', last_run: '2026-12-04', next_due: '2026-12-07' }, []],
  ['warning suppressed', { status: 'warning', next_due: '2026-12-07' }, [{ message: 'ISA (국내) 지연' }]],
  ['dormant', { dormant: true, dormant_until: '2027-01-05' }, []],
  ['missing status overdue', { last_run: '2026-12-04', next_due: '2026-12-07' }, []],
  ['missing status not overdue', { last_run: '2026-12-03', next_due: '2026-12-08' }, []],
];

describe.each(CASES)('TS/mjs parity: %s', (_n, d, alerts) => {
  it('same items', () => {
    const args = [[{ label: 'ISA (국내)', ...d }], alerts, '2026-12-08', HREF] as const;
    expect(probe.daemonStatusItems(...args)).toEqual(daemonStatusItems(...(args as unknown as Parameters<typeof daemonStatusItems>)));
  });
});
