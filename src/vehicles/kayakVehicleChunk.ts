/**
 * kayakVehicleChunk — the kayak (KayakVehicle + its systems) as its own chunk, like the raft's
 * (raftVehicleChunk.ts).
 */
import { lazyComponent } from '../utils/lazyComponent';

const kayak = lazyComponent(async () => {
  const mod = await import('./KayakVehicle');
  mod.prefetchKayakHull();
  return { default: mod.default };
});

export const LazyKayakVehicle = kayak.Component;
export const prefetchKayakVehicle = kayak.preload;
