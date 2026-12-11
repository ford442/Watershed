import * as THREE from 'three';
import { installLiveRenderTargets, liveRenderTargetCount } from './liveRenderTargets';

describe('installLiveRenderTargets (#620 A.3)', () => {
  type Renderer = {
    setRenderTarget: (target: THREE.RenderTarget | null, activeCubeFace?: number, activeMipmapLevel?: number) => void;
  };

  it('counts each bound target once until it is disposed', () => {
    const bound: (THREE.RenderTarget | null)[] = [];
    const renderer: Renderer = { setRenderTarget: (target) => void bound.push(target) };
    expect(liveRenderTargetCount()).toBeNull();
    const detach = installLiveRenderTargets(renderer);
    try {
      const a = new THREE.RenderTarget(1, 1);
      const b = new THREE.RenderTarget(1, 1);
      renderer.setRenderTarget(a);
      renderer.setRenderTarget(a);
      renderer.setRenderTarget(null);
      renderer.setRenderTarget(b);
      expect(liveRenderTargetCount()).toBe(2);
      // The wrapper still binds through the original.
      expect(bound).toEqual([a, a, null, b]);

      a.dispose();
      expect(liveRenderTargetCount()).toBe(1);
      a.dispose(); // a second dispose of an uncounted target: no change
      expect(liveRenderTargetCount()).toBe(1);

      // Bound again after its dispose: the renderer re-allocates it.
      renderer.setRenderTarget(a);
      expect(liveRenderTargetCount()).toBe(2);
    } finally {
      detach();
    }
    expect(liveRenderTargetCount()).toBeNull();
  });

  it('restores the original setRenderTarget on detach', () => {
    const original = () => {};
    const renderer: Renderer = { setRenderTarget: original };
    const detach = installLiveRenderTargets(renderer);
    expect(renderer.setRenderTarget).not.toBe(original);
    detach();
    expect(renderer.setRenderTarget).toBe(original);
  });
});
