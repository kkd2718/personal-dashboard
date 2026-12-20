// Spec: docs/plans/paper-digest.md
// Separate paper-only bot. Never reads TELEGRAM_CHAT_ID; client.ts's sendMessage never reads PAPER_*.
if (typeof window !== 'undefined') throw new Error('lib/telegram/paper-bot.ts is server-only');

import { botApiCall, type SendResult } from '@/lib/telegram/client';

/** Null when PAPER_BOT_TOKEN/PAPER_CHAT_ID is unset, or the token equals the Command Center bot's (never share it). */
export function paperBotConfig(): { token: string; chatId: string } | null {
  const token = process.env.PAPER_BOT_TOKEN;
  const chatId = process.env.PAPER_CHAT_ID;
  if (!token || !chatId) return null;
  if (token === process.env.TELEGRAM_BOT_TOKEN) return null;
  return { token, chatId };
}

/** One plain-text message (no parse_mode: nothing to escape). Caller passes text <= 4096. */
export async function sendPaperMessage(text: string): Promise<SendResult> {
  const config = paperBotConfig();
  if (!config) return { ok: false, error: 'not configured' };
  return botApiCall(config.token, 'sendMessage', {
    chat_id: config.chatId,
    text,
    disable_web_page_preview: true,
  });
}
