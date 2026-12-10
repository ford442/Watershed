/**
 * weatherRecipes.ts — WeatherSystem's GPU fields (#595 A.1, #595 C B.2).
 *
 * Rain and snow are columns of drops on the one particle kernel, centred on
 * the player plus a lead of their velocity; rain dies on the water plane. Up
 * to 16 rain drops a frame are tracked: `burstParticleSpawn` replays the
 * kernel's own draws on the CPU, so the host knows where and when each lands,
 * and gives it a splash sprite and a ring in the visual water field.
 * `createWeatherGpu` drives all three fields from one frame description.
 *
 * Lazy, like the rest of the recipes: `particleRecipes.ts` re-exports it into
 * the node-material chunk.
 */
import * as THREE from 'three';
import { createParticleField, type ComputeCapableRenderer } from './particleCompute';
import {
  createComputeRainSplashMaterial,
  createComputeWeatherDropMaterial,
  createFieldMesh,
  createFieldSpriteGeometry,
  type ComputeRainSplashMaterial,
  type ComputeWeatherDropMaterial,
} from './particleDraw';
import { burstParticleSpawn, burstSeed, type ParticleBurst } from './particleBursts';
import { queueWaterFieldImpulse } from './waterFieldSnapshot';

// ── WeatherSystem ────────────────────────────────────────────────────────────

interface RainSplashGpu {
  readonly mesh: THREE.Mesh;
  readonly material: ComputeRainSplashMaterial;
  /** One splash where a drop landed: (x, z) on the water plane `waterY`. */
  emitAt(x: number, waterY: number, z: number, seed: number): void;
  step(renderer: ComputeCapableRenderer, dt: number): void;
  dispose(): void;
}

function createRainSplashGpu(capacity: number): RainSplashGpu {
  const field = createParticleField(capacity);
  const geometry = createFieldSpriteGeometry(field.capacity);
  const material = createComputeRainSplashMaterial(field);
  return {
    mesh: createFieldMesh(geometry, material),
    material,
    emitAt(x, waterY, z, seed) {
      field.emit(
        {
          count: 1,
          origin: [x, waterY, z],
          // The attribute layer rises 0.4 m over a 0.3–0.6 s life.
          upSpeed: [0.4 / 0.6, 0.4 / 0.3],
          life: [0.3, 0.6],
          size: [1.5, 4],
        },
        burstSeed(seed),
      );
    },
    step(renderer, dt) {
      field.step(renderer, { dt });
    },
    dispose() {
      field.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}

/** The column rain or snow falls through, around a point, above a water plane. */
interface WeatherColumn {
  /** Centre of the column (world x / z): the player, led by their velocity. */
  x: number;
  z: number;
  /** The water plane the drops land on (rain dies there). */
  waterY: number;
  halfWidth: number;
  halfLength: number;
  height: number;
  /** Wind drift (m/s). */
  windX: number;
  windZ: number;
}

/** A tracked rain drop's landing: where, and how many seconds after its spawn step. */
interface RainLanding {
  x: number;
  z: number;
  after: number;
}

interface WeatherDropsGpu {
  readonly mesh: THREE.Mesh;
  readonly material: ComputeWeatherDropMaterial;
  /** Seconds a drop lives on average: the emit rate that keeps the column full is capacity / this. */
  readonly meanLife: number;
  readonly capacity: number;
  /**
   * Emit `count` drops through `column`. For rain, the landings of the first
   * `track` of them (`burstParticleSpawn`: the kernel's own draws), so the host
   * can splash and ring the water field exactly where they hit.
   */
  emit(column: WeatherColumn, count: number, seed: number, track?: number): RainLanding[];
  step(renderer: ComputeCapableRenderer, dt: number, waterY: number): void;
  dispose(): void;
}

/**
 * Rain and snow as GPU fields (#595 C, B.2). Rain falls at 21–27 m/s from the
 * upper half of the column and dies on the water plane; snow drifts down at
 * 1.2–2.2 m/s through all of it, flutters (`bob`) and ages out.
 */
const WEATHER_DROPS = {
  rain: { fall: [21, 27], life: [1.3, 1.5], size: [2, 3], wind: 1, floor: 0.45, bob: 0, collide: true },
  snow: { fall: [1.2, 2.2], life: [3, 5], size: [2, 3], wind: 0.6, floor: 0, bob: 0.25, collide: false },
} as const;

function createWeatherDropsGpu(kind: 'rain' | 'snow', capacity: number): WeatherDropsGpu {
  const spec = WEATHER_DROPS[kind];
  const field = createParticleField(capacity);
  const geometry = createFieldSpriteGeometry(field.capacity);
  const material = createComputeWeatherDropMaterial(field, kind);
  const meanLife =
    kind === 'rain'
      ? // A rain drop lives until it lands: from 45–100 % of a 30 m column at ~24 m/s.
        (0.725 * 30) / 24
      : (spec.life[0] + spec.life[1]) / 2;
  return {
    mesh: createFieldMesh(geometry, material),
    material,
    meanLife,
    capacity: field.capacity,
    emit(column, count, seed, track = 0) {
      const n = Math.floor(count);
      if (n < 1) return [];
      const burst: ParticleBurst = {
        count: n,
        origin: [column.x, column.waterY, column.z],
        offsetMin: [-column.halfWidth, column.height * spec.floor, -column.halfLength],
        offsetMax: [column.halfWidth, column.height, column.halfLength],
        velocity: [column.windX * spec.wind, 0, column.windZ * spec.wind],
        upSpeed: [-spec.fall[1], -spec.fall[0]],
        life: [spec.life[0], spec.life[1]],
        size: [spec.size[0], spec.size[1]],
        bob: spec.bob,
        collide: spec.collide,
      };
      const packedSeed = burstSeed(seed);
      field.emit(burst, packedSeed);
      const landings: RainLanding[] = [];
      if (kind !== 'rain') return landings;
      for (let k = 0; k < Math.min(n, track); k += 1) {
        const drop = burstParticleSpawn(burst, packedSeed, k);
        const after = (drop.y - column.waterY) / -drop.vy;
        if (after > 0 && after < drop.life) {
          landings.push({ x: drop.x + drop.vx * after, z: drop.z + drop.vz * after, after });
        }
      }
      return landings;
    },
    step(renderer, dt, waterY) {
      field.step(renderer, { dt, waterY });
    },
    dispose() {
      field.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}

// ── WeatherSystem: rain, snow, hits ──────────────────────────────────────────

/** A column's shape (`WEATHER_CONFIG.rain` / `.snow`). */
export interface WeatherColumnConfig {
  particleCount: number;
  spawnWidth: number;
  spawnLength: number;
  spawnHeight: number;
  windX: number;
  windZ: number;
}

export interface WeatherGpuConfig {
  rain: WeatherColumnConfig & { splashCount: number; splashBrightness: number };
  snow: WeatherColumnConfig;
}

/** What the weather looks like this frame (WeatherSystem's transition, the player, the water). */
export interface WeatherGpuFrame {
  dt: number;
  type: 'clear' | 'rain' | 'storm' | 'fog' | 'snow';
  /** Transition 0–1 and the eased intensity. */
  t: number;
  intensity: number;
  x: number;
  z: number;
  /** The player's velocity (m/s): the columns lead it, as the drops fall for about that long. */
  vx: number;
  vz: number;
  waterY: number;
  /** The host's visual stream. */
  random: () => number;
}

export interface WeatherGpu {
  readonly rainMesh: THREE.Mesh;
  readonly snowMesh: THREE.Mesh;
  readonly splashMesh: THREE.Mesh;
  step(renderer: ComputeCapableRenderer, frame: WeatherGpuFrame): void;
  dispose(): void;
}

/** Seconds of the player's velocity the rain / snow column leads by. */
const RAIN_LEAD_S = 0.7;
const SNOW_LEAD_S = 1.5;
/** Farthest a column leads the player (m). */
const MAX_LEAD = 40;
/** Splash sprites per frame (the splash field's bursts per step); more hits still ring the field. */
const MAX_SPLASHES_PER_FRAME = 16;
/** A rain hit's dent in the visual water field: radius (m) and depth (m, negative = a dent). */
const RAIN_RING_RADIUS = 0.18;
const RAIN_RING_DEPTH = -0.012;
/** Landings still to come (a storm tracks ≤ 16 a frame for ~1 s). */
const MAX_PENDING_LANDINGS = 256;
/** Below this transition nothing falls. */
const MIN_SHOW = 0.05;

/**
 * Rain, snow and rain hits on the GPU (#595 C, B.2): each frame emits its share
 * of each column (capacity / mean life per second, scaled by the transition),
 * queues the landings of the drops it tracks, and splashes + rings the visual
 * water field where those due now hit.
 */
export function createWeatherGpu(config: WeatherGpuConfig): WeatherGpu {
  const rain = createWeatherDropsGpu('rain', config.rain.particleCount);
  const snow = createWeatherDropsGpu('snow', config.snow.particleCount);
  const splash = createRainSplashGpu(config.rain.splashCount);
  let clock = 0;
  let rainCarry = 0;
  let snowCarry = 0;
  const landings: Array<{ at: number; x: number; z: number }> = [];
  const lead = (seconds: number, v: number) => Math.max(-MAX_LEAD, Math.min(MAX_LEAD, v * seconds));

  const column = (cfg: WeatherColumnConfig, f: WeatherGpuFrame, leadS: number, windX: number, windZ: number) => ({
    x: f.x + lead(leadS, f.vx),
    z: f.z + lead(leadS, f.vz),
    waterY: f.waterY,
    halfWidth: cfg.spawnWidth / 2,
    halfLength: cfg.spawnLength / 2,
    height: cfg.spawnHeight,
    windX,
    windZ,
  });

  return {
    rainMesh: rain.mesh,
    snowMesh: snow.mesh,
    splashMesh: splash.mesh,
    step(renderer, f) {
      const dt = Math.min(0.1, Math.max(0, f.dt));
      const storm = f.type === 'storm';

      const showRain = (f.type === 'rain' || storm) && f.t > MIN_SHOW;
      rain.material.userData.uniforms.globalAlpha.value = showRain ? f.t : 0;
      rain.mesh.visible = showRain;
      rainCarry = showRain ? rainCarry + (rain.capacity / rain.meanLife) * dt * f.t : 0;
      const rainCount = Math.floor(rainCarry);
      rainCarry -= rainCount;
      const track = showRain ? Math.min(MAX_SPLASHES_PER_FRAME, Math.floor((storm ? 18 : 8) * f.t * f.intensity)) : 0;
      const windScale = storm ? [2.2, 1.8] : [1, 1];
      const hits = rain.emit(
        column(config.rain, f, RAIN_LEAD_S, config.rain.windX * windScale[0], config.rain.windZ * windScale[1]),
        rainCount,
        f.random(),
        track,
      );
      for (const hit of hits) {
        if (landings.length >= MAX_PENDING_LANDINGS) landings.shift();
        landings.push({ at: clock + hit.after, x: hit.x, z: hit.z });
      }
      rain.step(renderer, dt, f.waterY);

      const showSnow = f.type === 'snow' && f.t > MIN_SHOW;
      snow.material.userData.uniforms.globalAlpha.value = showSnow ? f.t : 0;
      snow.mesh.visible = showSnow;
      snowCarry = showSnow ? snowCarry + (snow.capacity / snow.meanLife) * dt * f.t : 0;
      const snowCount = Math.floor(snowCarry);
      snowCarry -= snowCount;
      snow.emit(column(config.snow, f, SNOW_LEAD_S, config.snow.windX, config.snow.windZ), snowCount, f.random());
      snow.step(renderer, dt, f.waterY);

      // Landings due this frame: a splash sprite (≤ 16) and a ring in the water field.
      clock += dt;
      splash.material.userData.uniforms.globalAlpha.value = showRain
        ? f.t * config.rain.splashBrightness * (storm ? 1.4 : 1)
        : 0;
      splash.mesh.visible = showRain;
      let splashes = 0;
      while (landings.length > 0 && landings[0]!.at <= clock) {
        const hit = landings.shift()!;
        if (!showRain) continue;
        if (splashes < MAX_SPLASHES_PER_FRAME) {
          splash.emitAt(hit.x, f.waterY, hit.z, f.random());
          splashes += 1;
        }
        queueWaterFieldImpulse(hit.x, hit.z, RAIN_RING_RADIUS, RAIN_RING_DEPTH);
      }
      splash.step(renderer, dt);
    },
    dispose() {
      rain.dispose();
      snow.dispose();
      splash.dispose();
    },
  };
}
