import { afterEach, describe, expect, it, vi } from 'vitest';
import { relayDigest, reportMissing, type PaperRelayDeps } from './paper-relay';
import type { SendResult } from './client';

const D = '2026-12-20';
const BODY = 'SECRET-A\n=====\nSECRET-B\n=====\nSECRET-C'; // 3 messages
const mail = (o: Partial<{ messageId: string; body: string }> = {}) => ({ messageId: 'm1', date: D, body: BODY, truncated: false, ...o });

function make(over: Partial<PaperRelayDeps> = {}, sends: SendResult[] = []) {
  const meta = new Map<string, unknown>();
  const queue = [...sends];
  const send = vi.fn(async (_t: string): Promise<SendResult> => queue.shift() ?? { ok: true });
  const alert = vi.fn(async (_t: string): Promise<SendResult> => ({ ok: true }));
  const sleep = vi.fn(async (_ms: number) => {});
  const deps: PaperRelayDeps = {
    repo: {
      getMeta: async <T,>(k: string) => (meta.has(k) ? (structuredClone(meta.get(k)) as T) : null),
      setMeta: async (k, v) => void meta.set(k, structuredClone(v)),
      claimMeta: async (k, v) => (meta.has(k) ? false : (meta.set(k, v), true)),
      deleteMeta: async (k) => void meta.delete(k),
    },
    send,
    alert,
    configured: true,
    sleep,
    now: () => 1_000_000,
    today: D,
    ...over,
  };
  return { deps, meta, send, alert, sleep };
}

const fail500: SendResult = { ok: false, status: 500, error: 'telegram http 500' };

afterEach(() => vi.restoreAllMocks());

describe('relayDigest', () => {
  it('T1 happy path', async () => {
    const { deps, meta, send, sleep } = make();
    const r = await relayDigest(deps, mail());
    expect(r).toEqual({ status: 200, body: { ok: true, sent: 3, total: 3 } });
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[0][0]).toContain('SECRET-A');
    expect(send.mock.calls[2][0]).toBe('SECRET-C');
    expect(sleep.mock.calls).toEqual([[1000], [1000]]);
    expect(meta.get('paper:sent')).toEqual(['m1']);
    expect(meta.has('paper:progress:m1')).toBe(false);
    expect(meta.get('paper:lastDate')).toBe(D);
    expect(meta.get('integration:paper')).toMatchObject({ detail: `${D} · 메시지 3개` });
  });

  it('T2 replay is a no-op', async () => {
    const { deps, send } = make();
    await relayDigest(deps, mail());
    send.mockClear();
    const r = await relayDigest(deps, mail());
    expect(r.body).toMatchObject({ ok: true, already: true });
    expect(send).not.toHaveBeenCalled();
  });

  it('T3 partial failure resumes at the failed message', async () => {
    const { deps, meta, send, alert } = make({}, [{ ok: true }, { ok: true }, fail500]);
    const r = await relayDigest(deps, mail());
    expect(r.status).toBe(502);
    expect(meta.get('paper:progress:m1')).toEqual({ sent: 2, total: 3, failures: 1 });
    expect(alert).not.toHaveBeenCalled();
    send.mockClear();
    const r2 = await relayDigest(deps, mail());
    expect(send.mock.calls[0][0]).toBe('SECRET-C');
    expect(r2).toEqual({ status: 200, body: { ok: true, sent: 1, total: 3 } });
  });

  it('T4 second retryable failure alerts once per day', async () => {
    const { deps, alert } = make({}, [fail500, fail500, fail500]);
    await relayDigest(deps, mail());
    expect(alert).not.toHaveBeenCalled();
    await relayDigest(deps, mail());
    expect(alert).toHaveBeenCalledTimes(1);
    await relayDigest(deps, mail());
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('T5 non-retryable failure alerts at once', async () => {
    const { deps, alert } = make({}, [{ ok: false, status: 403, error: 'telegram http 403' }]);
    await relayDigest(deps, mail());
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toContain('telegram http 403');
  });

  it('T6 not configured: 503, one alert', async () => {
    const { deps, send, alert } = make({ configured: false });
    expect((await relayDigest(deps, mail())).status).toBe(503);
    expect(send).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toContain('미설정');
    await relayDigest(deps, mail());
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('T7 time budget returns 202 and resumes', async () => {
    let clock = 0;
    const body = Array.from({ length: 5 }, (_, i) => `P${i}`).join('\n=====\n');
    const { deps, send, meta } = make({ now: () => clock });
    send.mockImplementation(async () => {
      clock += 15_000;
      return { ok: true };
    });
    const r = await relayDigest(deps, mail({ body }));
    expect(r).toEqual({ status: 202, body: { ok: false, partial: true, sent: 3, total: 5 } });
    expect(meta.get('paper:progress:m1')).toMatchObject({ sent: 3 });
    send.mockClear();
    const r2 = await relayDigest(deps, mail({ body }));
    expect(send.mock.calls[0][0]).toBe('P3');
    expect(r2.status).toBe(200);
  });

  it('T8 a failed alert releases its claim', async () => {
    const { deps, alert } = make({}, [
      { ok: false, status: 403, error: 'telegram http 403' },
      { ok: false, status: 403, error: 'telegram http 403' },
    ]);
    alert.mockResolvedValueOnce({ ok: false, error: 'network error' });
    await relayDigest(deps, mail());
    await relayDigest(deps, mail());
    expect(alert).toHaveBeenCalledTimes(2);
  });

  it('T10 changed split never resends delivered indexes', async () => {
    const { deps, meta, send } = make();
    meta.set('paper:progress:m1', { sent: 2, total: 9, failures: 0 });
    await relayDigest(deps, mail());
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe('SECRET-C');
    meta.set('paper:progress:m2', { sent: 7, total: 9, failures: 0 });
    send.mockClear();
    const r = await relayDigest(deps, mail({ messageId: 'm2' }));
    expect(send).not.toHaveBeenCalled();
    expect(r.status).toBe(200);
  });

  it('T11 nothing logged, no body text in meta', async () => {
    const spies = (['log', 'error', 'warn'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const { deps, meta } = make({}, [{ ok: true }, fail500]);
    await relayDigest(deps, mail());
    await relayDigest(deps, mail());
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    expect(JSON.stringify([...meta.entries()])).not.toContain('SECRET');
  });
});

describe('reportMissing', () => {
  it('T9 one alert per day, none when today already arrived', async () => {
    const { deps, alert, meta } = make();
    expect((await reportMissing(deps, D)).body).toEqual({ ok: true, alerted: true });
    expect(alert.mock.calls[0][0]).toContain('📭');
    expect((await reportMissing(deps, D)).status).toBe(200);
    expect(alert).toHaveBeenCalledTimes(1);

    const b = make();
    b.meta.set('paper:lastDate', D);
    expect((await reportMissing(b.deps, D)).body).toEqual({ ok: true, alerted: false });
    expect(b.alert).not.toHaveBeenCalled();
    void meta;
  });

  it('a failed alert answers 502 and can retry', async () => {
    const { deps, alert } = make();
    alert.mockResolvedValueOnce({ ok: false, error: 'network error' });
    expect((await reportMissing(deps, D)).status).toBe(502);
    expect((await reportMissing(deps, D)).body).toEqual({ ok: true, alerted: true });
  });
});
