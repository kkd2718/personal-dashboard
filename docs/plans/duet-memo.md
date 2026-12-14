# Duet -> dashboard memo collection — plan

Goal: the Duet assistant (Gmail access) hands items to the dashboard by mailing the owner's own account with a
subject starting `[CC]`. The main account's Apps Script picks those mails up every 5 minutes, verifies they were
really sent BY this account, and posts them to a new bearer route that turns each into an inbox memo through the
same capture path as Telegram / `/api/capture` (`@프로젝트 #태그`). Mail is never deleted; processed threads get a label.

## 0. Verified facts / ambiguities

Verified:
- `createNoteFromText(text, date, source, externalId)` (`lib/create-note.ts:8`) = shared capture path; `captureNoteInput`
  parses `@mention`/`#tag`/kind (`lib/logic/capture.ts:102`).
- `Repo.createNote` is idempotent on `externalId` (local `lib/repo/local.ts:137-139`, supabase `lib/repo/supabase.ts:101-108`;
  DB `notes.external_id text unique`, `supabase/migrations/0004_phase3.sql:41`).
- `Note.source` already includes `'gmail'` (`lib/types.ts:177`, `app/actions/notes.ts:22`); DB `source text not null`, no CHECK.
- Dedupe helpers: `unseen`, `rememberSeen(seen, ids, cap=1000)`, `senderAddress` (`lib/logic/mail-triage.ts:52,79,91`).
- `parseOwnerEmails(OWNER_EMAILS)` (`lib/logic/waiting.ts:178`); `.env.example:66-68` documents `OWNER_EMAILS`.
- `triage()` (`Code.gs` ~L212) runs every 5 min under `LockService` and already skips mail from `me` (`from.indexOf(me)`),
  so Duet's self-mail never becomes a triage alert. It returns early when there's nothing to send.
- Code.gs uses `GmailApp` only; no Advanced Gmail service yet. `GmailApp` search is thread-level (cannot tell which message
  in a thread carries `SENT`).

Ambiguities -> resolved defaults (user may override, §9):
- Selector: subject prefix `[CC]` (Duet can always set a subject; it may not be able to apply labels). No label needed to submit.
- Processed mark: add label `cc-memo/done` to the thread; never delete/trash/archive/mark-read.
- Transport: new route `POST /api/google/memo`, called from inside the existing 5-min `triage` run (no new trigger).
- Whether Duet can actually SEND mail or only create DRAFTS is unverified -> `MEMO_SOURCE = sent | drafts` (§9 D1).

## 1. Spoofing model (the core design constraint)

| Threat | Defence |
|---|---|
| External mail with forged `From: <owner>` and subject `[CC] …` | Script accepts a message only if Gmail's message-level `labelIds` contain `SENT` (or `DRAFT` in drafts mode). Gmail applies these only to messages the authenticated account itself sent/created; inbound mail never gets them, whatever its headers say. Requires the Advanced Gmail service (message-level labels). `From` is NOT trusted on its own. |
| Owner's normal outgoing mail whose subject happens to start with `[CC]` | Sent mode: every To/Cc/Bcc address must be an owner address (mail to self only), at least one To. |
| Thread mixing (spoof replied into a real `[CC]` thread) | Per-message checks (label + headers), never per-thread. |
| Misconfigured script / other account | Server re-checks `senderAddress(from)` EXACTLY equals an `OWNER_EMAILS` entry (no substring match) and the `[CC]` subject; unset `OWNER_EMAILS` -> 503 (fail closed). |
| Prompt-injected Duet relays attacker text | Memos land as `status: 'inbox'` only (never `sent` -> never auto-delivered to an agent session); auto tag `#duet` for provenance; quoted/forwarded parts are cut so third-party mail is not copied in; body cap. |
| Runaway Duet loop | <= 20 memos per request; 50 created per KST day (`mail:memo:count:<date>`); over -> 429, script retries next run. |
| Token holder | `GOOGLE_SYNC_TOKEN` holder can create memos — same power `CAPTURE_TOKEN` already has. Accepted. |

## 2. Files

| File | Change |
|---|---|
| `lib/logic/duet-memo.ts` (new) | pure helpers (§3) — first line `// Spec: docs/plans/duet-memo.md` |
| `lib/logic/duet-memo.test.ts` (new) | §7 |
| `lib/logic/mail-triage.ts` | export `ATTACHMENT_NAME_RE` (used line-wise by `cleanMemoBody`; `stripAttachmentNames` flattens newlines) |
| `app/api/google/memo/route.ts` (new) | POST, bearer, §4 |
| `app/api/google/memo/route.test.ts` (new) | route tests with LocalRepo on a temp data dir or mocked repo (§7) |
| `proxy.ts` | add `'/api/google/memo'` to `PUBLIC_PREFIXES` (route-auth test enforces) |
| `lib/logic/integrations.ts` | `STALE_HOURS.memo = null` (event-driven) + writer list comment |
| `app/(main)/settings/page.tsx` | `integration:memo` row `Duet 메모`, shown only when non-null |
| `integrations/google/Code.gs` | §5 |
| `integrations/google/README.md` | section `## Duet 메모 수집 (선택, main 계정만)` (§6) |
| `.env.example` | `OWNER_EMAILS` comment: also required for Duet memos (unset -> memo route 503) |
| `CLAUDE.md` | one Machine APIs bullet (§6) |

No migration. New meta keys: `mail:memo:seen`, `mail:memo:count:<YYYY-MM-DD>`, `integration:memo`.

## 3. Pure logic — `lib/logic/duet-memo.ts`

```ts
export const MEMO_SUBJECT_RE = /^\s*\[CC\]\s*/i;
export const MEMO_SEEN_KEY = 'mail:memo:seen';
export const memoCountKey = (date: string) => `mail:memo:count:${date}`;
export const MEMO_DAILY_CAP = 50;
export const MEMO_BODY_MAX = 2000;   // after cleaning
export const MEMO_PROVENANCE_TAG = 'duet';

export interface MemoMail { messageId: string; threadId: string; from: string; subject: string; body: string; sentAt: string }
export type MemoSkip = 'not-owner' | 'not-memo-subject' | 'duplicate' | 'empty';

export function isMemoSubject(subject: string): boolean;                 // MEMO_SUBJECT_RE.test
export function isOwnerAddress(from: string, owners: string[]): boolean; // senderAddress(from) === one owner, exact
export function cleanMemoBody(raw: string): string;
export function memoText(mail: Pick<MemoMail, 'subject' | 'body'>): string | null;
export function planMemos(mails: MemoMail[], seen: string[], owners: string[]):
  { create: Array<{ mail: MemoMail; text: string }>; skipped: Array<{ messageId: string; reason: MemoSkip }> };
```

`cleanMemoBody(raw)` — line based, in this order:
1. Normalize `\r\n` -> `\n`.
2. Cut everything from the first line matching any of:
   `/^\s*-{2,}\s*(Forwarded message|Original Message|전달된 메일|원본 메일)\s*-{2,}\s*$/i`,
   a line ending `/(wrote|작성):\s*$/` (also drop the previous line if it starts `On ` / contains `년` and the header wrapped),
   a signature delimiter `/^--\s?$/`.
3. Drop lines starting with `>`; drop lines equal (trimmed, case-insensitive) to `Sent from my iPhone`, `iPhone에서 보냄`,
   `Sent from Gmail Mobile`, `Android용 Gmail에서 보냄`.
4. Per line: remove `ATTACHMENT_NAME_RE` matches (keep newlines).
5. Trim each line (both ends) and collapse runs of spaces/tabs to one; collapse 3+ blank lines to 1; trim; clip to `MEMO_BODY_MAX` chars with `…`.

`memoText({subject, body})`: `title = subject.replace(MEMO_SUBJECT_RE, '').trim()` (attachment names stripped, clip 200);
`cleaned = cleanMemoBody(body)`; parts = non-empty of [title, cleaned]; if title === cleaned's first line drop the duplicate;
none -> null; else `${parts.join('\n')}\n#${MEMO_PROVENANCE_TAG}` (tag skipped if the text already has `#duet`).

`planMemos`: per mail in input order — not `isOwnerAddress` -> skip `not-owner`; not `isMemoSubject` -> `not-memo-subject`;
id in `seen` or earlier in the batch -> `duplicate`; `memoText` null -> `empty`; else create.

## 4. Route — `app/api/google/memo/route.ts`

First line `// Spec: docs/plans/duet-memo.md`. `dynamic = 'force-dynamic'`. `MAX_BYTES = 128 * 1024`.
```ts
const memoSchema = z.object({
  messageId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  threadId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  from: z.string().max(300),
  subject: z.string().max(300),
  body: z.string().max(4000),
  sentAt: z.string().min(1).max(40),
}).strict();
const bodySchema = z.object({ account: z.string().min(1).max(40).regex(/^[A-Za-z0-9._@-]+$/), memos: z.array(memoSchema).max(20) }).strict();
export async function POST(request: Request): Promise<NextResponse>
```
Order:
1. `checkBearer(GOOGLE_SYNC_TOKEN)` -> 503/401 (same bodies as `/api/google/waiting`).
2. Size check on raw text (413), JSON parse (400), schema (400, `error` = `'invalid body'` — never echo input).
3. `owners = parseOwnerEmails(process.env.OWNER_EMAILS)`; empty -> 503 `{ok:false,error:'OWNER_EMAILS not configured'}`.
4. `seen = getMeta<string[]>(MEMO_SEEN_KEY) ?? []`; `plan = planMemos(memos, seen, owners)`.
5. `count = getMeta<number>(memoCountKey(todayKST())) ?? 0`; `count + plan.create.length > MEMO_DAILY_CAP` -> 429
   `{ok:false,error:'daily cap'}` with nothing created.
6. For each create, sequentially: `createNoteFromText(text, null, 'gmail', \`gmail:memo:${messageId}\`)`. A throw stops the
   loop: save progress (step 7) for those already created, return 500 (script does not advance; retry is safe — seen + externalId).
7. Re-read seen, `setMeta(MEMO_SEEN_KEY, rememberSeen(fresh, [...createdIds, ...duplicateIds, ...emptyIds]))`;
   `setMeta(memoCountKey(today), count + created)`; if created > 0 `setMeta('integration:memo', {at, detail: \`메모 ${created}건\`})`.
8. 200 `{ ok: true, created, accepted: string[] /* created|duplicate|empty ids */, rejected: Array<{messageId, reason}> }`.
No logging of subject/body/from; no Telegram message (D4).

## 5. Apps Script — `integrations/google/Code.gs`

Prereq (README): Apps Script editor -> Services (+) -> **Gmail API** (identifier `Gmail`). Scope stays within the mail
scope `GmailApp` already has.

Properties (header comment + README table):
- `DUET_MEMO` — `'true'` on ONE account (main) only.
- `MEMO_SOURCE` — `sent` (default) | `drafts`.
- `MEMO_LABEL` — default `cc-memo/done`; `none` disables labelling.
- `MEMO_ALIASES` — optional comma list of extra own addresses (send-as aliases) besides `Session.getActiveUser().getEmail()`.
- `MEMO_LAST` — managed (epoch seconds of the newest message handled).

Functions:
```js
/** Main account only: checks the Gmail advanced service, installs the 5-minute triage trigger (memos ride on it) and runs one pass. */
function setupMemo()            // requireProps_(); DUET_MEMO must be 'true' else throw; typeof Gmail === 'undefined' -> throw
                                // 'Enable the Gmail advanced service (Services > Gmail API) first.'; installMailTrigger_(); collectMemos_(requireProps_())
function collectMemos_(props)   // never throws (try/catch, logs e.name only)
function memoOwners_()          // [me].concat(MEMO_ALIASES) lower-cased, empty strings dropped
function headerAddresses_(value) // 'A <a@x>, b@y' -> ['a@x','b@y'] lower-cased
```
`triage()` change: wrap the existing body so memos run even when triage returns early or throws:
```js
function triage() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) return;
  try {
    var props = requireProps_();
    try { triageInbox_(props); }               // the current body, moved verbatim
    finally { if (getProp_('DUET_MEMO', '') === 'true') collectMemos_(props); }
  } finally { lock.releaseLock(); }
}
```
`collectMemos_(props)`:
1. `source = getProp_('MEMO_SOURCE','sent') === 'drafts' ? 'drafts' : 'sent'`; `required = source === 'sent' ? 'SENT' : 'DRAFT'`;
   `last = Number(getProp_('MEMO_LAST','')) || nowSec - 86400` (first run: 1 day back).
2. List message ids (message-level): `Gmail.Users.Messages.list('me', { q: 'in:' + source + ' subject:CC after:' + last, maxResults: 50, pageToken })`,
   follow `nextPageToken` up to 200 ids.
3. Per id: `Gmail.Users.Messages.get('me', id, { format: 'metadata', metadataHeaders: ['From','To','Cc','Bcc','Subject'] })`;
   `sec = floor(internalDate/1000)`; skip if `sec <= last`; track `scannedNewest`. Reject (skip, still counts for scannedNewest) unless:
   `labelIds` contains `required` and neither `SPAM` nor `TRASH`; Subject matches `/^\s*\[CC\]/i`; From address in `memoOwners_()`;
   sent mode: To non-empty and every To/Cc/Bcc address in `memoOwners_()`.
4. Accepted: `body = (GmailApp.getMessageById(id).getPlainBody() || '').slice(0, 4000)`; entry
   `{ sec, item: { messageId: id, threadId, from: fromAddress, subject: subject.slice(0,300), body, sentAt: new Date(sec*1000).toISOString() } }`.
5. None accepted -> advance `MEMO_LAST` to `scannedNewest` (if larger); return (no request).
6. Sort by `sec` asc, take first 20; POST `{ account, memos }` to `/api/google/memo` (`muteHttpExceptions`).
7. On 200: for each `accepted` id add label `MEMO_LABEL` to its thread (`GmailApp.getUserLabelByName(n) || GmailApp.createLabel(n)`;
   `GmailApp.getThreadById(threadId).addLabel(label)`), then `MEMO_LAST = newest sec sent` (rejects included). Non-200 -> no advance.
8. `Logger.log('memo -> HTTP ' + code + ', memos=' + n)` — counts/status only, never subject/body/from.
- `teardown()` needs no change (memos ride on `triage`). Header "Manual functions" gains `setupMemo`.

## 6. Docs

README section (Korean): 목적; main 계정 `DUET_MEMO=true` + Gmail API 서비스 추가 + `setupMemo` 1회; Duet 쪽 규칙
(**나 자신에게** 보내기, 제목은 `[CC]`로 시작, 메모마다 새 메일 — 답장 스레드 X, 본문 첫 줄에 `@프로젝트 #태그` 가능);
처리된 스레드엔 `cc-memo/done` 라벨(메일은 지우지 않음); 보안 설명 (보낸편지함 라벨 확인 = 외부 위조 메일 무시, 서버
`OWNER_EMAILS` 일치 필요, 인용/전달 본문 잘림, 하루 50건); 메모는 인박스로만 들어가고 `#duet` 태그가 붙음.
`CLAUDE.md` Machine APIs: ``- `POST /api/google/memo` (`GOOGLE_SYNC_TOKEN`) — Duet hand-off: the main account's `triage` run
posts self-sent `[CC]` mails (message-level SENT/DRAFT label checked in Code.gs, `OWNER_EMAILS` exact match server-side) as inbox
memos via `createNoteFromText` (`#duet`, externalId `gmail:memo:<id>`, seen list `mail:memo:seen`, 50/day).``

## 7. Tests

`lib/logic/duet-memo.test.ts`:
- D1 `isMemoSubject`: `'[CC] 회의'` T, `'  [cc]x'` T, `'Re: [CC] 회의'` F, `'CC 회의'` F, `'[CC2] x'` F.
- D2 `isOwnerAddress`: owners `['me@x.com']`; `'Me <ME@x.com>'` T; `'me@x.com.evil.org'` F; `'evil-me@x.com'` F; `'x.com'` F.
- D3 cleanMemoBody quotes: `'할 일\n\n2026년 12월 14일 (월) 오전 6:30, 홍길동 <a@b.com>님이 작성:\n> 원문'` -> `'할 일'`;
  `'note\nOn Mon, Dec 14, 2026 at 6:30 AM\nKim <k@x.org> wrote:\n> q'` -> `'note'`.
- D4 forwarded: `'메모\n---------- Forwarded message ---------\nFrom: x@y.com\n본문'` -> `'메모'`.
- D5 signature/footer: `'a\n-- \n서명'` -> `'a'`; `'a\nSent from my iPhone'` -> `'a'`; `'a\n\n\n\nb'` -> `'a\n\nb'`.
- D6 attachment names line-wise: `'CV.pdf 확인\n둘째 줄'` -> `'확인\n둘째 줄'` (newline kept).
- D7 cap: 3000-char body -> length 2000, ends `…`.
- D8 memoText: subject `'[CC] 논문 리비전 @cac #급함'`, body `''` -> `'논문 리비전 @cac #급함\n#duet'`; subject `'[CC]'`, body `'  '` -> null;
  body already containing `#duet` -> no second tag; subject equal to body's first line -> not repeated.
- D9 planMemos: owners `['me@x.com']`, seen `['m1']`; mails m1 (owner, ok) -> duplicate; m2 from `evil@x.org` -> not-owner;
  m3 subject `'hi'` -> not-memo-subject; m4 empty -> empty; m5 ok -> create; m5 twice in one batch -> second is duplicate.

`app/api/google/memo/route.test.ts` (mock `getRepo`/`createNoteFromText` via `vi.mock`, env via `vi.stubEnv`):
- R1 token unset -> 503; wrong -> 401. R2 `OWNER_EMAILS` unset -> 503 and no create.
- R3 unknown key in a memo (`attachments`) -> 400; body 4001 chars -> 400; raw > 128KB -> 413.
- R4 happy path: 2 valid memos -> `createNoteFromText` called with source `'gmail'`, externalId `'gmail:memo:<id>'`, text ending `#duet`;
  seen updated with both; count key incremented by 2; `integration:memo` written; response `accepted` both, `created: 2`.
- R5 replay of the same request -> `created: 0`, both in `accepted` (duplicate), no create call.
- R6 cap: count 49 + 2 creates -> 429, no create, no meta writes.
- R7 create throws on the 2nd memo -> 500; seen contains only the 1st id.
- R8 no `console.*` call with subject/body text (spy on console.log/error during R4/R7).
`lib/auth/route-auth.test.ts`: passes unchanged once the prefix is added (auto-detected machine route).
Manual (reviewer/user): send self `[CC] 테스트 @<project>`; within 5 min memo in 인박스 with `#duet`, thread labelled
`cc-memo/done`; send `[CC] x` to someone else -> no memo; external mail with forged From (if testable) -> no memo.

## 8. Spec problems

- P1 `isOwnerSender` is a substring match (`lib/logic/waiting.ts:188-191`: `f.includes(o)`), so `me@x.com.evil.org` "is" the owner.
  Never reuse it for authorization; use exact `senderAddress(from) === owner` (D2 test). (Existing waiting use is low impact; report only.)
- P2 CLAUDE.md convention "mail snippets <= 300 chars before storage" conflicts with memo bodies. Resolution: these are owner-authored
  memos (SENT/DRAFT label + owner From + to-self), not third-party mail; cap 2000 after cutting quoted/forwarded parts, attachment
  names stripped. Needs user OK (D3).
- P3 `stripAttachmentNames` (`lib/logic/mail-triage.ts:33-35`) collapses all whitespace incl. newlines; memos need line breaks ->
  export `ATTACHMENT_NAME_RE` and strip per line.
- P4 Thread-level `GmailApp.search` cannot prove a given message is SENT; message-level labels need the Advanced Gmail service
  (manual enable step). Without it, `setupMemo` refuses to run. No GmailApp-only fallback (it would be spoofable via thread mixing).
- P5 `triage()` returns early when no inbox mail is new; memo collection must run in a `finally`, else memos wait for unrelated mail.
  Moving the body into `triageInbox_` is the minimal change (body verbatim).
- P6 `messages.list` returns newest first; with a 20/request cap, advancing `MEMO_LAST` to the newest LISTED message would skip
  older ones. Rule: list up to 200, send the oldest 20, advance only to the newest SENT (or scanned when nothing qualifies).
- P7 Gmail search tokenizes `[CC]` as `CC`; `subject:CC` is only a coarse filter — the exact prefix check happens per message (script
  and server).
- P8 Whether Duet can send mail (vs. drafts only) is unverified. Drafts mode is supported by the same code path (`DRAFT` label,
  no to-self check); drafts are left in place (never deleted), so they accumulate — user/Duet cleans them up.

## 9. Decisions for the user

- D1 Duet transport: send-to-self (`MEMO_SOURCE=sent`, default) vs. drafts (if Duet's Gmail connector can only draft).
- D2 Selector `[CC]` subject prefix (default) — or require a label too (Duet may not be able to label).
- D3 Memo body cap 2000 chars after cleaning (vs. the 300-char mail rule).
- D4 Telegram ping per Duet memo? (default no — memo only appears in 인박스).
- D5 Auto tag `#duet` (default yes). D6 Daily cap 50 (default).

## 10. Review rubric (risk order)

1. Spoofing: Code.gs accepts only messages whose message-level `labelIds` contain SENT/DRAFT (not SPAM/TRASH), owner From, to-self
   in sent mode; checks are per message, never per thread.
2. Server fail-closed: `OWNER_EMAILS` unset -> 503; exact address match (D2 test incl. `.evil.org` suffix); `[CC]` re-checked.
3. No mail content logged anywhere (script or server); schema `.strict()`; error bodies never echo input.
4. Never deletes/trashes/archives mail; label add only on `accepted` ids after a 200.
5. Idempotency: seen list + `externalId 'gmail:memo:<id>'`; replay creates nothing (R5); partial failure keeps seen consistent (R7).
6. Watermark: no advance on non-200; oldest-first with cap; nothing skipped when > 20 pending (P6).
7. `triage()` behaviour unchanged for inbox mail (body moved verbatim); memos run in `finally`; lock still held.
8. cleanMemoBody cuts quoted + forwarded + signature; attachment names stripped line-wise; 2000 cap (D3–D7).
9. Memos land `status: 'inbox'`, source `'gmail'`, `#duet`; nothing delivered to agent sessions automatically.
10. Docs: README section incl. Gmail API service step, Code.gs header, `.env.example`, CLAUDE.md bullet; `npm test` + typecheck green.
