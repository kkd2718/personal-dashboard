// Spec: docs/plans/duet-memo.md
// Duet hand-off: owner-authored `[CC]` self-mail -> inbox memo text. Pure. Authorization is exact
// address equality (never substring) and the script's message-level SENT/DRAFT label check.
import { ATTACHMENT_NAME_RE, senderAddress } from '@/lib/logic/mail-triage';

export const MEMO_SUBJECT_RE = /^\s*\[CC\]\s*/i;
export const MEMO_SEEN_KEY = 'mail:memo:seen';
export const memoCountKey = (date: string) => `mail:memo:count:${date}`;
export const MEMO_DAILY_CAP = 50;
export const MEMO_BODY_MAX = 2000;
export const MEMO_PROVENANCE_TAG = 'duet';

export interface MemoMail {
  messageId: string;
  threadId: string;
  from: string;
  subject: string;
  body: string;
  sentAt: string;
}
export type MemoSkip = 'not-owner' | 'not-memo-subject' | 'duplicate' | 'empty';

export function isMemoSubject(subject: string): boolean {
  return MEMO_SUBJECT_RE.test(subject);
}

/** Exact match on the bare address: `me@x.com.evil.org` and `evil-me@x.com` are not `me@x.com`. */
export function isOwnerAddress(from: string, owners: string[]): boolean {
  const addr = senderAddress(from);
  return owners.some((o) => o.trim().toLowerCase() === addr);
}

const FORWARD_RE = /^\s*-{2,}\s*(Forwarded message|Original Message|전달된 메일|원본 메일)\s*-{2,}\s*$/i;
const KO_WROTE_RE = /님이 작성:\s*$/;
const EN_WROTE_RE = /wrote:\s*$/i;
const SIGNATURE_RE = /^--\s?$/;
const FOOTERS = new Set(['sent from my iphone', 'iphone에서 보냄', 'sent from gmail mobile', 'android용 gmail에서 보냄']);

/** Cuts quoted/forwarded/signature parts and footers, strips attachment names per line, caps the length. */
export function cleanMemoBody(raw: string): string {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  // `wrote:` / `작성:` alone is ordinary text ("응답서 작성:"): it only counts as a quote header in the mail-client shapes.
  const isQuoteHeader = (i: number) =>
    KO_WROTE_RE.test(lines[i]) ||
    (EN_WROTE_RE.test(lines[i]) && (/^\s*On /i.test(lines[i]) || (i > 0 && /^\s*On /i.test(lines[i - 1])) || /[@<]/.test(lines[i])));
  let cut = lines.findIndex((l, i) => FORWARD_RE.test(l) || isQuoteHeader(i) || SIGNATURE_RE.test(l));
  if (cut > 0 && isQuoteHeader(cut) && (/^\s*On /i.test(lines[cut - 1]) || lines[cut - 1].includes('년'))) cut -= 1;
  const kept = (cut >= 0 ? lines.slice(0, cut) : lines)
    .filter((l) => !l.trimStart().startsWith('>') && !FOOTERS.has(l.trim().toLowerCase()))
    .map((l) => l.replace(ATTACHMENT_NAME_RE, '').trim().replace(/[ \t]+/g, ' '));
  const text = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return text.length > MEMO_BODY_MAX ? `${text.slice(0, MEMO_BODY_MAX - 1)}…` : text;
}

/** Subject (minus `[CC]`) + cleaned body + the provenance tag; null when nothing is left. */
export function memoText(mail: Pick<MemoMail, 'subject' | 'body'>): string | null {
  const title = mail.subject.replace(MEMO_SUBJECT_RE, '').replace(ATTACHMENT_NAME_RE, '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const cleaned = cleanMemoBody(mail.body);
  const parts = [title, cleaned].filter(Boolean);
  if (title && cleaned.split('\n')[0] === title) parts.shift();
  if (parts.length === 0) return null;
  const text = parts.join('\n');
  return /#duet(?![\p{L}\p{N}_-])/iu.test(text) ? text : `${text}\n#${MEMO_PROVENANCE_TAG}`;
}

export function planMemos(
  mails: MemoMail[],
  seen: string[],
  owners: string[]
): { create: Array<{ mail: MemoMail; text: string }>; skipped: Array<{ messageId: string; reason: MemoSkip }> } {
  const known = new Set(seen);
  const create: Array<{ mail: MemoMail; text: string }> = [];
  const skipped: Array<{ messageId: string; reason: MemoSkip }> = [];
  for (const mail of mails) {
    const skip = (reason: MemoSkip) => skipped.push({ messageId: mail.messageId, reason });
    if (!isOwnerAddress(mail.from, owners)) skip('not-owner');
    else if (!isMemoSubject(mail.subject)) skip('not-memo-subject');
    else if (known.has(mail.messageId)) skip('duplicate');
    else {
      const text = memoText(mail);
      if (text === null) skip('empty');
      else {
        known.add(mail.messageId);
        create.push({ mail, text });
      }
    }
  }
  return { create, skipped };
}
