/**
 * registry.ts — the verifier bundles this service can run (#660 B).
 *
 * A run is verified by the game it was played on. The bundles sit in one directory, a folder per
 * build (server/scripts/build-verifier.mjs); a deploy adds its own beside those already there. The
 * newest is always loaded, and an older one for a grace window after the build that replaced it
 * arrived, so a page opened before a deploy (or an offline install) can still send its run.
 *
 * Several builds can carry the same (abi, wasm, sim) stamp: `sim` hashes the tuning tables, not
 * the code. So a stamp names candidates, newest first, and the re-simulation decides.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface BuildStamp {
  abi: number;
  wasm: string;
  sim: string;
}

export interface VerifierBuild extends BuildStamp {
  key: string;
  commit: string;
  builtAt: number;
  bundle: URL;
}

/** Most builds one submission is tried on. */
const MAX_CANDIDATES = 3;

function readBuild(dir: string, name: string): VerifierBuild | null {
  const manifest = join(dir, name, 'manifest.json');
  const bundle = join(dir, name, 'verifier.mjs');
  if (name.startsWith('.') || !existsSync(manifest) || !existsSync(bundle)) return null;
  const m = JSON.parse(readFileSync(manifest, 'utf8')) as Record<string, unknown>;
  const builtAt = Date.parse(String(m['builtAt']));
  if (m['key'] !== name || typeof m['abi'] !== 'number' || typeof m['wasm'] !== 'string' || typeof m['sim'] !== 'string' || !Number.isFinite(builtAt)) {
    throw new Error(`${manifest} is not a verifier manifest for '${name}'`);
  }
  return { key: name, abi: m['abi'], wasm: m['wasm'], sim: m['sim'], commit: String(m['commit'] ?? 'unknown'), builtAt, bundle: pathToFileURL(bundle) };
}

/** Copy the bundles a deploy shipped into the builds directory (a volume that outlives the deploy). */
export function installShippedBuilds(shippedDir: string, buildsDir: string): string[] {
  mkdirSync(buildsDir, { recursive: true });
  const installed: string[] = [];
  for (const name of readdirSync(shippedDir)) {
    if (!readBuild(shippedDir, name) || existsSync(join(buildsDir, name, 'manifest.json'))) continue;
    const part = join(buildsDir, `.installing-${name}`);
    rmSync(part, { recursive: true, force: true });
    cpSync(join(shippedDir, name), part, { recursive: true });
    rmSync(join(buildsDir, name), { recursive: true, force: true });
    renameSync(part, join(buildsDir, name));
    installed.push(name);
  }
  return installed;
}

export class BuildRegistry {
  /** Newest first. */
  readonly builds: readonly VerifierBuild[];

  constructor(builds: readonly VerifierBuild[]) {
    this.builds = [...builds].sort((a, b) => b.builtAt - a.builtAt || a.key.localeCompare(b.key));
  }

  /** The builds in `dir` that are the newest, or were until less than `graceMs` ago. */
  static load(dir: string, graceMs: number, now: number): BuildRegistry {
    const all = existsSync(dir) ? readdirSync(dir).flatMap((name) => readBuild(dir, name) ?? []) : [];
    const ordered = new BuildRegistry(all).builds;
    return new BuildRegistry(ordered.filter((_, i) => i === 0 || now - ordered[i - 1]!.builtAt < graceMs));
  }

  /** The builds a record with this stamp may have been made on, newest first. */
  candidates({ abi, wasm, sim }: BuildStamp): VerifierBuild[] {
    return this.builds.filter((b) => b.abi === abi && b.wasm === wasm && b.sim === sim).slice(0, MAX_CANDIDATES);
  }

  get(key: string): VerifierBuild | undefined {
    return this.builds.find((b) => b.key === key);
  }
}
