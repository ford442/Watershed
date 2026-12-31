import * as THREE from 'three';
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@react-three/fiber', () => ({ useFrame: () => {} }));
vi.mock('../../../materials/river/createRiverSurfaceMaterial', async (original) => ({
  ...(await original<object>()),
  createRiverSurfaceMaterial: (source: THREE.Material) => source,
  updateRiverSurfaceMaterial: () => {},
}));

const { useWallMaterial } = await import('./useWallMaterial');

describe('useWallMaterial', () => {
  it('disposes the segment’s own wall material when it is rebuilt and when the segment unmounts (#684)', () => {
    const rockMaterial = new THREE.MeshStandardMaterial();
    const rockDisposed = vi.fn();
    rockMaterial.addEventListener('dispose', rockDisposed);
    const props = { rockMaterial, isSlotCanyon: false, wallHeight: 20, flowSpeed: 1, type: 'normal', weatherWetnessRef: null, biome: 'canyonSummer' };
    const { result, rerender, unmount } = renderHook((segmentState: string) => useWallMaterial({ ...props, segmentState }), { initialProps: 'Normal' });
    const disposed: string[] = [];
    const first = result.current.wallMaterial!;
    first.addEventListener('dispose', () => disposed.push('first'));
    rerender('Flooded');
    const second = result.current.wallMaterial!;
    expect(second).not.toBe(first);
    second.addEventListener('dispose', () => disposed.push('second'));
    expect(disposed).toEqual(['first']);
    unmount();
    expect(disposed).toEqual(['first', 'second']);
    // The rock material is every segment's.
    expect(rockDisposed).not.toHaveBeenCalled();
  });
});
