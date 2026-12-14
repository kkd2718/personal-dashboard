# Drive summary export — plan

Goal: twice a day, overwrite ONE Google Doc in the main account's Drive with a compact Korean summary
of the dashboard state (system of record) so the Claude Duet assistant can read it through its Drive connector.
Flow: Apps Script `exportSummary()` (main account only, `WRITE_SUMMARY=true`) -> `GET /api/google/summary`
(bearer `GOOGLE_SYNC_TOKEN`) -> JSON `{ ok, text }` -> `DocumentApp...getBody().setText(text)`.

## 0. Verified facts / ambiguities

Verified in code:
- `app/api/google/waiting/route.ts:10-20` is the auth template: `checkBearer(request, process.env.GOOGLE_SYNC_TOKEN)`,
  `missing-config` -> 503, `unauthorized` -> 401, `dynamic = 'force-dynamic'`.
- `proxy.ts:8-20` `PUBLIC_PREFIXES`; `lib/auth/route-auth.test.ts:113-118` has an explicit path list that must grow.
- Repo has `listProjects/listTasks/listDeadlines/listReviews/listPapers/getMeta/listMetaByPrefix/setMeta` (`lib/repo/index.ts:37-119`).
- Waits: `loadWaiting` (`lib/waiting-data.ts:8`), `openWaitingList` (`lib/logic/waiting.ts:124`), `WaitingItem.match.from`
  may be an email/domain; `reply` holds `from/subject/snippet` (must never be rendered).
- Project detail: `listMetaByPrefix(PROJECT_DETAIL_META_PREFIX)` + `detailsByProjectId` (`lib/logic/project-detail.ts:51`);
  `projectDueFromDetails(projects, detailById, resolved, today)` (`:190`) is pure; resolved key `RESOLVED_PROJECT_ITEMS_META_KEY`.
- Deadlines: `upcoming(deadlines, reviews, today, horizonDays)` (`lib/logic/upcoming.ts:24`) includes ALL overdue, invited+accepted reviews.
- Papers: `paperLaneGroups(papers, today)` (drops published > 90d) + `paperCardLine` (`lib/logic/papers.ts:84,99`), `PAPER_STAGE_LABEL`.
- Dates: `dday`, `ddayLabel`, `absoluteDateLabel` (`10월 15일 (목)`), `kstDateTime(iso).time`, `relTime`, `todayKST` (`lib/logic/dates.ts`).
- Trading: `TRADING_PROJECT_ID = 'p-trading-system'` (`lib/logic/trading.ts:8`). Local data has 2 projects with subgroup `재테크`
  (`p-trading-system`, `p-quant-lab`), 18 projects total. Production counts unknown (Supabase) -> caps below are required.
- Code.gs uses CalendarApp/GmailApp/SpreadsheetApp only (`Code.gs:294`); no DriveApp/DocumentApp yet -> new OAuth scope prompt.
- Code.gs is being edited on `fix/calendar-mirror-dupes` (writeDeadlines_ dedupe, ~92 lines, not touching `teardown`/header).

Ambiguities resolved here (defaults; user may override, see §9):
- Agent tasks: one count line only. Counterpart of a wait: domain only. Routines: not included.
- Trading exclusion: drop every project with `id === TRADING_PROJECT_ID || subgroup === '재테크'` and everything linked to it.
- Doc location: created in Drive root (Docs scope only); user moves it once (id survives moves). No folder property.

## 1. Files

| File | Change |
|---|---|
| `lib/logic/private-tag.ts` (new) | export `PRIVATE_IN_BODY`, `PRIVATE_TAG`, `isPrivateText(s)` — moved from `lib/ask/tools.ts:337-338` |
| `lib/ask/tools.ts` | import the two regexes from `private-tag.ts` (delete local copies; no behaviour change) |
| `lib/logic/drive-summary.ts` (new) | pure renderer + helpers (§2) |
| `lib/logic/drive-summary.test.ts` (new) | §7 |
| `lib/drive-summary-data.ts` (new) | `loadSummaryInput(repo, today, nowIso)` — the only repo reads (§3) |
| `lib/drive-summary-data.test.ts` (new) | fake repo tests (§7) |
| `app/api/google/summary/route.ts` (new) | GET, bearer, JSON (§4) |
| `proxy.ts` | add `'/api/google/summary'` to `PUBLIC_PREFIXES` |
| `lib/auth/route-auth.test.ts` | add `'/api/google/summary'` to the `it.each` public list |
| `lib/logic/integrations.ts` | `STALE_HOURS.summary = 13` (+ writer list in the doc comment) |
| `app/(main)/settings/page.tsx` | read `integration:summary`; render row `Drive 요약` only when non-null (same pattern as `work`) |
| `integrations/google/Code.gs` | §5 (after the calendar-dedupe branch lands — §8 P2) |
| `integrations/google/README.md` | new section `## Drive 요약 내보내기 (선택, main 계정만)` (§6) |
| `CLAUDE.md` | one bullet under Machine APIs (§6) |

No new env var, no migration, no new meta keys except `integration:summary`.

## 2. Pure renderer — `lib/logic/drive-summary.ts`

First line: `// Spec: docs/plans/drive-summary.md`. Framework-free; imports only `lib/types`, `lib/logic/*`.

```ts
export const SUMMARY_HORIZON_DAYS = 14;
export const SUMMARY_MAX_CHARS = 30_000;

export interface DriveSummaryInput {
  today: string;   // 'YYYY-MM-DD' KST
  nowIso: string;  // generation instant
  // null = that read failed -> section renders FAILED_LINE, never "없음"
  projects: Project[] | null;
  tasks: Task[] | null;
  deadlines: Deadline[] | null;
  reviews: ReviewJob[] | null;
  papers: Paper[] | null;
  waiting: WaitingItem[] | null;
  details: Record<string, ProjectDetail> | null;   // by project id
  resolved: ResolvedProjectItems | null;           // null also when simply absent (not an error)
}

export function excludedProjectIds(projects: Project[]): Set<string>;
  // id === TRADING_PROJECT_ID || subgroup === '재테크' (archived ones included in the set)
export function scrubText(s: string, max = 120): string;
export function counterpartLabel(from: string | undefined | null): string | null;
export function renderDriveSummary(input: DriveSummaryInput): string;
```

`scrubText` (applied to EVERY free-text value rendered — titles, names, nextAction, focus, next, blockers, journal):
1. `https?://\S+` -> its host only (`new URL` in try; on failure drop the token).
2. emails `[\w.+-]+@([\w-]+(?:\.[\w-]+)+)` -> the domain (group 1).
3. `\s+` (incl. newlines) -> one space, trim (a multi-line title can never forge a `##` heading or a list item).
4. clip to `max` chars, ending with `…`.

`counterpartLabel(from)`: contains `@` -> lowercase domain after the last `@` (strip trailing `>`); else matches a bare domain
(`/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i`) -> lowercase it; else null (a personal name is never rendered).

Item drop rules (before rendering, all sections): drop when `isPrivateText(text)`; drop when `projectId` (task/deadline/wait/paper
`projectId`, due-checklist `projectId`) is in `excludedProjectIds`; when `projects === null`, drop every item with a
non-null `projectId` (fail closed — see T14).

### Exact output format

Plain text with markdown syntax (stays readable as a Google Doc body). Section order and headings are FIXED; every
heading is always present. Empty section -> `- 없음`. Failed read -> `- (불러오기 실패 — 이 섹션은 최신이 아님)`.
List cap per subsection: N lines then `- 외 K건`. Line order is deterministic (sort keys listed). Output ends with `\n`.
If the result exceeds `SUMMARY_MAX_CHARS`, cut at the last `\n` before the limit and append `… (잘림)\n`.

Header:
```
# Command Center 요약
생성: {absoluteDateLabel(today,today)} {kstDateTime(nowIso).time} KST
자동 생성 문서 — 하루 2회 통째로 덮어씀. 여기서 고치지 말고 대시보드에서 고칠 것.
```

1. `## 1. 마감 (14일 이내 · 지난 것 포함)` — `upcoming(deadlines, reviews, today, 14)` minus review items whose
   review id is the `reviewId` of any deadline (done or not, same as `deadlinesForCalendar`). Sort as `upcoming` (date, time).
   Line: `- {ddayLabel} · {absoluteDateLabel(due)}{ dueTime ? ' '+dueTime : ''} · {kindLabel} · {title}`. Cap 30.
   `kindLabel`: paper 논문, review 리뷰, grant 과제, thesis 학위, interview 면접, date 일정, personal 개인, other 기타
   (define in this file; do not import `components/checklist-panel.tsx`).
2. `## 2. 내 할 일` — tasks with `assignee !== 'agent'` and `status !== 'done'`. Subsections, each always present:
   - `### 지난 기한` (due < today; sort due asc, title), `### 오늘`, `### 14일 이내` (today < due <= today+14),
     `### 진행 중 (기한 없음)` (status doing, no due), `### 할 일 (기한 없음)` (todo, no due; sort `sort` asc, title; cap 15),
     `### 15일 이후` (count only: `- {n}건`, or `- 없음`). Other subsection caps 20.
   - Task line: `- [{projectShortName}] {title}{ due ? ' · ' + ddayLabel + ' ' + absoluteDateLabel(due) : '' }{ doing ? ' · 진행 중' : '' }`
     (`[...]` omitted when no project; projectShortName = scrubText(project.name, 30)).
   - `### 프로젝트 체크리스트 (지난·오늘·내일)` — `projectDueFromDetails(activeProjects, details, resolved, today)` minus excluded;
     line `- [{project}] {text} · {ddayLabel}{ blocked ? ' · 막힘' : '' }`; cap 20; `details === null` -> failed line.
   - Last line of section: `에이전트 작업 {n}건 (내용 생략)` (n = open agent tasks not excluded/private; omitted when 0).
3. `## 3. 논문` — `paperLaneGroups(papers, today)` order. Per non-empty stage: `### {label} ({n})`, line
   `- {shortName}{ card ? ' — ' + card : '' }` where `card = paperCardLine(paper, deadlines ?? [], today)`. No stages -> `- 없음`.
   Never render `folderPath`, `manuscriptId`, `submissions` beyond what `paperCardLine` produces.
4. `## 4. 리뷰` — reviews with status `invited | accepted`; sort due asc (null last), journal. Line
   `- {초대됨|수락} · {journal}{ manuscriptId ? ' '+manuscriptId : '' } · { due ? '마감 '+absoluteDateLabel+' ('+ddayLabel+')' : '마감 미정' }`.
   Never render `link`/`note`/`title`. Cap 20.
5. `## 5. 답장 대기` — `openWaitingList(waiting)` lines, then items with `status === 'replied'` (sort `reply.date` desc, cap 10).
   Open: `- {title}{ cp ? ' · 상대 '+cp : '' } · {absoluteDateLabel(since)}부터 ({d}일째){ d >= nudgeAfterDays ? ' · 재문의 시점 지남' : '' }`
   (d = `dday(today, since)`; d === 0 -> `오늘 등록` instead of `({d}일째)`).
   Replied: `- {title}{cp} · 답장 옴 {absoluteDateLabel(kstDateTime(reply.date).date)} ({승인|거절|질문|답장})`.
   Never render `reply.from/subject/snippet`, `match.subject`, `id`. Cap 20 open.
6. `## 6. 프로젝트 (진행 중)` — projects `status === 'active'`, not excluded; sort group order `research, app, personal`, then `sort`.
   Per project: `### {name} ({groupLabel}/{subgroup})` then only lines that have content:
   `- 다음 행동: {nextAction}` · `- 집중: {status.focus}` · `- 다음: {next[0..2] joined ' / '}` · `- 막힘: {blockers[0..2] joined ' / '}`
   · `- 상태 기록: {relTime(updatedAt, nowIso)}{ isStatusStale(status, nowMs) ? ' (오래됨)' : '' }` or `- 상태 기록 없음`.
   Projects with no nextAction and no status -> one line `### {name} …` + `- 상태 기록 없음` (kept, so absence is visible).
   groupLabel: research 연구, app 앱, personal 개인. Paused projects: one trailing line `일시중지: {name}, {name}` (omit when none).

### Example (fictional data)

```
# Command Center 요약
생성: 12월 14일 (월) 06:30 KST
자동 생성 문서 — 하루 2회 통째로 덮어씀. 여기서 고치지 말고 대시보드에서 고칠 것.

## 1. 마감 (14일 이내 · 지난 것 포함)
- D+2 · 12월 12일 (토) · 논문 · Lung CAC 리비전 제출
- D-3 · 12월 17일 (목) 18:00 · 과제 · 신진연구 중간보고
- D-9 · 12월 23일 (수) · 리뷰 · Eur Radiol 리뷰 마감

## 2. 내 할 일
### 지난 기한
- [폐결절 AI] 그림 3 재작성 · D+1 12월 13일 (일)
### 오늘
- 없음
### 14일 이내
- [학위] 심사위원 일정 회신 · D-5 12월 19일 (토)
### 진행 중 (기한 없음)
- [폐결절 AI] 외부검증 코호트 정리 · 진행 중
### 할 일 (기한 없음)
- 인증서 갱신
### 15일 이후
- 2건
### 프로젝트 체크리스트 (지난·오늘·내일)
- [동네시세] 배포 확인 · D-1
에이전트 작업 3건 (내용 생략)

## 3. 논문
### 작성중 (1)
- CAC-DL — ▸ 방법 섹션 · 목표 Radiology
### 심사중 (1)
- Fibrosis-QCT — 심사 41일째

## 4. 리뷰
- 수락 · Eur Radiol ER-2026-0412 · 마감 12월 23일 (수) (D-9)
- 초대됨 · Korean J Radiol · 마감 미정

## 5. 답장 대기
- IRB 변경 승인 문의 · 상대 example-hospital.org · 12월 1일 (화)부터 (13일째) · 재문의 시점 지남
- 공동저자 수정본 · 답장 옴 12월 12일 (토) (승인)

## 6. 프로젝트 (진행 중)
### 폐결절 AI (연구/AI)
- 다음 행동: 외부검증 결과표 작성
- 집중: 리비전 2차 응답
- 다음: 그림 3 / 보충표 S2 / 커버레터
- 상태 기록: 3일 전
### 동네시세 (앱/서비스)
- 상태 기록 없음
일시중지: 블로그
```

Invariants (tested): headings 1–6 always present in this order; no line matches the email regex; no sentinel field
(see §7 T13) ever appears; same input (any array order) -> byte-identical output; the renderer reads no meta at all.

## 3. Loader — `lib/drive-summary-data.ts`

```ts
export type SummaryRepo = Pick<Repo, 'listProjects' | 'listTasks' | 'listDeadlines' | 'listReviews' | 'listPapers' | 'getMeta' | 'listMetaByPrefix'>;
export async function loadSummaryInput(repo: SummaryRepo, today: string, nowIso: string): Promise<DriveSummaryInput>;
```
- All reads in one `Promise.all`, each `.catch(() => null)` (so one failure only blanks its section, rendered as failed).
- Meta keys read: exactly `WAITING_META_KEY` (via `loadWaiting`), prefix `PROJECT_DETAIL_META_PREFIX` (-> `detailsByProjectId`),
  `RESOLVED_PROJECT_ITEMS_META_KEY`. Nothing else — in particular no `trading:*`, `ask:*`, `mail:*`, `telegram:*`, `routine:*`.
- No writes.

## 4. Route — `app/api/google/summary/route.ts`

```ts
export const dynamic = 'force-dynamic';
export async function GET(request: Request): Promise<NextResponse>
```
- `checkBearer(request, process.env.GOOGLE_SYNC_TOKEN)`: `missing-config` -> 503 `{ok:false,error:'GOOGLE_SYNC_TOKEN not configured'}`,
  `unauthorized` -> 401 (same bodies as `/api/google/waiting`).
- `repo = getRepo(); today = todayKST(); nowIso = new Date().toISOString();`
  `text = renderDriveSummary(await loadSummaryInput(repo, today, nowIso))`.
- `await repo.setMeta('integration:summary', { at: nowIso, detail: `${text.length}자` }).catch(() => {})`.
- Response `NextResponse.json({ ok: true, text }, { headers: { 'Cache-Control': 'no-store' } })`. No logging of anything.

## 5. Apps Script — `integrations/google/Code.gs`

New Script Properties (header comment + README table):
- `WRITE_SUMMARY` — `'true'` on ONE account (main) only.
- `SUMMARY_DOC_ID` — managed by the script (set on first run); clear it to make a new Doc.
- `SUMMARY_TITLE` — optional, default `'Command Center 요약 (자동)'`.

```js
/** Main account only: writes the dashboard summary once and installs the 06:30 / 18:30 KST triggers (idempotent). */
function setupSummary() {
  requireProps_();
  if (getProp_('WRITE_SUMMARY', '') !== 'true') throw new Error('Set WRITE_SUMMARY=true (on ONE account) first.');
  exportSummary();
  installSummaryTriggers_();
  Logger.log('Summary setup complete: wrote once and installed 2 daily triggers.');
}

function installSummaryTriggers_() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'exportSummary') ScriptApp.deleteTrigger(triggers[i]);
  }
  [6, 18].forEach(function (h) {
    ScriptApp.newTrigger('exportSummary').timeBased().atHour(h).nearMinute(30).everyDays(1).inTimezone('Asia/Seoul').create();
  });
}

/** Fetches the rendered summary and overwrites the Doc. Leaves the last good Doc untouched on any failure. */
function exportSummary() {
  var props = requireProps_();
  if (getProp_('WRITE_SUMMARY', '') !== 'true') { Logger.log('exportSummary: WRITE_SUMMARY is not true, skipped'); return; }
  var res = UrlFetchApp.fetch(props.ccUrl.replace(/\/$/, '') + '/api/google/summary', {
    method: 'get', headers: { Authorization: 'Bearer ' + props.ccToken }, muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  if (code !== 200) { Logger.log('exportSummary -> HTTP ' + code); return; }
  var body;
  try { body = JSON.parse(res.getContentText()); } catch (e) { Logger.log('exportSummary: bad JSON'); return; }
  if (!body || body.ok !== true || typeof body.text !== 'string' || body.text.length === 0) { Logger.log('exportSummary: empty body'); return; }
  var doc = openSummaryDoc_();
  if (!doc) return;
  doc.getBody().setText(body.text);
  doc.saveAndClose();
  Logger.log('exportSummary -> HTTP 200, chars=' + body.text.length);
}

/** Opens the stored Doc; creates one (in Drive root) only when no id is stored. A failed open never creates a duplicate. */
function openSummaryDoc_() {
  var id = getProp_('SUMMARY_DOC_ID', null);
  if (id) {
    try { return DocumentApp.openById(id); }
    catch (e) { Logger.log('exportSummary: cannot open SUMMARY_DOC_ID (' + e.name + '); clear the property to recreate'); return null; }
  }
  var doc = DocumentApp.create(getProp_('SUMMARY_TITLE', 'Command Center 요약 (자동)'));
  PropertiesService.getScriptProperties().setProperty('SUMMARY_DOC_ID', doc.getId());
  return doc;
}
```
- `teardown()` (`Code.gs:63-70`): handler test becomes `handler === 'sync' || handler === 'triage' || handler === 'exportSummary'`;
  its doc comment lists all three.
- Header comment (`Code.gs:13-31`): add the three properties; add `setupSummary` to "Manual functions".
- Logs: HTTP status / char count / error `name` only — never `body.text`, never the token.
- Scope: `DocumentApp` adds the `documents` scope (one re-authorization on the main account). No `DriveApp` (would grant full Drive).

## 6. Docs

`integrations/google/README.md`, new section after "메일 알림":
- 목적 (Duet이 읽는 요약 문서), main 계정에만 `WRITE_SUMMARY=true`, `setupSummary` 한 번 실행 -> 매일 06:30/18:30 KST 갱신
  (Apps Script 시간 트리거는 ±15분), 첫 실행 시 문서 권한(Google Docs) 승인.
- 문서는 내 드라이브 루트에 `Command Center 요약 (자동)`으로 생김 — 원하는 폴더로 옮겨도 계속 같은 문서에 씀. 지우면
  `SUMMARY_DOC_ID` 속성을 지우고 다시 실행.
- 들어가는 것 / 안 들어가는 것 (§2 섹션 목록; 계좌·시장·매매 숫자, 재테크 프로젝트, `#비공개`, 메일 본문·제목·스니펫,
  이메일 주소(도메인만), 토큰/환경변수 제외).
- `teardown`이 이 트리거도 지움. 설정 > 연동 상태에 `Drive 요약` 행.

`CLAUDE.md` Machine APIs, one bullet: ``- `GET /api/google/summary` (`GOOGLE_SYNC_TOKEN`) — rendered Korean state summary
(`lib/logic/drive-summary.ts`, no trading/private/mail content); the main account's Apps Script `exportSummary` overwrites one
Google Doc with it at 06:30/18:30 KST for the Duet assistant.``

## 7. Tests

`lib/logic/drive-summary.test.ts` (today `'2026-12-14'` = Monday, nowIso `'2026-12-13T21:30:00.000Z'`):
- T1 header: line 2 === `생성: 12월 14일 (월) 06:30 KST`.
- T2 empty input (all arrays `[]`, details `{}`): headings `## 1.`..`## 6.` present in order, each followed by `- 없음`
  (section 2 subsections too); no `에이전트 작업` line.
- T3 horizon: deadline due `2026-12-28` -> line starts `- D-14`; `2026-12-29` absent; overdue `2026-11-01` -> `- D+43`; `done:true` absent;
  dueTime `'18:00'` rendered after the date.
- T4 review dedupe: accepted review r1 due `2026-12-20` + open deadline with `reviewId:'r1'` -> exactly one section-1 line for it.
- T5 tasks: agent task title absent and `에이전트 작업 1건 (내용 생략)` present; done task absent; due today -> under `### 오늘`;
  due `2027-01-10` -> `### 15일 이후` shows `- 1건` and its title absent.
- T6 exclusion: project `{id:'p-trading-system'}` and `{id:'p-x', subgroup:'재테크'}`: their names absent from §6; a task, deadline,
  wait and project-checklist item linked to either absent.
- T7 private: task `'연봉 협상 #비공개'` absent; task `'#비공개용 템플릿'` present (lookahead).
- T8 scrubText: `'editor@journal.org 답장'` -> `'journal.org 답장'`; `'보기 https://x.com/a?t=SECRET'` -> `'보기 x.com'`;
  `'첫줄\n## 가짜'` -> `'첫줄 ## 가짜'`; 130 × `'가'` -> length 120, ends `'…'`.
- T9 counterpartLabel: `'Kim <kim@Uni.ac.kr>'` -> `'uni.ac.kr'`; `'journal.org'` -> `'journal.org'`; `'김교수'` -> null; undefined -> null.
- T10 waits: open since `2026-12-01`, nudge 7 -> `(13일째) · 재문의 시점 지남`; since today -> `오늘 등록`; replied (category approved,
  reply.date `2026-12-12T03:00:00Z`) -> `답장 옴 12월 12일 (토) (승인)`; closed absent.
- T11 papers: stage order follows `PAPER_STAGE_ORDER`; published paper decided `2026-08-01` absent (>90d); revision paper with linked
  open deadline -> line contains `⚠ 리비전 D-`.
- T12 projects: status updatedAt 10 days before nowIso -> `상태 기록: 10일 전 (오래됨)`; no detail -> `- 상태 기록 없음`;
  `next` with 5 items -> only first 3; paused project -> only in `일시중지:` line; archived absent.
- T13 leak guard: fixture fills sentinel strings into `reply.snippet`, `reply.subject`, `reply.from` (`x@leak.example`),
  `match.subject`, `task.description`, `paper.folderPath`, `paper.manuscriptId` (paper), `review.link`, `review.note`, `review.title`,
  `project.paths`, `project.summary`, `project.links[].url`, `detail.openItems`, `status.done[].text` -> output contains none;
  output does not match `/[\w.+-]+@[\w-]+\.[\w.-]+/`.
- T14 null reads: `tasks: null` -> section 2 contains `불러오기 실패` and no `- 없음` under it; `details: null` -> the checklist
  subsection shows the failed line, and §6 shows the failed line once directly under its heading, then each project with its
  `다음 행동` line only (no `상태 기록` lines); `projects: null` -> §6 failed line only, and every task/deadline/wait/paper item with a non-null `projectId` is DROPPED
  (exclusion cannot be checked; fail closed), unlinked items still render.
- T15 determinism: rendering twice and rendering with every input array reversed -> identical strings.
- T16 caps: 100 undated todos -> 15 lines + `- 외 85건`; a 40k-char input -> output length <= 30_000 + 10, ends `… (잘림)\n`.

`lib/drive-summary-data.test.ts`:
- L1 key allowlist: fake repo records every `getMeta`/`listMetaByPrefix` arg -> set equals
  `{WAITING_META_KEY, PROJECT_DETAIL_META_PREFIX, RESOLVED_PROJECT_ITEMS_META_KEY}`; no `setMeta` call.
- L2 isolation: `listTasks` rejects -> `tasks === null`, other fields populated.

`lib/auth/route-auth.test.ts`: add `'/api/google/summary'` to the public list (existing coverage tests then require the
bearer call + prefix). `lib/logic/integrations.test.ts`: `summary` meta 14h old -> `stale`, 12h -> `ok`.

Apps Script: no automated test. Reviewer dry run: `npm run dev`, `curl -H "Authorization: Bearer $GOOGLE_SYNC_TOKEN"
localhost:3100/api/google/summary` -> 200; without header -> 401; token env unset -> 503. Manual: run `exportSummary`
twice in the editor -> one Doc, same id, content replaced; set `WRITE_SUMMARY` empty -> skipped log, Doc unchanged.

## 8. Spec problems

- P1 Folder placement vs scope. Brief asks "create once in a configurable folder"; placing into a folder needs `DriveApp`
  (full `drive` scope: read/write/delete of every Drive file) while the script today has no Drive scope (`Code.gs:1-11, 294`).
  Recommend: `DocumentApp.create` in root (Docs scope only) + user moves it once. Alternative if user insists: optional
  `SUMMARY_FOLDER_ID` + `DriveApp.getFileById(id).moveTo(DriveApp.getFolderById(f))` on creation only. User decision D1.
- P2 Code.gs concurrent edit. `git diff --stat` shows `integrations/google/Code.gs` +92/−17 on `fix/calendar-mirror-dupes`.
  Recommend: implement the server side now; apply the Code.gs part on a branch from `main` after that branch merges (or on top of it).
- P3 Review double-listing. `upcoming()` (`lib/logic/upcoming.ts:32-63`) lists both a deadline with `reviewId` and its review;
  `deadlinesForCalendar` (`lib/google/sync.ts:153-168`) dedupes. Renderer must dedupe the same way (T4).
- P4 Private-tag regex is module-private in `lib/ask/tools.ts:337-338`. Move to `lib/logic/private-tag.ts` and import in both;
  do not duplicate the regex.
- P5 Trading leakage beyond trading projects. Exclusion is by project (`TRADING_PROJECT_ID` / subgroup `재테크`); free text in
  other projects could still mention amounts. Accepted residual risk; the loader can't read `trading:*` keys at all (L1).
- P6 Emails in user-written text. Waiting titles are often written as `editor@journal.org 답장 기다림` (README 답장 대기 추적);
  `scrubText` on every rendered string, not just `match.from` (T8, T13).
- P7 Deadline kind labels live in a client component (`components/checklist-panel.tsx:24`). Define the map in the renderer;
  never import a component into `lib/logic`.
- P8 Heartbeat semantics. The route only sees the fetch, not the Doc write; detail `N자` and threshold 13h (two runs/day,
  ±15 min). A Doc write failure (scope revoked) is visible only in the Apps Script log. Accept.
- P9 `loadProjectDue` (`lib/telegram/digest.ts:52-70`) does N `getMeta` calls and lives in a module importing the AI stack.
  Use `listMetaByPrefix` + `detailsByProjectId` + pure `projectDueFromDetails` instead.
- P10 Project checklist items due later than tomorrow are not covered (`projectDueFromDetails` returns overdue/today/tomorrow
  only, `lib/logic/project-detail.ts:121-125`). Accept for v1; section title says so.

## 9. Decisions for the user

- D1 Doc in Drive root + manual move (Docs scope only, recommended) vs auto-placement in a folder (full Drive scope).
- D2 Reply-wait counterpart: domain only (default) vs sender name.
- D3 Agent tasks: count only (default) vs listed.
- D4 Exclude `재테크` projects and everything linked (default yes).
- D5 Times 06:30 / 18:30 KST (default).
- D6 Include today's routines line? (default no).

## 10. Review rubric (risk order)

1. Leak: T13 passes; L1 key allowlist passes; no `reply.*`, `description`, `link`, `note`, `paths`, `summary` in renderer source.
2. Auth: `checkBearer` first, 503/401 bodies match `/api/google/waiting`; `PUBLIC_PREFIXES` + route-auth list updated; `npm test` green.
3. Code.gs: never logs `body.text`/token; never `setText` on non-200/empty/bad JSON; never creates a Doc when an id is stored.
4. Gating/triggers: `WRITE_SUMMARY` checked in `setupSummary` AND `exportSummary`; install idempotent; `inTimezone('Asia/Seoul')`;
   `teardown` removes `exportSummary`.
5. Exclusion + private applied in all six sections (T6, T7), including project-checklist and waits.
6. KST/dates only via `lib/logic/dates.ts` (`todayKST`, `kstDateTime`, `dday`); no raw Date arithmetic; T1/T3 boundaries.
7. Failed read renders `불러오기 실패`, never `없음` (T14, L2).
8. Determinism and caps (T15, T16); headings fixed in order (T2).
9. Server-only guard line atop `lib/drive-summary-data.ts`; renderer stays framework-free; no component imports.
10. Docs: README section, Code.gs header/manual functions, CLAUDE.md bullet; comments WHY-only (one `Spec:` header allowed).
