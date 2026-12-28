import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import {
  getScenePassOutputs,
  nameSceneAttachments,
  setScenePassOutputs,
  withSceneOutputs,
  type ScenePassOutputs,
} from './scenePassOutputs';

const outputs = { mrt: { id: 'motion' }, names: ['output', 'motion'] } as unknown as ScenePassOutputs;

function fakeRenderer(bound: unknown = null) {
  let mrt = bound;
  return { getMRT: () => mrt, setMRT: vi.fn((next: unknown) => { mrt = next; }) } as unknown as WebGPURenderer;
}

describe('scenePassOutputs', () => {
  it('keeps one set of outputs per renderer', () => {
    const game = fakeRenderer();
    const tool = fakeRenderer();
    setScenePassOutputs(game, outputs);
    expect(getScenePassOutputs(game)).toBe(outputs);
    expect(getScenePassOutputs(tool)).toBeNull();
    setScenePassOutputs(game, null);
    expect(getScenePassOutputs(game)).toBeNull();
  });

  it('draws with the outputs set, and puts the renderer back even when the draw throws', () => {
    const renderer = fakeRenderer(null);
    withSceneOutputs(renderer, outputs, () => expect(renderer.getMRT()).toBe(outputs.mrt));
    expect(renderer.getMRT()).toBeNull();
    expect(() => withSceneOutputs(renderer, outputs, () => { throw new Error('lost'); })).toThrow('lost');
    expect(renderer.getMRT()).toBeNull();
  });

  it('leaves the renderer alone when the scene pass writes colour only', () => {
    const renderer = fakeRenderer();
    withSceneOutputs(renderer, null, () => {});
    expect(renderer.setMRT).not.toHaveBeenCalled();
  });

  it('names a target’s attachments in order, which is how an MRT finds them', () => {
    const target = new THREE.RenderTarget(4, 4, { count: 2 });
    nameSceneAttachments(target, outputs);
    expect(target.textures.map((t) => t.name)).toEqual(['output', 'motion']);
  });
});
