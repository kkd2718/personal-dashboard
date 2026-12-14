import { describe, expect, it, vi } from 'vitest';
import { loadSummaryInput, type SummaryRepo } from './drive-summary-data';
import { PROJECT_DETAIL_META_PREFIX, RESOLVED_PROJECT_ITEMS_META_KEY } from '@/lib/logic/project-detail';
import { WAITING_META_KEY } from '@/lib/logic/waiting';

function fake(over: Partial<Record<keyof SummaryRepo, unknown>> = {}) {
  const getMeta = vi.fn(async () => null);
  const listMetaByPrefix = vi.fn(async () => ({}));
  const setMeta = vi.fn();
  const repo = {
    listProjects: async () => [],
    listTasks: async () => [],
    listDeadlines: async () => [],
    listReviews: async () => [],
    listPapers: async () => [],
    getMeta,
    listMetaByPrefix,
    setMeta,
    ...over,
  };
  return { repo: repo as unknown as SummaryRepo, getMeta, listMetaByPrefix, setMeta };
}

describe('loadSummaryInput', () => {
  it('L1 reads only the allow-listed meta keys and never writes', async () => {
    const { repo, getMeta, listMetaByPrefix, setMeta } = fake();
    await loadSummaryInput(repo, '2026-12-14', 'now');
    const keys = new Set([...getMeta.mock.calls, ...listMetaByPrefix.mock.calls].map((c) => (c as unknown as string[])[0]));
    expect(keys).toEqual(new Set([WAITING_META_KEY, PROJECT_DETAIL_META_PREFIX, RESOLVED_PROJECT_ITEMS_META_KEY]));
    expect(setMeta).not.toHaveBeenCalled();
  });

  it('L2 one failed read blanks only its own field', async () => {
    const { repo } = fake({ listTasks: async () => Promise.reject(new Error('down')) });
    const input = await loadSummaryInput(repo, '2026-12-14', 'now');
    expect(input.tasks).toBeNull();
    expect(input.projects).toEqual([]);
    expect(input.waiting).toEqual([]);
    expect(input.details).toEqual({});
  });
});
