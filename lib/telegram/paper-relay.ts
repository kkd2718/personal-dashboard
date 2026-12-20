// Spec: docs/plans/paper-digest.md
// Send loop with injected deps (pattern: evening.ts). Meta values hold ids/counts only, never body text.
if (typeof window !== 'undefined') throw new Error('lib/telegram/paper-relay.ts is server-only');

import {
  PAPER_LAST_DATE_KEY,
  PAPER_SENT_KEY,
  paperAlertKey,
  paperAlertText,
  paperProgressKey,
  splitPaperDigest,
  type PaperProgress,
} from '@/lib/logic/paper-digest';
import { isRetryableSendFailure, rememberSeen } from '@/lib/logic/mail-triage';
import type { SendResult } from '@/lib/telegram/client';

export interface PaperRelayDeps {
  repo: {
    getMeta<T>(k: string): Promise<T | null>;
    setMeta(k: string, v: unknown): Promise<void>;
    claimMeta(k: string, v: unknown): Promise<boolean>;
    deleteMeta(k: string): Promise<void>;
  };
  send: (text: string) => Promise<SendResult>; // paper bot
  alert: (text: string) => Promise<SendResult>; // Command Center bot
  configured: boolean;
  sleep: (ms: number) => Promise<void>;
  now: () => number; // epoch ms
  today: string; // todayKST()
}

export const SEND_GAP_MS = 1000; // Telegram allows ~1 msg/s per chat
export const TIME_BUDGET_MS = 40_000; // UrlFetchApp gives up near 60 s
const SENT_CAP = 200;

export type RelayResult = { status: 200 | 202 | 502 | 503; body: Record<string, unknown> };

/** One alert per (date, kind): the claim is released when the alert itself fails so a later run can retry it. */
async function alertOnce(deps: PaperRelayDeps, date: string, kind: 'missing' | 'failed', text: string): Promise<boolean> {
  const key = paperAlertKey(date, kind);
  if (!(await deps.repo.claimMeta(key, new Date(deps.now()).toISOString()))) return false;
  const r = await deps.alert(text);
  if (!r.ok) await deps.repo.deleteMeta(key);
  return r.ok;
}

export async function relayDigest(
  deps: PaperRelayDeps,
  mail: { messageId: string; date: string; body: string; truncated: boolean }
): Promise<RelayResult> {
  const { repo } = deps;
  const { messageId, date } = mail;
  const sentIds = (await repo.getMeta<string[]>(PAPER_SENT_KEY)) ?? [];
  if (sentIds.includes(messageId)) return { status: 200, body: { ok: true, sent: 0, total: 0, already: true } };

  if (!deps.configured) {
    await alertOnce(deps, deps.today, 'failed', paperAlertText('not-configured', date));
    return { status: 503, body: { ok: false, error: 'paper bot not configured' } };
  }

  const msgs = splitPaperDigest(mail.body, date, { truncated: mail.truncated });
  const total = msgs.length;
  const progressKey = paperProgressKey(messageId);
  const p = (await repo.getMeta<PaperProgress>(progressKey)) ?? { sent: 0, total, failures: 0 };
  // Resume by index even if the split changed: re-sending an already delivered piece is worse than a shifted tail.
  const start = Math.min(p.sent, total);
  p.total = total;

  const t0 = deps.now();
  for (let i = start; i < total; i++) {
    if (i > start) await deps.sleep(SEND_GAP_MS);
    if (deps.now() - t0 > TIME_BUDGET_MS) {
      await repo.setMeta(progressKey, p);
      return { status: 202, body: { ok: false, partial: true, sent: i, total } };
    }
    const r = await deps.send(msgs[i]);
    if (r.ok) {
      p.sent = i + 1;
      await repo.setMeta(progressKey, p);
      continue;
    }
    p.failures++;
    await repo.setMeta(progressKey, p);
    if (!isRetryableSendFailure(r) || p.failures >= 2) {
      await alertOnce(deps, deps.today, 'failed', paperAlertText('failed', date, `${i}/${total} · ${r.error ?? 'error'}`));
    }
    return { status: 502, body: { ok: false, error: 'send failed', sent: i, total } };
  }

  const fresh = (await repo.getMeta<string[]>(PAPER_SENT_KEY)) ?? [];
  await repo.setMeta(PAPER_SENT_KEY, rememberSeen(fresh, [messageId], SENT_CAP));
  const last = await repo.getMeta<string>(PAPER_LAST_DATE_KEY);
  if (!last || date > last) await repo.setMeta(PAPER_LAST_DATE_KEY, date);
  await repo.deleteMeta(progressKey);
  await repo.setMeta('integration:paper', { at: new Date(deps.now()).toISOString(), detail: `${date} · 메시지 ${total}개` });
  return { status: 200, body: { ok: true, sent: total - start, total } };
}

/** A post that failed server-side verification (owner/subject/OWNER_EMAILS): one "failed" alert per day, no content. */
export async function reportRejected(deps: PaperRelayDeps, date: string): Promise<boolean> {
  return alertOnce(deps, deps.today, 'failed', paperAlertText('failed', date, '메일 검증 실패 (OWNER_EMAILS·제목 확인)'));
}

export async function reportMissing(deps: PaperRelayDeps, date: string): Promise<RelayResult> {
  const last = await deps.repo.getMeta<string>(PAPER_LAST_DATE_KEY);
  if (last && last >= date) return { status: 200, body: { ok: true, alerted: false } };
  const sentOk = await alertOnce(deps, date, 'missing', paperAlertText('missing', date));
  // alertOnce is false both for "already alerted" and "alert failed"; only the latter leaves the claim unset.
  if (!sentOk && !(await deps.repo.getMeta(paperAlertKey(date, 'missing')))) {
    return { status: 502, body: { ok: false, error: 'alert failed' } };
  }
  return { status: 200, body: { ok: true, alerted: sentOk } };
}
