import type { Mock } from 'vitest';
import React from 'react';
import { render } from '@testing-library/react';
import { useThree } from '@react-three/fiber';
import { WATER_SURFACE_LAYER } from '../rendering/renderLayers';
import { loadNodeMaterials } from '../materials/nodeMaterials';

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: vi.fn(),
}));

vi.mock('../materials/water/createWaterMaterial', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../materials/water/createWaterMaterial')>();
  return { ...actual, createWaterMaterial: vi.fn(actual.createWaterMaterial) };
});

import * as THREE from 'three';
import FlowingWater from './FlowingWater';
import { createWaterMaterial } from '../materials/water/createWaterMaterial';

const createMock = createWaterMaterial as unknown as Mock;

/** The uniforms of the handle `createWaterMaterial` returned on its first call. */
function firstUniforms(): Record<string, { value: any }> {
  expect(createMock).toHaveBeenCalledTimes(1);
  return createMock.mock.results[0].value.uniforms;
}

describe('FlowingWater', () => {
  beforeAll(async () => {
    await loadNodeMaterials();
  });

  beforeEach(() => {
    createMock.mockClear();
    (useThree as Mock).mockReturnValue({
      camera: {
        position: new THREE.Vector3(),
        layers: new THREE.Layers(),
      },
    });
  });

  test('passes custom foam and highlight colors into the water uniforms', () => {
    render(
      <FlowingWater
        geometry={new THREE.BufferGeometry()}
        baseColor="#145d73"
        foamColor="#f0fbff"
        edgeHighlightColor="#9cf2ff"
      />
    );

    const uniforms = firstUniforms();
    expect(uniforms['foamColor'].value.getHexString()).toBe('f0fbff');
    expect(uniforms['edgeHighlight'].value.getHexString()).toBe('9cf2ff');
  });

  test('builds the TSL node material and mounts a mesh', () => {
    const { container } = render(
      <FlowingWater geometry={new THREE.BufferGeometry()} baseColor="#1a7b9c" />
    );

    expect(createMock.mock.results[0].value.material.type).toBe('MeshBasicNodeMaterial');
    expect(container.querySelector('mesh')).toBeInTheDocument();
  });

  test('lumberFlume gets its authored flow multiplier (#465 C1)', () => {
    render(<FlowingWater geometry={new THREE.BufferGeometry()} biome="lumberFlume" flowSpeed={1} />);

    expect(firstUniforms()['flowSpeed'].value).toBeCloseTo(1.8);
  });

  test('canonical biome ids no longer collapse to the river profile', () => {
    render(<FlowingWater geometry={new THREE.BufferGeometry()} biome="slotCanyon" flowSpeed={1} />);
    expect(firstUniforms()['flowSpeed'].value).toBeCloseTo(1.4);
  });

  test('registers reflectionTexture and reflectionStrength uniforms for planar reflections', () => {
    render(<FlowingWater geometry={new THREE.BufferGeometry()} />);

    const uniforms = firstUniforms();
    expect(uniforms['reflectionTexture']).toBeDefined();
    expect(uniforms['reflectionStrength']).toBeDefined();
    expect(uniforms['reflectionStrength'].value).toBe(0);
  });

  test('puts the water on its own layer, which the main camera keeps rendering', () => {
    const camera = { position: new THREE.Vector3(), layers: new THREE.Layers() };
    (useThree as Mock).mockReturnValue({ camera });
    render(<FlowingWater geometry={new THREE.BufferGeometry()} />);
    expect(camera.layers.isEnabled(WATER_SURFACE_LAYER)).toBe(true);
    expect(camera.layers.isEnabled(0)).toBe(true);
  });
});
