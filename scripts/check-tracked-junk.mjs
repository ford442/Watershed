#!/usr/bin/env node
/**
 * Typecheck guard (#559 A.1): no tool droppings in the index.
 *
 * Fails when `git ls-files` lists
 *   - any file under a tool directory (at any depth): .playwright-mcp (console logs and
 *     page snapshots), .idea (JetBrains project files), .Jules (agent notes), .aider*
 *     (aider history), .claude/worktrees (local agent worktrees); or
 *   - any `*.log` file.
 * Those directories are in .gitignore, but an ignore rule does not untrack what was
 * already committed, and `git add -f` or a stale index defeats it; this makes it a
 * red check. Remedy: `git rm -r --cached <path>` (keeps the files on disk).
 *
 * It also fails on a local emscripten/build* tree that would mislead clangd or a
 * contributor (#623 B.1, `nativeTreeProblems` in native-compdb.mjs): the retired
 * build-threads variant, an Emscripten tree configured by an emcc other than
 * emscripten/EMCC_VERSION, or a compile database with C++17 / fast-math. Host clang
 * trees (build-host*) are skipped, and a clean checkout has nothing to check.
 *
 * `--native` (pnpm typecheck:native) also fails on a tree that merely predates the
 * last change to emscripten/EMCC_VERSION (its mtime), which is otherwise a warning.
 *
 * Outside a git checkout (a source tarball) there is no index to check: the guard
 * says so and passes.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeTreeProblems } from './native-compdb.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** A path segment that marks a tool directory. */
const TOOL_DIR = /^(?:\.playwright-mcp|\.idea|\.Jules|\.aider.*)$/;

/** @returns {string | null} why `file` (a posix path from `git ls-files`) is junk, or null. */
export function junkReason(file) {
  const parts = file.split('/');
  const dirs = parts.slice(0, -1);
  const hit = dirs.find((segment) => TOOL_DIR.test(segment));
  if (hit) return `under tool directory ${hit}/`;
  for (let i = 0; i + 1 < dirs.length; i += 1) {
    if (dirs[i] === '.claude' && dirs[i + 1] === 'worktrees') return 'under tool directory .claude/worktrees/';
  }
  if (/\.log$/i.test(parts[parts.length - 1])) return 'a *.log file';
  return null;
}

function trackedFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return out.split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

/** Old local build trees are advisory only; a pin's checkout mtime is not its age. */
export function staleNativeBuilds(checkout, files) {
  let pinChangedMs;
  let entries;
  try {
    const options = { cwd: checkout, encoding: 'utf8' };
    const [timestamp, commit] = execFileSync('git', ['log', '-1', '--format=%ct %H', '--', 'emscripten/EMCC_VERSION'],
      options).trim().split(' ');
    if (!/^\d+$/.test(timestamp)) return [];
    // A shallow boundary is reported as a root commit even if the pin never
    // changed there. Without its parent, git cannot establish the change date.
    const shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], options).trim();
    if (shallow === 'true'
      && execFileSync('git', ['rev-list', '--parents', '-n', '1', commit], options).trim().split(' ').length === 1) return [];
    pinChangedMs = Number(timestamp) * 1000;
    entries = readdirSync(join(checkout, 'emscripten'), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.filter((entry) => {
    if (!entry.isDirectory() || !entry.name.startsWith('build')) return false;
    const path = `emscripten/${entry.name}`;
    if (files.some((file) => file.startsWith(`${path}/`))) return false;
    try {
      return statSync(join(checkout, path)).mtimeMs < pinChangedMs;
    } catch {
      return false; // A parallel build/cleanup may have removed the tree.
    }
  }).map((entry) => `emscripten/${entry.name}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = trackedFiles();
  if (!files) {
    console.log('[tracked-junk] not a git checkout; nothing to check.');
    process.exit(0);
  }
  const pin = readFileSync(join(root, 'emscripten/EMCC_VERSION'), 'utf8').trim();
  const trees = nativeTreeProblems(root, pin);
  for (const { tree, problems, fix } of trees) {
    console.error(`[tracked-junk] ${tree}/ is not a tree the pinned toolchain configured:`);
    for (const p of problems) console.error(`  - ${p}`);
    console.error(`  Fix: ${fix}`);
  }
  if (trees.length) process.exit(1);
  const stale = staleNativeBuilds(root, files);
  // `pnpm typecheck:native` (--native) turns the advisory into a failure: a build tree
  // from before the pin moved carries the old compiler's flags into clangd (#592).
  const strictNative = process.argv.includes('--native');
  for (const path of stale) {
    if (strictNative) {
      console.error(`[tracked-junk] ${path}/ predates the git change to emscripten/EMCC_VERSION.`);
    } else {
      console.warn(`[tracked-junk] warning: ${path}/ predates the git change to emscripten/EMCC_VERSION; remove/reconfigure this local build tree with the pinned toolchain.`);
    }
  }
  if (strictNative && stale.length) {
    console.error('  Fix: rm -rf emscripten/build* && bash scripts/emsdk-pinned.sh && pnpm native:compdb');
    process.exit(1);
  }
  const bad = files.map((file) => [file, junkReason(file)]).filter(([, why]) => why);
  if (bad.length) {
    console.error(`[tracked-junk] ${bad.length} tracked file(s) that are tool droppings (#559 A.1):`);
    for (const [file, why] of bad.slice(0, 20)) console.error(`  ${file}  (${why})`);
    if (bad.length > 20) console.error(`  … and ${bad.length - 20} more`);
    console.error('  Untrack them (the files stay on disk): git rm -r --cached <path>; the directories are in .gitignore.');
    process.exit(1);
  }
  console.log(`[tracked-junk] ok: ${files.length} tracked files, none under a tool directory or *.log.`);
}
