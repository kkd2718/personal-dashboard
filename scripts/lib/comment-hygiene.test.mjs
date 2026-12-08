import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { advisory, citationHits, inScope, newHits } from './comment-hygiene.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const rules = (t) => citationHits(t).map((h) => h.rule);

describe('inScope', () => {
  it('true', () => {
    for (const p of ['lib/x.ts', 'components\\a.tsx', 'proxy.ts', 'scripts/lib/a.mjs']) expect(inScope(p)).toBe(true);
  });
  it('false', () => {
    for (const p of ['docs/PLAN.md', 'lib/x.test.ts', 'scripts/comment-hook.mjs', 'scripts/lib/comment-hygiene.mjs', 'node_modules/a.ts', 'app/globals.css'])
      expect(inScope(p)).toBe(false);
  });
});

describe('citationHits', () => {
  it.each([
    ['// foo (phase 2b)', 'phase-tag'],
    ['/** x (ux-advice.md §5.1) */', 'spec-section'],
    ['/** x (ux-advice.md) */', 'review-doc'],
    ['// see PLAN_AX.md', 'plan-doc'],
    ['// Addendum A', 'addendum'],
    ['// planner decision 1', 'decision-note'],
    ['// (seen 2026-09-28)', 'dated-note'],
    ['// 2026-09-27: decided', 'dated-note'],
  ])('%s -> %s', (line, rule) => {
    expect(rules(line)).toContain(rule);
  });

  it('ignores code and URLs', () => {
    expect(citationHits("const s = 'phase 2 §3';")).toEqual([]);
    expect(citationHits("fetch('https://x/2026-10-01')")).toEqual([]);
  });

  it('exempts Spec headers, verified notes, owner decisions and format examples', () => {
    for (const l of [
      '// Spec: docs/PLAN_AX.md',
      '// Verified live 2026-10-18: Haiku accepts disabled',
      '// Owner decision: weeks run Sun-Sat',
      "/** '2026-07-31' -> '7월 31일' */",
    ])
      expect(citationHits(l)).toEqual([]);
  });
});

describe('newHits', () => {
  it('reports only additions', () => {
    const r = newHits('// a (phase 2)', '// a (phase 2)\n// b (phase 3)');
    expect(r).toHaveLength(1);
    expect(r[0].line).toContain('b');
  });
  it('nothing after deletion or untouched tagged line', () => {
    expect(newHits('// a (phase 2)', '// a')).toEqual([]);
    expect(newHits('// a (phase 2)', '// a (phase 2)')).toEqual([]);
  });
});

describe('advisory', () => {
  it('null for no hits', () => expect(advisory('lib/x.ts', [])).toBeNull());
  it('valid JSON, 3 listed, +2 more', () => {
    const hits = Array.from({ length: 5 }, (_, i) => ({ rule: 'phase-tag', line: `// n${i} (phase 2)` }));
    const j = JSON.parse(advisory('lib/x.ts', hits));
    expect(j.hookSpecificOutput.hookEventName).toBe('PostToolUse');
    const ctx = j.hookSpecificOutput.additionalContext;
    expect(ctx.match(/\[phase-tag\]/g)).toHaveLength(3);
    expect(ctx).toContain('+2 more');
  });
});

describe('CLI', () => {
  const run = (stdin) => {
    const t0 = Date.now();
    const r = spawnSync('node', [path.join(REPO, 'scripts/comment-hook.mjs')], {
      input: stdin,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: REPO },
    });
    return { ...r, ms: Date.now() - t0 };
  };
  const edit = (file, s) =>
    JSON.stringify({ tool_name: 'Edit', cwd: REPO, tool_input: { file_path: path.join(REPO, file), old_string: '', new_string: s } });

  it('flags an added tag, quickly', () => {
    const r = run(edit('lib/x.ts', '// x (phase 9)'));
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.additionalContext).toContain('phase-tag');
    expect(r.ms).toBeLessThan(1500);
  });
  it('silent for out-of-scope paths and bad input', () => {
    for (const input of [edit('docs/x.md', '// x (phase 9)'), 'not json']) {
      const r = run(input);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe('');
      expect(r.stderr).toBe('');
    }
  });
});
