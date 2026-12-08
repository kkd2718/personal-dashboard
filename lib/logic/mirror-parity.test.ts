import { describe, expect, it } from 'vitest';
import { addDaysStr } from '@/lib/logic/dates';
import { sortStatusItems, type StatusItem, type StatusSeverity } from '@/lib/status/types';
import { staleness } from '@/lib/logic/staleness';
import { FORBIDDEN_KEY, stripForbiddenKeys } from '@/lib/logic/market-brief';
import * as items from '../../scripts/lib/status-items.mjs';
import * as market from '../../scripts/lib/trading-market.mjs';

// The collector's .mjs copies must agree with their TS sources. (trading-probe is covered in
// trading-daemon.test.ts, trading-alert in trading-alert.test.ts.)

describe('sortStatusItems parity', () => {
  const sev: StatusSeverity[] = ['critical', 'warn', 'warn', 'info', 'ok'];
  const base: StatusItem[] = sev.map((severity, i) => ({
    id: `i${i}`, severity, source: 'git', projectId: null, title: `t${i}`, detail: null, href: null,
  }));
  const perms = <T,>(a: T[]): T[][] =>
    a.length <= 1 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p]));

  it('same order for all 120 permutations, including stable ties', () => {
    const all = perms(base);
    expect(all).toHaveLength(120);
    for (const p of all) {
      expect(items.sortStatusItems(p).map((x: StatusItem) => x.id)).toEqual(sortStatusItems(p).map((x) => x.id));
    }
  });
});

describe('staleness parity', () => {
  const today = '2026-12-08';
  it('same bucket for null and every offset from -1 to 30 days, both date forms', () => {
    expect(items.staleness(null, today)).toBe(staleness(null, today));
    for (let off = -1; off <= 30; off++) {
      const d = addDaysStr(today, -off);
      for (const v of [d, `${d}T23:30:00+09:00`]) {
        expect([off, items.staleness(v, today)]).toEqual([off, staleness(v, today)]);
      }
    }
  });
  it('boundaries', () => {
    const at = (n: number) => staleness(addDaysStr(today, -n), today);
    expect([at(7), at(8), at(21), at(22)]).toEqual(['fresh', 'quiet', 'quiet', 'stale']);
  });
});

describe('stripForbiddenKeys parity', () => {
  it('FORBIDDEN_KEY is the same regex', () => {
    expect(market.FORBIDDEN_KEY.source).toBe(FORBIDDEN_KEY.source);
    expect(market.FORBIDDEN_KEY.flags).toBe(FORBIDDEN_KEY.flags);
  });

  const pool = ['amount', 'qty', 'value_krw', 'balance', 'holding', 'weight', 'pnl', '평가', '수량', '금액', 'name', 'x', 'y', 'z'];
  let seed = 42;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  const gen = (depth: number): unknown => {
    if (depth === 0 || rnd() < 0.3) return rnd() < 0.5 ? Math.floor(rnd() * 100) : 's';
    if (rnd() < 0.25) return [gen(depth - 1), gen(depth - 1)];
    const o: Record<string, unknown> = {};
    for (let i = 0; i < 1 + Math.floor(rnd() * 4); i++) o[pool[Math.floor(rnd() * pool.length)]] = gen(depth - 1);
    return o;
  };
  const fixtures: unknown[] = [
    { a: { amount: 1, x: [{ qty: 2, y: 3 }] }, 평가: 1, ok: { holding: 1, z: 's' } },
    ...Array.from({ length: 5 }, () => gen(4)),
  ];

  it.each(fixtures.map((f, i) => [i, f] as const))('same output on fixture %i (no "accounts" key)', (_i, f) => {
    expect(market.stripForbiddenKeys(f)).toEqual(stripForbiddenKeys(f));
  });

  it('"accounts" divergence is deliberate: TS keeps the section, the PC fallback drops it', () => {
    const input = { accounts: { total_krw: 1, balance: 2 }, x: 1 };
    // TS: `accounts` is allow-listed, but forbidden-looking children are still stripped.
    expect(stripForbiddenKeys(input)).toEqual({ accounts: { total_krw: 1 }, x: 1 });
    // PC fallback never carries accounts.
    expect(market.stripForbiddenKeys(input)).toEqual({ x: 1 });
  });
});
