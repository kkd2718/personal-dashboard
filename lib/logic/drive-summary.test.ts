import { describe, expect, it } from 'vitest';
import { deadline, project, task } from './ax-fixtures';
import {
  counterpartLabel,
  renderDriveSummary,
  scrubText,
  type DriveSummaryInput,
} from './drive-summary';
import type { WaitingItem } from './waiting';
import type { Paper, ProjectDetail, ReviewJob } from '@/lib/types';

const TODAY = '2026-12-14';
const NOW = '2026-12-13T21:30:00.000Z';

const base = (o: Partial<DriveSummaryInput> = {}): DriveSummaryInput => ({
  today: TODAY,
  nowIso: NOW,
  projects: [],
  tasks: [],
  deadlines: [],
  reviews: [],
  papers: [],
  waiting: [],
  details: {},
  resolved: null,
  ...o,
});
const render = (o: Partial<DriveSummaryInput> = {}) => renderDriveSummary(base(o));
const review = (o: Partial<ReviewJob> & { id: string }): ReviewJob => ({
  journal: 'Eur Radiol', manuscriptId: null, title: null, status: 'accepted', invitedAt: null, dueDate: null,
  link: null, note: null, updatedAt: 't', ...o,
});
const paper = (o: Partial<Paper> & { id: string; shortName: string }): Paper => ({
  title: o.shortName, stage: 'writing', track: 'AI', journal: null, manuscriptId: null, targetJournals: [], folderPath: null,
  nextAction: null, projectId: null, submissions: [], sort: 0, updatedAt: '2026-12-01T00:00:00Z', ...o,
});
const wait = (o: Partial<WaitingItem> & { id: string; title: string }): WaitingItem => ({
  projectId: null, taskId: null, deadlineId: null, match: {}, since: '2026-12-01', createdAt: '2026-12-01T00:00:00Z',
  nudgeAfterDays: 7, status: 'open', ...o,
});
const detail = (projectId: string, status: Partial<NonNullable<ProjectDetail['status']>>): ProjectDetail => ({
  projectId, collectedAt: NOW, openItems: {},
  status: { updatedAt: null, focus: null, next: [], blockers: [], done: [], checklist: [], ...status },
});
const section = (text: string, n: number) => {
  const a = text.indexOf(`## ${n}.`);
  const b = text.indexOf(`## ${n + 1}.`);
  return text.slice(a, b === -1 ? undefined : b);
};

describe('drive summary', () => {
  it('T1 header', () => {
    expect(render().split('\n')[1]).toBe('생성: 12월 14일 (월) 06:30 KST');
  });

  it('T2 empty input: fixed headings, each empty', () => {
    const text = render();
    const idx = [1, 2, 3, 4, 5, 6].map((n) => text.indexOf(`## ${n}.`));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    for (const n of [1, 3, 4, 5, 6]) expect(section(text, n)).toContain('- 없음');
    expect(section(text, 2).match(/- 없음/g)!.length).toBeGreaterThanOrEqual(6);
    expect(text).not.toContain('에이전트 작업');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('T3 horizon, overdue, done, time', () => {
    const s = section(
      render({
        deadlines: [
          deadline({ id: 'a', title: 'edge', dueDate: '2026-12-28' }),
          deadline({ id: 'b', title: 'beyond', dueDate: '2026-12-29' }),
          deadline({ id: 'c', title: 'old', dueDate: '2026-11-01' }),
          deadline({ id: 'd', title: 'finished', dueDate: '2026-12-15', done: true }),
          deadline({ id: 'e', title: 'timed', dueDate: '2026-12-17', dueTime: '18:00', kind: 'grant' }),
        ],
      }),
      1
    );
    expect(s).toContain('- D-14 ');
    expect(s).not.toContain('beyond');
    expect(s).toContain('- D+43 ');
    expect(s).not.toContain('finished');
    expect(s).toContain('12월 17일 (목) 18:00 · 과제 · timed');
  });

  it('T4 a review mirrored by a deadline is listed once', () => {
    const s = section(
      render({
        reviews: [review({ id: 'r1', dueDate: '2026-12-20' })],
        deadlines: [deadline({ id: 'd1', title: 'Eur Radiol 리뷰 마감', reviewId: 'r1', dueDate: '2026-12-20', kind: 'review' })],
      }),
      1
    );
    expect(s.match(/Eur Radiol/g)).toHaveLength(1);
    const alone = section(render({ reviews: [review({ id: 'r1', dueDate: '2026-12-20', title: 'SECRET-TITLE' })] }), 1);
    expect(alone).toContain('Eur Radiol 리뷰 마감');
    expect(alone).not.toContain('SECRET-TITLE');
  });

  it('T5 tasks', () => {
    const text = render({
      tasks: [
        task({ id: '1', title: 'agent job', assignee: 'agent' }),
        task({ id: '2', title: 'finished', status: 'done' }),
        task({ id: '3', title: 'today job', dueDate: TODAY }),
        task({ id: '4', title: 'far job', dueDate: '2027-01-10' }),
      ],
    });
    const s = section(text, 2);
    expect(s).not.toContain('agent job');
    expect(s).toContain('에이전트 작업 1건 (내용 생략)');
    expect(s).not.toContain('finished');
    expect(s.split('### 오늘')[1].split('###')[0]).toContain('today job');
    expect(s.split('### 15일 이후')[1].split('###')[0]).toContain('- 1건');
    expect(s).not.toContain('far job');
  });

  it('T6 trading projects and linked items are excluded', () => {
    const projects = [
      project({ id: 'p-trading-system', slug: 't', name: 'TradingSecret' }),
      project({ id: 'p-x', slug: 'x', name: 'FinanceSecret', subgroup: '재테크' }),
      project({ id: 'p-ok', slug: 'o', name: 'Visible' }),
    ];
    const text = render({
      projects,
      tasks: [task({ id: '1', title: 'trade task', projectId: 'p-trading-system' }), task({ id: '2', title: 'ok task', projectId: 'p-ok' })],
      deadlines: [deadline({ id: 'd', title: 'fin deadline', projectId: 'p-x' })],
      waiting: [wait({ id: 'w1', title: 'fin wait', projectId: 'p-x' })],
      details: {
        'p-x': detail('p-x', { checklist: [{ text: 'fin item', status: 'todo', owner: 'me', due: TODAY }] as never }),
        'p-ok': detail('p-ok', { checklist: [{ text: 'ok item', status: 'todo', owner: 'me', due: TODAY }] as never }),
      },
    });
    for (const secret of ['TradingSecret', 'FinanceSecret', 'trade task', 'fin deadline', 'fin wait', 'fin item']) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('ok task');
    expect(text).toContain('ok item');
    expect(section(text, 6)).toContain('Visible');
  });

  it('T7 private tag, with the lookahead', () => {
    const text = render({ tasks: [task({ id: '1', title: '연봉 협상 #비공개' }), task({ id: '2', title: '#비공개용 템플릿' })] });
    expect(text).not.toContain('연봉 협상');
    expect(text).toContain('#비공개용 템플릿');
  });

  it('T8 scrubText', () => {
    expect(scrubText('editor@journal.org 답장')).toBe('journal.org 답장');
    expect(scrubText('보기 https://x.com/a?t=SECRET')).toBe('보기 x.com');
    expect(scrubText('첫줄\n## 가짜')).toBe('첫줄 ## 가짜');
    const long = scrubText('가'.repeat(130));
    expect(long).toHaveLength(120);
    expect(long.endsWith('…')).toBe(true);
  });

  it('scrubText: unicode emails, scheme-less URLs, localhost', () => {
    expect(scrubText('김교수@병원.kr 확인')).toBe('병원.kr 확인');
    expect(scrubText('x www.site.com/a?t=SECRET y')).toBe('x www.site.com y');
    expect(scrubText('see example.com/path#frag')).toBe('see example.com');
    expect(scrubText('me@localhost ok')).toBe('localhost ok');
    expect(scrubText('v1.2 and e.g. fine')).toBe('v1.2 and e.g. fine');
  });

  it('M1 items of a #비공개 project are hidden everywhere', () => {
    const text = render({
      projects: [project({ id: 'pv', slug: 'pv', name: '이직 준비 #비공개' }), project({ id: 'po', slug: 'po', name: 'Open' })],
      tasks: [task({ id: '1', title: 'quiet task', projectId: 'pv' }), task({ id: '2', title: 'loud task', projectId: 'po' })],
      deadlines: [deadline({ id: 'd', title: 'quiet deadline', projectId: 'pv' })],
      waiting: [wait({ id: 'w', title: 'quiet wait', projectId: 'pv' })],
      papers: [paper({ id: 'pp', shortName: 'quiet paper', projectId: 'pv' })],
      details: { pv: detail('pv', { checklist: [{ text: 'quiet item', status: 'todo', owner: 'me', due: TODAY }] as never }) },
    });
    expect(text).not.toMatch(/quiet|이직/);
    expect(text).toContain('loud task');
  });

  it('M2 an invalid reply date still renders', () => {
    const s = section(
      render({ waiting: [wait({ id: 'w', title: 'T', status: 'replied', reply: { messageId: 'm', from: 'x', subject: 's', snippet: 'n', date: 'garbage', category: 'approved' } })] }),
      5
    );
    expect(s).toContain('T · 답장 옴 (승인)');
  });

  it('m2 no 없음 after a failed projects line', () => {
    const s6 = section(render({ details: null }), 6);
    expect(s6).toContain('불러오기 실패');
    expect(s6).not.toContain('- 없음');
  });

  it('T9 counterpartLabel', () => {
    expect(counterpartLabel('Kim <kim@Uni.ac.kr>')).toBe('uni.ac.kr');
    expect(counterpartLabel('journal.org')).toBe('journal.org');
    expect(counterpartLabel('김교수')).toBeNull();
    expect(counterpartLabel(undefined)).toBeNull();
  });

  it('T10 waits', () => {
    const s = section(
      render({
        waiting: [
          wait({ id: 'w1', title: 'IRB', match: { from: 'office@example-hospital.org' } }),
          wait({ id: 'w2', title: 'fresh', since: TODAY }),
          wait({ id: 'w3', title: 'coauthor', status: 'replied', reply: { messageId: 'm', from: 'x', subject: 's', snippet: 'n', date: '2026-12-12T03:00:00Z', category: 'approved' } }),
          wait({ id: 'w4', title: 'closed one', status: 'closed' }),
        ],
      }),
      5
    );
    expect(s).toContain('IRB · 상대 example-hospital.org · 12월 1일 (화)부터 (13일째) · 재문의 시점 지남');
    expect(s).toContain('fresh · 12월 14일 (월)부터 (오늘 등록)');
    expect(s).toContain('coauthor · 답장 옴 12월 12일 (토) (승인)');
    expect(s).not.toContain('closed one');
  });

  it('T11 papers', () => {
    const s = section(
      render({
        papers: [
          paper({ id: 'a', shortName: 'REV', stage: 'revision' }),
          paper({ id: 'b', shortName: 'WRITE', stage: 'writing', targetJournals: ['Radiology'] }),
          paper({ id: 'c', shortName: 'OLDPUB', stage: 'published', submissions: [{ journal: 'J', submittedAt: null, decision: 'accept', decidedAt: '2026-08-01' }] }),
        ],
        deadlines: [deadline({ id: 'd', title: 'rev', paperId: 'a', dueDate: '2026-12-20' })],
      }),
      3
    );
    expect(s.indexOf('### 작성중')).toBeLessThan(s.indexOf('### 수정'));
    expect(s).not.toContain('OLDPUB');
    expect(s).toContain('⚠ 리비전 D-6');
  });

  it('T12 projects', () => {
    const projects = [
      project({ id: 'a', slug: 'a', name: 'Alpha', subgroup: 'AI', nextAction: 'do it' }),
      project({ id: 'b', slug: 'b', name: 'Beta', group: 'app' }),
      project({ id: 'c', slug: 'c', name: 'Gamma', status: 'paused' }),
      project({ id: 'd', slug: 'd', name: 'Delta', status: 'archived' }),
    ];
    const s = section(
      render({
        projects,
        details: { a: detail('a', { updatedAt: '2026-12-03T21:30:00.000Z', next: ['1', '2', '3', '4', '5'], focus: 'f' }) },
      }),
      6
    );
    expect(s).toContain('### Alpha (연구/AI)');
    expect(s).toContain('- 상태 기록: 10일 전 (오래됨)');
    expect(s).toContain('- 다음: 1 / 2 / 3\n');
    expect(s.split('### Beta')[1]).toContain('- 상태 기록 없음');
    expect(s).toContain('일시중지: Gamma');
    expect(s).not.toContain('### Gamma');
    expect(s).not.toContain('Delta');
  });

  it('T13 leak guard', () => {
    const S = 'LEAKSENTINEL';
    const text = render({
      projects: [
        project({ id: 'p', slug: 'p', name: 'Proj', summary: S, paths: [`/${S}`], links: [{ label: S, url: `https://${S}.example/x`, kind: 'public' }] }),
      ],
      tasks: [task({ id: '1', title: 'plain', description: S })],
      waiting: [
        wait({
          id: 'w', title: 'W', match: { from: 'a@b.org', subject: S },
          status: 'replied', reply: { messageId: 'm', from: `x@${S}.example`, subject: S, snippet: S, date: '2026-12-12T03:00:00Z' },
        }),
      ],
      papers: [paper({ id: 'pp', shortName: 'PP', stage: 'under_review', folderPath: `/${S}`, manuscriptId: S })],
      reviews: [review({ id: 'r', link: `https://${S}.example`, note: S, title: S, dueDate: '2026-12-20' })],
      details: {
        p: { projectId: 'p', collectedAt: NOW, openItems: { x: [S] }, status: { updatedAt: NOW, focus: null, next: [], blockers: [], done: [{ date: null, text: S }], checklist: [] } },
      },
    });
    expect(text).not.toContain(S);
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  });

  it('T14 null reads', () => {
    const failed = '불러오기 실패';
    const t = render({ tasks: null, details: {}, projects: [project({ id: 'p', slug: 'p', name: 'P' })] });
    const s2 = section(t, 2);
    expect(s2).toContain(failed);
    expect(s2.split('### 프로젝트 체크리스트')[0]).not.toContain('- 없음');

    const d = render({ details: null, projects: [project({ id: 'p', slug: 'p', name: 'P', nextAction: 'go' })] });
    expect(section(d, 2).split('### 프로젝트 체크리스트')[1]).toContain(failed);
    const s6 = section(d, 6);
    expect(s6.split(failed)).toHaveLength(2);
    expect(s6).toContain('- 다음 행동: go');
    expect(s6).not.toContain('상태 기록');

    const pn = render({
      projects: null,
      tasks: [task({ id: '1', title: 'linked', projectId: 'p' }), task({ id: '2', title: 'free' })],
      deadlines: [deadline({ id: 'd', title: 'dl linked', projectId: 'p' })],
      waiting: [wait({ id: 'w', title: 'wait linked', projectId: 'p' })],
      papers: [paper({ id: 'pp', shortName: 'paper linked', projectId: 'p' })],
    });
    expect(section(pn, 6)).toContain(failed);
    for (const x of ['linked']) expect(pn.replace('unlinked', '')).not.toContain(x);
    expect(pn).toContain('free');
  });

  it('T15 determinism', () => {
    const input = base({
      projects: [project({ id: 'a', slug: 'a', name: 'A' }), project({ id: 'b', slug: 'b', name: 'B' })],
      tasks: [task({ id: '1', title: 'x', dueDate: TODAY }), task({ id: '2', title: 'y', dueDate: TODAY }), task({ id: '3', title: 'z' })],
      deadlines: [deadline({ id: '1', title: 'm', dueDate: '2026-12-20' }), deadline({ id: '2', title: 'n', dueDate: '2026-12-20' })],
      reviews: [review({ id: 'r1', journal: 'J1' }), review({ id: 'r2', journal: 'J2' })],
      papers: [paper({ id: 'p1', shortName: 'P1' }), paper({ id: 'p2', shortName: 'P2' })],
      waiting: [wait({ id: 'w1', title: 'a' }), wait({ id: 'w2', title: 'b' })],
    });
    const rev = <T,>(x: T[] | null) => (x ? [...x].reverse() : x);
    const reversed: DriveSummaryInput = {
      ...input,
      projects: rev(input.projects), tasks: rev(input.tasks), deadlines: rev(input.deadlines),
      reviews: rev(input.reviews), papers: rev(input.papers), waiting: rev(input.waiting),
    };
    expect(renderDriveSummary(input)).toBe(renderDriveSummary(input));
    expect(renderDriveSummary(reversed)).toBe(renderDriveSummary(input));
  });

  it('T16 caps and truncation', () => {
    const tasks = Array.from({ length: 100 }, (_, i) => task({ id: `t${i}`, title: `todo ${i}`, sort: i }));
    const s = section(render({ tasks }), 2);
    expect(s.match(/^- todo /gm)).toHaveLength(15);
    expect(s).toContain('- 외 85건');

    const projects = Array.from({ length: 400 }, (_, i) => project({ id: `p${i}`, slug: `p${i}`, name: `Project ${i}`, nextAction: 'x'.repeat(100) }));
    const big = render({ projects });
    expect(big.length).toBeLessThanOrEqual(30_010);
    expect(big.endsWith('… (잘림)\n')).toBe(true);
  });
});
