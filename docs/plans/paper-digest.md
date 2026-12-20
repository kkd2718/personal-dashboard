# Paper digest relay — plan

Goal: Duet mails the owner's own Gmail (main account) a daily `[Paper Digest] YYYY-MM-DD` (KST) digest, ~07:52 KST now
(~05:30 from March 2027). From a set time (08:10, later 05:45) the main account's Apps Script posts each unsent digest to a new
bearer route, the server forwards it piece by piece to a SEPARATE paper-only Telegram bot (with resume on partial failure),
then the script labels `paper-digest/sent` and archives the message (never deletes). Missing digest or failed send means one
one-line alert per day through the EXISTING Command Center bot.

## 0. Verified facts / ambiguities

Verified in code:
- `lib/telegram/client.ts:17-23` `telegramConfig()` reads only `TELEGRAM_*`. `:40-70` `call()` does the config check, then the dev guard
  (`NODE_ENV==='development' && TELEGRAM_DEV_SEND!=='1'`), a 5 s timeout, and never throws. `:85` `sendOne` always sends `parse_mode:'HTML'`.
  So `sendMessage` cannot be pointed at another bot.
- `lib/logic/ask-text.ts:72-95` `splitTelegram` is HTML-aware: it reads `<word...>` as tags and adds closers or reopeners. It is unsafe on plain text.
- `lib/logic/mail-triage.ts:125` `isRetryableSendFailure(r)` is true for 429, 5xx, or `error==='network error'`.
- `lib/repo/index.ts:115-123` has `getMeta`/`setMeta`/`claimMeta` (atomic insert-if-absent)/`deleteMeta`.
- `lib/logic/duet-memo.ts:28` `isOwnerAddress(from, owners)` does an exact match. `lib/logic/waiting.ts` `parseOwnerEmails`.
- `Code.gs:223-236` `triage()` runs every 5 min under `LockService.getScriptLock()` with `tryLock(0)`. Memos run in its `finally`.
  `collectMemos_` (`:335-429`) shows the message-level SENT/owner/to-self check via the Advanced Gmail service. Helpers `memoOwners_`,
  `headerAddresses_`, `headerValue_`, `allIn_` exist (`:306-329`).
- `Code.gs:242,256` triage skips mail from `me`, so the digest (from = owner) never becomes a mail-triage alert. `collectWaiting_` `:170` likewise.
  The memo query `subject:CC` (`:348`) does not match `[Paper Digest]`.
- `Code.gs:537` uses `atHour(h).nearMinute(30)`. Apps Script daily triggers fire within about ±15 min of `nearMinute`, so "08:10" is not precise.
- Settings rows: `app/(main)/settings/page.tsx:27-38,76-82` (pattern for `integration:memo`). Thresholds: `lib/logic/integrations.ts` `STALE_HOURS`.
- `proxy.ts:8-22` `PUBLIC_PREFIXES`. `lib/auth/route-auth.test.ts` fails unless a new `checkBearer` route is listed there.
- Route test pattern with a mocked repo: `app/api/google/memo/route.test.ts`.

Ambiguities and how they are resolved (the user may override in §9):
- A1 Header line `오늘의 논문 N편`: kept and prefixed `📚 <date> `. If it stands alone before the first `=====`, it is merged into the first paper's message.
- A2 Separator: a line that is only `=` × 5 or more, with optional surrounding spaces/tabs. Inline `=====` and `====` (4) are content.
- A3 Same-date duplicates (Duet resends): every distinct verified message is sent. This is rare and accepted (D7).
- A4 "Send failure → alert": the alert fires on a non-retryable failure, or on the 2nd failed attempt for the same mail. A single transient blip stays silent (D3).
- A5 Missing: reported by the first run at or after `PAPER_DIGEST_AT + PAPER_DIGEST_GRACE_MIN` (default 30) with no verified digest for today (D2).
- A6 Whether Duet's send yields a message-level `SENT` label is unverified, but it is plausible because Duet memos use the same path. The first real run must be checked (§8 SP5).

## 1. Files

| File | Change |
|---|---|
| `lib/telegram/client.ts` | extract `export async function botApiCall(token, method, body): Promise<SendResult>` (dev guard + timeout + never-throw). `call()` = config check then `botApiCall(config.token, …)`. Behaviour unchanged. |
| `lib/telegram/paper-bot.ts` (new, server-only) | §3 |
| `lib/telegram/paper-bot.test.ts` (new) | B1–B4 |
| `lib/logic/paper-digest.ts` (new, pure) | §2, first line `// Spec: docs/plans/paper-digest.md` |
| `lib/logic/paper-digest.test.ts` (new) | S1–S12 |
| `lib/telegram/paper-relay.ts` (new, server-only) | §4, the send loop with injected deps (pattern: `lib/telegram/evening.ts`) |
| `lib/telegram/paper-relay.test.ts` (new) | T1–T11 |
| `app/api/google/paper-digest/route.ts` (new) | §5 |
| `app/api/google/paper-digest/route.test.ts` (new) | R1–R5 |
| `proxy.ts` | add `'/api/google/paper-digest'` to `PUBLIC_PREFIXES` |
| `lib/logic/integrations.ts` | `STALE_HOURS.paper = 30`, add `paper -> /api/google/paper-digest` to the writer comment |
| `app/(main)/settings/page.tsx` | `integration:paper` row `논문 다이제스트`, shown only when non-null |
| `integrations/google/Code.gs` | §6 |
| `integrations/google/README.md` | section `## 논문 다이제스트 전달 (선택, main 계정만)` (§7) |
| `.env.example`, `CLAUDE.md` | §7 |

No migration. New meta keys: `paper:progress:<messageId>`, `paper:sent` (id list, cap 200), `paper:lastDate`,
`paper:alert:<YYYY-MM-DD>:<missing|failed>`, `integration:paper`. **No meta value ever contains body text.**

## 2. Pure logic — `lib/logic/paper-digest.ts`

```ts
export const PAPER_SUBJECT_RE = /^\s*\[Paper Digest\]\s+(\d{4}-\d{2}-\d{2})\s*$/i;
export const PAPER_SEPARATOR_RE = /^[ \t]*={5,}[ \t]*$/;          // tested per line
export const PAPER_HEADER_RE = /^오늘의 논문\s*\d+\s*편/;
export const PAPER_MSG_MAX = 4000;                                // < Telegram 4096, UTF-16 units
export const PAPER_MAX_MESSAGES = 40;
export const PAPER_BODY_MAX = 60_000;                             // chars, script slices + sets truncated
export const PAPER_SENT_KEY = 'paper:sent';
export const PAPER_LAST_DATE_KEY = 'paper:lastDate';
export const paperProgressKey = (messageId: string) => `paper:progress:${messageId}`;
export const paperAlertKey = (date: string, kind: 'missing' | 'failed') => `paper:alert:${date}:${kind}`;
export interface PaperProgress { sent: number; total: number; failures: number }

export function paperSubjectDate(subject: string): string | null;  // real calendar date or null
export function splitPlain(text: string, max?: number): string[];
export function splitPaperDigest(body: string, date: string, opts?: { truncated?: boolean }): string[];
export function paperAlertText(kind: 'missing' | 'failed' | 'not-configured', date: string, detail?: string): string;
```

`paperSubjectDate`: regex match plus a round-trip check (`2026-02-30` → null). Case-insensitive on `Paper Digest` only.

`splitPlain(text, max = PAPER_MSG_MAX)`:
- `t = text.trim()`. If empty, return `[]`. If `t.length <= max`, return `[t]`.
- Loop: `cut = rest.lastIndexOf('\n\n', max)`. If `< max/2`, use the last `'\n'` at or before `max`. If still `< max/2`, use the last `' '`. If still `< max/2`, use `max`.
  If `rest.charCodeAt(cut-1)` is a high surrogate (0xD800–0xDBFF), `cut--`. Push `rest.slice(0,cut).trimEnd()` if non-empty, then
  `rest = rest.slice(cut).replace(/^\s+/, '')`.
- Post: every chunk is non-empty, `length <= max`, has no leading/trailing whitespace and no lone surrogate.
  `chunks.join('').replace(/\s/g,'') === t.replace(/\s/g,'')`.

`splitPaperDigest(body, date, opts)`:
1. `\r\n|\r` → `\n`. Split lines into pieces at `PAPER_SEPARATOR_RE` lines. Trim each piece and drop the empty ones.
2. No pieces → `[\`📚 ${date} 논문 다이제스트 (본문 없음)\`]` (plus the truncation notice if `truncated`).
3. Title: if the first line of `pieces[0]` matches `PAPER_HEADER_RE`, replace that line with `📚 ${date} ${line.trim()}`. If `pieces[0]` is then
   only that line and `pieces.length > 1`, merge: `pieces[1] = header + '\n\n' + pieces[1]` and drop `pieces[0]`. Otherwise
   `pieces[0] = \`📚 ${date} 논문 다이제스트\n\n${pieces[0]}\``.
4. `msgs = pieces.flatMap(p => splitPlain(p))`. If `truncated`, push `(본문이 길어 뒷부분이 생략됐어요 — Gmail 라벨 paper-digest/sent에서 원문 확인)`.
5. If `msgs.length > PAPER_MAX_MESSAGES`: keep the first `MAX-1` and push `(이하 ${msgs.length-(MAX-1)}개 메시지 생략 — Gmail 원문 확인)`.
6. Deterministic: the same input always gives the same output. Resume relies on this.

`paperAlertText` (sent via the CC bot as HTML, dynamic parts `escapeHtml`'d, one line, never contains body or subject):
- missing: `📭 논문 다이제스트: 오늘(${date}) 메일이 아직 안 왔어요`
- failed: `⚠️ 논문 다이제스트 전송 실패 (${date}${detail ? ' · ' + detail : ''}) — 자동 재시도 중`, where detail = `${sent}/${total} · telegram http 403`
- not-configured: `⚠️ 논문 봇 미설정 (PAPER_BOT_TOKEN/PAPER_CHAT_ID) — ${date} 다이제스트 대기 중`

## 3. Paper bot — `lib/telegram/paper-bot.ts`

```ts
if (typeof window !== 'undefined') throw new Error('lib/telegram/paper-bot.ts is server-only');
export function paperBotConfig(): { token: string; chatId: string } | null;
// null when PAPER_BOT_TOKEN or PAPER_CHAT_ID is unset, OR PAPER_BOT_TOKEN === TELEGRAM_BOT_TOKEN (never the CC bot).
export async function sendPaperMessage(text: string): Promise<SendResult>;
// not configured -> {ok:false,error:'not configured'}; else botApiCall(token,'sendMessage',
//   {chat_id, text, disable_web_page_preview: true})   — NO parse_mode (plain text: no escaping, no entity errors).
```
Invariant: this module never reads `TELEGRAM_CHAT_ID`, and `client.ts`'s `sendMessage` never reads `PAPER_*`. Caller passes text <= 4096.
Plain text was chosen over HTML because Duet's body is plain text. Telegram still auto-links URLs/DOIs, and there is nothing to escape or mis-parse.
No webhook is ever registered for this bot. Incoming messages are ignored, so there is no inbound attack surface.

## 4. Relay — `lib/telegram/paper-relay.ts`

```ts
export interface PaperRelayDeps {
  repo: { getMeta<T>(k: string): Promise<T | null>; setMeta(k: string, v: unknown): Promise<void>;
          claimMeta(k: string, v: unknown): Promise<boolean>; deleteMeta(k: string): Promise<void> };
  send: (text: string) => Promise<SendResult>;   // sendPaperMessage
  alert: (text: string) => Promise<SendResult>;  // client.ts sendMessage (CC bot)
  configured: boolean;                           // paperBotConfig() !== null
  sleep: (ms: number) => Promise<void>;
  now: () => number;                             // epoch ms
  today: string;                                 // todayKST()
}
export const SEND_GAP_MS = 1000;   // Telegram: ~1 msg/s per chat
export const TIME_BUDGET_MS = 40_000; // UrlFetchApp gives up ~60 s; route maxDuration 60
export type RelayResult = { status: 200 | 202 | 502 | 503; body: Record<string, unknown> };
export async function relayDigest(deps, mail: { messageId: string; date: string; body: string; truncated: boolean }): Promise<RelayResult>;
export async function reportMissing(deps, date: string): Promise<RelayResult>;
async function alertOnce(deps, date: string, kind: 'missing' | 'failed', text: string): Promise<boolean>;
```
`alertOnce`: `claimMeta(paperAlertKey(date, kind), nowIso)`. If false, return false. Else `alert(text)`. If the send fails, `deleteMeta(key)` so a later failure can alert. Return ok.

`relayDigest` order:
1. `sent = getMeta<string[]>(PAPER_SENT_KEY) ?? []`. If it includes `messageId`, return `200 {ok:true, sent:0, total:0, already:true}`. Do not send.
2. If `!configured`, run `alertOnce(today,'failed', paperAlertText('not-configured', date))` and return `503 {ok:false,error:'paper bot not configured'}`.
3. `msgs = splitPaperDigest(body, date, {truncated})`. `p = getMeta<PaperProgress>(paperProgressKey(id)) ?? {sent:0,total:msgs.length,failures:0}`.
   `start = Math.min(p.sent, msgs.length)`. If `p.total` differs, resume from `start` anyway and never resend (comment WHY).
4. `t0 = now()`. For `i` from `start`: if `i > start`, `await sleep(SEND_GAP_MS)`. If `now() - t0 > TIME_BUDGET_MS`, save `p` and return
   `202 {ok:false, partial:true, sent:i, total}`. Then `r = await send(msgs[i])`.
   - ok: `p.sent = i+1; setMeta(progressKey, p)` after EVERY message.
   - fail: `p.failures++`, save. If `!isRetryableSendFailure(r) || p.failures >= 2`, call `alertOnce(today,'failed', paperAlertText('failed', date, \`${i}/${total} · ${r.error}\`))`.
     Return `502 {ok:false, error:'send failed', sent:i, total}`.
5. Done: re-read `PAPER_SENT_KEY`, then `setMeta(PAPER_SENT_KEY, rememberSeen(fresh, [id], 200))`. If `date > lastDate`, `setMeta(PAPER_LAST_DATE_KEY, date)`.
   `deleteMeta(progressKey)`. `setMeta('integration:paper', {at, detail: \`${date} · 메시지 ${total}개\`})`. Return `200 {ok:true, sent: total-start, total}`.

`reportMissing(date)`: if `getMeta(PAPER_LAST_DATE_KEY) >= date`, return `200 {ok:true, alerted:false}`. Else
`ok = alertOnce(date,'missing', paperAlertText('missing', date))`. Claimed but the alert send failed → `502`. Else `200 {ok:true, alerted: ok}`.

Concurrency invariant: the only caller is Code.gs under the script lock, so there is no server-side in-flight guard (§8 SP8).

## 5. Route — `app/api/google/paper-digest/route.ts`

`// Spec: docs/plans/paper-digest.md`, `dynamic='force-dynamic'`, `maxDuration = 60`, `MAX_BYTES = 256*1024`.
```ts
const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const account = z.string().min(1).max(40).regex(/^[A-Za-z0-9._@-]+$/);
const sendSchema = z.object({ account, messageId: id, threadId: id, from: z.string().max(300), subject: z.string().max(300),
  date, body: z.string().max(PAPER_BODY_MAX), truncated: z.boolean() }).strict();
const missingSchema = z.object({ account, missing: date }).strict();
export async function POST(request: Request): Promise<NextResponse>;
```
1. `checkBearer(GOOGLE_SYNC_TOKEN)` → 503/401 (same bodies as memo).
2. Raw-size check (413), JSON parse (400), then `missingSchema.safeParse` else `sendSchema.safeParse`. Neither → 400 `'invalid body'` (never echo input).
3. `owners = parseOwnerEmails(OWNER_EMAILS)`. Empty → 503.
4. `today = todayKST()`. Date window: `addDaysStr(today,-14) <= date <= today`, else 400 `'date out of range'`. For missing: `missing === today` else 400.
5. Send: `!isOwnerAddress(from, owners)` or `paperSubjectDate(subject) !== date` → 400 `'not a paper digest'` (no alert).
6. Build deps (`getRepo()`, `sendPaperMessage`, `(t) => sendMessage(t)`, `configured: paperBotConfig() !== null`, real `sleep`, `Date.now`, today),
   call `relayDigest`/`reportMissing`, return `NextResponse.json(result.body, {status: result.status})`.
No `console.*` with from/subject/body. Status codes for the script: **200 = done (label+archive)**, 202 = call again now, anything else = retry later.

## 6. Apps Script — `integrations/google/Code.gs`

Decision (deviates from the brief's daily trigger, D1): **ride on the 5-minute `triage` with a time gate**. Reasons: `nearMinute` is about ±15 min
(`Code.gs:537`), triage already holds the script lock, and every 5 minutes gives free retries. Changing the time is one property. `teardown` needs no change.

Properties (header comment + README):
- `PAPER_DIGEST` `'true'` (main only). `PAPER_DIGEST_AT` `'HH:mm'` KST, default `'08:10'` (from March `'05:45'`). Invalid → default + log.
- `PAPER_DIGEST_GRACE_MIN` default `'30'`. `PAPER_DIGEST_LABEL` default `'paper-digest/sent'`. `PAPER_DIGEST_DAYS` default `'7'` (catch-up window).
- Managed: `PAPER_RETRY_AT` (epoch s), `PAPER_DONE_DATE`, `PAPER_MISSING_DATE`.

```js
function setupPaperDigest()   // requireProps_(); PAPER_DIGEST==='true' else throw; typeof Gmail==='undefined' -> throw (same text as setupMemo);
                              // validate PAPER_DIGEST_AT; installMailTrigger_(); log the next run time. Does NOT send.
function paperDigestNow()     // manual test: lock.tryLock(30000) else log+return; paperDigest_(requireProps_(), true); release
function paperDigest_(props, force)  // never throws (try/catch, logs e.name only)
function paperLabelId_(name)  // GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name); then id from Gmail.Users.Labels.list('me').labels by name
function kstNow_()            // {date: 'yyyy-MM-dd', hm: 'HH:mm'} via Utilities.formatDate(new Date(), 'Asia/Seoul', ...)
```
`triage()` `finally` becomes: `if (DUET_MEMO==='true') collectMemos_(props); if (PAPER_DIGEST==='true') paperDigest_(props, false);`
(`collectMemos_` never throws, so the paper step always runs.)

`paperDigest_(props, force)`:
1. `Gmail` undefined → log and return. `k = kstNow_()`. Unless `force`: return if `k.hm < AT`, or `PAPER_DONE_DATE === k.date`, or `PAPER_RETRY_AT > nowSec`.
2. `Gmail.Users.Messages.list('me', {q: 'in:sent subject:"Paper Digest" newer_than:' + DAYS + 'd', maxResults: 50})`.
3. Per id, `Messages.get(format:'metadata', headers From/To/Cc/Bcc/Subject)`. Verified only if: `labelIds` ⊇ `SENT`, no `SPAM`/`TRASH`;
   `/^\s*\[Paper Digest\]\s+(\d{4}-\d{2}-\d{2})\s*$/i` gives a date `<= k.date`; From ∈ `memoOwners_()`; To non-empty and To/Cc/Bcc all ∈ owners. Else `rejected++`.
   Verified → `seenDates[date]=true`. If `labelIds` contains the label id, skip (done). Else push `{id, threadId, date, sec}`.
4. Sort pending by `sec` asc. For each (stop if `> 210 s` elapsed in this call): `body = GmailApp.getMessageById(id).getPlainBody() || ''`;
   POST `{account, messageId, threadId, from, subject, date, body: body.slice(0, 60000), truncated: body.length > 60000}`. While the code is 202,
   re-POST (max 4). On 200: `Gmail.Users.Messages.modify({addLabelIds:[labelId], removeLabelIds:['INBOX']}, 'me', id)` (message-level; never
   trash/delete). Otherwise: `PAPER_RETRY_AT = nowSec + 600`, stop the loop (keeps oldest-first order).
5. No failure: if `seenDates[k.date]`, set `PAPER_DONE_DATE = k.date` and delete `PAPER_RETRY_AT`. Else, if `k.hm >= AT + GRACE` and
   `PAPER_MISSING_DATE !== k.date`, POST `{account, missing: k.date}`. On 200, set `PAPER_MISSING_DATE = k.date`.
6. `Logger.log('paper -> sent=' + n + ', pending=' + p + ', rejected=' + r + ', last HTTP ' + code + (missing ? ', missing' : ''))`. Counts and status only.

## 7. Docs / env

- `.env.example` (after the Telegram block):
  `# Paper digest bot (separate from the CC bot; no webhook). Both unset -> /api/google/paper-digest 503 + one CC alert/day.`
  `PAPER_BOT_TOKEN=` `# must differ from TELEGRAM_BOT_TOKEN` / `PAPER_CHAT_ID=`. Also extend the `OWNER_EMAILS` comment: required for the paper digest.
- README section (Korean): BotFather `/newbot` → token; send `/start` to the new bot; find the chat id via
  `https://api.telegram.org/bot<TOKEN>/getUpdates` in a browser; set Vercel env `PAPER_BOT_TOKEN`, `PAPER_CHAT_ID`; Gmail API service; `PAPER_DIGEST=true`;
  `setupPaperDigest` once; `paperDigestNow` to test; from March set `PAPER_DIGEST_AT=05:45`. Cover the label/archive behaviour and the alert rules.
- `CLAUDE.md` Machine APIs bullet: ``- `POST /api/google/paper-digest` (`GOOGLE_SYNC_TOKEN`) — the main account's `triage` run (gated at
  `PAPER_DIGEST_AT`, KST) posts self-sent `[Paper Digest] YYYY-MM-DD` mails (SENT label + owner checks as for Duet memos); the server splits on
  `=====` lines (+4000-char plain splits) and sends to a separate bot (`PAPER_BOT_TOKEN`/`PAPER_CHAT_ID`, `lib/telegram/paper-bot.ts`) with
  per-message resume (`paper:progress:<id>`); 200 => script labels `paper-digest/sent` + archives. Missing/failed => one CC-bot line per day.``
- `CLAUDE.md` Conventions, append to the exception: `…; owner-written Duet paper digests are relayed in full (<= 60000 chars, no snippet cap) to the paper bot only, never stored.`

## 8. Tests

`lib/logic/paper-digest.test.ts` (D = `'2026-12-20'`):
- S1 `paperSubjectDate`: `'[Paper Digest] 2026-12-20'` → D; `'[paper digest] 2026-12-20 '` → D; `'Re: [Paper Digest] 2026-12-20'` → null;
  `'[Paper Digest] 2026-02-30'` → null; `'[Paper Digest] 2026-12-20 extra'` → null; `'[Paper Digest]2026-12-20'` → null.
- S2 `'오늘의 논문 2편\n\nA 본문\n=====\nB 본문'` → `['📚 D 오늘의 논문 2편\n\nA 본문', 'B 본문']`.
- S3 header-only first piece: `'오늘의 논문 2편\n=====\nA\n=====\nB'` → `['📚 D 오늘의 논문 2편\n\nA', 'B']`.
- S4 CRLF + variants: `'오늘의 논문 2편\r\n=====\r\nA\r\n  =======  \r\nB'` → 2 messages. `'A\n====\nB'` → 1 message containing `====`. `'x ===== y'` is not a split.
- S5 empty pieces dropped: `'오늘의 논문 1편\n=====\n\n=====\nA\n=====\n'` → `['📚 D 오늘의 논문 1편\n\nA']`.
- S6 no header: `'A\n=====\nB'` → `['📚 D 논문 다이제스트\n\nA', 'B']`.
- S7 long piece: 9 paragraphs of 999 chars joined by `'\n\n'` → 3 messages, each `<= 4000`, each ending at a paragraph end. Whitespace-stripped content is preserved.
- S8 `splitPlain('x'.repeat(9000))` → lengths `[4000,4000,1000]`. `splitPlain('😀'.repeat(3000))` → no chunk has a lone surrogate. `splitPlain('  ')` → `[]`.
- S9 empty body `''` and `' \n=====\n '` → `['📚 D 논문 다이제스트 (본문 없음)']`.
- S10 cap: 100 short pieces → 40 messages, last = `(이하 61개 메시지 생략 — Gmail 원문 확인)`.
- S11 `truncated:true` → last message is the truncation notice (also when the cap applies, total is still `<= 40`).
- S12 determinism: two calls give deep-equal output. `paperAlertText` never includes its inputs except date/detail, and escapes `<`.

`lib/telegram/paper-bot.test.ts` (stub `fetch`, `vi.stubEnv`):
- B1 `PAPER_*` unset while `TELEGRAM_*` are set → `{ok:false,error:'not configured'}`, fetch not called.
- B2 `PAPER_BOT_TOKEN === TELEGRAM_BOT_TOKEN` → not configured.
- B3 URL contains `bot<PAPER token>/sendMessage`. Body has `chat_id === PAPER_CHAT_ID`, no `parse_mode` key, `disable_web_page_preview: true`.
- B4 `NODE_ENV=development` without `TELEGRAM_DEV_SEND` → not sent. `lib/telegram/client.test.ts` stays green unchanged.

`lib/telegram/paper-relay.test.ts` (in-memory repo with `claimMeta`, fake send/alert/sleep/now; body of 3 pieces):
- T1 happy: send ×3 in order, sleep ×2 with 1000, `paper:sent` ∋ id, progress key deleted, `integration:paper` set, `paper:lastDate` = D, `200 {sent:3,total:3}`.
- T2 replay → `200 already`, send not called.
- T3 send ok, ok, then `{ok:false,status:500}` → 502, progress `{sent:2,failures:1}`, alert not called. Next call: the first send is message[2], then 200 `{sent:1,total:3}`.
- T4 two consecutive retryable failures → alert ×1. A third failure the same day → still ×1.
- T5 first failure `{status:403}` → alert ×1 at once.
- T6 `configured:false` → 503, send not called, alert ×1 contains `미설정`. Repeat → alert still ×1.
- T7 `now()` +15 s per send → 202 `{partial:true, sent:3}` before the budget is exceeded (exact k from the fake clock). Progress saved, next call resumes at k.
- T8 alert send fails → alert key deleted. The next qualifying failure alerts again.
- T9 `reportMissing(D)` → alert ×1 with `📭`. Repeat → no alert, 200. With `paper:lastDate = D` → no alert.
- T10 `p.total` differs from the new split → resumes at `min(p.sent, total)` and never resends index < sent.
- T11 console spies: no call contains body text, during T1/T3.

`app/api/google/paper-digest/route.test.ts` (mock `@/lib/repo`, `@/lib/telegram/paper-bot`, `@/lib/telegram/client`):
- R1 token unset → 503, wrong → 401. `OWNER_EMAILS` unset → 503, nothing sent.
- R2 400 cases: extra key; `from:'me@x.com.evil.org'`; subject `'Re: [Paper Digest] D'`; subject date ≠ `date`; date 15 days ago; body 60001 chars;
  `missing` ≠ today. Raw > 256KB → 413. Neither send nor alert called.
- R3 happy send → 200, paper send called, CC `sendMessage` not called.
- R4 missing → CC `sendMessage` ×1. Second call → ×1 total.
- R5 `proxy.ts` prefix present (`lib/auth/route-auth.test.ts` green).

Manual (user/reviewer): `paperDigestNow` on a real digest → pieces arrive in the paper bot chat in order, the mail gets `paper-digest/sent` and leaves the inbox.
The log shows `rejected=0` (proves the SENT label). Unset `PAPER_CHAT_ID` in a preview → one CC line. A day with no mail by AT+30 → one 📭 line.

## 8b. Spec problems

- SP1 `CLAUDE.md:195-197`: "Mail snippets <= 300 chars … before they reach … Telegram". The digest is relayed in full. Resolution: the content is owner-sent
  (SENT + from/to owner), Duet-composed and public-paper material, and it only goes to the paper bot without being stored. Add a convention exception (§7). Needs user OK (D4).
  Attachment-name stripping is not applied, because it would mangle text like `supplement.pdf` in paper text.
- SP2 Brief: "daily trigger at PAPER_DIGEST_AT". `Code.gs:537` shows that daily triggers use `nearMinute`, which is about ±15 min. Resolution: gate inside the 5-min `triage`
  (`Code.gs:223-236`), which is precise to 5 min, comes with retries, and needs no `teardown` change. `setupPaperDigest` still exists as the install/validate step (D1).
- SP3 `client.ts:17-23,85`: `sendMessage` is tied to the CC config and HTML. Resolution: extract `botApiCall` so the dev guard and timeout stay in one place.
- SP4 `ask-text.ts:72-95`: `splitTelegram` treats `<word` as a tag, so text like `p<b…` could get injected closers. Resolution: a separate `splitPlain`.
- SP5 Whether Duet's mail carries the message-level `SENT` label is unverified (same open point as `docs/plans/duet-memo.md` P8). Without it every digest is
  `rejected` and the missing alert fires daily, which fails loud rather than silently. Verify on the first real run (`paperDigestNow` log `rejected=`).
- SP6 GmailApp label/archive is thread-level, and Gmail search for nested labels uses `label:paper-digest-sent`, which is ambiguous. Resolution: the done-check reads
  message `labelIds` against the label's id, and `Gmail.Users.Messages.modify` labels and archives that message only.
- SP7 Brief: "sending fails → alert". Alerting on every transient 429/5xx is noise. Resolution: alert on a non-retryable failure or the 2nd failure (D3).
- SP8 `UrlFetchApp` gives up after about 60 s, and Telegram allows about 1 msg/s per chat. Resolution: server budget 40 s with a 1 s gap, 202 = "call again", progress saved after every
  message. Concurrency relies on the script lock, because `paperDigestNow` takes the same lock as `triage`.
- SP9 A missing check at exactly AT would false-alarm when Duet is a few minutes late. Resolution: `PAPER_DIGEST_GRACE_MIN` (default 30) (D2).
- SP10 (report only) `Code.gs:44-47` default `GMAIL_QUERY` full-text phrases (`"invitation to review"`) could in theory match a digest body in `sync()`.
  This is unlikely and out of scope. If it happens, add `-subject:"Paper Digest"` to that account's `GMAIL_QUERY` property.

## 9. Decisions for the user

- D1 Timing mechanism: a 5-min `triage` gate at `PAPER_DIGEST_AT` (recommended), or a separate daily trigger (about ±15 min jitter).
- D2 Missing-alert grace: 30 min after AT (≈08:40, March ≈06:15). Use 0 for "exactly at the run".
- D3 Failure alert: on a non-retryable failure or the 2nd failed attempt (recommended), or on every first failure. Once per day per kind (missing/failed).
- D4 Full digest text to the paper bot (convention exception), plain text, link previews off.
- D5 Catch-up window 7 days, oldest first. Older unlabeled digests stay in the inbox untouched.
- D6 First message prefixed `📚 YYYY-MM-DD`. No `(i/N)` numbering.
- D7 Same-date duplicate mails are each sent (no date dedupe).

## 10. Review rubric (risk order)

1. Bot isolation: paper text goes only through `PAPER_BOT_TOKEN`/`PAPER_CHAT_ID`, with no fallback to `TELEGRAM_*` and equal tokens refused (B1–B2). Alerts go only through the CC bot and never contain body/subject.
2. Authorship: Code.gs accepts only messages whose message-level `SENT` is present (not SPAM/TRASH), owner From, to-self, exact subject. The server re-checks owner (exact) and subject date. `OWNER_EMAILS` unset → 503.
3. No duplicate or skipped pieces: progress is saved after every send, resume starts at `p.sent`, `paper:sent` makes a replay a no-op, the label is added only after 200 (T2, T3, T7, T10).
4. Never delete or trash: only `modify` add-label + remove-`INBOX` on that message id, only after 200.
5. Nothing is logged or stored with mail content: meta values hold counts/ids only. Logs hold status/counts only. Error bodies never echo input (T11, R2).
6. Alerts are once per day per kind via `claimMeta`, the key is released on a failed alert, and the alert rule follows D3 (T4–T9).
7. Splitter invariants: chunks are `<= 4000`, non-empty, contain no lone surrogate, preserve content order, and follow the separator/header rules (S2–S12).
8. Timing: gate at `PAPER_DIGEST_AT` KST, `PAPER_DONE_DATE`/`PAPER_RETRY_AT` respected, oldest first, the loop stops at the first failure, there is a 202 loop and a 210 s script budget, and triage's lock behaviour is unchanged.
9. `client.ts` refactor is behaviour-neutral (dev guard order, timeout, never-throw). `client.test.ts` is unchanged and green. The dev guard also covers the paper bot.
10. Wiring/docs: `PUBLIC_PREFIXES`, `STALE_HOURS.paper`, settings row, `.env.example`, README, CLAUDE.md (bullet + convention exception). `npm test` and `npm run typecheck` are green.
