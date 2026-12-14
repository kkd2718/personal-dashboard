// Spec: docs/plans/drive-summary.md
// Renders the dashboard state as one compact Korean text for the Drive summary Doc. Pure: it reads no
// meta and renders only the allow-listed fields below (never mail text, links, paths, descriptions).
import { absoluteDateLabel, addDaysStr, dday, ddayLabel, kstDateTime, relTime } from '@/lib/logic/dates';
import { PAPER_STAGE_ORDER, paperCardLine, paperLaneGroups } from '@/lib/logic/papers';
import { isPrivateText } from '@/lib/logic/private-tag';
import { isStatusStale, projectDueFromDetails, type ResolvedProjectItems } from '@/lib/logic/project-detail';
import { TRADING_PROJECT_ID } from '@/lib/logic/trading';
import { upcoming } from '@/lib/logic/upcoming';
import { openWaitingList, type WaitingItem } from '@/lib/logic/waiting';
import type { Deadline, DeadlineKind, Paper, Project, ProjectDetail, ReviewJob, Task } from '@/lib/types';

export const SUMMARY_HORIZON_DAYS = 14;
export const SUMMARY_MAX_CHARS = 30_000;

const FAILED_LINE = '- (불러오기 실패 — 이 섹션은 최신이 아님)';
const NONE_LINE = '- 없음';

/** A null field means that read failed: its section says so instead of "없음". */
export interface DriveSummaryInput {
  today: string;
  nowIso: string;
  projects: Project[] | null;
  tasks: Task[] | null;
  deadlines: Deadline[] | null;
  reviews: ReviewJob[] | null;
  papers: Paper[] | null;
  waiting: WaitingItem[] | null;
  details: Record<string, ProjectDetail> | null;
  resolved: ResolvedProjectItems | null;
}

/** Trading/finance projects and everything linked to them stay out of the summary. */
export function excludedProjectIds(projects: Project[]): Set<string> {
  return new Set(projects.filter((p) => p.id === TRADING_PROJECT_ID || p.subgroup === '재테크').map((p) => p.id));
}

/** Free text -> single line: URLs become their host, emails their domain, clipped to `max`. */
export function scrubText(s: string, max = 120): string {
  const t = s
    .replace(/https?:\/\/\S+/gi, (url) => {
      try {
        return new URL(url).host;
      } catch {
        return '';
      }
    })
    .replace(/[\p{L}\p{N}._+-]+@((?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+|localhost)/gu, '$1')
    .replace(/(?<![@\w.-])((?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?[/?#]\S*/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Domain of the other side of a wait; a personal name is never rendered. */
export function counterpartLabel(from: string | undefined | null): string | null {
  if (!from) return null;
  const at = from.lastIndexOf('@');
  const candidate = (at >= 0 ? from.slice(at + 1).replace(/[>\s].*$/, '') : from.trim()).toLowerCase();
  return /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(candidate) ? candidate : null;
}

const KIND_LABEL: Record<DeadlineKind, string> = {
  paper: '논문',
  review: '리뷰',
  grant: '과제',
  thesis: '학위',
  interview: '면접',
  date: '일정',
  personal: '개인',
  other: '기타',
};
const GROUP_ORDER = ['research', 'app', 'personal'];
const GROUP_LABEL: Record<string, string> = { research: '연구', app: '앱', personal: '개인' };
const REPLY_LABEL: Record<string, string> = { approved: '승인', declined: '거절', question: '질문' };

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byKeyThenLine = (a: { key: string; line: string }, b: { key: string; line: string }) => cmp(a.key, b.key) || cmp(a.line, b.line);

/** First `max` lines, then `- 외 K건`. */
function capped(lines: string[], max: number): string[] {
  return lines.length > max ? [...lines.slice(0, max), `- 외 ${lines.length - max}건`] : lines;
}
const orNone = (lines: string[]) => (lines.length > 0 ? lines : [NONE_LINE]);

export function renderDriveSummary(input: DriveSummaryInput): string {
  const { today, nowIso, projects, tasks, deadlines, reviews, papers, waiting, details, resolved } = input;
  const nowMs = Date.parse(nowIso);
  const excluded = excludedProjectIds(projects ?? []);
  const projectById = new Map((projects ?? []).map((p) => [p.id, p]));
  const shortProject = (id: string | null | undefined) => {
    const p = id ? projectById.get(id) : undefined;
    return p ? scrubText(p.name.replace(/\s*\(.*\)\s*$/, '').trim() || p.name, 30) : null;
  };
  /** Excluded or private: with the project list unavailable, anything project-linked is dropped too. */
  const hidden = (projectId: string | null | undefined, ...texts: Array<string | null | undefined>) =>
    texts.some((t) => !!t && isPrivateText(t)) ||
    (!!projectId && (projects === null || excluded.has(projectId) || isPrivateText(projectById.get(projectId)?.name ?? '')));
  const day = (date: string) => absoluteDateLabel(date, today);
  const dueBits = (date: string) => `${ddayLabel(dday(date, today))} ${day(date)}`;

  const out: string[] = [
    '# Command Center 요약',
    `생성: ${day(today)} ${kstDateTime(nowIso).time} KST`,
    '자동 생성 문서 — 하루 2회 통째로 덮어씀. 여기서 고치지 말고 대시보드에서 고칠 것.',
    '',
  ];

  // 1. deadlines
  out.push(`## 1. 마감 (${SUMMARY_HORIZON_DAYS}일 이내 · 지난 것 포함)`);
  if (deadlines === null || reviews === null) out.push(FAILED_LINE);
  else {
    const linkedReviews = new Set(deadlines.map((d) => d.reviewId).filter((id): id is string => !!id));
    const visibleDeadlines = deadlines.filter((d) => !hidden(d.projectId, d.title));
    const visibleReviews = reviews.filter((r) => !linkedReviews.has(r.id) && !hidden(null, r.journal, r.title));
    const reviewById = new Map(visibleReviews.map((r) => [r.id, r]));
    const entries = upcoming(visibleDeadlines, visibleReviews, today, SUMMARY_HORIZON_DAYS).map((u) => {
      const r = u.origin === 'review' ? reviewById.get(u.originId) : undefined;
      const title = r ? `${r.journal}${r.manuscriptId ? ` ${r.manuscriptId}` : ''} 리뷰 마감` : u.title;
      const time = u.dueTime ? ` ${u.dueTime}` : '';
      return {
        key: `${u.dueDate} ${u.dueTime ?? ''}`,
        line: `- ${ddayLabel(u.dday)} · ${day(u.dueDate)}${time} · ${KIND_LABEL[u.kind]} · ${scrubText(title)}`,
      };
    });
    out.push(...orNone(capped(entries.sort(byKeyThenLine).map((e) => e.line), 30)));
  }
  out.push('');

  // 2. my tasks
  out.push('## 2. 내 할 일');
  const open = tasks === null ? [] : tasks.filter((t) => t.status !== 'done' && !hidden(t.projectId, t.title));
  if (tasks === null) out.push(FAILED_LINE);
  else {
    const mine = open.filter((t) => t.assignee !== 'agent');
    const horizon = addDaysStr(today, SUMMARY_HORIZON_DAYS);
    const line = (t: Task) => {
      const proj = shortProject(t.projectId);
      return `- ${proj ? `[${proj}] ` : ''}${scrubText(t.title)}${t.dueDate ? ` · ${dueBits(t.dueDate)}` : ''}${t.status === 'doing' ? ' · 진행 중' : ''}`;
    };
    const dated = (pick: (t: Task) => boolean) =>
      mine
        .filter((t) => t.dueDate !== null && pick(t))
        .map((t) => ({ key: t.dueDate as string, line: line(t) }))
        .sort(byKeyThenLine)
        .map((e) => e.line);
    const undated = (status: Task['status']) =>
      mine
        .filter((t) => t.dueDate === null && t.status === status)
        .map((t) => ({ key: String(t.sort).padStart(8, '0'), line: line(t) }))
        .sort(byKeyThenLine)
        .map((e) => e.line);
    const later = mine.filter((t) => t.dueDate !== null && t.dueDate > horizon).length;
    out.push(
      '### 지난 기한', ...orNone(capped(dated((t) => (t.dueDate as string) < today), 20)),
      '### 오늘', ...orNone(capped(dated((t) => t.dueDate === today), 20)),
      `### ${SUMMARY_HORIZON_DAYS}일 이내`, ...orNone(capped(dated((t) => (t.dueDate as string) > today && (t.dueDate as string) <= horizon), 20)),
      '### 진행 중 (기한 없음)', ...orNone(capped(undated('doing'), 20)),
      '### 할 일 (기한 없음)', ...orNone(capped(undated('todo'), 15)),
      `### ${SUMMARY_HORIZON_DAYS + 1}일 이후`, later > 0 ? `- ${later}건` : NONE_LINE
    );
  }
  out.push('### 프로젝트 체크리스트 (지난·오늘·내일)');
  if (details === null || projects === null) out.push(FAILED_LINE);
  else {
    const due = projectDueFromDetails(projects.filter((p) => !excluded.has(p.id) && !isPrivateText(p.name)), details, resolved, today);
    const items = [...due.overdue, ...due.today, ...due.tomorrow]
      .filter((i) => !hidden(i.projectId, i.text, i.project))
      .map((i) => ({
        key: i.due,
        line: `- [${scrubText(i.project, 30)}] ${scrubText(i.text)} · ${ddayLabel(dday(i.due, today))}${i.blocked ? ' · 막힘' : ''}`,
      }))
      .sort(byKeyThenLine);
    out.push(...orNone(capped(items.map((e) => e.line), 20)));
  }
  const agentCount = open.filter((t) => t.assignee === 'agent').length;
  if (agentCount > 0) out.push(`에이전트 작업 ${agentCount}건 (내용 생략)`);
  out.push('');

  // 3. papers
  out.push('## 3. 논문');
  if (papers === null) out.push(FAILED_LINE);
  else {
    const visible = papers
      .filter((p) => !hidden(p.projectId, p.shortName))
      .sort((a, b) => a.sort - b.sort || cmp(a.shortName, b.shortName) || cmp(a.id, b.id));
    const groups = paperLaneGroups(visible, today).sort((a, b) => PAPER_STAGE_ORDER.indexOf(a.stage) - PAPER_STAGE_ORDER.indexOf(b.stage));
    if (groups.length === 0) out.push(NONE_LINE);
    for (const g of groups) {
      out.push(`### ${g.label} (${g.papers.length})`);
      for (const p of g.papers) {
        const raw = p.stage === 'revision' && deadlines === null ? null : paperCardLine(p, deadlines ?? [], today);
        const card = raw && !isPrivateText(raw) ? scrubText(raw) : '';
        out.push(`- ${scrubText(p.shortName, 60)}${card ? ` — ${card}` : ''}`);
      }
    }
  }
  out.push('');

  // 4. reviews
  out.push('## 4. 리뷰');
  if (reviews === null) out.push(FAILED_LINE);
  else {
    const lines = reviews
      .filter((r) => (r.status === 'invited' || r.status === 'accepted') && !hidden(null, r.journal, r.title))
      .map((r) => ({
        key: r.dueDate ?? '9999-99-99',
        line: `- ${r.status === 'invited' ? '초대됨' : '수락'} · ${scrubText(r.journal, 60)}${r.manuscriptId ? ` ${scrubText(r.manuscriptId, 30)}` : ''} · ${
          r.dueDate ? `마감 ${day(r.dueDate)} (${ddayLabel(dday(r.dueDate, today))})` : '마감 미정'
        }`,
      }))
      .sort(byKeyThenLine);
    out.push(...orNone(capped(lines.map((e) => e.line), 20)));
  }
  out.push('');

  // 5. waiting
  out.push('## 5. 답장 대기');
  if (waiting === null) out.push(FAILED_LINE);
  else {
    const visible = waiting.filter((w) => !hidden(w.projectId, w.title)).sort((a, b) => cmp(a.id, b.id));
    const who = (w: WaitingItem) => {
      const cp = counterpartLabel(w.match.from);
      return cp ? ` · 상대 ${cp}` : '';
    };
    const openLines = openWaitingList(visible).map((w) => {
      const d = dday(today, w.since);
      return `- ${scrubText(w.title)}${who(w)} · ${day(w.since)}부터 (${d === 0 ? '오늘 등록' : `${d}일째`})${d >= w.nudgeAfterDays ? ' · 재문의 시점 지남' : ''}`;
    });
    const repliedLines = visible
      .filter((w) => w.status === 'replied' && w.reply)
      .sort((a, b) => cmp(b.reply?.date ?? '', a.reply?.date ?? '') || cmp(a.id, b.id))
      .map((w) => {
        const reply = w.reply as NonNullable<WaitingItem['reply']>;
        return `- ${scrubText(w.title)}${who(w)} · 답장 옴 ${Number.isFinite(Date.parse(reply.date)) ? `${day(kstDateTime(reply.date).date)} ` : ''}(${REPLY_LABEL[reply.category ?? ''] ?? '답장'})`;
      });
    out.push(...orNone([...capped(openLines, 20), ...capped(repliedLines, 10)]));
  }
  out.push('');

  // 6. projects
  out.push('## 6. 프로젝트 (진행 중)');
  if (projects === null) out.push(FAILED_LINE);
  else {
    if (details === null) out.push(FAILED_LINE);
    const visible = projects.filter((p) => !excluded.has(p.id) && !isPrivateText(p.name));
    const active = visible
      .filter((p) => p.status === 'active')
      .sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.sort - b.sort || cmp(a.name, b.name) || cmp(a.id, b.id));
    if (active.length === 0 && details !== null) out.push(NONE_LINE);
    const keep = (xs: string[]) => xs.filter((x) => !isPrivateText(x)).slice(0, 3).map((x) => scrubText(x)).join(' / ');
    for (const p of active) {
      const status = details?.[p.id]?.status ?? null;
      const label = `${GROUP_LABEL[p.group] ?? p.group}${p.subgroup ? `/${scrubText(p.subgroup, 30)}` : ''}`;
      out.push(`### ${scrubText(p.name, 60)} (${label})`);
      if (p.nextAction && !isPrivateText(p.nextAction)) out.push(`- 다음 행동: ${scrubText(p.nextAction)}`);
      if (status?.focus && !isPrivateText(status.focus)) out.push(`- 집중: ${scrubText(status.focus)}`);
      const next = keep(status?.next ?? []);
      if (next) out.push(`- 다음: ${next}`);
      const blockers = keep(status?.blockers ?? []);
      if (blockers) out.push(`- 막힘: ${blockers}`);
      if (details !== null) {
        out.push(
          status?.updatedAt
            ? `- 상태 기록: ${relTime(status.updatedAt, nowIso)}${isStatusStale(status, nowMs) ? ' (오래됨)' : ''}`
            : '- 상태 기록 없음'
        );
      }
    }
    const paused = visible.filter((p) => p.status === 'paused').map((p) => scrubText(p.name, 60)).sort(cmp);
    if (paused.length > 0) out.push(`일시중지: ${paused.join(', ')}`);
  }

  const text = `${out.join('\n')}\n`;
  if (text.length <= SUMMARY_MAX_CHARS) return text;
  return `${text.slice(0, text.lastIndexOf('\n', SUMMARY_MAX_CHARS) + 1)}… (잘림)\n`;
}
