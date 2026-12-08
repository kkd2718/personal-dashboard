import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Static check on the TypeScript AST (comments are never nodes): every exported server action
// awaits requireUser() as its first statement, or only returns a call to a guarded sibling.
const ACTIONS_DIR = path.resolve(__dirname, '../../app/actions');
/** Public by design: they run before a session exists. */
const ALLOW: Record<string, string[]> = { 'auth.ts': ['loginAction', 'logoutAction'] };

interface Analysis {
  fns: Map<string, ts.FunctionDeclaration>;
  unsupported: string[];
  isUseServer: boolean;
}

function analyze(source: string): Analysis {
  const sf = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true);
  const first = sf.statements[0];
  const isUseServer =
    !!first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === 'use server';
  const fns = new Map<string, ts.FunctionDeclaration>();
  const unsupported: string[] = [];
  for (const st of sf.statements) {
    const exported = ts.canHaveModifiers(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isExportAssignment(st)) unsupported.push('export =/default');
    else if (ts.isExportDeclaration(st) && !st.isTypeOnly) unsupported.push('export {…}');
    else if (exported) {
      if (ts.isFunctionDeclaration(st) && st.name) fns.set(st.name.text, st);
      else if (!ts.isTypeAliasDeclaration(st) && !ts.isInterfaceDeclaration(st)) unsupported.push(ts.SyntaxKind[st.kind]);
    }
  }
  return { fns, unsupported, isUseServer };
}

const unwrapAwait = (e: ts.Expression): ts.Expression => (ts.isAwaitExpression(e) ? unwrapAwait(e.expression) : e);

function guarded(fn: ts.FunctionDeclaration): boolean {
  const s = fn.body?.statements[0];
  if (!s || !ts.isExpressionStatement(s) || !ts.isAwaitExpression(s.expression)) return false;
  const c = s.expression.expression;
  return ts.isCallExpression(c) && ts.isIdentifier(c.expression) && c.expression.text === 'requireUser';
}

/** Names of exported functions that are not safe, given the guarded/delegating rules. */
function failures(a: Analysis): string[] {
  const memo = new Map<string, boolean>();
  const ok = (name: string, visiting: Set<string>): boolean => {
    if (memo.has(name)) return memo.get(name)!;
    const fn = a.fns.get(name);
    if (!fn || visiting.has(name)) return false;
    let res = guarded(fn);
    if (!res && fn.body?.statements.length === 1) {
      const s = fn.body.statements[0];
      if (ts.isReturnStatement(s) && s.expression) {
        const c = unwrapAwait(s.expression);
        if (ts.isCallExpression(c) && ts.isIdentifier(c.expression)) {
          res = ok(c.expression.text, new Set([...visiting, name]));
        }
      }
    }
    if (!visiting.size) memo.set(name, res);
    return res;
  };
  return [...a.fns.keys()].filter((n) => !ok(n, new Set()));
}

const files = fs
  .readdirSync(ACTIONS_DIR)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => ({ f, a: analyze(fs.readFileSync(path.join(ACTIONS_DIR, f), 'utf8')) }))
  .filter((x) => x.a.isUseServer);

describe('server actions require a session', () => {
  it('finds the action modules', () => {
    expect(files.length).toBeGreaterThanOrEqual(10);
  });

  it('every exported server action awaits requireUser() first or delegates to one that does', () => {
    const bad = files.flatMap(({ f, a }) =>
      failures(a)
        .filter((n) => !(ALLOW[f] ?? []).includes(n))
        .map((n) => `${f}:${n}`)
    );
    expect(bad).toEqual([]);
  });

  it('allow-list entries exist and are really unguarded', () => {
    for (const [f, names] of Object.entries(ALLOW)) {
      const x = files.find((y) => y.f === f);
      expect(x, `${f} missing`).toBeDefined();
      for (const n of names) {
        expect(x!.a.fns.has(n), `${f}:${n} not exported`).toBe(true);
        expect(failures(x!.a), `${f}:${n} is guarded now, drop it from ALLOW`).toContain(n);
      }
    }
  });

  it("'use server' files export only async function declarations", () => {
    for (const { f, a } of files) {
      expect(a.unsupported, `unsupported export form in a 'use server' file: ${f}`).toEqual([]);
      for (const [n, fn] of a.fns) {
        expect(fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword), `${f}:${n} must be async`).toBe(true);
      }
    }
  });
});

describe('detector sanity', () => {
  const bad = (src: string) => failures(analyze(src));
  const wrap = (body: string) => `'use server';\n${body}`;

  it('guarded -> ok', () => {
    expect(bad(wrap('export async function a() {\n  await requireUser();\n  return 1;\n}'))).toEqual([]);
  });
  it('requireUser() without await -> fail', () => {
    expect(bad(wrap('export async function a() {\n  requireUser();\n  return 1;\n}'))).toEqual(['a']);
  });
  it('requireUser as the second statement -> fail', () => {
    expect(bad(wrap('export async function a() {\n  const x = 1;\n  await requireUser();\n  return x;\n}'))).toEqual(['a']);
  });
  it('a delegation chain -> ok', () => {
    const src = wrap(
      'export async function g() {\n  await requireUser();\n}\nexport async function b() {\n  return g();\n}\nexport async function a() {\n  return await b();\n}'
    );
    expect(bad(src)).toEqual([]);
  });
  it('a delegation cycle -> fail', () => {
    const src = wrap('export async function a() {\n  return b();\n}\nexport async function b() {\n  return a();\n}');
    expect(bad(src).sort()).toEqual(['a', 'b']);
  });
  it('a comment alone -> fail', () => {
    expect(bad(wrap('export async function a() {\n  // await requireUser();\n  return 1;\n}'))).toEqual(['a']);
  });
  it('unsupported export forms are reported', () => {
    expect(analyze(wrap('export const a = async () => 1;')).unsupported.length).toBe(1);
    expect(analyze(wrap('async function a() {}\nexport { a };')).unsupported.length).toBe(1);
  });
});
