import { describe, expect, it } from 'vitest';
// @ts-expect-error — a plain .mjs build script, no declarations.
import { PRECACHE_OPT_IN, playAssetClosure } from './precache-plan.mjs';

type Closure = (html: string, read: (rel: string) => string | null, optIn?: RegExp[]) => Set<string>;
const closure = playAssetClosure as Closure;

/** A miniature build: index.html + chunk texts, the way Rollup writes them. */
const chunks: Record<string, string> = {
  'assets/index-AAAAAAAA.js':
    'import{a}from"./vendor-three-BBBBBBBB.js";import"./polyfill-CCCCCCCC.js";' +
    'const w=new Worker(new URL("simWorker-DDDDDDDD.js",import.meta.url),{type:"module"});' +
    'const P=()=>import("./PauseMenu-EEEEEEEE.js");const N=()=>import("./WaterNodeMaterial-FFFFFFFF.js");' +
    'const W=()=>import("./WgslSweSim-KKKKKKKK.js");' +
    'const ext=new URL("https://cdn.test/x.js",import.meta.url);',
  'assets/vendor-three-BBBBBBBB.js': 'export const a=1;',
  'assets/polyfill-CCCCCCCC.js': '',
  'assets/simWorker-DDDDDDDD.js': 'import"./traceWorkerSide-GGGGGGGG.js";',
  'assets/traceWorkerSide-GGGGGGGG.js': '',
  'assets/PauseMenu-EEEEEEEE.js': 'import{a}from"./vendor-three-BBBBBBBB.js";const S=()=>import("./SettingsPanel-HHHHHHHH.js");',
  'assets/SettingsPanel-HHHHHHHH.js': '',
  // The node renderer: the default boot since #609, so precached.
  'assets/WaterNodeMaterial-FFFFFFFF.js': 'import"./three.webgpu-IIIIIIII.js";',
  'assets/three.webgpu-IIIIIIII.js': '',
  // Opt-in (`?swe=wgsl`): reached only through the WGSL solver, so never precached.
  'assets/WgslSweSim-KKKKKKKK.js': 'import"./sweWgslKernel-LLLLLLLL.js";',
  'assets/sweWgslKernel-LLLLLLLL.js': '',
};
const html =
  '<script type="module" crossorigin src="./assets/index-AAAAAAAA.js"></script>' +
  '<link rel="modulepreload" crossorigin href="./assets/vendor-three-BBBBBBBB.js">' +
  '<link rel="stylesheet" crossorigin href="./assets/index-JJJJJJJJ.css">' +
  '<link rel="icon" href="./icons/icon-192.png">';
const read = (rel: string) => chunks[rel] ?? null;

describe('precache plan (#597 E.2)', () => {
  it("is the boot path plus every lazy chunk a default player can reach", () => {
    expect([...closure(html, read)].sort()).toEqual(
      [
        'assets/PauseMenu-EEEEEEEE.js',
        'assets/SettingsPanel-HHHHHHHH.js',
        'assets/WaterNodeMaterial-FFFFFFFF.js',
        'assets/index-AAAAAAAA.js',
        'assets/index-JJJJJJJJ.css',
        'assets/polyfill-CCCCCCCC.js',
        'assets/simWorker-DDDDDDDD.js',
        'assets/three.webgpu-IIIIIIII.js',
        'assets/traceWorkerSide-GGGGGGGG.js',
        'assets/vendor-three-BBBBBBBB.js',
      ].sort(),
    );
  });

  it('leaves the opt-in GPU backends, and what only they reach, to the runtime cache', () => {
    const keep = closure(html, read);
    expect(keep.has('assets/WgslSweSim-KKKKKKKK.js')).toBe(false);
    expect(keep.has('assets/sweWgslKernel-LLLLLLLL.js')).toBe(false);
    // With no opt-in list the WGSL solver is reachable like anything else.
    expect(closure(html, read, []).has('assets/sweWgslKernel-LLLLLLLL.js')).toBe(true);
  });

  it("names each opt-in backend by the chunk names Rollup gives them", () => {
    const optIn = PRECACHE_OPT_IN as RegExp[];
    const hits = (name: string) => optIn.some((re) => re.test(name));
    for (const name of ['WgslSweSim-D5iT1kEz.js', 'DirectorStage-Dqf6nacj.js', 'traceSession-C0bp5kNa.js']) {
      expect(hits(name), name).toBe(true);
    }
    // The node renderer is the default boot since #609: precached, never opt-in.
    for (const name of ['three.webgpu-DIy9_2E_.js', 'three.tsl-Cto5qa2E.js', 'WaterNodeMaterial-6VHAtJ2i.js', 'VfxNodeMaterials-CMkqKPwF.js', 'nodePostPipeline-DJFS_YRy.js', 'webgpuDispatch-wXZsAL2E.js', 'index-26wyfLi-.js', 'vendor-three-hlkcYtsR.js', 'WaterReflection-BjSZ3fYj.js', 'Workshop-BeGY1OxJ.js', 'screenshotApi-BhwVloug.js', 'RunResultsPanel-CL2b1fQe.js', 'traceControl-Bbli8gal.js', 'reactiveMix-BujoeTH0.js', 'KTX2Loader-D6UeGq7G.js', 'basis_transcoder-VXdx5NbI.wasm']) {
      expect(hits(name), name).toBe(false);
    }
  });
});
