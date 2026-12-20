// Spec: docs/plans/paper-digest.md
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { checkBearer } from '@/lib/auth/bearer';
import { addDaysStr, todayKST } from '@/lib/logic/dates';
import { isOwnerAddress } from '@/lib/logic/duet-memo';
import { PAPER_BODY_MAX, paperSubjectDate } from '@/lib/logic/paper-digest';
import { parseOwnerEmails } from '@/lib/logic/waiting';
import { getRepo } from '@/lib/repo';
import { sendMessage } from '@/lib/telegram/client';
import { paperBotConfig, sendPaperMessage } from '@/lib/telegram/paper-bot';
import { reportMissing, reportRejected, relayDigest, type PaperRelayDeps } from '@/lib/telegram/paper-relay';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_BYTES = 256 * 1024;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const account = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[A-Za-z0-9._@-]+$/);

const sendSchema = z
  .object({
    account,
    messageId: id,
    threadId: id,
    from: z.string().max(300),
    subject: z.string().max(300),
    date,
    body: z.string().max(PAPER_BODY_MAX),
    truncated: z.boolean(),
  })
  .strict();
const missingSchema = z.object({ account, missing: date }).strict();

const bad = (error: string, status = 400) => NextResponse.json({ ok: false, error }, { status });

/** Main account's `triage` run posts a self-sent `[Paper Digest]` mail (relayed in full to the paper bot, never
 * stored) or `{missing}` (one CC-bot alert per day). Re-checks owner and subject; never logs or echoes input. */
export async function POST(request: Request) {
  const auth = checkBearer(request, process.env.GOOGLE_SYNC_TOKEN);
  if (auth === 'missing-config') return bad('GOOGLE_SYNC_TOKEN not configured', 503);
  if (auth === 'unauthorized') return bad('unauthorized', 401);

  const raw = await request.text();
  if (Buffer.byteLength(raw, 'utf-8') > MAX_BYTES) return bad('payload too large', 413);
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return bad('invalid JSON body');
  }
  const missing = missingSchema.safeParse(json);
  const send = missing.success ? null : sendSchema.safeParse(json);
  if (!missing.success && !send?.success) return bad('invalid body');

  const today = todayKST();
  const target = missing.success ? missing.data.missing : send!.data!.date;
  const deps: PaperRelayDeps = {
    repo: getRepo(),
    send: sendPaperMessage,
    alert: (t) => sendMessage(t),
    configured: paperBotConfig() !== null,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: Date.now,
    today,
  };

  const owners = parseOwnerEmails(process.env.OWNER_EMAILS);
  if (owners.length === 0) {
    await reportRejected(deps, today);
    return bad('OWNER_EMAILS not configured', 503);
  }
  if (missing.success ? target !== today : target < addDaysStr(today, -14) || target > today) return bad('date out of range');

  if (missing.success) {
    const result = await reportMissing(deps, target);
    return NextResponse.json(result.body, { status: result.status });
  }
  const d = send!.data!;
  if (!isOwnerAddress(d.from, owners) || paperSubjectDate(d.subject) !== d.date) {
    await reportRejected(deps, d.date);
    return bad('not a paper digest');
  }
  const result = await relayDigest(deps, { messageId: d.messageId, date: d.date, body: d.body, truncated: d.truncated });
  return NextResponse.json(result.body, { status: result.status });
}
