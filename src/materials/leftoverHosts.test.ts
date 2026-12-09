import * as THREE from 'three';
import { loadNodeMaterials } from './nodeMaterials';
import { createCloudMaterial, createMoonMaterial, createSkyDomeMaterial, createStarMaterial, resetSkyMaterialWarnings } from './sky/createSkyMaterials';
import { createWeatherParticleMaterial, resetWeatherMaterialWarnings } from './weather/createWeatherParticleMaterial';
import { resetVfxMaterialWarnings } from './vfx/vfxDualFactory';
import {
  createRainbowMaterial,
  createPondFogMaterial,
  createSplashBowWaveMaterial,
  createRockFoamMaterial,
  createMistMaterial,
  createSunShaftMoteMaterial,
} from './vfx/createVfxMaterials';
import {
  createVegetationSurfaceMaterial,
  createTreeSurfaceMaterial,
  createRockSurfaceMaterial,
  resetFoliageSurfaceWarnings,
} from './foliage/createFoliageSurfaceMaterial';
import {
  createFishBodyMaterial,
  createFishRingMaterial,
  resetCritterMaterialWarnings,
} from './critters/createCritterMaterials';

beforeAll(async () => {
  await loadNodeMaterials();
});

beforeEach(() => {
  resetSkyMaterialWarnings();
  resetWeatherMaterialWarnings();
  resetVfxMaterialWarnings();
  resetFoliageSurfaceWarnings();
  resetCritterMaterialWarnings();
});

describe('leftover GLSL dual-path hosts', () => {
  it('builds TSL cloud and star materials without throwing', () => {
    const cloud = createCloudMaterial('tsl', {
      opacity: 0.4,
      sunsetBlend: 0,
      overcastBlend: 0,
      cloudColorA: new THREE.Color('#fff'),
      cloudColorB: new THREE.Color('#ccc'),
      sunDir2D: new THREE.Vector3(1, 0, 0),
    });
    const stars = createStarMaterial('tsl', { uOpacity: 0.2 });
    expect(cloud.userData['materialBackend']).toBe('tsl');
    expect(stars.userData['materialBackend']).toBe('tsl');
  });

  it('builds TSL moon and sky dome materials without throwing', () => {
    const moon = createMoonMaterial('tsl', 0.35);
    const dome = createSkyDomeMaterial('tsl', {
      zenithColor: new THREE.Color('#1a2a4a'),
      horizonColor: new THREE.Color('#8aa0c0'),
      sunColor: new THREE.Color('#ffd080'),
      sunDir: new THREE.Vector3(0.2, 0.8, 0.1),
    });
    expect(moon.userData['materialBackend']).toBe('tsl');
    expect(dome.userData['materialBackend']).toBe('tsl');
  });

  it('builds weather particle materials on both backends', () => {
    const glsl = createWeatherParticleMaterial('glsl', { kind: 'rain' });
    const tsl = createWeatherParticleMaterial('tsl', { kind: 'rain' });
    expect((glsl as THREE.ShaderMaterial).isShaderMaterial).toBe(true);
    expect(tsl.userData['materialBackend']).toBe('tsl');
  });

  // #594 B.2: a THREE.Points draws one pixel per particle on the node backends,
  // so every TSL particle twin sizes a sprite instead (materials/particles.ts).
  it('places every TSL particle twin as a sized point sprite', () => {
    const particles = [
      createWeatherParticleMaterial('tsl', { kind: 'rain' }),
      createWeatherParticleMaterial('tsl', { kind: 'snow' }),
      createWeatherParticleMaterial('tsl', { kind: 'splash' }),
      createStarMaterial('tsl', { uOpacity: 1 }),
      createSunShaftMoteMaterial('tsl', { colorBase: new THREE.Color('#fff'), opacity: 0.4, flowSpeed: 1 }),
    ];
    for (const material of particles) {
      expect(material.userData['materialBackend']).toBe('tsl');
      expect(material.userData['__nodeSlots']?.sizeNode).toBeDefined();
      expect((material as THREE.Material & { sizeAttenuation?: boolean }).sizeAttenuation).toBe(false);
    }
  });

  // A GLSL ShaderMaterial never fogs; a node material does unless told not to.
  it('keeps the node twins of ShaderMaterial hosts out of the fog, as GLSL is', () => {
    const twins = [
      createWeatherParticleMaterial('tsl', { kind: 'rain' }),
      createStarMaterial('tsl', { uOpacity: 1 }),
      createCloudMaterial('tsl', {
        opacity: 0.5,
        sunsetBlend: 0,
        overcastBlend: 0,
        cloudColorA: new THREE.Color('#fff'),
        cloudColorB: new THREE.Color('#fff'),
        sunDir2D: new THREE.Vector3(),
      }),
      createSkyDomeMaterial('tsl', {
        zenithColor: new THREE.Color('#00f'),
        horizonColor: new THREE.Color('#fff'),
        sunColor: new THREE.Color('#ff0'),
        sunDir: new THREE.Vector3(0, 1, 0),
      }),
      createRainbowMaterial('tsl', { opacity: 0.4, sunDirection: new THREE.Vector3(0, 1, 0) }),
      createMistMaterial('tsl', { colorBase: new THREE.Color('#fff'), flowSpeed: 1, isSlotCanyon: false }),
    ];
    for (const material of twins) {
      expect(material.userData['materialBackend']).toBe('tsl');
      expect((material as THREE.Material & { fog?: boolean }).fog).toBe(false);
    }
  });

  it('builds dedicated VFX materials on the TSL backend', () => {
    const rainbow = createRainbowMaterial('tsl', {
      opacity: 0.4,
      sunDirection: new THREE.Vector3(0, 1, 0),
    });
    const fog = createPondFogMaterial('tsl', { tintColor: new THREE.Color('#ccc') });
    const splash = createSplashBowWaveMaterial('tsl');
    const foam = createRockFoamMaterial('tsl', { flowSpeed: 1, colorBase: new THREE.Color('#fff') });
    expect(rainbow.userData['materialBackend']).toBe('tsl');
    expect(fog.userData['materialBackend']).toBe('tsl');
    expect(splash.userData['materialBackend']).toBe('tsl');
    expect(foam.userData['materialBackend']).toBe('tsl');
  });

  it('builds foliage and critter node surfaces on the TSL backend', () => {
    const source = new THREE.MeshStandardMaterial({ color: '#3a5' });
    const vegetation = createVegetationSurfaceMaterial('tsl', source, { windStrength: 0.1 });
    const tree = createTreeSurfaceMaterial('tsl', source);
    const rock = createRockSurfaceMaterial('tsl', source);
    const fish = createFishBodyMaterial('tsl', source);
    const ring = createFishRingMaterial('tsl', new THREE.MeshBasicMaterial({ color: '#fff' }));
    expect(vegetation.userData['materialBackend']).toBe('tsl');
    expect(tree.userData['materialBackend']).toBe('tsl');
    expect(rock.userData['materialBackend']).toBe('tsl');
    expect(fish.userData['materialBackend']).toBe('tsl');
    expect(ring.userData['materialBackend']).toBe('tsl');
  });
});
