// Spec: docs/plans/drive-summary.md
import { NextResponse } from 'next/server';
import { checkBearer } from '@/lib/auth/bearer';
import { loadSummaryInput } from '@/lib/drive-summary-data';
import { todayKST } from '@/lib/logic/dates';
import { renderDriveSummary } from '@/lib/logic/drive-summary';
import { getRepo } from '@/lib/repo';

export const dynamic = 'force-dynamic';

/** For the main account's Apps Script `exportSummary`: the rendered state summary it writes into one
 * Google Doc. Same bearer token as /api/google/sync. */
export async function GET(request: Request) {
  const auth = checkBearer(request, process.env.GOOGLE_SYNC_TOKEN);
  if (auth === 'missing-config') {
    return NextResponse.json({ ok: false, error: 'GOOGLE_SYNC_TOKEN not configured' }, { status: 503 });
  }
  if (auth === 'unauthorized') {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }
  try {
    const repo = getRepo();
    const nowIso = new Date().toISOString();
    const text = renderDriveSummary(await loadSummaryInput(repo, todayKST(), nowIso));
    await repo.setMeta('integration:summary', { at: nowIso, detail: `${text.length}자` }).catch(() => {});
    return NextResponse.json({ ok: true, text }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    // No error text: it could echo stored content.
    return NextResponse.json({ ok: false, error: 'summary failed' }, { status: 500 });
  }
}
