import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const meta = new Map<string, unknown>();
const fakeRepo = {
  getMeta: vi.fn(async (k: string) => (meta.has(k) ? meta.get(k) : null)),
  setMeta: vi.fn(async (k: string, v: unknown) => void meta.set(k, v)),
};
vi.mock('@/lib/repo', () => ({ getRepo: () => fakeRepo }));
const create = vi.fn(async (..._a: unknown[]) => ({}));
vi.mock('@/lib/create-note', () => ({ createNoteFromText: (...a: unknown[]) => create(...a) }));

const TOKEN = 'tok';
const memo = (id: string, o: Record<string, unknown> = {}) => ({
  messageId: id, threadId: 't1', from: 'me@x.com', subject: '[CC] SECRET-SUBJECT', body: 'SECRET-BODY', sentAt: '2026-12-14T00:00:00Z', ...o,
});
const post = (body: unknown, token: string | null = TOKEN, raw?: string) =>
  new Request('http://localhost/api/google/memo', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: raw ?? JSON.stringify(body),
  });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());

beforeEach(() => {
  vi.clearAllMocks();
  create.mockImplementation(async () => ({}));
  meta.clear();
  vi.stubEnv('GOOGLE_SYNC_TOKEN', TOKEN);
  vi.stubEnv('OWNER_EMAILS', 'me@x.com');
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/google/memo', () => {
  it('R1 503 without a token, 401 with a wrong one; R2 503 without OWNER_EMAILS', async () => {
    const { POST } = await import('./route');
    vi.stubEnv('GOOGLE_SYNC_TOKEN', '');
    expect((await POST(post({ account: 'a', memos: [] }))).status).toBe(503);
    vi.stubEnv('GOOGLE_SYNC_TOKEN', TOKEN);
    expect((await POST(post({ account: 'a', memos: [] }, 'bad'))).status).toBe(401);
    vi.stubEnv('OWNER_EMAILS', '');
    expect((await POST(post({ account: 'a', memos: [memo('m1')] }))).status).toBe(503);
    expect(create).not.toHaveBeenCalled();
  });

  it('R3 strict schema, body cap, payload cap', async () => {
    const { POST } = await import('./route');
    expect((await POST(post({ account: 'a', memos: [memo('m1', { attachments: ['x'] })] }))).status).toBe(400);
    expect((await POST(post({ account: 'a', memos: [memo('m1', { body: 'x'.repeat(4001) })] }))).status).toBe(400);
    expect((await POST(post(null, TOKEN, 'x'.repeat(512 * 1024 + 1)))).status).toBe(413);
  });

  it('R4 happy path, R8 nothing logged', async () => {
    const { POST } = await import('./route');
    const spies = (['log', 'error', 'warn'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const res = await POST(post({ account: 'a', memos: [memo('m1'), memo('m2')] }));
    expect(await res.json()).toEqual({ ok: true, created: 2, accepted: ['m1', 'm2'], rejected: [] });
    expect(create).toHaveBeenCalledTimes(2);
    const [text, date, source, ext] = create.mock.calls[0] as [string, unknown, string, string];
    expect([date, source, ext]).toEqual([null, 'gmail', 'gmail:memo:m1']);
    expect(text.endsWith('#duet')).toBe(true);
    expect(meta.get('mail:memo:seen')).toEqual(['m1', 'm2']);
    expect(meta.get(`mail:memo:count:${today()}`)).toBe(2);
    expect(meta.get('integration:memo')).toMatchObject({ detail: '메모 2건' });
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    spies.forEach((s) => s.mockRestore());
  });

  it('R5 replay creates nothing and reports both accepted', async () => {
    const { POST } = await import('./route');
    await POST(post({ account: 'a', memos: [memo('m1'), memo('m2')] }));
    create.mockClear();
    const res = await POST(post({ account: 'a', memos: [memo('m1'), memo('m2')] }));
    expect(await res.json()).toMatchObject({ created: 0, accepted: ['m1', 'm2'] });
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects a foreign sender and a non-[CC] subject without creating', async () => {
    const { POST } = await import('./route');
    const res = await POST(post({ account: 'a', memos: [memo('m1', { from: 'me@x.com.evil.org' }), memo('m2', { subject: 'hi' })] }));
    expect(await res.json()).toEqual({
      ok: true, created: 0, accepted: [],
      rejected: [{ messageId: 'm1', reason: 'not-owner' }, { messageId: 'm2', reason: 'not-memo-subject' }],
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('R6 daily cap: 429, nothing created or written', async () => {
    const { POST } = await import('./route');
    meta.set(`mail:memo:count:${today()}`, 49);
    fakeRepo.setMeta.mockClear();
    const res = await POST(post({ account: 'a', memos: [memo('m1'), memo('m2')] }));
    expect(res.status).toBe(429);
    expect(create).not.toHaveBeenCalled();
    expect(fakeRepo.setMeta).not.toHaveBeenCalled();
  });

  it('R7 a failing create answers 500 and only the first id is marked seen', async () => {
    const { POST } = await import('./route');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    create.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('SECRET-BODY boom'));
    const res = await POST(post({ account: 'a', memos: [memo('m1'), memo('m2')] }));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('SECRET');
    expect(meta.get('mail:memo:seen')).toEqual(['m1']);
    expect(meta.get(`mail:memo:count:${today()}`)).toBe(1);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
