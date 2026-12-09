/**
 * stageHooks mirrors two pieces of r185 it cannot call into: `instance()`
 * (nodes/accessors/Instance.js), because the instance origin is a column of a
 * matrix node it keeps to itself, and the slot between `setupDiffuseColor` and
 * `setupVariants`. The first block pins those internals against the REAL
 * `three.webgpu.js` bundle (vitest.config.ts aliases `three/webgpu` to a test
 * double), so a three bump that changes them fails here instead of drawing the
 * foliage / critter twins wrong. The second checks the twins use the hooks.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import {
  createDragonflyBodyNodeMaterial,
  createDragonflyWingNodeMaterial,
  createFishNodeMaterial,
  createFishRingNodeMaterial,
} from '../critters/CritterNodeMaterials';
import { createRockNodeMaterial, createTreeNodeMaterial, createVegetationNodeMaterial } from '../foliage/FoliageNodeMaterials';

const REAL_WEBGPU_BUNDLE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../node_modules/three/build/three.webgpu.js',
);

describe('stageHooks against the real three r185 bundle', () => {
  const source = readFileSync(REAL_WEBGPU_BUNDLE, 'utf8');
  const indexOf = (needle: string) => {
    const at = source.indexOf(needle);
    expect(at, needle).toBeGreaterThanOrEqual(0);
    return at;
  };

  it('setupPosition still instances before positionNode (why the pre-instance hook exists)', () => {
    const instancing = indexOf('\t\t\tinstancedMesh( object );');
    const positionNode = indexOf("positionLocal.assign( subBuild( this.positionNode, 'POSITION', 'vec3' ) );");
    expect(instancing).toBeLessThan(positionNode);
  });

  it('instance() is still the sequence instanceWith mirrors', () => {
    indexOf('const uniformBufferSize = count * 16 * 4;');
    indexOf("instanceMatrixNode = buffer( instanceMatrix.array, 'mat4', Math.max( count, 1 ) ).element( instanceIndex );");
    indexOf('interleaved = new InstancedInterleavedBuffer( instanceMatrix.array, 16, 1 );');
    indexOf("bufferFn( interleaved, 'vec4', 16, 12 )");
    indexOf('bufferAttribute = new InstancedBufferAttribute( colors.array, 3 );');
    indexOf('const instancePosition = instanceMatrixNode.mul( positionLocal ).xyz;');
    indexOf('const instanceNormal = transformNormal( normalLocal, instanceMatrixNode );');
    indexOf('instanceColor.assign( instanceColorNode );');
    indexOf('positionPrevious.assign( previousInstanceMatrixNode.mul( positionPrevious ).xyz );');
  });

  it('diffuse colour is resolved (instance colour included) before setupVariants reads it', () => {
    const diffuse = indexOf('\t\t\tthis.setupDiffuseColor( builder );');
    const variants = indexOf('\t\t\tthis.setupVariants( builder );');
    expect(diffuse).toBeLessThan(variants);
    indexOf('colorNode = instanceColor.mul( colorNode );');
  });

  it('the TSL namespace carries the members three/tsl does not re-export', async () => {
    const real = await import(/* @vite-ignore */ REAL_WEBGPU_BUNDLE);
    expect(real.TSL.instanceColor?.isNode).toBe(true);
    expect(typeof real.TSL.OnFrameUpdate).toBe('function');
    expect(typeof real.TSL.OnObjectUpdate).toBe('function');
  });
});

describe('the foliage and critter twins edit where their GLSL hosts do', () => {
  type Hooked = THREE.Material & { preInstancePositionNode?: unknown; diffuseColorPostNode?: unknown };

  it('wind, flap and swim run before instancing', () => {
    const standard = new THREE.MeshStandardMaterial();
    for (const material of [
      createTreeNodeMaterial(standard),
      createVegetationNodeMaterial(standard),
      createVegetationNodeMaterial(standard, { mode: 'bob' }),
      createDragonflyBodyNodeMaterial(standard),
      createFishNodeMaterial(standard),
    ] as Hooked[]) {
      expect(material.preInstancePositionNode).toBeTruthy();
      expect(Object.prototype.hasOwnProperty.call(material, 'setupPosition')).toBe(true);
    }
  });

  it('the rock terms edit the resolved diffuse colour and keep every RockShader uniform', () => {
    const rock = createRockNodeMaterial(new THREE.MeshStandardMaterial(), { mossStrength: 0.45 }) as Hooked;
    expect(rock.diffuseColorPostNode).toBeTruthy();
    const uniforms = rock.userData['uniforms'] as Record<string, { value: unknown }>;
    expect(Object.keys(uniforms).sort()).toEqual(
      [
        'uBandScale', 'uBandStrength', 'uDustColor', 'uDustStrength', 'uLichenColor', 'uMossColor', 'uMossStrength',
        'uRimColor', 'uRimStrength', 'uStreakColor', 'uStreakStrength', 'uWaterLevel', 'uWetnessRange',
      ].sort(),
    );
    expect(uniforms['uMossStrength'].value).toBe(0.45);
  });

  it('carries the source look the GLSL host draws with', () => {
    const normalMap = new THREE.Texture();
    const rock = createRockNodeMaterial(new THREE.MeshStandardMaterial({ normalMap, roughness: 0.7 }));
    expect(rock.normalMap).toBe(normalMap);
    expect(rock.roughness).toBe(0.7);

    const wing = createDragonflyWingNodeMaterial(
      new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide }),
    );
    expect(wing.transparent).toBe(true);
    expect(wing.opacity).toBe(0.32);
    expect(wing.depthWrite).toBe(false);
    expect(wing.side).toBe(THREE.DoubleSide);

    const ring = createFishRingNodeMaterial(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.5 }));
    expect(ring.opacity).toBe(0.5);
  });
});
