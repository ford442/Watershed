#!/usr/bin/env node
/**
 * Typecheck guard (#608): `exactOptionalPropertyTypes`, ratcheted file by file.
 *
 * With the flag, `{ a?: number }` no longer accepts `{ a: undefined }`: "absent" and
 * "present but undefined" stop being the same value, which is the bug class behind
 * defaults that silently don't apply (`{ ...defaults, ...opts }` with `opts.x === undefined`).
 * A global flip is ~100 errors, so instead tsconfig.exact-optional.json turns the flag on,
 * this script runs it over src/, and the gate is the reverse of strict-buffers':
 *
 *   - scripts/exact-optional.json is the DEBT: files that still have errors under the flag.
 *   - an error in a file not on the list fails (new and split-out modules start clean);
 *   - a listed file that is now clean fails until it is removed (--write does it): the list
 *     can only shrink;
 *   - a listed file that no longer exists fails.
 *
 *   node scripts/check-exact-optional.mjs           # gate
 *   node scripts/check-exact-optional.mjs --write   # prune clean / missing entries
 *   node scripts/check-exact-optional.mjs --init    # (re)seed the list from today's errors — only ever
 *                                                     run once, when the ratchet is created
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const listPath = join(root, 'scripts', 'exact-optional.json');
const args = new Set(process.argv.slice(2));

let output = '';
try {
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.exact-optional.json', '--noEmit', '--pretty', 'false'], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
} catch (error) {
  output = `${error.stdout ?? ''}${error.stderr ?? ''}`;
  if (!/error TS\d+/.test(output)) throw error;
}

const errorsByFile = new Map();
for (const line of output.split('\n')) {
  const m = line.match(/^(src\/[^(]+)\(\d+,\d+\): error TS\d+/);
  if (!m) continue;
  errorsByFile.set(m[1], [...(errorsByFile.get(m[1]) ?? []), line]);
}

if (args.has('--init')) {
  writeFileSync(listPath, `${JSON.stringify([...errorsByFile.keys()].sort(), null, 2)}\n`);
  console.log(`[exact-optional] seeded ${errorsByFile.size} file(s) with ${[...errorsByFile.values()].reduce((n, e) => n + e.length, 0)} errors.`);
  process.exit(0);
}

const listed = JSON.parse(readFileSync(listPath, 'utf8'));
const regress = [...errorsByFile.keys()].filter((file) => !listed.includes(file)).sort();
const missing = listed.filter((file) => !existsSync(join(root, file)));
const paid = listed.filter((file) => existsSync(join(root, file)) && !errorsByFile.has(file));

if (args.has('--write') && (paid.length || missing.length)) {
  writeFileSync(listPath, `${JSON.stringify(listed.filter((f) => !paid.includes(f) && !missing.includes(f)), null, 2)}\n`);
  console.log(`[exact-optional] pruned ${paid.length} clean and ${missing.length} missing file(s) from the debt list.`);
  process.exit(regress.length ? 1 : 0);
}

if (regress.length > 0) {
  console.error('[exact-optional] exactOptionalPropertyTypes errors in files not on the debt list (scripts/exact-optional.json):');
  for (const file of regress) for (const line of errorsByFile.get(file)) console.error(`  ${line}`);
  console.error('  Fix them: an optional prop that may be explicitly undefined is typed `x?: T | undefined`; otherwise omit the key.');
}
if (paid.length > 0) {
  console.error('[exact-optional] files on the debt list that are now clean — remove them (node scripts/check-exact-optional.mjs --write):');
  for (const file of paid) console.error(`    - ${file}`);
}
if (missing.length > 0) {
  console.error('[exact-optional] debt-list files that no longer exist (--write removes them):');
  for (const file of missing) console.error(`    - ${file}`);
}
if (regress.length || paid.length || missing.length) process.exit(1);

console.log(`[exact-optional] ok — ${listed.length} file(s) of debt left (${[...errorsByFile.values()].reduce((n, e) => n + e.length, 0)} errors); everything else is clean.`);
