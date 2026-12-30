#!/usr/bin/env node
/**
 * Typecheck guard (#681): no behaviour keyed on a hard-coded segment number.
 *
 * Segment 14 is a waterfall on the meander and nowhere else. Code that asked for it by number
 * gave other maps the meander's effects and their own drops none, so what a segment is comes
 * from its data: `getSetPiece` / `useSetPiece` (systems/map/setPiece.ts).
 *
 * Fails on, in src/ (tests aside):
 *   - a segment index compared with a number (`currentSegmentIndex === 14`, `segment.id > 19`);
 *   - a `switch` on one with numbered cases;
 *   - a numbered table or list read with one (`PHASE[segmentIndex]`, `[13, 14].includes(id)`).
 * `0`, the run's first segment, is allowed, and so is `-1`, "no segment".
 *
 * A segment index is recognised by its name (`…SegmentIndex`, `segmentId`, `segIdx`,
 * `segment.index`, `seg.id`) or as a local declared from one (`const index = detail.segmentIndex`).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Exceptions, each with its reason: `'src/path.ts': 'why'`. */
const ALLOW = {
  'src/formats/level.validate.ts': 'generated from level.schema.json: its range checks, not behaviour',
  'src/formats/reach.validate.ts': 'generated from reach.schema.json: its range checks, not behaviour',
};

const INDEX_NAME = /^(?:[a-z]\w*S|s)egment(?:Index|Id|Idx)$|^segment(?:Index|Id|Idx)$|^seg(?:Index|Id|Idx)$/;
const SEGMENT_OBJECT = /^(?:\w*S|s)egment$|^seg$/;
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

const bare = (node) => {
  let n = node;
  while (n && (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n))) n = n.expression;
  return n;
};

/** The number a literal is, or null. */
function numberOf(node) {
  const n = bare(node);
  if (ts.isNumericLiteral(n)) return Number(n.text);
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(n.operand)) {
    return -Number(n.operand.text);
  }
  return null;
}

const isLevelNumber = (value) => value !== null && value !== 0 && value !== -1;

/**
 * @param {string} fileName
 * @param {string} text
 * @returns {{ line: number; code: string }[]}
 */
export function findSegmentIndexLiterals(fileName, text) {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  /** name → the blocks in which a local of that name holds a segment index. */
  const aliases = new Map();
  /** names of this file's tables keyed by numbers. */
  const numberedTables = new Set();

  const scopeOf = (node) => {
    let n = node.parent;
    while (n && !ts.isBlock(n) && !ts.isSourceFile(n)) n = n.parent;
    return n;
  };

  const isSegmentIndex = (node) => {
    const n = bare(node);
    if (ts.isIdentifier(n)) {
      if (INDEX_NAME.test(n.text)) return true;
      const scopes = aliases.get(n.text);
      if (!scopes) return false;
      for (let p = n.parent; p; p = p.parent) if (scopes.has(p)) return true;
      return false;
    }
    if (ts.isPropertyAccessExpression(n)) {
      if (INDEX_NAME.test(n.name.text)) return true;
      const owner = bare(n.expression);
      const ownerName = ts.isIdentifier(owner) ? owner.text : ts.isPropertyAccessExpression(owner) ? owner.name.text : '';
      return (n.name.text === 'index' || n.name.text === 'id') && SEGMENT_OBJECT.test(ownerName);
    }
    return false;
  };

  const collect = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const value = bare(node.initializer);
      if (isSegmentIndex(value)) {
        const scopes = aliases.get(node.name.text) ?? new Set();
        aliases.set(node.name.text, scopes.add(scopeOf(node)));
      }
      if (
        ts.isObjectLiteralExpression(value) &&
        value.properties.some((p) => p.name && ts.isNumericLiteral(p.name) && isLevelNumber(Number(p.name.text)))
      ) {
        numberedTables.add(node.name.text);
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(source);

  const found = [];
  const report = (node) => {
    found.push({
      line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
      code: node.getText().split('\n')[0],
    });
  };

  const numberedList = (node) => {
    let n = bare(node);
    if (ts.isNewExpression(n) && n.arguments?.length === 1) n = bare(n.arguments[0]);
    return ts.isArrayLiteralExpression(n) && n.elements.some((e) => isLevelNumber(numberOf(e)));
  };

  const visit = (node) => {
    if (ts.isBinaryExpression(node) && COMPARISONS.has(node.operatorToken.kind)) {
      const { left, right } = node;
      if (
        (isSegmentIndex(left) && isLevelNumber(numberOf(right))) ||
        (isSegmentIndex(right) && isLevelNumber(numberOf(left)))
      ) {
        report(node);
      }
    } else if (ts.isSwitchStatement(node) && isSegmentIndex(node.expression)) {
      for (const clause of node.caseBlock.clauses) {
        if (ts.isCaseClause(clause) && isLevelNumber(numberOf(clause.expression))) report(clause.expression);
      }
    } else if (ts.isElementAccessExpression(node) && isSegmentIndex(node.argumentExpression)) {
      const table = bare(node.expression);
      if (ts.isIdentifier(table) && numberedTables.has(table.text)) report(node);
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === 'includes' || node.expression.name.text === 'has') &&
      node.arguments.length === 1 &&
      isSegmentIndex(node.arguments[0]) &&
      numberedList(node.expression.expression)
    ) {
      report(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry !== '__tests__' && entry !== '__mocks__') out.push(...sourceFiles(path));
    } else if (/\.tsx?$/.test(entry) && !/\.(test|spec)\.tsx?$/.test(entry)) {
      out.push(path);
    }
  }
  return out;
}

/** @returns {{ files: number; violations: string[] }} */
export function checkSegmentIndex() {
  const files = sourceFiles(join(root, 'src'));
  const violations = [];
  for (const path of files) {
    const name = relative(root, path).replaceAll('\\', '/');
    if (name in ALLOW) continue;
    for (const { line, code } of findSegmentIndexLiterals(name, readFileSync(path, 'utf8'))) {
      violations.push(`${name}:${line}  ${code}`);
    }
  }
  return { files: files.length, violations };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { files, violations } = checkSegmentIndex();
  if (violations.length > 0) {
    console.error('[segment-index] behaviour keyed on a hard-coded segment number:');
    for (const violation of violations) console.error(`  - ${violation}`);
    console.error('  Ask the segment what it is: getSetPiece / useSetPiece (src/systems/map/setPiece.ts).');
    process.exit(1);
  }
  console.log(`[segment-index] ok — ${files} modules, none compare a segment index with a number.`);
}
