import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDaysStr, todayKST } from '@/lib/logic/dates';

const meta = new Map<string, unknown>();
const fakeRepo = {
  getMeta: vi.fn(async (k: string) => (meta.has(k) ? meta.get(k) : null)),
  setMeta: vi.fn(async (k: string, v: unknown) => void meta.set(k, v)),
  claimMeta: vi.fn(async (k: string, v: unknown) => (meta.has(k) ? false : (meta.set(k, v), true))),
  deleteMeta: vi.fn(async (k: string) => void meta.delete(k)),
};
vi.mock('@/lib/repo', () => ({ getRepo: () => fakeRepo }));
const sendPaper = vi.fn(async (_t: string) => ({ ok: true }));
vi.mock('@/lib/telegram/paper-bot', () => ({
  paperBotConfig: () => ({ token: 't', chatId: 'c' }),
  sendPaperMessage: (t: string) => sendPaper(t),
}));
const ccSend = vi.fn(async (_t: string) => ({ ok: true }));
vi.mock('@/lib/telegram/client', () => ({ sendMessage: (t: string) => ccSend(t) }));

const TOKEN = 'tok';
const D = todayKST();
const digest = (o: Record<string, unknown> = {}) => ({
  account: 'main', messageId: 'm1', threadId: 't1', from: 'me@x.com', subject: `[Paper Digest] ${D}`, date: D, body: 'A\n=====\nB', truncated: false, ...o,
});
const post = (body: unknown, token: string | null = TOKEN, raw?: string) =>
  new Request('http://localhost/api/google/paper-digest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: raw ?? JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  meta.clear();
  vi.stubEnv('GOOGLE_SYNC_TOKEN', TOKEN);
  vi.stubEnv('OWNER_EMAILS', 'me@x.com');
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/google/paper-digest', () => {
  it('R1 auth and OWNER_EMAILS gates', async () => {
    const { POST } = await import('./route');
    vi.stubEnv('GOOGLE_SYNC_TOKEN', '');
    expect((await POST(post(digest()))).status).toBe(503);
    vi.stubEnv('GOOGLE_SYNC_TOKEN', TOKEN);
    expect((await POST(post(digest(), 'bad'))).status).toBe(401);
    vi.stubEnv('OWNER_EMAILS', '');
    expect((await POST(post(digest()))).status).toBe(503);
    expect(sendPaper).not.toHaveBeenCalled();
  });

  it('R2 invalid input is a 400/413 and sends nothing', async () => {
    const { POST } = await import('./route');
    const cases = [
      digest({ extra: 1 }),
      digest({ from: 'me@x.com.evil.org' }),
      digest({ subject: `Re: [Paper Digest] ${D}` }),
      digest({ subject: `[Paper Digest] ${addDaysStr(D, -1)}` }),
      digest({ date: addDaysStr(D, -15), subject: `[Paper Digest] ${addDaysStr(D, -15)}` }),
      digest({ body: 'x'.repeat(60_001) }),
      { account: 'main', missing: addDaysStr(D, -1) },
    ];
    for (const c of cases) expect((await POST(post(c))).status).toBe(400);
    expect((await POST(post(null, TOKEN, 'x'.repeat(256 * 1024 + 1)))).status).toBe(413);
    expect(sendPaper).not.toHaveBeenCalled();
  });

  it('R6 a mismatched owner is a 400 with exactly one CC alert per day', async () => {
    const { POST } = await import('./route');
    const badMail = digest({ from: 'other@x.com' });
    expect((await POST(post(badMail))).status).toBe(400);
    expect(ccSend).toHaveBeenCalledTimes(1);
    expect(ccSend.mock.calls[0][0]).toContain('메일 검증 실패');
    expect((await POST(post(badMail))).status).toBe(400);
    expect(ccSend).toHaveBeenCalledTimes(1);
    expect(sendPaper).not.toHaveBeenCalled();
  });

  it('R3 happy send goes to the paper bot only', async () => {
    const { POST } = await import('./route');
    const res = await POST(post(digest()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, sent: 2, total: 2 });
    expect(sendPaper).toHaveBeenCalledTimes(2);
    expect(ccSend).not.toHaveBeenCalled();
  });

  it('R4 missing alerts once', async () => {
    const { POST } = await import('./route');
    expect((await POST(post({ account: 'main', missing: D }))).status).toBe(200);
    expect(ccSend).toHaveBeenCalledTimes(1);
    expect((await POST(post({ account: 'main', missing: D }))).status).toBe(200);
    expect(ccSend).toHaveBeenCalledTimes(1);
  });

  it('R5 route is public in the proxy', () => {
    expect(readFileSync('proxy.ts', 'utf-8')).toContain("'/api/google/paper-digest'");
  });
});
