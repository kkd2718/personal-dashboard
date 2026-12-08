// Server-only: talks to the user's local trading dashboard. Never import from a client component.
if (typeof window !== 'undefined') {
  throw new Error('lib/status/trading.ts is server-only');
}

import { todayKST } from '@/lib/logic/dates';
import { alertItemId, alertTitle, type TradingAlert } from '@/lib/logic/trading-alert';
import { daemonStatusItems, type HealthDaemon } from '@/lib/logic/trading-daemon';
import type { StatusItem } from '@/lib/status/types';
import { memoize, withTimeout } from '@/lib/status/types';

const BASE_URL = process.env.TRADING_URL ?? 'http://127.0.0.1:8899';
const TIMEOUT_MS = 3000;
// Degraded results (offline/partial/error) are not cached so the next load retries.
const DEGRADED = new Set(['trading:offline', 'trading:partial', 'trading:error']);
const cached = memoize<StatusItem[]>(5 * 60 * 1000, (items) => !items.some((i) => DEGRADED.has(i.id)));

interface Overview {
  grand_total?: { real_total_krw?: number };
}

async function getJson<T>(path: string): Promise<T | null> {
  return withTimeout(
    async () => {
      const res = await fetch(`${BASE_URL}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) return null;
      return (await res.json()) as T;
    },
    TIMEOUT_MS,
    null
  );
}

/** GET-only status probe for the local trading dashboard. Never POSTs. Never throws. */
export async function tradingStatus(): Promise<StatusItem[]> {
  return cached('trading', async () => {
    try {
      const [alerts, health, overview] = await Promise.all([
        getJson<{ alerts: TradingAlert[] }>('/api/alerts'),
        getJson<{ daemons: HealthDaemon[] }>('/api/health'),
        getJson<Overview>('/api/overview'),
      ]);

      if (alerts === null && health === null && overview === null) {
        return [
          {
            id: 'trading:offline',
            severity: 'info',
            source: 'trading',
            projectId: 'p-trading-system',
            title: '계좌 대시보드가 꺼져 있어요 (PC)',
            detail: null,
            href: null,
          },
        ];
      }

      const items: StatusItem[] = [];
      const today = todayKST();
      if (alerts === null || health === null || overview === null) {
        items.push({
          id: 'trading:partial',
          severity: 'info',
          source: 'trading',
          projectId: 'p-trading-system',
          title: '계좌 대시보드 일부 응답 없음',
          detail: null,
          href: BASE_URL,
        });
      }

      for (const a of alerts?.alerts ?? []) {
        items.push({
          id: alertItemId(a),
          severity: a.severity,
          source: 'trading',
          projectId: 'p-trading-system',
          title: alertTitle(a),
          detail: null,
          href: BASE_URL,
        });
      }

      items.push(...daemonStatusItems(health?.daemons ?? [], alerts?.alerts ?? [], today, BASE_URL));

      if (overview) {
        const real = overview.grand_total?.real_total_krw;
        if (real != null) {
          items.push({
            id: 'trading:overview',
            severity: 'ok',
            source: 'trading',
            projectId: 'p-trading-system',
            title: '계좌 요약',
            detail: `실전 합계 ${Math.round(real).toLocaleString('ko-KR')}원`,
            href: BASE_URL,
          });
        }
      }

      return items;
    } catch (e) {
      return [
        {
          id: 'trading:error',
          severity: 'warn',
          source: 'trading',
          projectId: 'p-trading-system',
          title: '계좌 상태 확인 실패',
          detail: e instanceof Error ? e.message : String(e),
          href: BASE_URL,
        },
      ];
    }
  });
}

