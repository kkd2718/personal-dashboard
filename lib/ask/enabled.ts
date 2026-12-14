/** Telegram /ask is off unless `ASK_ENABLED=1`; the Claude-backed mail/macro/title features are separate. */
export function askEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.ASK_ENABLED === '1';
}

export const ASK_OFF_NOTICE = '/ask 는 꺼졌어요. 질문은 Duet에게 해 주세요.';
