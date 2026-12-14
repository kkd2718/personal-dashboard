// Spec: docs/plans/drive-summary.md
// The only reads behind the Drive summary. Each read fails on its own (null) so one outage blanks one
// section instead of the whole document; no writes, and only the three meta keys named below.
if (typeof window !== 'undefined') throw new Error('lib/drive-summary-data.ts is server-only');

import type { DriveSummaryInput } from '@/lib/logic/drive-summary';
import {
  PROJECT_DETAIL_META_PREFIX,
  RESOLVED_PROJECT_ITEMS_META_KEY,
  detailsByProjectId,
  type ResolvedProjectItems,
} from '@/lib/logic/project-detail';
import type { Repo } from '@/lib/repo';
import { loadWaiting } from '@/lib/waiting-data';

export type SummaryRepo = Pick<
  Repo,
  'listProjects' | 'listTasks' | 'listDeadlines' | 'listReviews' | 'listPapers' | 'getMeta' | 'listMetaByPrefix'
>;

export async function loadSummaryInput(repo: SummaryRepo, today: string, nowIso: string): Promise<DriveSummaryInput> {
  const soft = <T,>(p: Promise<T>) => p.catch(() => null);
  const [projects, tasks, deadlines, reviews, papers, waiting, details, resolved] = await Promise.all([
    soft(repo.listProjects()),
    soft(repo.listTasks()),
    soft(repo.listDeadlines()),
    soft(repo.listReviews()),
    soft(repo.listPapers()),
    soft(loadWaiting(repo)),
    soft(repo.listMetaByPrefix(PROJECT_DETAIL_META_PREFIX).then(detailsByProjectId)),
    soft(repo.getMeta<ResolvedProjectItems>(RESOLVED_PROJECT_ITEMS_META_KEY)),
  ]);
  return { today, nowIso, projects, tasks, deadlines, reviews, papers, waiting, details, resolved };
}
