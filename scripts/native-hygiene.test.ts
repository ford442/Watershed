// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error — a plain .mjs build script, no declarations.
import { junkReason, staleNativeBuilds } from './check-tracked-junk.mjs';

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
    copyFileSync(resolve(repo, 'scripts/check-tracked-junk.mjs'), resolve(checkout, 'scripts/check-tracked-junk.mjs'));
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

  it('configures only pinned shipping Release flags and links the WASM database', () => {
    copyFileSync(resolve(repo, 'emscripten/build.sh'), resolve(checkout, 'emscripten/build.sh'));
    put('emscripten/EMCC_VERSION', '4.0.23\n');
    mkdirSync(resolve(checkout, 'bin'));
    put('bin/emcc', '#!/bin/sh\necho "emcc 4.0.23"\n');
    put('bin/emcmake', '#!/bin/sh\nprintf "%s\\n" "$@" > configure.args\nprintf "[]" > compile_commands.json\n');
    put('bin/cmake', '#!/bin/sh\nexit 99\n');
    execFileSync('chmod', ['+x', ...['emcc', 'emcmake', 'cmake'].map((name) => resolve(checkout, `bin/${name}`))]);
    const env = { ...process.env, PATH: `${resolve(checkout, 'bin')}:${process.env.PATH}` };
    const result = spawnSync('bash', ['emscripten/build.sh', '--compdb'], { cwd: checkout, env, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(resolve(checkout, 'emscripten/build/configure.args'), 'utf8')).toBe(
      `cmake\n..\n-DCMAKE_BUILD_TYPE=Release\n-DWATERSHED_OUTPUT_DIR=${checkout}/public\n`,
    );
    expect(readlinkSync(resolve(checkout, 'emscripten/compile_commands.json'))).toBe('build/compile_commands.json');
    const clangd = readFileSync(resolve(repo, '.clangd'), 'utf8');
    expect(clangd).toContain('CompilationDatabase: emscripten/build\n');
    expect(clangd).toContain('CompilationDatabase: emscripten/build-host\n');
    expect(clangd).toContain('--target=wasm32-unknown-emscripten');
    expect(clangd).toContain('--sysroot=../../emsdk/upstream/emscripten/cache/sysroot');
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
});
