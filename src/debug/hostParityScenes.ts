/**
 * hostParityScenes — one or more parity scene per dual allowlist host
 * (#555 Phase A.2), drawn by the runner in hostParity.ts. Split out of it as a
 * pure move. `scripts/check-glsl-hosts.mjs` reads this file for the `hosts`
 * entries, so every dual host in the allowlist must still be named here.
 */
import * as THREE from 'three';
import {
  createCanyonSurfaceMaterial,
  updateCanyonSurfaceMaterial,
} from '../materials/canyon/createCanyonSurfaceMaterial';
import { createRiverSurfaceMaterial, updateRiverSurfaceMaterial } from '../materials/river/createRiverSurfaceMaterial';
import {
  createRockSurfaceMaterial,
  createTreeSurfaceMaterial,
  createVegetationSurfaceMaterial,
  updateTreeSurfaceMaterial,
  updateVegetationSurfaceMaterial,
} from '../materials/foliage/createFoliageSurfaceMaterial';
import { createWaterMaterial } from '../materials/water/createWaterMaterial';
import {
  createCloudMaterial,
  createMoonMaterial,
  createSkyDomeMaterial,
  createStarMaterial,
} from '../materials/sky/createSkyMaterials';
import { createWeatherParticleMaterial } from '../materials/weather/createWeatherParticleMaterial';
import {
  createMistMaterial,
  createRainbowMaterial,
  createSplashBowWaveMaterial,
  createWaterfallSheetMaterial,
} from '../materials/vfx/createVfxMaterials';
import {
  createDragonflyBodyMaterial,
  createFishBodyMaterial,
  createFishRingMaterial,
  updateCritterMaterialTime,
} from '../materials/critters/createCritterMaterials';
import { WATER_FRAGMENT_GLSL, WATER_VERTEX_GLSL, waterGlslDefines } from '../components/flowingWaterGlsl';
import { WATER_LEVEL, WALL_WATERLINE_Y } from '../constants/game';
import { WEATHER_CONFIG } from '../constants/weather';
import { createRng } from '../math/random';
import {
  PARITY_TIME,
  type HostParityScene,
  rockAlbedo,
  channelGeometry,
  treeGeometry,
  points,
  particleLayer,
  instancedGrid,
  instanceAttribute,
  bed,
  setUniform,
} from './hostParityFixtures';

// ---------------------------------------------------------------------------
// Scenes — one or more per allowlist host
// ---------------------------------------------------------------------------

export const HOST_PARITY_SCENES: HostParityScene[] = [
  {
    name: 'canyon wall',
    hosts: ['src/materials/CanyonMaterial.ts'],
    // SwiftShader at landing: 0.00%.
    maxMismatch: 0.005,
    camera: { position: [0, 3.2, 6], target: [0, 2.2, -10] },
    build(backend) {
      const material = createCanyonSurfaceMaterial(backend, { biome: 'slotCanyon', wallHeight: 12 });
      return {
        objects: [new THREE.Mesh(channelGeometry(), material)],
        update: (t) => updateCanyonSurfaceMaterial(material, { flowSpeed: 1.2 }, t),
      };
    },
  },
  {
    name: 'river bank',
    hosts: ['src/utils/RiverShader.ts'],
    // SwiftShader at landing: 0.00%.
    maxMismatch: 0.005,
    camera: { position: [0, 3.2, 6], target: [0, 1.6, -10] },
    build(backend) {
      const map = rockAlbedo();
      map.repeat.set(4, 8);
      const material = createRiverSurfaceMaterial(
        backend,
        new THREE.MeshStandardMaterial({ map, roughness: 0.85, metalness: 0.05, vertexColors: true, side: THREE.DoubleSide }),
        { enableWetness: true, enableMoss: true, enableTriplanar: true, waterLevel: WALL_WATERLINE_Y },
      );
      return {
        objects: [new THREE.Mesh(channelGeometry(), material)],
        update: (t) => updateRiverSurfaceMaterial(material, t, { waterLevel: WALL_WATERLINE_Y, weatherWetness: 0.3 }),
      };
    },
  },
  {
    name: 'rocks',
    hosts: ['src/utils/RockShader.ts'],
    // SwiftShader at landing: 13.79% (the TSL rock twin dropped the albedo map); 1.66% since #580
    // (its colorNode builds on `materialColor`, i.e. colour × map). What is left: the GLSL-only
    // wetness / streak / dust / rim terms.
    maxMismatch: 0.025,
    camera: { position: [0, 2.6, 6], target: [0, 0.6, 0] },
    build(backend) {
      const material = createRockSurfaceMaterial(
        backend,
        new THREE.MeshStandardMaterial({ map: rockAlbedo(), roughness: 0.9, metalness: 0.02 }),
        { waterLevel: WATER_LEVEL },
      );
      const rocks = instancedGrid(new THREE.IcosahedronGeometry(1, 3), material, [
        { position: [-2.4, 0.6, 0], rotationY: 0.3, scale: 1.1 },
        { position: [0, 0.9, -1], rotationY: 1.2, scale: 1.4 },
        { position: [2.3, 0.5, 0.4], rotationY: 2.1, scale: 0.9 },
      ]);
      return { objects: [bed(), rocks] };
    },
  },
  {
    name: 'trees',
    hosts: ['src/utils/TreeShader.ts'],
    // SwiftShader at landing: 0.51%.
    maxMismatch: 0.01,
    camera: { position: [0, 3, 8], target: [0, 2, 0] },
    build(backend) {
      const material = createTreeSurfaceMaterial(
        backend,
        new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }),
        { waterLevel: WATER_LEVEL },
      );
      const trees = instancedGrid(treeGeometry(), material, [
        { position: [-2.8, 0, -1] },
        { position: [0, 0, -2], scale: 1.25 },
        { position: [2.6, 0, -0.5], scale: 0.9 },
      ]);
      return { objects: [bed(), trees], update: (t) => updateTreeSurfaceMaterial(material, t) };
    },
  },
  {
    name: 'vegetation',
    hosts: ['src/utils/VegetationShader.ts'],
    // SwiftShader at landing: 2.11%.
    maxMismatch: 0.03,
    camera: { position: [0, 1.4, 3.2], target: [0, 0.3, 0] },
    build(backend) {
      const material = createVegetationSurfaceMaterial(
        backend,
        new THREE.MeshStandardMaterial({ color: 0x6f9a3a, roughness: 0.85, side: THREE.DoubleSide }),
        { plantHeight: 0.65, windStrength: 0.05, windSpeed: 1.3 },
      );
      const blade = new THREE.PlaneGeometry(0.08, 0.65, 1, 4);
      blade.translate(0, 0.325, 0);
      const rng = createRng(17);
      const cells = Array.from({ length: 160 }, () => ({
        position: [(rng() - 0.5) * 4, 0, (rng() - 0.5) * 2.5] as [number, number, number],
        rotationY: rng() * Math.PI,
        scale: 0.7 + rng() * 0.6,
      }));
      return {
        objects: [bed(), instancedGrid(blade, material, cells)],
        update: (t) => updateVegetationSurfaceMaterial(material, t, 1),
      };
    },
  },
  {
    name: 'water',
    hosts: ['src/materials/water/createWaterMaterial.ts'],
    // SwiftShader at landing: 0.00%.
    maxMismatch: 0.005,
    camera: { position: [0, 3.5, 7], target: [0, 0.5, -6] },
    background: 0x8fb4d6,
    build(backend) {
      const handle = createWaterMaterial({
        backend,
        init: {
          flowSpeed: 1.2,
          waterColor: '#2a6f7a',
          deepColor: '#173d43',
          foamColor: '#ffffff',
          edgeHighlight: '#bfe8ff',
          sunWorldPosition: new THREE.Vector3(40, 60, -80),
        },
        glsl: { vertexShader: WATER_VERTEX_GLSL, fragmentShader: WATER_FRAGMENT_GLSL, defines: waterGlslDefines(false) },
      });
      const surface = new THREE.Mesh(new THREE.PlaneGeometry(16, 30, 64, 96), handle.material as THREE.Material);
      surface.rotation.x = -Math.PI / 2;
      surface.position.set(0, WATER_LEVEL, -8);
      return {
        objects: [bed(0x3a3428), surface],
        update: (t) => {
          handle.uniforms.time.value = t;
        },
      };
    },
  },
  {
    name: 'sky',
    hosts: ['src/materials/sky/createSkyMaterials.ts'],
    // SwiftShader at landing: 1.55% — TSL stars drew no points; 0.04% since #594 B.2
    // (stars as point sprites on the instanced quad, materials/particles.ts).
    maxMismatch: 0.005,
    camera: { position: [0, 1, 0], target: [0.6, 1.25, -1], fov: 70 },
    build(backend) {
      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(80, 32, 16),
        createSkyDomeMaterial(backend, {
          zenithColor: new THREE.Color('#4a7ab5'),
          horizonColor: new THREE.Color('#c8d8e8'),
          sunColor: new THREE.Color('#fff4d2'),
          sunDir: new THREE.Vector3(0.6, 0.35, -1).normalize(),
        }),
      );
      const cloudMaterial = createCloudMaterial(backend, {
        opacity: 0.6,
        sunsetBlend: 0.2,
        overcastBlend: 0.1,
        cloudColorA: new THREE.Color('#fff2e2'),
        cloudColorB: new THREE.Color('#ffcc88'),
        sunDir2D: new THREE.Vector3(0.3, 0, 0.3),
      });
      const clouds = new THREE.Mesh(new THREE.PlaneGeometry(120, 120), cloudMaterial);
      clouds.rotation.x = Math.PI / 2;
      clouds.position.y = 30;
      const starMaterial = createStarMaterial(backend, { uOpacity: 0.8 });
      const starGeometry = points(
          600,
          (_, rng) => {
            const a = rng() * Math.PI * 2;
            const e = 0.15 + rng() * 1.2;
            return [Math.cos(a) * Math.cos(e) * 70, Math.sin(e) * 70, Math.sin(a) * Math.cos(e) * 70];
          },
          { aSize: (_, rng) => 1 + rng() * 2.5, aPhase: (_, rng) => rng() * 6.28, aSpeed: (_, rng) => 0.5 + rng() },
      );
      starGeometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(600 * 3).fill(1), 3));
      const stars = particleLayer(backend, starGeometry, starMaterial);
      const moonMaterial = createMoonMaterial(backend, 0.35);
      moonMaterial.opacity = 1;
      const moon = new THREE.Mesh(new THREE.SphereGeometry(2.4, 24, 16), moonMaterial);
      moon.position.set(14, 16, -40);
      return {
        objects: [dome, clouds, stars, moon],
        update: (t) => {
          setUniform(cloudMaterial, 'time', t);
          setUniform(starMaterial, 'uTime', t);
        },
      };
    },
  },
  {
    // WeatherSystem's three layers, laid out as it lays them (WEATHER_CONFIG spans,
    // splashes alive mid-life at PARITY_TIME).
    name: 'weather',
    hosts: ['src/materials/weather/createWeatherParticleMaterial.ts'],
    // SwiftShader at landing: 61.06% — a THREE.Points draws one pixel per particle on the node
    // backends; 0.00% since #594 B.2 (point sprites, the GLSL wrap / ground fade / splash life).
    maxMismatch: 0.005,
    camera: { position: [0, 2, 6], target: [0, 1.5, -6] },
    background: 0x40505e,
    build(backend) {
      const cameraPos = new THREE.Vector3(0, 2, 6);
      const { rain: rainCfg, snow: snowCfg } = WEATHER_CONFIG;
      type LayerSpan = Pick<typeof rainCfg, 'fallSpeed' | 'windX' | 'windZ' | 'spawnWidth' | 'spawnHeight' | 'spawnLength'>;
      const layer = (kind: 'rain' | 'snow', cfg: { [K in keyof LayerSpan]: number }, count: number) => {
        const material = createWeatherParticleMaterial(backend, {
          kind,
          fallSpeed: cfg.fallSpeed,
          windX: cfg.windX,
          windZ: cfg.windZ,
          cameraPos,
          globalAlpha: 0.6,
        });
        const geometry = points(
          count,
          (_, rng) => [(rng() - 0.5) * cfg.spawnWidth, rng() * cfg.spawnHeight, (rng() - 0.5) * cfg.spawnLength],
          { offset: (_, rng) => rng() * 100, speedVar: (_, rng) => 0.8 + rng() * 0.4 },
        );
        return particleLayer(backend, geometry, material);
      };
      // A tenth of the live counts: at full density the GLSL rain saturates the frame.
      const rain = layer('rain', rainCfg, 300);
      const snow = layer('snow', snowCfg, 150);

      const splashMaterial = createWeatherParticleMaterial(backend, { kind: 'splash', globalAlpha: 1 });
      const splashGeometry = points(
        200,
        (_, rng) => [(rng() - 0.5) * 10, WATER_LEVEL, -rng() * 12],
        {
          spawnTime: (_, rng) => PARITY_TIME - rng() * 0.25,
          duration: (_, rng) => 0.3 + rng() * 0.3,
          size: (_, rng) => 1.5 + rng() * 2.5,
        },
      );
      splashGeometry.setAttribute('origin', (splashGeometry.attributes['position'] as THREE.BufferAttribute).clone());
      const splash = particleLayer(backend, splashGeometry, splashMaterial);

      const materials = [rain.material, snow.material, splashMaterial] as THREE.Material[];
      return {
        objects: [bed(0x2e3a40), rain, snow, splash],
        update: (t) => {
          for (const material of materials) setUniform(material, 'time', t);
        },
      };
    },
  },
  {
    name: 'critters',
    hosts: ['src/materials/critters/createCritterMaterials.ts'],
    // SwiftShader at landing: 0.24%.
    maxMismatch: 0.01,
    camera: { position: [0, 2.2, 3.5], target: [0, 0.6, 0] },
    build(backend) {
      const body = new THREE.BoxGeometry(0.9, 0.06, 0.12, 8, 1, 1);
      const bodyPos = body.attributes['position'] as THREE.BufferAttribute;
      const hinge = new Float32Array(bodyPos.count * 3);
      const flap = new Float32Array(bodyPos.count);
      for (let i = 0; i < bodyPos.count; i += 1) {
        const x = bodyPos.getX(i);
        flap[i] = Math.abs(x) > 0.1 ? Math.sign(x) : 0;
        hinge[i * 3] = Math.sign(x) * 0.1;
      }
      body.setAttribute('aHinge', new THREE.BufferAttribute(hinge, 3));
      body.setAttribute('aFlap', new THREE.BufferAttribute(flap, 1));
      const dragonflyMaterial = createDragonflyBodyMaterial(backend, new THREE.MeshStandardMaterial({ color: 0x2f8fb0, roughness: 0.4, metalness: 0.3 }));
      const dragonflies = instancedGrid(body, dragonflyMaterial, [
        { position: [-1.1, 1.3, 0], rotationY: 0.4 },
        { position: [0.9, 1.5, -0.4], rotationY: -0.6 },
      ]);
      instanceAttribute(dragonflies, 'instancePhase', [0.2, 0.7]);

      const fishGeometry = new THREE.ConeGeometry(0.12, 0.7, 10, 6);
      fishGeometry.rotateX(Math.PI / 2);
      const fishPos = fishGeometry.attributes['position'] as THREE.BufferAttribute;
      const tail = new Float32Array(fishPos.count);
      for (let i = 0; i < fishPos.count; i += 1) tail[i] = THREE.MathUtils.clamp(fishPos.getZ(i) / 0.35, 0, 1);
      fishGeometry.setAttribute('aTailWeight', new THREE.BufferAttribute(tail, 1));
      const fishMaterial = createFishBodyMaterial(backend, new THREE.MeshStandardMaterial({ color: 0xc08a50, roughness: 0.5 }));
      const fish = instancedGrid(fishGeometry, fishMaterial, [
        { position: [-0.6, 0.25, 0.6], rotationY: 0.8 },
        { position: [0.7, 0.25, 0.9], rotationY: -1.1 },
        { position: [0.1, 0.25, -0.3], rotationY: 2.4 },
      ]);
      instanceAttribute(fish, 'instancePhase', [0.1, 0.45, 0.8]);
      instanceAttribute(fish, 'instanceFreq', [5, 6.5, 8]);

      const ringGeometry = new THREE.RingGeometry(0.25, 0.32, 32);
      ringGeometry.rotateX(-Math.PI / 2);
      const ringMaterial = createFishRingMaterial(backend, new THREE.MeshBasicMaterial({ color: 0xe8f4ff, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      const rings = instancedGrid(ringGeometry, ringMaterial, [
        { position: [-0.6, 0.02, 0.6], scale: 1.5 },
        { position: [0.7, 0.02, 0.9], scale: 2.2 },
      ]);
      instanceAttribute(rings, 'ringAlpha', [0.9, 0.5]);

      return {
        objects: [bed(0x2b4a52), dragonflies, fish, rings],
        update: (t) => {
          updateCritterMaterialTime(dragonflyMaterial, t);
          updateCritterMaterialTime(fishMaterial, t);
        },
      };
    },
  },
  {
    name: 'vfx',
    hosts: ['src/materials/vfx/vfxDualFactory.ts'],
    // SwiftShader at landing: 7.91% — TSL mist drew nothing; the TSL rainbow had no fresnel falloff.
    // 0.32% since #594 B.2 (the GLSL mist billboard and the rainbow's world normal + HSL ported).
    maxMismatch: 0.01,
    camera: { position: [0, 3, 9], target: [0, 3, 0] },
    background: 0x33424c,
    build(backend) {
      const sheetMaterial = createWaterfallSheetMaterial(backend, {
        flowSpeed: 1.4,
        baseOpacity: 0.9,
        layerOffset: 0.3,
        waterColor: new THREE.Color('#7fb8c8'),
        deepColor: new THREE.Color('#2a5a68'),
        foamColor: new THREE.Color('#ffffff'),
      });
      const sheetGeometry = new THREE.PlaneGeometry(4, 6, 24, 36);
      const sheetUv = sheetGeometry.attributes['uv'] as THREE.BufferAttribute;
      const depth = new Float32Array(sheetUv.count);
      for (let i = 0; i < sheetUv.count; i += 1) depth[i] = 1 - sheetUv.getY(i);
      sheetGeometry.setAttribute('curtainDepth', new THREE.BufferAttribute(depth, 1));
      const sheet = new THREE.Mesh(sheetGeometry, sheetMaterial);
      sheet.position.set(-1.6, 3, 0);

      // Rainbow.tsx: a half torus.
      const rainbowMaterial = createRainbowMaterial(backend, { opacity: 0.8, sunDirection: new THREE.Vector3(0.1, 1, 0.1) });
      const rainbow = new THREE.Mesh(new THREE.TorusGeometry(8, 0.55, 8, 64, Math.PI), rainbowMaterial);
      rainbow.scale.setScalar(0.35);
      rainbow.position.set(2.4, 1.6, -1);

      const bowMaterial = createSplashBowWaveMaterial(backend);
      const bow = new THREE.Mesh(new THREE.PlaneGeometry(3, 1.2, 12, 4), bowMaterial);
      bow.position.set(2.2, 0.8, 0.5);

      // Mist.tsx: camera-facing instanced quads, a bank and a column.
      const mistMaterial = createMistMaterial(backend, { colorBase: new THREE.Color('#d8eaf0'), flowSpeed: 1, isSlotCanyon: false });
      const mist = instancedGrid(new THREE.PlaneGeometry(1, 1), mistMaterial, [
        { position: [-1.6, 0.6, 0.8] },
        { position: [-0.4, 1.4, 0.4] },
      ]);
      mist.geometry.setAttribute('instanceScale', new THREE.InstancedBufferAttribute(new Float32Array([3, 1.5, 1, 1.2, 3, 1]), 3));
      instanceAttribute(mist, 'mistType', [0, 1]);
      const animated = [sheetMaterial, rainbowMaterial, bowMaterial, mistMaterial];
      return {
        objects: [bed(0x3a4a3c), sheet, rainbow, bow, mist],
        update: (t) => {
          for (const material of animated) setUniform(material, 'time', t);
        },
      };
    },
  },
];
