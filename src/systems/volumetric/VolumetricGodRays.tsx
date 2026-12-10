import * as THREE from 'three';

/**
 * The god-ray march itself is a node in the post pipeline
 * (`components/postProcessing/nodePostPipeline.ts`); this is the sun tint it
 * is fed each frame.
 */
export const getGodRaySunColor = (timeOfDay: number) => {
  const midday = Math.max(0, 1.0 - Math.abs(timeOfDay - 0.5) * 2.0);
  const goldenHour = THREE.MathUtils.smoothstep(timeOfDay, 0.65, 0.9);
  return new THREE.Color('#fff6e3').lerp(new THREE.Color('#ffcc88'), goldenHour * 0.8 + (1.0 - midday) * 0.15);
};
