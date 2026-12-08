# Comment cleanup plan (Stage 1)

Request: keep the important comment knowledge in CLAUDE.md, a hook or a test, and remove the excessive comments from the code.
Scope: app/, lib/, components/, scripts/, integrations/google/Code.gs, proxy.ts. 245 non-test source files.
**Excluded because another agent is editing them:** lib/logic/trading-daemon*.ts, scripts/lib/trading-probe*.mjs.
Comment-only change: no code token may change. Verify with `npm run typecheck`, `npm test` and `npm run lint`.

## Facts I verified
- The code comments are mostly good. Most JSDoc gives a non-obvious WHY or an invariant.
- The noise is mainly in the **tags**, not the prose:
  - 45 `ux-advice.md §…` citations
  - 76 `PLAN_*.md §…/Addendum` citations
  - 35 `(phase N)` tags
  - about 8 dated incident or decision notes
  - 1 comment repeated verbatim 5 times
  - 3 stale references (listed under "Spec problems")
- Cross-cutting rules that are repeated in comments and missing from CLAUDE.md:
  - Node 18 compatibility for scripts: stated in 15 file headers.
  - "never log tokens/bodies": stated in 9 files.
  - The dark-mode "no solid slab" rule: stated in 3 files.
  - The `typeof window` server-only guard: used in 10 files and documented nowhere.

## Rules for every edit (the implementer applies these; the reviewer checks them)
- **Delete:**
  - `(phase N)` / `phase 2b:` / `(Post-3 polish)` / `(slice N)` tags
  - `(ux-advice.md §x)`, `(PLAN_X.md §y)`, `(Addendum …)`, `(planner decision n)`, and bare `(§5.7)` citations inside function or inline comments
  - dates and incident narration ("used to", "once hid", "seen 2026-09-28", "owner decision 2026-09-27")
- **Keep:**
  - Exactly one spec pointer **in the file header**, but only where a file implements an external contract or a large spec. Allowed files: lib/carenote/types.ts, lib/carenote/client.ts, lib/logic/carenote.ts, lib/ask/loop.ts, lib/logic/ko-datetime.ts. Write the pointer as `Spec: docs/PLAN_X.md`, with no § number, because § numbers drift.
  - Verified external-API facts with their date: lib/ai/jev.ts:3-7, lib/ask/client.ts:2-4, lib/logic/ask-cost.ts:44-46. These are provenance, not history.
  - Every privacy, security, idempotency or KST comment, and every never-log, never-POST or GET-only note.
  - The `eslint-disable … -- reason` comments.
- If removing a tag leaves `( )`, ` — .` or a dangling colon, fix the punctuation. If nothing meaningful is left, delete the comment.

## A. Edits to code comments (about 50, in priority order)

### A1. Stale or wrong comments (fix first)
| # | file:line | Change |
|---|---|---|
| 1 | proxy.ts:1-8 | Replace with `// Next 16 proxy (formerly middleware). Session-cookie gate for every route outside isPublicPath(); no-op without APP_PASSWORD+SESSION_SECRET; prod+Supabase without them -> 500, never open.` The current comment lists 9 public routes; the code has 18 public paths. |
| 2 | proxy.ts:88-89 | Replace with `// Exclude Next internals and static assets; isPublicPath() handles the rest.` The current list of 4 routes is stale. |
| 3 | app/api/ingest/route.ts:90 | Replace with `/** For the PC collector (scripts/collector.mjs). Bearer-token auth (INGEST_TOKEN). */`. `scripts/push-status.mjs` does not exist. |
| 4 | lib/types.ts:49-50 | Replace with `/** 'agent' tasks are delivered into that project's Claude session by the SessionStart hook (scripts/cc-inbox.mjs). */`. The "in 1d the user still ticks them manually" part is stale. |
| 5 | lib/types.ts:1 | Replace with `// Core data model. Mirrored in supabase/migrations/*.sql and lib/repo/mappers.ts.` |
| 6 | components/memo-panel.tsx:32 | Replace with `/** Max rows shown. */`. The "5 on the old strip" part is stale. |
| 7 | components/paper-submissions.tsx:17 | Replace with `/** Submission history list + add row. */` |
| 8 | components/papers/new-paper-sheet.tsx:17 | Replace with `/** "+ 논문" button + sheet. */` |
| 9 | components/project-progress-list.tsx:17-23 | Replace with `/** Active projects as one activity sentence + one progress bar each, by recency. Rendered inside the header's "⚠ 확인 필요" popover (no card chrome). */` |

### A2. Remove history and incident narration (keep the WHY)
| # | file:line | Change |
|---|---|---|
| 10 | lib/status/git.ts:51-55 | Replace with `// The hourly collector owns rows it wrote; only bootstrap a WSL-only project that has none (overwriting wiped its backlog metrics).` |
| 11 | scripts/collector.mjs:82-84 | Replace with `// Cap concurrency: dozens of parallel wsl.exe calls each hit WSL_TIMEOUT_MS.` |
| 12 | scripts/collector.mjs:88-90 | Replace with `// Set after two consecutive timeouts (WSL hung): the rest of the run fails fast instead of queueing.` |
| 13 | scripts/collector.mjs:170-172 | Replace with `// WSL files are read via the \\wsl.localhost\<distro> share (no wsl.exe spawn). Resolved once per run; null -> wsl.exe.` |
| 14 | components/trading/account-strip.tsx:26-27 | Replace with `// DCA accounts report P&L since the dashboard first saw them, so the strip names that baseline once.` |
| 15 | lib/logic/integrations.ts:59-61 | Delete `— 2026-10: unnoticed for 10 days`. |
| 16 | scripts/lib/trading-summary.mjs:4 | Delete `(owner decision 2026-09-27: "…")`. Keep the allow-list sentence, which is a privacy invariant. |
| 17 | lib/logic/calendar.ts:13-18 | Shorten the end of the comment to `… so it's always the second segment (eventId and the start instant may contain colons).` |
| 18 | lib/logic/ask-cost.ts:21 | Replace `(lead-supplied 2026-10-18)` with `(as of 2026-10-18)`. |

### A3. Remove the duplicate comment (5 places, all the same text)
| 19-23 | app/api/capture/route.ts:48, app/api/google/sync/route.ts:201, app/api/ingest/route.ts:130, app/api/telegram/webhook/route.ts:129, lib/telegram/digest.ts:139 | Delete `// Settings §5.8 연동 상태 rows read this back (PLAN_UX.md decision 3).` The JSDoc of `IntegrationMeta` (lib/logic/integrations.ts:3-5) already lists every writer. Also change that JSDoc: delete `(docs/PLAN_UX.md decision 3)` and add `Read by the settings 연동 상태 rows.` |

### A4. Remove phase tags (each is a mechanical edit of a few words)
| 24 | lib/repo/index.ts:41,108,114,117-118,125,132 | Delete `phase 2 collector`, `(phase 1b)`, `(phase 2b: …)`, `(slice 4)` and `(phase 3: …)`. Keep the rest of each line. |
| 25 | lib/repo/index.ts:144-146 | Delete `— see rubric item 1 in docs/PLAN_1b.md`. |
| 26 | lib/repo/local.ts:216,560,583; lib/repo/supabase.ts:546,574 | Delete `(phase N)` / `, phase 2 collector`. |
| 27 | lib/types.ts:70,186,208 | Delete `, phase 2`, `phase 3, `, `(phase 3, …` and keep the rest. |
| 28 | app/api/cron/daily/route.ts:15-18 | Delete `(phase 2b)` and `— see docs/reviews/plan-advice.md §4 on Hobby's once-per-day cron limit`. |
| 29 | app/api/export/route.ts:8-9 | Delete `See docs/reviews/plan-advice.md §3.` |
| 30 | scripts/cc-inbox.mjs:2-3; scripts/collector.mjs:2; scripts/telegram-setup.mjs:2; integrations/google/Code.gs:2 | Delete `(phase 2a)`, `(Post-3 polish)`, `(phase 2b)` and `(phase 3)`. |
| 31 | lib/create-note.ts:2; lib/telegram/{digest,client,format}.ts:1; lib/google/sync.ts:1; lib/logic/review-mail.ts:1; lib/logic/status-diff.ts:4; lib/logic/capture.ts:101; lib/logic/dates.ts:140; lib/logic/progress.ts:27; app/actions/notes.ts:58; app/api/telegram/webhook/route.ts:78; app/actions/reviews.ts:47 | Delete `(phase N)`. |

### A5. Remove spec and review citations
| 32 | Every file under components/ that cites `ux-advice.md §`, `PLAN_HOME2.md §` or `planner decision`: checklist-panel, dday-chip, deadline-list, home/{home-lanes,lane-card,paper-lane,queue-lane,status-warn-chip,week-strip}, memo-board, nav, palette/{command-palette,shortcut-sheet}, paper-board, project-card, project-edit-form, projects/{copy-path-button,next-action-editor,project-edit-sheet,project-row,status-pill-select}, settings/integration-row, status-panel, tag-manager, task-board, ui/{button,card,chip,sheet,skeleton,toast} | Delete the parenthetical citation only. Where nothing is left (for example queue-lane.tsx:12 and shortcut-sheet.tsx:15), keep just the noun phrase. |
| 33 | components/command-calendar.tsx:494,581,726-727,779,816 | Delete `(PLAN_CARENOTE.md …)`, `Addendum A1` and the bare `§5.7`. |
| 34 | lib/logic/carenote.ts:7,12,36,79,111-112,147,206,216,223 | Delete the citations. Keep line 1 as the header pointer `Spec: docs/PLAN_CARENOTE.md`. |
| 35 | app/actions/carenote.ts:3,65-67; components/carenote/{care-day-section,care-history-panel,care-month-calendar,care-param-form,care-record-editor}.tsx | Delete the citations. **Keep** the 400-day API maximum fact at app/actions/carenote.ts:65-67. |
| 36 | lib/logic/{calendar.ts:4,8,24; review-mail.ts:6,84; review-candidates.ts:2,65; home.ts:12,55,110; papers.ts:44,71,94; notes.ts:45; palette.ts:1; palette-index.ts:12; progress.ts:64; review-candidates.ts:119; integrations.ts:18; dates.ts:103,129; capture.ts:86}; lib/types.ts:201; app/actions/{calendar.ts:9; reviews.ts:87,108; papers.ts:81}; app/privacy/page.tsx:2 | Delete the citations. |
| 37 | lib/types.ts:201-204 | Shorten to `// 'revision': editorial decision letter on the owner's paper; 'completed': journal thank-you after a submitted review.` This duplicates review-mail.ts:6-8, which keeps the full text. |
| 38 | lib/ask/{loop,run,tools,propose,title}.ts:1; lib/logic/{ax-*,waiting,weekly-review,work-announce,mail-triage,work,routines}.ts:1; lib/google/calendar*.ts; lib/telegram/{ax,evening}.ts:1; integrations/google/Code.gs:176 | Change `(docs/PLAN_X.md §n)` to nothing in function comments. In a file header, use the single `Spec: docs/PLAN_X.md` form (no §) only if it is one of the files allowed under "Keep" above. |

### A6. Node 18 headers (only after the B1 rule is in CLAUDE.md)
| 39 | Headers of 15 scripts that say `Plain JS, Node >=18.` (scripts/lib/*.mjs, routine-count.mjs, telegram-setup.mjs, cc-inbox.mjs:6-7, collector.mjs:3) | Delete only that prefix and keep the rest of the line. **Keep** cc-inbox.mjs:38-39 and collector.mjs:29-30, shortened to `// Node 18 (WSL): no import.meta.dirname/filename.`, because they sit exactly where someone would reach for those APIs. Keep env.mjs:1 unchanged; it is the source of the rule. |

### A7. Shorten the repeated dark-mode comment (3 places)
| 40-42 | components/dday-chip.tsx:3-4, components/project-card.tsx:25-26, components/status-panel.tsx:9-10 | Replace each with `// Dark: 3px left border + tinted text, never a solid fill (CLAUDE.md UI rule).` |

Do not touch (I checked these and they are worth keeping as written):
- Code.gs:4-29 (the property docs are user setup instructions)
- review-mail.ts ordering comments
- market-brief.ts:1-11 (the allow-list contract)
- require-user.ts:1-4
- the cc-inbox usage block
- the backlog.mjs JSDoc
- command-calendar.tsx:147-150 (StrictMode reasoning)
- sync route race comments (244-245, 286, 293)
- lib/types.ts:281

## B. CLAUDE.md changes (+10 lines, about -3 lines net of trims)

**Add** a section after `## Conventions`, with this exact text:
```
- Comments state WHY/invariants only — no change history, dates, phase tags, or `ux-advice.md §`/`PLAN §`/review citations
  (design rationale lives in docs/; a file implementing a spec may carry one `Spec: docs/PLAN_X.md` header line).
- Never log tokens, mail/event bodies, memo text or message content — HTTP status/ids only. Mail snippets <= 300 chars with
  attachment names stripped before they reach storage, Jev, Claude or Telegram.
- Server-only modules start with `if (typeof window !== 'undefined') throw new Error('<path> is server-only')`.
- Collector/hook scripts (`scripts/collector.mjs`, `cc-inbox.mjs`, `routine-count.mjs`, `scripts/lib/*.mjs`) must run on WSL's
  Node 18: no `import.meta.dirname/filename`, `--env-file`, TS stripping or import attributes; env via `scripts/lib/env.mjs`.
  `.mjs` copies of app logic (`status-items.mjs`, `trading-probe.mjs`) change together with their TS source + a parity test.
- UI: dark mode never fills a solid color slab (3px left border + tinted text); relative time via `relTime` (never raw
  hours), absolute dates `M월 D일`. Each integration writes `app_meta integration:<name>` (read by settings 연동 상태).
```
**Trims and fixes** in CLAUDE.md:
- **L47-48:** the list "every route except `/login`, `/api/capture`, `/api/ingest`, `/api/cron/*`, and static assets" is stale; proxy.ts:13-34 has 18 public paths. Replace it with "every route outside `isPublicPath()` in `proxy.ts` (login, legal pages, bearer-token APIs, PWA assets)".
- **L99:** `email-OTP auth` → `app-password auth`. It currently contradicts the Auth section at L39-43.
- **L96-98:** delete "— in 1d the user still ticks them manually from the checklist's 에이전트 tab". Phase 2a delivers these tasks.
- **L87-89:** change to "Setup scripts (`db:*`, `telegram:setup`) run with `node --env-file=.env.local --experimental-strip-types …`; collector/hook scripts load `.env.local` themselves (plain `node`)."

## C. Rules better enforced by a test, lint rule or hook (not implemented; hooks need user approval)
1. **Test:** every `app/api/**/route.ts` that calls `checkBearer` matches `isPublicPath`, and no session route does. The comment lists have already drifted (A1 #1-2, the CLAUDE.md L47 fix).
2. **Static test:** every exported function in `app/actions/*.ts` calls `requireUser()` before any repo access. Today this rule is enforced only by comment and CLAUDE.md.
3. **ESLint `no-restricted-imports`:** in `'use client'` files and `lib/logic/**`, block `node:fs`, `lib/repo/{local,supabase}`, `next/*` and `react` (react only in logic). Alternatively, replace the 10 `typeof window` guards with `import 'server-only'` (vitest needs a resolve alias).
4. **Test:** scan the Node-18 scripts for `import.meta.dirname|filename`, ` with { type`, and imports of `.ts` files. Optionally add a CI step that runs `node18 --check`.
5. **Parity tests** for every `.mjs` mirror (status-items ↔ lib/status, trading-probe ↔ trading-daemon), looping over both modules as `lib/logic/trading-alert.test.ts:3-11` does.
6. **Test:** every command that `parseCommand` routes (lib/telegram/format.ts:365) appears in the `scripts/telegram-setup.mjs` command list. Today CLAUDE.md has to remind people to rerun setup.
7. **Comment-hygiene check** (a test, or a PostToolUse hook that only warns) that flags `\(phase \d`, `ux-advice\.md §`, `Addendum`, `planner decision` in comments, so the noise does not grow back.
8. **Low priority, lint warn only:** `new Date(` in `lib/logic/**` outside dates.ts (19 occurrences), to back the KST rule.

## Spec problems (stale references found during the audit)
- proxy.ts:2-3 and :88-89: the allow-list in the comments disagrees with `isPublicPath` (proxy.ts:13-34). Fix: A1 #1-2.
- app/api/ingest/route.ts:90 points at `scripts/push-status.mjs`, which does not exist. Fix: A1 #3.
- CLAUDE.md:47-48 (stale allow-list), :99 ("email-OTP"), :96-98 (the 1d manual-tick note) are stale. Fix: the trims in section B.
- lib/types.ts:49-50 still describes phase 1d behavior. Fix: A1 #4.

## Review rubric (in order of risk)
1. The diff contains comment lines only. Check with `git diff -U0 | grep '^[-+]' | grep -vE '^[-+]\s*(//|\*|/\*|\{/\*|$)'`, which must print only the file headers. Then `npm run typecheck`, `npm test` and `npm run lint` must all pass.
2. No privacy, security, idempotency, never-log, GET-only or KST comment was removed. Grep the removed lines for `never|log|token|secret|KST|UTC|idempot|atomic|server-only`.
3. No trading-daemon* or trading-probe* file was touched. No .csv/.xlsx/.docx/.pdf file was touched.
4. The section B text was added to CLAUDE.md before the A6/A7 header trims, and CLAUDE.md grew by 12 lines or fewer net.
5. The stale items are fixed: proxy.ts comments, ingest:90, types.ts:49-50, CLAUDE.md L47/L96-99.
6. Afterwards, `grep -rnE '\(phase [0-9]|ux-advice\.md §|planner decision|Addendum' app lib components scripts proxy.ts` (excluding tests) returns 0 hits, apart from the allowed `Spec:` headers.
7. No comment is left with dangling punctuation such as `()`, ` — .` or a trailing `:`.
8. The verified API facts are kept: jev.ts:3-7, ask/client.ts:2-4, ask-cost.ts:44-46.
9. `eslint-disable` comments are unchanged.
10. Code.gs: only the header tags changed. The property docs (L13-28, L178-181) are intact.

---

# C-impl: approved mechanical checks (Stage 1 plan)

The user approved four checks: C1, C2, C3 and the C7 warning hook. All test detection works on **AST nodes or runtime behavior, never on comment text**, so the comment edits still in progress cannot break the tests.
I prototyped the C1 and C2 detection in the scratchpad against HEAD 6d80ace; the results are given under each check.

## What I verified (HEAD 6d80ace)
- There are 17 `app/api/**/route.ts` files and no `route.ts` outside `app/api`.
- Machine-auth routes (14):
  - 13 call `checkBearer(`: agent-inbox, agent-inbox/done, agent-inbox/status, capture, collector/config, cron/daily, cron/evening, google/mail-triage, google/sync, google/waiting, ingest, routine/count, trading/brief.
  - 1 calls `constantTimeEqual(` on a header secret: telegram/webhook.
- Session routes:
  - `export` calls `requireUser()`.
  - `status` and `version` call neither, so they rely on proxy.ts alone.
- I ran `proxy()` with `APP_PASSWORD` and `SESSION_SECRET` stubbed and a `new NextRequest('http://localhost'+path)`:
  - public paths return 200 with `x-middleware-next: 1`;
  - protected paths return 307 with `location: /login?next=…`;
  - this works in vitest's node environment without changing proxy.ts.
- `app/actions`: 12 files start with `'use server'`. `revalidate.ts` does not, so it is not an action module. Every exported function is an `export async function` declaration; there are no `export const` actions.
  - My prototype check passes all but two: they are either `await requireUser()` as the first statement, or a single `return X(...)` to a guarded sibling (`toggleDeadlineDoneAction`, `assign/sendNoteToProjectAction`, `toggleTaskDoneAction`).
  - The two that fail are `auth.ts` `loginAction` and `logoutAction`, which is why they get an allow-list.
- `.mjs` copies of TS logic:
  - `scripts/lib/status-items.mjs`: `sortStatusItems` ↔ `lib/status/types.ts`, `staleness` ↔ `lib/logic/staleness.ts`, and `buildStatusItems` ↔ the code inside `lib/status/gitStatus` (that code has side effects, see P5).
  - `scripts/lib/trading-market.mjs`: `FORBIDDEN_KEY` and `stripForbiddenKeys` ↔ `lib/logic/market-brief.ts`.
  - Already parity-tested: `trading-alert` (see `lib/logic/trading-alert.test.ts:8-11`).
  - Owned by trading-impl, do not touch: `trading-probe` ↔ `trading-daemon`.
  - Not importable: `collector.mjs` runs its main code when imported, so it is out of scope.
- Hook output format:
  - A non-blocking message for Claude is **exit 0 plus stdout JSON** `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"…"}}`.
  - The repo already uses the same shape for UserPromptSubmit (`scripts/lib/cc-hook.mjs:90`), and that hook works in practice.
  - Do not use the alternatives:
    - plain stderr with exit 0 never reaches Claude;
    - exit 2 or `decision:"block"` are reported as errors or blocks;
    - `systemMessage` shows to the user, not to Claude, so leave it out.
  - Double-check against https://code.claude.com/docs/en/hooks (PostToolUse output). Verification step V3 below confirms it live.
- Detector prototype: I ran the C4 regex set over the 245 tracked non-test files in about 0.15 s. On today's tree it hits only the excluded `trading-daemon.ts:21`, once the two exemptions below are applied:
  - lines containing `verified` (API provenance);
  - "Owner decision: …" as a WHY statement, which is why `owner decision` is not in the pattern set.

## C1. Every machine route is public, and every session route is protected
**File:** `lib/auth/route-auth.test.ts`
**Helper:** `routeFiles()` lists `app/api/**/route.ts` with `fs.readdirSync(…, {recursive:true})`. Tests run on Node 24, so this is fine.

Route URL = `'/api/' + dir`, with:
- `(group)` segments dropped;
- `[x]` and `[...x]` replaced by `x`.

`classify(file)`: parse with `ts.createSourceFile` and walk `CallExpression` nodes whose callee identifier text is in:
- `{checkBearer, constantTimeEqual}` → `'machine'`;
- `{requireUser}` → `'session'`;
- neither → `'proxy-only'`.

Comments are never AST nodes, so they cannot affect this.

`PROXY_ONLY = new Set(['/api/version'])`: routes that are knowingly protected only by the proxy. `/api/status` too, unless P1 is fixed first.

| Test name | Assertion |
|---|---|
| `every machine-auth route passes the proxy without a cookie` | `proxy(req)` → status 200 and `x-middleware-next` === '1' |
| `every session route redirects to /login without a cookie` | 307 and `location` starts with `/login?next=` |
| `every route is machine, session, or listed in PROXY_ONLY` | a route classified proxy-only that is not in the set fails, with the message "add requireUser() or list it in PROXY_ONLY" |
| `PROXY_ONLY has no stale entries` | each entry exists and is classified proxy-only |
| `no isPublicPath /api prefix is stale` | AST of proxy.ts: inside `function isPublicPath`, collect string literals that are `startsWith(…)` arguments or `=== …` operands and begin with `/api/`. Each must be a prefix of at least one machine route. |
| `a session route never sits under a public prefix` | covered by the session-route test (catches `/api/capture-x`-style collisions, see P3) |

Setup: `vi.stubEnv('APP_PASSWORD','pw'); vi.stubEnv('SESSION_SECRET','s'.repeat(32))`; call `vi.unstubAllEnvs()` in `afterAll`. Make sure NODE_ENV is not `production`, which vitest already sets to `test`.

## C2. Every server action calls `requireUser()` first
**File:** `lib/auth/actions-auth.test.ts` (TypeScript compiler API, no runtime import).

1. For each `app/actions/*.ts` (excluding `*.test.ts`) whose first statement is the `'use server'` directive:
   - Collect the exported statements.
   - `FunctionDeclaration` with the `export` modifier → candidate.
   - Type, interface and `export type {…}` → ignore.
   - **Any other export form** (`export const`, `export {x}`, `export default`) → fail with "unsupported export form in a 'use server' file". This keeps the static check sound.
2. `guarded(fn)` = the first body statement is an `ExpressionStatement` holding `AwaitExpression(CallExpression(Identifier 'requireUser'))`.
3. `delegates(fn)` = the body is exactly one `ReturnStatement` whose expression (with optional `await`) is a call to an `Identifier` naming another exported function in the same file that is itself ok. Track a visited set so cycles count as not ok.
4. `ALLOW = { 'auth.ts': ['loginAction', 'logoutAction'] }`.

| Test name | Assertion |
|---|---|
| `every exported server action awaits requireUser() first or delegates to one that does` | the list of failures, as `file:function`, is `[]` |
| `allow-list entries exist and are really unguarded` | each ALLOW entry is an exported function and is not guarded, so a stale entry fails |
| `'use server' files export only async function declarations` | see the "any other export form" rule in step 1 |
| `detector sanity` | inline fixture strings: guarded → ok; `requireUser()` without `await` → fail; `requireUser` as the second statement → fail; a delegation chain → ok; a delegation cycle → fail; a comment `// await requireUser()` alone → fail |

## C3. Parity tests for the `.mjs` copies
**File:** `lib/logic/mirror-parity.test.ts`. It is a TS file so it can import both `@/…` modules and `../../scripts/lib/*.mjs`, following the pattern in `trading-alert.test.ts`.

| Test name | Inputs | Expected |
|---|---|---|
| `sortStatusItems: same order as lib/status/types` | every permutation of 5 items with severities [critical, warn, warn, info, ok] and distinct ids (120 permutations) | the id order matches between the two modules, including stable ties |
| `staleness: same bucket as lib/logic/staleness` | today `2026-12-08`; lastCommitAt = null, plus for each offset 0..30 days back and 1 day ahead both the date-only form and the `…T23:30:00+09:00` form | equal; boundary spot checks: 7 days → fresh, 8 → quiet, 21 → quiet, 22 → stale |
| `FORBIDDEN_KEY: same regex` | — | `.source` and `.flags` are equal |
| `stripForbiddenKeys: same output on inputs without "accounts"` | nested fixture: `{a:{amount:1, x:[{qty:2, y:3}]}, 평가:1, ok:{holding:1, z:'s'}}` plus 5 random nested objects from a seeded generator over key pool [amount, qty, value_krw, balance, holding, weight, pnl, 평가, 수량, 금액, name, x, y, z] | deep-equal |
| `stripForbiddenKeys: "accounts" divergence is deliberate` | `{accounts:{total_krw:1}, x:1}` | TS keeps `accounts` and its forbidden-looking children are still stripped recursively (so `total_krw` survives because it is not forbidden); the mjs copy drops `accounts`. Assert both explicitly, see P4. |
| `buildStatusItems git part` | **only if P5 is approved** | otherwise skip, and do not write a weaker golden-string test |

`trading-probe` ↔ `trading-daemon`: do not touch them in this change (trading-impl owns them). Once trading-impl is done, add one `describe.each` over both modules, as recommended in the earlier review.

## C4. Comment-hygiene warning hook (PostToolUse on Edit|Write|MultiEdit)
**Files:**
- `scripts/lib/comment-hygiene.mjs`: the logic, with no side effects.
- `scripts/comment-hook.mjs`: the command-line entry point.
- `scripts/lib/comment-hygiene.test.mjs`: the tests.

Plain JS, Node 18-safe: no `import.meta.dirname`, no import attributes, no network, no `--env-file`.

**Functions in `scripts/lib/comment-hygiene.mjs` (all exported):**
- `inScope(relPath: string): boolean`
  - Normalize `\` to `/` first.
  - True when the path matches `^(app|lib|components|scripts)/…\.(ts|tsx|mjs|js)$` or equals `proxy.ts`, and is not a `.test.` file, not under `node_modules/` or `.next/`, and not `scripts/lib/comment-hygiene*` or `scripts/comment-hook.mjs`.
- `commentLines(text: string): string[]`
  - A line whose trimmed start is `//`, `/*`, `*` or `{/*` counts in full.
  - Otherwise only the part after the first ` // `, with spaces on both sides so URLs are not caught.
  - Misses are acceptable; this is only a warning.
- `citationHits(text: string): Array<{rule: string, line: string}>`
  - Skip lines matching `^\s*(//|\*)\s*Spec: docs/PLAN_[A-Z0-9_]+\.md\s*$`.
  - Rules:
    - `spec-section` `/§/`
    - `plan-doc` `/\bPLAN_[A-Z0-9_]+(\.md)?\b/`
    - `review-doc` `/\b(ux|plan)-advice(\.md)?\b|docs\/reviews\//`
    - `phase-tag` `/\bphase[ -]?[0-9][a-d]?\b|\bPost-3 polish\b|\(slice [0-9]+\)/i`
    - `addendum` `/\bAddendum\b/`
    - `decision-note` `/\bplanner decision\b|\blead-supplied\b|\bper (review|advice)\b/i`
    - `dated-note` `/\(\s*(seen |since )?20\d\d-\d\d(-\d\d)?\b|(^|[\s(])20\d\d-\d\d(-\d\d)?:\s/`, not applied to lines containing `/verified/i`
- `newHits(before: string, after: string)`
  - Compare multisets keyed by `rule + '\u0000' + line.trim()`.
  - Return the hits in `after` beyond their count in `before`.
- `advisory(relPath, hits): string | null`
  - Return null when `hits` is empty.
  - Otherwise return the JSON string `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"comment-hygiene (advisory): <relPath> gained citation-style comment(s): [<rule>] <line ≤100 chars> (max 3, then +n more). CLAUDE.md Conventions: comments state WHY/invariants only — drop §/PLAN/review/phase/date tags (allowed: one 'Spec: docs/PLAN_X.md' header, dated 'verified' API notes)."}}`

**CLI `scripts/comment-hook.mjs`:**
1. Read stdin with `for await (const c of process.stdin)`, as `cc-inbox.mjs:56` does.
2. Parse `{tool_name, tool_input, cwd}`.
3. `root = process.env.CLAUDE_PROJECT_DIR || cwd`. Set `rel = path.relative(root, tool_input.file_path)`; if `rel` starts with `..` or is absolute → exit 0 silently.
4. `!inScope(rel)` → exit 0 silently.
5. Choose before/after:
   - `Edit`: before = `old_string`, after = `new_string`.
   - `MultiEdit`: join every `edits[i].old_string` for before and every `new_string` for after, with `\n`.
   - `Write`: after = `content`; before = `spawnSync('git', ['-C', root, 'show', 'HEAD:' + rel.replace(/\\/g,'/')], {encoding:'utf8', timeout:1500})` stdout when status is 0, else `''`.
6. Skip when after is longer than 512 KB.
7. Print `advisory()` when it is not null.
8. Wrap **everything** in try/catch → exit 0 and print nothing on any error. Always `process.exit(0)`.

**Tests `scripts/lib/comment-hygiene.test.mjs`:**

| Test | Input | Expected |
|---|---|---|
| inScope true | `lib/x.ts`, `components\\a.tsx`, `proxy.ts`, `scripts/lib/a.mjs` | true |
| inScope false | `docs/PLAN.md`, `lib/x.test.ts`, `scripts/comment-hook.mjs`, `scripts/lib/comment-hygiene.mjs`, `node_modules/a.ts`, `app/globals.css` | false |
| each rule fires | one comment line per rule, e.g. `// foo (phase 2b)`, `/** x (ux-advice.md §5.1) */`, `// Addendum A`, `// (seen 2026-09-28)`, `// 2026-09-27: decided` | the matching rule |
| not in a comment | `const s = 'phase 2 §3';` / `fetch('https://x/2026-10-01')` | `[]` |
| exemptions | `// Spec: docs/PLAN_AX.md`, `// Verified live 2026-10-18: Haiku …`, `// Owner decision: weeks run Sun-Sat`, `/** '2026-07-31' -> '7월 31일' */` | `[]` |
| newHits only reports additions | before = `// a (phase 2)`, after = the same plus `// b (phase 3)` | 1 hit (b) |
| newHits after deletion | before has the tag, after does not | `[]` |
| advisory | null for `[]`; with 5 hits, valid JSON with `hookEventName` === 'PostToolUse', 3 lines listed and `+2 more` | |
| CLI end-to-end (spawnSync `node scripts/comment-hook.mjs`) | (a) Edit JSON adding `// x (phase 9)` to `<root>/lib/x.ts` with `CLAUDE_PROJECT_DIR` = repo; (b) the same path under `docs/`; (c) stdin `not json` | (a) exit 0 and stdout parses to an additionalContext containing `phase-tag`; (b) and (c) exit 0 with empty stdout |
| CLI speed | case (a) | finishes in under 1 s wall time (loose bound) |

**Hook settings for the lead to register in `.claude/settings.json` (project).** This is the absolute-path form, matching the hooks already in the user's `~/.claude/settings.json`:
```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit",
        "hooks": [
          {
            "type": "command",
            "command": "node \"C:/Users/기덕/Desktop/Work/personal-dashboard/scripts/comment-hook.mjs\"",
            "timeout": 5
          }
        ]
      }
    ]
  }
}
```
For a machine-independent version, use `"command": "node \"$CLAUDE_PROJECT_DIR/scripts/comment-hook.mjs\""`. Only switch to it after V3 passes with it, because how variables expand on Windows depends on which shell runs the hook.

**Verification (the implementer runs V1-V2; the lead runs V3 after registering):**
- V1: `npm test` passes, including all the new files; `npm run typecheck` passes.
- V2: run `echo '{"tool_name":"Edit","cwd":"<repo>","tool_input":{"file_path":"<repo>/lib/x.ts","old_string":"","new_string":"// y (phase 9)"}}' | node scripts/comment-hook.mjs`. Expect one JSON line and exit code 0.
- V3: in a session, Edit any `lib/` file to add `// tmp (phase 9)`. Confirm the advisory text reaches Claude's context and that the edit was not blocked. Then revert.

## Spec problems found while planning C-impl
- **P1 (major, security rule):** `app/api/status/route.ts:8-9` calls `getRepo()` without `requireUser()`, so only the proxy protects it. That breaks the defense-in-depth rule at `lib/auth/require-user.ts:1-4` ("a matcher change can silently remove proxy coverage"). Fix: add `await requireUser()` with the same try/catch → 401 that `app/api/export/route.ts:11-15` uses. Until then, list it in PROXY_ONLY. This is a code change and needs the lead's approval.
- **P2 (minor, dead code):** in `proxy.ts`, `isPublicPath` includes `'/login'` and returns early, so the `pathname === '/login'` branch below it (redirect a signed-in user to `/`) never runs. Fix: move the `/login` check above `isPublicPath`. This is outside C-impl; report only.
- **P3 (minor):** the public prefixes use `startsWith` without a trailing `/`, so `/api/capture` would also make a future `/api/capture-x` public. The C1 session-route test catches this the first time such a route is added. No change now.
- **P4 (confirm):** `stripForbiddenKeys` allow-lists `accounts` in TS (`market-brief.ts:23`) but not in `scripts/lib/trading-market.mjs:42-48`. This looks deliberate, since the PC fallback never sends accounts. C3 fixes the current behavior in a test; confirm it is intended.
- **P5 (optional refactor):** `buildStatusItems` (status-items.mjs:36-72) duplicates the item-building code inside `lib/status/git.ts` `gitStatus`, which has side effects. Extracting a pure `gitActivityItems(projects, activities, today)` into `lib/logic/git-items.ts` would make real parity testable. This is a code change in a file that has just had its comments edited, so do it only with approval and after the comment work is committed.

## C-impl review rubric (in order of risk)
1. C2 really parses the AST. A fixture with `// await requireUser()` as a comment must fail, and `requireUser()` without `await` must fail.
2. C1 runs the real `proxy()`, and the env stubs are restored afterwards. No test leaks `APP_PASSWORD` into other test files (check that `vi.unstubAllEnvs` runs).
3. Every test is independent of comment text: grep the new tests for `getFullText`, `//` matching or `includes('requireUser')` on raw source. There should be none, except the inline hook fixtures.
4. The hook always exits 0, never writes to stderr in normal use, prints nothing for out-of-scope files or bad input, and makes no network call. Node 18 check: no `import.meta.dirname`, no `with {type:}`.
5. The hook flags only **new** hits. Editing an already-tagged line without adding a tag gives no output.
6. The PROXY_ONLY and ALLOW lists are minimal and their stale-entry tests exist.
7. The parity tests import the real modules, not copies, and the `accounts` divergence is asserted on both sides.
8. No edits to `trading-daemon*` or `trading-probe*`, to `.claude/settings*.json` (the lead registers the hook), or to data files.
9. `npm test`, `npm run typecheck` and `npm run lint` pass. Report the total test count before and after.
10. CLAUDE.md gets at most one line pointing to the hook and the tests, if the lead wants that.
