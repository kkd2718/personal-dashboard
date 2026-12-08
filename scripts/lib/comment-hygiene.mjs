// Plain JS, Node 18-safe. Advisory detector for citation-style comments (spec sections, plan/review
// docs, phase tags, dated notes). Pure; used by scripts/comment-hook.mjs (PostToolUse hook).

const SCOPE = /^(?:(?:app|lib|components|scripts)\/.+\.(?:ts|tsx|mjs|js)|proxy\.ts)$/;

/** True for source files whose comments the hook should check. */
export function inScope(relPath) {
  const p = String(relPath).replace(/\\/g, '/');
  if (!SCOPE.test(p)) return false;
  if (/\.test\./.test(p)) return false;
  if (/(^|\/)(node_modules|\.next)\//.test(p)) return false;
  if (p.startsWith('scripts/lib/comment-hygiene') || p === 'scripts/comment-hook.mjs') return false;
  return true;
}

/** Comment text of each line: the whole line for comment lines, else the part after ` // `. */
export function commentLines(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(\/\/|\/\*|\*|\{\/\*)/.test(line)) out.push(line);
    else {
      const i = line.indexOf(' // ');
      if (i >= 0) out.push(line.slice(i + 1));
    }
  }
  return out;
}

const SPEC_HEADER = /^\s*(\/\/|\*)\s*Spec: docs\/PLAN_[A-Z0-9_]+\.md\s*$/;
const RULES = [
  ['spec-section', /§/],
  ['plan-doc', /\bPLAN_[A-Z0-9_]+(\.md)?\b/],
  ['review-doc', /\b(ux|plan)-advice(\.md)?\b|docs\/reviews\//],
  ['phase-tag', /\bphase[ -]?[0-9][a-d]?\b|\bPost-3 polish\b|\(slice [0-9]+\)/i],
  ['addendum', /\bAddendum\b/],
  ['decision-note', /\bplanner decision\b|\blead-supplied\b|\bper (review|advice)\b/i],
  ['dated-note', /\(\s*(seen |since )?20\d\d-\d\d(-\d\d)?\b|(^|[\s(])20\d\d-\d\d(-\d\d)?:\s/],
];

/** Citation-style hits in the comments of `text`. */
export function citationHits(text) {
  const hits = [];
  for (const line of commentLines(text)) {
    if (SPEC_HEADER.test(line)) continue;
    for (const [rule, re] of RULES) {
      if (rule === 'dated-note' && /verified/i.test(line)) continue;
      if (re.test(line)) hits.push({ rule, line });
    }
  }
  return hits;
}

const key = (h) => `${h.rule}\u0000${h.line.trim()}`;

/** Hits present in `after` beyond their count in `before` (editing a tagged line adds nothing). */
export function newHits(before, after) {
  const seen = new Map();
  for (const h of citationHits(before)) seen.set(key(h), (seen.get(key(h)) ?? 0) + 1);
  const out = [];
  for (const h of citationHits(after)) {
    const n = seen.get(key(h)) ?? 0;
    if (n > 0) seen.set(key(h), n - 1);
    else out.push(h);
  }
  return out;
}

/** The hook's stdout JSON, or null when there is nothing to say. */
export function advisory(relPath, hits) {
  if (!hits.length) return null;
  const shown = hits.slice(0, 3).map((h) => `[${h.rule}] ${h.line.trim().slice(0, 100)}`);
  const more = hits.length > 3 ? ` (+${hits.length - 3} more)` : '';
  const msg =
    `comment-hygiene (advisory): ${relPath} gained citation-style comment(s): ${shown.join(' | ')}${more}. ` +
    "CLAUDE.md Conventions: comments state WHY/invariants only — drop §/PLAN/review/phase/date tags " +
    "(allowed: one 'Spec: docs/PLAN_X.md' header, dated 'verified' API notes).";
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: msg } });
}
