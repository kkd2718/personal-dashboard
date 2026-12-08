import type { TradingAlert } from '@/lib/logic/trading-alert';
import type { StatusItem } from '@/lib/status/types';

/** One daemon entry of the trading dashboard's /api/health. */
export interface HealthDaemon {
  label: string;
  state_id?: string | null;
  market?: string | null;
  mode?: string | null;
  expected_time?: string | null;
  last_run?: string | null;
  last_reconcile?: string | null;
  required_date?: string | null;
  next_due?: string | null;
  /** 'ok' | 'pending' (cache not synced yet, not a real delay) | 'warning' (real delay). Absent on older dashboards. */
  status?: string | null;
  dormant?: boolean;
  dormant_until?: string | null; // 'YYYY-MM-DD' — paused on purpose until then
}

/** '2026-07-31' -> '7월 31일' (ux-advice.md §6 absolute date format). */
export function formatDateKo(dateStr: string | null | undefined): string {
  if (!dateStr) return '알 수 없음';
  const [, m, d] = dateStr.slice(0, 10).split('-').map(Number);
  return `${m}월 ${d}일`;
}

/** How long a daemon has been silent, in Korean weeks/days (never raw hours/dates). */
export function sinceLabel(lastRun: string | null | undefined, today: string): string {
  if (!lastRun) return '오랫동안';
  const days = Math.round(
    (new Date(`${today}T00:00:00Z`).getTime() - new Date(`${lastRun.slice(0, 10)}T00:00:00Z`).getTime()) / 86_400_000
  );
  if (days < 14) return `${Math.max(days, 0)}일째`;
  return `${Math.floor(days / 7)}주째`;
}

/**
 * Status items for the daemon list. Trusts the dashboard's own `status` (its required_date already
 * accounts for holidays); only a dashboard without `status` falls back to the next_due < today rule.
 */
export function daemonStatusItems(
  daemons: HealthDaemon[],
  alerts: TradingAlert[],
  today: string,
  href: string
): StatusItem[] {
  const items: StatusItem[] = [];
  for (const d of daemons) {
    // Deliberately paused until a start date: say when it starts instead of "silent".
    if (d.dormant && d.dormant_until && d.dormant_until > today) {
      items.push({
        id: `trading:dormant:${d.label}`,
        severity: 'info',
        source: 'trading',
        projectId: 'p-trading-system',
        title: `${d.label} ${formatDateKo(d.dormant_until)} 시작 예정`,
        detail: null,
        href,
      });
      continue;
    }
    if (d.status === 'pending' || d.status === 'ok') continue;
    const delayed = d.status === 'warning' || (d.next_due != null && d.next_due < today);
    if (!delayed) continue;
    if (alerts.some((a) => a.message.includes(d.label))) continue;
    items.push({
      id: `trading:daemon:${d.label}`,
      severity: 'warn',
      source: 'trading',
      projectId: 'p-trading-system',
      title: `${d.label} 데몬이 ${sinceLabel(d.last_run, today)} 안 돌았어요`,
      detail: `마지막 ${formatDateKo(d.last_run)} · 예정 ${formatDateKo(d.next_due)}`,
      href,
    });
  }
  return items;
}
