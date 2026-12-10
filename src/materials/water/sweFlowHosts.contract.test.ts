/**
 * Shader-host guard for the simulated surface field (#453).
 *
 * createWaterMaterial.test.ts proves the node material exposes the spec uniform keys, but it
 * derives them from WATER_UNIFORM_NAMES, so it cannot catch a host that declares the uniform
 * and never reads it. These checks read the sources: the TSL host must sample `sweFlowMap` in
 * the FRAGMENT stage and take its thresholds from WATER_SHADER.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WATER_TEXTURE_UNIFORM_NAMES, WATER_UNIFORM_NAMES } from './waterUniformSpec';

const root = resolve(__dirname, '../..');
// The TSL host is split by stage: uniforms, vertex-stage surface solve, fragment graph, material.
const tslColorSource = readFileSync(resolve(root, 'materials/water/waterNodeColor.ts'), 'utf8');
const tslSource = ['WaterNodeMaterial', 'waterNodeUniforms', 'waterNodeSurface', 'waterNodeColor']
  .map((name) => readFileSync(resolve(root, `materials/water/${name}.ts`), 'utf8'))
  .join('\n');

const TUNABLES = [
  'SWE_STREAK_MIN_SPEED',
  'SWE_STREAK_FULL_SPEED',
  'SWE_WET_BAND',
  'SWE_JUMP_DIV_LO',
  'SWE_JUMP_DIV_HI',
  'SWE_JUMP_FOAM_INTENSITY',
  'SWE_ANALYTIC_SCALE',
  'SWE_WINDOW_FEATHER_CELLS',
];

/** Slice of `buildColorNode` (the TSL fragment graph) out of waterNodeColor.ts. */
function tslFragment(): string {
  const start = tslColorSource.indexOf('function buildColorNode');
  expect(start, 'buildColorNode not found').toBeGreaterThan(-1);
  return tslColorSource.slice(start);
}

describe('sweFlowMap uniform', () => {
  it('is registered as a texture uniform', () => {
    expect(WATER_UNIFORM_NAMES).toContain('sweFlowMap');
    expect(WATER_TEXTURE_UNIFORM_NAMES).toContain('sweFlowMap');
  });

  it('is sampled in the TSL fragment graph', () => {
    expect(tslFragment()).toMatch(/nd\(u\.sweFlowMap\)\.sample\(/);
  });

  it('gates the SWE-driven terms on the window mask', () => {
    expect(tslFragment()).toContain('sweWindowMask(');
  });

  it('scales the analytic displacement in the vertex stage', () => {
    expect(tslSource).toMatch(/\.mul\(analyticScale\)/);
  });
});

describe('shared SWE surface thresholds', () => {
  it.each(TUNABLES)('%s comes from WATER_SHADER', (name) => {
    expect(tslSource).toContain(`WATER_SHADER.${name}`);
  });
});
