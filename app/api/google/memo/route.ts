// Spec: docs/plans/duet-memo.md
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { checkBearer } from '@/lib/auth/bearer';
import { createNoteFromText } from '@/lib/create-note';
import { todayKST } from '@/lib/logic/dates';
import { MEMO_DAILY_CAP, MEMO_SEEN_KEY, memoCountKey, planMemos } from '@/lib/logic/duet-memo';
import { rememberSeen } from '@/lib/logic/mail-triage';
import { parseOwnerEmails } from '@/lib/logic/waiting';
import { getRepo } from '@/lib/repo';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 512 * 1024;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);

// `.strict()`: an unexpected key (e.g. `attachments`) is a 400, never silently accepted.
const memoSchema = z
  .object({
    messageId: id,
    threadId: id,
    from: z.string().max(300),
    subject: z.string().max(300),
    body: z.string().max(4000),
    sentAt: z.string().min(1).max(40),
  })
  .strict();

const bodySchema = z
  .object({
    account: z
      .string()
      .min(1)
      .max(40)
      .regex(/^[A-Za-z0-9._@-]+$/),
    memos: z.array(memoSchema).max(20),
  })
  .strict();

/** Duet hand-off from the main account's `triage` run: self-sent `[CC]` mails become inbox memos. The
 * script already checked the SENT/DRAFT label; this re-checks owner address and subject, fails closed
 * without OWNER_EMAILS, and never logs or echoes mail content. */
export async function POST(request: Request) {
  const auth = checkBearer(request, process.env.GOOGLE_SYNC_TOKEN);
  if (auth === 'missing-config') {
    return NextResponse.json({ ok: false, error: 'GOOGLE_SYNC_TOKEN not configured' }, { status: 503 });
  }
  if (auth === 'unauthorized') {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  const raw = await request.text();
  if (Buffer.byteLength(raw, 'utf-8') > MAX_BYTES) {
    return NextResponse.json({ ok: false, error: 'payload too large' }, { status: 413 });
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid JSON body' }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return NextResponse.json({ ok: false, error: 'invalid body' }, { status: 400 });

  const owners = parseOwnerEmails(process.env.OWNER_EMAILS);
  if (owners.length === 0) return NextResponse.json({ ok: false, error: 'OWNER_EMAILS not configured' }, { status: 503 });

  const repo = getRepo();
  const today = todayKST();
  const seen = (await repo.getMeta<string[]>(MEMO_SEEN_KEY)) ?? [];
  const plan = planMemos(parsed.data.memos, seen, owners);
  const count = (await repo.getMeta<number>(memoCountKey(today))) ?? 0;
  if (count + plan.create.length > MEMO_DAILY_CAP) {
    return NextResponse.json({ ok: false, error: 'daily cap' }, { status: 429 });
  }

  const created: string[] = [];
  let failed = false;
  for (const { mail, text } of plan.create) {
    try {
      await createNoteFromText(text, null, 'gmail', `gmail:memo:${mail.messageId}`);
      created.push(mail.messageId);
    } catch {
      failed = true;
      break;
    }
  }

  const settled = plan.skipped.filter((s) => s.reason === 'duplicate' || s.reason === 'empty').map((s) => s.messageId);
  const freshSeen = (await repo.getMeta<string[]>(MEMO_SEEN_KEY)) ?? [];
  if (created.length + settled.length > 0) await repo.setMeta(MEMO_SEEN_KEY, rememberSeen(freshSeen, [...created, ...settled]));
  if (created.length > 0) {
    await repo.setMeta(memoCountKey(today), count + created.length);
    await repo.setMeta('integration:memo', { at: new Date().toISOString(), detail: `메모 ${created.length}건` });
  }
  if (failed) return NextResponse.json({ ok: false, error: 'create failed' }, { status: 500 });

  return NextResponse.json({
    ok: true,
    created: created.length,
    accepted: [...created, ...settled],
    rejected: plan.skipped.filter((s) => s.reason === 'not-owner' || s.reason === 'not-memo-subject'),
  });
}
