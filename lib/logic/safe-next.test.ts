import { describe, expect, it } from 'vitest';
import { safeNext } from './safe-next';

describe('safeNext', () => {
  it('keeps same-origin paths with query', () => {
    expect(safeNext('/projects/x?tab=1')).toBe('/projects/x?tab=1');
    expect(safeNext('/')).toBe('/');
  });
  it('falls back to / for missing, external, protocol-relative and backslash forms', () => {
    const backslash = String.fromCharCode(92);
    for (const v of [undefined, null, '', 'https://evil.com', 'evil.com', '//evil.com', `/${backslash}evil.com`, `/${backslash}${backslash}evil.com`])
      expect(safeNext(v)).toBe('/');
  });
});
