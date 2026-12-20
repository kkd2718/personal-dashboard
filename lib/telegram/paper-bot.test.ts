import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paperBotConfig, sendPaperMessage } from './paper-bot';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ result: { message_id: 1 } }) });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('TELEGRAM_BOT_TOKEN', 'cc-token');
  vi.stubEnv('TELEGRAM_CHAT_ID', 'cc-chat');
  vi.stubEnv('PAPER_BOT_TOKEN', '');
  vi.stubEnv('PAPER_CHAT_ID', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('paper bot', () => {
  it('B1 unset PAPER_* never falls back to TELEGRAM_*', async () => {
    expect(paperBotConfig()).toBeNull();
    expect(await sendPaperMessage('hi')).toEqual({ ok: false, error: 'not configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('B2 the CC bot token is refused', async () => {
    vi.stubEnv('PAPER_BOT_TOKEN', 'cc-token');
    vi.stubEnv('PAPER_CHAT_ID', 'p-chat');
    expect(paperBotConfig()).toBeNull();
    expect((await sendPaperMessage('hi')).error).toBe('not configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('B3 plain text through the paper token and chat', async () => {
    vi.stubEnv('PAPER_BOT_TOKEN', 'paper-token');
    vi.stubEnv('PAPER_CHAT_ID', 'p-chat');
    expect((await sendPaperMessage('a<b')).ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(url).toContain('botpaper-token/sendMessage');
    const body = JSON.parse(init.body);
    expect(body.chat_id).toBe('p-chat');
    expect(body.text).toBe('a<b');
    expect('parse_mode' in body).toBe(false);
    expect(body.disable_web_page_preview).toBe(true);
  });

  it('B4 dev guard covers the paper bot', async () => {
    vi.stubEnv('PAPER_BOT_TOKEN', 'paper-token');
    vi.stubEnv('PAPER_CHAT_ID', 'p-chat');
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('TELEGRAM_DEV_SEND', '');
    const r = await sendPaperMessage('hi');
    expect(r.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
