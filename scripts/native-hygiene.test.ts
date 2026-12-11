// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error — a plain .mjs build script, no declarations.
import { junkReason, staleNativeBuilds } from './check-tracked-junk.mjs';
// @ts-expect-error — a plain .mjs build script, no declarations.
import { FORBIDDEN_FLAGS, REQUIRED_FLAGS, clangdFragment, compdbProblems, nativeTreeProblems } from './native-compdb.mjs';

const repo = resolve(import.meta.dirname, '..');
let checkout: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' });
const put = (path: string, content: string) => writeFileSync(resolve(checkout, path), content);

beforeEach(() => {
  checkout = mkdtempSync(join(tmpdir(), 'watershed-native-'));
  mkdirSync(resolve(checkout, 'emscripten'), { recursive: true });
});
afterEach(() => rmSync(checkout, { recursive: true, force: true }));

describe('native build hygiene', () => {
  it('uses the git pin-change timestamp, not a fresh checkout mtime, and warns without failing', () => {
    git('init', '-q');
    put('emscripten/EMCC_VERSION', '4.0.23\n');
    put('.gitignore', 'emscripten/build-ignored/\n');
    mkdirSync(resolve(checkout, 'scripts'));
    for (const script of ['check-tracked-junk.mjs', 'native-compdb.mjs']) {
      copyFileSync(resolve(repo, `scripts/${script}`), resolve(checkout, `scripts/${script}`));
    }
    git('add', '.');
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Pin emcc'], {
      cwd: checkout, env: { ...process.env, GIT_AUTHOR_DATE: '2025-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2025-01-01T00:00:00Z' },
    });
    for (const name of ['build-ignored', 'build-untracked', 'build-new', 'build-tracked', 'other']) {
      mkdirSync(resolve(checkout, `emscripten/${name}`));
      utimesSync(resolve(checkout, `emscripten/${name}`), new Date('2024-01-01'), new Date('2024-01-01'));
    }
    put('emscripten/build-tracked/source.cpp', '');
    git('add', 'emscripten/build-tracked/source.cpp');
    utimesSync(resolve(checkout, 'emscripten/build-tracked'), new Date('2024-01-01'), new Date('2024-01-01'));
    utimesSync(resolve(checkout, 'emscripten/build-new'), new Date('2025-06-01'), new Date('2025-06-01'));
    utimesSync(resolve(checkout, 'emscripten/EMCC_VERSION'), new Date('2026-01-01'), new Date('2026-01-01'));
    const files = git('ls-files').trim().split('\n');
    expect(staleNativeBuilds(checkout, files).sort()).toEqual(['emscripten/build-ignored', 'emscripten/build-untracked']);
    const result = spawnSync('node', ['scripts/check-tracked-junk.mjs'], { cwd: checkout, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('warning: emscripten/build-ignored/');
    expect(result.stderr).toContain('warning: emscripten/build-untracked/');
    expect(result.stdout).toContain('[tracked-junk] ok');
    expect(junkReason('emscripten/error.log')).toBe('a *.log file');
    put('emscripten/error.log', '');
    git('add', 'emscripten/error.log');
    expect(spawnSync('node', ['scripts/check-tracked-junk.mjs'], { cwd: checkout }).status).toBe(1);
    // Simulate missing parent history without cloning or depending on checkout mtimes.
    put('.git/shallow', `${git('rev-parse', 'HEAD').trim()}\n`);
    expect(staleNativeBuilds(checkout, files)).toEqual([]);
  });

  it('skips the stale-tree advisory without git history', () => {
    expect(staleNativeBuilds(checkout, [])).toEqual([]);
  });

  describe('stale configured trees are fatal (#623 B.1)', () => {
    const tree = (name: string, cache: string, compdb?: unknown[], stamp?: string) => {
      mkdirSync(resolve(checkout, `emscripten/${name}`), { recursive: true });
      put(`emscripten/${name}/CMakeCache.txt`, cache);
      if (compdb) put(`emscripten/${name}/compile_commands.json`, JSON.stringify(compdb));
      if (stamp) put(`emscripten/${name}/.emcc-version`, `${stamp}\n`);
    };
    const emsdkCache = (emsdk: string) =>
      `CMAKE_CXX_COMPILER:FILEPATH=${emsdk}/upstream/emscripten/em++\n` +
      `CMAKE_TOOLCHAIN_FILE:FILEPATH=${emsdk}/upstream/emscripten/cmake/Modules/Platform/Emscripten.cmake\n`;
    const entry = (flags: string) => ({ file: 'swe.cpp', command: `/x/em++ ${flags} -c swe.cpp` });

    it('a clean checkout has nothing to check', () => {
      expect(nativeTreeProblems(checkout, '4.0.23')).toEqual([]);
    });

    it('fails the 3.1.56 / gnu++17 / fast-math tree from the issue, and says how to regenerate it', () => {
      tree('build', emsdkCache('/scratch/emsdk-3.1.56'), [entry('-std=gnu++17 -O3 -ffast-math')]);
      const [found, ...rest] = nativeTreeProblems(checkout, '4.0.23');
      expect(rest).toEqual([]);
      expect(found.tree).toBe('emscripten/build');
      expect(found.problems.join('\n')).toContain('emcc 3.1.56, pin is 4.0.23');
      expect(found.problems.join('\n')).toContain('-std=gnu++17');
      expect(found.problems.join('\n')).toContain('-ffast-math');
      expect(found.fix).toContain('pnpm native:compdb');
    });

    it('reads the version beside the compiler when no stamp exists, and passes a pinned tree', () => {
      const emsdk = resolve(checkout, 'emsdk');
      mkdirSync(resolve(emsdk, 'upstream/emscripten'), { recursive: true });
      writeFileSync(resolve(emsdk, 'upstream/emscripten/emscripten-version.txt'), '"4.0.23"\n');
      tree('build', emsdkCache(emsdk), [entry('-std=gnu++20 -O3 -ffp-contract=off')]);
      tree('build-debug', emsdkCache('/opt/whatever'), [entry('-std=c++20 -O0 -g')], '4.0.23');
      expect(nativeTreeProblems(checkout, '4.0.23')).toEqual([]);
      writeFileSync(resolve(emsdk, 'upstream/emscripten/emscripten-version.txt'), '3.1.56\n');
      expect(nativeTreeProblems(checkout, '4.0.23').map((t: { tree: string }) => t.tree)).toEqual(['emscripten/build']);
    });

    it('fails an Emscripten tree that cannot say which emcc configured it', () => {
      tree('build', emsdkCache('/opt/emsdk'));
      expect(nativeTreeProblems(checkout, '4.0.23')[0].problems[0]).toContain('unknown');
    });

    it('always fails the retired build-threads tree, and skips host clang trees', () => {
      tree('build-threads', emsdkCache('/opt/emsdk-4.0.23'), undefined, '4.0.23');
      tree('build-host', 'CMAKE_CXX_COMPILER:FILEPATH=/usr/bin/clang++\n', [entry('-std=gnu++17 -ffast-math')]);
      const found = nativeTreeProblems(checkout, '4.0.23');
      expect(found).toHaveLength(1);
      expect(found[0].tree).toBe('emscripten/build-threads');
      expect(found[0].fix).toBe('rm -rf emscripten/build-threads');
    });

    it('fails check-tracked-junk itself, not only typecheck:native', () => {
      git('init', '-q');
      put('emscripten/EMCC_VERSION', '4.0.23\n');
      mkdirSync(resolve(checkout, 'scripts'));
      for (const script of ['check-tracked-junk.mjs', 'native-compdb.mjs']) {
        copyFileSync(resolve(repo, `scripts/${script}`), resolve(checkout, `scripts/${script}`));
      }
      git('add', '.');
      tree('build', emsdkCache('/scratch/emsdk-3.1.56'), [entry('-std=gnu++17 -O3 -ffast-math')]);
      const result = spawnSync('node', ['scripts/check-tracked-junk.mjs'], { cwd: checkout, encoding: 'utf8' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Fix: rm -rf emscripten/build && pnpm native:compdb');
    });
  });

  it('configures only pinned shipping Release flags and links the WASM database', () => {
    copyFileSync(resolve(repo, 'emscripten/build.sh'), resolve(checkout, 'emscripten/build.sh'));
    mkdirSync(resolve(checkout, 'scripts'));
    copyFileSync(resolve(repo, 'scripts/native-compdb.mjs'), resolve(checkout, 'scripts/native-compdb.mjs'));
    put('emscripten/EMCC_VERSION', '4.0.23\n');
    mkdirSync(resolve(checkout, 'bin'));
    mkdirSync(resolve(checkout, 'sdk/upstream/emscripten/cache/sysroot/include'), { recursive: true });
    put('bin/emcc', '#!/bin/sh\necho "emcc 4.0.23"\n');
    const db = '[{"file":"swe.cpp","command":"em++ -std=gnu++20 -O3 -ffp-contract=off -msimd128 -fno-exceptions -fno-rtti -c swe.cpp"}]';
    put('bin/emcmake', `#!/bin/sh\nprintf "%s\\n" "$@" > configure.args\nprintf '%s' '${db}' > compile_commands.json\n`);
    put('bin/cmake', '#!/bin/sh\nexit 99\n');
    execFileSync('chmod', ['+x', ...['emcc', 'emcmake', 'cmake'].map((name) => resolve(checkout, `bin/${name}`))]);
    const env = { ...process.env, EMSDK: resolve(checkout, 'sdk'), PATH: `${resolve(checkout, 'bin')}:${process.env.PATH}` };
    const result = spawnSync('bash', ['emscripten/build.sh', '--compdb'], { cwd: checkout, env, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(resolve(checkout, 'emscripten/build/configure.args'), 'utf8')).toBe(
      `cmake\n..\n-DCMAKE_BUILD_TYPE=Release\n-DWATERSHED_OUTPUT_DIR=${checkout}/public\n` +
        `-DWATERSHED_VOICE_OUTPUT_DIR=${checkout}/src/systems/audio/riverVoice\n`,
    );
    expect(readlinkSync(resolve(checkout, 'emscripten/compile_commands.json'))).toBe('build/compile_commands.json');
    const clangd = readFileSync(resolve(repo, '.clangd'), 'utf8');
    expect(clangd).toContain('CompilationDatabase: emscripten/build\n');
    expect(clangd).toContain('CompilationDatabase: emscripten/build-host\n');
    // target + sysroot are generated from the configuring emsdk, not a relative path in the committed file
    expect(clangd).not.toMatch(/^\s*- --(sysroot|target)/m);
    const fragment = readFileSync(resolve(checkout, 'emscripten/.clangd'), 'utf8');
    expect(fragment).toContain('--target=wasm32-unknown-emscripten');
    expect(fragment).toContain(`--sysroot=${checkout}/sdk/upstream/emscripten/cache/sysroot`);
    expect(readFileSync(resolve(checkout, 'emscripten/build/.emcc-version'), 'utf8').trim()).toBe('4.0.23');
    expect(clangd).not.toContain('    - -msimd128');
    expect(existsSync(resolve(checkout, 'public/watershed_native.js'))).toBe(false);
    expect(spawnSync('bash', ['emscripten/build.sh', '--compdb', '--debug'], { cwd: checkout, env }).status).toBe(2);
    put('bin/emcc', '#!/bin/sh\necho "emcc 9.9.9"\n');
    expect(spawnSync('bash', ['emscripten/build.sh', '--compdb'], {
      cwd: checkout, env: { ...env, HOME: checkout, WATERSHED_ALLOW_EMCC_MISMATCH: '1' },
    }).status).toBe(1);
  });

  it('host sync preserves both live and dangling WASM symlinks, but refreshes a regular fallback', () => {
    const source = resolve(checkout, 'host.json');
    const destination = resolve(checkout, 'emscripten/compile_commands.json');
    const wasm = resolve(checkout, 'wasm.json');
    put('host.json', 'host');
    const sync = () => execFileSync('cmake', [
      `-DSOURCE=${source}`, `-DDESTINATION=${destination}`, '-P', resolve(repo, 'emscripten/sync_compile_commands.cmake'),
    ]);
    sync();
    expect(readFileSync(destination, 'utf8')).toBe('host');
    put('host.json', 'updated host');
    sync();
    expect(readFileSync(destination, 'utf8')).toBe('updated host');
    rmSync(destination);
    symlinkSync(wasm, destination);
    sync();
    expect(existsSync(wasm)).toBe(false);
    put('wasm.json', 'wasm');
    sync();
    expect(readlinkSync(destination)).toBe(wasm);
    expect(readFileSync(wasm, 'utf8')).toBe('wasm');
  });
  describe('shipping compile database (#592)', () => {
    const good = (file: string) => ({
      file,
      command: `/emsdk/upstream/emscripten/em++ -std=gnu++20 -O3 -ffp-contract=off -fno-math-errno -flto -msimd128 -mbulk-memory -fno-exceptions -fno-rtti -c ${file}`,
    });
    const stale = (file: string) => ({
      file,
      command: `/emsdk/upstream/emscripten/em++ -std=gnu++17 -O3 -ffast-math -msimd128 -c ${file}`,
    });

    it('accepts the flags CMakeLists.txt asks for, at the pinned compiler', () => {
      expect(compdbProblems([good('swe.cpp'), good('forces.cpp')], '4.0.23', '4.0.23')).toEqual([]);
    });

    it('names every way a 3.1.56-era tree differs: std, fp-contract, fast-math, compiler stamp', () => {
      const problems: string[] = compdbProblems([stale('swe.cpp')], '4.0.23', '3.1.56');
      const text = problems.join('\n');
      expect(text).toContain('configured with emcc 3.1.56, pin is 4.0.23');
      expect(text).toContain('-std=gnu++17');
      expect(text).toContain('missing -ffp-contract=off');
      expect(text).toContain('has -ffast-math');
      expect(compdbProblems([good('swe.cpp')], '4.0.23', null).join()).toContain('no .emcc-version stamp');
      expect(compdbProblems([], '4.0.23', '4.0.23')).toEqual(['the database is empty']);
    });

    it('is pinned to CMakeLists.txt: the standard and every required flag sit in its Release branch, none of the forbidden ones', () => {
      const cmake = readFileSync(resolve(repo, 'emscripten/CMakeLists.txt'), 'utf8');
      const code = cmake.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');
      expect(code).toContain('set(CMAKE_CXX_STANDARD 20)');
      for (const flag of REQUIRED_FLAGS as string[]) expect(code, flag).toContain(flag);
      for (const flag of FORBIDDEN_FLAGS as string[]) expect(code, flag).not.toContain(flag);
    });

    it('writes the editor fragment with the resolved sysroot and no relative path', () => {
      const fragment: string = clangdFragment('/opt/emsdk/upstream/emscripten/cache/sysroot');
      expect(fragment).toContain('--sysroot=/opt/emsdk/upstream/emscripten/cache/sysroot');
      expect(fragment).toContain('--target=wasm32-unknown-emscripten');
      expect(readFileSync(resolve(repo, '.clangd'), 'utf8')).not.toMatch(/^\s*- --sysroot/m);
    });

    it('typecheck:native fails, with a fix hint, on a build tree older than the pin; the default run only warns', () => {
      git('init', '-q');
      put('emscripten/EMCC_VERSION', '4.0.23\n');
      mkdirSync(resolve(checkout, 'scripts'));
      for (const script of ['check-tracked-junk.mjs', 'native-compdb.mjs']) {
      copyFileSync(resolve(repo, `scripts/${script}`), resolve(checkout, `scripts/${script}`));
    }
      git('add', '.');
      execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Pin emcc'], {
        cwd: checkout, env: { ...process.env, GIT_AUTHOR_DATE: '2025-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2025-01-01T00:00:00Z' },
      });
      mkdirSync(resolve(checkout, 'emscripten/build'));
      utimesSync(resolve(checkout, 'emscripten/build'), new Date('2024-01-01'), new Date('2024-01-01'));
      const strict = spawnSync('node', ['scripts/check-tracked-junk.mjs', '--native'], { cwd: checkout, encoding: 'utf8' });
      expect(strict.status).toBe(1);
      expect(strict.stderr).toContain('emscripten/build/ predates');
      expect(strict.stderr).toContain('Fix: rm -rf emscripten/build* && bash scripts/emsdk-pinned.sh && pnpm native:compdb');
      expect(spawnSync('node', ['scripts/check-tracked-junk.mjs'], { cwd: checkout }).status).toBe(0);
    });
  });
});
