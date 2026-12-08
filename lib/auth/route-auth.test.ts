import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { proxy } from '../../proxy';
import { SESSION_COOKIE, createSessionToken } from '@/lib/auth/session';

// Detection works on AST nodes (calls), never on comment text.
const ROOT = path.resolve(__dirname, '../..');
const API_DIR = path.join(ROOT, 'app/api');
const MACHINE_CALLS = new Set(['checkBearer', 'constantTimeEqual']);
const SESSION_CALLS = new Set(['requireUser']);
/** Routes knowingly protected only by proxy.ts (no in-handler check). */
const PROXY_ONLY = new Set(['/api/version']);

type Kind = 'machine' | 'session' | 'proxy-only';

function routeFiles(): string[] {
  return (fs.readdirSync(API_DIR, { recursive: true }) as string[])
    .map((f) => f.replace(/\\/g, '/'))
    .filter((f) => f === 'route.ts' || f.endsWith('/route.ts'))
    .sort();
}

function routeUrl(file: string): string {
  const segs = file
    .replace(/\/?route\.ts$/, '')
    .split('/')
    .filter((s) => s && !/^\(.*\)$/.test(s))
    .map((s) => s.replace(/^\[(?:\.\.\.)?(.*)\]$/, '$1'));
  return ['/api', ...segs].join('/');
}

function calledNames(source: string): Set<string> {
  const sf = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true);
  const names = new Set<string>();
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) names.add(n.expression.text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return names;
}

function classify(source: string): Kind {
  const names = calledNames(source);
  if ([...names].some((n) => MACHINE_CALLS.has(n))) return 'machine';
  if ([...names].some((n) => SESSION_CALLS.has(n))) return 'session';
  return 'proxy-only';
}

const routes = routeFiles().map((f) => ({
  file: f,
  url: routeUrl(f),
  kind: classify(fs.readFileSync(path.join(API_DIR, f), 'utf8')),
}));
const machine = routes.filter((r) => r.kind === 'machine');
const session = routes.filter((r) => r.kind === 'session');

const call = (p: string, cookie?: string) =>
  proxy(new NextRequest(`http://localhost${p}`, cookie ? { headers: { cookie: `${SESSION_COOKIE}=${cookie}` } } : undefined));

beforeAll(() => {
  vi.stubEnv('APP_PASSWORD', 'pw');
  vi.stubEnv('SESSION_SECRET', 's'.repeat(32));
});
afterAll(() => {
  vi.unstubAllEnvs();
});

describe('route auth coverage', () => {
  it('finds the route files', () => {
    expect(routes.length).toBeGreaterThan(10);
    expect(machine.length).toBeGreaterThan(10);
  });

  it('every machine-auth route passes the proxy without a cookie', async () => {
    for (const r of machine) {
      const res = await call(r.url);
      expect([r.url, res.status, res.headers.get('x-middleware-next')]).toEqual([r.url, 200, '1']);
    }
  });

  it('every session route redirects to /login without a cookie', async () => {
    for (const r of session) {
      const res = await call(r.url);
      expect([r.url, res.status]).toEqual([r.url, 307]);
      expect(res.headers.get('location')).toContain('/login?next=');
    }
  });

  it('every route is machine, session, or listed in PROXY_ONLY', () => {
    const bad = routes.filter((r) => r.kind === 'proxy-only' && !PROXY_ONLY.has(r.url)).map((r) => r.url);
    expect(bad, 'add requireUser() or list it in PROXY_ONLY').toEqual([]);
  });

  it('PROXY_ONLY has no stale entries', () => {
    for (const u of PROXY_ONLY) {
      const r = routes.find((x) => x.url === u);
      expect(r, `${u} does not exist`).toBeDefined();
      expect(r!.kind, `${u} now checks auth itself`).toBe('proxy-only');
    }
  });

  it('proxy-only routes are protected by the proxy', async () => {
    for (const u of PROXY_ONLY) expect((await call(u)).status).toBe(307);
  });

  it('no public /api prefix in proxy.ts is stale', () => {
    const sf = ts.createSourceFile('proxy.ts', fs.readFileSync(path.join(ROOT, 'proxy.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
    const prefixes: string[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'PUBLIC_PREFIXES' && n.initializer) {
        const walk = (m: ts.Node) => {
          if (ts.isStringLiteral(m) && m.text.startsWith('/api/')) prefixes.push(m.text);
          ts.forEachChild(m, walk);
        };
        walk(n.initializer);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(prefixes.length).toBeGreaterThan(5);
    for (const p of prefixes) {
      expect(
        machine.some((r) => r.url === p || r.url.startsWith(`${p}/`)),
        `${p} matches no machine route`
      ).toBe(true);
    }
  });
});

describe('proxy path matching', () => {
  it.each([
    '/privacy', '/terms', '/manifest.webmanifest', '/favicon.ico', '/apple-icon', '/icon.svg',
    '/api/capture', '/api/ingest', '/api/cron/daily', '/api/cron/evening', '/api/collector/config',
    '/api/agent-inbox', '/api/agent-inbox/done', '/api/routine/count', '/api/telegram/webhook',
    '/api/google/sync', '/api/google/waiting', '/api/google/mail-triage', '/api/trading/brief',
  ])('%s stays public (query strings irrelevant)', async (p) => {
    for (const url of [p, `${p}?x=1`]) {
      const res = await call(url);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-middleware-next')).toBe('1');
    }
  });

  it.each(['/api/capture-x', '/api/ingestion', '/api/cronx/daily', '/api/google/syncer', '/', '/api/export'])(
    '%s is protected',
    async (p) => {
      const res = await call(p);
      expect(res.status).toBe(307);
      expect(res.headers.get('location')).toContain('/login?next=');
    }
  );

  it('/login shows for signed-out users and redirects signed-in users to /', async () => {
    const out = await call('/login');
    expect(out.status).toBe(200);
    expect(out.headers.get('x-middleware-next')).toBe('1');

    const token = await createSessionToken('s'.repeat(32));
    const inn = await call('/login', token);
    expect(inn.status).toBe(307);
    expect(new URL(inn.headers.get('location')!).pathname).toBe('/');
  });
});
