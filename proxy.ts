// Next 16 proxy (formerly middleware). Session-cookie gate for every route outside isPublicPath();
// no-op without APP_PASSWORD+SESSION_SECRET; prod+Supabase without them -> 500, never open.
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { SESSION_COOKIE, shouldRefresh, verifySessionToken, createSessionToken } from '@/lib/auth/session';

// Matched as the path itself or a sub-path, so '/api/capture-x' is not public.
const PUBLIC_PREFIXES = [
  '/api/capture',
  '/api/ingest',
  '/api/cron',
  '/api/collector',
  '/api/agent-inbox',
  '/api/routine/count',
  '/api/telegram/webhook',
  '/api/google/sync',
  '/api/google/waiting',
  '/api/google/summary',
  '/api/google/memo',
  '/api/google/mail-triage',
  '/api/google/paper-digest',
  '/api/trading/brief',
];

function isPublicPath(pathname: string): boolean {
  return (
    pathname === '/privacy' ||
    pathname === '/terms' ||
    PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`)) ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/favicon.ico' ||
    pathname === '/apple-icon' ||
    pathname === '/icon.svg'
  );
}

function authConfigured(): boolean {
  return Boolean(process.env.APP_PASSWORD && process.env.SESSION_SECRET);
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (!authConfigured()) {
    // Never run a production+Supabase deploy open just because auth env was forgotten.
    if (process.env.NODE_ENV === 'production' && process.env.NEXT_PUBLIC_SUPABASE_URL) {
      return new NextResponse(
        'Auth not configured (APP_PASSWORD/SESSION_SECRET missing) in production with Supabase configured — refusing to serve.',
        { status: 500 }
      );
    }
    return NextResponse.next();
  }

  const secret = process.env.SESSION_SECRET as string;

  if (pathname === '/login') {
    // Already signed in — no need to show the login page again.
    const token = request.cookies.get(SESSION_COOKIE)?.value;
    const info = token ? await verifySessionToken(token, secret) : null;
    if (info) return NextResponse.redirect(new URL('/', request.url));
    return NextResponse.next();
  }

  if (isPublicPath(pathname)) return NextResponse.next();

  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const info = token ? await verifySessionToken(token, secret) : null;

  if (!info) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('next', `${pathname}${search}`);
    return NextResponse.redirect(loginUrl);
  }

  const response = NextResponse.next();
  if (shouldRefresh(info)) {
    const refreshed = await createSessionToken(secret);
    response.cookies.set(SESSION_COOKIE, refreshed, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 90 * 24 * 60 * 60,
    });
  }
  return response;
}

export const config = {
  matcher: [
    // Exclude Next internals and static assets; isPublicPath() handles the rest.
    '/((?!_next/static|_next/image|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
