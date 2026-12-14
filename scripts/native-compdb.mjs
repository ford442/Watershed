#!/usr/bin/env node
/**
 * Shipping compile database guard + editor fragment (#592).
 *
 * `pnpm native:compdb` configures emscripten/build with the pinned emcc
 * (emscripten/build.sh --compdb). clangd then reads that database, so it must
 * carry the flags the shipped wasm is built with — not those of whatever tree
 * was last configured on the machine (a 3.1.56 / C++17 / -ffast-math tree
 * silently misled the editor after the pin moved to 4.0.23 / C++20 / IEEE).
 *
 *   node scripts/native-compdb.mjs --verify [--if-present]
 *       Fail when emscripten/build/compile_commands.json differs from what
 *       emscripten/CMakeLists.txt asks for in Release: -std=c++20, -ffp-contract=off,
 *       -msimd128 and -O3 present, no -ffast-math / -Ofast / unsafe-math, compiler
 *       an em++ wrapper, and the configure stamp (.emcc-version, written by
 *       build.sh) equal to emscripten/EMCC_VERSION. --if-present passes when no
 *       database exists (a clean checkout has none; it is generated, not committed).
 *   node scripts/native-compdb.mjs --clangd <sysroot>
 *       Write emscripten/.clangd (git-ignored) adding --target and the sysroot of the
 *       emsdk that configured the database, resolved by build.sh from EMSDK /
 *       scripts/emsdk-pinned.sh. The committed root .clangd carries no path.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Flags CMakeLists.txt's Release branch puts on every shipping TU (native-hygiene.test.ts pins this list to the file). */
export const REQUIRED_FLAGS = ['-ffp-contract=off', '-msimd128', '-O3', '-fno-exceptions', '-fno-rtti'];
export const FORBIDDEN_FLAGS = ['-ffast-math', '-Ofast', '-funsafe-math-optimizations', '-fassociative-math'];
const STD = /^-std=(?:gnu|c)\+\+20$/;

const tokens = (entry) =>
  Array.isArray(entry.arguments) ? entry.arguments : String(entry.command ?? '').split(/\s+/).filter(Boolean);

/** @returns {string[]} one message per way `entries` differs from the shipping configuration. */
export function compdbProblems(entries, pinnedVersion, stampVersion) {
  const problems = [];
  if (!Array.isArray(entries) || entries.length === 0) return ['the database is empty'];
  if (stampVersion !== pinnedVersion) {
    problems.push(`configured with emcc ${stampVersion ?? 'unknown (no .emcc-version stamp)'}, pin is ${pinnedVersion}`);
  }
  const seen = new Map();
  const note = (msg, file) => seen.set(msg, [...(seen.get(msg) ?? []), file]);
  for (const entry of entries) {
    const argv = tokens(entry);
    const file = basename(String(entry.file ?? '?'));
    if (!/^em(?:\+\+|cc)(?:\.py|\.bat)?$/.test(basename(argv[0] ?? ''))) note(`compiler is ${argv[0] ?? '?'}, not em++`, file);
    const std = argv.find((a) => a.startsWith('-std='));
    if (!std || !STD.test(std)) note(`${std ?? 'no -std='} (want -std=gnu++20 / c++20)`, file);
    for (const flag of REQUIRED_FLAGS) if (!argv.includes(flag)) note(`missing ${flag}`, file);
    for (const flag of FORBIDDEN_FLAGS) if (argv.includes(flag)) note(`has ${flag}`, file);
  }
  for (const [msg, files] of seen) problems.push(`${msg} (${[...new Set(files)].slice(0, 4).join(', ')}${files.length > 4 ? ', …' : ''})`);
  return problems;
}

/** The variant retired in #533: any such tree is stale whatever configured it. */
const RETIRED_TREES = new Set(['build-threads']);

/** `KEY:TYPE=value` from a CMakeCache.txt, or null. */
function cacheValue(cache, key) {
  const m = cache.match(new RegExp(`^${key}:[A-Z]+=(.*)$`, 'm'));
  return m ? m[1].trim() : null;
}

/**
 * The emcc that configured an Emscripten tree: build.sh's `.emcc-version` stamp,
 * else `emscripten-version.txt` beside the compiler / toolchain file, else an
 * `emsdk-<version>` path segment; null when none says.
 */
function treeEmccVersion(dir, cache, readText) {
  const stamp = readText(join(dir, '.emcc-version'));
  if (stamp) return stamp.trim();
  const compiler = cacheValue(cache, 'CMAKE_CXX_COMPILER') ?? '';
  const toolchain = cacheValue(cache, 'CMAKE_TOOLCHAIN_FILE') ?? '';
  const roots = [dirname(compiler), toolchain.replace(/\/cmake\/Modules\/Platform\/Emscripten\.cmake$/, '')];
  for (const r of roots) {
    const text = r ? readText(join(r, 'emscripten-version.txt')) : null;
    if (text) return text.trim().replace(/^"|"$/g, '');
  }
  const m = `${compiler} ${toolchain}`.match(/emsdk[-_]?(\d+\.\d+\.\d+)/);
  return m ? m[1] : null;
}

/** An Emscripten tree (em++ / emcmake), as opposed to a host clang tree (build-host*). */
function isEmscriptenTree(cache) {
  const compiler = basename(cacheValue(cache, 'CMAKE_CXX_COMPILER') ?? '');
  return /^em(?:\+\+|cc)/.test(compiler) || /Emscripten\.cmake$/.test(cacheValue(cache, 'CMAKE_TOOLCHAIN_FILE') ?? '');
}

/**
 * #623 B.1: every configured emscripten/build* tree that would mislead clangd or a
 * contributor — the retired threads variant, an Emscripten tree configured by an
 * emcc other than the pin (or one that cannot say which), or a compile database
 * with C++17 / fast-math. Host trees (clang, `pnpm test:native`) are not shipping
 * builds and are skipped; a clean checkout has no tree and no problem.
 * @returns {{ tree: string, problems: string[], fix: string }[]}
 */
export function nativeTreeProblems(checkout, pin, readText = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null)) {
  let names;
  try {
    names = readdirSync(join(checkout, 'emscripten'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith('build'))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const dir = join(checkout, 'emscripten', name);
    const tree = `emscripten/${name}`;
    if (RETIRED_TREES.has(name)) {
      out.push({ tree, problems: ['the threads variant was retired in #533'], fix: `rm -rf ${tree}` });
      continue;
    }
    const cache = readText(join(dir, 'CMakeCache.txt'));
    if (!cache || !isEmscriptenTree(cache)) continue;
    const problems = [];
    const version = treeEmccVersion(dir, cache, readText);
    if (version !== pin) problems.push(`configured with emcc ${version ?? 'unknown (no .emcc-version stamp, no version beside the compiler)'}, pin is ${pin}`);
    const db = readText(join(dir, 'compile_commands.json'));
    if (db) {
      let entries = [];
      try {
        entries = JSON.parse(db);
      } catch {
        problems.push('compile_commands.json does not parse');
      }
      const flags = new Set(entries.flatMap((e) => tokens(e)));
      const std = [...flags].find((a) => a.startsWith('-std=') && !STD.test(a));
      if (std) problems.push(`compile database has ${std} (CMakeLists.txt ships C++20)`);
      for (const flag of FORBIDDEN_FLAGS) if (flags.has(flag)) problems.push(`compile database has ${flag} (CMakeLists.txt ships IEEE math)`);
    }
    if (problems.length) {
      const fix = name === 'build' ? `rm -rf ${tree} && pnpm native:compdb` : `rm -rf ${tree} (reconfigure with the pinned emcc: bash scripts/emsdk-pinned.sh)`;
      out.push({ tree, problems, fix });
    }
  }
  return out;
}

/** The emscripten/.clangd fragment: target + sysroot for shipping TUs, nothing else. */
export function clangdFragment(sysroot) {
  return `# Generated by \`pnpm native:compdb\` (scripts/native-compdb.mjs) — git-ignored, do not edit.
# The sysroot of the emsdk that configured emscripten/build, resolved from EMSDK /
# scripts/emsdk-pinned.sh; merged over the root .clangd.
If:
  PathMatch: .*\\.(c|cpp|h|hpp)
  PathExclude: (host_smoke\\.cpp|.*_fuzz\\.cpp|fuzz_input\\.h|native_digest\\.h|.*_goldens\\.h)
CompileFlags:
  Add:
    - --target=wasm32-unknown-emscripten
    - --sysroot=${sysroot}
`;
}

function main(argv) {
  const pin = readFileSync(join(root, 'emscripten/EMCC_VERSION'), 'utf8').trim();
  if (argv.includes('--clangd')) {
    const sysroot = argv[argv.indexOf('--clangd') + 1];
    if (!sysroot || !isAbsolute(resolve(sysroot)) || !existsSync(join(resolve(sysroot), 'include'))) {
      console.error(`[native:compdb] no emscripten sysroot at '${sysroot ?? ''}' (expected <emsdk>/upstream/emscripten/cache/sysroot with include/).`);
      console.error('  Run `bash scripts/emsdk-pinned.sh`, then `pnpm native:compdb`.');
      return 1;
    }
    writeFileSync(join(root, 'emscripten/.clangd'), clangdFragment(resolve(sysroot)));
    console.log(`[native:compdb] emscripten/.clangd → sysroot ${resolve(sysroot)}`);
    return 0;
  }
  if (argv.includes('--verify')) {
    const db = join(root, 'emscripten/build/compile_commands.json');
    if (!existsSync(db)) {
      if (argv.includes('--if-present')) {
        console.log('[native:compdb] no emscripten/build database (clean checkout); nothing to verify. `pnpm native:compdb` generates it.');
        return 0;
      }
      console.error('[native:compdb] emscripten/build/compile_commands.json is missing. Run `pnpm native:compdb`.');
      return 1;
    }
    const stamp = join(root, 'emscripten/build/.emcc-version');
    const problems = compdbProblems(JSON.parse(readFileSync(db, 'utf8')), pin, existsSync(stamp) ? readFileSync(stamp, 'utf8').trim() : null);
    if (problems.length) {
      console.error('[native:compdb] emscripten/build does not match the shipping build (emscripten/CMakeLists.txt, emcc ' + pin + '):');
      for (const p of problems) console.error(`  - ${p}`);
      console.error('  Fix: rm -rf emscripten/build && bash scripts/emsdk-pinned.sh && pnpm native:compdb');
      return 1;
    }
    console.log(`[native:compdb] ok: emscripten/build matches the shipping flags (emcc ${pin}, C++20, IEEE, SIMD).`);
    return 0;
  }
  console.error('usage: native-compdb.mjs --verify [--if-present] | --clangd <sysroot>');
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
