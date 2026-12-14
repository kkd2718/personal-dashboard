import { beforeEach, describe, expect, it, vi } from 'vitest';

const setMeta = vi.fn(async () => {});
vi.mock('@/lib/repo', () => ({ getRepo: () => ({ setMeta }) }));
const load = vi.fn();
vi.mock('@/lib/drive-summary-data', () => ({ loadSummaryInput: (...a: unknown[]) => load(...a) }));
const render = vi.fn();
vi.mock('@/lib/logic/drive-summary', () => ({ renderDriveSummary: (...a: unknown[]) => render(...a) }));

const req = (token: string | null) =>
  new Request('http://localhost/api/google/summary', { headers: token ? { authorization: `Bearer ${token}` } : {} });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GOOGLE_SYNC_TOKEN = 'tok';
  load.mockResolvedValue({});
  render.mockReturnValue('요약');
});

describe('GET /api/google/summary', () => {
  it('503 without a server token, 401 with a wrong one', async () => {
    const { GET } = await import('./route');
    expect((await GET(req('tok'))).status).toBe(200);
    expect((await GET(req('bad'))).status).toBe(401);
    expect((await GET(req(null))).status).toBe(401);
    delete process.env.GOOGLE_SYNC_TOKEN;
    expect((await GET(req('tok'))).status).toBe(503);
  });

  it('returns the text with no-store', async () => {
    const { GET } = await import('./route');
    const res = await GET(req('tok'));
    expect(await res.json()).toEqual({ ok: true, text: '요약' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(setMeta).toHaveBeenCalledTimes(1);
  });

  it('a render failure is a 500 with no content', async () => {
    const { GET } = await import('./route');
    render.mockImplementation(() => {
      throw new Error('secret detail');
    });
    const res = await GET(req('tok'));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret');
  });
});
