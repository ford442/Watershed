#!/usr/bin/env node
/**
 * CI guard: what a segment is comes from the map, not from its index. No
 * production source under src/ may compare a segment index with an integer
 * literal other than 0: `segmentIndex === 14` is right for one map only. Ask
 * `setPieceAt` (src/systems/map/setPiece.ts), or author the fact on the map.
 *
 * A segment index is a name like `segmentIndex` / `segmentId` /
 * `currentSegmentIndex`, `.index` / `.id` of a `segment` / `seg` / `frame`, or a
 * local assigned from one of those. Comparisons and `switch` cases are checked.
 * An index used as a lookup key (`[13, 14].includes(i)`, `TABLE[i]`) is not
 * seen: review catches those.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** path -> why its comparison is about the index itself. */
const ALLOWED = new Map([
  ['src/formats/level.validate.ts', 'generated from level.schema.json: the range a segment index may be authored in'],
  ['src/formats/reach.validate.ts', 'generated from reach.schema.json: the range a segment index may be authored in'],
]);

const INDEX_NAME = /^(seg|segment)(Index|Id|Idx)$|[a-z](Seg|Segment)(Index|Id|Idx)$/;
const SEGMENT_OBJECT = /^(seg|segment|frame)$|[a-z](Seg|Segment|Frame)$/;
const COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
]);

function unwrap(node) {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    node = node.expression;
  }
  return node;
}

function isSegmentIndex(node, aliases) {
  node = unwrap(node);
  if (ts.isIdentifier(node)) return INDEX_NAME.test(node.text) || aliases.has(node.text);
  if (ts.isPropertyAccessExpression(node)) {
    const name = node.name.text;
    if (INDEX_NAME.test(name)) return true;
    if (name !== 'index' && name !== 'id') return false;
    const owner = unwrap(node.expression);
    const ownerName = ts.isIdentifier(owner) ? owner.text : ts.isPropertyAccessExpression(owner) ? owner.name.text : '';
    return SEGMENT_OBJECT.test(ownerName);
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    // `frame?.segmentIndex ?? -1`, `segmentIndex + 1`.
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.PlusToken || op === ts.SyntaxKind.MinusToken) {
      return isSegmentIndex(node.left, aliases);
    }
  }
  return false;
}

/** The literal's value when `node` is an integer literal other than 0, else null. */
function forbiddenLiteral(node) {
  node = unwrap(node);
  let sign = 1;
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
    sign = -1;
    node = node.operand;
  }
  if (!ts.isNumericLiteral(node)) return null;
  const value = sign * Number(node.text);
  return Number.isInteger(value) && value !== 0 ? value : null;
}

/** Every comparison of a segment index with an integer literal in one source file. */
export function findSegmentLiterals(source, fileName = 'file.tsx') {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const aliases = new Set();
  const found = [];
  const report = (node) => {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    found.push({ line: line + 1, text: node.getText(file).split('\n')[0] });
  };
  const collect = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (isSegmentIndex(node.initializer, aliases)) aliases.add(node.name.text);
    }
    if (ts.isBindingElement(node) && node.propertyName && ts.isIdentifier(node.propertyName) && ts.isIdentifier(node.name)) {
      if (INDEX_NAME.test(node.propertyName.text)) aliases.add(node.name.text);
    }
    ts.forEachChild(node, collect);
  };
  const check = (node) => {
    if (ts.isBinaryExpression(node) && COMPARISONS.has(node.operatorToken.kind)) {
      const { left, right } = node;
      if (
        (isSegmentIndex(left, aliases) && forbiddenLiteral(right) !== null) ||
        (isSegmentIndex(right, aliases) && forbiddenLiteral(left) !== null)
      ) {
        report(node);
      }
    }
    if (ts.isSwitchStatement(node) && isSegmentIndex(node.expression, aliases)) {
      for (const clause of node.caseBlock.clauses) {
        if (ts.isCaseClause(clause) && forbiddenLiteral(clause.expression) !== null) report(clause.expression);
      }
    }
    ts.forEachChild(node, check);
  };
  collect(file);
  check(file);
  return found;
}

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.') || name === '__mocks__' || name === '__tests__') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      walk(p, acc);
      continue;
    }
    if (!/\.(ts|tsx|js|jsx|mjs)$/.test(name) || /\.(test|spec)\.[a-z]+$/.test(name)) continue;
    acc.push(p);
  }
  return acc;
}

function main() {
  const posixRel = (abs) => relative(root, abs).replaceAll('\\', '/');
  const hits = new Map();
  for (const file of walk(join(root, 'src'))) {
    const found = findSegmentLiterals(readFileSync(file, 'utf8'), file);
    if (found.length) hits.set(posixRel(file), found);
  }
  const unexpected = [...hits].filter(([f]) => !ALLOWED.has(f));
  const stale = [...ALLOWED.keys()].filter((f) => !hits.has(f));
  if (unexpected.length || stale.length) {
    console.error('[check-segment-literals] FAILED');
    for (const [f, found] of unexpected) {
      for (const { line, text } of found) {
        console.error(`  ${f}:${line}: ${text} — ask setPieceAt (systems/map/setPiece.ts) or author it on the map`);
      }
    }
    for (const f of stale) console.error(`  ${f}: allowlisted but compares no segment index — remove it from ALLOWED`);
    process.exit(1);
  }
  console.log('[check-segment-literals] ok — no segment index compared with a literal in src');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
