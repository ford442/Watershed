#!/usr/bin/env node
/**
 * Typecheck guard (#593 A.1): no new module-level mutable state in the sim's layers.
 *
 * A run's state lives in its RunContext (src/sim/core/runScope.ts): a module
 * declares a slot with `defineRunState` and reads it on the active run, so two
 * runs in one process never share it and dropping a run resets it. Module-level
 * mutable state is how a run's state used to leak into the next one (and why a
 * second run could not exist in a process at all — #577 A.4).
 *
 * In src/systems, src/sim, src/vehicles and src/physics this fails on a
 * module-level declaration that holds mutable state:
 *   - any `let` / `var`;
 *   - a `const` whose initializer is a `new X(…)`, an array or object literal,
 *     or a call (a factory: `createRng(…)`, `createInputFrame()`, `create(…)`),
 * unless the declaration carries an annotation in a comment right above it or
 * on its line:
 *
 *   // run-state: session — why it outlives a run (a loader, a setting, a worker's own globals)
 *   // run-state: scratch — reused inside one call, never read before it is written
 *   // run-state: cache — a memo of a pure function, keyed so any run reads a right answer
 *   // run-state: #<issue> — per-run state not yet in the context (debt: the list only shrinks)
 *
 * Exempt: UPPER_SNAKE constants (by convention never written), `as const`
 * literals, `Object.freeze(…)`, and declarations built by `defineRunState`,
 * `traceName`, `lazyModule` / `lazyComponent`, and React's `createContext` / `forwardRef` /
 * `memo` (immutable handles). Tests,
 * __tests__/ and __mocks__/ are exempt. A ratchet like strict-buffers: new state
 * goes into a run slot, or it says, where it is declared, why it may not.
 *
 *   node scripts/check-run-state.mjs          # gate
 *   node scripts/check-run-state.mjs --list   # every annotated site, by kind (RUN_CONTEXT.md's inventory)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['src/systems', 'src/sim', 'src/vehicles', 'src/physics'];
const KINDS = /^run-state:\s*(session|scratch|cache|#\d+)\b/;
const IMMUTABLE_CALLS = /^(defineRunState|traceName|Object\.freeze|lazyModule|lazyComponent|createContext|forwardRef|memo|React\.memo)$/;

const isSource = (rel) =>
  /\.tsx?$/.test(rel) && !/\.test\.tsx?$/.test(rel) && !rel.endsWith('.d.ts') &&
  !rel.includes('/__tests__/') && !rel.includes('/__mocks__/');

function walk(dir, acc = []) {
  for (const name of readdirSync(join(root, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) walk(rel, acc);
    else if (isSource(rel)) acc.push(rel);
  }
  return acc;
}

function unwrap(node) {
  let n = node;
  while (n && (ts.isParenthesizedExpression(n) || ts.isSatisfiesExpression(n) || ts.isAsExpression(n) || ts.isTypeAssertionExpression?.(n))) {
    if (ts.isAsExpression(n) && n.type.getText() === 'const') return null; // `as const`: immutable
    n = n.expression;
  }
  return n;
}

/** Why `init` holds mutable state, or null. */
function mutableInit(init) {
  const n = unwrap(init);
  if (!n) return null;
  if (ts.isNewExpression(n)) return `new ${n.expression.getText()}`;
  if (ts.isArrayLiteralExpression(n)) return 'an array literal';
  if (ts.isObjectLiteralExpression(n)) return 'an object literal';
  if (ts.isCallExpression(n)) {
    const callee = n.expression.getText();
    if (IMMUTABLE_CALLS.test(callee)) return null;
    return `${callee}(…)`;
  }
  return null;
}

/** The `run-state:` annotation on the statement's leading comments or its line, or null. */
function annotationOf(sf, text, statement) {
  const comments = [
    ...(ts.getLeadingCommentRanges(text, statement.getFullStart()) ?? []),
    ...(ts.getTrailingCommentRanges(text, statement.getEnd()) ?? []),
  ];
  for (const range of comments) {
    const body = text.slice(range.pos, range.end).replace(/^\/\/\s?|^\/\*+\s?|\s?\*+\/$/g, '').trim();
    for (const line of body.split('\n')) {
      const m = line.replace(/^\s*\*\s?/, '').trim().match(KINDS);
      if (m) return { kind: m[1].startsWith('#') ? 'debt' : m[1], tag: m[1], text: line.trim() };
    }
  }
  return null;
}

const listMode = process.argv.includes('--list');
const unannotated = [];
const annotated = [];
for (const rel of DIRS.flatMap((dir) => walk(dir))) {
  const text = readFileSync(join(root, rel), 'utf8');
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const flags = statement.declarationList.flags;
    const isConst = (flags & ts.NodeFlags.Const) !== 0;
    for (const decl of statement.declarationList.declarations) {
      const name = decl.name.getText(sf);
      let why = null;
      if (!isConst) why = (flags & ts.NodeFlags.Let) !== 0 ? 'a module-level `let`' : 'a module-level `var`';
      else if (!/^[A-Z][A-Z0-9_]*$/.test(name) && decl.initializer) why = mutableInit(decl.initializer);
      if (!why) continue;
      const line = sf.getLineAndCharacterOfPosition(decl.getStart(sf)).line + 1;
      const note = annotationOf(sf, text, statement);
      if (note) annotated.push({ at: `${rel}:${line}`, name, ...note });
      else unannotated.push(`${rel}:${line}  ${name} — ${why}`);
    }
  }
}

if (listMode) {
  for (const kind of ['debt', 'session', 'cache', 'scratch']) {
    const rows = annotated.filter((a) => a.kind === kind);
    console.log(`\n## ${kind} (${rows.length})`);
    for (const a of rows) console.log(`${a.at}  ${a.name}  ${a.text}`);
  }
}

const debt = annotated.filter((a) => a.kind === 'debt');
if (unannotated.length > 0) {
  console.error('[run-state] module-level mutable state with no `run-state:` annotation (#593):');
  for (const row of unannotated) console.error(`    - ${row}`);
  console.error(
    '  Per-run state goes in a run slot (`defineRunState`, src/sim/core/runScope.ts; docs/reference/RUN_CONTEXT.md).\n' +
      '  Anything else says why where it is declared: `// run-state: session | scratch | cache | #<issue> — reason`.',
  );
  process.exit(1);
}
console.log(
  `[run-state] OK — ${annotated.length} annotated module-level site(s) ` +
    `(${annotated.length - debt.length} session / cache / scratch, ${debt.length} per-run debt).`,
);
