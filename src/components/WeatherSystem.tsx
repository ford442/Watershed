/**
 * WeatherSystem.tsx
 *
 * Dynamic weather effects for Watershed:
 * - Rain particles (Points + custom shader)
 * - Water surface splash particles (a GPU particle field on a compute-capable
 *   node renderer, #595 A.1; spawn-time attributes written here otherwise)
 * - Dynamic fog density and color
 * - Dynamic lighting adjustments
 *
 * Renders what the WeatherDirector says (its visual weather, read per frame);
 * the director, not this component, owns the store's `weather` slice.
 */

import { useEffect, useRef, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { WATER_LEVEL } from '../constants/game';
import { WEATHER_CONFIG, type WeatherType } from '../constants/weather';
import { resolveMaterialBackend } from '../rendering/materialBackend';
import { createWeatherParticleMaterial } from '../materials/weather/createWeatherParticleMaterial';
import { createParticleGeometry, createParticleObject, particleCenters } from '../materials/particles';
import { materialUniformBag } from '../materials/dual/materialUniformBag';
import { createLightningState, lightningSeed, stepLightning } from '../systems/weather/lightning';
import { getDirectorVisualWeather } from '../systems/weather/weatherDirector';
import { getAudioManager } from '../systems/audio/AudioSystem';
import { getActiveLaunchHour } from '../systems/journey/runSession';
import { getActiveMapId } from '../utils/runContext';
import { createRng } from '../math/random';
import { useParticleGpu } from '../rendering/compute/useParticleGpu';
import type { VehicleRigidBodyRef } from '../experience/types';

/** This module's seeded stream (#503 A): draws are reproducible run to run. */
const random = createRng(0x27da25f2);

/** Key-light intensity added at a full-nearness lightning flash. */
const LIGHTNING_KEY_BOOST = 7;
/** Tone-mapping exposure added at a full-nearness flash. */
const LIGHTNING_EXPOSURE_KICK = 0.55;
/** Storm transition above which strikes are scheduled. */
const LIGHTNING_MIN_TRANSITION = 0.5;

// Frame scratch — the fog / background lerp reuses these instead of allocating.
const TARGET_FOG_COLOR = new THREE.Color();

interface WeatherSystemProps {
  targetRef: React.RefObject<VehicleRigidBodyRef | null>;
}

export default function WeatherSystem({ targetRef }: WeatherSystemProps) {
  const { scene, gl } = useThree();
  // Seeded from the run so the same map + hour strikes at the same moments.
  const lightningRef = useRef(createLightningState(lightningSeed(getActiveMapId(), getActiveLaunchHour())));
  /** Intensity currently added to the key light by a flash (removed before the weather lerp). */
  const keyFlashRef = useRef(0);
  /** Exposure kick bookkeeping: the base the renderer had, and what this system last wrote. */
  const exposureRef = useRef<{ base: number; written: number | null }>({ base: 1, written: null });
  const backgroundRef = useRef(new THREE.Color());

  // Unmounting mid-flash must not leave the scene strobed or overexposed.
  useEffect(
    () => () => {
      const exposure = exposureRef.current;
      if (exposure.written !== null && gl.toneMappingExposure === exposure.written) {
        gl.toneMappingExposure = exposure.base;
      }
      const keyFlash = keyFlashRef.current;
      if (keyFlash !== 0) {
        scene.traverse((obj) => {
          if (obj instanceof THREE.DirectionalLight && obj.userData['keyLight'] === true) obj.intensity -= keyFlash;
        });
      }
    },
    [gl, scene],
  );
  const materialBackend = useMemo(() => resolveMaterialBackend().backend, []);
  const currentWeatherRef = useRef<WeatherType>('clear');
  const intensityRef = useRef(getDirectorVisualWeather().intensity);
  const transitionRef = useRef(0); // 0 = clear, 1 = full weather

  const splashDataRef = useRef({
    spawnTimes: new Float32Array(WEATHER_CONFIG.rain.splashCount),
    origins: new Float32Array(WEATHER_CONFIG.rain.splashCount * 3),
    durations: new Float32Array(WEATHER_CONFIG.rain.splashCount),
    sizes: new Float32Array(WEATHER_CONFIG.rain.splashCount),
    active: new Array(WEATHER_CONFIG.rain.splashCount).fill(false),
    nextIndex: 0,
  });

  // Base lighting values captured on mount
  const baseLightingRef = useRef({
    ambientIntensity: 0.4,
    hemiIntensity: 0.85,
    dirIntensity: 1.4,
    fillIntensity: 0.22,
  });

  // Rain geometry
  const rainGeometry = useMemo(() => {
    const count = WEATHER_CONFIG.rain.particleCount;
    const positions = new Float32Array(count * 3);
    const offsets = new Float32Array(count);
    const speedVars = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      positions[i * 3] = (random() - 0.5) * WEATHER_CONFIG.rain.spawnWidth;
      positions[i * 3 + 1] = random() * WEATHER_CONFIG.rain.spawnHeight;
      positions[i * 3 + 2] = (random() - 0.5) * WEATHER_CONFIG.rain.spawnLength;
      offsets[i] = random() * 100;
      speedVars[i] = 0.8 + random() * 0.4;
    }

    return createParticleGeometry(materialBackend, {
      position: new THREE.BufferAttribute(positions, 3),
      offset: new THREE.BufferAttribute(offsets, 1),
      speedVar: new THREE.BufferAttribute(speedVars, 1),
    });
  }, [materialBackend]);

  const rainMaterial = useMemo(
    () =>
      createWeatherParticleMaterial(materialBackend, {
        kind: 'rain',
        fallSpeed: WEATHER_CONFIG.rain.fallSpeed,
        windX: WEATHER_CONFIG.rain.windX,
        windZ: WEATHER_CONFIG.rain.windZ,
      }),
    [materialBackend],
  );

  const snowMaterial = useMemo(
    () =>
      createWeatherParticleMaterial(materialBackend, {
        kind: 'snow',
        fallSpeed: WEATHER_CONFIG.snow.fallSpeed,
        windX: WEATHER_CONFIG.snow.windX,
        windZ: WEATHER_CONFIG.snow.windZ,
      }),
    [materialBackend],
  );

  const snowGeometry = useMemo(() => {
    const count = WEATHER_CONFIG.snow.particleCount;
    const positions = new Float32Array(count * 3);
    const offsets = new Float32Array(count);
    const speedVars = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      positions[i * 3] = (random() - 0.5) * WEATHER_CONFIG.snow.spawnWidth;
      positions[i * 3 + 1] = random() * WEATHER_CONFIG.snow.spawnHeight;
      positions[i * 3 + 2] = (random() - 0.5) * WEATHER_CONFIG.snow.spawnLength;
      offsets[i] = random() * 100;
      speedVars[i] = 0.6 + random() * 0.8;
    }

    return createParticleGeometry(materialBackend, {
      position: new THREE.BufferAttribute(positions, 3),
      offset: new THREE.BufferAttribute(offsets, 1),
      speedVar: new THREE.BufferAttribute(speedVars, 1),
    });
  }, [materialBackend]);
  const splashGeometry = useMemo(() => {
    const count = WEATHER_CONFIG.rain.splashCount;
    const positions = new Float32Array(count * 3);
    const spawnTimes = new Float32Array(count);
    const origins = new Float32Array(count * 3);
    const durations = new Float32Array(count);
    const sizes = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      positions[i * 3] = 0;
      positions[i * 3 + 1] = WATER_LEVEL;
      positions[i * 3 + 2] = 0;
      spawnTimes[i] = -9999;
      origins[i * 3] = 0;
      origins[i * 3 + 1] = WATER_LEVEL;
      origins[i * 3 + 2] = 0;
      durations[i] = 0.3 + random() * 0.3;
      sizes[i] = 1.5 + random() * 2.5;
    }

    return createParticleGeometry(materialBackend, {
      position: new THREE.BufferAttribute(positions, 3),
      spawnTime: new THREE.BufferAttribute(spawnTimes, 1),
      origin: new THREE.BufferAttribute(origins, 3),
      duration: new THREE.BufferAttribute(durations, 1),
      size: new THREE.BufferAttribute(sizes, 1),
    });
  }, [materialBackend]);

  const splashMaterial = useMemo(
    () => createWeatherParticleMaterial(materialBackend, { kind: 'splash' }),
    [materialBackend],
  );

  // Points on GLSL, instanced point sprites on TSL (materials/particles.ts).
  const rainObject = useMemo(() => createParticleObject(rainGeometry, rainMaterial), [rainGeometry, rainMaterial]);
  const snowObject = useMemo(() => createParticleObject(snowGeometry, snowMaterial), [snowGeometry, snowMaterial]);
  const splashObject = useMemo(
    () => createParticleObject(splashGeometry, splashMaterial),
    [splashGeometry, splashMaterial],
  );

  // GPU rain splashes (#595 A.1): a burst per frame instead of attribute writes
  // (`createRainSplashGpu`, rendering/compute/particleRecipes.ts).
  const gpu = useParticleGpu();
  const splashGpu = useMemo(
    () => (gpu ? gpu.recipes.createRainSplashGpu(WEATHER_CONFIG.rain.splashCount) : null),
    [gpu],
  );
  useEffect(() => () => splashGpu?.dispose(), [splashGpu]);

  // Capture base lighting from scene on first render
  useEffect(() => {
    scene.traverse((obj) => {
      if (obj instanceof THREE.AmbientLight) {
        baseLightingRef.current.ambientIntensity = obj.intensity;
      } else if (obj instanceof THREE.HemisphereLight) {
        baseLightingRef.current.hemiIntensity = obj.intensity;
      } else if (obj instanceof THREE.DirectionalLight) {
        // First directional = main sun, second = fill
        if (baseLightingRef.current.dirIntensity === 1.4) {
          // already set from default, skip unless we want live capture
        }
      }
    });
  }, [scene]);

  useFrame((state, delta) => {
    const target = getDirectorVisualWeather();
    const targetType = target.type;
    const targetInt = target.intensity;

    // Smoothly transition weather type and intensity
    const isWeatherActive = targetType === 'rain' || targetType === 'storm' || targetType === 'fog' || targetType === 'snow';
    const targetTransition = isWeatherActive ? targetInt : 0;
    const speed = WEATHER_CONFIG.transitionSpeed * delta;
    transitionRef.current += (targetTransition - transitionRef.current) * speed;
    intensityRef.current += (targetInt - intensityRef.current) * speed;

    const t = THREE.MathUtils.clamp(transitionRef.current, 0, 1);
    const weatherType = t > 0.1 ? targetType : 'clear';
    currentWeatherRef.current = weatherType;

    const playerPos = targetRef.current ? targetRef.current.translation() : { x: 0, y: 0, z: 0 };

    // ======================================================================
    // 1. Rain particles
    // ======================================================================
    const writeBag = (
      mat: THREE.Material,
      patch: Record<string, number | THREE.Vector3 | { x: number; y: number; z: number }>,
    ) => {
      const u = materialUniformBag(mat);
      if (!u) return;
      for (const [key, val] of Object.entries(patch)) {
        if (!u[key]) continue;
        if (u[key].value instanceof THREE.Vector3 && typeof val === 'object' && val && 'x' in val) {
          u[key].value.set(val.x, val.y, val.z);
        } else {
          u[key].value = val;
        }
      }
    };

    {
      const showRain = (weatherType === 'rain' || weatherType === 'storm') && t > 0.05;
      writeBag(rainMaterial, {
        time: state.clock.elapsedTime,
        cameraPos: playerPos,
        globalAlpha: showRain ? t : 0,
        windX: WEATHER_CONFIG.rain.windX * (weatherType === 'storm' ? 2.2 : 1),
        windZ: WEATHER_CONFIG.rain.windZ * (weatherType === 'storm' ? 1.8 : 1),
      });
      rainObject.visible = showRain;
    }

    {
      const showSnow = weatherType === 'snow' && t > 0.05;
      writeBag(snowMaterial, {
        time: state.clock.elapsedTime,
        cameraPos: playerPos,
        globalAlpha: showSnow ? t : 0,
        fallSpeed: WEATHER_CONFIG.snow.fallSpeed,
        windX: WEATHER_CONFIG.snow.windX,
        windZ: WEATHER_CONFIG.snow.windZ,
      });
      snowObject.visible = showSnow;
    }

    {
      const showSplash = (weatherType === 'rain' || weatherType === 'storm') && t > 0.05;
      const splashAlpha = showSplash
        ? t * WEATHER_CONFIG.rain.splashBrightness * (weatherType === 'storm' ? 1.4 : 1)
        : 0;
      writeBag(splashMaterial, { time: state.clock.elapsedTime, globalAlpha: splashAlpha });
      splashObject.visible = showSplash;

      if (gpu && splashGpu) {
        splashGpu.material.userData.uniforms.globalAlpha.value = splashAlpha;
        splashGpu.mesh.visible = showSplash;
        const spawnRate = showSplash ? Math.floor((weatherType === 'storm' ? 18 : 8) * t * intensityRef.current) : 0;
        if (spawnRate > 0) {
          splashGpu.emit(
            playerPos,
            WATER_LEVEL,
            WEATHER_CONFIG.rain.spawnWidth * 0.4,
            WEATHER_CONFIG.rain.spawnLength * 0.4,
            spawnRate,
            random(),
          );
        }
        splashGpu.step(gpu.renderer, delta);
      } else if (showSplash) {
        // Spawn new splashes around player
        const spawnRate = Math.floor(
          (weatherType === 'storm' ? 18 : 8) * t * intensityRef.current
        );
        const data = splashDataRef.current;
        const spawnTimesAttr = splashGeometry.attributes['spawnTime'] as THREE.BufferAttribute;
        const originsAttr = splashGeometry.attributes['origin'] as THREE.BufferAttribute;
        const positionsAttr = particleCenters(splashGeometry);

        for (let s = 0; s < spawnRate; s++) {
          const idx = data.nextIndex;
          data.nextIndex = (idx + 1) % WEATHER_CONFIG.rain.splashCount;

          const sx = playerPos.x + (random() - 0.5) * WEATHER_CONFIG.rain.spawnWidth * 0.8;
          const sz = playerPos.z + (random() - 0.5) * WEATHER_CONFIG.rain.spawnLength * 0.8;
          const sy = WATER_LEVEL;

          data.spawnTimes[idx] = state.clock.elapsedTime;
          data.origins[idx * 3] = sx;
          data.origins[idx * 3 + 1] = sy;
          data.origins[idx * 3 + 2] = sz;
          data.active[idx] = true;

          spawnTimesAttr.setX(idx, state.clock.elapsedTime);
          originsAttr.setXYZ(idx, sx, sy, sz);
          positionsAttr.setXYZ(idx, sx, sy, sz);
        }

        spawnTimesAttr.needsUpdate = true;
        originsAttr.needsUpdate = true;
        positionsAttr.needsUpdate = true;
      }
    }

    // ======================================================================
    // 3. Fog modulation
    // ======================================================================
    const cfg = WEATHER_CONFIG.fog;
    let targetFogDensity: number;
    const targetFogColor = TARGET_FOG_COLOR.set(cfg.clearColor);

    switch (weatherType) {
      case 'rain':
        targetFogDensity = cfg.rainDensity;
        targetFogColor.set(cfg.rainColor);
        break;
      case 'fog':
        targetFogDensity = cfg.fogDensity;
        targetFogColor.set(cfg.fogColor);
        break;
      case 'storm':
        targetFogDensity = cfg.stormDensity;
        targetFogColor.set(cfg.stormColor);
        break;
      case 'snow':
        targetFogDensity = cfg.snowDensity;
        targetFogColor.set(cfg.snowColor);
        break;
      default:
        targetFogDensity = cfg.clearDensity;
        targetFogColor.set(cfg.clearColor);
    }

    const hasFog = scene.fog instanceof THREE.FogExp2;
    if (hasFog) {
      const fog = scene.fog as THREE.FogExp2;
      fog.density += (targetFogDensity - fog.density) * speed;
      fog.color.lerp(targetFogColor, speed);
      scene.background = backgroundRef.current.copy(fog.color);
    } else if (scene.fog instanceof THREE.Fog) {
      // If linear fog, approximate by increasing far distance
      const fog = scene.fog as THREE.Fog;
      const targetFar = weatherType === 'clear' ? 150 : weatherType === 'fog' ? 60 : 45;
      fog.far += (targetFar - fog.far) * speed;
      fog.color.lerp(targetFogColor, speed);
      scene.background = backgroundRef.current.copy(fog.color);
    }

    // ======================================================================
    // 4. Lighting modulation
    // ======================================================================
    let lightMult = 1.0;
    switch (weatherType) {
      case 'rain':
        lightMult = WEATHER_CONFIG.lighting.rainDirIntensity;
        break;
      case 'fog':
        lightMult = WEATHER_CONFIG.lighting.fogDirIntensity;
        break;
      case 'storm':
        lightMult = WEATHER_CONFIG.lighting.stormDirIntensity;
        break;
      default:
        lightMult = WEATHER_CONFIG.lighting.clearDirIntensity;
    }
    const ambientMult =
      weatherType === 'rain'
        ? WEATHER_CONFIG.lighting.rainAmbientIntensity
        : weatherType === 'fog'
        ? WEATHER_CONFIG.lighting.fogAmbientIntensity
        : weatherType === 'storm'
        ? WEATHER_CONFIG.lighting.stormAmbientIntensity
        : WEATHER_CONFIG.lighting.clearAmbientIntensity;

    // Lightning (#464): a strike strobes the key light and kicks exposure, and
    // a thunder clap follows after the strike's sound-travel delay.
    const lightning = lightningRef.current;
    stepLightning(
      lightning,
      state.clock.elapsedTime,
      weatherType === 'storm' && t > LIGHTNING_MIN_TRANSITION,
      intensityRef.current,
    );
    if (lightning.struck) {
      getAudioManager()?.playThunder(0.55 + 0.45 * lightning.nearness, lightning.thunderDelay, 0.8 + 0.3 * lightning.nearness);
    }
    const prevKeyFlash = keyFlashRef.current;
    const keyFlash = lightning.flash * LIGHTNING_KEY_BOOST;
    keyFlashRef.current = keyFlash;

    scene.traverse((obj) => {
      if (obj instanceof THREE.AmbientLight) {
        obj.intensity += (baseLightingRef.current.ambientIntensity * ambientMult - obj.intensity) * speed;
      } else if (obj instanceof THREE.HemisphereLight) {
        obj.intensity += (baseLightingRef.current.hemiIntensity * ambientMult - obj.intensity) * speed;
      } else if (obj instanceof THREE.DirectionalLight) {
        const isKey = obj.userData['keyLight'] === true;
        // Lerp the weather level without last frame's flash, then add this frame's.
        if (isKey) obj.intensity -= prevKeyFlash;
        obj.intensity += (baseLightingRef.current.dirIntensity * lightMult - obj.intensity) * speed;
        if (isKey) obj.intensity += keyFlash;
      }
    });

    // Exposure kick, written straight to the renderer (a uniform — no material
    // recompile, unlike a quality update). If anything else wrote exposure since
    // our last write (a quality change mid-flash), that value becomes the base.
    const exposure = exposureRef.current;
    if (gl.toneMappingExposure !== exposure.written) exposure.base = gl.toneMappingExposure;
    const kick = lightning.flash * LIGHTNING_EXPOSURE_KICK;
    if (kick > 0) {
      gl.toneMappingExposure = exposure.base + kick;
      exposure.written = gl.toneMappingExposure;
    } else if (exposure.written !== null) {
      gl.toneMappingExposure = exposure.base;
      exposure.written = null;
    }
  });

  return (
    <>
      <primitive object={rainObject} />
      <primitive object={snowObject} />
      <primitive object={splashGpu ? splashGpu.mesh : splashObject} />
    </>
  );
}
