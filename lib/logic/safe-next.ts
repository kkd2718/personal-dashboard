/** Post-login redirect target: same-origin paths only ('/x'), never '//host' or a backslash variant; else '/'. */
export function safeNext(next: string | undefined | null): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  return next;
}
