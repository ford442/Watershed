#!/usr/bin/env node
/**
 * build-textures — encode the rock / concrete PBR sets to KTX2 (#466 Phase D, #597 C.3).
 *
 *   bash scripts/ktx-pinned.sh                 # once: the pinned `ktx` → ./ktx-sdk
 *   node scripts/build-textures.mjs            # (pnpm build:textures) sources → public/textures/
 *   node scripts/build-textures.mjs --check    # (pnpm check:textures) re-encode in a temp dir;
 *                                              # exit 1 if public/textures/ differs or is over budget
 *
 * The texture twin of build-assets.mjs. Needs KTX-Software's `ktx` at exactly the version in
 * textures/KTX_VERSION: <repo>/ktx-sdk (scripts/ktx-pinned.sh) first, then KTX_BIN, then PATH,
 * and any other version is refused. Basis output is byte-stable for one encoder version (and
 * across thread counts), not across versions, so the pin is what makes `--check` meaningful.
 * Not a `pnpm build` dependency: the outputs are committed under public/textures/.
 *
 * Sets (TEXTURE_SETS below): Rock031 is the canyon default and keeps its JPGs in public/ as
 * the fallback for a GPU with no compressed target (src/rendering/ktx2Textures.ts). The biome
 * sets (#597 C.2; CC0, ambientCG) keep their sources in textures/src/<Set>/, are KTX2-only and
 * never precached: a GPU that can't take KTX2 draws Rock031 under the biome's palette instead.
 *
 * Encoding per map (all RGB, never single-channel: three samples roughness from G and AO from
 * R, and a single-channel KTX2 can transcode to BC4/EAC R11, where G reads 0):
 *   Color             ETC1S (BasisLZ), sRGB transfer — albedo tolerates it best.
 *   NormalGL          UASTC + zstd, linear — ETC1S smears normals. Never --normal-mode: it
 *                     repacks to RGB=X, A=Y, and three's normalMap reads RGB=XYZ.
 *   Roughness         ETC1S, linear (biome sets). Rock031 keeps UASTC + zstd: it was encoded
 *                     that way first and its banding was what the UASTC choice fixed, so its
 *                     committed bytes stay as they are.
 *   AmbientOcclusion  ETC1S, linear. Optional: a set without one (Concrete034) uses no AO map.
 *   Displacement      ETC1S, linear.
 * Every map gets a full mip chain (the JPGs get theirs from the GPU at upload; a compressed
 * texture can't, so it ships them), and rows are stored bottom-first
 * (--convert-texcoord-origin bottom-left): a JPG is flipped by three at upload (flipY), a
 * compressed texture can't be, so the file carries the flip and both paths sample identical
 * texels at identical UVs.
 *
 * Budget: `textureMaxBytes` in build-budget.json caps all of public/textures/ (raw bytes);
 * `--check` enforces it, and scripts/check-build-manifest.mjs enforces it on build/textures/.
 *
 * The Basis transcoder is not copied: KTX2Loader (r185) resolves it with
 * `new URL('../libs/basis/…', import.meta.url)`, which Vite emits as a hashed asset of the
 * installed three — so it can never drift from the loader that speaks to it.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(rootDir, 'public');
const outDir = path.join(publicDir, 'textures');
const srcDir = path.join(rootDir, 'textures', 'src');
const PIN = fs.readFileSync(path.join(rootDir, 'textures', 'KTX_VERSION'), 'utf8').trim();

const ETC1S = ['--encode', 'basis-lz', '--clevel', '4', '--qlevel', '192'];
const UASTC = ['--encode', 'uastc', '--uastc-quality', '2', '--zstd', '18'];
const SRGB = ['--format', 'R8G8B8_SRGB'];
const LINEAR = ['--format', 'R8G8B8_UNORM', '--assign-tf', 'linear'];

/** The five maps in the order the runtime loads them (src/constants/trackTextures.ts). */
export const TEXTURE_MAPS = ['Color', 'NormalGL', 'Roughness', 'AmbientOcclusion', 'Displacement'];

/** One map's encoder flags. `roughness` is the only per-set choice (see the header). */
function mapArgs(map, roughness) {
  switch (map) {
    case 'Color':
      return [...SRGB, ...ETC1S];
    case 'NormalGL':
      return [...LINEAR, ...UASTC];
    case 'Roughness':
      return [...LINEAR, ...(roughness === 'uastc' ? UASTC : ETC1S)];
    default:
      return [...LINEAR, ...ETC1S];
  }
}

/**
 * Every encoded set. `src(map)` is the source JPG; a map whose source is missing is allowed
 * only when listed in `optional` (it then has no KTX2 either). `licence` / `source` are the
 * provenance the runtime table (trackTextures.ts) repeats.
 */
export const TEXTURE_SETS = [
  {
    id: 'Rock031',
    src: (map) => path.join(publicDir, `Rock031_1K-JPG_${map}.jpg`),
    roughness: 'uastc',
    optional: [],
    licence: 'CC0-1.0',
    source: 'https://ambientcg.com/a/Rock031',
  },
  {
    id: 'Rock058',
    src: (map) => path.join(srcDir, 'Rock058', `Rock058_1K-JPG_${map}.jpg`),
    roughness: 'etc1s',
    optional: [],
    licence: 'CC0-1.0',
    source: 'https://ambientcg.com/a/Rock058',
  },
  {
    id: 'Rock029',
    src: (map) => path.join(srcDir, 'Rock029', `Rock029_1K-JPG_${map}.jpg`),
    roughness: 'etc1s',
    optional: [],
    licence: 'CC0-1.0',
    source: 'https://ambientcg.com/a/Rock029',
  },
  {
    id: 'Concrete034',
    src: (map) => path.join(srcDir, 'Concrete034', `Concrete034_1K-JPG_${map}.jpg`),
    roughness: 'etc1s',
    optional: ['AmbientOcclusion'],
    licence: 'CC0-1.0',
    source: 'https://ambientcg.com/a/Concrete034',
  },
];

/** Every (set, map) that has a source: { input, out, args }. Throws on a missing required map. */
export function plannedTextures() {
  const planned = [];
  for (const set of TEXTURE_SETS) {
    for (const map of TEXTURE_MAPS) {
      const input = set.src(map);
      if (!fs.existsSync(input)) {
        if (set.optional.includes(map)) continue;
        throw new Error(`build-textures: ${set.id} has no ${map} source (${path.relative(rootDir, input)})`);
      }
      planned.push({ input, out: `${set.id}_${map}.ktx2`, args: mapArgs(map, set.roughness) });
    }
  }
  return planned;
}

/** The pinned `ktx`: ./ktx-sdk, then KTX_BIN, then PATH; any version but the pin is refused. */
function resolveKtx() {
  const local = path.join(rootDir, 'ktx-sdk', 'bin', 'ktx');
  const candidates = [fs.existsSync(local) ? local : null, process.env.KTX_BIN, 'ktx'].filter(Boolean);
  const libDir = path.join(rootDir, 'ktx-sdk', 'lib');
  const env = { ...process.env };
  if (fs.existsSync(libDir)) {
    env.LD_LIBRARY_PATH = [libDir, env.LD_LIBRARY_PATH].filter(Boolean).join(path.delimiter);
    env.DYLD_LIBRARY_PATH = [libDir, env.DYLD_LIBRARY_PATH].filter(Boolean).join(path.delimiter);
  }
  const seen = [];
  for (const bin of candidates) {
    let version;
    try {
      version = execFileSync(bin, ['--version'], { encoding: 'utf8', env }).match(/\d+\.\d+\.\d+/)?.[0];
    } catch {
      continue;
    }
    if (version === PIN) return { bin, env };
    seen.push(`${bin} is ${version ?? 'an unknown version'}`);
  }
  console.error(
    `build-textures: needs KTX-Software ktx ${PIN} (textures/KTX_VERSION)` +
      (seen.length ? `; found ${seen.join(', ')}` : '; none found') +
      '.\n  Run `bash scripts/ktx-pinned.sh` (installs it into ./ktx-sdk), or set KTX_BIN.',
  );
  process.exit(1);
}

function budget() {
  const raw = JSON.parse(fs.readFileSync(path.join(rootDir, 'build-budget.json'), 'utf8'));
  if (typeof raw.textureMaxBytes !== 'number') throw new Error('build-budget.json has no textureMaxBytes');
  return raw.textureMaxBytes;
}

function encode(ktx, planned, dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const { input, out, args } of planned) {
    const output = path.join(dir, out);
    fs.rmSync(output, { force: true });
    execFileSync(
      ktx.bin,
      ['create', ...args, '--generate-mipmap', '--convert-texcoord-origin', 'bottom-left', input, output],
      { stdio: ['ignore', 'inherit', 'inherit'], env: ktx.env },
    );
  }
}

const kB = (bytes) => `${(bytes / 1024).toFixed(0)} kB`;

function main() {
  const check = process.argv.includes('--check');
  const ktx = resolveKtx();
  const planned = plannedTextures();
  const limit = budget();
  console.log(`build-textures: ktx ${PIN} (${ktx.bin}), ${planned.length} maps in ${TEXTURE_SETS.length} sets`);

  const target = check ? fs.mkdtempSync(path.join(os.tmpdir(), 'watershed-textures-')) : outDir;
  const problems = [];
  try {
    encode(ktx, planned, target);
    const expected = new Set(planned.map((p) => p.out));
    let total = 0;
    for (const { input, out } of planned) {
      const built = fs.readFileSync(path.join(target, out));
      total += built.byteLength;
      console.log(`  ${path.relative(rootDir, input)} (${kB(fs.statSync(input).size)}) → textures/${out} (${kB(built.byteLength)})`);
      if (check) {
        const committed = path.join(outDir, out);
        if (!fs.existsSync(committed)) problems.push(`public/textures/${out} is missing`);
        else if (Buffer.compare(fs.readFileSync(committed), built) !== 0) problems.push(`public/textures/${out} differs from its source`);
      }
    }
    for (const file of fs.existsSync(outDir) ? fs.readdirSync(outDir).sort() : []) {
      if (expected.has(file)) continue;
      if (check) problems.push(`public/textures/${file} has no source set in scripts/build-textures.mjs`);
      else fs.rmSync(path.join(outDir, file));
    }
    console.log(`build-textures: ${kB(total)} of ${kB(limit)} (textureMaxBytes)`);
    if (total > limit) problems.push(`public/textures/ is ${total} B, over textureMaxBytes ${limit} B (+${total - limit} B)`);
  } finally {
    if (check) fs.rmSync(target, { recursive: true, force: true });
  }

  if (problems.length > 0) {
    console.error(`build-textures${check ? ' --check' : ''}:`);
    for (const p of problems) console.error(`  - ${p}`);
    if (check) console.error('Run `pnpm build:textures` (with the pinned ktx: `bash scripts/ktx-pinned.sh`) and commit public/textures/.');
    process.exit(1);
  }
  if (check) console.log('build-textures --check: ok — public/textures/ matches its sources.');
}

main();
