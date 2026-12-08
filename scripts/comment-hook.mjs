#!/usr/bin/env node
// PostToolUse hook (Edit|Write|MultiEdit): warns Claude when an edit adds citation-style comments.
// Advisory only: always exits 0, prints nothing on any error. Plain JS, Node 18-safe.
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { advisory, inScope, newHits } from './lib/comment-hygiene.mjs';

const MAX_BYTES = 512 * 1024;

async function main() {
  let raw = '';
  for await (const c of process.stdin) raw += c;
  const input = JSON.parse(raw);
  const ti = input.tool_input ?? {};
  if (typeof ti.file_path !== 'string') return;
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const rel = path.relative(root, path.resolve(root, ti.file_path)).replace(/\\/g, '/');
  if (rel.startsWith('..') || path.isAbsolute(rel) || !inScope(rel)) return;

  let before = '';
  let after = '';
  if (input.tool_name === 'Edit') {
    before = ti.old_string ?? '';
    after = ti.new_string ?? '';
  } else if (input.tool_name === 'MultiEdit') {
    const edits = Array.isArray(ti.edits) ? ti.edits : [];
    before = edits.map((e) => e.old_string ?? '').join('\n');
    after = edits.map((e) => e.new_string ?? '').join('\n');
  } else if (input.tool_name === 'Write') {
    after = ti.content ?? '';
    const r = spawnSync('git', ['-C', root, 'show', `HEAD:${rel}`], { encoding: 'utf8', timeout: 1500 });
    if (r.status === 0) before = r.stdout;
  } else return;
  if (after.length > MAX_BYTES) return;

  const out = advisory(rel, newHits(before, after));
  if (out) process.stdout.write(out + '\n');
}

main()
  .catch(() => {})
  .finally(() => process.exit(0));
